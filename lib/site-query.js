/**
 * 把只含 `site:` 操作符的查询改成 Tavily 能接受的查询。
 *
 * Tavily 把 `site:` 当作操作符，并拒绝「整个查询只剩下它」的请求：
 *
 *   HTTP 400: Query cannot consist only of site: operators. Please provide search terms.
 *
 * 多轮对话里模型常会写出 `site:github.com/owner/repo/releases` 这样的查询——
 * 用户要的是「这个站点路径下的内容」，但 Tavily 还要求至少一个检索词。这里从
 * `site:` 的目标里派生检索词并追加到原查询末尾：操作符本身原样保留，于是站点/路径
 * 限制仍然生效，而请求不再被拒绝。
 *
 * 只在查询去掉 `site:` 后**没有任何检索词**时改写；带检索词的 `site:` 查询原样放行。
 * 这是纯字符串处理，不联网、不依赖宿主，便于单测覆盖。
 *
 * @module dsh-tavily-pool/site-query
 */

/**
 * 匹配查询里的 `site:` 操作符，捕获前面的边界字符与操作符后面的目标。
 * 边界允许空白、引号、括号等，因为 Tavily 对被引号包住的 `site:` 也同样当成操作符。
 */
const SITE_OPERATOR = /(^|[\s("'“‘[<])site:(\S+)/giu

/** 查询里只表达逻辑关系、不构成检索词的运算符。 */
const BOOLEAN_OPERATORS = /\b(?:AND|OR|NOT)\b/giu

/**
 * 从查询里剔掉 `site:` 操作符，返回剩下的文本与收集到的目标。
 *
 * @param {string} query - 原始查询。
 * @returns {{ remainder: string, targets: string[] }} 去掉操作符后的剩余文本，与每个目标的原文。
 */
function splitSiteOperators(query) {
  const targets = []
  const remainder = query.replace(SITE_OPERATOR, (_match, lead, target) => {
    targets.push(target)
    return lead
  })
  return { remainder, targets }
}

/**
 * 清理一个 `site:` 目标的边缘：引号、括号、句读与 URL 协议前缀。
 *
 * @param {string} raw - 操作符后的原始字符串（可能带着尾随标点）。
 * @returns {string} 去掉边缘后的目标；无法解析时返回空字符串。
 */
function cleanSiteTarget(raw) {
  let target = raw.replace(/^[("'“‘[<]+/u, '').replace(/[)\]}>"'”’.,;!?，。；！？]+$/u, '')
  target = target.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, '').replace(/^\/\//u, '')
  target = target.replace(/^\/+/u, '')
  return target.trim()
}

/**
 * 把一个 `site:` 目标拆成主机与路径。
 *
 * @param {string} raw - 操作符后的原始字符串。
 * @returns {{ host: string, path: string } | undefined} 拆分结果；没有主机时为 undefined。
 */
function parseSiteTarget(raw) {
  const cleaned = cleanSiteTarget(raw)
  if (cleaned.length === 0) return undefined
  const withoutQuery = cleaned.split(/[?#]/u, 1)[0]
  if (withoutQuery === undefined || withoutQuery.length === 0) return undefined
  const slash = withoutQuery.indexOf('/')
  const host = (slash === -1 ? withoutQuery : withoutQuery.slice(0, slash)).replace(/^www\./iu, '').replace(/\.$/u, '')
  if (host.length === 0) return undefined
  const path = slash === -1 ? '' : withoutQuery.slice(slash + 1)
  return { host, path }
}

/**
 * 从一个目标派生检索词：优先取路径里的词，路径没有可用的词时退回主机名。
 *
 * `site:github.com/owner/repo/releases` → `owner repo releases`
 * `site:github.com` → `github.com`
 *
 * @param {string} raw - 操作符后的原始字符串。
 * @returns {string[]} 派生出的检索词，已转小写。
 */
function keywordsForTarget(raw) {
  const target = parseSiteTarget(raw)
  if (target === undefined) return []
  const words = []
  for (const segment of target.path.split('/')) {
    if (segment.length === 0) continue
    let decoded = segment
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      // 非法百分号转义时按原文处理，不因为一条坏路径丢掉整个查询。
    }
    for (const token of decoded.split(/[^\p{L}\p{N}]+/u)) {
      // 单字符与纯数字（日期、版本号的分段）对检索几乎没有帮助，跳过。
      if (token.length < 2 || /^\p{N}+$/u.test(token)) continue
      words.push(token.toLowerCase())
    }
  }
  if (words.length === 0) words.push(target.host.toLowerCase())
  return words
}

/**
 * 修复只含 `site:` 操作符的查询；其它查询原样返回。
 *
 * @param {string} query - 模型给的原始查询。
 * @returns {string} 能通过 Tavily 校验的查询；无法派生检索词时原样返回。
 */
export function repairSiteOnlyQuery(query) {
  if (typeof query !== 'string' || query.trim().length === 0) return query
  const { remainder, targets } = splitSiteOperators(query)
  if (targets.length === 0) return query
  // 去掉逻辑运算符与所有非字母数字的标点后还有文字，说明查询里已有检索词。
  const residual = remainder.replace(BOOLEAN_OPERATORS, ' ')
  if (/[\p{L}\p{N}]/u.test(residual)) return query

  const seen = new Set()
  const terms = []
  for (const target of targets) {
    for (const keyword of keywordsForTarget(target)) {
      if (seen.has(keyword)) continue
      seen.add(keyword)
      terms.push(keyword)
    }
  }
  if (terms.length === 0) return query
  return `${query.trim()} ${terms.join(' ')}`
}
