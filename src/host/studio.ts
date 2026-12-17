/**
 * 果办客户端选择器的模型清单与能力读数。
 *
 * 两张表，用途不同，**不要混**：
 *
 * - `GET /api/maas-models` → `list[]`：客户端下拉框里显示的就是这份（Auto / 快速 / 均衡 /
 *   极致 + 具体模型，每条带 `displayName` 与 `enabled`）。「显示谁」以它为准。
 * - `POST /api/maas-studio-models` → 上下文窗口与「是否支持深度思考」。API 清单不给这两项。
 *
 * 模型网关的 `/models` 只回 id，且混着 `-test` / `-host` 这类内部部署；它只用来确认
 * 「这个 id 现在真的能调」。
 *
 * 拿不到就退回上一份：调用方保留旧目录，既不编造也不清空。
 *
 * @module dsh-connect-huaweicloud/host/studio
 */

import { CLIENT_MODELS_PATH, LOCAL_CONTROL_PORTS, STUDIO_MODELS_PATH, STUDIO_MODELS_TTL_MS } from '../constants.ts';
import type { LocalSession } from '../credentials/dpapi.ts';
import { FALLBACK_CLIENT_MODELS, FALLBACK_STUDIO } from './fallback-catalog.ts';
import { requestLocalJson } from './local-control.ts';

/** 果办目录里一条模型的能力读数。 */
export interface StudioModel {
  /** 上游模型 id（与网关 `/models` 的 id 同名）。 */
  readonly id: string;
  /** 人类可读名，如 `DeepSeek-V4.1-Flash-1017`。 */
  readonly displayName?: string;
  /** 上下文窗口（token）。果办给的是 `1M` / `198K` 这种人话标签。 */
  readonly contextWindow?: number;
  /** 是否支持深度思考（果办 `isReasoning`）。 */
  readonly supportsReasoning: boolean;
  /** 上游是否允许关闭思考（`supportsDisableReasoning`）；缺省 = 未声明。 */
  readonly supportsDisableReasoning?: boolean;
  /** 上游是否声明能收图（`supportsImageInput`）；缺省 = 未声明。 */
  readonly supportsImageInput?: boolean;
}

/**
 * 客户端选择器的一条模型。
 *
 * 与 `StudioModel` 的区别：这份决定**显示顺序与可见性**，能力读数另取。
 */
export interface ClientModel {
  readonly id: string;
  readonly displayName?: string;
  /** 客户端里这条是否启用（用户可能自己关掉过）。 */
  readonly enabled: boolean;
  /**
   * 客户端自己给的上下文窗口（token）。
   *
   * 比 `maas-studio-models` 的 `1M` / `198K` 标签更准：那边是四舍五入的人话，
   * 这里是客户端真正用来算预算的数字（`glm-5.2` 是 196608，不是 198×1024）。
   */
  readonly contextLength?: number;
  /**
   * 客户端为这个模型提供的思考档位（上游原文，`low` / `high` / `max`）。
   *
   * 空数组表示上游没给档位（不推理的模型），缺省表示没读到 —— 两者都不该被猜成三档。
   */
  readonly reasoningLevels?: readonly ReasoningLevel[];
  /** 客户端记的默认档位；缺省表示上游没声明。 */
  readonly defaultReasoningLevel?: string;
  /** 客户端声明这个模型能收图（上游 `supportsImageInput === true`）。 */
  readonly supportsImage?: boolean;
  /** 上游明确声明这个模型能否收图（`false` 也是读数，不是缺省）。 */
  readonly supportsImageInput?: boolean;
  /** 上游声明是否允许「关闭思考」（`supportsDisableReasoning`）。 */
  readonly supportsDisableReasoning?: boolean;
}

/** 上游一个思考档位：`effort` 是请求里真正发出去的值，`description` 是果办自己的说明。 */
export interface ReasoningLevel {
  readonly effort: string;
  readonly description?: string;
}

/** 目录读取器。 */
export interface StudioReader {
  /** 取模型能力表：id → 读数。读不到时返回上一份成功的表（可能为空表）。 */
  read(): Promise<ReadonlyMap<string, StudioModel>>;
  /** 取客户端选择器清单（顺序即果办顺序）。读不到时返回上一份成功的表。 */
  readClientModels(): Promise<readonly ClientModel[]>;
  clear(): void;
}

/**
 * 把 `1M` / `198K` / `1000000` 这类标签换成 token 数。
 *
 * 走 1024 进制：果办界面上 `198K` 对应 202752 token 这种口径，用 1000 进制会偏小。
 * 认不出的标签返回 `undefined` —— 宁可没有读数，也不编一个窗口大小。
 *
 * @param text - 上游给的上下文标签。
 * @returns token 数，或 `undefined`。
 */
