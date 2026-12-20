/**
 * 搜索参数（`CFG-3`、`CFG-4`）。
 *
 * `searchParamsOf` 与 `effectiveMaxResults` 是纯函数，因此这里直接覆盖；而「改完之后
 * 下一次搜索真的带上了新值」那条链路属于入口，由 `entry.test.js` 压真实往返。
 */

import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import schemaBuilder from '@deepseek-ai/schemastery';

import {
  MAX_RESULTS_MAX,
  MAX_RESULTS_MIN,
  SEARCH_DEPTH_VALUES,
  SEARCH_ENABLED_DEFAULT,
  SEARCH_PARAM_DEFAULTS,
  TOPIC_VALUES,
  effectiveMaxResults,
  readSettings,
  searchParamsOf,
  settingsSchema,
} from '../lib/settings.js';

/**
 * 从一个裸值读出设置。
 *
 * DSH 0.1.7 起设置就是 loader 解析后的条目配置，因此这里直接递那个对象——旧模型里
 * 「服务 + 命名空间」的两段式已经不存在。
 */
function read(raw) {
  return readSettings(raw);
}

describe('CFG-3：搜索参数可配置', () => {
  test('默认值与 Tavily 自己的默认一致，但抓取开关默认关闭', () => {
    assert.deepEqual(read(undefined), {
      searchEnabled: true,
      // 抓取默认关闭（2026-09-20 决定）：搜索与抓取走两条不同的上游路径，抓取由
      // `/extract` 承担、额度口径独立；用户装本插件通常是为了搜索，让抓取默认跟随接管
      // 等于替他做了一个没要求的额度消耗决定。
      fetchEnabled: false,
      fetchDepth: 'basic',
      fetchFormat: 'markdown',
      schedulingPolicy: 'balance',
      searchDepth: 'basic',
      maxResults: 10,
      topic: 'general',
      includeAnswer: false,
    });
  });

  test('已显式配置过 fetchEnabled 的用户保留自己的选择，默认值只作用于从未设置过的配置', () => {
    assert.equal(read({ fetchEnabled: true }).fetchEnabled, true, '显式打开的人不受默认值改动影响');
    assert.equal(read({ fetchEnabled: false }).fetchEnabled, false);
  });

  test('用户取值被原样读出', () => {
    const settings = read({
      searchEnabled: false,
      searchDepth: 'advanced',
      maxResults: 3,
      topic: 'news',
      includeAnswer: true,
    });

    assert.equal(settings.searchDepth, 'advanced');
    assert.equal(settings.maxResults, 3);
    assert.equal(settings.topic, 'news');
    assert.equal(settings.includeAnswer, true);
  });

  test('SCHED-7：调度策略在读取时重新校验，越界值退回默认', () => {
    assert.equal(read({ schedulingPolicy: 'manual' }).schedulingPolicy, 'manual');
    assert.equal(read({ schedulingPolicy: 'balance' }).schedulingPolicy, 'balance');
    // settings.yaml 可以直接编辑，因此这里必须守住：一个不认识的策略会落进调度器
    // `policy === 'manual'` 的判断之外，也就是静默退回余额优先——那不算坏，但用户会以为
    // 自己选的策略生效了。
    assert.equal(read({ schedulingPolicy: 'random' }).schedulingPolicy, 'balance');
    assert.equal(read({ schedulingPolicy: 42 }).schedulingPolicy, 'balance');
  });

  test('投影成发给 Tavily 的那三项', () => {
    const params = searchParamsOf(read({ searchDepth: 'fast', topic: 'finance', includeAnswer: true }));

    assert.deepEqual(params, { searchDepth: 'fast', topic: 'finance', includeAnswer: true });
    assert.equal('maxResults' in params, false, 'maxResults 另行折算，不在这里');
  });
});

