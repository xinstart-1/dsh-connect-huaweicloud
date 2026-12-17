/**
 * 选择器/卡片上的名字与说明：倍率并进名字，上下文窗口与推理能力来自果办目录。
 *
 * 钉住三件事：
 * 1. 名字格式就是 `displayName · 0.18x`（用户指定的形状，用户改主意时只改一处）：展示名优先用
 *    果办目录的人类可读名，`·` 两侧各留一个空格；
 * 2. 倍率缺失时名字保持原名，不出现 `·undefinedx` 这种脏串；
 * 3. 上下文窗口的读数只来自果办目录，不用本地常量冒充。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GEAR_BY_LEVEL,
  UPSTREAM_EFFORTS,
  upstreamEfforts,
  catalogName,
  coefficientInline,
  formatContextWindow,
  modelDescription,
  toLlmModelInfos,
  withCatalogDetails,
} from '../src/llm/adapter.ts';
import { createStudioReader, parseClientModels, parseContextLength, parseStudioModels } from '../src/host/studio.ts';
import { withStudioCapabilities } from '../src/host/runtime.ts';
import { thinkingStepsFor } from '../src/constants.ts';
import type { GatewayModel } from '../src/protocol/client.ts';
import type { LlmModelInfo } from '@deepseek-ai/dsh-llm';

/** 造一个目录条目。 */
function entry(id: string, extra: Partial<GatewayModel> = {}): GatewayModel {
  return {
    id,
    name: id,
    contextWindow: 1_000_000,
    maxTokens: 131_072,
    supportsImages: false,
    ...extra,
  };
}

test('名字并上倍率：`id · 0.18x`（`·` 两侧各一个空格）', () => {
  assert.equal(catalogName(entry('deepseek-v4.1-flash', { coefficient: 0.18 })), 'deepseek-v4.1-flash · 0.18x');
  assert.equal(catalogName(entry('glm-5.3', { coefficient: 0.7 })), 'glm-5.3 · 0.7x');
  assert.equal(catalogName(entry('kimi-k3', { coefficient: 2.38 })), 'kimi-k3 · 2.38x');
});

test('名字优先用果办展示名，没有才退回上游 id', () => {
  const named = entry('deepseek-v4.1-flash-1017', {
    displayName: 'DeepSeek-V4.1-Flash-1017',
    coefficient: 0.18,
  });
  assert.equal(catalogName(named), 'DeepSeek-V4.1-Flash-1017 · 0.18x');
  // 展示名是空串/纯空格等于没给，不能印出一行的空白名字。
  assert.equal(catalogName(entry('glm-5.3', { displayName: '  ' })), 'glm-5.3');
});

test('倍率缺失或非法时名字不带尾巴', () => {
  assert.equal(catalogName(entry('deepseek-v4-pro')), 'deepseek-v4-pro');
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(coefficientInline(bad), undefined, `倍率 ${String(bad)} 不该产生尾巴`);
  }
});

test('说明里写上下文窗口，推理模型再加「深度思考」', () => {
  assert.equal(
    modelDescription(entry('a', { contextWindow: 1_048_576, contextFromStudio: true, supportsReasoning: true })),
    '上下文 1M · 深度思考',
  );
  assert.equal(modelDescription(entry('b', { contextWindow: 202_752, contextFromStudio: true })), '上下文 198K');
  assert.equal(formatContextWindow(1_048_576), '1M');
  assert.equal(formatContextWindow(202_752), '198K');
  assert.equal(formatContextWindow(0), '—');
});

test('上下文窗口只有果办给了才写，兜底值不冒充上游读数', () => {
  // 这条是「不再编造 1M」的回归测试：兜底值只用于 DSH 预算，不该出现在界面上。
  assert.equal(modelDescription(entry('no-studio')), undefined);
  assert.equal(modelDescription(entry('reasoning-only', { supportsReasoning: true })), '深度思考');
});

