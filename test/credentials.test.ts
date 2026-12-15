/**
 * 凭据层测试：分块拼接、网关抽取、两个入口合并、三个 reason 分类。
 *
 * 不碰真实凭据管理器：`runPowerShell` 全部注入替身。
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeDesktop } from '../src/credentials/probe.ts';
import { userIdOfSessionValue, toQuotaReading } from '../src/host/quota.ts';
import { toCloudQuota } from '../src/host/cloud-quota.ts';

/** 建一个临时 HOME，用完删。 */
async function withTempHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'dshc-cred-'));
  try {
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

describe('桌面端探测', () => {
  test('三个目录都不存在 → desktop-missing', async () => {
    // 不能用 mkdtemp：那样根目录是**真实存在**的，分类器会判成「装了但没登录」。
    // 要测「根本没装客户端」，根目录必须也不存在。
    const home = join(tmpdir(), 'dshc-absent-' + String(Date.now()) + '-' + String(Math.random()).slice(2));
    const probe = await probeDesktop({ OFFICE_CLAW_HOME: home });
    assert.equal(probe.installed, false);
    assert.equal(probe.reason, 'desktop-missing');
    assert.deepEqual(probe.accounts, []);
  });

  test('根目录在但 users/ 空 → desktop-no-gateway（装了没登录）', async () => {
    await withTempHome(async (home) => {
      // mkdtemp 建出来的根目录是存在的；`users/` 也建上但里面是空的。
      await mkdir(join(home, 'users'), { recursive: true });
      const probe = await probeDesktop({ OFFICE_CLAW_HOME: home });
      assert.equal(probe.installed, false);
      assert.equal(probe.reason, 'desktop-no-gateway');
    });
  });

  test('routing_state 的 models.json → 解出 Basic 认证的网关凭据', async () => {
    await withTempHome(async (home) => {
      const userDir = join(home, '.jiuwenclaw', 'config', 'routing_state', 'users', 'user-1');
      await mkdir(userDir, { recursive: true });
      const appKey = 'APPKEY123';
      const appSecret = 'APPSECRET456';
      const basic = Buffer.from(appKey + ':' + appSecret, 'utf8').toString('base64');
      await writeFile(
        join(userDir, 'models.json'),
        JSON.stringify({
          defaults: [
            {
              model_name: 'glm-5.3',
              model_client_config: {
                api_base: 'https://gw.example.com/v2',
                api_key: 'huawei-maas-session',
                custom_headers: { Authorization: 'Basic ' + basic },
              },
            },
          ],
        }),
      );

      const probe = await probeDesktop({ OFFICE_CLAW_HOME: home });
      assert.equal(probe.installed, true, `应判定为读到可用账号，实际 reason=${String(probe.reason)}`);
      assert.equal(probe.accounts.length, 1);
      const account = probe.accounts[0];
      assert.ok(account !== undefined);
      assert.equal(account.via, 'models-json');
      assert.equal(account.gateway?.appKey, appKey);
      assert.equal(account.gateway?.appSecret, appSecret);
      assert.ok(account.gateway?.base.startsWith('https://gw.example.com'), `base 实际 ${String(account.gateway?.base)}`);
    });
  });

  test('models.json 是坏 JSON → 不抛，判为无网关', async () => {
    await withTempHome(async (home) => {
      const userDir = join(home, '.jiuwenclaw', 'config', 'routing_state', 'users', 'user-1');
      await mkdir(userDir, { recursive: true });
      await writeFile(join(userDir, 'models.json'), '{ this is not json');
      const probe = await probeDesktop({ OFFICE_CLAW_HOME: home });
      assert.equal(probe.accounts.length, 0);
      assert.equal(probe.installed, false);
      // 根目录存在（mkdtemp 建的），所以是「装了但没读到可用凭据」。
      assert.equal(probe.reason, 'desktop-no-gateway');
    });
  });

  test('多个用户目录 → 全部枚举出来', async () => {
    await withTempHome(async (home) => {
      const root = join(home, '.jiuwenclaw', 'config', 'routing_state', 'users');
      for (const userId of ['user-a', 'user-b']) {
        const userDir = join(root, userId);
        await mkdir(userDir, { recursive: true });
        const basic = Buffer.from('K-' + userId + ':S-' + userId, 'utf8').toString('base64');
        await writeFile(
          join(userDir, 'models.json'),
          JSON.stringify({
            defaults: [
              {
                model_client_config: {
                  api_base: 'https://gw.example.com/v2',
                  custom_headers: { Authorization: 'Basic ' + basic },
                },
              },
            ],
          }),
        );
      }
      const probe = await probeDesktop({ OFFICE_CLAW_HOME: home });
      assert.equal(probe.accounts.length, 2, `应枚举出两个账号，实际 ${String(probe.accounts.length)}`);
    });
  });
});

describe('会话 cookie', () => {
  test('从 session value 里取出 userId', () => {
    assert.equal(userIdOfSessionValue('domain%3Auser-123.abc.def'), 'user-123');
  });

  test('形状不符 → undefined（不猜）', () => {
    assert.equal(userIdOfSessionValue('nodots'), undefined);
    assert.equal(userIdOfSessionValue('nodomain.abc'), undefined);
    assert.equal(userIdOfSessionValue('domain%3A.abc'), undefined);
  });
});

describe('额度读数', () => {
  test('顶层字段 → 归一', () => {
    const reading = toQuotaReading({ total: 4600, used: 1200, remaining: 3400, plan: '个人体验版' }, 1000);
    assert.equal(reading.total, 4600);
    assert.equal(reading.used, 1200);
    assert.equal(reading.remaining, 3400);
    assert.equal(reading.plan, '个人体验版');
    assert.equal(reading.readAtMs, 1000);
  });

  test('嵌套在 data 里 → 归一', () => {
    const reading = toQuotaReading({ data: { total: 100, used: 30 } }, 2000);
    assert.equal(reading.total, 100);
    // 没给 remaining 时用 total - used 算出来，而不是留空。
    assert.equal(reading.remaining, 70);
  });

  test('形状不认识 → 只有 readAtMs，绝不编造 0', () => {
    const reading = toQuotaReading('not an object', 3000);
    assert.deepEqual(reading, { readAtMs: 3000 });
  });

  test('真上游形状（totalCredits / usedCredits / creditGroups）→ 归一', () => {
    // 这份是从本机控制面真实抓下来的形状，之前按 total/quota 猜的解析在它上一个字段都
    // 命中不了，读数只剩 readAtMs，界面整块不显示。钉住它。
    const reading = toQuotaReading(
      {
        planId: 'officeace.personal.package.trial',
        planName: '个人体验版',
        tier: 'trial',
        status: 'active',
        usedCredits: 892.42,
        totalCredits: 4600,
        creditGroups: [
          { key: 'plan-1', kind: 'plan', name: '个人体验版', remaining: 500, total: 500, expired: false },
          { key: 'bonus-1', kind: 'bonus', name: '新用户专属福利', remaining: 3207.58, total: 4000, expired: false },
          { key: 'bonus-2', kind: 'bonus', name: '每日签到有礼', remaining: 0, total: 100, expired: true },
        ],
      },
      4000,
    );
    assert.equal(reading.total, 4600);
    assert.equal(reading.used, 892.42);
    assert.equal(reading.plan, '个人体验版');
    // 分子账只算没过期的；过期那份额度已经不能花了。
    assert.ok(Math.abs((reading.remaining ?? 0) - 3707.58) < 0.01, `剩余应约 3707.58，实际 ${String(reading.remaining)}`);
  });

  test('creditGroups 缺失时退回 totalCredits - usedCredits', () => {
    const reading = toQuotaReading({ totalCredits: 4600, usedCredits: 1000 }, 5000);
    assert.equal(reading.remaining, 3600);
  });
});

describe('云端额度（不依赖客户端）', () => {
  test('套餐 quota + 活动 bonus 都算进余额，过期桶不算', () => {
    const nowMs = Date.parse('2026-11-11T12:00:00Z');
    const reading = toCloudQuota(
      {
        plan_id: 'officeace.personal.package.trial',
        skus: [
          {
            sku_code: 'officeace.personal.package.trial',
            sku_name: '个人体验版',
            quotas: [{ sku_attr_code: 'officeace_points', sku_value: 500, current_value: 100 }],
          },
        ],
        bonus_skus: [
          { activity_name: '新用户福利', points: 4000, current_value: 800, expired_time: '2027-02-08T01:29:19Z' },
          { activity_name: '已过期活动', points: 999, current_value: 0, expired_time: '2026-01-01T00:00:00Z' },
        ],
      },
      nowMs,
    );
    assert.equal(reading.total, 5499, '总额含过期桶');
    // 套餐 500-100=400；福利 4000-800=3200；过期那桶不计。合计 3600。
    assert.equal(reading.remaining, 3600, '剩余只算未过期的：400 + 3200');
    assert.equal(reading.plan, '个人体验版');
  });

  test('trial 套餐没有到期时间 → 不算过期（判成过期会把唯一能用的额度藏掉）', () => {
    const reading = toCloudQuota(
      {
        skus: [
          {
            sku_code: 'x.trial',
            sku_name: '体验版',
            quotas: [{ sku_attr_code: 'officeace_points', sku_value: 500, current_value: 50 }],
          },
        ],
      },
      Date.now(),
    );
    assert.equal(reading.remaining, 450);
  });

  test('只认 officeace_points 属性：席位/存储类配额不算钱', () => {
    const reading = toCloudQuota(
      {
        skus: [
          {
            sku_code: 'x',
            quotas: [
              { sku_attr_code: 'officeace_seats', sku_value: 100, current_value: 0 },
              { sku_attr_code: 'officeace_points', sku_value: 300, current_value: 100 },
            ],
          },
        ],
      },
      Date.now(),
    );
    assert.equal(reading.remaining, 200, '只算积分属性那一桶');
  });

  test('形状不认识 → 只有 readAtMs，绝不显示 0', () => {
    assert.deepEqual(toCloudQuota({ weird: true }, 9000), { readAtMs: 9000 });
    assert.deepEqual(toCloudQuota('nope', 9000), { readAtMs: 9000 });
  });

  test('余额扣成负数时归零，不显示负积分', () => {
    const reading = toCloudQuota(
      { skus: [{ sku_code: 'x', quotas: [{ sku_attr_code: 'officeace_points', sku_value: 100, current_value: 150 }] }] },
      Date.now(),
    );
    assert.equal(reading.remaining, 0);
  });

  test('nearestExpiryMs：取「还有余额」的桶里最近的那个到期时间', () => {
    const nowMs = Date.parse('2026-12-15T00:00:00Z');
    const reading = toCloudQuota(
      {
        skus: [
          { sku_code: 'x', quotas: [{ sku_attr_code: 'officeace_points', sku_value: 10_000, current_value: 0, expired_time: '2027-01-14T00:00:00Z' }] },
        ],
        bonus_skus: [{ points: 500, current_value: 0, expired_time: '2026-12-17T00:00:00Z' }],
      },
      nowMs,
    );
    assert.equal(reading.nearestExpiryMs, Date.parse('2026-12-17T00:00:00Z'), '福利那份更早到期');
  });

  test('nearestExpiryMs：花完的桶与已过期的桶都不参与', () => {
    const nowMs = Date.parse('2026-12-15T00:00:00Z');
    const reading = toCloudQuota(
      {
        bonus_skus: [
          { points: 500, current_value: 500, expired_time: '2026-12-16T00:00:00Z' },
          { points: 900, current_value: 0, expired_time: '2027-01-04T00:00:00Z' },
          { points: 100, current_value: 0, expired_time: '2026-12-01T00:00:00Z' },
        ],
      },
      nowMs,
    );
    assert.equal(reading.nearestExpiryMs, Date.parse('2027-01-04T00:00:00Z'));
  });

  test('nearestExpiryMs：没有会过期的额度（trial）→ undefined，不编一个时间', () => {
    const reading = toCloudQuota(
      { skus: [{ sku_code: 'x.trial', quotas: [{ sku_attr_code: 'officeace_points', sku_value: 100, current_value: 0 }] }] },
      Date.now(),
    );
    assert.equal(reading.nearestExpiryMs, undefined);
    assert.equal(reading.remaining, 100);
  });
});
