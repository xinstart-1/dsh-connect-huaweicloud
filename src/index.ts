/**
 * Cordis 插件入口：装配仓库、账号、登录、shim、LLM 注册与宿主路由。
 *
 * 装配顺序不是随意的，改之前先看这三条：
 * 1. **adapter 注册不能等网络** —— 先用当前目录（启动时为空）注册，`warm` 拉到上游
 *    目录后走 `replace` 广播。目录只来自上游，不编造兜底模型；选择器靠广播自己恢复。
 * 2. **shim 必须先于 adapter 起** —— adapter 的 apiKey 与 baseUrl 都来自 shim。
 * 3. **登录态读取放到 apply 之后**（`warm`）—— apply 期间宿主还在装配插件树，
 *    在里面发网络请求会拖慢整个启动。
 *
 * 这里只负责接线：谁先谁后、谁在卸载时释放什么。真正的行为在 `host/`（状态与动作）、
 * `auth/`（登录）、`credentials/`（凭据）、`protocol/`（上游契约）、`shim/`（换号）里。
 *
 * @module dsh-connect-huaweicloud
 */

import { spawn } from 'node:child_process';
import type { Context } from '@deepseek-ai/cordis';
import { Config, type HuaweiCloudConfig } from './config.ts';
import { CHECKIN_TICK_MS, DISPLAY_NAME, PROVIDER, SETTINGS_NS, VERSION } from './constants.ts';
import { huaweicloudHome } from './paths.ts';
import { readState, writeState, type PluginState } from './state.ts';
import { createVault } from './credentials/vault.ts';
import { probeDesktop } from './credentials/probe.ts';
import { readLocalSession } from './credentials/dpapi.ts';
import { refreshSts, startLogin } from './auth/oauth.ts';
import { fetchGateway } from './auth/subscription.ts';
import { chatStream, clampRequestBody, listModels } from './protocol/client.ts';
import { createAccounts } from './host/accounts.ts';
import { createLoginManager } from './host/login.ts';
import { createQuotaReader } from './host/quota.ts';
import { createCloudQuotaReader } from './host/cloud-quota.ts';
import { claimDailyBonus, localDayKey } from './host/checkin.ts';
import type { StsCredential } from './types.ts';
import { createRatesReader } from './host/rates.ts';
import { createStudioReader } from './host/studio.ts';
import { createRuntime, type Runtime } from './host/runtime.ts';
import { createStatus } from './host/status.ts';
import { registerRoutes } from './host/routes.ts';
import { createHuaweiCloudAdapter, toLlmModelInfos } from './llm/adapter.ts';
import { startShim, type ShimHandle } from './shim/server.ts';

/** 插件名（Cordis 用它做诊断前缀）。 */
export const name = 'dsh-connect-huaweicloud';

/** 依赖的服务：没有 llm 就没有模型路由可注册。 */
export const inject = ['llm'];

/**
 * 配置 schema：Loader 从这里读默认值与 JSON Schema。
 *
 * 必须是 `apply` 同一个模块的命名导出 —— Loader 的 `unwrapExports` 只看顶层导出。
 */
export { Config };

/**
 * 用系统默认浏览器打开一个 URL。
 *
 * Windows 上**不能**走 `cmd /c start`：cmd 会把 URL 里的 `&` 当成命令分隔符，
 * 浏览器只拿到 `?service=` 那一段（缺 redirect 与 state），授权页会直接判为普通
 * 网页登录、不再回调。用两条路径是因为单靠一条会静默失败：`rundll32` 稳定返回 0，
 * `explorer.exe` 有时浏览器仍然弹出来但退出码是 1。
 *
 * @param url - 要打开的地址。
 * @returns 是否至少有一条启动路径被系统接受。
 */
