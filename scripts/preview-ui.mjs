/**
 * 浏览器半边的版式预览：把设置页在真浏览器里渲染出来，供人工核对与截图。
 *
 * 为什么需要它：浏览器半边没有类型检查兜底，`check-client.mjs` 只能验语法与文案
 * 完整性 —— 它验不出「行高塌了」「控件换行错位」「勾选框被推到右端」这些只有真
 * 渲染才看得见的问题。装进宿主再刷新一次的成本远高于开一个静态预览页。
 *
 * 这里**不再手抄一份 HTML 镜像**：早年这个脚本用字符串拼出一份等价结构，版式一
 * 改它就和真组件脱节（预览里好看、装上却是旧样子），所以改成把 `bundle.js` 里真正
 * 的 `SettingsSection` 渲染出来。办法是一个极简 React（只实现 `createElement` /
 * `useState` / `useEffect` / `Fragment`，够这个组件用）+ 一个同步 thenable 的
 * `fetch`：`loadStatus()` 的 Promise 链因此能在同一轮里跑完，不必等浏览器时序。
 *
 * 用法：`node scripts/preview-ui.mjs` 起预览服务，浏览器打开打印出的地址。
 *      `node scripts/preview-ui.mjs --light` 默认浅色主题。
 *      `node scripts/preview-ui.mjs --tab=models` 直接预览某个板块。
 *      `node scripts/preview-ui.mjs --stale` 模拟「宿主还是旧版」的提示条。
 *      `node scripts/preview-ui.mjs --check` 只做装配自检，供 gate 使用。
 */

import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

/** 从 bundle 源码里抽出 CSS 与两份字典（不再用于渲染，保留给自检与别处取用）。 */
export function extractAssets(source) {
  const cssMatch = /var CSS = \[([\s\S]*?)\]\.join\(''\);/u.exec(source);
  if (cssMatch === null) throw new Error('找不到 CSS 数组');
  // 只读源码求值这一小段，不执行插件本体。
  const css = new Function(`return [${cssMatch[1]}].join('');`)();

  const dictOf = (language) => {
    const marker = new RegExp(`var\\s+${language}\\s*=\\s*\\{`, 'u');
    const found = marker.exec(source);
    if (found === null) throw new Error(`找不到 ${language} 字典`);
    const start = found.index + found[0].length - 1;
    let depth = 0;
    let end = -1;
    for (let index = start; index < source.length; index += 1) {
      const char = source[index];
      if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          end = index;
          break;
        }
      }
    }
    if (end === -1) throw new Error(`${language} 字典括号不配平`);
    return new Function(`return {${source.slice(start + 1, end)}};`)();
  };

  return { css, zh: dictOf('zh'), en: dictOf('en') };
}

/**
 * 造一份演示用的状态快照：覆盖可用/不可用/无网关/无 STS 四种账号。
 *
 * @param nowMs - 当前时间，卡片上的相对时间拿它算。
 * @param version - 页头显示的宿主版本。
 * @param stale - `true` 时故意不给 `features`，模拟「DSH 还跑着旧宿主」，用来看提示条版式。
 */
