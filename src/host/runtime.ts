/**
 * 运行时：把仓库、账号、目录、登录与上游编成一份「界面能读的状态 + 能执行的动作」。
 *
 * 这一层是**唯一**持有可变状态的地方（目录缓存、桌面端探测结果、当前服务账号）。
 * 它不做渲染（浏览器半边）、不做协议解析（`protocol/`）、不决定令牌怎么续（`accounts`）。
 *
 * 三条不变量：
 * 1. 任何动作的返回值都不含令牌 —— 页面能拿到的只有归一好的展示数据。
 * 2. 目录只来自上游 `/models`：没有兜底表，第一份目录拿到之前它是空的。所以「拉目录
 *    失败」只能保留旧值、不能清空 —— 一次抖动不该让选择器里的模型全消失。
 * 3. 额度只在有新鲜读数时参与展示；读不到就是不显示，绝不显示 0（会被读成「额度用完」）。
 *
 * @module dsh-connect-huaweicloud/host/runtime
 */

import type { DesktopProbe } from '../credentials/probe.ts';
import type { Vault } from '../credentials/vault.ts';
import { MODEL_GEARS, gearOf } from '../constants.ts';
import type { GatewayModel } from '../protocol/client.ts';
import { CONTEXT_WINDOW_MAX, CONTEXT_WINDOW_MIN, normalizeContextWindow, type PluginState } from '../state.ts';
import type {
  ActionResult,
  GatewayCredential,
  HostAction,
  ModelView,
  PoolCandidate,
  QuotaReading,
  StatusSnapshot,
  StoredAccount,
} from '../types.ts';
import type { Accounts } from './accounts.ts';
import type { LoginManager } from './login.ts';
import { failoverCandidates, pickAccount } from './pool.ts';

type PoolCandidateLike = Parameters<typeof pickAccount>[0]['candidates'][number];
import type { CloudQuotaReader } from './cloud-quota.ts';
import { FALLBACK_RATES } from './fallback-catalog.ts';
import type { QuotaReader } from './quota.ts';
import type { RatesReader } from './rates.ts';
import type { StudioReader } from './studio.ts';
import type { StatusInput } from './status.ts';

/** 桌面端探测结果的缓存时长：每次探测要起 PowerShell，约 400 ms。 */
const DESKTOP_PROBE_TTL_MS = 10 * 60 * 1000;

/** 运行时依赖。 */
export interface RuntimeOptions {
  readonly accounts: Accounts;
  readonly vault: Vault;
  readonly login: LoginManager;
  readonly quota: QuotaReader;
  /**
   * 云端额度通道：不依赖桌面客户端。
   *
   * 有它就先问云端（STS 签名直连），失败再退回本机控制面 —— 客户端开着时本机那条
   * 更快也更新，客户端关着时只有云端能给数字。
   */
  readonly cloudQuota?: CloudQuotaReader;
  readonly rates: RatesReader;
  /** 果办自己的模型目录读数（上下文窗口 / 是否支持深度思考）。 */
  readonly studio: StudioReader;
  /** 拉一次模型目录；失败抛错。 */
  readonly listModels: (gateway: GatewayCredential) => Promise<GatewayModel[]>;
  /** 读管理状态。 */
  readonly readState: () => PluginState;
  readonly saveState: (patch: Partial<PluginState>) => Promise<void>;
  /** 探测本机桌面端。 */
  readonly probeDesktop: () => Promise<DesktopProbe>;
  /** 构建状态快照。 */
  readonly buildStatus: (input: StatusInput) => Promise<StatusSnapshot>;
  readonly warn: (message: string) => void;
  /** 目录变化后通知 adapter 重建 profiles。 */
  readonly onCatalog?: () => void;
  /** 当前服务账号变化时通知入口（状态里要显示「当前使用」）。 */
  readonly onActiveChange?: (id: string | undefined) => void;
  readonly now?: () => number;
}

/** 运行时。 */
export interface Runtime {
  /** 构建状态文档（按需刷新缓存，但不主动发上游请求）。 */
  status(): Promise<StatusSnapshot>;
  /** 执行一个白名单动作。 */
  run(action: HostAction, body: Record<string, unknown>): Promise<ActionResult>;
  /** 完整目录（上游顺序；shim 钳制与状态视图读它，不受勾选影响）。 */
  catalog(): readonly GatewayModel[];
  /** 对 DSH 可见的目录（勾选过滤后的那份；adapter 与模型发现读它）。 */
  advertised(): readonly GatewayModel[];
  /** 上一次桌面端探测结果（状态快照读它）。 */
  desktop(): DesktopProbe;
  /** 某账号的额度读数（状态快照读它）。 */
  quotaOf(id: string): QuotaReading | undefined;
  /** 启动后预热：同步桌面端、拉目录。 */
  warm(): Promise<void>;
  /** 池候选（shim 换号用，已按优先级排序）。 */
  candidates(): Promise<readonly { accountId: string; gateway: GatewayCredential }[]>;
  /** 一次请求结束后回报结果，让健康度跟着真实结果走。 */
  noteOutcome(accountId: string, kind: 'success' | 'failure', failureKind?: string, message?: string): void;
  dispose(): void;
}

