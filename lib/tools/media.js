/**
 * lib/tools/media.js —— 纯媒体工具：media_generate / media_config / media_workflow。
 * 这一层只暴露与小说无关的绘图、视频、后端配置与工作流管理能力。
 */
import { loadState, publicState } from "../core/state.js";
import { resolveSafeOutputDir } from "../core/paths.js";
import { workflowAdd, workflowList, workflowRemove } from "../core/workflows.js";
import {
  generateMedia,
  localRefresh,
  localStatus,
  localUpdate,
  providerAdd,
  providerRefreshModels,
  providerRemove,
  providerSelectModel,
  providerUpdate,
  setDefaultBackend
} from "../providers/index.js";
import { pretty, renderGenerationSummary } from "./shared.js";

export function createMediaToolDefinitions(statePath) {
  const generate = {
    name: "media_generate",
    description: "生成图片或视频。本地默认走 ComfyUI 的当前 checkpoint 通用文生图链路（也可用 media_workflow 指定的 API 工作流）；云端走所选平台与模型。生成前会自动套用当前激活的固定风格提示词（可用 styleId 指定其他风格，或 \"none\" 跳过）。返回保存到本地的文件绝对路径。",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["image", "video"], description: "生成类型；省略为 image。" },
        prompt: { type: "string", description: "画面/视频描述。" },
        negative: { type: "string", description: "负向提示词（可选）。" },
        provider: { type: "string", description: "平台 ID 或 local；省略用该类型的默认后端（默认 local）。" },
        workflowId: { type: "string", description: "本地 ComfyUI 自定义 API 工作流 ID（media_workflow）。" },
        styleId: { type: "string", description: "固定风格提示词集 ID；省略用当前激活风格；\"none\" 跳过风格。" },
        seed: { type: "integer", description: "随机种子；省略随机。" },
        width: { type: "integer" },
        height: { type: "integer" },
        steps: { type: "integer" },
        cfg: { type: "number" },
        sampler: { type: "string" },
        scheduler: { type: "string" },
        duration: { type: "number", description: "视频时长（秒，传给云端/工作流模板的 {{duration}}）。" },
        image: { type: "string", description: "输入图片路径（图生图/视频参考图，可选）。" },
        outputDir: { type: "string", description: "保存目录（相对工作区，且不能越出工作区）；省略为工作区 media-output/<日期>/。" },
        filenamePrefix: { type: "string" }
      },
      required: ["prompt"],
      additionalProperties: false
    },
    output: { schema: { type: "object", additionalProperties: true }, render: (_args, value) => renderGenerationSummary(value) },
    async execute(args, exec) {
      const cwd = exec?.agent?.session?.header?.cwd ?? process.cwd();
      const outputDir = resolveSafeOutputDir(args.outputDir, cwd, "media-output");
      return generateMedia(statePath, { ...args, cwd, outputRoot: cwd, outputDir }, exec?.signal);
    }
  };

  const config = {
    name: "media_config",
    description: "管理本地 ComfyUI 与云端平台配置：state 查看全部状态；local_status/local_refresh/local_save 管理本地地址、发现并切换模型、保存默认参数；provider_add/update/remove/select_model/refresh_models 管理云端平台与切换生成模型；default_set 设置 image/video 的默认后端。协议：openai-images（图片，POST /images/generations）或 async-task（提交-轮询，图片或视频）。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["state", "local_status", "local_refresh", "local_save", "provider_add", "provider_update", "provider_remove", "provider_select_model", "provider_refresh_models", "default_set"] },
        id: { type: "string", description: "平台 ID（provider_* 需要）。" },
        model: { type: "string", description: "模型 ID（local_save / provider_select_model / provider_add/update）。" },
        modelKind: { type: "string", enum: ["checkpoint", "unet"] },
        baseUrl: { type: "string" },
        apiKey: { type: "string" },
        kind: { type: "string", enum: ["image", "video"] },
        name: { type: "string" },
        protocol: { type: "string", enum: ["openai-images", "async-task"] },
        models: { type: "array", items: { type: "string" } },
        extra: { type: "object", additionalProperties: true },
        params: { type: "object", additionalProperties: true, description: "local_save 用：steps/cfg/sampler/scheduler/width/height" },
        target: { type: "string", description: "default_set 用：local 或平台 ID。" },
        provider: { type: "object", additionalProperties: true, description: "provider_add 可传完整 platform 对象。" },
        patch: { type: "object", additionalProperties: true, description: "provider_update 的改动字段；apiKey 传空字符串不会清空，清空传 clearApiKey:true。" },
        clearApiKey: { type: "boolean" }
      },
      required: ["action"],
      additionalProperties: false
    },
    output: { schema: { type: "object", additionalProperties: true }, render: (_args, value) => [{ type: "text", text: pretty(value) }] },
    async execute(args, exec) {
      const action = args.action;
      const signal = exec?.signal;
      switch (action) {
        case "state": {
          const state = loadState(statePath);
          return { state: publicState(state), status: await localStatus(state, signal) };
        }
        case "local_status": return localStatus(loadState(statePath), signal);
        case "local_refresh": return localRefresh(statePath, signal);
        case "local_save": return localUpdate(statePath, args);
        case "provider_add": return providerAdd(statePath, args.provider || args);
        case "provider_update": return providerUpdate(statePath, String(args.id || args.provider?.id || ""), args.patch || args);
        case "provider_remove": return providerRemove(statePath, String(args.id || ""));
        case "provider_select_model": return providerSelectModel(statePath, String(args.id || ""), String(args.model || ""));
        case "provider_refresh_models": return providerRefreshModels(statePath, String(args.id || ""), signal);
        case "default_set": setDefaultBackend(statePath, String(args.kind || ""), String(args.target || "")); return { ok: true };
        default: throw new Error("未知 action：" + action);
      }
    }
  };

  const workflow = {
    name: "media_workflow",
    description: "管理本地 ComfyUI 自定义 API 格式工作流（不内置任何工作流）：list/add/remove。graph 必须是 API 格式节点对象；可用占位符 {{prompt}} {{negative}} {{seed}} {{steps}} {{cfg}} {{sampler}} {{scheduler}} {{width}} {{height}} {{model}} {{duration}} {{image}} {{filenamePrefix}}。本地视频生成必须通过自定义工作流。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "add", "remove"] },
        id: { type: "string" },
        name: { type: "string" },
        kind: { type: "string", enum: ["image", "video"] },
        graph: { type: "object", additionalProperties: true, description: "ComfyUI API 格式工作流对象；也可传 JSON 字符串。" },
        note: { type: "string" }
      },
      required: ["action"],
      additionalProperties: false
    },
    output: { schema: { type: "object", additionalProperties: true }, render: (_args, value) => [{ type: "text", text: pretty(value) }] },
    async execute(args) {
      if (args.action === "list") return { workflows: workflowList(loadState(statePath)) };
      if (args.action === "add") return workflowAdd(statePath, args);
      if (args.action === "remove") return workflowRemove(statePath, String(args.id || ""));
      throw new Error("不支持的 action");
    }
  };

  return [generate, config, workflow];
}
