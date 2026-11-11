/**
 * `host/runtime.ts` 的目录过滤测试：勾选表决定哪些模型发给 DSH，顺序保持上游。
 *
 * 这个不变量的价值在别处：`llm/adapter.ts` 把目录原样交给 pi-ai，DSH 的选择器
 * 按声明顺序列出模型。这里若改变了顺序或让条目对象被重建，选择器就会出现
 * 「勾了没生效」「上游新加的字段丢了」这类只能从界面上看出来的问题。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { filterEnabledModels, withClientCatalog, withModelGears } from '../src/host/runtime.ts';
import { MODEL_GEARS } from '../src/constants.ts';
import type { GatewayModel } from '../src/protocol/client.ts';

/** 造一条目录条目，只填顺序与过滤断言用得到的字段。 */
function model(id: string): GatewayModel {
  return { id, name: id, contextWindow: 1_000_000, maxTokens: 131_072, supportsImages: false };
}

const CATALOG = [model('a'), model('b'), model('c'), model('d')];

/** 取目录里的 id 序列，顺序断言只关心这个。 */
function ids(models: readonly GatewayModel[]): string[] {
  return models.map((entry) => entry.id);
}

test('没有取消项：原样返回同一个数组', () => {
  assert.equal(filterEnabledModels(CATALOG, undefined), CATALOG);
  assert.equal(filterEnabledModels(CATALOG, []), CATALOG);
});

test('取消一条：只去掉那条，其余顺序不变', () => {
  assert.deepEqual(ids(filterEnabledModels(CATALOG, ['b'])), ['a', 'c', 'd']);
});

test('取消多条（含首尾）：顺序仍是上游顺序，不是勾选顺序', () => {
  assert.deepEqual(ids(filterEnabledModels(CATALOG, ['a', 'd'])), ['b', 'c']);
});

test('取消项里有目录里不存在的 id（上游下架）：忽略它', () => {
  assert.deepEqual(ids(filterEnabledModels(CATALOG, ['gone'])), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids(filterEnabledModels(CATALOG, ['gone', 'c'])), ['a', 'b', 'd']);
});

test('全部取消：退回完整目录（选择器里一个模型都没有等于插件把自己下架）', () => {
  assert.equal(filterEnabledModels(CATALOG, ['a', 'b', 'c', 'd']), CATALOG);
});

test('空目录：不崩也不添东西', () => {
  assert.deepEqual(ids(filterEnabledModels([], ['a'])), []);
});

test('只过滤不重建：留下的条目是同一批对象（上游新字段不会丢）', () => {
  const kept = filterEnabledModels(CATALOG, ['b']);
  assert.equal(kept.length, CATALOG.length - 1);
  for (const entry of kept) assert.ok(CATALOG.includes(entry));
});


test('档位并进目录且排在最前：Auto / 快速 / 均衡 / 极致 四条', () => {
  const merged = withModelGears([model('deepseek-v4.1-flash'), model('glm-5.3'), model('kimi-k3')]);
  assert.deepEqual(ids(merged).slice(0, 4), ['auto', 'fast', 'balanced', 'extreme']);
  assert.deepEqual(ids(merged).slice(4), ['deepseek-v4.1-flash', 'glm-5.3', 'kimi-k3'], '原目录顺序不变');
  assert.equal(merged.length, 7);
});

test('档位的名字用果办原文（Auto / 快速 / 均衡 / 极致），不挂倍率', () => {
  const merged = withModelGears([model('deepseek-v4.1-flash'), model('glm-5.3')]);
  const gears = merged.slice(0, 4);
  assert.deepEqual(
    gears.map((entry) => entry.name),
    MODEL_GEARS.map((gear) => gear.label),
  );
  for (const gear of gears) assert.equal(gear.coefficient, undefined, '倍率是具体模型的价钱，档位不标');
});

test('档位继承它落到的具体模型的预算与模态', () => {
  const merged = withModelGears([
    { ...model('deepseek-v4.1-flash'), contextWindow: 1_048_576, maxTokens: 65_536, supportsImages: true },
    { ...model('glm-5.3'), contextWindow: 202_752, maxTokens: 32_768, supportsImages: false },
  ]);
  const byId = new Map(merged.map((entry) => [entry.id, entry]));
  assert.equal(byId.get('auto')?.contextWindow, 1_048_576);
  assert.equal(byId.get('auto')?.supportsImages, true);
  assert.equal(byId.get('extreme')?.contextWindow, 202_752, '极致落到 glm-5.3');
  assert.equal(byId.get('extreme')?.maxTokens, 32_768);
  // 档位自己已经把思考定死了，不再给 DSH 一个会打架的强度选择器。
  assert.equal(byId.get('balanced')?.supportsReasoning, false);
});

test('具体模型不在目录里时档位退回第一条，仍能落地', () => {
  const merged = withModelGears([model('only-model')]);
  const gears = merged.slice(0, 4);
  assert.equal(gears.length, 4);
  for (const gear of gears) assert.equal(gear.contextWindow, 1_000_000);
});

test('空目录不加档位：没有可落地的模型，档位只是一句空话', () => {
  assert.deepEqual(withModelGears([]), []);
});

test('目录以果办客户端清单为准：只留客户端里的，顺序跟客户端走', () => {
  // 用户要求「以果办客户端展示的模型为准」：网关里的内部部署（-test / -host）不进选择器。
  const client = [{ id: 'glm-5.3', displayName: 'GLM-5.3' }, { id: 'deepseek-v4.1-flash-1017' }];
  const merged = withClientCatalog(
    [model('deepseek-v4.1-flash-1017'), model('kimi-k3-test-1009'), model('glm-5.3')],
    client,
  );
  assert.deepEqual(ids(merged), ['glm-5.3', 'deepseek-v4.1-flash-1017'], '客户端顺序优先，test 变体不出现');
  assert.equal(merged[0]?.displayName, 'GLM-5.3', '客户端 displayName 覆盖其它来源');
});

test('客户端清单没读到（客户端没在跑）→ 退回网关全量，不让选择器变空', () => {
  const full = [model('a'), model('b')];
  assert.equal(withClientCatalog(full, []), full);
});

test('客户端列了但网关没有（已下架/无权）→ 跳过那条，其余照旧', () => {
  const full = [model('glm-5.3')];
  const merged = withClientCatalog(full, [{ id: 'ghost' }, { id: 'glm-5.3' }]);
  assert.deepEqual(ids(merged), ['glm-5.3']);
});

test('客户端与网关一个都对不上 → 原样返回（宁可多显示）', () => {
  const full = [model('a')];
  assert.equal(withClientCatalog(full, [{ id: 'ghost' }]), full);
});

test('档位的落地查找走网关全量，不受展示清单筛选影响', () => {
  // 客户端没列出 deepseek-v4.1-flash，但 auto/快速/均衡 落到它仍要能成功。
  const full = [model('deepseek-v4.1-flash'), model('glm-5.3')];
  const display = withClientCatalog(full, [{ id: 'glm-5.3' }]);
  const merged = withModelGears(full, display);
  assert.deepEqual(ids(merged).slice(0, 4), ['auto', 'fast', 'balanced', 'extreme']);
  assert.deepEqual(ids(merged).slice(4), ['glm-5.3'], '展示清单只有客户端列出的那一个');
  assert.equal(merged[0]?.contextWindow, 1_000_000, '档位预算取自网关里的具体模型，不是清单');
});
