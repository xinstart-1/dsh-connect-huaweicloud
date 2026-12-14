import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { claimDailyBonus, localDayKey } from '../src/host/checkin.ts';
import { checkinTodayOf } from '../src/host/cloud-quota.ts';
import type { StsCredential } from '../src/types.ts';
import { newDpopKey } from '../src/auth/dpop.ts';

/** 造一份可用于签到的 STS 凭据。 */
function stsCredential(): StsCredential {
  return {
    accessKeyId: 'AK',
    secretAccessKey: 'SK',
    securityToken: 'STS',
    projectId: 'PROJECT',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    refreshToken: 'REFRESH',
    dpopPrivateJwk: newDpopKey(),
    domainId: 'DOMAIN',
  };
}

describe('每日签到', () => {
  test('bonus_skus 非空 → claimed，积分是各活动 points 之和', async () => {
    let seen: { url: string; method?: string; body?: RequestInit['body'] } | undefined;
    const fetcher = async (url: string, init?: RequestInit): Promise<Response> => {
      seen = { url, method: init?.method, body: init?.body };
      return new Response(
        JSON.stringify({
          bonus_skus: [
            { activity_name: '每日签到有礼', points: 100 },
            { activity_name: '限时福利', points: 50 },
          ],
        }),
        { status: 200 },
      );
    };
    const result = await claimDailyBonus(stsCredential(), fetcher);
    assert.equal(result.outcome, 'claimed');
    assert.ok(result.outcome === 'claimed');
    assert.equal(result.credit, 150);
    assert.match(result.message, /每日签到有礼 \+100/);
    assert.match(seen?.url ?? '', /\/v1\/subscription\/bonus\/claim$/u);
    assert.equal(seen?.method, 'POST');
    assert.equal(seen?.body, undefined, '签到不携带请求体');
  });

  test('bonus_skus 为空 → done（今日已领完，幂等不是失败）', async () => {
    const fetcher = async (): Promise<Response> =>
      new Response(JSON.stringify({ bonus_skus: [] }), { status: 200 });
    const result = await claimDailyBonus(stsCredential(), fetcher);
    assert.deepEqual(result, { outcome: 'done', message: '今日已无新增可领' });
  });

  test('空响应体 → claimed', async () => {
    const fetcher = async (): Promise<Response> => new Response('', { status: 200 });
    const result = await claimDailyBonus(stsCredential(), fetcher);
    assert.equal(result.outcome, 'claimed');
  });

  test('2xx 但响应不是 JSON → done（领取可能已成功）', async () => {
    const fetcher = async (): Promise<Response> => new Response('<html>ok</html>', { status: 200 });
    const result = await claimDailyBonus(stsCredential(), fetcher);
    assert.deepEqual(result, { outcome: 'done', message: '已领取（响应无法解析）' });
  });

  test('401 → failed 且带状态码，不抛', async () => {
    const fetcher = async (): Promise<Response> =>
      new Response(JSON.stringify({ error_msg: 'token expired' }), { status: 401 });
    const result = await claimDailyBonus(stsCredential(), fetcher);
    assert.equal(result.outcome, 'failed');
    assert.match(result.message, /HTTP 401/u);
  });

  test('凭据缺 securityToken → failed，且不发请求', async () => {
    let called = false;
    const fetcher = async (): Promise<Response> => {
      called = true;
      return new Response('', { status: 200 });
    };
    const broken = { ...stsCredential(), securityToken: '' } as StsCredential;
    const result = await claimDailyBonus(broken, fetcher);
    assert.equal(result.outcome, 'failed');
    assert.equal(called, false, '缺凭据时不应触网');
  });

  test('localDayKey 是 YYYY-MM-DD 形状的本地日期', () => {
    assert.match(localDayKey(new Date(2026, 10, 3)), /^2026-11-03$/u);
  });
});

describe('每日签到明细（云端 bonus_skus）', () => {
  test('今天的 daily-checkin 条目 → 明细，含领取时间', () => {
    const now = new Date('2026-11-12T10:00:00+08:00').getTime();
    const record = {
      bonus_skus: [
        { activity_id: 'bonus-new-user-2026', activity_name: '新用户专属福利', points: '4000', effective_time: '2026-11-10T01:29:19.201Z' },
        { activity_id: 'bonus-daily-checkin-2026', activity_name: '每日签到有礼', points: '100', effective_time: '2026-11-12T01:34:42.990Z' },
      ],
    };
    const out = checkinTodayOf(record, now);
    assert.ok(out !== undefined);
    assert.equal(out.name, '每日签到有礼');
    assert.equal(out.points, 100);
    assert.match(out.claimedAt ?? '', /^2026-11-12T01:34/u);
  });

  test('不是今天领的条目 → undefined（昨天的不算今天签到）', () => {
    const now = new Date('2026-11-12T10:00:00+08:00').getTime();
    const record = {
      bonus_skus: [
        { activity_id: 'bonus-daily-checkin-2026', activity_name: '每日签到有礼', points: '100', effective_time: '2026-11-11T01:00:00Z' },
      ],
    };
    assert.equal(checkinTodayOf(record, now), undefined);
  });

  test('activity_id 不带 daily-checkin 但名字带「签到」也能认出来', () => {
    const now = new Date('2026-11-12T10:00:00+08:00').getTime();
    const record = {
      bonus_skus: [
        { activity_id: 'bonus-other', activity_name: '每日签到有礼', points: '100', effective_time: '2026-11-12T01:00:00Z' },
      ],
    };
    const out = checkinTodayOf(record, now);
    assert.ok(out !== undefined);
    assert.equal(out.points, 100);
  });
});
