/**
 * 上游能力（图片 / 可关闭思考）：解析 → 合并 → 用户覆盖 → 生效值，整条链的测试。
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  effectiveImageModels,
  effectiveOffModels,
  withCapabilitySelections,
  withClientCatalog,
  withModelGears,
} from '../src/host/runtime.ts';
import { parseClientModels } from '../src/host/studio.ts';
import { FALLBACK_CLIENT_MODELS } from '../src/host/fallback-catalog.ts';
import type { GatewayModel } from '../src/protocol/client.ts';

function catalog(extra: Partial<GatewayModel> = {}): GatewayModel {
  return { id: 'glm-5.3', name: 'glm-5.3', contextWindow: 1_000_000, maxTokens: 131_072, supportsImages: false, ...extra };
}

describe('上游能力：图片与可关闭思考', () => {
  test('解析客户端清单的 supportsImageInput / supportsDisableReasoning（false 也是读数）', () => {
    const parsed = parseClientModels({
      list: [
        { model: 'glm-5.3', supportsImageInput: false, supportsDisableReasoning: false, reasoningLevels: [{ effort: 'low' }] },
        { model: 'deepseek-v4.1-flash-1017', supportsImageInput: true, supportsDisableReasoning: true, reasoningLevels: [{ effort: 'low' }] },
        { model: 'mystery', reasoningLevels: [{ effort: 'high' }] },
      ],
    });
    assert.equal(parsed[0]?.supportsImageInput, false, 'false 必须留下来，不能只认 true');
    assert.equal(parsed[0]?.supportsDisableReasoning, false);
    assert.equal(parsed[0]?.supportsImage, undefined, '未声明支持就不等于支持');
    assert.equal(parsed[1]?.supportsImageInput, true);
    assert.equal(parsed[1]?.supportsDisableReasoning, true);
    assert.equal(parsed[2]?.supportsImageInput, undefined, '上游没声明就是没声明，不猜');
    assert.equal(parsed[2]?.supportsDisableReasoning, undefined);
  });

  test('withClientCatalog：上游声明图片 false 会盖掉网关按 id 猜出来的 true', () => {
    const merged = withClientCatalog([catalog({ id: 'vl-guess', supportsImages: true })], [
      { id: 'vl-guess', supportsImageInput: false, supportsDisableReasoning: true, reasoningLevels: [{ effort: 'high' }, { effort: 'max' }] },
    ]);
    assert.equal(merged[0]?.supportsImages, false);
    assert.equal(merged[0]?.supportsDisableReasoning, true);
    assert.deepEqual(merged[0]?.upstreamCapabilities, { supportsImageInput: false, supportsDisableReasoning: true });
  });

  test('effectiveImageModels：没改过时勾选 = 上游声明能收图', () => {
    const models = [
      catalog({ id: 'a', upstreamCapabilities: { supportsImageInput: true } }),
      catalog({ id: 'b', upstreamCapabilities: { supportsImageInput: false } }),
      catalog({ id: 'c' }),
    ];
    assert.deepEqual([...effectiveImageModels(models, {})], ['a']);
  });

  test('effectiveImageModels：用户改过之后以名单为准（空名单 = 全部取消，不回退默认）', () => {
    const models = [catalog({ id: 'a', upstreamCapabilities: { supportsImageInput: true } })];
    assert.deepEqual([...effectiveImageModels(models, { imageModelIds: [], imageSelectionExplicit: true })], []);
    assert.deepEqual([...effectiveImageModels(models, { imageModelIds: ['b'], imageSelectionExplicit: true })], ['b']);
  });

  test('effectiveOffModels：没改过时跟上游声明走；undefined 与显式空数组不同', () => {
    const models = [
      catalog({ id: 'a', upstreamCapabilities: { supportsDisableReasoning: true } }),
      catalog({ id: 'b', upstreamCapabilities: { supportsDisableReasoning: false } }),
    ];
    assert.deepEqual([...effectiveOffModels(models, {})], ['a']);
    assert.deepEqual([...effectiveOffModels(models, { offModelIds: [] })], []);
    assert.deepEqual([...effectiveOffModels(models, { offModelIds: ['b'] })], ['b']);
  });

  test('withCapabilitySelections：改生效值，不动原始声明，也不动别的字段', () => {
    const models = [catalog({ upstreamCapabilities: { supportsImageInput: true, supportsDisableReasoning: false } })];
    const out = withCapabilitySelections(models, { imageSelectionExplicit: true, imageModelIds: [], offModelIds: ['glm-5.3'] });
    assert.equal(out[0]?.supportsImages, false);
    assert.equal(out[0]?.supportsDisableReasoning, true);
    assert.deepEqual(out[0]?.upstreamCapabilities, { supportsImageInput: true, supportsDisableReasoning: false }, '原始声明不随用户勾选变化');
    assert.equal(out[0]?.contextWindow, 1_000_000);
  });

  test('withModelGears：档位继承落地模型的图片能力与可关闭思考', () => {
    const merged = withModelGears([catalog({ id: 'deepseek-v4.1-flash', supportsImages: true, supportsReasoning: true, supportsDisableReasoning: true, upstreamCapabilities: { supportsImageInput: true, supportsDisableReasoning: true } })]);
    const auto = merged.find((entry) => entry.id === 'auto');
    assert.equal(auto?.supportsImages, true);
    assert.equal(auto?.upstreamCapabilities?.supportsDisableReasoning, true);
    assert.equal(auto?.supportsReasoning, false, '档位仍不显示强度菜单');
  });

  test('快照：2026-12 上游能力表（图片 / 可关闭思考）写进内置清单', () => {
    const byId = new Map(FALLBACK_CLIENT_MODELS.map((entry) => [entry.id, entry]));
    assert.equal(byId.get('deepseek-v4.1-flash-1017')?.supportsImageInput, true);
    assert.equal(byId.get('deepseek-v4.1-flash-1017')?.supportsDisableReasoning, true);
    assert.equal(byId.get('glm-5.3')?.supportsDisableReasoning, false, 'glm-5.3 声明不允许关思考');
    assert.equal(byId.get('glm-5.3')?.supportsImageInput, false);
    assert.equal(byId.get('glm-5.2')?.supportsDisableReasoning, true);
    assert.equal(byId.get('kimi-k3')?.supportsImageInput, true);
    assert.equal(byId.get('kimi-k3')?.supportsDisableReasoning, false);
  });
});