export function parseContextLength(text: unknown): number | undefined {
  if (typeof text === 'number' && Number.isFinite(text) && text > 0) return Math.floor(text);
  if (typeof text !== 'string') return undefined;
  const match = /^\s*(\d+(?:\.\d+)?)\s*([KMG])?\b/iu.exec(text);
  if (match === null) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const unit = (match[2] ?? '').toUpperCase();
  if (unit === 'K') return Math.round(value * 1024);
  if (unit === 'M') return Math.round(value * 1024 * 1024);
  if (unit === 'G') return Math.round(value * 1024 * 1024 * 1024);
  return Math.round(value);
}

/**
 * 解析 `/api/maas-studio-models` 的响应。
 *
 * 只取「id 非空」的行；`isReasoning` 缺省按 false（不把纯文本模型宣传成推理模型）。
 *
 * @param body - 响应体。
 * @returns id → 能力读数。
 */
export function parseStudioModels(body: unknown): ReadonlyMap<string, StudioModel> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return new Map();
  const rows = (body as { models?: unknown }).models;
  if (!Array.isArray(rows)) return new Map();
  const result = new Map<string, StudioModel>();
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) continue;
    const entry = row as Record<string, unknown>;
    const id = typeof entry['id'] === 'string' ? entry['id'].trim() : '';
    if (id === '') continue;
    const name = typeof entry['name'] === 'string' ? entry['name'].trim() : '';
    const contextWindow = parseContextLength(entry['contextLength'] ?? entry['context_length']);
    result.set(id, {
      id,
      ...(name === '' ? {} : { displayName: name }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      supportsReasoning: entry['isReasoning'] === true,
      ...(typeof entry['supportsDisableReasoning'] === 'boolean'
        ? { supportsDisableReasoning: entry['supportsDisableReasoning'] }
        : {}),
      ...(typeof entry['supportsImageInput'] === 'boolean' ? { supportsImageInput: entry['supportsImageInput'] } : {}),
    });
  }
  return result;
}

/** 取一个有限正数；字符串形态只认纯数字，别的一律当没有读数。 */
function positiveNumber(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^[0-9]+$/u.test(value.trim())
        ? Number.parseInt(value.trim(), 10)
        : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}

/**
 * 解析客户端给的思考档位列表。
 *
 * 三条规则：
 * 1. `effort` 非空才收（空串是上游的脏数据，发出去只会 400）；
 * 2. 同一个小写 effort 只留第一次出现（大小写不同也算重复）；
 * 3. 形状不对返回 `undefined`（「没读到」），空数组返回 `[]`（「读到了，确实没有档位」）——
 *    两者在界面上意思完全不同，不能合并。
 *
 * @param raw - 响应里的 `reasoningLevels`。
 * @returns 档位列表，或 `undefined`。
 */
export function parseReasoningLevels(raw: unknown): readonly ReasoningLevel[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const levels: ReasoningLevel[] = [];
  for (const row of raw) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) continue;
    const entry = row as Record<string, unknown>;
    const effort = typeof entry['effort'] === 'string' ? entry['effort'].trim() : '';
    if (effort === '') continue;
    const key = effort.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const description = typeof entry['description'] === 'string' ? entry['description'].trim() : '';
    levels.push({ effort, ...(description === '' ? {} : { description }) });
  }
  return levels;
}

/**
 * 解析 `/api/maas-models` 的响应（客户端选择器的数据源）。
 *
 * 三条规则，都来自客户端 bundle 里的真实逻辑：
 * 1. 只认 `list[]`（没有 `models` 那种形状——那是模型广场的接口）；
 * 2. `enabled === false` 的条目客户端会跳过，这里同样跳过；
 * 3. 顺序原样保留：客户端就是按这个顺序列出来的。
 *
 * @param body - 响应体。
 * @returns 客户端清单（保持接口顺序）；形状不符时返回空数组。
 */
