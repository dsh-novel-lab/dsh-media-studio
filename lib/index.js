/**
 * dsh-media-studio —— DSH 插件主入口（初始骨架）。
 *
 * 后续模块将按 ARCHITECTURE.md 分层挂载：
 * - lib/providers/* : ComfyUI 本地工作流与云端生图/生视频适配器
 * - lib/tools/*     : 媒体、固定风格与按需分镜工具
 * - client/*        : 独立侧栏前端源码（构建产物禁止手改）
 */

import {
  MEDIA_PLUGIN_IDS,
  NOVEL_BRIDGE_KEY,
  NOVEL_PLUGIN_IDS,
  PICKER_GATE_KEY,
  canUseNovelBridge,
  getNovelBridge,
  pickerAllowsPlugin,
  resolveNovelBridge
} from "./bridge-client.js";

const name = "media-studio";
const inject = ["tools", "systemPrompt"];

function apply(_ctx, _config = {}) {
  // 骨架阶段保持无副作用；工具、提示词与侧栏面板将在功能 PR 中按分层接入。
}

export {
  MEDIA_PLUGIN_IDS,
  NOVEL_BRIDGE_KEY,
  NOVEL_PLUGIN_IDS,
  PICKER_GATE_KEY,
  apply,
  canUseNovelBridge,
  getNovelBridge,
  inject,
  name,
  pickerAllowsPlugin,
  resolveNovelBridge
};
