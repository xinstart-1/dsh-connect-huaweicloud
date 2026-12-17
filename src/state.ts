/**
 * 插件自己的状态文件：界面开关与池成员，不写 settings。
 *
 * 为什么不用 DSH 的 settings：这些是「点一下立即生效、不经过保存」的开关。写进
 * settings 意味着每次改都要过一遍「改配置 → 重载插件」。所以它们落在一个自己的
 * JSON 文件里，读写都只碰它。
 *
 * 位置：`$DSH_HOME/.huaweicloud-connect/dsh-connect-huaweicloud-state.json`；
 * 写盘走「临时文件 + rename」；读到坏 JSON 会被当成默认值。
 *
 * @module dsh-connect-huaweicloud/state
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { STATE_FILENAME } from './constants.ts';
import { huaweicloudHome } from './paths.ts';

/** 状态刷新间隔的五档（1 / 5 / 10 / 30 / 60 分钟）。 */
export const POLL_INTERVAL_CHOICES: readonly number[] = Object.freeze([
  60_000,
  300_000,
  600_000,
  1_800_000,
  3_600_000,
]);

/** 插件状态。 */
export interface PluginState {
  schemaVersion: 1;
  /**
   * 账号池总开关：开着时由池挑账号并在失败时换号。**默认关**（会改变哪份额度被消耗）。
   */
  accountPoolEnabled: boolean;
  /**
   * 参与池的账号 id。
   *
   * 与 `accountPoolEnabled` 分工明确：那个开关管「要不要自动挑」，这张名单管
   * 「哪些账号有资格被挑中」。空数组合法的含义是「一个都没勾」，不是「全都勾」——
   * 后者会让用户取消全部之后反而全被启用。
   */
  enabledAccounts: string[];
  /**
   * 手动选定的账号 id。
   *
   * 池关着时它决定「用谁」；池开着时它只是「没有可用账号时的兜底」，不参与排序。
   */
  selectedId?: string;
  /** 状态刷新间隔；只能是 {@link POLL_INTERVAL_CHOICES} 之一。 */
  pollIntervalMs: number;
  /** 卡片是否显示额度读数。 */
  showQuota: boolean;
  /**
   * 用户主动取消勾选的模型 id。
   *
   * 界面上的「模型」是一张勾选表：勾上的才出现在 DSH 的模型选择器里。存**取消名单**
   * 而不是启用名单，是为了让上游后来新增的模型默认可见——启用名单会把新模型静默
   * 挡在门外。上游目录里查不到这些 id 时忽略，不报错也不清记录（上游目录会变）。
   * 单条都勾上等于缺省（全部可见）。
   */
  disabledModels?: string[];
  /**
   * 用户手动改过的上下文窗口（模型 id → token）。
   *
   * 上游目录给的窗口不一定符合使用场景：果办客户端自己能调 600K，插件这边也要能调，
   * 否则 DSH 会按目录里的值做预算，把长上下文压掉。这里存**覆盖**而不是默认值：
   * 没改过的模型继续跟上游走，上游改了窗口也不用回来清理。
   */
  contextWindows?: Record<string, number>;
  /**
   * 用户勾选「图片」的模型 id（照 WorkBuddy 的 imageModelIds）。
   *
   * 缺省（未保存过）= 跟上游声明走：上游 `supportsImageInput === true` 的模型默认勾上。
   * 一旦用户改过任何一个，`imageSelectionExplicit = true`，这里存的就是完整名单 ——
   * 否则「全部取消勾选」会被误读成「还没选过」而自动恢复默认。
   */
  imageModelIds?: string[];
  /** 用户是否亲手改过图片勾选；见 {@link imageModelIds}。 */
  imageSelectionExplicit?: boolean;
  /**
   * 用户勾选「可关闭思考」的模型 id（照 WorkBuddy 的 offModelIds）。
   *
   * 缺省 = 跟上游 `supportsDisableReasoning` 声明走；显式空数组 = 用户全部取消了。
   */
  offModelIds?: string[];
}

/** 缺省状态。 */
export const DEFAULT_STATE: PluginState = Object.freeze({
  schemaVersion: 1,
  accountPoolEnabled: false,
  enabledAccounts: [],
  pollIntervalMs: 300_000,
  showQuota: true,
});

/** 上下文窗口覆盖值的下界与上界（token）。 */
export const CONTEXT_WINDOW_MIN = 4_096;
export const CONTEXT_WINDOW_MAX = 2_000_000;

