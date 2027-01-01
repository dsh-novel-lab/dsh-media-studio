/**
 * lib/tools/novel-shared.js —— 小说联动工具共用的桥接与插件数据目录助手。
 * 路径一律来自只读桥的 resolvePluginDataDir()，本插件不猜测书库内部目录结构。
 */
import path from "node:path";
import { assertInsideDir, sanitizeSegment } from "../core/paths.js";
import { resolveNovelBridgeForSession } from "../session-gates.js";

export const PLUGIN_NAMESPACE = "media-studio";

/** 进入 bridge.v1 与双闸门；未开启时抛出清晰错误（工具正常情况下也不会出现在纯画图会话里）。 */
export function requireNovelBridge(agent, config) {
  const bridge = resolveNovelBridgeForSession({ agent }, config);
  if (!bridge) {
    throw new Error("当前会话未开启小说联动：需要同时启用写作助手与本插件的会话开关，并确认已安装 dsh-novel-writer（bridge.v1）且未关闭小说联动配置。");
  }
  return bridge;
}

/** 只读桥分配的插件扩展数据根目录，并再次确认落在书库根内。 */
export function pluginNamespaceRoot(bridge) {
  const libraryRoot = path.resolve(String(bridge.getLibraryRoot()));
  const raw = bridge.resolvePluginDataDir(PLUGIN_NAMESPACE);
  if (typeof raw !== "string" || raw.trim() === "") throw new Error("只读桥返回的插件数据目录不可用");
  const root = path.resolve(raw);
  assertInsideDir(libraryRoot, root, "插件扩展数据目录");
  return root;
}

/** 某本书对应的插件扩展数据目录（仅此目录允许本插件按书归档内容）。 */
export function pluginBookDir(bridge, book) {
  const namespaceRoot = pluginNamespaceRoot(bridge);
  const raw = bridge.resolvePluginDataDir(PLUGIN_NAMESPACE, book);
  if (typeof raw !== "string" || raw.trim() === "") throw new Error("只读桥返回的书籍扩展目录不可用");
  const bookDir = path.resolve(raw);
  assertInsideDir(namespaceRoot, bookDir, "书籍扩展数据目录");
  return bookDir;
}

export function safePathSegment(value, label) {
  return sanitizeSegment(String(value ?? ""), label);
}
