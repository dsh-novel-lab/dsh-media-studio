/**
 * dsh-media-studio —— DSH 插件主入口。
 *
 * 纯媒体工具（media_generate / media_style / media_config / media_workflow）始终注册；
 * 小说联动工具（media_novel / media_screenplay）只按 Agent 在双闸门通过时挂载，分镜技能
 * 也只对同一 Agent 的 skill scope 暴露，因此纯画图模式保持 0 小说上下文污染。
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
import { defaultStatePath, loadState } from "./core/state.js";
import { getActiveStyle } from "./core/styles.js";
import { mediaPluginAllowed } from "./session-gates.js";
import { createSkillProvider } from "./skills.js";
import { installNovelSessionTools } from "./novel-session-tools.js";
import { createMediaToolDefinitions } from "./tools/media.js";
import { createStyleToolDefinition } from "./tools/style.js";

export const name = "media-studio";
export const inject = ["tools", "systemPrompt"];

/** 固定风格提示词段：只包含媒体风格信息；本插件被 picker 关闭时返回空串。 */
function makeStyleSection(statePath) {
  return {
    name: "media-studio-style",
    order: 154,
    text: (assembleContext) => {
      try {
        if (!mediaPluginAllowed(assembleContext)) return "";
        const style = getActiveStyle(loadState(statePath));
        if (!style) return "";
        const lines = ["【固定风格提示词】当前激活的固定风格，生成图片/视频时会自动套用：", "正向：" + style.prompt];
        if (style.negative) lines.push("固定负面：" + style.negative);
        lines.push("生成时 media_generate 会自动套用；可用 styleId 指定其他风格或 none 跳过。");
        return lines.join("\n");
      } catch {
        return "";
      }
    }
  };
}

export function apply(ctx, config = {}) {
  const options = config && typeof config === "object" ? config : {};
  const statePath = typeof options.statePath === "string" && options.statePath.trim()
    ? options.statePath.trim()
    : defaultStatePath();

  // 纯媒体工具与固定风格（与小说联动无关）
  if (typeof ctx?.tools?.register === "function") {
    for (const definition of [...createMediaToolDefinitions(statePath), createStyleToolDefinition(statePath)]) {
      ctx.tools.register(definition);
    }
  }
  if (typeof ctx?.systemPrompt?.section === "function") {
    try { ctx.systemPrompt.section(makeStyleSection(statePath)); } catch { /* 系统提示段可选 */ }
  }

  // 技能：media-studio 始终在候选里；novel-screenplay 只有在 Agent 的 scope 上通过双闸门才出现
  let invalidateSkills = null;
  if (typeof ctx?.inject === "function") {
    try {
      ctx.inject(["skills"], (sctx) => {
        const service = sctx?.skills;
        if (!service || typeof service.registerProvider !== "function") return;
        try {
          service.registerProvider((control) => {
            invalidateSkills = () => { try { control.invalidate(); } catch { /* 插件卸载后失效 */ } };
            return createSkillProvider({ config: options });
          });
        } catch { /* skills 是可选宿主能力 */ }
      });
    } catch { /* headless / 最小宿主 */ }
  }

  // 小说联动工具按 Agent 动态挂载；纯画图 Agent 不会收到任何小说工具定义
  if (typeof ctx?.on === "function") {
    installNovelSessionTools(ctx, {
      statePath,
      config: options,
      invalidateSkills: () => { if (invalidateSkills) invalidateSkills(); }
    });
  }
}

export {
  MEDIA_PLUGIN_IDS,
  NOVEL_BRIDGE_KEY,
  NOVEL_PLUGIN_IDS,
  PICKER_GATE_KEY,
  canUseNovelBridge,
  getNovelBridge,
  pickerAllowsPlugin,
  resolveNovelBridge
};
