/**
 * lib/tools/style.js —— media_style 工具：固定风格提示词集管理。
 */
import { styleActivate, styleAdd, styleRemove, styleUpdate, listStyles } from "../core/styles.js";
import { loadState } from "../core/state.js";
import { pretty } from "./shared.js";

export function createStyleToolDefinition(statePath) {
  return {
    name: "media_style",
    description: "管理固定风格提示词集（类似词表）：list 列出；add/update/delete 增删改；use 设置当前激活风格（空字符串/\"none\" 取消）。激活后 media_generate 会自动把它套在每个 prompt 上。style.prompt 可包含 {{prompt}} 占位符决定拼接位置；不含时作为前缀。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "add", "update", "delete", "use"] },
        id: { type: "string", description: "风格 ID（update/delete/use 用）或 use 传空字符串取消激活。" },
        name: { type: "string" },
        prompt: { type: "string", description: "固定风格正向提示词；可含 {{prompt}}。" },
        negative: { type: "string" },
        note: { type: "string" },
        enabled: { type: "boolean" },
        activate: { type: "boolean", description: "add 时是否立即激活。" }
      },
      required: ["action"],
      additionalProperties: false
    },
    output: { schema: { type: "object", additionalProperties: true }, render: (_args, value) => [{ type: "text", text: pretty(value) }] },
    async execute(args) {
      const action = args.action;
      if (action === "list") {
        return { ...listStyles(loadState(statePath)), usage: "media_generate 会自动套用激活的风格；可用 styleId 指定其他风格或 none。" };
      }
      if (action === "add") return styleAdd(statePath, args);
      if (action === "update") return styleUpdate(statePath, String(args.id || ""), args);
      if (action === "delete") return styleRemove(statePath, String(args.id || ""));
      if (action === "use") return styleActivate(statePath, args.id === "none" ? "" : String(args.id || ""));
      throw new Error("不支持的 action");
    }
  };
}