export function parseClientModels(body: unknown): readonly ClientModel[] {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return [];
  const rows = (body as { list?: unknown }).list;
  if (!Array.isArray(rows)) return [];
  const result: ClientModel[] = [];
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) continue;
    const entry = row as Record<string, unknown>;
    const id = typeof entry['model'] === 'string' ? entry['model'].trim() : '';
    if (id === '') continue;
    if (entry['enabled'] === false) continue;
    const name = typeof entry['displayName'] === 'string' ? entry['displayName'].trim() : '';
    const contextLength = positiveNumber(entry['contextLength']);
    const levels = parseReasoningLevels(entry['reasoningLevels']);
    const defaultLevel = typeof entry['defaultReasoningLevel'] === 'string' ? entry['defaultReasoningLevel'].trim() : '';
    result.push({
      id,
      ...(name === '' ? {} : { displayName: name }),
      enabled: true,
      ...(contextLength === undefined ? {} : { contextLength }),
      ...(levels === undefined ? {} : { reasoningLevels: levels }),
      ...(defaultLevel === '' ? {} : { defaultReasoningLevel: defaultLevel }),
      ...(entry['supportsImageInput'] === true ? { supportsImage: true } : {}),
      ...(typeof entry['supportsImageInput'] === 'boolean' ? { supportsImageInput: entry['supportsImageInput'] } : {}),
      ...(typeof entry['supportsDisableReasoning'] === 'boolean'
        ? { supportsDisableReasoning: entry['supportsDisableReasoning'] }
        : {}),
    });
  }
  return result;
}

/** 建果办目录读取器（带 TTL 缓存与并发去重）。 */
export function createStudioReader(deps: {
  readonly readSession: () => Promise<LocalSession | undefined>;
  readonly warn: (message: string) => void;
  readonly now?: () => number;
  readonly requestLocalJson?: typeof requestLocalJson;
}): StudioReader {
  const now = deps.now ?? ((): number => Date.now());
  const ask = deps.requestLocalJson ?? requestLocalJson;
  // 缓存的初值是**内置快照**（WorkBuddy 形态）：客户端没在运行时，读数就是快照，
  // 选择器依然是干净的 12 条而不是网关的 29 条裸 id。客户端一开，实时读取覆盖快照。
  let cache: ReadonlyMap<string, StudioModel> = FALLBACK_STUDIO;
  let readAtMs = 0;
  let inflight: Promise<ReadonlyMap<string, StudioModel>> | undefined;

  let clientCache: readonly ClientModel[] = FALLBACK_CLIENT_MODELS;
  let clientReadAtMs = 0;
  let clientInflight: Promise<readonly ClientModel[]> | undefined;

  const fetchOnce = async (): Promise<ReadonlyMap<string, StudioModel>> => {
    const session = await deps.readSession();
    if (session === undefined || session.expiresAtSec * 1000 <= now()) return cache;
    for (const port of LOCAL_CONTROL_PORTS) {
      const body = await ask(port, STUDIO_MODELS_PATH, session.value, { method: 'POST', body: {} });
      if (body === undefined) continue;
      const next = parseStudioModels(body);
      // 空结果不覆盖已知表：控制面偶发返回空列表不该把上下文窗口擦掉。
      if (next.size > 0 || cache.size === 0) cache = next;
      return cache;
    }
    deps.warn('本机控制面未读到模型能力表（客户端可能没有运行）');
    return cache;
  };

  const fetchClientModels = async (): Promise<readonly ClientModel[]> => {
    const session = await deps.readSession();
    if (session === undefined || session.expiresAtSec * 1000 <= now()) return clientCache;
    for (const port of LOCAL_CONTROL_PORTS) {
      const body = await ask(port, CLIENT_MODELS_PATH, session.value);
      if (body === undefined) continue;
      const next = parseClientModels(body);
      // 同理：空清单不覆盖已知清单，否则选择器会整组消失。
      if (next.length > 0 || clientCache.length === 0) clientCache = next;
      return clientCache;
    }
    deps.warn('本机控制面未读到客户端模型清单（客户端可能没有运行）');
    return clientCache;
  };

  return {
    async read() {
      if (readAtMs !== 0 && now() - readAtMs < STUDIO_MODELS_TTL_MS && cache.size > 0) return cache;
      if (inflight !== undefined) return inflight;
      inflight = fetchOnce()
        .catch(() => cache)
        .finally(() => {
          readAtMs = now();
          inflight = undefined;
        });
      return inflight;
    },
    async readClientModels() {
      if (clientReadAtMs !== 0 && now() - clientReadAtMs < STUDIO_MODELS_TTL_MS && clientCache.length > 0) {
        return clientCache;
      }
      if (clientInflight !== undefined) return clientInflight;
      clientInflight = fetchClientModels()
        .catch(() => clientCache)
        .finally(() => {
          clientReadAtMs = now();
          clientInflight = undefined;
        });
      return clientInflight;
    },
    clear() {
      cache = new Map();
      readAtMs = 0;
      inflight = undefined;
      clientCache = [];
      clientReadAtMs = 0;
      clientInflight = undefined;
    },
  };
}