function demoSnapshot(nowMs, version, stale = false) {
  return {
    version,
    accounts: [
      {
        id: 'acc_1a2b3c4d5e6f7a8b',
        label: '示例账号（已登录）',
        userName: 'demo-user-1',
        origin: 'login',
        renewable: true,
        hasGateway: true,
        stsRemainingMs: 42 * 60 * 1000,
        inPool: true,
        usable: true,
        quota: { total: 4600, used: 892.42, remaining: 3707.58, plan: '个人体验版', readAtMs: nowMs },
        syncedAtMs: nowMs - 60_000,
      },
      {
        id: 'acc_2b3c4d5e6f7a8b9c',
        label: '读自客户端的账号',
        userName: 'demo-user-2',
        origin: 'import',
        renewable: false,
        hasGateway: true,
        inPool: true,
        usable: true,
        quota: { remaining: 800, readAtMs: nowMs },
        syncedAtMs: nowMs - 3600_000,
      },
      {
        id: 'acc_3c4d5e6f7a8b9c0d',
        label: '未接入模型的账号',
        userName: 'demo-user-3',
        origin: 'import',
        renewable: false,
        hasGateway: false,
        inPool: false,
        usable: false,
        reason: '没有可用的模型网关凭据',
        syncedAtMs: nowMs - 7200_000,
      },
      {
        id: 'acc_4d5e6f7a8b9c0d1e',
        label: '凭据过期的账号',
        userName: 'demo-user-4',
        origin: 'login',
        renewable: true,
        hasGateway: true,
        stsRemainingMs: -1000,
        inPool: false,
        usable: false,
        reason: '凭据已过期，需要重新登录',
        syncedAtMs: nowMs - 86_400_000,
      },
    ],
    poolEnabled: false,
    selectedId: 'acc_1a2b3c4d5e6f7a8b',
    activeId: 'acc_1a2b3c4d5e6f7a8b',
    login: { phase: 'idle', startedAtMs: nowMs },
    desktopDetected: false,
    desktopReason: 'desktop-missing',
    /* 目录只来自上游：上游只给 id，卡片也只展示 id（窗口/输出等本地兜底值不上界面）。 */
    models: [
      { id: 'deepseek-v4.1-flash', name: 'deepseek-v4.1-flash', displayName: 'DeepSeek-V4.1-Flash', enabled: true, coefficient: 0.18, contextWindow: 1048576, supportsReasoning: true, supportsImageInput: true, imageSelected: true, offSelected: true, upstreamSupportsImageInput: true, upstreamSupportsDisableReasoning: true },
      { id: 'deepseek-v4-pro', name: 'deepseek-v4-pro', displayName: 'DeepSeek-V4-Pro', enabled: true, contextWindow: 600000, contextWindowOverride: 600000, contextWindowDefault: 1048576, imageSelected: false, offSelected: false, upstreamSupportsImageInput: false, upstreamSupportsDisableReasoning: false },
      { id: 'glm-5.3', name: 'glm-5.3', displayName: 'GLM-5.3', enabled: false, coefficient: 0.79, contextWindow: 1048576, supportsReasoning: true, reasoningLevels: ['low', 'high', 'max'], defaultReasoningLevel: 'low', imageSelected: false, offSelected: false, upstreamSupportsImageInput: false, upstreamSupportsDisableReasoning: false },
      { id: 'kimi-k3', name: 'kimi-k3', enabled: true, contextWindow: 262144, imageSelected: true, offSelected: false, upstreamSupportsImageInput: true, upstreamSupportsDisableReasoning: false },
      { id: 'deepseek-v4.1-flash-vl', name: 'deepseek-v4.1-flash-vl', enabled: false, contextWindow: 202752, imageSelected: false, offSelected: false, upstreamSupportsImageInput: true, upstreamSupportsDisableReasoning: true },
      { id: 'glm-5.2', name: 'glm-5.2', enabled: true, contextWindow: 196608, reasoningLevels: ['high', 'max'], defaultReasoningLevel: 'max', imageSelected: false, offSelected: true, upstreamSupportsImageInput: false, upstreamSupportsDisableReasoning: true },
    ],
    ...(stale ? {} : { features: ['toggle-model'] }),
  };
}

// ------------------------------------------------------------------ 极简 React

const Fragment = Symbol('Fragment');

/**
 * 把组件树渲染成 HTML 字符串。
 *
 * 只覆盖这个组件用到的 React 形状：函数组件、`className`/`data-*`/`aria-*` 属性、
 * 布尔属性、`React.Fragment`、`useState`（保持状态、`set` 直接改值）、`useEffect`
 * （登记后由外层同步执行）。事件处理器与 `key` 一律不落到 HTML 上。
 */
