import assert from 'node:assert/strict';
import test from 'node:test';
import { coefficientInline } from '../src/llm/adapter.ts';
import { createRatesReader, parseTokenRates } from '../src/host/rates.ts';
import { withCoefficients } from '../src/host/runtime.ts';
import type { GatewayModel } from '../src/protocol/client.ts';

test('倍率解析兼容形状、字段名并清理模型名', () => {
  const parsed = parseTokenRates({ models: [{ modelName: 'kimi-k3\n', costCoefficient: 2.38 }, { model_name: 'glm', cost_coefficient: 0.7 }, { modelName: 'bad', costCoefficient: 0 }] });
  assert.equal(parsed.get('kimi-k3'), 2.38); assert.equal(parsed.get('glm'), 0.7); assert.equal(parsed.has('bad'), false);
  assert.equal(parseTokenRates({ data: [{ modelName: 'a', costCoefficient: 1 }] }).get('a'), 1);
  assert.equal(parseTokenRates({ rates: [{ modelName: 'a', costCoefficient: Number.NaN }] }).size, 0); assert.equal(parseTokenRates({ models: [] }).size, 0);
});
test('倍率读取器复用缓存且失败或空结果不覆盖成功表', async () => {
  let clock = 1; let calls = 0; let body: unknown = { models: [{ modelName: 'a', costCoefficient: 0.7 }] };
  const reader = createRatesReader({ now: () => clock, warn: () => {}, readSession: async () => ({ value: 'x', expiresAtSec: 99_999 }), readLocalJson: async () => { calls++; return body; } });
  assert.equal((await reader.read()).get('a'), 0.7); assert.equal((await reader.read()).get('a'), 0.7); assert.equal(calls, 1);
  clock += 20 * 60 * 1000; body = undefined; assert.equal((await reader.read()).get('a'), 0.7);
  clock += 20 * 60 * 1000; body = { models: [] }; assert.equal((await reader.read()).get('a'), 0.7);
  reader.clear(); body = { rates: [{ model_name: 'b', cost_coefficient: 2 }] }; assert.equal((await reader.read()).get('b'), 2);
});
test('倍率只做精确匹配', () => {
  const models: GatewayModel[] = [{ id: 'glm-5.2', name: 'glm-5.2', contextWindow: 1, maxTokens: 1, supportsImages: false }, { id: 'glm-5.2-a3', name: 'glm-5.2-a3', contextWindow: 1, maxTokens: 1, supportsImages: false }];
  const result = withCoefficients(models, new Map([['glm-5.2', 0.7]])); assert.equal(result[0]?.coefficient, 0.7); assert.equal(result[1]?.coefficient, undefined); assert.equal(withCoefficients(models, new Map()), models);
});
test('倍率文本格式稳定（并进模型名，不再用徽标）', () => {
  for (const [value, label] of [[0.08, '0.08x'], [0.7, '0.7x'], [2.38, '2.38x']] as const) assert.equal(coefficientInline(value), label);
  assert.equal(coefficientInline(undefined), undefined);
  assert.equal(coefficientInline(0), undefined);
});
