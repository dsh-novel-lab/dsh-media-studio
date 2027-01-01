/**
 * lib/session-gates.js —— 统一回答“这个会话能不能暴露小说联动”。
 *
 * 任何小说书库、章节、设定、配图归档或分镜能力，都必须先经过这里，再进入
 * lib/bridge-client.js 的只读桥与双闸门；本模块不保存任何会话数据。
 */
import {
  MEDIA_PLUGIN_IDS,
  canUseNovelBridge,
  pickerAllowsPlugin,
  resolveNovelBridge
} from "./bridge-client.js";

/** 默认允许自动协商；配置 novelBridgeEnabled:false（兼容 novelBridge:false）可手动关闭。 */
export function novelBridgeEnabled(config = {}) {
  return config?.novelBridgeEnabled !== false && config?.novelBridge !== false;
}

/** 本插件自身的会话开关（未安装 picker 时视为允许）。 */
export function mediaPluginAllowed(assembleContext) {
  return pickerAllowsPlugin(MEDIA_PLUGIN_IDS, assembleContext);
}

/** 小说联动是否可用：本插件开关 + 配置 + bridge.v1 + 当前会话勾选写作助手。 */
export function novelBridgeAllowed(assembleContext, config = {}) {
  if (!mediaPluginAllowed(assembleContext)) return false;
  return canUseNovelBridge(assembleContext, { novelBridgeEnabled: novelBridgeEnabled(config) });
}

/** 通过全部闸门后返回只读 bridge.v1；否则返回 null。 */
export function resolveNovelBridgeForSession(assembleContext, config = {}) {
  if (!mediaPluginAllowed(assembleContext)) return null;
  return resolveNovelBridge(assembleContext, { novelBridgeEnabled: novelBridgeEnabled(config) });
}
