/**
 * 装配自检：用真 Cordis Context 装载一次插件。
 *
 * 单测逐层覆盖，但没有一处证明「`apply()` 真的把它们接起来了」。假 ctx 也验不出
 * 「Cordis 接不接受这套装配」—— 真 Context 会暴露服务缺失、effect 泄漏、注册顺序
 * 这类问题，而它们只在宿主启动时才炸。
 *
 * 除了装配形状，这里还走一遍**真实路由**：POST `toggle-model` → 状态落盘 →
 * GET `status` 里那条必须是 `enabled: false` → 模型发现有把它排除。这条链是
 * 「取消勾选一个模型」的全部路径，少了任何一环（动作白名单、状态写入、过滤、
 * adapter 广播）界面都会静默不生效。
 *
 * 状态写进临时 `DSH_HOME`，绝不碰本机真实插件状态。
 *
 * 用法：`node scripts/smoke-apply.mjs`（失败非 0 退出）
 */

import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';

/** 状态写进临时目录：自检不该改用户的真实开关。 */
const tempHome = mkdtempSync(join(tmpdir(), 'dshc-smoke-'));
process.env.DSH_HOME = tempHome;

/** 上游 `/models` 的桩：目录只能来自这里，本地不再有兜底表。 */
const UPSTREAM_MODELS = ['glm-5.3', 'kimi-k3', 'deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash'];

/** 果办四个档位：在目录最前面，选择器里先看到它们，再看到具体模型。 */
const GEAR_IDS = ['auto', 'fast', 'balanced', 'extreme'];

/** 造一个只带模型网关凭据的导入账号；没有它刷新动作没有凭据可发。 */
const seededAccountId = 'acc_0123456789abcdef';
const vaultDir = join(tempHome, '.huaweicloud-connect', 'officeace-vault');
mkdirSync(vaultDir, { recursive: true });
writeFileSync(
  join(vaultDir, seededAccountId + '.json'),
  JSON.stringify({
    schemaVersion: 1,
    account: {
      id: seededAccountId,
      accountKey: 'smoke@example.com',
      label: 'smoke',
      userId: 'smoke-user',
      userName: 'smoke@example.com',
      origin: 'import',
      gateway: { base: 'http://127.0.0.1:9/v2', appKey: 'smoke-key', appSecret: 'smoke-secret' },
      savedAtMs: 0,
      syncedAtMs: 0,
    },
  }),
  'utf8'
);

/** 拦下真网络：只认 `/models`，其余原样交给真 fetch（自检不该连上游）。 */
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : String(input?.url ?? input);
  if (url.endsWith('/models')) {
    return new Response(
      JSON.stringify({
        data: UPSTREAM_MODELS.map((id) => ({ id, object: 'model', created: 0, owned_by: 'system' })),
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }
  return realFetch(input, init);
};

/** 记录注册结果。 */
const registered = {
  adapters: [],
  providers: [],
  discovery: [],
  routes: [],
  /** 目录顺序变化时 adapter 注册句柄的 replace 被调了几次（= `llm/adapters-updated` 广播次数）。 */
  replaceCalls: 0,
};

const ctx = new Context();

// 最小的 llm 服务替身：只要签名对得上，就能证明 apply 的调用形状是对的。
// 真实 registerAdapter 返回的是「函数 + replace」的句柄，这里照抄形状。
ctx.provide('llm', {
  registerAdapter(keys, adapter) {
    registered.adapters.push({ keys, hasAdapter: typeof adapter === 'object' });
    const handle = () => {};
    handle.replace = () => {
      registered.replaceCalls += 1;
    };
    return handle;
  },
  registerConfigurableProviders(entries) {
    registered.providers.push(...entries);
    return () => {};
  },
  registerModelDiscovery(namespace, fn) {
    registered.discovery.push({ namespace, type: typeof fn, discover: fn });
    return () => {};
  },
});

ctx.provide('webServer', {
  register(entry) {
    registered.routes.push(entry);
    return () => {};
  },
});

/** effect 收集的 disposer；卸载时必须非空，否则注册了却没人清理。 */
const disposers = [];
ctx.effect = (fn) => {
  const disposer = typeof fn === 'function' ? fn() : undefined;
  if (typeof disposer === 'function') disposers.push(disposer);
  return disposer;
};

Object.defineProperty(ctx, 'logger', {
  value: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} },
  configurable: true,
});

