/**
 * 浏览器半边的装配自检：在 Node 里用替身跑一遍 `apply()`。
 *
 * 为什么需要它：浏览器半边是手写经典脚本，进不了 tsc。静态检查（语法、i18n 键、
 * 路由串、字面色值）能挡住笔误，但挡不住「宿主换了一版 API」——比如 0.3.0 把
 * `ctx.locale.register` 的重载改了形状，静态检查照样全绿，真机上是整页空白。
 * 这里把 `ctx.slots` / `ctx.locale` / `ctx.effect` 换成记录型替身，断言：
 * apply 后两个槽位都注册了、文案注册用了对象重载、组件是函数。
 *
 * 不渲染组件（那需要真 React 与 DOM）：本脚本只证明「装配形状对得上宿主 API」。
 *
 * 用法：`node scripts/smoke-client.mjs`（失败非 0 退出）
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(resolve('lib/client.js'), 'utf8');

/** 记录宿主侧收到的每一次调用。 */
const calls = {
  localeRegister: [],
  localeBind: [],
  effects: 0,
  slotsInject: [],
  slotsRegister: [],
};

/** 延迟执行的槽位回调：宿主在槽位被声明之后才跑它们。 */
const pending = [];

const React = {
  createElement: (...args) => ({ type: 'element', args }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useMemo: (factory) => factory(),
  useCallback: (fn) => fn,
  useRef: (initial) => ({ current: initial }),
};

/** 假的模块加载器：只接住注册，不执行渲染。 */
let registration;
globalThis.__ModuleLoader__ = {
  load: (value) => {
    registration = value;
  },
};

const problems = [];

// 浏览器全局的最小替身：bundle 会探测它们。
globalThis.window = globalThis;
globalThis.document = {
  querySelector: () => null,
  createElement: () => ({ dataset: {}, setAttribute: () => {}, appendChild: () => {}, style: {} }),
  head: { appendChild: () => {} },
  documentElement: { appendChild: () => {} },
  body: { appendChild: () => {} },
};
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });

try {
  new Function(source)();
} catch (error) {
  console.error(`执行 lib/client.js 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

if (registration === undefined) {
  console.error('lib/client.js 没有调用 __ModuleLoader__.load');
  process.exit(1);
}
if (registration.id !== 'dsh-connect-huaweicloud') {
  problems.push(`模块 id 应为 dsh-connect-huaweicloud，实际 ${String(registration.id)}`);
}
if (typeof registration.factory !== 'function') {
  problems.push('registration.factory 不是函数');
}

const requireStub = (specifier) => {
  if (specifier === 'react') return React;
  throw new Error(`客户端不该 require(${JSON.stringify(specifier)})`);
};

let plugin;
try {
  plugin = registration.factory(requireStub);
} catch (error) {
  console.error(`factory 执行失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

if (plugin === null || typeof plugin !== 'object') {
  console.error('factory 没有返回插件对象');
  process.exit(1);
}
if (typeof plugin.apply !== 'function') problems.push('插件对象缺少 apply');
if (!Array.isArray(plugin.inject) || plugin.inject.length === 0) problems.push('插件对象缺少 inject 声明');

/** 替身 ctx：只实现 bundle 用到的三个服务。 */
const ctx = {
  effect(fn, label) {
    calls.effects += 1;
    const disposer = typeof fn === 'function' ? fn() : undefined;
    if (typeof fn === 'function' && typeof disposer !== 'function') {
      problems.push(`ctx.effect(${String(label)}) 没有返回 disposer`);
    }
    return () => {
      if (typeof disposer === 'function') disposer();
    };
  },
  locale: {
    register(ns, dicts) {
      calls.localeRegister.push({ ns, dicts });
      return () => {};
    },
    bind(ns) {
      calls.localeBind.push(ns);
      return (key) => key;
    },
  },
  slots: {
    inject(key, callback) {
      calls.slotsInject.push(key);
      pending.push({ key, callback });
      return () => {};
    },
    register(options, component) {
      calls.slotsRegister.push({ name: options.name, id: options.id, hasComponent: typeof component === 'function' });
      return () => {};
    },
  },
  logger: { info: () => {}, warn: () => {}, error: () => {} },
};

try {
  plugin.apply(ctx);
} catch (error) {
  console.error(`apply 执行失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

// 宿主声明槽位后才会跑这些回调；这里手动触发一次。
for (const entry of pending) {
  try {
    entry.callback();
  } catch (error) {
    problems.push(`槽位 ${entry.key} 的注入回调抛错：${error instanceof Error ? error.message : String(error)}`);
  }
}

if (calls.localeRegister.length !== 1) {
  problems.push(`应注册 1 份文案，实际 ${String(calls.localeRegister.length)}`);
}
for (const entry of calls.localeRegister) {
  const keys = entry.dicts !== null && typeof entry.dicts === 'object' ? Object.keys(entry.dicts) : [];
  if (!keys.includes('zh') || !keys.includes('en')) {
    problems.push(`locale.register(${entry.ns}) 的字典对象缺少 zh/en（实际 ${keys.join(',')}）`);
  }
}
if (calls.slotsInject.length !== 3) {
  problems.push(`应注入 3 个槽位，实际 ${String(calls.slotsInject.length)}：${calls.slotsInject.join(',')}`);
}
const registeredNames = calls.slotsRegister.map((row) => row.name);
for (const name of ['settings.section', 'settings.section.icon', 'conversation.input.right']) {
  if (!registeredNames.includes(name)) problems.push(`没有注册到槽位 ${name}`);
}
for (const row of calls.slotsRegister) {
  if (!row.hasComponent) problems.push(`槽位 ${row.name} 的组件不是函数`);
  // 设置页两处共用同一 id（宿主靠它把图标挂进这一节）；其余槽位只要 id 唯一即可。
  if (row.name.startsWith('settings.') && row.id !== 'dsh-connect-huaweicloud') {
    problems.push(`槽位 ${row.name} 的 id 与包名不一致：${String(row.id)}`);
  }
  if (typeof row.id !== 'string' || row.id.length === 0) {
    problems.push(`槽位 ${row.name} 缺少 id`);
  }
}

if (problems.length > 0) {
  console.error('浏览器半边装配自检失败：');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(
  `ok   client apply 装配成功：文案 ${String(calls.localeRegister.length)} / 注入 ${String(calls.slotsInject.length)} / ` +
    `槽位 ${String(calls.slotsRegister.length)} / effect ${String(calls.effects)}`,
);