test('选择器条目补名字、说明与模态，且不重建掉原有字段', () => {
  const info: LlmModelInfo = { provider: 'officeace', id: 'glm-5.3', name: 'glm-5.3' };
  const [decorated] = withCatalogDetails([info], [
    entry('glm-5.3', {
      coefficient: 0.79,
      contextWindow: 1_048_576,
      contextFromStudio: true,
      supportsReasoning: true,
      supportsImages: true,
    }),
  ]);
  assert.equal(decorated?.name, 'glm-5.3 · 0.79x');
  assert.equal(decorated?.description, '上下文 1M · 深度思考');
  assert.deepEqual(decorated?.inputModalities, ['text', 'image']);
  assert.equal(decorated?.badge, undefined, '不再用徽标：倍率已经在名字里');
});

test('目录里没有这个 id → 原样返回', () => {
  const info: LlmModelInfo = { provider: 'officeace', id: 'ghost', name: 'ghost' };
  assert.deepEqual(withCatalogDetails([info], [entry('other')]), [info]);
});

test('果办目录解析：上下文标签、推理标记、展示名', () => {
  const parsed = parseStudioModels({
    models: [
      { id: 'glm-5.3', name: 'GLM-5.3', contextLength: '1M', isReasoning: true },
      { id: 'kimi-k3', name: 'Kimi-K3', contextLength: '198K', isReasoning: false },
      { id: '', name: '坏行' },
      { id: 'no-ctx', name: 'NoCtx', contextLength: '看不清', isReasoning: true },
    ],
  });
  assert.equal(parsed.get('glm-5.3')?.contextWindow, 1_048_576);
  assert.equal(parsed.get('glm-5.3')?.displayName, 'GLM-5.3');
  assert.equal(parsed.get('glm-5.3')?.supportsReasoning, true);
  assert.equal(parsed.get('kimi-k3')?.contextWindow, 202_752);
  assert.equal(parsed.get('kimi-k3')?.supportsReasoning, false);
  assert.equal(parsed.has(''), false);
  assert.equal(parsed.get('no-ctx')?.contextWindow, undefined, '认不出的标签不编造窗口');
});

test('客户端清单解析：取 list[] 的 model/displayName，跳过 enabled=false，保持顺序', () => {
  // 这份形状取自真实的 GET /api/maas-models（客户端下拉框的数据源）。
  const parsed = parseClientModels({
    success: true,
    list: [
      { id: 'model_config:huawei-maas:auto', model: 'auto', displayName: 'Auto', enabled: true },
      { model: 'glm-5.3', displayName: 'GLM-5.3', enabled: true },
      { model: 'glm-5.1', displayName: 'GLM-5.1', enabled: false },
      { model: '', displayName: '坏行', enabled: true },
      { model: 'kimi-k3', enabled: true },
      { model: 'glm-5.2', displayName: 'GLM-5.2' },
    ],
  });
  assert.deepEqual(
    parsed.map((entry) => entry.id),
    ['auto', 'glm-5.3', 'kimi-k3', 'glm-5.2'],
    '顺序照接口，关掉的/空 id 的不进来',
  );
  assert.equal(parsed[1]?.displayName, 'GLM-5.3');
  assert.equal(parsed[2]?.displayName, undefined, '没给 displayName 就不编一个');
});

test('客户端清单形状不对 → 空数组（调用方退回网关全量，不猜）', () => {
  assert.deepEqual(parseClientModels('nope'), []);
  assert.deepEqual(parseClientModels({ models: [{ id: 'x' }] }), [], 'models 是模型广场的形状，不是客户端清单');
});

test('思考档位菜单是 harness 那四档：关 / 低 / 中 / 高', () => {
  // 用户要求「思考程度对应 harness 自带档位」。pi-ai 在元数据层面无条件显示
  // minimal / low（models.js），所以菜单最终由 adapter 的 modelInfo 包装层决定。
  assert.deepEqual(
    UPSTREAM_EFFORTS.map((effort) => effort.name),
    ['关', '低', '中', '高'],
    '不能出现 Minimal / Xhigh / Max / Default',
  );
  assert.deepEqual(
    UPSTREAM_EFFORTS.map((effort) => effort.id),
    ['off', 'low', 'medium', 'high'],
    'id 就是 harness 档位名，具体上游 effort 由 applyThinkingGear 按模型声明落地',
  );
});