function createPreviewRuntime(snapshot) {
  const hooks = { values: [], effects: [], index: 0 };
  const cssParts = [];
  const errors = [];

  const React = {
    Fragment,
    createElement(type, props, ...children) {
      return { type, props: props || {}, children };
    },
    useState(initial) {
      const slot = hooks.index;
      hooks.index += 1;
      if (!(slot in hooks.values)) {
        hooks.values[slot] = typeof initial === 'function' ? initial() : initial;
      }
      return [
        hooks.values[slot],
        (next) => {
          hooks.values[slot] = typeof next === 'function' ? next(hooks.values[slot]) : next;
        },
      ];
    },
    useEffect(effect) {
      hooks.effects.push(effect);
    },
  };

  // 同步 thenable：让 loadStatus() 的 Promise 链在这一轮里走完。
  const thenable = (value) => {
    const self = {
      value,
      then(onOk) {
        if (typeof onOk !== 'function') return self;
        let result;
        try {
          result = onOk(value);
        } catch {
          return thenable(undefined);
        }
        // Promise 语义：回调返回 thenable 要展开，否则下一环拿到的是包装对象。
        if (result !== null && typeof result === 'object' && 'value' in result) return result;
        return thenable(result);
      },
      catch() {
        return self;
      },
    };
    return self;
  };

  const scope = {
    fetch: () => thenable({ ok: true, json: () => thenable(snapshot) }),
    document: {
      querySelector: () => null,
      createElement: () => ({ dataset: {} }),
      head: {
        appendChild: (tag) => {
          if (typeof tag.textContent === 'string') cssParts.push(tag.textContent);
        },
      },
    },
    __ModuleLoader__: { load: (module) => modules.push(module) },
    __PREVIEW_SNAPSHOT__: snapshot,
  };
  const modules = [];
  const dictionaries = {};
  let section;
  /** 输入框旁的槽位组件（`conversation.input.right`）：读数版式单独立一张图验。 */
  const composerSlots = [];

  return {
    React,
    scope,
    errors,
    get css() {
      return cssParts.join('\n');
    },
    /** 输入框旁槽位的注册参数（id / order / name），供自检断言。 */
    get composerOptions() {
      return composerSlots[0]?.options;
    },
    /** 执行 bundle 并 `apply` 进假 ctx，拿到 settings.section 组件。 */
    boot(source) {
      const patched = source.replace(
        'var snapshot = undefined;',
        'var snapshot = globalThis.__PREVIEW_SNAPSHOT__;',
      );
      const run = new Function(
        'globalThis',
        'fetch',
        'document',
        'setTimeout',
        'clearTimeout',
        'AbortController',
        patched,
      );
      run(
        scope,
        scope.fetch,
        scope.document,
        // 轮询定时器不给真的：预览只需要首帧，挂着定时器会让进程不退出。
        () => 0,
        () => undefined,
        class {
          constructor() {
            this.signal = {};
          }
          abort() {}
        },
      );

      if (modules.length !== 1) throw new Error(`bundle 未注册模块（${String(modules.length)} 个）`);
      const plugin = modules[0].factory((id) => (id === 'react' ? React : undefined));
      plugin.apply({
        effect(effect) {
          try {
            effect();
          } catch (error) {
            errors.push(`effect: ${error.message}`);
          }
        },
        locale: {
          register(namespace, dictionary) {
            dictionaries[namespace] = dictionary;
            return () => {};
          },
          bind(namespace) {
            return (key) => {
              const dictionary = dictionaries[namespace];
              if (dictionary && typeof dictionary.zh?.[key] === 'string') return dictionary.zh[key];
              return key;
            };
          },
        },
        slots: {
          inject(name, callback) {
            try {
              callback();
            } catch (error) {
              errors.push(`inject(${name}): ${error.message}`);
            }
          },
          register(options, component) {
            if (options?.name === 'settings.section') section = component;
            if (options?.name === 'conversation.input.right') {
              // 输入框旁的读数与设置页是两个槽位，各收集各的；改名与顺序都断言。
              composerSlots.push({ options, component });
            }
            return { dispose() {} };
          },
        },
      });

      if (typeof section !== 'function') throw new Error('没拿到 settings.section 组件');
      if (composerSlots.length === 0) throw new Error('没拿到 conversation.input.right 组件');
      return this;
    },
    /** 渲染到 HTML：先跑一帧、执行副作用、再跑一帧，让异步读到快照后的状态落下来。 */
    render(options = {}) {
      // 逐板块自检时要把 hook 状态清掉，否则 useState 的初值只在第一次生效，
      // 后面几块渲染出来的还是第一块的内容。
      if (options.reset === true) hooks.values = [];
      // 用插件自己注册的那份 zh 字典渲染，别用 identity：否则预览里全是 i18n 键，
      // 看不出「文案长了会不会换行」这类真实版式问题。
      const dictionary = Object.values(dictionaries)[0]?.zh ?? {};
      const translate = (key) =>
        typeof dictionary[key] === 'string' ? dictionary[key] : key;
      let markup = '';
      for (let pass = 0; pass < 4; pass += 1) {
        hooks.index = 0;
        hooks.effects = [];
        markup = renderToString(section({ t: translate, initialTab: options.tab }));
        const effects = hooks.effects;
        hooks.effects = [];
        for (const effect of effects) {
          try {
            effect();
          } catch (error) {
            errors.push(`useEffect: ${error.message}`);
          }
        }
      }
      return markup;
    },
    /**
     * 输入框旁读数的版式：用一个假的选择器条包一层，模拟「读数紧贴在模型选择器左侧」。
     *
     * 真宿主里这两块是 `input.right`（list）与 `input.model`（single）相邻的两个槽；
     * 这里把它们摆成一个 flex 行，就能看出间距、高度、字号是否与选择器对得齐。
     */
    composerMarkup(options = {}) {
      if (options.reset === true) hooks.values = [];
      const dictionary = Object.values(dictionaries)[0]?.zh ?? {};
      const translate = (key) => (typeof dictionary[key] === 'string' ? dictionary[key] : key);
      const entry = composerSlots[0];
      const h = React.createElement;
      let markup = '';
      for (let pass = 0; pass < 4; pass += 1) {
        hooks.index = 0;
        hooks.effects = [];
        markup = renderToString(
          h('div', { className: 'dshc-demo-row' },
            // 门控要读宿主的 modelSelection 投影：这里给一个「已选中果办模型」的替身，
            // 否则新门控（投影缺失就不画）在预览里永远渲染空。
            entry.component({
              t: translate,
              useProjection: function () {
                return { next: { provider: 'officeace', model: 'deepseek-v4.1-flash' } };
              },
            }),
            h('div', { className: 'dshc-demo-model' }, 'DeepSeek-V4.1-Flash-1017 · 0.18x')
          )
        );
        const effects = hooks.effects;
        hooks.effects = [];
        for (const effect of effects) {
          try {
            effect();
          } catch (error) {
            errors.push(`useEffect: ${error.message}`);
          }
        }
      }
      return markup;
    },
  };
}

