/**
 * 输入框积分读数的门控（浏览器半边）。
 *
 * 这条规则曾经把新会话的输入框塞满：以前是「宿主读不到投影 = 我不知道 = 照旧显示」，
 * 而**新会话还没选模型**，宿主根本没有 `modelSelection` 投影，于是每个连接器插件都
 * 在同一个输入框里画一行余额（实测同时出现 果办 / WPS灵犀 / 小浣熊 三个）。
 *
 * 现在照 WorkBuddy 的 `ComposerCreditsGate`：只有**确定**本会话的模型来自本插件才画，
 * 其它情况（没给 API、没值、读到别的 provider、读抛异常）一律不画。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** 假宿主的元素：只要 `type` 与 `props`，够断言门控决定画不画。 */
interface El {
  type: unknown;
  props: Record<string, unknown> & { children: unknown[] };
}

/** `conversation.input.right` 的注册项。 */
type Slot = { options: Record<string, unknown>; component: (props: unknown) => El | null };

/** 本插件的 provider id，与 `src/client/bundle.js` 里的 `PROVIDER_ID` 一致。 */
const PROVIDER_ID = 'officeace';

/**
 * 把 bundle 装进假宿主，取回 `conversation.input.right` 那个注册项。
 *
 * 只实现这些组件真正用到的那几个 React hook：门控是纯读投影，没有副作用要跑。
 * 假宿主不提供 `document`，`injectStyleOnce` 会自己跳过（这条路径已有静态自检兜底）。
 */
function loadComposerSlot(): Slot {
  const source = readFileSync('src/client/bundle.js', 'utf8');
  let loaded: { factory: (require: (name: string) => unknown) => Record<string, unknown> } | undefined;
  const fakeWindow = {
    __ModuleLoader__: {
      load: (module: never) => {
        loaded = module;
      },
    },
  };
  const runInFakeGlobal = new Function(
    'globalThis',
    'window',
    'document',
    'require',
    'console',
    `with (globalThis) { ${source} }`,
  );
  runInFakeGlobal(fakeWindow, fakeWindow, undefined, undefined, console);
  assert.ok(loaded !== undefined, 'bundle 应通过 __ModuleLoader__ 注册');

  const element = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): El => ({
    type,
    props: { ...(props ?? {}), children },
  });
  const react = {
    createElement: element,
    Fragment: 'Fragment',
    useState: (initial: unknown) => [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => undefined],
    useEffect: () => undefined,
    useRef: (initial: unknown) => ({ current: initial }),
    useMemo: (factory: () => unknown) => factory(),
    useCallback: (callback: unknown) => callback,
  };

  const mod = loaded.factory((name: string) => {
    assert.equal(name, 'react', 'bundle 只该 require react');
    return react;
  });

  const slots = new Map<string, Slot>();
  const ctx = {
    slots: {
      inject: (_name: string, callback: () => unknown) => {
        callback();
      },
      register: (options: Record<string, unknown>, component: (props: unknown) => El | null) => {
        slots.set(String(options['name']), { options, component });
        return () => slots.delete(String(options['name']));
      },
    },
    locale: {
      register: () => undefined,
      bind: () => (key: string) => key,
    },
    effect: (callback: () => unknown) => callback(),
  };
  (mod['apply'] as (context: unknown) => void)(ctx);

  const slot = slots.get('conversation.input.right');
  assert.ok(slot !== undefined, '应注册 conversation.input.right');
  return slot;
}

/** 造一个「宿主投影读出这些值」的 props。 */
function propsWithProjection(projection: unknown, throws = false): Record<string, unknown> {
  return {
    t: (key: string) => key,
    sessionId: 'sess-1',
    useProjection: (key: string) => {
      assert.equal(key, 'modelSelection', '门控只该问 modelSelection');
      if (throws) throw new Error('projection not mounted');
      return projection;
    },
  };
}

const slot = loadComposerSlot();

test('新会话（宿主没有 modelSelection 投影）→ 不画读数', () => {
  // 这就是截图里那一屏：新会话还没选模型，几家插件各画一行余额。
  assert.equal(slot.component(propsWithProjection(undefined)), null);
});

test('投影里 next 与 lastUsed 都空 → 不画读数', () => {
  assert.equal(slot.component(propsWithProjection({})), null);
  assert.equal(slot.component(propsWithProjection({ next: null, lastUsed: null })), null);
});

test('选中别的 provider（实测：MiniMax Code 未登录）→ 不画读数', () => {
  const projection = { next: { provider: 'minimaxcode', model: 'minimax-code' }, lastUsed: undefined };
  assert.equal(slot.component(propsWithProjection(projection)), null);
});

test('宿主根本没提供 useProjection → 不画（不知道就不画，而不是「不知道就画」）', () => {
  assert.equal(slot.component({ t: (key: string) => key, sessionId: 'sess-1' }), null);
});

test('读投影抛异常 → 不画，也不把这一格渲崩', () => {
  assert.equal(slot.component(propsWithProjection(undefined, true)), null);
});

test('没有 props 的空槽渲染 → 不画', () => {
  assert.equal(slot.component(undefined), null);
});

test('provider 是空串 → 不画（空值不算「选中了本插件」）', () => {
  assert.equal(slot.component(propsWithProjection({ next: { provider: '', model: 'm' } })), null);
});

test('选中本插件的模型 → 画读数', () => {
  const projection = { next: { provider: PROVIDER_ID, model: 'officeace-v1' }, lastUsed: undefined };
  const tree = slot.component(propsWithProjection(projection));
  assert.notEqual(tree, null, '本插件的模型就该显示余额');
  // 门控返的是「要画 ComposerCredits」这个元素，真正渲染要再调一层。
  assert.equal(typeof (tree as El).type, 'function', '画出来的应是读数组件');
});

test('next 优先于 lastUsed：刚切换、还没发出去的选择也算数', () => {
  const projection = { next: { provider: PROVIDER_ID, model: 'm2' }, lastUsed: { provider: 'wps-lingxi', model: 'w1' } };
  assert.notEqual(slot.component(propsWithProjection(projection)), null, 'next 是刚选的果办，应该画');

  const reversed = { next: null, lastUsed: { provider: PROVIDER_ID, model: 'm2' } };
  assert.notEqual(slot.component(propsWithProjection(reversed)), null, 'next 为空时回落到 lastUsed');
});

test('读数比模型名更安静：12px / label-tertiary（照 WorkBuddy 的度量）', () => {
  const source = readFileSync('src/client/bundle.js', 'utf8');
  const rule = /'\.dshc-credits-btn\{([^']*)\}'/u.exec(source);
  assert.ok(rule !== null, '应有 .dshc-credits-btn 规则');
  const body = rule[1] ?? '';
  assert.match(body, /font-size:12px/, '读数应比模型名（13px）小一号');
  assert.match(body, /line-height:18px/, '行高对齐 WorkBuddy 的 18px');
  assert.match(body, /label-tertiary/, '次要信息用 tertiary 色，不能和模型名同色');
  assert.match(body, /padding:2px 6px/, '与 WorkBuddy 同度量');
  assert.match(body, /align-self:stretch/, '高度交给 stretch，跟输入行对齐');
  assert.doesNotMatch(body, /height:28px/, '别再写死整行高度');
});
