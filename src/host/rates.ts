/**
 * OfficeAce 本机控制面的模型倍率读数。
 *
 * 倍率属于订阅控制面，不是模型网关或 V11 签名接口的事实；读取失败时保留
 * 已知表，避免短暂的本机客户端故障把选择器里的正确倍率擦掉。
 * @module dsh-connect-huaweicloud/host/rates
 */

import { LOCAL_CONTROL_PORTS, LOCAL_MODEL_RATES_PATH, MODEL_RATES_TTL_MS } from '../constants.ts';
import type { LocalSession } from '../credentials/dpapi.ts';
import { getLocalJson } from './local-control.ts';

export interface RatesDeps {
  readonly readSession: () => Promise<LocalSession | undefined>;
  readonly warn: (message: string) => void;
  readonly now?: () => number;
  readonly readLocalJson?: (port: number, path: string, cookieValue: string) => Promise<unknown>;
}

export interface RatesReader {
  /** 取倍率表：`modelName` → 系数。读不到时返回上一份成功的表（可能为空表）。 */
  read(): Promise<ReadonlyMap<string, number>>;
  clear(): void;
}

/** 容忍控制面历史字段名，但只接受明确的正有限数，避免展示错误计费信息。 */
export function parseTokenRates(body: unknown): ReadonlyMap<string, number> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return new Map();
  const record = body as Record<string, unknown>;
  const rows = record['models'] ?? record['data'] ?? record['rates'];
  if (!Array.isArray(rows)) return new Map();
  const result = new Map<string, number>();
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) continue;
    const entry = row as Record<string, unknown>;
    const rawName = entry['modelName'] ?? entry['model_name'];
    const coefficient = entry['costCoefficient'] ?? entry['cost_coefficient'];
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (name !== '' && typeof coefficient === 'number' && Number.isFinite(coefficient) && coefficient > 0) {
      result.set(name, coefficient);
    }
  }
  return result;
}

export function createRatesReader(deps: RatesDeps): RatesReader {
  const now = deps.now ?? (() => Date.now());
  const readLocalJson = deps.readLocalJson ?? getLocalJson;
  let cache: ReadonlyMap<string, number> = new Map();
  let readAtMs = 0;
  let inflight: Promise<ReadonlyMap<string, number>> | undefined;

  const fetchOnce = async (): Promise<ReadonlyMap<string, number>> => {
    const session = await deps.readSession();
    if (session === undefined || session.expiresAtSec * 1000 <= now()) return cache;
    for (const port of LOCAL_CONTROL_PORTS) {
      const body = await readLocalJson(port, LOCAL_MODEL_RATES_PATH, session.value);
      if (body === undefined) continue;
      const next = parseTokenRates(body);
      if (next.size > 0 || cache.size === 0) cache = next;
      return cache;
    }
    deps.warn('本机控制面未读到模型倍率（客户端可能没有运行）');
    return cache;
  };

  return {
    async read() {
      if (readAtMs !== 0 && now() - readAtMs < MODEL_RATES_TTL_MS && cache.size > 0) return cache;
      if (inflight !== undefined) return inflight;
      inflight = fetchOnce().catch(() => cache).finally(() => { readAtMs = now(); inflight = undefined; });
      return inflight;
    },
    clear() { cache = new Map(); readAtMs = 0; inflight = undefined; },
  };
}
