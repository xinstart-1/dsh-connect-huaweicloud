/**
 * `host/runtime.ts` 的目录过滤测试：勾选表决定哪些模型发给 DSH，顺序保持上游。
 *
 * 这个不变量的价值在别处：`llm/adapter.ts` 把目录原样交给 pi-ai，DSH 的选择器
 * 按声明顺序列出模型。这里若改变了顺序或让条目对象被重建，选择器就会出现
 * 「勾了没生效」「上游新加的字段丢了」这类只能从界面上看出来的问题。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { filterEnabledModels } from '../src/host/runtime.ts';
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