describe('CFG-4：非法取值退回默认值', () => {
  test('四个 searchDepth 取值全部被接受', () => {
    for (const depth of SEARCH_DEPTH_VALUES) {
      assert.equal(read({ searchDepth: depth }).searchDepth, depth);
    }
  });

  test('三个 topic 取值全部被接受', () => {
    for (const topic of TOPIC_VALUES) {
      assert.equal(read({ topic }).topic, topic);
    }
  });

  test('词表外的枚举退回默认值', () => {
    assert.equal(read({ searchDepth: 'deep' }).searchDepth, SEARCH_PARAM_DEFAULTS.searchDepth);
    assert.equal(read({ topic: 'sports' }).topic, SEARCH_PARAM_DEFAULTS.topic);
    assert.equal(read({ searchDepth: 42 }).searchDepth, SEARCH_PARAM_DEFAULTS.searchDepth);
  });

  test('越界或非整数的 maxResults 退回默认值', () => {
    for (const maxResults of [0, -1, MAX_RESULTS_MAX + 1, 2.5, Number.NaN, '10', null]) {
      assert.equal(
        read({ maxResults }).maxResults,
        SEARCH_PARAM_DEFAULTS.maxResults,
        `${JSON.stringify(maxResults)} 不得原样发给 Tavily：它会被以 400 拒绝，而 400 不重试也不切换密钥`,
      );
    }
  });

  test('区间两端是合法取值', () => {
    assert.equal(read({ maxResults: MAX_RESULTS_MIN }).maxResults, MAX_RESULTS_MIN);
    assert.equal(read({ maxResults: MAX_RESULTS_MAX }).maxResults, MAX_RESULTS_MAX);
  });

  test('下界是 1 而不是官方 OpenAPI 写的 0', () => {
    assert.equal(MAX_RESULTS_MIN, 1, '实测 max_results: 0 被上游以 400 Invalid max results. 拒绝');
  });

  test('非布尔的 includeAnswer 退回默认值', () => {
    assert.equal(read({ includeAnswer: 'yes' }).includeAnswer, false);
  });
});

describe('effectiveMaxResults：用户配置与调用方请求取较小者', () => {
  test('调用方要得更少时听调用方的', () => {
    assert.equal(effectiveMaxResults(20, 5), 5);
  });

  test('调用方要得更多时听用户配置的', () => {
    assert.equal(effectiveMaxResults(3, 20), 3, '配置的语义是「上限」：调大它不会让调用方拿到更多');
  });

  test('调用方没给时按配置值发', () => {
    assert.equal(effectiveMaxResults(7, undefined), 7);
    assert.equal(effectiveMaxResults(7, null), 7);
    assert.equal(effectiveMaxResults(7, 2.5), 7, '非整数不算一个有效的请求上限');
  });
});

