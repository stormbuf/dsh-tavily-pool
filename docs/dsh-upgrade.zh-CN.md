# 把本插件重适配到新的 DSH 版本

[English](./dsh-upgrade.md) | **简体中文**

DeepSeek Harness 处于预览期，其插件接口会随版本变动。本插件围绕一个思路构建：
**所有宿主相关知识都活在 `lib/dsh/` 里**，因此一次破坏性变更的代价是一个目录，而不是整个代码库。

| 已测试版本 | `@deepseek-ai/dsh-*` `0.1.7-rc.2`，`@deepseek-ai/cordis` `4.0.4` |
|---|---|
| 依赖 | `package.json` → `peerDependencies` 列出的包 |
| 声明区间 | 宿主包**只设下限** —— 见[版本区间](#版本区间) |

升级若弄坏了什么，先读失败信息：插件在**加载时探测宿主**，按名字报出**哪一项**能力缺失，
而不是等到第一次搜索才失败。那条消息通常已足够定位下面该走哪一行。

## 绝不该改动的那一层

以下模块 **不** import 任何 `@deepseek-ai/*` 包，且无需 harness 即可在 `node:test` 下运行。
若一次升级迫使你改动这里，那是设计出了问题，不是升级出了问题：

| 模块 | 负责 |
|---|---|
| `lib/constants.js` | id、端点、超时、默认值 |
| `lib/tavily.js` | Tavily REST 请求/响应形状 |
| `lib/pool.js` | 密钥池文件、原子写、脱敏、密钥编辑 |
| `lib/scheduler.js` | 余额排序、硬排除、有界等待 |
| `lib/health.js` | 失败分类、冷却、额度耗尽/永久失效状态 |
| `lib/attempts.js` | 一次请求内的跨密钥故障切换 |
| `lib/settings.js` | 设置形状与默认值（schema 本身与宿主无关） |
| `lib/usage.js` | 余额刷新、`/usage` 配额、月起始的探测窗口 |
| `lib/panel.js` | 面板的状态投影与命令执行（宿主无关：既不认识 `Request` 也不认识 `Response`） |

`test/compat-core.test.js` 机械执行该规则——任一所列文件长出宿主 import 即失败；它同时断言
**每个** `lib/*.js` 都已被归类，因此新建的内核模块若没人加进上面那张表，会在测试里失败，而不是
悄悄逃出这条规则。（`lib/client.js` 是唯一的例外：它是一份浏览器脚本而不是模块，测试里把它
显式列为浏览器半边。）

## 作业清单

按顺序逐条走；前几项覆盖了几乎全部破坏。

### 1. seam 形状 —— `WebSearchProvider` / `WebFetchProvider`

**看哪里：** `dsh-web/lib/types/types.d.ts`
**改哪个模块：** `lib/dsh/search-provider.js`

确认两个提供方接口仍有 `id`、`available()`、`search()` / `fetch()`，且请求/结果类型仍带有
本插件读写的字段：

- `WebSearchRequest.query`、`.maxResults`
- `WebSearchResult.sources[]`、`.content?`、`.truncated`
- `WebFetchBody` 仍以 `kind` 作可辨识联合，且分支里仍有 `'text'`

### 2. 选择语义 —— `available()` 恒为 `true` 的原因

**看哪里：** `dsh-web/lib/index.js` 的 `resolveProvider`
**改哪个模块：** `lib/dsh/search-provider.js`（若结论变了，改 `available()` 的注释）

插件在 `cordis.patch.yml` 里把自己 pin 住，因此它活在**「配置了 id、已注册、却不可用 → 硬抛」**
这条规则之下，而不是回落。确认该规则仍然成立：

- 已配置 + 已注册 + `available()` → 用它
- 已配置 + 未注册 → `WEB_PROVIDER_CONFIGURED_MISSING`
- 已配置 + 已注册 + 不可用 → `WEB_PROVIDER_CONFIGURED_UNAVAILABLE`

**若 `available()` 获得了回落语义**，那它就可以开始反映真实状态了。在那之前它必须继续
返回 `true`，且所有判断都必须留在 `search()` 内部。

### 3. patch 语义 —— 两个字段都要写全的原因

**看哪里：** `cordis-plugin-include/lib/index.js` 的 `applyEntryPatches`
**改哪个模块：** `cordis.patch.yml`

patch 遍历器对它找到的每个键做赋值（`target[key] = value`），因此给 `config` 赋值会**整体替换
该对象**：被省略的字段从合成后的行里消失，而不是从基线层保留下来。确认这一点仍然成立——
已验证方式是对基线的 `web` 行直接运行宿主自己的 `applyEntryPatches`，以及
`dsh --profile <p> --dump-config`。若它变成了深合并，`cordis.patch.yml` 里的注释就不再正确；
两种情况下写全两个字段都是对的。

> 正是这个区别让「漏写一个字段」变得危险：丢失显式 pin 会让 seam 退回自动选择，而那里
> 存在第二个可用提供方时给出的是 `WEB_PROVIDER_AMBIGUOUS`，不是用户配置的那个提供方。

### 4. context 服务访问 —— 曾经弄坏过本插件的陷阱

**看哪里：** `cordis/lib/index.js` 的 `ReflectService.handler.get`
**改哪个模块：** `lib/dsh/read-service.js`

context proxy 有两种语义不同的读取方式：

- `ctx.someService` 会**抛出** `cannot get property "x" without inject`，除非读取方 fiber
  在 `inject` 里声明过它；
- `ctx.get('someService')` 则返回 `undefined`——但**只对本 fiber 隔离作用域内可见的服务**。
  它并不是它自己的类型文档所宣称的那种「跨边界读取」。

一切**探测**都必须用反射写法，否则「能力缺失」会被报成「崩了」而不是「缺了哪项能力」。
这一点已在 `lib/dsh/read-service.js` 实现；请确认该陷阱仍然存在，且没有代码重新开始用直接
属性读取。

**2026-09-19 用探针插件在隔离的 `dsh web` 实例里实测：**

| 插件上的声明 | `settings` | `connection` | `credentials` | `clientModules` | `launchEnvironment` | `dshHomePath` |
|---|---|---|---|---|---|---|
| 什么都不声明 | undefined | undefined | undefined | object | object | function |
| `inject: ['web']` | undefined | undefined | undefined | object | object | function |
| `inject: [三项全写]` | object | object | object | object | object | function |
| `ctx.inject([三项], cb)` | object | object | object | object | object | function |

本插件需要的三项——`settings`、`connection`、`credentials`——**不在**普通 fiber 的作用域里，
于是 `ctx.get` 对它们安静地返回 `undefined`：旧模型下这意味着设置命名空间从未注册、面板路由一条
也没挂上；0.1.7 下同一种失明表现成「每一次面板写入都报『宿主没有 settings 服务』」。
它们必须经 `ctx.inject([name], callback)` 取得，那个回调拿到的子 fiber 里该服务可见
（`lib/dsh/host-services.js`）。

**不要**改为把它们写进插件自己的 `inject` 列表：那张表是全有或全无的（Cordis 只在声明的服务
全部可用时才加载插件），宿主缺任何一项都会连搜索一起失去——与 `PIN-5` 正好相反。

与之配套的两条时序事实（实测，毫秒为相对进程启动）：

```
apply:start @+817   apply:end @+817   microtask @+1417
setTimeout(0) @+3373                   inject:settings @+3385
```

注入回调要等整个 profile 组合完成才跑，因此**同步探测与固定延时都看不见那三项**。能力探测
因此挂在真实事件上（每项服务就绪时、第一次搜索时），而面板读到的那份是每次**当场探测**的。

**升级时检查：** 跑 `test/dsh-host-services.test.js`。它的宿主替身**刻意比真实宿主更严格**
（`get` 只返回注入过的服务），因此隔离语义一变，失败会出现在那里，而不是表现为面板悄悄消失。

### 5. 本插件直接构造的回落目标

**看哪里：** `dsh-web-search-deepseek` 与 `dsh-web-fetch-http` 的公开导出。
**改哪个模块：** 两个回落都在 `lib/dsh/fallback.js`

搜索回落已在 `lib/dsh/fallback.js` 落地：它直接构造 `DeepSeekSearchProvider`，因为回落路径
正是用户关掉本插件后所得到的东西。检查：

- `DeepSeekSearchProvider` 与 `WEB_SEARCH_DEEPSEEK_SETTINGS_NAMESPACE` 仍从该包导出；
- 它的构造签名仍是「接收一个返回选项对象的 thunk」；
- `@deepseek-ai/dsh-credentials` 仍导出 `credentialRef` / `isCredentialRefName`（前者在引用
  不合语法时会抛，因此必须先用后者判断）；
- `@deepseek-ai/dsh-launch-environment` 仍导出 `launchEnvironmentOf`，且快照的 `get(name)`
  仍返回 `{ value, source }`；
- `resolveOptions` 的**副作用**仍在：选项对象上带着 `recordRequest`，提供方在发请求前会
  调用它，向会话追加一条 `web/deepseek-search-llm-request` 事件。ticket `22` F1 把它补进了
  本插件的副本；`test/dsh-fallback.test.js` 会把本插件的选项键集与官方源码机械对账，上游
  新增字段会让那条用例变红。注意读法是 `readService(ctx, 'agents')`——`agents` 不属于需要
  `inject` 的那三项（耦合点 19），但它只在真实请求在途时才保证 active，而 `recordRequest`
  正好是那一刻跑的；
- **本插件复刻的官方默认值未变** —— `apiKeyEnv: DEEPSEEK_API_KEY`、
  `baseURL: https://api.deepseek.com/anthropic/v1`、`model: deepseek-v4-flash`、
  `apiVersion: 2023-06-01`、`maxTokens: 4096`、`maxUses: 5`，以及 `DEEPSEEK_SEARCH_BASE_URL`
  这个端点覆盖变量。官方包的 `resolveOptions` 没有导出，所以这些值是抄来的；一旦它们漂移，
  只有「用户什么都没配」那一档会与官方不一致，而那一档本来就会以凭据缺失响亮失败。

抓取回落（ticket `10`）只在 `lib/dsh/fallback.js` 的 `officialFetchProvider()` 里。它比搜索
那一条简单得多——官方抓取器不需要凭据，因此没有 `CFG-5` 那两档。检查三点：

- `HttpFetchProvider` 与 `DEFAULT_USER_AGENT` 仍从包根导出。**`publicHttpNetwork` 不在其中**：
  它只在源码里导出，`package.json` 的 exports 只映射 `./src/*` 与 `./package.json`，没有任何
  子路径能到达包根的 `lib/index.js`。因此构造时**省略第二个参数**，让官方包自己填默认解析器
  （构造签名的默认值就是 `publicHttpNetwork.resolve`，行为因此一致）。ticket `10` 原先写的
  「取自已导出的 `publicHttpNetwork.resolve`」不成立，已在该票的 Comments 里更正。
- **本插件复刻的四项限值未变**：`maxResponseBytes: 5_000_000`、`maxBodyChars: 100_000`、
  `timeoutMs: 30_000`、`maxRedirects: 5`（第五项 `userAgent` 取的是导出的常量）。
  这四项在包里只存在于 schema 的 `.default(...)` 里，只能照抄。
- `test/dsh-fetch-provider.test.js` 直接读**官方包的 `Config` schema** 逐字段比对，因此上游
  一改默认值它就红，而不必等人工复核这一节。

### 6. 宿主工具预算 —— 宿主真正武装的那条 deadline

**看哪里：** `dsh-tools`（`get(name, scope)`）、`dsh-tool-call-timeout-policy`
（`ctx.tools.get(exec.name, exec.agent)?.timeoutMs`）、`dsh-tool-web`（`web_search` /
`web_fetch` 定义上的 `timeoutMs`，来自 `searchTimeoutMs` / `fetchTimeoutMs`）。
**改哪个模块：** `lib/dsh/host-budget.js`

两条路径的总预算都按宿主**真正绑定**的值折算，而不是按常量（ticket `22` F2）。读错它换来的
不是「略微超时」：宿主的 deadline 先到时，模型看到的是一句
`tool call timed out after <n>ms`，而本插件手里那条上游的真实错误就此丢失。

检查 `ctx.tools.get(name)` 仍能解析出工具定义、且定义上仍带数值型 `timeoutMs`；检查 timeout
policy 仍以 `?.timeoutMs` 读它、缺失时不武装；检查工具名仍是 `web_search` / `web_fetch`。
`test/budgets.test.js` 会把本插件的常量与宿主自己的组合文件、包 schema 机械对账，并断言折算后
的两条预算都严格早于宿主 deadline——宿主安装根定位不到时它**响亮失败而不是跳过**，自动找不到
时可用 `DSH_HOST_ROOT` 指定。

`tools` 是经插件的 context 视图、**不带 agent scope** 读的：提供方在请求时手里没有 agent，
猜一个只会读到另一个 agent 的预算。读取结果如实报成 `host` / `unbound` / `unavailable`，
因此「退回了常量」这件事是可观察的，而不是静默的。

### 7. 设置模型

**看哪里：** `dsh-settings`（`settings` 服务）、`dsh-app-boot`（`evaluatePluginCompatibility`），
以及 `@deepseek-ai/cordis` 里条目配置的解析。
**改哪个模块：** `index.js`（`Config` 导出）、`lib/dsh/settings.js`、`lib/settings.js`

DSH 0.1.7 把整个模型换掉了。设置是**本插件自己那条 loader 行的配置**，不再是插件注册的命名空间：

- 入口模块导出 `Config`（schemastery schema），`apply(ctx, config)` 收到解析后的配置。旧模型里
  的 `ctx.settings.register(ns, schema)` 与 `get(ns)` 都已不存在；
- **只有带 `.volatile()` 的字段会进表单。** `dsh-settings` 的 `volatileForm()` 递归根 schema 的
  `dict`、只保留 volatile 子项；一个都没有的条目**根本不进 `describe()`**——没有设置页，也不报错；
- volatile 字段解析出来是**活动访问器**（`{ get(), [volatile.write]() }`）而不是纯值，要用
  `config.x.get()` 读（官方包就是这么写的）。访问器正是 `applies: 'live'` 的实现方式：面板写入落
  在同一个访问器上，于是下一次读取就看到新值，**无需重载插件**。`lib/dsh/settings.js` 负责把它
  摊平成纯对象交给与宿主无关的 `lib/settings.js`；
- 条目身份是 **profile 条目 id**（`entry.options.id`），也就是 `name` 导出与 `cordis.patch.yml`
  里那一行的 `id`。`ctx.settings.update(entryId, patch, expectedRevision?)` 写入 profile patch；
  面板需要的成员只有这一个；
- 读**别人**的条目配置（回落路径要读官方 `web-search-deepseek`）走 `ctx.settings.describe()`：它
  返回每个可配置条目的已解析值，键是 `ns`。不传 `redactSecrets` 时不脱敏；它会遍历全部条目，
  因此只在回落路径上调用，不要每次搜索都调。

`test/settings-stub.mjs` 同时复刻了 schema 校验（用**同一份** `settingsSchema()`）与 volatile
访问器那条活链路，单测因此压的是真实形状，而不是一个纯对象。

**`schemastery` 本身是运行时依赖，这是刻意的**（ADR-0003 耦合点 24）。它是「宿主包全走
`peerDependencies`」的**唯一**例外。profile 用 `nodeLinker: hoisted` 时，若别的插件把一份更旧的
schemastery 精确锁住（`dsh-git-worktree` 就是 `3.18.2`），那份副本会被提升到顶层交给我们；而
`volatile()` 是 **3.18.3 起**才有的——`Config` 在模块作用域求值，于是 import 本身就抛错，提供方
从未注册。声明到 `dependencies` 并把下限抬到 `^3.18.3`，pnpm 才**必须**给本包另建一份嵌套副本。

重适配时逐条核对三件事：

1. **`volatile()` 是否还在，`extra('volatile', true)` 是否仍写同一个 `meta.volatile` 位？**
   `lib/settings.js` 优先用 `.volatile()`、缺失时退回 `extra()`（`COMPAT-7`）。若那个 meta 键改了名，
   两条路径会一起失效，症状是设置项**静默消失**。
2. **真实 profile 上解析到的版本是否真的 ≥3.18.3？** 用
   `node -e "console.log(require('<profile>/node_modules/@deepseek-ai/schemastery/package.json').version)"`
   查。单测解析的是本仓库自己的 devDependency（3.18.4），所以**测试全绿并不能证明运行期那份够新**
   ——2026-09-27 那次事故正是这个缺口。
3. **解析出的 config 是否仍是活动访问器？** 在真正陈旧的副本上回落给出的是纯值，`_commitVolatile()`
   找不到引用，面板改动需重启才生效。搜索与抓取照常工作，只有热更新这一项不生效。

### 8. 清单字段

**看哪里：** `dsh-package-manifest/lib/types/types.d.ts` 的 `DshManifest` 接口。
**改哪个模块：** `package.json`

检查 `dsh.bundle.patch` / `dsh.client` 是否新增了必填的兄弟字段。客户端那一半对面板 ticket
有影响：`dsh.client` 要求 `exports["./client"]` 存在，且 bundle id 必须等于包名。

### 9. 客户端模块协议（仅面板 ticket）

**看哪里：** `dsh-web-frontend/dist/assets/index-*.js`，搜 `PLATFORM_MODULES`（`test/client-card.test.js`
直接解析宿主产物对账，换表即红）。
**改哪个模块：** `lib/client.js`

种子模块表精确列出了零构建 bundle 可以 `require` 哪些说明符。若面板用到的一项被移除，
卡片就会加载失败。本卡片目前用三个：`react`、`react-dom`（批量添加的弹层经它的
`createPortal` 挂到 `document.body`）与 `@deepseek-ai/dsh-client-ui-primitives`
（`Switch` / `Tag` / `IconChevronDownOutline14`）。

**挂载点是另一半。** 0.1.7 把插件配置页移到了侧栏 Plugins 页：卡片注册进
`plugins.row.config`，key 是 **`<包名>#<行 id>`**（`dsh-tavily-pool#tavily-pool`）——旧的
`settings.plugin.item`（key 为设置命名空间）在宿主里已经不存在。契约在
`dsh-client-ui-plugin-manager/lib/types/client/slot-contract.d.ts`。注册到宿主没有声明的 slot
**不会报错**，卡片只是永远不渲染——这正是 slot 名与 key 在 `test/client-card.test.js` 里被断言的原因。

条目收到的是 `PluginConfigViewProps`（`view: 'summary' | 'page'`，外加可选的 `form`：宿主那份
配置快照与 `mutate`）。本卡片对 `page` 渲染整张卡片、对 `summary` 只回一行，并且仍经自己的面板
路由（`ctx.settings.update`）写设置，而不是走 `form.mutate`。

## 版本区间

`package.json` 对宿主包**只设下限**（`>=0.1.5-rc.2`），Cordis 保留主版本上限
（`>=4.0.2 <5`）。

上限是 `0.3.1` 放开的。DSH 0.1.7 起在 profile 组合阶段多了一道硬闸门
（`@deepseek-ai/dsh-app-boot` 的 `evaluatePluginCompatibility()`）：它拿运行版本逐个校验
`@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` 这些 peer，一旦不匹配就在**任何代码加载之前整包
跳过**。区间停在 `<0.1.6` 时，每一个晚于 `0.1.6` 的 DSH 版本都会让插件静默消失——提供方没
注册、pin 没生效、设置卡片不存在。**一个过期的上限比没有上限更糟**：它把「可能需要重适配」
变成了「悄无声息地没了」。

被它替换掉的那条纪律仍然成立，只是下沉了一层：插件继续在加载时探测宿主能力并指名缺了哪一
项，因此不兼容的版本会在**真正坏掉的第一件事**上响亮失败，而不是干脆不挂载。`engines.dsh`
用同样的下限做声明性表达；目前没有任何 DSH 读取方强制它。

两件事要记住：

- 预发布版本只会被点名它的区间匹配。`^0.1.5` **不**匹配 `0.1.5-rc.2`；要写
  `>=0.1.5-rc.2`。
- `pnpm`（`dsh plugin add` 转发到的就是它）不会自动安装 peer。这里的 peer 区间是文档与
  警告来源，不是安装机制。

验证一个新版本之后**不再需要动区间**：更新 README 的已测试版本行与上面那张表即可——两者是
同一个承诺，必须一起改。只有当你决定不再支持更旧的版本时，才抬高下限。

## 升级之后

1. `npm test` —— 与宿主零耦合的内核必须**无需任何改动**即保持全绿。
2. 带真实密钥运行 `node test/live/seam-check.mjs` —— 证明 seam 能解析到被 pin 的提供方，
   且一次真实搜索能正确映射回来。
3. 带真实密钥运行 `node test/live/panel-and-toggles.mjs` —— 证明开关即时生效、回落路径可用，
   且插件半坏时搜索仍能服务。
4. 运行 `node test/live/panel-browser-check.mjs` —— 在真实 headless Chrome 里渲染设置卡片。
   单测对着 React 替身执行组件、断言元素树，但**看不见渲染**；曾有一次 CSS 类名撞车通过了
   全部单测而真机卡片不可用。
5. 重启 harness，通过界面跑一次真实的 `web_search`。只存在于运行中 harness 里的行为无法用
   单测证明，而每次升级都会让上一次的验证结论作废。
