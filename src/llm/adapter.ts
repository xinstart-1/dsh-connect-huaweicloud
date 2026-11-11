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
import { resolveRetryPolicy, type LlmModelBadge, type LlmModelInfo } from '@deepseek-ai/dsh-llm';
import { createProvider, type Model, type Provider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { DISPLAY_NAME, PROVIDER, REQUEST_IMAGE_BUDGETS, STREAM_IDLE_TIMEOUT_MS } from '../constants.ts';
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
const THINKING_LEVELS = { low: 'low', medium: 'medium', high: 'high' } as const;

/** 把一个目录条目变成 pi-ai 的 chat model。 */
function toPiModel(info: GatewayModel, baseUrl: string): Model<'openai-completions'> {
  return {
    id: info.id,
    name: info.name,
    api: 'openai-completions',
    provider: PROVIDER,
    baseUrl,
    input: info.supportsImages ? ['text', 'image'] : ['text'],
    cost: NO_COST,
    contextWindow: info.contextWindow,
    maxTokens: info.maxTokens,
    reasoning: false,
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
   * 选择器读的那条路（`llm.listModels`）由 pi-ai 实现，它只回
   * `provider/id/name/inputModalities/description` —— **没有倍率位**。
   * `registerModelDiscovery` 那条路会再被宿主白名单成固定字段，徽标同样到不了界面，
   * 所以倍率只能在这里补：包一层 `listModels`，按目录把倍率做成徽标。
   */
  const baseListModels = adapter.listModels.bind(adapter);
  adapter.listModels = (provider: string) =>
    baseListModels(provider).then((models) => withCoefficientBadges(models, options.catalog()));

  return {
    adapter,
    invalidate: () => {
      // pi-ai 的 provider 模型列表是快照；目录变了必须重建 provider。
      profiles = new Map([[PROVIDER, profileFor(PROVIDER)]]);
    },
  };
}

/**
 * 把目录里的倍率补成选择器徽标。
 *
 * @param models - `adapter.listModels` 原样返回的条目（选择器就吃这一份）。
 * @param catalog - 当前目录（`advertised()`，已带 `coefficient`）。
 * @returns 补上徽标的条目；目录里没有或倍率缺失的原样返回。
 */
export function withCoefficientBadges(
  models: readonly LlmModelInfo[],
  catalog: readonly GatewayModel[],
): LlmModelInfo[] {
  if (models.length === 0) return [...models];
  const byId = new Map(catalog.map((entry) => [entry.id, entry.coefficient]));
  return models.map((info) => {
    const badge = coefficientSwatch(byId.get(info.id));
    return badge === undefined ? info : { ...info, badge };
  });
}

/**
 * 倍率 → 徽标：倍率就是选择器里唯一能挂的额外事实。
 *
 * 语气只用「便宜 / 更贵 / 无关」三种含义，不额外编造「限时」「新品」这类上游没说的标签；
 * 倍率为 1（不打折也不加价）时不占位置。
 */
export function coefficientSwatch(coefficient: number | undefined): LlmModelBadge | undefined {
  const text = coefficientLabel(coefficient);
  if (text === undefined || coefficient === undefined || coefficient === 1) return undefined;
  return { text, tone: coefficient < 1 ? 'info' : 'warning' };
}

/**
 * 把目录条目转成 DSH 的 `LlmModelInfo`（模型发现接口要用）。
 *
 * @param models - 目录。
 * @returns DSH 侧的模型描述。
 */
export function toLlmModelInfos(models: readonly GatewayModel[]): LlmModelInfo[] {
  return models.map((model) => {
    const badge = coefficientBadge(model.coefficient);
    return {
    provider: PROVIDER,
    id: model.id,
    name: model.name,
    description: `${String(Math.round(model.contextWindow / 1000))}K 上下文`,
    inputModalities: model.supportsImages ? (['text', 'image'] as const) : (['text'] as const),
    ...(badge === undefined ? {} : { badge }),
    };
  });
}

/** 统一保留两位有效小数，避免浮点尾差污染模型选择器。 */
export function coefficientLabel(coefficient: number | undefined): string | undefined {
  if (coefficient === undefined || !Number.isFinite(coefficient) || coefficient <= 0) return undefined;
  return 'x' + Number(coefficient.toFixed(2)).toString();
}

/** 默认倍率没有额外信息，因此不占用选择器空间。 */
export function coefficientBadge(coefficient: number | undefined): LlmModelBadge | undefined {
  const text = coefficientLabel(coefficient);
  return text === undefined || coefficient === 1 ? undefined : { text, tone: 'neutral' };
}