test('upstreamEfforts：读不到声明时给低/中/高，关档按生效的 canDisable 决定', () => {
  const reasoning = upstreamEfforts({ reasoning: { efforts: [{ id: 'minimal', name: 'Minimal' }] } });
  assert.deepEqual(reasoning?.map((effort) => effort.id), ['low', 'medium', 'high'], '不能关的模型不给「关」档');
  const closable = upstreamEfforts({ reasoning: { efforts: [] } }, { canDisable: true });
  assert.deepEqual(closable?.map((effort) => effort.id), ['off', 'low', 'medium', 'high']);
  assert.equal(upstreamEfforts({}), undefined, '非推理模型不该被塞进档位菜单');
});

test('档位不全就少给一行：两档模型只列 低 / 高（可关时再加 关）', () => {
  const two = upstreamEfforts({ reasoning: { efforts: [] } }, { declared: ['high', 'max'], canDisable: true });
  assert.deepEqual(two?.map((effort) => effort.id), ['off', 'low', 'high'], '不把「中」硬塞给两档模型');
  assert.deepEqual(two?.map((effort) => effort.name), ['关', '低', '高']);
  const twoNoOff = upstreamEfforts({ reasoning: { efforts: [] } }, { declared: ['high', 'max'], canDisable: false });
  assert.deepEqual(twoNoOff?.map((effort) => effort.id), ['low', 'high'], '不允许关思考时连「关」都不出现');
});

test('上游一档：可关时 关 / 中，不可关时只有 中', () => {
  const one = upstreamEfforts({ reasoning: { efforts: [] } }, { declared: ['max'], canDisable: true });
  assert.deepEqual(one?.map((effort) => effort.id), ['off', 'medium']);
  const oneNoOff = upstreamEfforts({ reasoning: { efforts: [] } }, { declared: ['max'], canDisable: false });
  assert.deepEqual(oneNoOff?.map((effort) => effort.id), ['medium']);
});

test('上游声明空档位（没有思考能力）：整块档位菜单不出现，也不强行给关', () => {
  assert.equal(upstreamEfforts({ reasoning: { efforts: [] } }, { declared: [], canDisable: true }), undefined);
});

test('thinkingStepsFor：0/1/2/3 档各自的可见档位', () => {
  assert.deepEqual(thinkingStepsFor([]), []);
  assert.deepEqual(thinkingStepsFor(['max']), ['medium']);
  assert.deepEqual(thinkingStepsFor(['high', 'max']), ['low', 'high']);
  assert.deepEqual(thinkingStepsFor(['low', 'high', 'max']), ['low', 'medium', 'high']);
  assert.deepEqual(thinkingStepsFor(['a', 'b', 'c', 'd']), ['low', 'medium', 'high'], '多出来的档不再单独给行');
});

test('GEAR_BY_LEVEL 只负责元数据层：删掉 xhigh / max，其余档位有个落地值', () => {
  // 元数据层（pi-ai 读的 thinkingLevelMap）与菜单层（adapter 的 modelInfo 包装）是两件事：
  // 菜单由 UPSTREAM_EFFORTS 决定，这里只钉住哪些档位必须在元数据层被删掉。
  assert.equal(GEAR_BY_LEVEL.xhigh, null, 'xhigh 设 null 才能从元数据层去掉');
  assert.equal(GEAR_BY_LEVEL.max, null, 'max 同理');
  assert.equal(GEAR_BY_LEVEL.off, 'off', 'off 不给值会让元数据层多一行 Default');
  // minimal 在元数据层删不掉，只能落到关思考；菜单层会把它们整个换掉。
  assert.equal(GEAR_BY_LEVEL.minimal, 'off');
  // 低档现在是真档位：上游确实有 low（glm-5.3 / kimi-k3 / deepseek 都声明了）。
  assert.equal(GEAR_BY_LEVEL.low, 'low');
  assert.equal(GEAR_BY_LEVEL.medium, 'medium');
  assert.equal(GEAR_BY_LEVEL.high, 'high');
});

