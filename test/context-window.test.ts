/**
 * 上下文窗口覆盖：状态收敛 + 目录贴值两条不变量。
 *
 * 这两个函数合起来决定「设置页改的数字真的进了 DSH 的预算」。任一环漏掉，界面会显示
 * 新数字、选择器里却还是旧窗口 —— 只能靠真机看出来，所以在这里钉死。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CONTEXT_WINDOW_MAX,
  CONTEXT_WINDOW_MIN,
  normalizeContextWindow,
  readState,
  writeState,
} from '../src/state.ts';
import { withClientCatalog, withContextOverrides } from '../src/host/runtime.ts';
import type { GatewayModel } from '../src/protocol/client.ts';

function model(id: string, contextWindow = 1_000_000): GatewayModel {
  return { id, name: id, contextWindow, maxTokens: 131_072, supportsImages: false };
}

test('normalizeContextWindow：接受正整数与纯数字串', () => {
  assert.equal(normalizeContextWindow(600_000), 600_000);
  assert.equal(normalizeContextWindow('600000'), 600_000);
  assert.equal(normalizeContextWindow(CONTEXT_WINDOW_MIN), CONTEXT_WINDOW_MIN);
  assert.equal(normalizeContextWindow(CONTEXT_WINDOW_MAX), CONTEXT_WINDOW_MAX);
});

test('normalizeContextWindow：带单位、小数、越界一律判非法', () => {
  for (const bad of ['128k', '1M', '600 000', '', ' ', 'abc', true, null, undefined, {}, [], Number.NaN, Infinity]) {
    assert.equal(normalizeContextWindow(bad), undefined, `应判非法：${String(bad)}`);
  }
  assert.equal(normalizeContextWindow(CONTEXT_WINDOW_MIN - 1), undefined);
  assert.equal(normalizeContextWindow(CONTEXT_WINDOW_MAX + 1), undefined);
  assert.equal(normalizeContextWindow(600_000.9), 600_000, '小数截断而不是四舍五入');
});

test('withContextOverrides：只改被覆盖的那条，其余是同一批对象', () => {
  const catalog = [model('a'), model('b')];
  const next = withContextOverrides(catalog, { b: 600_000 });
  assert.equal(next[0], catalog[0], '没覆盖的条目不该被重建');
  assert.equal(next[1]?.contextWindow, 600_000);
  assert.equal(next[1]?.contextFromStudio, true, '覆盖值也算「有出处」，选择器要显示上下文');
});

test('withContextOverrides：空表原样返回同一个数组', () => {
  const catalog = [model('a')];
  assert.equal(withContextOverrides(catalog, {}), catalog);
});

test('withContextOverrides：坏覆盖值不生效（状态文件被手改坏时不该把预算改坏）', () => {
  const catalog = [model('a', 1_000_000)];
  const next = withContextOverrides(catalog, { a: Number.NaN });
  assert.equal(next, catalog);
});

test('withContextOverrides：覆盖到目录里没有的 id 时静默忽略', () => {
  const catalog = [model('a')];
  assert.equal(withContextOverrides(catalog, { ghost: 600_000 }), catalog);
});

test('状态文件：contextWindows 落盘后能读回来，坏条目被丢掉', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dshc-state-'));
  try {
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, 'dsh-connect-huaweicloud-state.json'),
      JSON.stringify({ contextWindows: { 'glm-5.3': 600_000, bad: '128k', tiny: 1 } }),
      'utf8',
    );
    const state = await readState({ home });
    assert.deepEqual(state.contextWindows, { 'glm-5.3': 600_000 });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('写状态：只写 contextWindows 时其它开关保持不动', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dshc-state-'));
  try {
    await writeState({ accountPoolEnabled: true, enabledAccounts: ['acc_1'] }, { home });
    const next = await writeState({ contextWindows: { 'glm-5.3': 600_000 } }, { home });
    assert.equal(next.accountPoolEnabled, true);
    assert.deepEqual(next.enabledAccounts, ['acc_1']);
    assert.deepEqual(next.contextWindows, { 'glm-5.3': 600_000 });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
test('withClientCatalog：客户端给的精确窗口覆盖能力表的四舍五入标签', () => {
  const merged = withClientCatalog([model('glm-5.2')], [
    { id: 'glm-5.2', contextLength: 196_608, reasoningLevels: [{ effort: 'high' }, { effort: 'max' }], defaultReasoningLevel: 'max' },
  ]);
  assert.equal(merged[0]?.contextWindow, 196_608, '198K 的标签会算成 202752，客户端给的才是真值');
  assert.equal(merged[0]?.contextFromClient, true);
  assert.deepEqual(merged[0]?.reasoningLevels, ['high', 'max']);
  assert.equal(merged[0]?.defaultReasoningLevel, 'max');
});

test('withClientCatalog：客户端没给窗口时保留网关读数', () => {
  const merged = withClientCatalog([model('kimi-k3', 262_144)], [{ id: 'kimi-k3' }]);
  assert.equal(merged[0]?.contextWindow, 262_144);
  assert.equal(merged[0]?.contextFromClient, undefined);
});

test('withClientCatalog：空档位数组是「读到了，确实没有档位」，不是「没读到」', () => {
  const merged = withClientCatalog([model('openpangu')], [{ id: 'openpangu', reasoningLevels: [] }]);
  assert.deepEqual(merged[0]?.reasoningLevels, []);
});
