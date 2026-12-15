/**
 * 果办积分的**云端**读数：不依赖桌面客户端在跑。
 *
 * 为什么要有这一路：原实现只读本机控制面（`127.0.0.1:3004`），客户端一关读数就没了。
 * 用户要的是 WorkBuddy 那种形态 —— 桌面端退出了，插件照常显示积分。
 *
 * 云端接口（参考实现 `reference/officeace-auth` 的 `fetchOfficeAceUsage()`）：
 *
 * ```
 * GET https://officeace.cn-southwest-2.huaweicloud-agentarts.com/v1/subscription
 * 签名：V11-HMAC-SHA256（AK/SK + security_token + x-subscription-type: v2）
 * ```
 *
 * 响应里两个桶：
 * - `skus[].quotas[]`：`sku_attr_code === 'officeace_points'` 的条目，`sku_value` 是总额、
 *   `current_value` 是已用；
 * - `bonus_skus[]`：活动奖励，`points` 总额、`current_value` 已用。
 *
 * 剩余按「每个桶 max(0, 总额 - 已用) 求和」，过期桶不计 —— 过期那份额度已经不能花了。
 *
 * @module dsh-connect-huaweicloud/host/cloud-quota
 */

import { signHuaweiV11 } from '../auth/sign.ts';
import { OA_SUBSCRIPTION_URL, REQUEST_TIMEOUT_MS } from '../constants.ts';
import type { QuotaReading, StsCredential } from '../types.ts';

/** 读一次云端额度需要的东西。 */
export interface CloudQuotaDeps {
  /** 该账号的 STS；没有就无法签名，返回 `undefined`（读不了，不是 0）。 */
  readonly stsOf: (accountId: string) => Promise<StsCredential | undefined>;
  readonly warn: (message: string) => void;
  readonly now?: () => number;
  readonly fetcher?: typeof fetch;
}

/** 云端额度读取器。 */
export interface CloudQuotaReader {
  /** 读某账号的额度；`undefined` 表示读不到。 */
  read(accountId: string): Promise<QuotaReading | undefined>;
  clear(): void;
}

/** 一个额度桶。 */
interface Bucket {
  readonly remaining: number;
  readonly total: number;
  readonly expired: boolean;
  /** 到期时刻（毫秒）；`undefined` = 这个桶不会过期（trial / 未标时限）。 */
  readonly expiresAtMs?: number;
}

/** 把 `expired_time` 解析成毫秒；解析不出来当作「不过期」。 */
function expiryMsOf(text: string): number | undefined {
  if (text === '') return undefined;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * 从订阅响应里拆出所有额度桶。
 *
 * 纯函数，好测：形状不认识就返回空数组，绝不拿一个猜出来的数字当余额。
 *
 * @param body - 已解析的响应体。
 * @param nowMs - 当前时间，判断桶是否过期。
 * @returns 桶列表（可能为空）。
 */
export function bucketsOf(body: unknown, nowMs: number): Bucket[] {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return [];
  const record = body as Record<string, unknown>;
  const buckets: Bucket[] = [];
  const num = (value: unknown): number | undefined => {
    const parsed = typeof value === 'string' ? Number(value) : value;
    return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined;
  };

  for (const sku of Array.isArray(record['skus']) ? record['skus'] : []) {
    if (sku === null || typeof sku !== 'object' || Array.isArray(sku)) continue;
    const skuRecord = sku as Record<string, unknown>;
    const isTrial = String(skuRecord['sku_code'] ?? '').endsWith('.trial');
    for (const quota of Array.isArray(skuRecord['quotas']) ? skuRecord['quotas'] : []) {
      if (quota === null || typeof quota !== 'object' || Array.isArray(quota)) continue;
      const q = quota as Record<string, unknown>;
      // 只有积分属性的配额才是「钱」，别的属性（席位、存储）与余额无关。
      if (q['sku_attr_code'] !== 'officeace_points') continue;
      const total = num(q['sku_value']);
      const used = num(q['current_value']) ?? 0;
      if (total === undefined || total <= 0) continue;
      const expiresAt = typeof q['expired_time'] === 'string' ? q['expired_time'] : '';
      const expiresAtMs = expiryMsOf(expiresAt);
      // trial 套餐永不限时；把它判成过期会把唯一能用的额度藏起来。
      const expired = !isTrial && expiresAtMs !== undefined && expiresAtMs <= nowMs;
      buckets.push({
        total,
        remaining: Math.max(0, total - used),
        expired,
        ...(isTrial || expiresAtMs === undefined ? {} : { expiresAtMs }),
      });
    }
  }

  for (const bonus of Array.isArray(record['bonus_skus']) ? record['bonus_skus'] : []) {
    if (bonus === null || typeof bonus !== 'object' || Array.isArray(bonus)) continue;
    const b = bonus as Record<string, unknown>;
    const total = num(b['points']);
    if (total === undefined || total <= 0) continue;
    const used = num(b['current_value']) ?? 0;
    const expiresAtMs = expiryMsOf(typeof b['expired_time'] === 'string' ? b['expired_time'] : '');
    const expired = expiresAtMs !== undefined && expiresAtMs <= nowMs;
    buckets.push({
      total,
      remaining: Math.max(0, total - used),
      expired,
      ...(expiresAtMs === undefined ? {} : { expiresAtMs }),
    });
  }

  return buckets;
}

/**
 * 从 bonus_skus 里挑出「今天」的每日签到条目。
 *
 * 判定是**本地日期**相同：条目的 `effective_time` 就是今天的发放时刻（北京时间早上
 * 签、UTC 存的也要换算回本地比）。客户端或别的入口签的也一样能读到 —— 这一条比
 * 「插件自己有没有签过」更真。
 *
 * @param record - 已解析的订阅响应。
 * @param nowMs - 当前时刻。
 * @returns 今天的签到明细；没有今天的条目时 `undefined`。
 */
export function checkinTodayOf(record: Record<string, unknown>, nowMs: number): QuotaReading['checkinToday'] {
  const skus = Array.isArray(record['bonus_skus']) ? record['bonus_skus'] : [];
  for (const item of skus) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const sku = item as Record<string, unknown>;
    const id = typeof sku['activity_id'] === 'string' ? sku['activity_id'] : '';
    const name = typeof sku['activity_name'] === 'string' ? sku['activity_name'] : '';
    if (!id.includes('daily-checkin') && !name.includes('签到')) continue;
    const effectiveAt = typeof sku['effective_time'] === 'string' ? sku['effective_time'] : '';
    if (effectiveAt === '') continue;
    const claimedMs = Date.parse(effectiveAt);
    if (!Number.isFinite(claimedMs)) continue;
    if (new Date(claimedMs).toDateString() !== new Date(nowMs).toDateString()) continue;
    const rawPoints = typeof sku['points'] === 'number' ? sku['points'] : Number(sku['points']);
    return {
      name: name === '' ? '每日签到' : name,
      points: Number.isFinite(rawPoints) ? Math.round(rawPoints) : 0,
      claimedAt: effectiveAt,
    };
  }
  return undefined;
}