test('客户端没开（端口全拒）→ 读数退回内置快照，选择器依然是干净清单', async () => {
  // WorkBuddy 形态：插件不依赖果办客户端开着才能用。快照是 2026-11-11 从真控制面抓的。
  const reader = createStudioReader({
    readSession: async () => ({ value: 'v', expiresAtSec: Math.floor(Date.now() / 1000) + 3600 }),
    warn: () => {},
    requestLocalJson: async () => undefined, // 模拟 ECONNREFUSED：两个端口都拒绝。
  });

  const list = await reader.readClientModels();
  assert.equal(list.length, 13, '快照 13 条：四档 + 9 个模型（含 kv 表里的 deepseek-v4.1-flash / deepseek-v4-flash-0731）');
  assert.deepEqual(
    list.map((entry) => entry.id).slice(0, 4),
    ['auto', 'fast', 'balanced', 'extreme'],
  );
  assert.equal(list[9]?.displayName, 'DeepSeek-V4.1-Flash-1017', '展示名在快照里，裸 id 不出现');
  // 快照必须带每个模型自己声明的思考档位：少了它，客户端没开时菜单会退回通用四档。
  assert.deepEqual(list.find((entry) => entry.id === 'glm-5.2')?.reasoningLevels?.map((level) => level.effort), ['high', 'max']);
  assert.deepEqual(
    list.find((entry) => entry.id === 'glm-5.3')?.reasoningLevels?.map((level) => level.effort),
    ['low', 'high', 'max'],
  );

  const caps = await reader.read();
  assert.equal(caps.get('glm-5.3')?.contextWindow, 1_048_576, '上下文窗口来自快照');
  assert.equal(caps.get('glm-5.3')?.supportsReasoning, true);
  // 快照只编真有读数的字段；广场没给过的不冒充。
  assert.equal(caps.get('glm-5.3-flash')?.contextWindow, undefined);
});

test('客户端开着 → 实时清单覆盖快照', async () => {
  const reader = createStudioReader({
    readSession: async () => ({ value: 'v', expiresAtSec: Math.floor(Date.now() / 1000) + 3600 }),
    warn: () => {},
    requestLocalJson: async (_port, path) =>
      path === '/api/maas-models' ? { list: [{ model: 'only-model', displayName: 'Only', enabled: true }] } : { models: [] },
  });
  const list = await reader.readClientModels();
  assert.deepEqual(list.map((entry) => entry.id), ['only-model'], '实时数据优先于快照');
});

test('parseContextLength 认 K/M 与纯数字，认不出返回 undefined', () => {
  assert.equal(parseContextLength('1M'), 1_048_576);
  assert.equal(parseContextLength('198K'), 202_752);
  assert.equal(parseContextLength('1000000'), 1_000_000);
  assert.equal(parseContextLength(524_288), 524_288);
  assert.equal(parseContextLength('未知'), undefined);
  assert.equal(parseContextLength(undefined), undefined);
});

test('能力读数合并进目录：上下文窗口与推理标记来自果办，没读到的条目保持原值', () => {
  const models = [entry('glm-5.3'), entry('kimi-k3')];
  const merged = withStudioCapabilities(models, new Map([
    ['glm-5.3', { displayName: 'GLM-5.3', contextWindow: 1_048_576, supportsReasoning: true }],
  ]));
  assert.equal(merged[0]?.contextWindow, 1_048_576);
  assert.equal(merged[0]?.contextFromStudio, true);
  assert.equal(merged[0]?.supportsReasoning, true);
  assert.equal(merged[0]?.name, 'glm-5.3', '上游 id 不变，展示名单独放 displayName');
  assert.equal(merged[0]?.displayName, 'GLM-5.3');
  assert.equal(merged[1]?.contextWindow, 1_000_000, '没有读数的条目保留网关原值');
  assert.equal(merged[1]?.supportsReasoning, undefined);
});

test('toLlmModelInfos 与 listModels 包装用同一套说法', () => {
  const [info] = toLlmModelInfos([
    entry('glm-5.3', { coefficient: 0.79, contextWindow: 1_048_576, contextFromStudio: true, supportsReasoning: true }),
  ]);
  assert.equal(info?.name, 'glm-5.3 · 0.79x');
  assert.equal(info?.description, '上下文 1M · 深度思考');
});