/**
 * 本插件的设置形状，以及运行时怎么把它读出来。
 *
 * 与宿主零耦合（`COMPAT-1`）：schema 由调用方（`lib/dsh/settings.js`）交给宿主的
 * settings 服务，本模块只描述「有哪些设置、默认是什么」。校验交给宿主的 schema 库，
 * 因此这里的形状必须是纯声明。
 *
 * **只有真正被读取的设置才在这里。** 抓取接管那三项（`fetchEnabled` / `fetchDepth` /
 * `fetchFormat`）随 ticket `10` 一起落地——它们各自都有一个真实的消费方：开关决定抓取
 * 走 Tavily 还是官方抓取器，另两项直接进 `/extract` 的请求体。
 *
 * @module dsh-tavily-pool/settings
 */

import { EXTRACT_DEPTH_VALUES, EXTRACT_FORMAT_VALUES } from './constants.js';

/**
 * 搜索接管开关的默认值。
 *
 * 默认开启，因为用户装了插件就是想用它；关闭时按 `PIN-3` 回落到官方提供方。
 */
export const SEARCH_ENABLED_DEFAULT = true;

/**
 * 抓取接管开关的默认值（`CFG-2`）。
 *
 * 与搜索开关**各自独立**：两个开关谈的是两条不同的路径，共用一个值会让「我只想接管
 * 搜索」这件事无从表达。
 *
 * **默认关闭**（2026-09-20 决定）。搜索与抓取走的是两条不同的上游路径，抓取由
 * Tavily `/extract` 承担，其计费与额度口径独立于搜索；用户装本插件通常是为了搜索，
 * 让抓取默认跟随接管等于替用户做了一个他没要求的额度消耗决定。要接管抓取的人显式
 * 打开它，这个选择留在用户手里。
 *
 * **只改默认值，不改已存配置。** 已经显式写过 `fetchEnabled` 的用户保留自己的选择；
 * 默认值只作用于从未设置过该项的配置。
 */
export const FETCH_ENABLED_DEFAULT = false;

/**
 * `searchDepth` 的合法取值（`CFG-4`）。
 *
 * 四档的差别是延迟与相关性，不是内容格式；计费上 `advanced` 是 2 积分、其余三档
 * 各 1 积分（官方 `search_depth` 描述）。
 */
export const SEARCH_DEPTH_VALUES = Object.freeze(['basic', 'advanced', 'fast', 'ultra-fast']);

/** `topic` 的合法取值（`CFG-4`）。 */
export const TOPIC_VALUES = Object.freeze(['general', 'news', 'finance']);

/**
 * 调度策略的合法取值（`SCHED-1`、`SCHED-7`）。
 *
 * `balance` 是 `SCHED-1` 的余额优先，`manual` 是 `SCHED-7` 的手动顺序。两者是**排序**上
 * 的两种选择，不影响硬排除：额度耗尽、冷却、永久失效在任何策略下都不会被选中。
 */
export const SCHEDULING_POLICY_VALUES = Object.freeze(['balance', 'manual']);

/** 调度策略的默认值：余额优先（`SCHED-1`）。 */
export const SCHEDULING_POLICY_DEFAULT = 'balance';

/**
 * `maxResults` 的合法区间（`CFG-4`）。
 *
 * **下界是 1，不是官方 OpenAPI 写的 0。** 官方 schema 声明 `minimum: 0`，但 2026-09-19
 * 用真实密钥实测：`max_results: 0` 被上游以 `HTTP 400 Invalid max results.` 拒绝
 * （1、2、5、20 均正常）。`400` 按 `REST-8` 不重试也不切换密钥，因此放行 0 等于放出
 * 一个**每次搜索都必然失败**的取值；面板能存下它，用户却只会看到一个来自上游的
 * 400。取 1 是唯一不会自我否定的下界。已就此更正 `spec` 的 `CFG-4` 与 ticket `07`。
 */
