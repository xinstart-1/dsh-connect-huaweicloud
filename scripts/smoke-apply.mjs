/**
 * 装配自检：用真 Cordis Context 装载一次插件。
 *
 * 单测逐层覆盖，但没有一处证明「`apply()` 真的把它们接起来了」。假 ctx 也验不出
 * 「Cordis 接不接受这套装配」—— 真 Context 会暴露服务缺失、effect 泄漏、注册顺序
 * 这类问题，而它们只在宿主启动时才炸。
 *
 * 除了装配形状，这里还走一遍**真实路由**：POST `default-model` → 状态落盘 → GET
 * `status` 的第一条目录必须是刚选的模型。这条链是「点卡片设为默认」的全部路径，
 * 少了任何一环（动作白名单、状态写入、目录顺序、adapter 广播）界面都会静默不生效。
 *
 * 状态写进临时 `DSH_HOME`，绝不碰本机真实插件状态。
 *
 * 用法：`node scripts/smoke-apply.mjs`（失败非 0 退出）
 */

import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';

/** 状态写进临时目录：自检不该改用户的真实开关。 */
const tempHome = mkdtempSync(join(tmpdir(), 'dshc-smoke-'));
process.env.DSH_HOME = tempHome;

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
    registered.discovery.push({ namespace, type: typeof fn });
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
  // ── 1. 选默认模型：动作必须成功，并且广播一次 adapter 更新 ──────────────
  const actionRes = fakeResponse();
  actionRoute.handler(fakeRequest({ body: JSON.stringify({ action: 'default-model', modelId: 'glm-5.3' }) }), actionRes);
  await actionRes.done;
  const actionReply = JSON.parse(actionRes.payload);
  if (actionRes.status !== 200 || actionReply.ok !== true) {
    problems.push(`default-model 动作失败：${actionRes.status} ${actionRes.payload}`);
  }
  if (registered.replaceCalls !== 1) {
    problems.push(`目录顺序变化应广播 1 次 adapter 更新，实际 ${String(registered.replaceCalls)} 次`);
  }

  // ── 2. 状态落盘：默认模型经界面动作写进了插件状态文件 ───────────────────
  const statePath = join(tempHome, '.huaweicloud-connect', 'dsh-connect-huaweicloud-state.json');
  if (!existsSync(statePath)) {
    problems.push(`状态文件没写出来：${statePath}`);
  } else {
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    if (state.defaultModel !== 'glm-5.3') problems.push(`状态里没有 defaultModel：${String(state.defaultModel)}`);
  }

  // ── 3. 状态快照：第一条目录必须是默认模型（界面卡片与选择器同一顺序）───
  const statusRes = fakeResponse();
  statusRoute.handler(fakeRequest({ method: 'GET' }), statusRes);
  await statusRes.done;
  const status = JSON.parse(statusRes.payload);
  if (status.defaultModel !== 'glm-5.3') problems.push(`status.defaultModel 是 ${String(status.defaultModel)}`);
  if (!Array.isArray(status.models) || status.models.length === 0) {
    problems.push('status.models 不是非空数组');
  } else if (status.models[0]?.id !== 'glm-5.3') {
    problems.push(`status.models 第一条是 ${String(status.models[0]?.id)}，应为 glm-5.3`);
  }
  if (status.modelCount !== undefined) problems.push('status 里还留着旧的 modelCount 字段');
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

rmSync(tempHome, { recursive: true, force: true });

console.log(
  `ok   apply 装配成功：adapter ${String(registered.adapters.length)} / provider ${String(registered.providers.length)} / ` +
    `发现 ${String(registered.discovery.length)} / 路由 ${String(registered.routes.length)} / disposer ${String(disposers.length)} / ` +
    `default-model 端到端通`,
);