/** 从动作体里取非空字符串。 */
function textOf(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** 从动作体里取字符串数组。 */
function stringsOf(body: Record<string, unknown>, key: string): string[] | undefined {
  const value = body[key];
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === 'string');
}

/** 从动作体里取布尔字段。 */
function boolOf(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  return typeof value === 'boolean' ? value : undefined;
}

/**
 * 勾选过滤：把用户取消勾选的模型从目录里去掉，**保留上游顺序**。
 *
 * DSH 的模型选择器按 adapter 声明的顺序列出，「模型」面板的勾选决定这份目录里出现
 * 哪些模型。存的是取消名单，所以上游新增的模型默认可见；过滤结果为空（手改状态文件
 * 把全部取消）时退回完整目录——选择器里一个模型都没有，等于插件把自己下架了。
 *
 * @param models - 上游目录（顺序有意义）。
 * @param disabled - 用户取消勾选的模型 id；缺省表示全勾。
 * @returns 可见目录（没有取消项时原样返回同一个数组）。
 */
export function filterEnabledModels(
  models: readonly GatewayModel[],
  disabled: readonly string[] | undefined,
): readonly GatewayModel[] {
  if (disabled === undefined || disabled.length === 0) return models;
  const off = new Set(disabled);
  const kept = models.filter((entry) => !off.has(entry.id));
  return kept.length > 0 ? kept : models;
}

/** 只接受控制面与目录的精确同名项，避免把倍率误贴到相近型号。 */
export function withCoefficients(models: readonly GatewayModel[], rates: ReadonlyMap<string, number>): readonly GatewayModel[] {
  if (rates.size === 0) return models;
  let changed = false;
  const result = models.map((model) => {
    const coefficient = rates.get(model.id.trim());
    if (coefficient === undefined) return model;
    changed = true;
    return { ...model, coefficient };
  });
  return changed ? result : models;
}

/**
 * 只保留果办**客户端选择器**里的模型，顺序也照客户端。
 *
 * 为什么不是套网关的 `/models` 再筛：那是 ModelArts 的原始部署表，混着 `-test` /
 * `-host` / `-bnt` 这类内部部署，客户端一个都不显示。用户要求「以果办客户端展示的
 * 模型为准」，所以清单直接取 `GET /api/maas-models` 的 `list`（客户端下拉框的数据源），
 * 网关目录只用来确认「这个 id 此刻真的能调」和补上下文窗口。
 *
 * 三种退化：
 * - 客户端清单没读到（客户端没在跑）→ 退回网关全量，选择器不变空；
 * - 清单里的 id 网关没有（已下架/无权）→ 跳过，免得点了必然报错；
 * - 一条都对不上 → 退回网关全量。
 *
 * @param models - 网关目录（已补齐能力读数），作为可调用性的事实来源。
 * @param clientModels - 客户端清单（顺序有意义）。
 * @returns 客户端顺序的目录；退化时返回网关原数组。
 */
export function withClientCatalog(
  models: readonly GatewayModel[],
  clientModels: readonly {
    readonly id: string;
    readonly displayName?: string;
    readonly contextLength?: number;
    readonly reasoningLevels?: readonly { readonly effort: string }[];
    readonly defaultReasoningLevel?: string;
    readonly supportsImage?: boolean;
    readonly supportsImageInput?: boolean;
    readonly supportsDisableReasoning?: boolean;
  }[],
): readonly GatewayModel[] {
  if (clientModels.length === 0) return models;
  const byId = new Map(models.map((entry) => [entry.id.trim(), entry]));
  const kept: GatewayModel[] = [];
  for (const item of clientModels) {
    const model = byId.get(item.id.trim());
    if (model === undefined) continue;
    // 客户端清单的 `displayName` 是它下拉框里印的那句，优先于其它来源。
    const next: GatewayModel = {
      ...model,
      ...(item.displayName === undefined ? {} : { displayName: item.displayName }),
      // 客户端给的窗口是精确 token（`glm-5.2` = 196608），能力表只给 `198K` 这种四舍五入的标签。
      ...(item.contextLength === undefined
        ? {}
        : { contextWindow: item.contextLength, contextFromStudio: true, contextFromClient: true }),
      // 客户端声明了档位 = 这个模型能开思考：没有这一句，pi-ai 会把它当非推理模型，
      // 选择器里干脆不出档位菜单（客户端没开、能力表也没覆盖到的模型会中招）。
      ...(item.reasoningLevels === undefined
        ? {}
        : {
            reasoningLevels: item.reasoningLevels.map((level) => level.effort),
            ...(item.reasoningLevels.length > 0 ? { supportsReasoning: true } : {}),
          }),
      ...(item.defaultReasoningLevel === undefined ? {} : { defaultReasoningLevel: item.defaultReasoningLevel }),
      // 上游的图片声明是**读数**：`false` 也要覆盖网关按 id 猜出来的值，不能只认 `true`。
      ...(typeof item.supportsImageInput === 'boolean'
        ? { supportsImages: item.supportsImageInput }
        : item.supportsImage === true
          ? { supportsImages: true }
          : {}),
      // 上游原始声明留一份：界面要显示「上游原本怎么声明」，用户覆盖后也不该被冲掉。
      ...(typeof item.supportsImageInput === 'boolean' || typeof item.supportsDisableReasoning === 'boolean' || item.supportsImage === true
        ? {
            upstreamCapabilities: {
              ...(typeof item.supportsImageInput === 'boolean'
                ? { supportsImageInput: item.supportsImageInput }
                : item.supportsImage === true
                  ? { supportsImageInput: true }
                  : {}),
              ...(typeof item.supportsDisableReasoning === 'boolean'
                ? { supportsDisableReasoning: item.supportsDisableReasoning }
                : {}),
            },
          }
        : {}),
      ...(typeof item.supportsDisableReasoning === 'boolean'
        ? { supportsDisableReasoning: item.supportsDisableReasoning }
        : {}),
    };
    kept.push(next);
  }
  return kept.length > 0 ? kept : models;
}