export const MAX_RESULTS_MIN = 1;

/** `maxResults` 的上界：官方 `max_results` 的 `maximum`。 */
export const MAX_RESULTS_MAX = 20;

/** 搜索参数的默认值；未配置时逐项退回这里，与 Tavily 自己的默认一致。 */
export const SEARCH_PARAM_DEFAULTS = Object.freeze({
  searchDepth: 'basic',
  maxResults: 10,
  topic: 'general',
  includeAnswer: false,
});

/**
 * 抓取参数的默认值（`10`）。
 *
 * 与 Tavily 自己的默认一致：`basic` 与 `markdown`（官方参数表把这两项都标为默认）。
 * `markdown` 而不是 `text`，因为官方明确说 `text` 会**增加延迟**。
 */
export const FETCH_PARAM_DEFAULTS = Object.freeze({
  fetchDepth: 'basic',
  fetchFormat: 'markdown',
});

/**
 * 本插件的设置形状，同时就是本插件那条 loader 行的 `Config`。
 *
 * 每一项都带 `default`，因为宿主把「schema 默认值 → 组合 base → 用户层」依次解析后
 * 交回一个**完整**的对象；少了默认值，用户没碰过的项在解析结果里根本不存在，面板也
 * 就渲染不出一个可改的初值。
 *
 * 每一项都经 {@link volatile} 标记（DSH 0.1.7 起的硬要求）：宿主用 `volatileForm()`
 * 决定哪些字段进设置表单——根 schema 会递归进 `dict`，只保留标了 volatile 的子项，
 * 一个都没有的条目**根本不进 `describe()`**，也就没有可编辑的表单。它同时是「这个字段
 * 可以在运行期改」的声明，与 `applies: 'live'` 对应。
 *
 * @param schema - 宿主的 schema 构造器（`@deepseek-ai/schemastery`）。
 * @returns schema 对象。
 */
export function settingsSchema(schema) {
  return schema.object({
    searchEnabled: volatile(
      schema
        .boolean()
        .default(SEARCH_ENABLED_DEFAULT)
        .description('接管 web_search；关闭时转交 DSH 官方搜索提供方'),
    ),
    fetchEnabled: volatile(
      schema
        .boolean()
        .default(FETCH_ENABLED_DEFAULT)
        .description('接管 web_fetch；关闭时转交 DSH 内置的本地 HTTP 抓取器'),
    ),
    fetchDepth: volatile(
      schema
        .union([...EXTRACT_DEPTH_VALUES])
        .default(FETCH_PARAM_DEFAULTS.fetchDepth)
        .description('Tavily extract_depth：basic / advanced（每 5 个成功 URL 分别计 1 / 2 积分）'),
    ),
    fetchFormat: volatile(
      schema
        .union([...EXTRACT_FORMAT_VALUES])
        .default(FETCH_PARAM_DEFAULTS.fetchFormat)
        .description('Tavily format：markdown / text（text 会额外增加延迟）'),
    ),
    schedulingPolicy: volatile(
      schema
        .union([...SCHEDULING_POLICY_VALUES])
        .default(SCHEDULING_POLICY_DEFAULT)
        .description('调度策略：balance 按剩余余额降序，manual 按用户排定的顺序依次尝试'),
    ),
    searchDepth: volatile(
      schema
        .union([...SEARCH_DEPTH_VALUES])
        .default(SEARCH_PARAM_DEFAULTS.searchDepth)
        .description('Tavily search_depth：basic / advanced / fast / ultra-fast（advanced 计 2 积分）'),
    ),
    maxResults: volatile(
      schema
        .number()
        .min(MAX_RESULTS_MIN)
        .max(MAX_RESULTS_MAX)
        .step(1)
        .default(SEARCH_PARAM_DEFAULTS.maxResults)
        .description(`单次搜索最多取回的结果数（${String(MAX_RESULTS_MIN)}–${String(MAX_RESULTS_MAX)}）`),
    ),
    topic: volatile(
      schema
        .union([...TOPIC_VALUES])
        .default(SEARCH_PARAM_DEFAULTS.topic)
        .description('Tavily topic：general / news / finance'),
    ),
    includeAnswer: volatile(
      schema
        .boolean()
        .default(SEARCH_PARAM_DEFAULTS.includeAnswer)
        .description('请求 Tavily 生成一段答案，作为搜索结果的 content 返回'),
    ),
  });
}