/**
 * 把订阅响应归一成读数。
 *
 * `total` 取全部桶的总额，`remaining` 只算没过期的桶 —— 界面上「还剩多少能花」才是
 * 用户要看的。一个桶都没有时只回 `readAtMs`（读数无效，界面据此隐藏）。
 *
 * @param body - 已解析的响应体。
 * @param readAtMs - 读取时刻。
 * @returns 归一读数。
 */
export function toCloudQuota(body: unknown, readAtMs: number): QuotaReading {
  const buckets = bucketsOf(body, readAtMs);
  if (buckets.length === 0) return { readAtMs };
  const total = buckets.reduce((sum, bucket) => sum + bucket.total, 0);
  const live = buckets.filter((bucket) => !bucket.expired);
  const remaining = live.reduce((sum, bucket) => sum + bucket.remaining, 0);
  // 最近一次到期：只算「还有余额、且标了到期时间」的桶。再过期的桶已经不能花，
  // 余额为 0 的桶到不到期也不影响「先花哪一份」的判断。
  const nearestExpiryMs = live
    .filter((bucket) => bucket.expiresAtMs !== undefined && bucket.remaining > 0)
    .reduce<number | undefined>(
      (soonest, bucket) => (soonest === undefined || bucket.expiresAtMs! < soonest ? bucket.expiresAtMs : soonest),
      undefined,
    );
  const used = Math.max(0, total - remaining);
  const record = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const planId = typeof record['plan_id'] === 'string' ? record['plan_id'] : '';
  const skuName = Array.isArray(record['skus'])
    ? (record['skus'] as unknown[]).map((sku) =>
        sku !== null && typeof sku === 'object' && !Array.isArray(sku) ? (sku as Record<string, unknown>)['sku_name'] : undefined,
      ).find((name): name is string => typeof name === 'string' && name !== '')
    : undefined;
  const plan = skuName ?? (planId !== '' ? planId : undefined);
  const checkin = checkinTodayOf(record, readAtMs);
  return {
    total: Math.round(total),
    used: Math.round(used),
    remaining: Math.round(remaining),
    ...(plan === undefined ? {} : { plan }),
    ...(nearestExpiryMs === undefined ? {} : { nearestExpiryMs }),
    ...(checkin === undefined ? {} : { checkinToday: checkin }),
    readAtMs,
  };
}

/**
 * 建云端额度读取器。
 *
 * 不做缓存：调用方（runtime）已经有 5 秒的额度缓存，这里再套一层只会让「花完积分数字
 * 不动」的问题更难查。
 *
 * @param deps - STS 来源、日志与可注入的 fetch。
 * @returns 读取器。
 */
export function createCloudQuotaReader(deps: CloudQuotaDeps): CloudQuotaReader {
  const now = deps.now ?? ((): number => Date.now());
  const call = deps.fetcher ?? fetch;

  return {
    async read(accountId) {
      const sts = await deps.stsOf(accountId);
      if (sts === undefined) return undefined;
      const headers = signHuaweiV11({
        method: 'GET',
        url: OA_SUBSCRIPTION_URL,
        credentials: {
          accessKeyId: sts.accessKeyId,
          secretAccessKey: sts.secretAccessKey,
          securityToken: sts.securityToken,
          projectId: sts.projectId,
        },
        now: new Date(now()),
      });
      try {
        const response = await call(OA_SUBSCRIPTION_URL, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) {
          deps.warn('云端额度读数失败：HTTP ' + String(response.status));
          return undefined;
        }
        return toCloudQuota(await response.json(), now());
      } catch (error) {
        deps.warn('云端额度读数失败：' + (error instanceof Error ? error.message : String(error)));
        return undefined;
      }
    },
    clear() {
      // 无缓存，留这个方法是为了与 QuotaReader 的调用方形状一致。
    },
  };
}