const mod = await import('../lib/index.js');
await mod.apply(ctx, {
  enabled: true,
  reuseDesktop: false,
  writeBackDesktop: false,
  // 关掉预热：它会去读凭据与拉目录，自检不该依赖本机环境。
  warmOnStart: false,
  maxFailoverAttempts: 3,
});

/** 造一个请求：头是回环地址（路由只接受本机请求），体在下一拍发出。 */
function fakeRequest({ method = 'POST', body = '' } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.headers = {
    host: '127.0.0.1:43210',
    origin: 'http://127.0.0.1:43210',
    'content-type': 'application/json',
  };
  setTimeout(() => {
    if (body !== '') req.emit('data', Buffer.from(body, 'utf8'));
    req.emit('end');
  }, 0);
  return req;
}

/** 造一个响应：`done` 在 end() 时兑现，断言等它。 */
function fakeResponse() {
  let finish;
  const res = {
    headersSent: false,
    status: 0,
    payload: '',
    done: new Promise((resolve) => {
      finish = resolve;
    }),
    writeHead(status) {
      this.status = status;
      this.headersSent = true;
    },
    end(text = '') {
      this.payload = text;
      finish();
    },
  };
  return res;
}

const problems = [];
if (registered.adapters.length !== 1) problems.push(`应注册 1 个 adapter，实际 ${String(registered.adapters.length)}`);
if (registered.providers.length !== 1) problems.push(`应注册 1 个 provider，实际 ${String(registered.providers.length)}`);
if (registered.discovery.length !== 1) problems.push(`应注册 1 个模型发现，实际 ${String(registered.discovery.length)}`);
if (registered.routes.length !== 2) problems.push(`应注册 2 条路由，实际 ${String(registered.routes.length)}`);
if (disposers.length === 0) problems.push('没有收集到任何 disposer：注册了却没人清理');

const actionRoute = registered.routes.find((route) => route.path.endsWith('/action'));
const statusRoute = registered.routes.find((route) => route.path.endsWith('/status'));
if (actionRoute === undefined || statusRoute === undefined) {
  problems.push('找不到 status / action 路由的 handler');
}

