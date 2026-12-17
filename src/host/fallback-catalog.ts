/**
 * 客户端清单的**内置快照**：客户端没在运行时的兜底目录。
 *
 * 设计目标（用户要求的「WorkBuddy 形态」）：插件不依赖果办客户端开着才能用 ——
 * 客户端在，实时清单为准；客户端不在，用这份快照，选择器依然是干净的 12 条
 * （名字、倍率、能力读数都在），而不是网关的 29 条裸 id。
 *
 * 数据是 2026-11-11 从本机控制面实测抓的：
 * - 清单与顺序：`GET /api/maas-models` 的 `list[]`（客户端下拉框的数据源）；
 * - 倍率：`GET /api/subscription/model-token-rates`；
 * - 上下文窗口与思考能力：`POST /api/maas-studio-models`（只有三个模型有读数）。
 *
 * 果办改清单时这份快照会过期 —— 但只要客户端开着，实时读取会立刻覆盖它；
 * 快照只在「客户端没开」这段窗口里露面。上一次更新：2026-11-11（0.0.25）。
 *
 * @module dsh-connect-huaweicloud/host/fallback-catalog
 */

/** 客户端清单条目（与 `ClientModel` 同形，避免模块循环导入）。 */
export interface FallbackClientModel {
  readonly id: string;
  readonly displayName?: string;
  readonly enabled: boolean;
  readonly contextLength?: number;
  /** 这个模型声明的思考档位（上游原文）；客户端没开时靠它决定菜单给几行。 */
  readonly reasoningLevels?: readonly { readonly effort: string; readonly description?: string }[];
  readonly defaultReasoningLevel?: string;
  /** 上游是否允许关闭思考（`supportsDisableReasoning`）。 */
  readonly supportsDisableReasoning?: boolean;
  readonly supportsImage?: boolean;
  readonly supportsImageInput?: boolean;
}

/** 把 `low/high/max` 这种速记展开成快照里的档位形状。 */
function levels(...efforts: string[]): readonly { readonly effort: string }[] {
  return efforts.map((effort) => ({ effort }));
}

/** 能力读数条目（与 `StudioModel` 同形）。 */
export interface FallbackStudioModel {
  readonly id: string;
  readonly displayName?: string;
  readonly contextWindow?: number;
  readonly supportsReasoning: boolean;
}

const GEAR_IDS = ['auto', 'fast', 'balanced', 'extreme'] as const;

/**
 * 客户端下拉框的清单，顺序照接口原样（2026-12-15 从真控制面抓）。
 *
 * `reasoningLevels` 必须带：客户端没在跑时这里是唯一的事实来源，少了它模型就会退回
 * 「通用四档」，用户看到的正是「为什么每个模型都是低/中/高」。
 */
export const FALLBACK_CLIENT_MODELS: readonly FallbackClientModel[] = Object.freeze([
  ...GEAR_IDS.map((id) => ({ id, enabled: true })),
  { id: 'glm-5.3', displayName: 'GLM-5.3', enabled: true, contextLength: 1_000_000, reasoningLevels: levels('low', 'high', 'max'), defaultReasoningLevel: 'low', supportsDisableReasoning: false, supportsImageInput: false },
  { id: 'glm-5.2', displayName: 'GLM-5.2', enabled: true, contextLength: 196_608, reasoningLevels: levels('high', 'max'), defaultReasoningLevel: 'max', supportsDisableReasoning: true, supportsImageInput: false },
  { id: 'glm-5.3-flash', displayName: 'GLM-5.3-Flash', enabled: true, contextLength: 1_000_000, supportsImage: true, reasoningLevels: levels('low', 'high', 'max'), defaultReasoningLevel: 'low', supportsDisableReasoning: false, supportsImageInput: true },
  { id: 'kimi-k3', displayName: 'Kimi-K3', enabled: true, contextLength: 1_000_000, supportsImage: true, reasoningLevels: levels('low', 'high', 'max'), defaultReasoningLevel: 'low', supportsDisableReasoning: false, supportsImageInput: true },
  { id: 'kimi-k3.1-pro-highspeed', displayName: 'Kimi-K3.1-Pro-Highspeed', enabled: true, contextLength: 1_000_000, supportsImage: true, reasoningLevels: levels('low', 'high', 'max'), defaultReasoningLevel: 'low', supportsDisableReasoning: false, supportsImageInput: true },
  { id: 'deepseek-v4.1-flash-1017', displayName: 'DeepSeek-V4.1-Flash-1017', enabled: true, contextLength: 1_000_000, supportsImage: true, reasoningLevels: levels('low', 'high', 'max'), defaultReasoningLevel: 'high', supportsDisableReasoning: true, supportsImageInput: true },
  { id: 'deepseek-v4.1-flash', displayName: 'DeepSeek-V4.1-Flash', enabled: true, contextLength: 1_000_000, supportsImage: true, reasoningLevels: levels('low', 'high', 'max'), defaultReasoningLevel: 'high', supportsDisableReasoning: true, supportsImageInput: true },
  { id: 'deepseek-v4-flash-0731', displayName: 'DeepSeek-V4-Flash-0731', enabled: true, contextLength: 1_000_000, reasoningLevels: levels('low', 'high', 'max'), defaultReasoningLevel: 'high', supportsDisableReasoning: true, supportsImageInput: false },
  { id: 'openpangu-2.1-pro', displayName: 'openPangu-2.1-Pro', enabled: true, contextLength: 512_000, supportsDisableReasoning: true, supportsImageInput: false },
]);

/** 消费倍率快照；键是模型 id（与倍率接口的 `modelName` 去掉尾部换行后一致）。 */
export const FALLBACK_RATES: ReadonlyMap<string, number> = new Map([
  ['glm-5.3', 0.79],
  ['glm-5.1', 0.67],
  ['glm-5.3-flash', 0.08],
  ['kimi-k3', 2.38],
  ['glm-5.2', 0.7],
  ['deepseek-v4-flash-0731', 0.27],
  ['deepseek-v4.1-flash', 0.18],
  ['deepseek-v4.1-flash-1017', 0.18],
]);

/**
 * 能力读数快照：只有模型广场真给过读数的模型才写。
 *
 * 其余条目（glm-5.1 / glm-5.3-flash / kimi-k3 / deepseek-v4-flash-0731 /
 * deepseek-v4.1-flash）广场没给过上下文窗口，快照也不编 —— 编出来就成了假的
 * 「上游说 1M」。
 */
export const FALLBACK_STUDIO: ReadonlyMap<string, FallbackStudioModel> = new Map(
  [
    { id: 'glm-5.3', displayName: 'GLM-5.3', contextWindow: 1_048_576, supportsReasoning: true },
    { id: 'glm-5.2', displayName: 'GLM-5.2', contextWindow: 1_048_576, supportsReasoning: true },
    { id: 'deepseek-v4.1-flash-1017', displayName: 'DeepSeek-V4.1-Flash-1017', contextWindow: 1_048_576, supportsReasoning: true },
  ].map((entry) => [entry.id, entry]),
);
