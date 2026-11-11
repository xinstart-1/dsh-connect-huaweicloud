/**
 * 倍率徽标测试：选择器读的是 `adapter.listModels`，徽标只能从那一层补进去。
 *
 * 这组测试钉住三件事：
 * 1. 目录里没有的模型不补徽标（宁可没有，也不猜）；
 * 2. 倍率为 1 不占位置（默认价不是「特点」）；
 * 3. 打折用 info、加价用 warning —— 选择器里的颜色是给人看贵不贵的。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { coefficientSwatch, withCoefficientBadges } from '../src/llm/adapter.ts';
import type { GatewayModel } from '../src/protocol/client.ts';
import type { LlmModelInfo } from '@deepseek-ai/dsh-llm';

/** 目录条目：只填徽标断言用得到的字段。 */
function entry(id: string, coefficient?: number): GatewayModel {
  return {
    id,
    name: id,
    contextWindow: 1_000_000,
    maxTokens: 131_072,
    supportsImages: false,
    ...(coefficient === undefined ? {} : { coefficient }),
  };
}

/** 选择器条目：pi-ai 返回的形状。 */
const info: LlmModelInfo = { provider: 'officeace', id: 'glm-5.3', name: 'glm-5.3' };

test('目录里有倍率 → 选择器条目带上徽标，且不改名字', () => {
  const [decorated] = withCoefficientBadges([info], [entry('glm-5.3', 0.79)]);
  assert.equal(decorated?.badge?.text, 'x0.79');
  assert.equal(decorated?.badge?.tone, 'info', '打折应当用 info');
  assert.equal(decorated?.name, 'glm-5.3', '名字保持原名，倍率只走徽标位');
});

test('加价倍率用 warning 语气', () => {
  const [decorated] = withCoefficientBadges([info], [entry('glm-5.3', 2.38)]);
  assert.equal(decorated?.badge?.text, 'x2.38');
  assert.equal(decorated?.badge?.tone, 'warning');
});

test('倍率 1 不挂徽标（默认价不是特点）', () => {
  const [decorated] = withCoefficientBadges([info], [entry('glm-5.3', 1)]);
  assert.equal(decorated?.badge, undefined);
  assert.equal(coefficientSwatch(1), undefined);
});

test('目录里没有这个模型 / 没有倍率 → 原样返回，不编造徽标', () => {
  const [unknown] = withCoefficientBadges([info], [entry('other', 0.5)]);
  assert.equal(unknown?.badge, undefined);
  const [noRate] = withCoefficientBadges([info], [entry('glm-5.3')]);
  assert.equal(noRate?.badge, undefined);
  assert.deepEqual(withCoefficientBadges([], [entry('glm-5.3', 0.79)]), []);
});

test('非法倍率（0 / 负数 / NaN）不产生徽标', () => {
  for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(coefficientSwatch(value), undefined, `倍率 ${String(value)} 不该出现徽标`);
  }
});

test('保留 pi-ai 原有的其它字段（不重建对象丢字段）', () => {
  const rich: LlmModelInfo = {
    provider: 'officeace',
    id: 'glm-5.3',
    name: 'glm-5.3',
    description: '1000K 上下文',
    inputModalities: ['text', 'image'],
  };
  const [decorated] = withCoefficientBadges([rich], [entry('glm-5.3', 0.5)]);
  assert.equal(decorated?.description, '1000K 上下文');
  assert.deepEqual(decorated?.inputModalities, ['text', 'image']);
});