/**
 * 把一个字段声明为「运行期可改」（volatile）。
 *
 * **不直接调 `.volatile()`，是刻意的。** 那个方法是 schemastery **3.18.3 起**才有的，
 * 而本插件实际解析到的可能是更旧的副本：profile 用 `nodeLinker: hoisted`，别的插件
 * （`dsh-git-worktree` 把 schemastery 写成 `dependencies: "3.18.2"`，精确锁死）带来的
 * 旧版本会被提升到 profile 顶层，而 `autoInstallPeers: false` 意味着我们这份 peer 不会
 * 另得一份嵌套副本——于是顶层那份就是我们的。
 *
 * 后果是**整个插件加载失败**：`Config` 在 `index.js` 顶层求值，一次 `TypeError` 就让
 * 模块 import 不进，`apply()` 没机会跑、提供方不注册，用户看到的是搜索彻底不可用
 * （`configured web provider "tavily" is not registered`），而 `COMPAT-2` 的能力探测
 * 也来不及上报任何东西。这正是 `PIN-5` 要避免的「全坏」。
 *
 * `extra()` 自 3.18.1 起就在，且是公开 API（见 `.d.ts` 的 `Schema.extra`）；它写进
 * `meta.volatile` 的效果与 `volatile()` 一致（`toJSON()` 同样保留该位），宿主
 * `volatileForm()` 与 `isVolatilePath()` 认的正是这个 meta 位。因此设置表单与面板写入
 * 在旧副本上照常工作。
 *
 * **一处真实差异，必须如实记住**：3.18.3 起 `volatile()` 会把字段解析成活动访问器
 * （`{ get(), [volatile.write]() }`），面板改完即时生效；旧副本上 `extra()` 只留 meta，
 * 解析结果是纯值，宿主 `_commitVolatile()` 找不到可写引用，**改动要重启才生效**。
 * 搜索与抓取本身不受影响——所以这条回落把「全坏」变成「半坏仍可用」。
 *
 * @param field - 已链式构造好的字段 schema。
 * @returns 标记了 volatile 的**新**字段（两个方法都是返回克隆，不改动入参）。
 */
function volatile(field) {
  return typeof field.volatile === 'function' ? field.volatile() : field.extra('volatile', true);
}

/**
 * 从**已解析的条目配置**读出当前设置。
 *
 * DSH 0.1.7 起设置就是本插件那条 loader 行的 `config`：loader 按上面的 schema 校验
 * 并补齐默认值，`apply(ctx, config)` 收到的就是它。旧模型里的 `ctx.settings.get(ns)`
 * 已经不存在。
 *
 * **仍然逐项复校验一次，而不是直接信任。** config 来自 profile patch
 * （`~/.dsh/profiles/<p>/cordis.patch.yml`）——一份用户可以直接编辑的文件。一个越界的
 * `maxResults: 21` 会被原样发给 Tavily 并换回一个 `400`；按 `REST-8`，那既不重试也不
 * 切换密钥，等于每一次搜索都注定失败。退回默认值至少让搜索继续工作，这正是 `PIN-5`
 * 的半坏仍可用语义。返回的对象按模块里声明的默认值逐项补齐，因此调用方不必再判
 * `undefined`——一个缺失的字段与一个显式写成默认值的字段，对搜索而言是同一件事。
 *
 * @param config - loader 解析后的条目配置，或任何形状可疑的同类对象。
 * @returns `{ searchEnabled, fetchEnabled, fetchDepth, fetchFormat, schedulingPolicy,
 *   searchDepth, maxResults, topic, includeAnswer }`。
 */
