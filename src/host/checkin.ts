/**
 * 每日签到：POST ${BONUS_CLAIM_URL}（订阅面，V11 签名），领当日签到积分。
 *
 * 语义照抄 reference/officeace-auth 的 checkin()：重复领取是**幂等**的 —— 服务端
 * 2xx 但 `bonus_skus` 为空时是 done（今日已无新增可领），不是失败；只看状态码会
 * 误报。签到失败不影响额度显示与对话，调用方只记一行日志。
 *
 * 触发点（照 WorkBuddy 的「每天自动签到」）：登录成功后一次、STS 续期成功后一次、
 * 启动后对勾选进池的账号一天一次；同账号同一天的重复尝试由调用方去重。
 *
 * @module dsh-connect-huaweicloud/host/checkin
 */

import { BONUS_CLAIM_URL, REQUEST_TIMEOUT_MS } from '../constants.ts';
import { signHuaweiV11 } from '../auth/sign.ts';
import type { StsCredential } from '../types.ts';

/** 注入用的 fetch 形状；测试传替身即可不触网。 */
export type CheckinFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** 签到的三种落点：领到了 / 今日已领完 / 失败（带原因）。 */
export type CheckinOutcome =
  | { readonly outcome: 'claimed'; readonly credit: number; readonly message: string }
  | { readonly outcome: 'done'; readonly message: string }
  | { readonly outcome: 'failed'; readonly message: string };

/** 本地日期键（`YYYY-MM-DD`）；「一天一次」的去重键。 */
export function localDayKey(now: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * 发起一次签到。
 *
 * @param credential - 该账号的 STS；临期凭据会拿到 401，调用方应先续期。
 * @param fetcher - fetch 替身；缺省用 `globalThis.fetch`。
 * @returns 归一后的签到结果；网络异常也归成 failed，不抛。
 */
export async function claimDailyBonus(
  credential: StsCredential,
  fetcher: CheckinFetch = globalThis.fetch,
): Promise<CheckinOutcome> {
  if (credential.accessKeyId === '' || credential.securityToken === '') {
    return { outcome: 'failed', message: '凭据缺失（AK 或 securityToken），未发起签到' };
  }
  const headers = signHuaweiV11({
    method: 'POST',
    url: BONUS_CLAIM_URL,
    credentials: {
      accessKeyId: credential.accessKeyId,
      secretAccessKey: credential.secretAccessKey,
      securityToken: credential.securityToken,
      projectId: credential.projectId,
    },
  });
  try {
    const response = await fetcher(BONUS_CLAIM_URL, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).trim().slice(0, 200);
      return { outcome: 'failed', message: `HTTP ${String(response.status)}${detail === '' ? '' : `：${detail}`}` };
    }
    const text = await response.text();
    // 空响应也是成功（服务端确认领取但不回明细）。
    if (text.length === 0) return { outcome: 'claimed', credit: 0, message: '已领取（响应为空）' };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      // 2xx 但解析失败：领取本身可能已成功（重复领取幂等，明天再来）。
      return { outcome: 'done', message: '已领取（响应无法解析）' };
    }
    const record = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
    const skus = Array.isArray(record['bonus_skus']) ? record['bonus_skus'] : [];
    let credit = 0;
    const names: string[] = [];
    for (const item of skus) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
      const sku = item as Record<string, unknown>;
      const points = typeof sku['points'] === 'number' ? sku['points'] : Number(sku['points']) || 0;
      credit += points;
      const name = typeof sku['activity_name'] === 'string' && sku['activity_name'] !== '' ? sku['activity_name'] : '活动奖励';
      names.push(`${name} +${String(points)}`);
    }
    if (names.length === 0) return { outcome: 'done', message: '今日已无新增可领' };
    return { outcome: 'claimed', credit, message: names.join('；') };
  } catch (error) {
    return { outcome: 'failed', message: error instanceof Error ? error.message : String(error) };
  }
}
