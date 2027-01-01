/**
 * lib/bridge-client.js —— dsh-novel-writer.bridge.v1 只读客户端与会话级双闸门。
 *
 * 设计目标：
 * 1. 未安装 dsh-novel-writer 时静默运行于 100% 纯净媒体模式；
 * 2. 安装了 dsh-plugin-picker 且本会话未勾选写作助手时，双闸门自动关闭小说联动，
 *    避免向本地小模型注入任何小说写作上下文或技能干扰。
 */

export const NOVEL_BRIDGE_KEY = Symbol.for("dsh-novel-writer.bridge.v1");
export const NOVEL_BRIDGE_VERSION = 1;
export const PICKER_GATE_KEY = Symbol.for("dsh-plugin-picker.gate.v1");
export const PICKER_GATE_VERSION = 1;

export const MEDIA_PLUGIN_IDS = Object.freeze(["dsh-media-studio", "media-studio"]);
export const NOVEL_PLUGIN_IDS = Object.freeze(["dsh-novel-writer", "novel-writer"]);

const REQUIRED_BRIDGE_METHODS = Object.freeze([
  "getLibraryRoot",
  "listBooks",
  "listChapters",
  "resolveBookDir",
  "resolvePluginDataDir",
  "readChapter",
  "readSettings"
]);

/**
 * 读取进程内只读写作内核桥；未安装、结构不合法或版本不匹配时返回 null。
 */
export function getNovelBridge() {
  let bridge;
  try {
    bridge = globalThis[NOVEL_BRIDGE_KEY];
  } catch {
    return null;
  }
  if (!bridge || typeof bridge !== "object") return null;
  if (bridge.bridgeVersion !== NOVEL_BRIDGE_VERSION) return null;
  for (const fn of REQUIRED_BRIDGE_METHODS) {
    if (typeof bridge[fn] !== "function") return null;
  }
  return bridge;
}

/**
 * 查询 dsh-plugin-picker 会话级 gate：
 * - 未安装 picker 时返回 true（保持原行为）；
 * - 已安装但契约版本/形态异常或回调抛错时 fail-closed 返回 false。
 */
export function pickerAllowsPlugin(pluginIds, assembleContext) {
  let gate;
  try {
    gate = globalThis[PICKER_GATE_KEY];
  } catch {
    return false;
  }
  if (gate === undefined || gate === null) return true;
  if (typeof gate !== "object" || gate.version !== PICKER_GATE_VERSION || typeof gate.isPluginEnabled !== "function") {
    return false;
  }
  try {
    return gate.isPluginEnabled(pluginIds, assembleContext) === true;
  } catch {
    return false;
  }
}

/**
 * 会话级双闸门：
 * 仅在 (1) 用户未显式关闭联动、(2) bridge.v1 合法可用、(3) 本会话允许写作助手（未装 picker 或已勾选）
 * 三个条件同时成立时，才允许激活小说书库/人设/分镜联动。
 */
export function canUseNovelBridge(assembleContext, options = {}) {
  if (options && options.novelBridgeEnabled === false) return false;
  if (!getNovelBridge()) return false;
  return pickerAllowsPlugin(NOVEL_PLUGIN_IDS, assembleContext);
}

/**
 * 通过会话级双闸门后返回只读 bridge.v1 实例，否则返回 null。
 */
export function resolveNovelBridge(assembleContext, options = {}) {
  if (!canUseNovelBridge(assembleContext, options)) return null;
  return getNovelBridge();
}
