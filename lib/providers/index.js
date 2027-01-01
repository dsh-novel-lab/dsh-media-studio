/**
 * lib/providers/index.js —— 媒体生成编排：固定风格 → 后端解析 → 本地/云端适配器。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { randomInt } from "node:crypto";
import { loadState, withState } from "../core/state.js";
import { applyStyle } from "../core/styles.js";
import { assertInsideDir, resolveSafeInputImage, resolveSafeOutputDir, sanitizeSegment } from "../core/paths.js";
import { cleanStr } from "../core/util.js";
import { assertHttpUrl } from "./shared.js";
import { localDiscovery, localGenerate, localRefresh, localStatus, localUpdate } from "./comfyui.js";
import { cloudGenerate, providerAdd, providerRemove, providerRefreshModels, providerSelectModel, providerUpdate } from "./cloud.js";

export {
  localGenerate,
  localRefresh,
  localStatus,
  localUpdate,
  providerAdd,
  providerRemove,
  providerRefreshModels,
  providerSelectModel,
  providerUpdate
};

export function setDefaultBackend(statePath, kind, target) {
  withState(statePath, (state) => {
    if (kind !== "image" && kind !== "video") throw new Error("kind 必须是 image 或 video");
    if (target !== "local" && !state.providers.some((p) => p.id === target && p.kind === kind)) {
      throw new Error("找不到对应类型的平台：" + target);
    }
    state.defaults[kind] = target;
  });
}

async function imageToDataUrl(imagePath) {
  const buffer = await readFile(imagePath);
  const lower = imagePath.toLowerCase();
  const mime = lower.endsWith(".jpg") || lower.endsWith(".jpeg") ? "image/jpeg" : lower.endsWith(".webp") ? "image/webp" : "image/png";
  return `data:${mime};base64,${buffer.toString("base64")}`;
}

/**
 * 生成图片或视频。outputRoot 是允许的输出根（纯媒体时为会话工作区；小说联动时为
 * 只读桥分配的插件扩展数据目录），outputDir 必须落在它内部。
 */
export async function generateMedia(statePath, input = {}, signal) {
  const state = loadState(statePath);
  const kind = input.kind === "video" ? "video" : "image";
  if (!cleanStr(input.prompt)) throw new Error("prompt 不能为空");
  const applied = applyStyle(state, { prompt: input.prompt, negative: input.negative, styleId: input.styleId });
  const cwd = path.resolve(String(input.cwd || process.cwd()));
  const outputRoot = path.resolve(String(input.outputRoot || cwd));
  const outputDir = input.outputDir
    ? assertInsideDir(outputRoot, path.resolve(outputRoot, String(input.outputDir)), "outputDir")
    : resolveSafeOutputDir(undefined, outputRoot, "media-output");
  const filenamePrefix = sanitizeSegment(cleanStr(input.filenamePrefix) || `media-${kind}`, "filenamePrefix");
  let target = cleanStr(input.provider) || cleanStr(state.defaults[kind]) || "local";
  let provider = null;
  if (target !== "local") {
    provider = state.providers.find((p) => p.id === target) || null;
    if (!provider && cleanStr(input.provider)) throw new Error("找不到平台：" + cleanStr(input.provider));
    if (!provider) target = "local";
  }
  if (provider && provider.kind !== kind) {
    throw new Error(`平台「${provider.name}」是 ${provider.kind} 类型，不能用于 ${kind} 生成`);
  }
  const args = {
    kind,
    prompt: applied.prompt,
    negative: applied.negative,
    seed: input.seed !== undefined && input.seed !== null ? Number(input.seed) : randomInt(0, 2 ** 48 - 1),
    width: input.width,
    height: input.height,
    steps: input.steps,
    cfg: input.cfg,
    sampler: input.sampler,
    scheduler: input.scheduler,
    duration: input.duration,
    workflowId: input.workflowId,
    outputDir,
    filenamePrefix,
    timeoutMs: input.timeoutMs,
    image: ""
  };
  if (!Number.isInteger(args.seed) || args.seed < 0) throw new Error("seed 必须是非负整数");
  if (input.image !== undefined && input.image !== null && String(input.image).trim() !== "") {
    const raw = String(input.image).trim();
    if (target !== "local" && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) && !/^[a-zA-Z]:[\\/]/.test(raw)) {
      args.image = assertHttpUrl(raw, "输入图片 URL");
    } else {
      const allowedImageRoots = outputRoot === cwd ? [cwd] : [cwd, outputRoot];
      const imagePath = resolveSafeInputImage(raw, allowedImageRoots);
      if (target !== "local") args.image = await imageToDataUrl(imagePath);
      else args.image = imagePath;
      args.imagePath = imagePath;
    }
  }
  let result;
  if (target === "local") {
    if (!state.local.model) {
      try {
        const available = await localDiscovery(state, signal);
        state.local.available = available;
        if (available.checkpoints.length) {
          const picked = available.checkpoints[0];
          state.local.model = picked;
          state.local.modelKind = "checkpoint";
          withState(statePath, (current) => {
            current.local.available = available;
            if (!current.local.model) {
              current.local.model = picked;
              current.local.modelKind = "checkpoint";
            }
          });
        }
      } catch { /* 留给 localGenerate 报告具体失败 */ }
    }
    result = await localGenerate(state, args, signal);
  } else {
    result = await cloudGenerate(provider, args, signal);
  }
  return {
    ok: true,
    kind,
    prompt: args.prompt,
    negative: args.negative,
    seed: args.seed,
    style: applied.style,
    outputDir,
    ...result
  };
}