/** 能力勾选状态（状态文件里的 imageModelIds / offModelIds 与显式标记）。 */
export interface CapabilityPreferences {
  readonly imageModelIds?: readonly string[];
  readonly imageSelectionExplicit?: boolean;
  readonly offModelIds?: readonly string[];
}

/**
 * 生效的「图片」模型集合。
 *
 * 照 WorkBuddy：用户没亲手改过时，勾选 = 上游声明能收图（`supportsImageInput === true`），
 * 其余一律不勾；一旦用户改过任何一个，名单完全以用户为准（「全部取消」也是一种决定）。
 */
export function effectiveImageModels(
  models: readonly GatewayModel[],
  prefs: CapabilityPreferences,
): Set<string> {
  const chosen = new Set(prefs.imageModelIds ?? []);
  if (prefs.imageSelectionExplicit === true) return chosen;
  for (const model of models) {
    if (model.upstreamCapabilities?.supportsImageInput === true) chosen.add(model.id);
  }
  return chosen;
}

/**
 * 生效的「可关闭思考」模型集合。
 *
 * 状态里有 `offModelIds` 就以它为准（显式空数组 = 用户全部取消）；没有则跟上游声明走：
 * 只有 `supportsDisableReasoning === true` 的模型才默认提供「关」档。
 */
export function effectiveOffModels(
  models: readonly GatewayModel[],
  prefs: CapabilityPreferences,
): Set<string> {
  if (prefs.offModelIds !== undefined) return new Set(prefs.offModelIds);
  const chosen = new Set<string>();
  for (const model of models) {
    if (model.upstreamCapabilities?.supportsDisableReasoning === true) chosen.add(model.id);
  }
  return chosen;
}

/**
 * 把用户的能力勾选贴到目录上的**生效值**：`supportsImages` 与 `supportsDisableReasoning`。
 *
 * 原始声明留在 `upstreamCapabilities`，不随用户勾选变化；界面靠它显示「上游原本怎么声明」。
 * 只改生效值，不改其它字段；空目录原样返回。
 */
export function withCapabilitySelections(
  models: readonly GatewayModel[],
  prefs: CapabilityPreferences,
): readonly GatewayModel[] {
  if (models.length === 0) return models;
  const images = effectiveImageModels(models, prefs);
  const offs = effectiveOffModels(models, prefs);
  return models.map((model) => ({
    ...model,
    supportsImages: images.has(model.id),
    supportsDisableReasoning: offs.has(model.id),
  }));
}

/**
 * 把果办的四个档位（Auto / 快速 / 均衡 / 极致）并进目录，排在最前。
 *
 * 档位在果办那边就是**模型选择**，不是思考强度滑条：选了「极致」就是「用哪个模型 +
 * 开多强的思考」一起定。所以这里把它们做成真实的目录条目让 DSH 选择器列出来，请求里
 * 发的 `model` 就是档位名，由 shim 在发往上游前翻成具体模型 + 思考参数（见
 * `protocol/client.ts` 的 `applyModelGear`）。
 *
 * 三条细节：
 * - 档位不挂倍率：倍率是具体模型的价钱，档位是策略，标上去会随上游换模型而说谎。
 * - 档位的上下文窗口 / 输出上限 / 图片能力取它落到的那个具体模型，否则 DSH 侧预算对不上。
 * - 具体模型从 `models`（网关全量）里找，不受展示清单筛选影响；找不到就退回第一条。
 *
 * @param models - 网关全量目录（已补过倍率与果办能力读数）。
 * @param display - 选择器展示清单（档位排在它前面）；缺省等于 `models`。
 * @returns 档位 + 展示清单；全量为空时原样返回。
 */
export function withModelGears(
  models: readonly GatewayModel[],
  display: readonly GatewayModel[] = models,
): readonly GatewayModel[] {
  if (models.length === 0) return models;
  const byId = new Map(models.map((entry) => [entry.id.trim(), entry]));
  const gears: GatewayModel[] = [];
  for (const gear of MODEL_GEARS) {
    const concrete = byId.get(gear.concrete.trim()) ?? models[0];
    if (concrete === undefined) continue;
    gears.push({
      id: gear.id,
      name: gear.label,
      contextWindow: concrete.contextWindow,
      maxTokens: concrete.maxTokens,
      supportsImages: concrete.supportsImages,
      // 档位已经把思考开关定死了，不再给 DSH 一个会互相打架的强度选择器；
      // 图片能力照落地模型继承（auto 落到 deepseek，就能收图）。
      supportsReasoning: false,
      ...(concrete.upstreamCapabilities === undefined ? {} : { upstreamCapabilities: concrete.upstreamCapabilities }),
    });
  }
  return gears.length === 0 ? display : [...gears, ...display];
}