describe('COMPAT-7：volatile 标记在缺少 .volatile() 的 schemastery 上回落', () => {
  /**
   * 在「原型上没有 `.volatile()`」的构造器上跑一段构造。
   *
   * 这不是假想的形状：`volatile()` 是 schemastery **3.18.3 起**才有的，而 3.18.1 / 3.18.2
   * 只有 `extra()`。profile 里别的插件（`dsh-git-worktree` 精确锁 `3.18.2`）会把这样一份
   * 旧副本提升到顶层，本插件于是真的会解析到它——2026-09-27 的事故就是如此。
   *
   * 做法是**临时摘掉原型上的方法**，而不是包一层替身：schema 实例本身是可调用的函数，
   * 用 `Object.create()` 包一层会把它变成普通对象，那样测的就不是真形状了。
   */
  function withoutVolatile(build) {
    const prototype = Object.getPrototypeOf(schemaBuilder.boolean());
    const saved = prototype.volatile;
    delete prototype.volatile;
    try {
      return build();
    } finally {
      prototype.volatile = saved;
    }
  }

  test('构造器确实没有 .volatile()（否则下面的用例测不到东西）', () => {
    // 先证明替身是忠实的：摘掉之后必须真的取不到该方法。
    withoutVolatile(() => {
      assert.equal(
        typeof schemaBuilder.boolean().volatile,
        'undefined',
        '替身没有真正摘掉 volatile，COMPAT-7 整组用例会变成空转',
      );
    });
    assert.equal(
      typeof schemaBuilder.boolean().volatile,
      'function',
      '摘掉之后必须还原，否则会污染同进程里的其他用例',
    );
  });

  test('九个字段全部标上 volatile，即使构造器没有 .volatile()', () => {
    // 判据是 `meta.volatile` 这个位本身：宿主 `volatileForm()` 与 `isVolatilePath()`
    // 认的就是它，而 `extra('volatile', true)` 写的正是同一个位。
    const schema = withoutVolatile(() => settingsSchema(schemaBuilder));
    const fields = Object.keys(schema.dict ?? {});

    assert.equal(fields.length, 9, '设置字段应当仍是九个');
    for (const field of fields) {
      assert.equal(
        schema.dict[field].meta?.volatile,
        true,
        `${field} 未标 volatile——宿主会把它整条从设置表单里丢掉，且不报错`,
      );
    }
  });

  test('回落后的 schema 经 toJSON 往返仍保留 volatile', () => {
    // 宿主 `plainSchema()` 用 `new z(schema.toJSON())` 重建表单 schema，因此这个位必须
    // 能挺过一次序列化；挺不过去的症状是「设置页字段凭空少了几项」。
    const schema = withoutVolatile(() => settingsSchema(schemaBuilder));
    const rehydrated = new schemaBuilder(schema.toJSON());

    for (const field of Object.keys(rehydrated.dict ?? {})) {
      assert.equal(
        rehydrated.dict[field].meta?.volatile,
        true,
        `${field} 的 volatile 位在 toJSON 往返后丢失`,
      );
    }
  });

  test('回落路径下取值仍是正确的默认值', () => {
    // 无论解析结果是纯值还是活动访问器，**值本身**都必须是正确的默认值——搜索与抓取读的
    // 就是它。这里按访问器语义取值，因此两种形态都能覆盖（现代版本给访问器，真正陈旧的
    // 副本给纯值）。
    const schema = withoutVolatile(() => settingsSchema(schemaBuilder));
    const parsed = schema({});
    const value = (field) => (typeof field?.get === 'function' ? field.get() : field);

    assert.equal(value(parsed.searchEnabled), SEARCH_ENABLED_DEFAULT);
    assert.equal(value(parsed.maxResults), SEARCH_PARAM_DEFAULTS.maxResults);
    assert.equal(value(parsed.fetchEnabled), false, '抓取开关默认关闭');
  });

  test('回落用的是公开 API extra()，不是内部字段', () => {
    // `extra()` 自 3.18.1 起就在 `.d.ts` 里（`Schema.extra`），写进的是 `meta.volatile`
    // ——宿主 `volatileForm()` / `isVolatilePath()` 认的正是这个位。用公开 API 而不是
    // 直接改 `meta`，是为了不碰未导出的内部结构（`docs/adr/0003` 的「禁止越界」）。
    const schema = withoutVolatile(() => settingsSchema(schemaBuilder));

    assert.equal(schema.dict.searchEnabled.meta.volatile, true);
    assert.equal(schema.dict.maxResults.meta.volatile, true);
  });

  test('有 .volatile() 时优先用它，而不是退回 extra()', () => {
    // 3.18.3 起 `.volatile()` 会把字段解析成活动访问器，是「面板改完即时生效」的实现方式；
    // 回落只该在没有它的时候发生，否则我们会白白丢掉那条语义。
    const parsed = settingsSchema(schemaBuilder)({});

    assert.equal(
      typeof parsed.searchEnabled?.get,
      'function',
      '当前 schemastery 有 .volatile()，解析结果应当是活动访问器而非纯值',
    );
    assert.equal(parsed.searchEnabled.get(), SEARCH_ENABLED_DEFAULT);
  });

  test('3.18.3+ 上两条路径等价——回落不会在现代版本上丢语义', () => {
    // 这是回落方案成立的前提：在真正带 `.volatile()` 的库上，`extra('volatile', true)`
    // 与 `.volatile()` 写出**完全相同**的 meta，并同样产生活动访问器。因此回落只在
    // 真正陈旧的副本上才表现为热更新失效，而不是在所有版本上都悄悄削弱自己。
    const viaMethod = schemaBuilder.boolean().default(true).volatile();
    const viaExtra = schemaBuilder.boolean().default(true).extra('volatile', true);

    assert.deepEqual(viaMethod.meta, viaExtra.meta, '两条路径写出的 meta 必须一致');

    const a = schemaBuilder.object({ x: viaMethod })({});
    const b = schemaBuilder.object({ x: viaExtra })({});
    assert.equal(typeof a.x?.get, 'function');
    assert.equal(typeof b.x?.get, 'function', 'extra() 在现代版本上同样产生活动访问器');
  });
});