function openBrowser(url: string): boolean {
  if (process.platform !== 'win32') {
    const command = process.platform === 'darwin' ? 'open' : 'xdg-open';
    try {
      const child = spawn(command, [url], { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    } catch {
      return false;
    }
  }
  const launchers: Array<[string, string[]]> = [
    ['rundll32.exe', ['url.dll,FileProtocolHandler', url]],
    ['explorer.exe', [url]],
  ];
  let opened = false;
  for (const [file, args] of launchers) {
    try {
      const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => undefined);
      child.unref();
      opened = true;
    } catch {
      // 换下一条路径。
    }
  }
  return opened;
}

/**
 * 插件应用函数。
 *
 * @param ctx - Cordis 上下文。
 * @param rawConfig - 用户在设置页填的配置。
 */
export async function apply(ctx: Context, rawConfig: HuaweiCloudConfig): Promise<void> {
  const config = { ...Config({}), ...rawConfig } as HuaweiCloudConfig;
  const warn = (message: string): void => {
    ctx.logger.warn(`[${name}] ${message}`);
  };

  const home = huaweicloudHome();
  const vault = createVault({ home });
  /** 插件状态在内存里有一份，写盘后同步更新（避免每个动作都读一次盘）。 */
  let pluginState: PluginState = await readState({ home });

  const saveState = async (patch: Partial<PluginState>): Promise<void> => {
    pluginState = await writeState(patch, { home });
  };

  /** 每日签到的一天一次去重：账号 id → 最近尝试的本地日期。内存态就够——
   *  重启后再试一次，服务端幂等（bonus_skus 为空 = 今日已领），不会多领。 */
  const checkinDays = new Map<string, string>();
  /** 今天的签到结果（输入框积分弹窗展示用）；day 字段区分跨天，旧记录不进快照。 */
  const checkinResults = new Map<string, { day: string; outcome: 'claimed' | 'done' | 'failed'; message: string; credit?: number }>();
  const info = (message: string): void => {
    ctx.logger.info(`[${String(name)}] ${message}`);
  };
  /** 一天一次的自动签到；照 WorkBuddy：先去重再领，服务端幂等兜底。 */
  const maybeCheckin = async (accountId: string, credential: StsCredential | undefined): Promise<void> => {
    if (credential === undefined) return;
    const day = localDayKey();
    if (checkinDays.get(accountId) === day) return;
    checkinDays.set(accountId, day);
    const result = await claimDailyBonus(credential);
    checkinResults.set(accountId, {
      day,
      outcome: result.outcome,
      message: result.message,
      ...(result.outcome === 'claimed' && result.credit > 0 ? { credit: result.credit } : {}),
    });
    if (result.outcome === 'failed') {
      warn(`签到账号 ${accountId} 失败：${result.message}`);
      return;
    }
    const extra = result.outcome === 'claimed' && result.credit > 0 ? `（+${String(result.credit)}）` : '';
    info(`签到账号 ${accountId}：${result.message}${extra}`);
  };

  const accounts = createAccounts({
    vault,
    probe: () => probeDesktop(),
    refreshSts: (credential) => refreshSts(credential),
    fetchGateway: (credential) => fetchGateway(credential),
    // STS 续期成功 = 凭据新鲜 = 顺手把当天签到领了（同一天内第二次会被去重）。
    afterRenew: (account) => maybeCheckin(account.id, account.sts),
    warn,
  });

  const quota = createQuotaReader({ readSession: () => readLocalSession(), warn });
  // 云端额度通道：客户端没在跑时用 STS 直接问云端，不依赖桌面端。
  const cloudQuota = createCloudQuotaReader({
    stsOf: async (accountId) => (await vault.get(accountId))?.sts,
    warn,
  });
  const rates = createRatesReader({ readSession: () => readLocalSession(), warn });
  const studio = createStudioReader({ readSession: () => readLocalSession(), warn });

  const login = createLoginManager({
    start: (loginOptions) => startLogin({ switchAccount: loginOptions.switchAccount }),
    adopt: async (credential) => {
      const account = await accounts.adopt(credential);
      // 新登录的账号默认勾进池：用户点「登录」的意图就是「我要用它」。
      if (!pluginState.enabledAccounts.includes(account.id)) {
        await saveState({ enabledAccounts: [...pluginState.enabledAccounts, account.id] });
      }
      // 登录后当天首次签到（幂等；失败只记一行，不拖登录收尾）。
      void maybeCheckin(account.id, credential).catch(() => undefined);
    },
    openBrowser,
    warn,
  });

  let shim: ShimHandle | undefined;
  let runtime: Runtime | undefined;
  let adapter: ReturnType<typeof createHuaweiCloudAdapter> | undefined;
  /** adapter 注册的替换口：目录顺序变了要让它再广播一次（见 onCatalog）。 */
  let announceCatalog: (() => void) | undefined;
  /** 本轮请求实际在用的账号；由 shim 的成功/换号回调更新。 */
  let activeAccountId: string | undefined;
  let disposed = false;

  const buildStatus = createStatus({
    accounts,
    login,
    checkinOf: () => {
      const day = localDayKey();
      const accounts: Record<string, { outcome: 'claimed' | 'done' | 'failed'; message: string; credit?: number }> = {};
      for (const [id, value] of checkinResults) {
        if (value.day !== day) continue;
        accounts[id] = {
          outcome: value.outcome,
          message: value.message,
          ...(value.credit === undefined ? {} : { credit: value.credit }),
        };
      }
      return { day, accounts };
    },
    listAccounts: () => vault.list(),
    readState: () => pluginState,
    desktop: () => runtime?.desktop() ?? { installed: false, reason: 'desktop-missing' },
    activeId: () => activeAccountId,
    quotaOf: (id) => runtime?.quotaOf(id),
    showQuota: () => pluginState.showQuota,
  });

  runtime = createRuntime({
    accounts,
    vault,
    login,
    quota,
    cloudQuota,
    rates,
    studio,
    listModels: (gateway) => listModels(gateway),
    readState: () => pluginState,
    saveState: async (patch) => {
      await saveState(patch as Partial<PluginState>);
    },
    probeDesktop: () => probeDesktop(),
    buildStatus: (input) => buildStatus(input),
    warn,
    onCatalog: () => {
      if (adapter === undefined) return;
      // 可见集合变了要两步：先让 provider 快照重建（新目录），再 replace 一次把
      // `llm/adapters-updated` 广播出去 —— 界面监听这个事件才会重新拉目录，
      // 选择器里的条目才会当场跟着增减，否则要等下次启动。
      adapter.invalidate();
      announceCatalog?.();
    },
    onActiveChange: (id) => {
      activeAccountId = id;
    },
  });

  // 1. 起 shim：换号必须发生在请求发出之前，那需要比 pi-ai 更早的一层。
  shim = await startShim({
    attempts: async () => {
      const rows = (await runtime?.candidates()) ?? [];
      return rows
        .slice(0, Math.max(1, config.maxFailoverAttempts))
        .map((row) => ({ attemptId: row.accountId, gateway: row.gateway }));
    },
    chat: async ({ attempt, body, signal }) => {
      const models = runtime?.catalog() ?? [];
      const requested = (body as { model?: unknown }).model;
      const model =
        models.find((entry) => entry.id === requested) ?? (models.length > 0 ? models[0] : undefined);
      // 发请求**之前**钳制：max_tokens 超限与 developer 角色都会在流内报错，此时
      // HTTP 已经 200、无法重放，那一轮直接废掉。
      const clamped = model === undefined ? body : clampRequestBody(body, model);
      return chatStream({
        gateway: attempt.gateway,
        body: clamped,
        ...(signal === undefined ? {} : { signal }),
      });
    },
    onFailure: (detail) => {
      runtime?.noteOutcome(detail.attemptId, 'failure', detail.kind, detail.message);
      warn(`账号 ${detail.attemptId} 请求失败（${detail.kind}），尝试换号`);
    },
    onSuccess: (attemptId) => {
      runtime?.noteOutcome(attemptId, 'success');
      activeAccountId = attemptId;
    },
    onWarn: warn,
  });

  // 2. 装配 adapter 并注册。目录是兜底也能注册 —— 见文件头第 1 条。
  adapter = createHuaweiCloudAdapter({
    catalog: () => runtime?.advertised() ?? [],
    baseUrl: () => shim?.baseUrl ?? 'http://127.0.0.1:1',
    token: () => shim?.token ?? '',
  });

  const adapterRegistration = ctx.llm.registerAdapter([PROVIDER], adapter.adapter);
  announceCatalog = () => {
    // 路由集合没变，但 replace 会把 `llm/adapters-updated` 广播出去。
    adapterRegistration.replace([PROVIDER]);
  };
  const releaseDirectory = ctx.llm.registerConfigurableProviders([
    {
      provider: PROVIDER,
      displayName: DISPLAY_NAME,
      settingsNs: SETTINGS_NS,
      settingsPath: [],
      declared: false,
    },
  ]);
  ctx.llm.registerModelDiscovery(SETTINGS_NS, async (request) => {
    if (request.provider !== undefined && request.provider !== PROVIDER) return [];
    if (!config.enabled) return [];
    return toLlmModelInfos(runtime?.advertised() ?? []);
  });

  // 3. 卡片用的两条宿主路由（令牌不进页面）。
  registerRoutes(ctx as unknown as Parameters<typeof registerRoutes>[0], {
    status: () => runtime?.status() ?? Promise.reject(new Error('运行时尚未就绪')),
    action: (action, body) => runtime?.run(action, body) ?? Promise.resolve({ ok: false }),
  });

  // 4. 生命周期：卸载时释放注册、路由、端口与登录服务器。
  ctx.effect(() => async () => {
    disposed = true;
    login.dispose();
    runtime?.dispose();
    accounts.dispose();
    releaseDirectory();
    adapterRegistration();
    const closing = shim?.close();
    shim = undefined;
    adapter = undefined;
    runtime = undefined;
    if (closing !== undefined) await closing;
  });

  // 5. 启动后预热：把网络请求推到 apply 之外（apply 期间宿主还在装配插件树）。
  if (config.warmOnStart) {
    const timer = setTimeout(() => {
      if (disposed) return;
      void runtime?.warm().catch((error: unknown) => {
        warn(`预热失败（不影响模型路由）：${error instanceof Error ? error.message : String(error)}`);
      });
    }, 0);
    timer.unref?.();
  }

  // 5.5 自动签到（照 WorkBuddy 的「每天自动签到」）：后台每 10 分钟巡检一次，跨天后
  // 给勾选进池的账号把当天的签到领了——之前只挂启动/登录/续期三个触发点，过了午夜
  // 不发请求就永远轮不到新的一天，面板里就「看不到签到」。幂等：同一天内重复巡检会被
  // maybeCheckin 的日期键挡住，服务端再兜一层。
  const runDailyCheckin = (): void => {
    if (disposed) return;
    void (async () => {
      const stored = await vault.list();
      for (const account of stored) {
        if (account.sts === undefined) continue;
        if (!pluginState.enabledAccounts.includes(account.id)) continue;
        // STS 过期也先续期再签（stsOf 单飞）——保证每个巡检日必有一次尝试与记录。
        const credential = await accounts.stsOf(account.id).catch(() => undefined);
        await maybeCheckin(account.id, credential);
      }
    })().catch(() => undefined);
  };
  const checkinFirst = setTimeout(runDailyCheckin, 0);
  checkinFirst.unref?.();
  const checkinTimer = setInterval(runDailyCheckin, CHECKIN_TICK_MS);
  checkinTimer.unref?.();
  ctx.effect(() => () => clearInterval(checkinTimer));

  // 6. 配置变化：重新解析登录态与目录。
  const offUpdate = (
    ctx as unknown as { on(event: string, listener: () => void): (() => void) | void }
  ).on('loader/volatile-update', () => {
    if (disposed) return;
    void runtime?.warm().catch(() => undefined);
  });
  if (typeof offUpdate === 'function') ctx.effect(() => offUpdate);

  ctx.logger.info(`[${name}] v${VERSION} 已启动（shim ${shim.baseUrl}）`);
}
