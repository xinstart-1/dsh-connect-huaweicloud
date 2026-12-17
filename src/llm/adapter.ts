/**
 * DSH LLM 接入层：把本地 shim 包成一个 pi-ai provider。
 *
 * 这一层刻意很薄：协议翻译不存在（果办网关本就是 OpenAI 兼容），真正的工作在
 * `shim/server.ts`（换号）与 `protocol/`（上游契约）。这里只负责三件事：把目录映射成
 * pi-ai 的 `Model`、构造 `PiAiAdapterOptions`、每次请求用 shim 的共享密钥当 apiKey ——
 * 真实的 appSecret 不出宿主进程。
 *
 * @module dsh-connect-huaweicloud/llm/adapter
 */

import { PiAiAdapter, type PiAiAdapterOptions, type ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai';
import { resolveRetryPolicy, type LlmModelInfo } from '@deepseek-ai/dsh-llm';
import { createProvider, type Model, type Provider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import {
  DISPLAY_NAME,
  PROVIDER,
  REQUEST_IMAGE_BUDGETS,
  STREAM_IDLE_TIMEOUT_MS,
  THINKING_LEVEL_NAMES,
  THINKING_LEVELS,
  type ThinkingLevel,
  gearOf,
  harnessLevelFor,
  thinkingStepsFor,
} from '../constants.ts';
import { INERT_AUTH } from './inert-auth.ts';
import type { GatewayModel } from '../protocol/client.ts';

/** 果办按积分计费，没有可得的按 token 单价：报 0（不伪造价格）。 */
const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/**
 * 思考档位映射。
 *
 * 上游对 `reasoning_effort` 只做**部分**校验：随便写的哨兵值也返回 200，所以「某档返回
 * 200」证明不了它被真正执行。因此这里不声明任何档位，只在模型自身声明 reasoning 时把
 * 开关打开 —— 宁可没有档位控制，也不给几个看起来能用、实际被忽略的选项。
 */
/**
 * pi 的思考档位 → 果办真实存在的强度。
 *
 * 果办对外只有三档实义：**关思考 / 中强度 / 高强度**（它的 Auto、快速、均衡、极致四个
 * 「模型」背后就是这三种参数组合）。DSH 的档位菜单则固定列 `off / minimal / low /
 * medium / high / xhigh / max` 七项，去掉的办法只有一条：把值设成 `null`。
 *
 * 但 `null` 只对 `xhigh` 与 `max` 有效 —— pi-ai 的 `getSupportedThinkingLevels()` 里
 * `minimal` / `low` 是无条件显示，这两档去不掉。所以这里把七档压成**四行**：
 *
 * - `off` 显式映射成 `'off'`：留 `undefined` 会让菜单多出一行「Default」，而果办
 *   没有「默认」这回事，只有关与不关；
 * - `minimal` / `low` 都落到「关思考」——果办最轻的一档就是关，没有更细的档；
 * - `medium` → 中强度；`high` → 高强度；
 * - `xhigh` / `max` → `null`，从菜单里彻底消失。
 *
 * 真正的请求参数由 `protocol/client.ts` 的 `applyThinkingGear` 按同一张表翻译，
 * 这里只负责「菜单显示什么」。
 */
export const GEAR_BY_LEVEL = {
  off: 'off',
  // `minimal` 无条件显示（pi-ai 删不掉），落到「关」——果办最轻的一档就是关。
  minimal: 'off',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: null,
  max: null,
} as const;

/** 把一个目录条目变成 pi-ai 的 chat model。 */
function toPiModel(info: GatewayModel, baseUrl: string): Model<'openai-completions'> {
  const reasoning = info.supportsReasoning === true;
  return {
    id: info.id,
    name: catalogName(info),
    api: 'openai-completions',
    provider: PROVIDER,
    baseUrl,
    input: info.supportsImages ? ['text', 'image'] : ['text'],
    cost: NO_COST,
    contextWindow: info.contextWindow,
    maxTokens: info.maxTokens,
    reasoning,
    // 四档对四档：pi 的档位名直接就是我们要发给上游的那四个值（见 `applyThinkingGear`）。
    ...(reasoning ? { thinkingLevelMap: { ...GEAR_BY_LEVEL } } : {}),
  };
}

/** adapter 与目录 / shim 的绑定关系。 */
export interface AdapterOptions {
  /** 当前模型目录；每次重建 profile 时读一次。 */
  readonly catalog: () => readonly GatewayModel[];
  /** shim 的 baseURL（不含 `/v1`）。 */
  readonly baseUrl: () => string;
  /** shim 的共享密钥；未启动时为空串（请求会 401，而不是打上游）。 */
  readonly token: () => string;
}

/** 一次装配的结果。 */
export interface HuaweiCloudAdapter {
  readonly adapter: PiAiAdapter;
  /** 目录变化后调用；下一次请求会重建 profiles。 */
  readonly invalidate: () => void;
}

/**
 * 构造 pi-ai provider + PiAiAdapter。
 *
 * @param options - 目录与 shim 身份的读取器。
 * @returns 可直接交给 `ctx.llm.registerAdapter` 的 adapter。
 */
export function createHuaweiCloudAdapter(options: AdapterOptions): HuaweiCloudAdapter {
  const modelsBase = (): string => `${options.baseUrl()}/v1`;

  const buildProvider = (): Provider<'openai-completions'> =>
    createProvider({
      id: PROVIDER,
      name: DISPLAY_NAME,
      auth: {
        apiKey: {
          name: '果办 OfficeAce（本地 shim）',
          async resolve({ credential }) {
            const key = credential?.key;
            return key === undefined || key.length === 0
              ? undefined
              : { auth: { apiKey: key }, source: DISPLAY_NAME };
          },
        },
      },
      models: options.catalog().map((info) => toPiModel(info, modelsBase())),
      api: openAICompletionsApi(),
    });

  const profileFor = (providerKey: string): ResolvedPiAiProviderProfile => {
    const provider = buildProvider();
    return {
      provider: providerKey,
      displayName: DISPLAY_NAME,
      streamIdleTimeoutMs: STREAM_IDLE_TIMEOUT_MS,
      retryPolicy: RETRY_POLICY,
      configuredMaxTokens: new Map<string, number>(),
      modelErrors: new Map<string, string>(),
      ...REQUEST_IMAGE_BUDGETS,
      piProvider: providerKey === PROVIDER ? provider : { ...provider, id: providerKey },
    };
  };

  /**
   * DSH 层重试策略：只声明「哪些错误值得重试」，不自己排等待。
   *
   * 果办的限流是每分钟 token 配额，属于「等一下就好」；shim 里已经做了一轮短重试，
   * 这里再登记一次是给 DSH 的 `dsh-llm-retry` 用的（装了它就会按导出策略退避重试）。
   * 两种拼写都登记：shim 回的是 `soft-rate`，DSH 默认词汇是 `RATE_LIMIT`。
   */
  const RETRY_POLICY = resolveRetryPolicy(
    {
      mode: 'normal',
      maxRetries: 5,
      retryableCodes: ['soft-rate', 'RATE_LIMIT', 'server', 'SERVER'],
    },
    'dsh-connect-huaweicloud retryPolicy',
  );

  let profiles = new Map<string, ResolvedPiAiProviderProfile>([[PROVIDER, profileFor(PROVIDER)]]);

  const config: PiAiAdapterOptions = {
    profiles: () => profiles,
    auth: INERT_AUTH,
    resolveApiKey: async () => options.token(),
  };

  const adapter = new PiAiAdapter(config);

  /**
   * 思考档位菜单只列果办真正有的三档。
   *
   * pi-ai 的 `getSupportedThinkingLevels()` 里 `minimal` / `low` 是**无条件显示**的
   * （`models.js`：只有值设成 `null` 且档位是 `xhigh` / `max` 才会被删），所以在模型
   * 元数据层面最多只能压到 Off/Low/Medium/High 四行，永远会多出上游没有的 Low。
   *
   * 真正决定菜单的是这里：`PiAiAdapter.modelInfo()` 把 efforts 从上面那个函数摊出来，
   * 菜单与 `prepareCall` 的校验都读它。包一层换成上游真实档位 —— 果办只有
   * 「关思考 / 中强度 / 高强度」三种参数组合，就只给这三行。
   *
   * 为什么取 `modelInfo` 而不是别处：它是 adapter 自己的实例方法，`prepareCall` 与
   * 选择器都走它；换掉 `efforts` 之后，用户选不到上游没有的档，也就不会发出
   * 上游理解不了的 `reasoning_effort`。
   */
  interface ModelInfoLike {
    reasoning?: { efforts: readonly { id: string; name: string }[]; defaultEffort?: string };
  }
  const baseModelInfo = (
    adapter as unknown as { modelInfo: (...args: never[]) => ModelInfoLike }
  ).modelInfo.bind(adapter);
  (adapter as unknown as Record<string, unknown>)['modelInfo'] = (
    ...args: never[]
  ): ModelInfoLike => {
    const info = baseModelInfo(...args);
    const modelId = typeof (args as readonly unknown[])[2] === 'string' ? String((args as readonly unknown[])[2]) : undefined;
    const entry = modelId === undefined ? undefined : options.catalog().find((row) => row.id === modelId);
    const declared = entry?.reasoningLevels;
    // 生效值（上游声明 + 用户勾选的结果）决定要不要出现「关」这一档。
    const canDisable = entry?.supportsDisableReasoning === true;
    const efforts = upstreamEfforts(info, { ...(declared === undefined ? {} : { declared }), canDisable });
    if (efforts === undefined) return info;
    // 上游自己记的默认档位（`defaultReasoningLevel`）最准；读不到就让 DSH 用模型默认。
    const upstreamDefault = entry?.defaultReasoningLevel;
    let defaultEffort =
      upstreamDefault === undefined || declared === undefined
        ? undefined
        : harnessLevelFor(upstreamDefault, declared);
    // 用户关掉了「关思考」这一档，而默认档恰好是关 → 落到第一档可选的（不是硬塞 off）。
    if (defaultEffort !== undefined && !efforts.some((effort) => effort.id === defaultEffort)) {
      defaultEffort = efforts[0]?.id as ThinkingLevel | undefined;
    }
    if (defaultEffort === undefined && !canDisable && declared !== undefined && declared.length > 0) {
      defaultEffort = harnessLevelFor(declared[0]!, declared);
    }
    return {
      ...info,
      reasoning: {
        ...info.reasoning,
        efforts,
        ...(defaultEffort === undefined ? {} : { defaultEffort }),
      },
    };
  };

  /**
   * 选择器读的那条路（`llm.listModels`）由 pi-ai 实现，它只回
   * `provider/id/name/inputModalities/description` —— **没有倍率位**。
   * `registerModelDiscovery` 那条路会再被宿主白名单成固定字段，徽标同样到不了界面，
   * 所以倍率只能在这里补：包一层 `listModels`，按目录把倍率做成徽标。
   */
  const baseListModels = adapter.listModels.bind(adapter);
  adapter.listModels = (provider: string) =>
    baseListModels(provider).then((models) => withCatalogDetails(models, options.catalog()));

  return {
    adapter,
    invalidate: () => {
      // pi-ai 的 provider 模型列表是快照；目录变了必须重建 provider。
      profiles = new Map([[PROVIDER, profileFor(PROVIDER)]]);
    },
  };
}

/**
 * 选择器那行的名字：`DeepSeek-V4.1-Flash · 0.18x`。
 *
 * 选择器一行只有一个名字字段，倍率不并进名字就永远不出现；徽标位太小也太抢眼，
 * 用户明确要求放名字里，所以这里统一成「名字 + 空格 + `·` + 空格 + 倍率 + `x`」。
 *
 * 名字优先用果办目录的展示名：`deepseek-v4.1-flash-1017` 这种上游 id 是给机器看的，
 * 果办自己的界面写 `DeepSeek-V4.1-Flash-1017`；两边显示同一句话，用户才不用脑内翻译。
 *
 * @param model - 目录条目。
 * @returns 带倍率的名字；没有倍率时就是原名。
 */
export function catalogName(model: GatewayModel): string {
  const base = modelDisplayName(model);
  const rate = coefficientInline(model.coefficient);
  return rate === undefined ? base : `${base} · ${rate}`;
}

/**
 * 果办**真正支持**的思考档位，只有这三档。
 *
 * 果办没有 DSH 那种七级滑条，它只有三种参数组合（它自己的四个「档位模型」背后就是
 * 这三种）：关思考、开思考 + medium、开思考 + high。菜单照这三行列，多一行都是骗人 ——
 * 用户选了上游不认的档，请求要么被忽略、要么报错。
 *
 * `id` 就是请求里最终发出去的 `reasoning_effort` 值（见 `protocol/client.ts` 的
 * `applyThinkingGear`），`name` 是菜单上显示的名字。
 */
export const UPSTREAM_EFFORTS = THINKING_LEVELS.map((level) => ({
  id: level,
  name: THINKING_LEVEL_NAMES[level],
}));

/**
 * 把 pi-ai 摊出来的档位列表换成上游真实的三档。
 *
 * 非推理模型（`reasoning` 缺省）原样返回：那种模型根本没有档位菜单，不该被塞进三档。
 *
 * @param info - `modelInfo()` 的返回值。
 * @returns 三档列表；模型不声明 reasoning 时 `undefined`（调用方保持原样）。
 */
export function upstreamEfforts(
  info: {
    reasoning?: { efforts: readonly { id: string; name: string }[]; defaultEffort?: string };
    id?: string;
  },
  options: {
    readonly declared?: readonly string[];
    /** 生效的「可关闭思考」：缺省时按上游声明（读不到就当不能关）。 */
    readonly canDisable?: boolean;
  } = {},
): readonly { id: string; name: string }[] | undefined {
  if (info.reasoning === undefined) return undefined;
  const declared = options.declared;
  // 模型没有思考档位（声明为空数组）= 不需要开关思考，整块 reasoning 菜单都不该出现。
  if (declared !== undefined && declared.length === 0) return undefined;
  // 上游声明了几档就只列几档（`glm-5.2` 只有两档就不给「中」）；缺档位（客户端没开）给低/中/高。
  const steps: readonly ThinkingLevel[] =
    declared === undefined ? ['low', 'medium', 'high'] : thinkingStepsFor(declared);
  // 用户没改过时跟上游声明走：只有声明允许关（`supportsDisableReasoning`）的模型才给「关」。
  const canDisable = options.canDisable === true;
  const levels: readonly ThinkingLevel[] = canDisable ? ['off', ...steps] : [...steps];
  return levels.map((level) => ({ id: level, name: THINKING_LEVEL_NAMES[level] }));
}

/** 展示名：果办目录给的人类可读名优先，其次网关的 `name`，最后退回 id。 */
export function modelDisplayName(model: GatewayModel): string {
  const studioName = model.displayName?.trim();
  if (studioName !== undefined && studioName !== '') return studioName;
  return model.name !== '' ? model.name : model.id;
}

/** 倍率写成 `0.18x`（两位小数、去掉多余的 0）；缺失或非法返回 `undefined`。 */
export function coefficientInline(coefficient: number | undefined): string | undefined {
  if (coefficient === undefined || !Number.isFinite(coefficient) || coefficient <= 0) return undefined;
  return `${String(Number(coefficient.toFixed(2)))}x`;
}

/**
 * 把目录里的倍率与上下文窗口补进选择器条目。
 *
 * 选择器读 `adapter.listModels`（pi-ai 实现），它只回 id / name / 模态；倍率与
 * 「上下文 · 深度思考」这句说明只能在这里补，`registerModelDiscovery` 那条路会被
 * 宿主白名单成固定字段。
 *
 * @param models - `adapter.listModels` 原样返回的条目。
 * @param catalog - 当前目录（`advertised()`）。
 * @returns 补好名字与说明的条目。
 */
export function withCatalogDetails(
  models: readonly LlmModelInfo[],
  catalog: readonly GatewayModel[],
): LlmModelInfo[] {
  if (models.length === 0) return [...models];
  const byId = new Map(catalog.map((entry) => [entry.id, entry]));
  return models.map((info) => {
    const entry = byId.get(info.id);
    if (entry === undefined) return info;
    return {
      ...info,
      name: catalogName(entry),
      description: modelDescription(entry),
      inputModalities: entry.supportsImages ? ['text', 'image'] : ['text'],
    };
  });
}

/**
 * 一行模型在列表里的说明。
 *
 * 只有**果办目录真给了读数**才写上下文窗口：兜底值（1M）是我们自己填的预算，
 * 印出来就成了假的「上游说 1M」。推理能力同理，只信 `isReasoning`。
 *
 * 四个档位（Auto / 快速 / 均衡 / 极致）写它们自己的说明：档位没有「上下文」「深度思考」
 * 这两项读数，讲清「这一档会怎么思考」才有用。
 *
 * @param model - 目录条目。
 * @returns 说明文本；都没有时返回 `undefined`，让宿主省略这一行。
 */
export function modelDescription(model: GatewayModel): string | undefined {
  const gear = gearOf(model.id);
  if (gear !== undefined) return gear.note;
  const parts: string[] = [];
  if (model.contextFromStudio === true) parts.push(`上下文 ${formatContextWindow(model.contextWindow)}`);
  if (model.supportsReasoning === true) {
    parts.push(model.supportsDisableReasoning === true ? '深度思考 · 可关闭' : '深度思考');
  }
  if (model.upstreamCapabilities?.supportsImageInput === true && model.supportsImages === true) parts.push('图片');
  return parts.length === 0 ? undefined : parts.join(' · ');
}

/** 上下文窗口压成 `1M` / `198K` 这种好读的形式。 */
export function formatContextWindow(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '—';
  if (tokens >= 1024 * 1024) return `${String(Number((tokens / (1024 * 1024)).toFixed(1)))}M`;
  if (tokens >= 1024 * 990) return '1M';
  if (tokens >= 1024) return `${String(Math.round(tokens / 1024))}K`;
  return String(tokens);
}

/**
 * 把目录条目转成 DSH 的 `LlmModelInfo`（模型发现接口要用）。
 *
 * @param models - 目录。
 * @returns DSH 侧的模型描述。
 */
export function toLlmModelInfos(models: readonly GatewayModel[]): LlmModelInfo[] {
  return models.map((model) => ({
    provider: PROVIDER,
    id: model.id,
    name: catalogName(model),
    description: modelDescription(model),
    inputModalities: model.supportsImages ? (['text', 'image'] as const) : (['text'] as const),
  }));
}