const VOID_TAGS = new Set(['input', 'br', 'img', 'hr', 'meta', 'link']);
const escapeHtml = (value) =>
  String(value).replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
const escapeAttr = (value) => String(value).replace(/&/gu, '&amp;').replace(/"/gu, '&quot;');

function renderToString(node, selectedValue) {
  if (node === null || node === undefined || node === true || node === false) return '';
  if (typeof node === 'string' || typeof node === 'number') return escapeHtml(node);
  if (Array.isArray(node)) return node.map((child) => renderToString(child, selectedValue)).join('');

  const { type, props, children } = node;
  const kids = children.length > 0 ? children : props.children === undefined ? [] : [props.children];

  if (type === Fragment) return kids.map((child) => renderToString(child, selectedValue)).join('');
  if (typeof type === 'function') {
    return renderToString(type({ ...props, children: kids.length === 1 ? kids[0] : kids }), selectedValue);
  }

  // `<select value=…>` 在真 React 里写的是 DOM 属性；静态 HTML 里 value 属性对 select
  // 不起作用，必须给命中的 <option> 加 selected，否则预览永远显示第一项。
  const isSelect = type === 'select';
  const nextSelected = isSelect && props.value !== undefined ? String(props.value) : selectedValue;
  const attributes = Object.keys(props)
    .filter((name) => name !== 'children')
    .map((name) => renderAttr(name, props[name]))
    .join('');
  const selected = type === 'option' && optionIsSelected(props, nextSelected) ? ' selected' : '';
  const inner = kids.map((child) => renderToString(child, nextSelected)).join('');
  if (VOID_TAGS.has(type)) return `<${type}${attributes}${selected}>`;
  return `<${type}${attributes}${selected}>${inner}</${type}>`;
}

/** `<option>` 在 select 里被选中时补一个 `selected`（静态 HTML 没有受控组件）。 */
function optionIsSelected(props, selectedValue) {
  if (selectedValue === undefined || props.value === undefined) return false;
  return String(props.value) === selectedValue;
}

function renderAttr(name, value) {
  if (value === undefined || value === null || value === false) return '';
  if (name === 'key' || /^on[A-Z]/u.test(name)) return '';
  if (value === true) return ` ${name}`;
  const attribute = name === 'className' ? 'class' : name === 'htmlFor' ? 'for' : name;
  return ` ${attribute}="${escapeAttr(value)}"`;
}

// ------------------------------------------------------------------ 主题 token

/**
 * 宿主真实 token 取值（从宿主样式表里抽出来的一份快照）。
 *
 * 必须在预览里给真值，不能自己编：`bg-layer-1/2/3` 在明主题下**都是纯白**，
 * 卡片底色靠 `bg-multi-select` 区分，编一个假值就验不出「白底白卡」这类问题。
 */
const TOKENS = {
  light: `
    --dsw-alias-bg-layer-1:#ffffff;
    --dsw-alias-bg-layer-2:#ffffff;
    --dsw-alias-bg-layer-3:#ffffff;
    --dsw-alias-bg-multi-select:#f5f6f7;
    --dsw-alias-border-l1:rgba(0,0,0,0.04);
    --dsw-alias-border-l2:rgba(0,0,0,0.10);
    --dsw-alias-border-l3:rgba(0,0,0,0.12);
    --dsw-alias-label-primary:#0f1115;
    --dsw-alias-label-secondary:#61666b;
    --dsw-alias-label-tertiary:#81858c;
    --dsw-alias-label-dimmed:#e1e5ee;
    --dsw-alias-interactive-bg-hover:#2631480f;
    --dsw-alias-brand-primary:#0f1115;
    --dsw-alias-switch-thumb:#ffffff;
    --dsw-alias-link:#4176e6;
    --dsw-alias-state-success-primary:#22c55e;
    --dsw-alias-state-warn-primary:#f59e0b;
    --dsw-alias-state-error-primary:#ec1313;`,
  dark: `
    --dsw-alias-bg-layer-1:#232324;
    --dsw-alias-bg-layer-2:#2c2c2e;
    --dsw-alias-bg-layer-3:#353638;
    --dsw-alias-bg-multi-select:#2c2c2e;
    --dsw-alias-border-l1:rgba(255,255,255,0.06);
    --dsw-alias-border-l2:rgba(255,255,255,0.12);
    --dsw-alias-border-l3:rgba(255,255,255,0.16);
    --dsw-alias-label-primary:#f9fafb;
    --dsw-alias-label-secondary:#cfd3d6;
    --dsw-alias-label-tertiary:#adb2b8;
    --dsw-alias-label-dimmed:#43454a;
    --dsw-alias-interactive-bg-hover:#ffffff14;
    --dsw-alias-brand-primary:#f9fafb;
    --dsw-alias-switch-thumb:#adb2b8;
    --dsw-alias-link:#7aaaff;
    --dsw-alias-state-success-primary:#4ed17e;
    --dsw-alias-state-warn-primary:#f59e0b;
    --dsw-alias-state-error-primary:#f25a5a;`,
};

function renderPreviewPage({ css, markup, initialTheme }) {
  return `<!doctype html>
<html lang="zh"${initialTheme === 'light' ? ' data-theme="light"' : ''}><head><meta charset="utf-8">
<title>果办 OfficeAce 设置页预览</title>
<style>
  :root{${TOKENS.dark}}
  html[data-theme="light"]{${TOKENS.light}}
  body{margin:0;background:var(--dsw-alias-bg-layer-1);
    color:var(--dsw-alias-label-primary);
    font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
  .frame{width:700px;max-width:100%;margin:0 auto;padding:20px 0 40px;box-sizing:border-box}
  .bar{display:flex;gap:8px;align-items:center;margin-bottom:14px;font-size:12px;
    color:var(--dsw-alias-label-tertiary)}
  .bar button{font:inherit;font-size:12px;cursor:pointer;border:1px solid var(--dsw-alias-border-l2);
    border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);padding:2px 8px}
${css}
</style></head>
<body>
<div class="frame">
  <div class="bar">
    <span>设置 → 果办 OfficeAce（内容列 ~700px，与宿主当前设置页一致）</span>
    <button type="button" onclick="document.documentElement.dataset.theme =
      document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'">切换主题</button>
  </div>
${markup}
</div>
</body></html>`;
}

/** 设置页的板块 id，与 bundle 里 tabs 的 id 一一对应；gate 会逐块渲染。 */
const PREVIEW_TABS = ['accounts', 'models'];

/** 直接执行时才起服务；被测试 import 时不跑。 */
const invokedDirectly = process.argv[1] !== undefined && process.argv[1].endsWith('preview-ui.mjs');

if (invokedDirectly) {
  const source = await readFile(resolve('src/client/bundle.js'), 'utf8');
  const { version } = JSON.parse(await readFile(resolve('package.json'), 'utf8'));
  const snapshot = demoSnapshot(Date.now(), version, process.argv.includes('--stale'));

  const runtime = createPreviewRuntime(snapshot).boot(source);
  const css = runtime.css;
  const tabArgument = process.argv.find((argument) => argument.startsWith('--tab='));
  const requestedTab =
    tabArgument === undefined ? PREVIEW_TABS[0] : tabArgument.slice('--tab='.length);

  const renderOrExit = (options) => {
    const markup = runtime.render(options);
    if (runtime.errors.length > 0) {
      console.error(`预览渲染报错：\n  ${runtime.errors.join('\n  ')}`);
      process.exit(1);
    }
    if (markup.length < 200) {
      console.error(`板块 ${String(options.tab)} 渲染内容过少，版式装配可能失败`);
      process.exit(1);
    }
    return markup;
  };

  if (process.argv.includes('--check')) {
    // 装配自检，两块都要验：
    // - 每个板块都能渲染出内容，且切换之后内容确实变了（挡住「点了导航没反应」）；
    // - 所有板块用到的类名都在 CSS 里有规则（挡住「类名改了样式没跟上」——
    //   那是装上之后整块没样式、本地却全绿的一类问题）。
    // 只渲染默认板块是不够的：账号、账号池的类名只在各自板块里出现。
    const used = new Set();
    const markups = new Map();
    for (const tab of PREVIEW_TABS) {
      const markup = renderOrExit({ tab, reset: true });
      markups.set(tab, markup);
      for (const match of markup.matchAll(/class="([^"]*)"/gu)) {
        for (const name of match[1].split(/\s+/u)) {
          if (name.startsWith('dshc-')) used.add(name);
        }
      }
    }
    if (new Set(markups.values()).size !== PREVIEW_TABS.length) {
      console.error('切换板块后渲染内容没有变化：导航可能没有接上状态');
      process.exit(1);
    }
    const missing = [...used].filter((name) => !css.includes(`.${name}`));
    if (missing.length > 0) {
      console.error(`CSS 缺少被使用的类名：${missing.join(', ')}`);
      process.exit(1);
    }
    // 输入框旁读数是另一个槽位：注册名/顺序错了宿主会把整块吃掉，而设置页照样全绿，
    // 所以这里强制验一遍「注册了、渲染出字了」。
    const composer = runtime.composerMarkup({ reset: true });
    if (runtime.errors.length > 0) {
      console.error(`输入框读数渲染报错：
  ${runtime.errors.join(String.fromCharCode(10) + '  ')}`);
      process.exit(1);
    }
    if (runtime.composerOptions?.name !== 'conversation.input.right') {
      console.error(`输入框读数注册到了 ${String(runtime.composerOptions?.name)}，应为 conversation.input.right`);
      process.exit(1);
    }
    if (!composer.includes('dshc-credits') || !composer.includes('果办 · ')) {
      console.error('输入框读数没有渲染出「果办 · N」：快照里读不到剩余积分，或缺了这段模板');
      process.exit(1);
    }
    const missingComposer = [...composer.matchAll(/class="([^"]*)"/gu)]
      .flatMap((match) => match[1].split(/\s+/u))
      // 演示用的那两行样式只属于预览页面，不算插件 CSS 的缺漏。
      .filter((name) => name.startsWith('dshc-') && !name.startsWith('dshc-demo-') && !css.includes('.' + name));
    if (missingComposer.length > 0) {
      console.error(`输入框读数用的类名在 CSS 里没有规则：${[...new Set(missingComposer)].join(', ')}`);
      process.exit(1);
    }
    console.log(
      `ok   preview-ui：${String(PREVIEW_TABS.length)} 个板块、${String(used.size)} 个类名、` +
        `输入框读数「果办 · N」已渲染、CSS ${String(css.length)} 字节`,
    );
  } else if (process.argv.includes('--composer')) {
    // 只验输入框旁那一行读数：先确认槽位真的注册了，再确认它渲染出了可点的内容。
    const markup = runtime.composerMarkup({ reset: true });
    if (runtime.errors.length > 0) {
      console.error(`预览渲染报错：\n  ${runtime.errors.join('\n  ')}`);
      process.exit(1);
    }
    if (markup.includes('dshc-credits') === false) {
      console.error('输入框旁读数没有渲染出来：快照里读不到剩余积分，或组件门控把它藏掉了');
      process.exit(1);
    }
    const demoCss = [
      '.dshc-demo-row{display:inline-flex;align-items:center;gap:2px;margin-top:12px;' +
        'padding:4px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px}',
      '.dshc-demo-model{display:flex;align-items:center;height:28px;padding:0 8px;font-size:13px;' +
        'line-height:20px;color:var(--dsw-alias-label-primary)}',
    ].join(String.fromCharCode(10));
    const html = renderPreviewPage({
      css: css + demoCss,
      markup,
      initialTheme: process.argv.includes('--light') ? 'light' : 'dark',
    });
    const htmlOut = process.argv.find((argument) => argument.startsWith('--html-out='));
    if (htmlOut !== undefined) {
      const target = htmlOut.slice('--html-out='.length);
      await writeFile(resolve(target), html, 'utf8');
      console.log(`已写出输入框读数预览：${target}`);
      process.exit(0);
    }
    console.log('输入框读数渲染成功（未指定 --html-out，直接退出）');
  } else {
    const markup = renderOrExit({ tab: requestedTab });
    const html = renderPreviewPage({
      css,
      markup,
      initialTheme: process.argv.includes('--light') ? 'light' : 'dark',
    });
    // --html-out=路径：落一份静态页面给无头浏览器截图用（起服务不方便截图时）。
    const htmlOut = process.argv.find((argument) => argument.startsWith('--html-out='));
    if (htmlOut !== undefined) {
      const target = htmlOut.slice('--html-out='.length);
      await writeFile(resolve(target), html, 'utf8');
      console.log(`已写出预览页面：${target}（板块 ${requestedTab}）`);
      process.exit(0);
    }
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(html);
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      console.log(`预览地址：http://127.0.0.1:${String(port)}/（板块 ${requestedTab}）`);
      console.log('按 Ctrl+C 退出。');
    });
  }
}
