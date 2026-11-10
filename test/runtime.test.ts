/**
 * `host/runtime.ts` 的目录顺序测试：默认模型排第一，且只改顺序、不改内容。
 *
 * 这个不变量的价值在别处：`llm/adapter.ts` 把目录原样交给 pi-ai，DSH 的选择器
 * 按声明顺序列出模型。顺序错了，界面上的「默认模型」就只是插件自己的一个标记，
 * 选不选择器根本不动 —— 所以顺序必须有独立用例钉住。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { orderCatalog } from '../src/host/runtime.ts';
import type { GatewayModel } from '../src/protocol/client.ts';

/** 造一条目录条目，只填顺序断言用得到的字段。 */
function model(id: string): GatewayModel {
  return { id, name: id, contextWindow: 1_000_000, maxTokens: 131_072, supportsImages: false };
}

const CATALOG = [model('a'), model('b'), model('c'), model('d')];

/** 取目录里的 id 序列，顺序断言只关心这个。 */
function ids(models: readonly GatewayModel[]): string[] {
  return models.map((entry) => entry.id);
}

test('没选过默认模型：原样返回，顺序不动', () => {
  assert.deepEqual(ids(orderCatalog(CATALOG, undefined)), ['a', 'b', 'c', 'd']);
});

test('默认模型在中间：提到第一位，其余顺序不变', () => {
  assert.deepEqual(ids(orderCatalog(CATALOG, 'c')), ['c', 'a', 'b', 'd']);
});

test('默认模型在末尾：提到第一位', () => {
  assert.deepEqual(ids(orderCatalog(CATALOG, 'd')), ['d', 'a', 'b', 'c']);
});

test('默认模型已经是第一位：返回同一个数组（不做无意义的重建）', () => {
  assert.equal(orderCatalog(CATALOG, 'a'), CATALOG);
});

test('默认模型不在目录里（被下架/改名）：按原顺序，不报错', () => {
  assert.equal(orderCatalog(CATALOG, 'gone'), CATALOG);
});

test('空目录 / 单条目：不崩也不添东西', () => {
  assert.deepEqual(ids(orderCatalog([], 'a')), []);
  assert.deepEqual(ids(orderCatalog([model('only')], 'only')), ['only']);
  assert.deepEqual(ids(orderCatalog([model('a')], 'b')), ['a']);
});

test('只改顺序不改内容：总数与 id 集合不变，条目对象是同一批', () => {
  const ordered = orderCatalog(CATALOG, 'b');
  assert.equal(ordered.length, CATALOG.length);
  assert.deepEqual(new Set(ids(ordered)), new Set(ids(CATALOG)));
  // 必须是同一批对象：替换目录顺序不该顺手重建条目（会丢掉上游新加的字段）。
  for (const entry of ordered) assert.ok(CATALOG.includes(entry));
});