/**
 * 把果办目录里的能力读数（展示名 / 上下文窗口 / 是否支持深度思考）贴到网关上拉到的模型上。
 *
 * 网关只给 id，所以这三项只能来自控制面；控制面没有的 id 保持网关原值（不猜）。
 *
 * @param models - 网关目录。
 * @param studio - 果办目录读数。
 * @returns 补齐后的目录；没有可用读数时原样返回同一个数组。
 */
/**
 * 把用户手改的上下文窗口贴到目录上。
 *
 * 为什么放在链路最后：上游目录与果办读数每一轮都会重算，覆盖值必须压在它们之上，
 * 否则刷新一次就被改回去。
 *
 * 只改 `contextWindow`，并记 `contextFromStudio = true` —— 那是「这个数有出处」的标记，
 * 让选择器里那行说明照常显示上下文；窗口不合法（状态文件被手改坏）的条目原样保留。
 *
 * @param models - 已补齐上游读数的目录。
 * @param overrides - 模型 id → token；空表时原样返回同一个数组。
 * @returns 贴好覆盖值的目录。
 */
/**
 * 把额度读数贴到池候选上：余额与「最近一次到期」是池排序键二、三的唯一事实来源。
 *
 * 不做这一步，`credits` / `nearestExpiryMs` 永远是 `undefined`，两个排序键等于不存在 ——
 * 池就退化成「凭据最晚过期的先用」，与「快过期先花」完全无关。
 *
 * @param rows - 账号候选（由 `accounts.candidates()` 给的可调用性判定）。
 * @param readings - 账号 id → 额度读数；没有读数的账号原样返回（当作「读不到」，不当成 0）。
 * @returns 贴好余额与到期时间的候选，顺序不变。
 */
export function attachQuota(
  rows: readonly PoolCandidate[],
  readings: ReadonlyMap<string, { readonly remaining?: number; readonly nearestExpiryMs?: number }>,
): PoolCandidate[] {
  return rows.map((row) => {
    const reading = readings.get(row.id);
    if (reading === undefined) return row;
    return {
      ...row,
      ...(reading.remaining === undefined ? {} : { credits: reading.remaining }),
      ...(reading.nearestExpiryMs === undefined ? {} : { nearestExpiryMs: reading.nearestExpiryMs }),
    };
  });
}

export function withContextOverrides(
  models: readonly GatewayModel[],
  overrides: Readonly<Record<string, number>>,
): readonly GatewayModel[] {
  const ids = Object.keys(overrides);
  if (ids.length === 0) return models;
  let changed = false;
  const result = models.map((model) => {
    const raw = overrides[model.id.trim()];
    const window = normalizeContextWindow(raw);
    if (window === undefined || window === model.contextWindow) return model;
    changed = true;
    return { ...model, contextWindow: window, contextFromStudio: true };
  });
  return changed ? result : models;
}

export function withStudioCapabilities(
  models: readonly GatewayModel[],
  studio: ReadonlyMap<string, { displayName?: string; contextWindow?: number; supportsReasoning: boolean }>,
): readonly GatewayModel[] {
  if (studio.size === 0) return models;
  let changed = false;
  const result = models.map((model) => {
    const entry = studio.get(model.id.trim());
    if (entry === undefined) return model;
    const next: GatewayModel = {
      ...model,
      ...(entry.displayName === undefined ? {} : { displayName: entry.displayName }),
      ...(entry.contextWindow === undefined
        ? {}
        : { contextWindow: entry.contextWindow, contextFromStudio: true }),
      ...(entry.supportsReasoning ? { supportsReasoning: true } : {}),
    };
    if (
      next.displayName !== model.displayName ||
      next.contextWindow !== model.contextWindow ||
      next.supportsReasoning !== model.supportsReasoning ||
      next.contextFromStudio !== model.contextFromStudio
    ) {
      changed = true;
    }
    return next;
  });
  return changed ? result : models;
}

/**
 * 建运行时。
 *
 * @param options - 账号、登录、额度、目录与状态读写。
 * @returns 运行时。
 */