/**
 * 把用户填的上下文窗口收敛成合法值。
 *
 * 只接受有限正整数：带单位的串（128k）直接判非法 —— 猜单位等于悄悄改掉用户的意思，
 * 宁可让它回落到默认值；超出上下界的值同理（写 100 万倍不会让上游真的收那么多）。
 *
 * @param value - 任意输入（状态文件或动作体）。
 * @returns 落在 [CONTEXT_WINDOW_MIN, CONTEXT_WINDOW_MAX] 内的整数；非法返回 undefined。
 */
export function normalizeContextWindow(value: unknown): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^[0-9]+$/u.test(value.trim())
        ? Number.parseInt(value.trim(), 10)
        : Number.NaN;
  if (!Number.isFinite(parsed)) return undefined;
  const rounded = Math.floor(parsed);
  if (rounded < CONTEXT_WINDOW_MIN || rounded > CONTEXT_WINDOW_MAX) return undefined;
  return rounded;
}

/**
 * 收敛上下文窗口覆盖表：键必须是非空模型 id，值必须落在合法区间。
 *
 * 坏条目直接丢掉而不是保留原值：一个 `"128k"` 留在表里会让整条模型在运行时算不出预算。
 *
 * @param raw - 状态文件里的原始值。
 * @returns 干净的覆盖表；没有合法条目时返回空对象。
 */
function normalizeContextWindows(raw: unknown): Record<string, number> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    const key = id.trim();
    if (key === '') continue;
    const window = normalizeContextWindow(value);
    if (window !== undefined) out[key] = window;
  }
  return out;
}

/** 状态文件路径。 */
export function statePath(home?: string): string {
  return join(home ?? huaweicloudHome(), STATE_FILENAME);
}

/** 把任意值收敛成合法状态；未知字段被丢弃。 */
function normalize(raw: unknown): PluginState {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_STATE };
  const record = raw as Record<string, unknown>;
  const members = Array.isArray(record['enabledAccounts'])
    ? record['enabledAccounts'].filter((id): id is string => typeof id === 'string')
    : [];
  const poll = record['pollIntervalMs'];
  const selectedId = record['selectedId'];
  const disabledModels = Array.isArray(record['disabledModels'])
    ? record['disabledModels'].filter((id): id is string => typeof id === 'string' && id !== '')
    : [];
  const contextWindows = normalizeContextWindows(record['contextWindows']);
  const imageModelIds = Array.isArray(record['imageModelIds'])
    ? record['imageModelIds'].filter((id): id is string => typeof id === 'string' && id !== '')
    : undefined;
  const offModelIds = Array.isArray(record['offModelIds'])
    ? record['offModelIds'].filter((id): id is string => typeof id === 'string' && id !== '')
    : undefined;
  const imageSelectionExplicit = record['imageSelectionExplicit'] === true;
  return {
    schemaVersion: 1,
    accountPoolEnabled: record['accountPoolEnabled'] === true,
    enabledAccounts: [...new Set(members)],
    ...(typeof selectedId === 'string' && selectedId !== '' ? { selectedId } : {}),
    ...(disabledModels.length > 0 ? { disabledModels: [...new Set(disabledModels)] } : {}),
    ...(Object.keys(contextWindows).length > 0 ? { contextWindows } : {}),
    ...(imageModelIds === undefined ? {} : { imageModelIds: [...new Set(imageModelIds)] }),
    ...(imageSelectionExplicit ? { imageSelectionExplicit: true } : {}),
    ...(offModelIds === undefined ? {} : { offModelIds: [...new Set(offModelIds)] }),
    pollIntervalMs:
      typeof poll === 'number' && POLL_INTERVAL_CHOICES.includes(poll) ? poll : DEFAULT_STATE.pollIntervalMs,
    showQuota: record['showQuota'] !== false,
  };
}

/**
 * 读状态；文件不存在或坏 JSON 都返回默认值。
 *
 * @param options.home - 覆盖插件目录（测试用）。
 */
export async function readState(options: { home?: string } = {}): Promise<PluginState> {
  try {
    return normalize(JSON.parse(await readFile(statePath(options.home), 'utf8')));
  } catch {
    return { ...DEFAULT_STATE };
  }
}

/**
 * 写状态：与现状态合并后落盘，返回合并结果。
 *
 * @param patch - 要改的字段；只写这些，其余保持当前值。
 * @param options.home - 覆盖插件目录（测试用）。
 */
export async function writeState(
  patch: Partial<PluginState>,
  options: { home?: string } = {},
): Promise<PluginState> {
  const current = await readState(options);
  const next = normalize({ ...current, ...patch });
  const home = options.home ?? huaweicloudHome();
  await mkdir(home, { recursive: true, mode: 0o700 });
  const target = statePath(home);
  const temp = target + '.tmp';
  await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
  await rename(temp, target);
  return next;
}