export function readSettings(config) {
  const raw = readConfig(config);
  return {
    searchEnabled: readBoolean(raw?.searchEnabled, SEARCH_ENABLED_DEFAULT),
    fetchEnabled: readBoolean(raw?.fetchEnabled, FETCH_ENABLED_DEFAULT),
    fetchDepth: readEnum(raw?.fetchDepth, EXTRACT_DEPTH_VALUES, FETCH_PARAM_DEFAULTS.fetchDepth),
    fetchFormat: readEnum(raw?.fetchFormat, EXTRACT_FORMAT_VALUES, FETCH_PARAM_DEFAULTS.fetchFormat),
    schedulingPolicy: readEnum(raw?.schedulingPolicy, SCHEDULING_POLICY_VALUES, SCHEDULING_POLICY_DEFAULT),
    searchDepth: readEnum(raw?.searchDepth, SEARCH_DEPTH_VALUES, SEARCH_PARAM_DEFAULTS.searchDepth),
    maxResults: readBoundedInteger(
      raw?.maxResults,
      MAX_RESULTS_MIN,
      MAX_RESULTS_MAX,
      SEARCH_PARAM_DEFAULTS.maxResults,
    ),
    topic: readEnum(raw?.topic, TOPIC_VALUES, SEARCH_PARAM_DEFAULTS.topic),
    includeAnswer: readBoolean(raw?.includeAnswer, SEARCH_PARAM_DEFAULTS.includeAnswer),
  };
}

/**
 * 把搜索参数投影成发给 Tavily 的那几个字段（`CFG-3`）。
 *
 * 只挑出搜索本身需要的三项；`maxResults` 不在这里，因为它的最终值还取决于调用方
 * 在这次请求里要多少条（见 `effectiveMaxResults`）。
 *
 * @param settings - {@link readSettings} 的结果。
 * @returns `{ searchDepth, topic, includeAnswer }`。
 */
export function searchParamsOf(settings) {
  return {
    searchDepth: settings.searchDepth,
    topic: settings.topic,
    includeAnswer: settings.includeAnswer,
  };
}

/**
 * 发给 Tavily 的 `max_results`（`CFG-3`、`CFG-4`）。
 *
 * 取**用户配置值**与**本次调用方要的条数**中的较小者。两者都是真实存在的上界，所以
 * 这没有新增任何限制；它只是不向 Tavily 索取一份马上就要被 seam 丢掉的结果。宿主
 * 的 `dsh-tool-web` 总会带上 `maxResults`，因此实际上这个设置扮演的是「上限」：
 * 把它调小能少取几条，调大不会让调用方拿到更多（seam 仍按请求数截断）。
 *
 * 调用方没给（`undefined`）时按配置值发；这正是「`maxResults` 由 seam 的
 * `capSources` 做第二次截断」里属于本插件的那一次。
 *
 * @param configured - 设置里的 `maxResults`；已由 {@link readSettings} 保证落在区间内。
 * @param requested - `WebSearchRequest.maxResults`。
 * @returns 正整数。
 */
export function effectiveMaxResults(configured, requested) {
  if (!Number.isInteger(requested)) return configured;
  return Math.min(configured, requested);
}

/** 取配置对象本身；不是对象时返回 `undefined`，让每一项各自退回默认值。 */
function readConfig(source) {
  return source !== null && typeof source === 'object' ? source : undefined;
}

/** 读一个布尔项；不是布尔时用默认值。 */
function readBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/** 读一个枚举项；不在词表内时用默认值。 */
function readEnum(value, allowed, fallback) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback;
}

/** 读一个整数项；不是整数或越界时用默认值。 */
function readBoundedInteger(value, min, max, fallback) {
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
}