/** 只在没有更早的问题时继续：前面坏了，后面的失败都是噪音。 */
if (problems.length === 0 && actionRoute !== undefined && statusRoute !== undefined) {
  // ── 1. 目录只来自上游：refresh 真走一遍路由 → 桩 /models → adapter 广播 ────
  const refreshRes = fakeResponse();
  actionRoute.handler(fakeRequest({ body: JSON.stringify({ action: 'refresh' }) }), refreshRes);
  await refreshRes.done;
  const refreshReply = JSON.parse(refreshRes.payload);
  if (refreshRes.status !== 200 || refreshReply.ok !== true) {
    problems.push(`refresh 动作失败：${refreshRes.status} ${refreshRes.payload}`);
  }
  if (registered.replaceCalls !== 1) {
    problems.push(`目录首次装载应广播 1 次 adapter 更新，实际 ${String(registered.replaceCalls)} 次`);
  }
  const refreshed = Array.isArray(refreshReply.status?.models) ? refreshReply.status.models : [];
  const refreshedIds = refreshed.map((entry) => entry.id);
  if (refreshedIds.slice(0, 4).join(',') !== GEAR_IDS.join(',')) {
    problems.push(`刷新后的目录应以四个档位开头，实际 ${JSON.stringify(refreshedIds)}`);
  }
  // 档位之后是「网关目录 ∩ 果办客户端清单」。果办客户端在跑时控制面真的会回，
// 客户端没列出的内部部署会被筛掉；没有客户端时退回网关全量。两种都合法：
// 只断言它是 UPSTREAM_MODELS 的非空有序子序列。
  const rest = refreshedIds.slice(4);
  let cursor = 0;
  for (const id of rest) {
    const found = UPSTREAM_MODELS.indexOf(id, cursor);
    if (found === -1) {
      problems.push(`档位之后的目录出现上游桩里没有的 id：${id}（完整 ${JSON.stringify(refreshedIds)}）`);
      break;
    }
    cursor = found + 1;
  }
  if (rest.length === 0) {
    problems.push(`档位之后没有模型了，选择器会整组消失：${JSON.stringify(refreshedIds)}`);
  }

  // ── 2. 取消勾选一个模型：动作必须成功，并且广播一次 adapter 更新 ──────────
  const actionRes = fakeResponse();
  actionRoute.handler(fakeRequest({ body: JSON.stringify({ action: 'toggle-model', modelId: 'glm-5.3', enabled: false }) }), actionRes);
  await actionRes.done;
  const actionReply = JSON.parse(actionRes.payload);
  if (actionRes.status !== 200 || actionReply.ok !== true) {
    problems.push(`toggle-model 动作失败：${actionRes.status} ${actionRes.payload}`);
  }
  if (registered.replaceCalls !== 2) {
    problems.push(`勾选变化应再广播 1 次 adapter 更新，实际 ${String(registered.replaceCalls)} 次`);
  }

  // ── 3. 状态落盘：取消名单经界面动作写进了插件状态文件 ────────────────────
  const statePath = join(tempHome, '.huaweicloud-connect', 'dsh-connect-huaweicloud-state.json');
  if (!existsSync(statePath)) {
    problems.push(`状态文件没写出来：${statePath}`);
  } else {
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    const off = Array.isArray(state.disabledModels) ? state.disabledModels : [];
    if (!off.includes('glm-5.3')) problems.push(`状态里没有 disabledModels：${JSON.stringify(state.disabledModels)}`);
  }

  // ── 3. 状态快照：被取消的那条还在目录里，但 enabled=false ─────────────────
  const statusRes = fakeResponse();
  statusRoute.handler(fakeRequest({ method: 'GET' }), statusRes);
  await statusRes.done;
  const status = JSON.parse(statusRes.payload);
  if (!Array.isArray(status.models) || status.models.length === 0) {
    problems.push('status.models 不是非空数组');
  } else {
    const target = status.models.find((entry) => entry.id === 'glm-5.3');
    if (target === undefined) problems.push('取消勾选的模型从 status.models 里整条消失了，应保留并标 enabled=false');
    else if (target.enabled !== false) problems.push(`status.models 里 glm-5.3 的 enabled 是 ${String(target.enabled)}，应为 false`);
    const checked = status.models.filter((entry) => entry.enabled !== false).length;
    if (checked !== status.models.length - 1) {
      problems.push(`应有 ${String(status.models.length - 1)} 个勾选项，实际 ${String(checked)}`);
    }
  }
  if (status.defaultModel !== undefined) problems.push('status 里还留着旧的 defaultModel 字段');

  // ── 5. 上下文窗口覆盖：动作 → 状态落盘 → 目录与状态快照都跟着变 ──────────────
  const windowRes = fakeResponse();
  actionRoute.handler(
    fakeRequest({ body: JSON.stringify({ action: 'set-context-window', modelId: 'glm-5.3', contextWindow: 600000 }) }),
    windowRes,
  );
  await windowRes.done;
  const windowReply = JSON.parse(windowRes.payload);
  if (windowRes.status !== 200 || windowReply.ok !== true) {
    problems.push(`set-context-window 动作失败：${windowRes.status} ${windowRes.payload}`);
  }
  const afterState = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  if (afterState.contextWindows?.['glm-5.3'] !== 600000) {
    problems.push(`状态里没有写入上下文窗口覆盖：${JSON.stringify(afterState.contextWindows)}`);
  }
  const windowModels = Array.isArray(windowReply.status?.models) ? windowReply.status.models : [];
  const overridden = windowModels.find((entry) => entry.id === 'glm-5.3');
  if (overridden?.contextWindow !== 600000) {
    problems.push(`状态快照里的窗口没跟着改：${String(overridden?.contextWindow)}`);
  }
  if (overridden?.contextWindowOverride !== 600000 || overridden?.contextWindowDefault === undefined) {
    problems.push('状态快照缺 contextWindowOverride / contextWindowDefault，界面显示不出默认值');
  }
  const gearRow = windowModels.find((entry) => entry.id === 'auto');
  if (gearRow?.gear !== true) problems.push('档位行没有标 gear，界面会给它一个不该有的窗口下拉');
  // 档位自己的窗口不许单独改：它跟着落地的具体模型走。
  const gearWindowRes = fakeResponse();
  actionRoute.handler(
    fakeRequest({ body: JSON.stringify({ action: 'set-context-window', modelId: 'auto', contextWindow: 200000 }) }),
    gearWindowRes,
  );
  await gearWindowRes.done;
  const gearWindowReply = JSON.parse(gearWindowRes.payload);
  if (gearWindowReply.ok !== false) problems.push('给档位单独设上下文窗口没有被拒绝');

  // 越界值必须被拒，且不写坏已存的覆盖。
  const badRes = fakeResponse();
  actionRoute.handler(
    fakeRequest({ body: JSON.stringify({ action: 'set-context-window', modelId: 'glm-5.3', contextWindow: 1 }) }),
    badRes,
  );
  await badRes.done;
  const badReply = JSON.parse(badRes.payload);
  if (badReply.ok !== false) problems.push('越界的上下文窗口没有被拒绝');
  const keptState = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  if (keptState.contextWindows?.['glm-5.3'] !== 600000) problems.push('越界请求把已存的覆盖改坏了');

  // 恢复默认：`contextWindow: null` 删掉覆盖。
  const resetRes = fakeResponse();
  actionRoute.handler(
    fakeRequest({ body: JSON.stringify({ action: 'set-context-window', modelId: 'glm-5.3', contextWindow: null }) }),
    resetRes,
  );
  await resetRes.done;
  const resetReply = JSON.parse(resetRes.payload);
  if (resetReply.ok !== true) problems.push(`恢复默认失败：${resetReply.message ?? ''}`);
  const resetModels = Array.isArray(resetReply.status?.models) ? resetReply.status.models : [];
  const restored = resetModels.find((entry) => entry.id === 'glm-5.3');
  if (restored?.contextWindowOverride !== undefined) problems.push('恢复默认后覆盖字段还在');
  const resetState = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  if (resetState.contextWindows?.['glm-5.3'] !== undefined) problems.push('恢复默认后状态文件里还留着覆盖');

  // ── 6. 模型能力（图片 / 可关闭思考）：上游声明 → 生效值 → 用户覆盖 → 动作 ──────
  const capStatusBefore = resetReply.status?.models ?? [];
  const glm53 = capStatusBefore.find((entry) => entry.id === 'glm-5.3');
  // glm-5.3 的实测行不带 supportsImageInput（未声明）；未声明就不该在界面上被说成「不支持」。
  if (glm53?.upstreamSupportsImageInput !== undefined) {
    problems.push('glm-5.3 上游没声明图片输入，快照却透出了一个布尔读数');
  }
  if (glm53?.offSelected !== false) {
    problems.push(`glm-5.3 上游声明不允许关思考，界面却勾着可关闭思考：${JSON.stringify(glm53?.offSelected)}`);
  }
  // 桩网关的目录含 kimi-k3（实测 2026-12-17：能收图、不能关思考）。
  const kimiBefore = capStatusBefore.find((entry) => entry.id === 'kimi-k3');
  if (kimiBefore?.offSelected !== false) problems.push('kimi-k3 上游不允许关思考，界面却默认勾上');
  if (kimiBefore?.imageSelected !== true) problems.push('kimi-k3 上游声明能收图，界面却没默认勾上');

  // 打开 glm-5.3 的可关闭思考。
  const capRes = fakeResponse();
  actionRoute.handler(
    fakeRequest({ body: JSON.stringify({ action: 'set-model-capability', modelId: 'glm-5.3', capability: 'off', selected: true }) }),
    capRes,
  );
  await capRes.done;
  const capReply = JSON.parse(capRes.payload);
  if (capReply.ok !== true) problems.push(`set-model-capability 失败：${capReply.message ?? ''}`);
  const capState = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  if (!Array.isArray(capState.offModelIds) || !capState.offModelIds.includes('glm-5.3')) {
    problems.push(`offModelIds 没写进状态：${JSON.stringify(capState.offModelIds)}`);
  }
  const offed = (capReply.status?.models ?? []).find((entry) => entry.id === 'glm-5.3');
  if (offed?.offSelected !== true) problems.push('勾了可关闭思考，状态快照里 offSelected 还是 false');

  // 关闭 kimi-k3 的图片：必须显式标记用户改过（否则会被读回上游默认）。
  const imgRes = fakeResponse();
  actionRoute.handler(
    fakeRequest({ body: JSON.stringify({ action: 'set-model-capability', modelId: 'kimi-k3', capability: 'image', selected: false }) }),
    imgRes,
  );
  await imgRes.done;
  const imgReply = JSON.parse(imgRes.payload);
  if (imgReply.ok !== true) problems.push(`关闭图片失败：${imgReply.message ?? ''}`);
  const imgState = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  if (imgState.imageSelectionExplicit !== true) problems.push('用户改过图片勾选却没记 imageSelectionExplicit，刷新会丢');
  if (Array.isArray(imgState.imageModelIds) && imgState.imageModelIds.includes('kimi-k3')) {
    problems.push('关闭图片后 kimi-k3 还在 imageModelIds 里');
  }
  const imged = (imgReply.status?.models ?? []).find((entry) => entry.id === 'kimi-k3');
  if (imged?.imageSelected !== false) problems.push('关闭图片后状态快照 imageSelected 还是 true');

  // 档位行不可单独设置能力。
  const gearCapRes = fakeResponse();
  actionRoute.handler(
    fakeRequest({ body: JSON.stringify({ action: 'set-model-capability', modelId: 'auto', capability: 'image', selected: true }) }),
    gearCapRes,
  );
  await gearCapRes.done;
  if (JSON.parse(gearCapRes.payload).ok !== false) problems.push('给档位单独设图片能力没有被拒绝');
  // 能力握手：浏览器半边靠它识别「宿主还是旧版」，缺了就会去点一个不存在的动作。
  if (!Array.isArray(status.features) || !status.features.includes('toggle-model')) {
    problems.push(`status.features 里没有 toggle-model，旧宿主检测会失效：${JSON.stringify(status.features)}`);
  }

  // ── 4. 模型发现只返回勾上的那些 ──────────────────────────────────────────
  const found = await registered.discovery[0].discover({ provider: 'officeace', settingsNs: 'officeace' });
  if (!Array.isArray(found)) {
    problems.push('模型发现没有返回数组');
  } else if (found.some((entry) => entry.id === 'glm-5.3')) {
    problems.push('模型发现把取消勾选的 glm-5.3 也返回了，选择器里会照旧出现它');
  } else if (!GEAR_IDS.every((id) => found.some((entry) => entry.id === id))) {
    problems.push(`模型发现里缺档位：${JSON.stringify(found.map((entry) => entry.id))}`);
  } else {
    const gear = found.find((entry) => entry.id === 'auto');
    if (gear?.name !== 'Auto') problems.push(`档位名字应是果办原文 Auto，实际 ${String(gear?.name)}`);
  }
}

if (problems.length > 0) {
  console.error('装配自检失败：');
  for (const problem of problems) console.error(`  - ${problem}`);
  rmSync(tempHome, { recursive: true, force: true });
  process.exit(1);
}

// 卸载一次：disposer 必须不抛。
for (const dispose of disposers) {
  try {
    await dispose();
  } catch (error) {
    console.error(`disposer 抛错：${error instanceof Error ? error.message : String(error)}`);
    rmSync(tempHome, { recursive: true, force: true });
    process.exit(1);
  }
}

globalThis.fetch = realFetch;
rmSync(tempHome, { recursive: true, force: true });

console.log(
  `ok   apply 装配成功：adapter ${String(registered.adapters.length)} / provider ${String(registered.providers.length)} / ` +
    `发现 ${String(registered.discovery.length)} / 路由 ${String(registered.routes.length)} / disposer ${String(disposers.length)} / ` +
    `toggle-model 端到端通`,
);