export function createRuntime(options: RuntimeOptions): Runtime {
  const now = options.now ?? ((): number => Date.now());

  // 目录只来自上游 `/models`：没有兜底表，取不到就是空的（宁可没有模型，也不编造）。
  let catalog: readonly GatewayModel[] = [];
  /**
   * 上游/果办给出的窗口（未含用户覆盖）。
   *
   * 界面要能回答「这个模型的原始读数是多少」，而目录里的 `contextWindow` 已经被覆盖过；
   * 每轮刷新时顺手记一份，覆盖被清掉时界面立刻退回原始值。
   */
  const defaultContextWindows = new Map<string, number>();
  let desktop: DesktopProbe = { installed: false, reason: 'desktop-missing', accounts: [] };
  let desktopProbedAtMs = 0;
  let activeId: string | undefined;
  const quotaByAccount = new Map<string, QuotaReading>();
  let disposed = false;

  /** 目录写入口：唯一一处更新缓存 + 通知 adapter。空结果不覆盖旧目录。 */
  const setCatalog = (next: readonly GatewayModel[]): void => {
    if (next.length === 0) return;
    catalog = next;
    options.onCatalog?.();
  };

  /** 用户取消勾选的模型 id；列表里可能含上游已下架的 id，比较时逐条对目录。 */
  const disabledModels = (): readonly string[] => options.readState().disabledModels ?? [];

  /** 用户手动改过的上下文窗口；动作改完立刻生效（下次重建目录时读一次）。 */
  const contextWindows = (): Readonly<Record<string, number>> => options.readState().contextWindows ?? {};

  /**
   * 对 DSH 可见的目录：勾选表里勾上的模型，保留上游顺序。
   */
  const advertisedCatalog = (): readonly GatewayModel[] =>
    filterEnabledModels(catalog, disabledModels());

  /** 卡片用的模型视图：每条带上自己的勾选状态。 */
  const viewModels = (): ModelView[] => {
    const shown = new Set(advertisedCatalog().map((entry) => entry.id));
    const overrides = contextWindows();
    const prefs = options.readState();
    const images = effectiveImageModels(catalog, prefs);
    const offs = effectiveOffModels(catalog, prefs);
    return catalog.map((entry) => {
      const override = overrides[entry.id];
      return {
        ...entry,
        enabled: shown.has(entry.id),
        // 卡片勾选框看的是「生效集合」，不是模型自己声明的那个值。
        imageSelected: images.has(entry.id),
        offSelected: offs.has(entry.id),
        // 档位不是真模型：它的窗口跟着落地的那个具体模型走，界面不给它单独的数字框。
        ...(gearOf(entry.id) === undefined ? {} : { gear: true }),
        ...(override === undefined ? {} : { contextWindowOverride: override }),
        // 覆盖生效时把原始读数一并透出：界面要能显示「默认 1M」，否则用户改完就失去参照。
        ...(override === undefined
          ? {}
          : { contextWindowDefault: defaultContextWindows.get(entry.id) ?? entry.contextWindow }),
        ...(entry.upstreamCapabilities?.supportsImageInput === undefined
          ? {}
          : { upstreamSupportsImageInput: entry.upstreamCapabilities.supportsImageInput }),
        ...(entry.upstreamCapabilities?.supportsDisableReasoning === undefined
          ? {}
          : { upstreamSupportsDisableReasoning: entry.upstreamCapabilities.supportsDisableReasoning }),
      };
    });
  };

  /**
   * 按优先级列出可尝试的账号 id。
   *
   * 池挑不出人（勾选为空 / 全不可用）时仍然要能读目录与发请求，所以退回「任意有凭据的账号」：
   * 让上游给出真实错误，比本地直接 503 更容易定位。
   */
  const attemptOrder = async (): Promise<string[]> => {
    const rows = await options.accounts.candidates();
    const state = options.readState();
    // 池开着才有必要读额度：池关着时 pickAccount 只看 selectedId，读数拿不到也不影响结果。
    if (state.accountPoolEnabled) {
      const stored = await options.vault.list().catch(() => []);
      const byId = new Map(stored.map((account) => [account.id, account]));
      await Promise.all(
        rows
          .filter((row) => row.inPool)
          .map(async (row) => {
            const account = byId.get(row.id);
            if (account !== undefined) await readQuota(account).catch(() => undefined);
          }),
      );
    }
    const candidates = withQuota(rows);
    const choice = pickAccount({
      poolEnabled: state.accountPoolEnabled,
      ...(state.selectedId === undefined ? {} : { currentId: state.selectedId }),
      candidates,
      nowMs: now(),
    });
    // 首个之后的顺序也该按同一套排序键（临期先花），否则换号时会退回到「记录顺序」。
    const ranked = state.accountPoolEnabled
      ? failoverCandidates({
          poolEnabled: true,
          ...(state.selectedId === undefined ? {} : { currentId: state.selectedId }),
          candidates,
          firstId: choice.id ?? '',
          nowMs: now(),
        })
      : [];
    const order: string[] = [];
    if (choice.id !== undefined) order.push(choice.id);
    for (const id of ranked) {
      if (!order.includes(id)) order.push(id);
    }
    for (const row of rows) {
      if (!order.includes(row.id)) order.push(row.id);
    }
    if (order.length === 0 && state.selectedId !== undefined) order.push(state.selectedId);
    return order;
  };

  const withQuota = (rows: readonly PoolCandidateLike[]): PoolCandidateLike[] =>
    attachQuota(rows, quotaByAccount);

  /** 上游读数（未含用户覆盖、未并档位）：改窗口时从它重算，不重新发请求。 */
  let catalogBase: readonly GatewayModel[] = [];
  /** 上一次读到的果办客户端展示清单；重算目录时沿用，免得选择器条目顺序跳动。 */
  let catalogClientModels: readonly { readonly id: string; readonly displayName?: string }[] = [];

  /**
   * 按当前状态重算目录：贴用户覆盖 → 并档位 → 写缓存并广播。
   *
   * 顺序有意义：覆盖必须贴在并档位**之前**，档位继承它落到的那个具体模型的窗口；
   * 反过来档位就还印着上游的旧值。
   */
  const applyContextWindows = (): void => {
    if (catalogBase.length === 0) return;
    // 先并客户端清单（那里有精确窗口与思考档位），再贴用户覆盖 —— 顺序反过来用户改的
    // 窗口会被客户端读数当场改回去，界面看起来就是「改完没生效」。
    const upstream = withClientCatalog(catalogBase, catalogClientModels);
    // 用户的能力勾选（图片 / 可关闭思考）压在客户端声明之上，但保存在 catalogBase 之外的
    // state 里；catalogBase 本身保持上游原样，重算时永远从同一份事实出发。
    const prefs = options.readState();
    const selected = withCapabilitySelections(upstream, prefs);
    const adjusted = withContextOverrides(selected, contextWindows());
    // 默认窗口取自**未覆盖**的那份：界面要显示「果办原本给的是 1M」。
    defaultContextWindows.clear();
    for (const entry of withModelGears(upstream, upstream)) {
      defaultContextWindows.set(entry.id, entry.contextWindow);
    }
    setCatalog(withModelGears(adjusted, adjusted));
  };

  /** 拉一次目录；失败保留旧目录（目录是能活过重启的事实，一次失败不该让它消失）。 */
  const refreshCatalog = async (): Promise<string | undefined> => {
    for (const id of await attemptOrder()) {
      const gateway = await options.accounts.gatewayOf(id).catch(() => undefined);
      if (gateway === undefined) continue;
      try {
        const models = await options.listModels(gateway);
        // 三路控制面读数并行取：倍率（计费）、能力（上下文窗口 / 推理）与客户端清单（显示谁），
        // 互不依赖。
        const [rates, studio, clientModels] = await Promise.all([
          options.rates.read(),
          options.studio.read(),
          options.studio.readClientModels(),
        ]);
        // 倍率读不到（客户端没开）时用内置快照垫底：选择器里的 ` · 0.18x` 不该跟着消失。
        const effectiveRates = rates.size > 0 ? rates : FALLBACK_RATES;
        const decorated = withCoefficients(withStudioCapabilities(models, studio), effectiveRates);
        // 展示清单以果办客户端为准；档位的落地查找仍走网关全量（decorated）。
        // 先把「上游读数」存一份：用户改上下文窗口时不必重新拉上游，直接从这份重算。
        catalogBase = decorated;
        catalogClientModels = clientModels;
        applyContextWindows();
        return undefined;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        options.warn(`刷新模型目录失败（继续使用现有目录）：${message}`);
        return message;
      }
    }
    options.warn('没有可用账号，模型目录保持为空');
    return '没有可用账号';
  };

  /** 探测桌面端；TTL 内复用结果。 */
  const probe = async (force: boolean): Promise<DesktopProbe> => {
    if (!force && desktopProbedAtMs !== 0 && now() - desktopProbedAtMs < DESKTOP_PROBE_TTL_MS) return desktop;
    try {
      desktop = await options.probeDesktop();
    } catch (error) {
      desktop = { installed: false, reason: 'desktop-unreadable', accounts: [] };
      options.warn(`探测本机果办客户端失败：${error instanceof Error ? error.message : String(error)}`);
    }
    desktopProbedAtMs = now();
    return desktop;
  };

  /** 额度读数的复用窗口：池挑号每轮都要读，比这个更勤只会把控制面打满。 */
  const QUOTA_REUSE_MS = 60_000;

  /** 读一个账号的额度并记进展示缓存。 */
  const readQuota = async (account: StoredAccount, force = false): Promise<void> => {
    // 池挑号会每轮来问一次：新鲜读数直接复用，否则每次请求都要打一趟云端。
    const cached = quotaByAccount.get(account.id);
    if (!force && cached !== undefined && now() - cached.readAtMs < QUOTA_REUSE_MS) return;
    // 先问云端：它是唯一不依赖桌面客户端的通道，客户端退出了也照样有数字。
    const cloud = await options.cloudQuota?.read(account.id).catch(() => undefined);
    const reading = cloud?.remaining === undefined ? await options.quota.read(account.id, account.userId) : cloud;
    // 读数里可能只有 `readAtMs`（形状不认识、控制面刚重启）：那种不覆盖上一份有效读数，
    // 否则界面会从「有数字」抖成「空白」，看上去就像读数坏了。
    if (reading !== undefined && reading.remaining !== undefined) quotaByAccount.set(account.id, reading);
  };

  const statusOf = async (): Promise<StatusSnapshot> => {
    const stored = await options.vault.list();
    const probed = await probe(false);
    return options.buildStatus({
      accounts: stored,
      ...(activeId === undefined ? {} : { activeId }),
      desktop: probed,
      models: viewModels(),
    });
  };

  const setActive = (id: string | undefined): void => {
    if (activeId === id) return;
    activeId = id;
    options.onActiveChange?.(id);
  };

  return {
    async status() {
      // 顺带刷新额度：状态快照是唯一会来读本机控制面的地方。
      //
      // 为什么「显示额度读数」关掉时也要读：输入框旁那个 `果办 · N积分` 不走这个开关
      // （它回答的是「这次对话花谁的积分」，不是设置页的一行明细）。但读数**贴不贴进
      // 账号卡片**仍然由开关决定，见 status.ts。
      const stored = await options.vault.list();
      await Promise.all(stored.map((account) => readQuota(account).catch(() => undefined)));
      return statusOf();
    },

    async run(action, body) {
      switch (action) {
        case 'refresh': {
          const error = await refreshCatalog();
          await probe(true);
          options.quota.clear();
          return {
            ok: error === undefined,
            ...(error === undefined ? { message: '已刷新' } : { message: error }),
            status: await statusOf(),
          };
        }

        case 'sync-desktop': {
          const probed = await probe(true);
          if (!probed.installed) {
            return {
              ok: false,
              message: '没检测到果办客户端：' + (probed.reason ?? '未知原因'),
              status: await statusOf(),
            };
          }
          const result = await options.accounts.syncDesktop();
          await refreshCatalog();
          options.quota.clear();
          return {
            ok: true,
            message:
              `已同步 ${String(result.imported)} 个账号` +
              (result.skipped > 0 ? `，跳过 ${String(result.skipped)} 条` : ''),
            status: await statusOf(),
          };
        }

        case 'login-start': {
          // `switchAccount: true` 走「先登出再登录」：不带上它，浏览器里的华为云会话
          // 会让授权页直接复用上一个账号（用户看到的就是「还是同一个人」）。
          const view = await options.login.start({ switchAccount: boolOf(body, 'switchAccount') === true });
          await refreshCatalog();
          return {
            ok: view.phase !== 'failed',
            ...(view.message === undefined ? {} : { message: view.message }),
            status: await statusOf(),
          };
        }

        case 'login-status':
          return { ok: true, status: await statusOf() };

        case 'login-cancel':
          options.login.cancel();
          return { ok: true, message: '已取消登录', status: await statusOf() };

        case 'switch-account': {
          const id = textOf(body, 'accountId');
          if (id === undefined) return { ok: false, message: '缺少 accountId' };
          await options.saveState({ selectedId: id });
          // 换号证明用户想用这个账号：清掉它可能残留的停用/冷却。
          options.accounts.enable(id);
          setActive(id);
          return { ok: true, status: await statusOf() };
        }

        case 'remove-account': {
          const id = textOf(body, 'accountId');
          if (id === undefined) return { ok: false, message: '缺少 accountId' };
          const removed = await options.vault.remove(id);
          const state = options.readState();
          if (state.enabledAccounts.includes(id)) {
            await options.saveState({ enabledAccounts: state.enabledAccounts.filter((entry) => entry !== id) });
          }
          if (state.selectedId === id) await options.saveState({ selectedId: '' });
          if (activeId === id) setActive(undefined);
          await refreshCatalog();
          return {
            ok: removed,
            message: removed ? '已删除（客户端的登录不受影响）' : '这条记录不存在',
            status: await statusOf(),
          };
        }

        case 'members': {
          const ids = stringsOf(body, 'accountIds');
          if (ids === undefined) return { ok: false, message: '缺少 accountIds' };
          await options.saveState({ enabledAccounts: ids });
          return { ok: true, status: await statusOf() };
        }

        case 'settings': {
          const poolEnabled = boolOf(body, 'poolEnabled');
          if (poolEnabled === undefined) return { ok: false, message: '没有要改的设置' };
          await options.saveState({ accountPoolEnabled: poolEnabled });
          return { ok: true, status: await statusOf() };
        }

        case 'toggle-model': {
          const modelId = textOf(body, 'modelId');
          const enabled = boolOf(body, 'enabled');
          if (modelId === undefined || enabled === undefined) {
            return { ok: false, message: '缺少 modelId 或 enabled' };
          }
          if (!catalog.some((entry) => entry.id === modelId)) {
            return { ok: false, message: '目录里没有这个模型，先刷新目录' };
          }
          // 只保留仍然存在于目录里的取消项：上游下架又上架的模型不该继承旧的选择。
          const known = new Set(catalog.map((entry) => entry.id));
          const off = new Set(disabledModels().filter((id) => known.has(id)));
          if (enabled) off.delete(modelId);
          else off.add(modelId);
          if (off.size >= catalog.length) {
            return { ok: false, message: '至少要留一个勾选的模型' };
          }
          await options.saveState({ disabledModels: [...off] });
          // 可见集合变了：让 adapter 重新注册并广播，DSH 的模型选择器才跟着变。
          options.onCatalog?.();
          return { ok: true, status: await statusOf() };
        }

        case 'set-context-window': {
          const modelId = textOf(body, 'modelId');
          if (modelId === undefined) return { ok: false, message: '缺少 modelId' };
          if (!catalog.some((entry) => entry.id === modelId)) {
            return { ok: false, message: '目录里没有这个模型，先刷新目录' };
          }
          // 档位的窗口由它落地的具体模型决定（改那个模型才有意义），单独给档位存一个只会被忽略。
          if (gearOf(modelId) !== undefined) {
            return { ok: false, message: '档位没有独立的上下文窗口：改它落到的那个具体模型', status: await statusOf() };
          }
          // 只保留仍存在于目录里的覆盖项，理由与 disabledModels 相同：上游下架又上架不该继承旧值。
          const known = new Set(catalog.map((entry) => entry.id));
          const next: Record<string, number> = {};
          for (const [id, value] of Object.entries(contextWindows())) {
            if (known.has(id)) next[id] = value;
          }
          const raw = body['contextWindow'];
          if (raw === null) {
            // `null` = 恢复默认：删掉覆盖，界面立刻退回上游读数。
            delete next[modelId];
          } else {
            const window = normalizeContextWindow(raw);
            if (window === undefined) {
              return {
                ok: false,
                message: `上下文窗口要在 ${String(CONTEXT_WINDOW_MIN)} ~ ${String(CONTEXT_WINDOW_MAX)} 之间（token）`,
                status: await statusOf(),
              };
            }
            next[modelId] = window;
          }
          await options.saveState({ contextWindows: next });
          // 预算变了要重建目录并广播：DSH 的选择器与上下文预算都读这份目录。
          // 从上游读数重算即可，不必重新拉一次 /models（那要一次网络往返，还受限流）。
          applyContextWindows();
          return { ok: true, status: await statusOf() };
        }

        case 'set-model-capability': {
          const modelId = textOf(body, 'modelId');
          const capability = textOf(body, 'capability');
          const selected = boolOf(body, 'selected');
          if (modelId === undefined || selected === undefined || (capability !== 'image' && capability !== 'off')) {
            return { ok: false, message: '缺少 modelId / capability（image | off）/ selected' };
          }
          if (!catalog.some((entry) => entry.id === modelId)) {
            return { ok: false, message: '目录里没有这个模型，先刷新目录' };
          }
          if (gearOf(modelId) !== undefined) {
            return { ok: false, message: '档位没有独立的图片 / 关闭思考设置：改它落到的那个具体模型', status: await statusOf() };
          }
          const known = new Set(catalog.map((entry) => entry.id));
          const current = options.readState();
          const effective = withClientCatalog(catalogBase, catalogClientModels);
          if (capability === 'image') {
            // 用户第一次勾选 = 把当前生效集合固化下来再改，之后完全以用户为准。
            const next = effectiveImageModels(effective, current);
            for (const id of [...next]) if (!known.has(id)) next.delete(id);
            if (selected) next.add(modelId);
            else next.delete(modelId);
            await options.saveState({ imageModelIds: [...next], imageSelectionExplicit: true });
          } else {
            const next = effectiveOffModels(effective, current);
            for (const id of [...next]) if (!known.has(id)) next.delete(id);
            if (selected) next.add(modelId);
            else next.delete(modelId);
            await options.saveState({ offModelIds: [...next] });
          }
          applyContextWindows();
          return { ok: true, status: await statusOf() };
        }

        case 'test-account': {
          const id = textOf(body, 'accountId');
          if (id === undefined) return { ok: false, message: '缺少 accountId' };
          const gateway = await options.accounts.gatewayOf(id);
          if (gateway === undefined) {
            return { ok: false, message: '这个账号没有可用的模型网关凭据', status: await statusOf() };
          }
          try {
            const models = await options.listModels(gateway);
            // 测试成功证明凭据可用：清掉之前因失败累积的停用/冷却。
            options.accounts.enable(id);
            options.accounts.noteSuccess(id);
            return {
              ok: true,
              message: `凭据可用，目录 ${String(models.length)} 个模型`,
              status: await statusOf(),
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { ok: false, message: `测试失败：${message}`, status: await statusOf() };
          }
        }

        default: {
          // 穷尽性检查：新增 HostAction 时这里会编译报错，而不是静默走进 default。
          const unreachable: never = action;
          return { ok: false, message: `未知动作：${String(unreachable)}` };
        }
      }
    },

    catalog() {
      return catalog;
    },

    advertised() {
      return advertisedCatalog();
    },

    desktop() {
      return desktop;
    },

    quotaOf(id) {
      return quotaByAccount.get(id);
    },

    async warm() {
      if (disposed) return;
      await probe(false);
      if (options.readState().enabledAccounts.length === 0) {
        // 首次启动且池成员为空：把已有账号默认勾进池。
        // 空名单的语义是「一个都没勾」，所以这里必须显式写一次，不能靠它自动生效。
        const stored = await options.vault.list();
        if (stored.length > 0) {
          await options.saveState({ enabledAccounts: stored.map((account) => account.id) });
        }
      }
      await refreshCatalog();
    },

    async candidates() {
      const out: { accountId: string; gateway: GatewayCredential }[] = [];
      for (const id of await attemptOrder()) {
        const gateway = await options.accounts.gatewayOf(id).catch(() => undefined);
        if (gateway !== undefined) out.push({ accountId: id, gateway });
      }
      return out;
    },

    noteOutcome(accountId, kind, failureKind, message) {
      if (kind === 'success') {
        options.accounts.noteSuccess(accountId);
        setActive(accountId);
        return;
      }
      options.accounts.noteFailure(
        accountId,
        (failureKind ?? 'server') as Parameters<Accounts['noteFailure']>[1],
        message ?? '',
      );
    },

    dispose() {
      disposed = true;
      setActive(undefined);
      quotaByAccount.clear();
    },
  };
}
