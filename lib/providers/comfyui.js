/**
 * lib/providers/comfyui.js —— 本地 ComfyUI 适配器（状态检查、模型发现、通用文生图与自定义 API 工作流）。
 * 不内置任何工作流、提示词预设或模型参数预设。
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { loadState, withState } from "../core/state.js";
import { asArray, asObject, cleanStr } from "../core/util.js";
import { uniqueFilePath } from "../core/paths.js";
import { assertHttpUrl, substitute, withTimeout, clip, sleep } from "./shared.js";

function localBase(state) {
  return assertHttpUrl(state.local?.baseUrl || "http://127.0.0.1:8188", "local.baseUrl").replace(/\/+$/, "");
}

export async function localStatus(state, signal) {
  try {
    const response = await fetch(localBase(state) + "/system_stats", { signal: withTimeout(signal, 5000) });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const json = await response.json();
    return {
      online: true,
      baseUrl: localBase(state),
      comfyuiVersion: json?.system?.comfyui_version ?? null,
      devices: json?.devices ?? []
    };
  } catch (error) {
    return { online: false, baseUrl: localBase(state), error: String(error?.message ?? error) };
  }
}

async function nodeChoices(base, node, signal) {
  try {
    const response = await fetch(base + "/object_info/" + encodeURIComponent(node), { signal: withTimeout(signal, 15000) });
    if (!response.ok) return [];
    const json = await response.json();
    const spec = json?.[node]?.input?.required || {};
    const out = {};
    for (const [key, value] of Object.entries(spec)) out[key] = Array.isArray(value) && Array.isArray(value[0]) ? value[0] : [];
    return out;
  } catch {
    return {};
  }
}

export async function localDiscovery(state, signal) {
  const base = localBase(state);
  const [checkpoint, unet, clipNode, vae, lora] = await Promise.all([
    nodeChoices(base, "CheckpointLoaderSimple", signal),
    nodeChoices(base, "UNETLoader", signal),
    nodeChoices(base, "CLIPLoader", signal),
    nodeChoices(base, "VAELoader", signal),
    nodeChoices(base, "LoraLoader", signal)
  ]);
  return {
    checkpoints: asArray(checkpoint.ckpt_name).map(String),
    unets: asArray(unet.unet_name).map(String),
    clips: asArray(clipNode.clip_name).map(String),
    clipTypes: asArray(clipNode.type).map(String),
    vaes: asArray(vae.vae_name).map(String),
    loras: asArray(lora.lora_name).map(String)
  };
}

export async function localRefresh(statePath, signal) {
  const snapshot = loadState(statePath);
  const status = await localStatus(snapshot, signal);
  if (!status.online) throw new Error("本地 ComfyUI 不可达：" + status.error);
  const available = await localDiscovery(snapshot, signal);
  // 局部合并写盘，避免网络请求期间被其他操作修改的 styles/providers 被旧快照覆盖
  withState(statePath, (current) => {
    current.local.available = available;
  });
  return { status, available };
}

export function localUpdate(statePath, patch = {}) {
  if (patch.baseUrl !== undefined && cleanStr(patch.baseUrl) !== "") {
    assertHttpUrl(cleanStr(patch.baseUrl), "local.baseUrl");
  }
  withState(statePath, (state) => {
    if (patch.baseUrl !== undefined) state.local.baseUrl = cleanStr(patch.baseUrl) || state.local.baseUrl;
    if (patch.model !== undefined) {
      state.local.model = cleanStr(patch.model);
      if (patch.modelKind === "unet" || patch.modelKind === "checkpoint") state.local.modelKind = patch.modelKind;
      else if (state.local.available?.checkpoints?.includes(state.local.model)) state.local.modelKind = "checkpoint";
    }
    if (patch.modelKind === "checkpoint" || patch.modelKind === "unet") state.local.modelKind = patch.modelKind;
    if (patch.params && typeof patch.params === "object") {
      for (const key of ["steps", "cfg", "sampler", "scheduler", "width", "height"]) {
        if (patch.params[key] !== undefined) state.local.params[key] = patch.params[key];
      }
    }
  });
  return loadState(statePath).local;
}

async function uploadImage(state, imagePath, signal) {
  const buffer = await readFile(imagePath);
  const ext = imagePath.toLowerCase().endsWith(".jpg") || imagePath.toLowerCase().endsWith(".jpeg")
    ? ".jpg"
    : imagePath.toLowerCase().endsWith(".webp") ? ".webp" : ".png";
  const type = ext === ".jpg" ? "image/jpeg" : ext === ".webp" ? "image/webp" : "image/png";
  const form = new FormData();
  form.append("image", new Blob([buffer], { type }), "upload" + ext);
  const response = await fetch(localBase(state) + "/upload/image", {
    method: "POST",
    body: form,
    signal: withTimeout(signal, 60000)
  });
  if (!response.ok) throw new Error(`上传图片到 ComfyUI 失败（${response.status}）`);
  const json = await response.json();
  return json.subfolder ? `${json.subfolder}/${json.name}` : json.name;
}

function autoCheckpointGraph(state, { prompt, negative, seed, width, height, steps, cfg, sampler, scheduler, prefix }) {
  const model = state.local.model;
  if (!model) throw new Error("本地未选择模型：请先刷新并选择 checkpoint。");
  if (state.local.modelKind === "unet") {
    throw new Error("当前选中的是 UNET 模型；请切换到 checkpoint，或使用自定义 API 工作流（media_workflow）。");
  }
  const params = state.local.params;
  return {
    "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: model } },
    "2": { class_type: "CLIPSetLastLayer", inputs: { stop_at_clip_layer: -2, clip: ["1", 1] } },
    "3": { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["2", 0] } },
    "4": { class_type: "CLIPTextEncode", inputs: { text: negative || "", clip: ["2", 0] } },
    "5": { class_type: "EmptyLatentImage", inputs: { width: Number(width ?? params.width ?? 1024), height: Number(height ?? params.height ?? 1024), batch_size: 1 } },
    "6": { class_type: "KSampler", inputs: { seed, steps: Number(steps ?? params.steps ?? 20), cfg: Number(cfg ?? params.cfg ?? 6), sampler_name: String(sampler ?? params.sampler ?? "euler"), scheduler: String(scheduler ?? params.scheduler ?? "normal"), denoise: 1.0, model: ["1", 0], positive: ["3", 0], negative: ["4", 0], latent_image: ["5", 0] } },
    "7": { class_type: "VAEDecode", inputs: { samples: ["6", 0], vae: ["1", 2] } },
    "8": { class_type: "SaveImage", inputs: { filename_prefix: prefix, images: ["7", 0] } }
  };
}

async function comfySubmit(state, graph, signal, timeoutMs = 300000) {
  const base = localBase(state);
  const response = await fetch(base + "/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ prompt: graph, client_id: randomUUID() }),
    signal: withTimeout(signal, 30000)
  });
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`ComfyUI /prompt 返回非 JSON（${response.status}）：${text.slice(0, 400)}`); }
  const nodeErrors = json?.node_errors;
  const hasNodeErrors = nodeErrors && typeof nodeErrors === "object" && Object.keys(nodeErrors).length > 0;
  if (!response.ok || json?.error || hasNodeErrors) {
    throw new Error("ComfyUI 拒绝了工作流：" + clip({ error: json?.error, node_errors: nodeErrors }, 1200));
  }
  const promptId = json?.prompt_id;
  if (!promptId) throw new Error("ComfyUI 未返回 prompt_id；无法获取结果");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(1500, signal);
    let history;
    try {
      const poll = await fetch(base + "/history/" + encodeURIComponent(promptId), { signal: withTimeout(signal, 10000) });
      if (!poll.ok) continue;
      history = await poll.json();
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      continue;
    }
    const entry = history?.[promptId];
    if (!entry) continue;
    if (entry.status?.status_str === "error") {
      let message = "ComfyUI 执行失败";
      for (const item of entry.status?.messages || []) {
        if (Array.isArray(item) && item[0] === "execution_error") {
          message += `（节点 ${item[1]?.node_id ?? "?"}/${item[1]?.node_type ?? "?"}：${item[1]?.exception_message ?? "?"}）`;
        }
      }
      throw new Error(message);
    }
    const outputs = entry.outputs || {};
    const items = [];
    for (const [nodeId, output] of Object.entries(outputs)) {
      for (const [key, list] of Object.entries(asObject(output))) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (item && typeof item === "object" && typeof item.filename === "string") {
            items.push({ nodeId, key, filename: item.filename, subfolder: item.subfolder || "", type: item.type || "output" });
          }
        }
      }
    }
    if (items.length === 0) throw new Error("ComfyUI 返回成功但没有输出文件；请确认工作流包含保存节点。");
    return { promptId, items };
  }
  throw new Error(`等待 ComfyUI 超时（${Math.round(timeoutMs / 1000)} 秒）`);
}

async function downloadComfyItems(state, items, outputDir, prefix, signal) {
  const base = localBase(state);
  const files = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const query = `filename=${encodeURIComponent(item.filename)}&subfolder=${encodeURIComponent(item.subfolder)}&type=${encodeURIComponent(item.type)}`;
    const response = await fetch(base + "/view?" + query, { signal: withTimeout(signal, 180000) });
    if (!response.ok) throw new Error(`下载 ComfyUI 输出失败（${response.status}）：${item.filename}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    const ext = path.extname(item.filename) || ".png";
    const name = (prefix || "output") + (i > 0 ? `-${i + 1}` : "") + ext;
    const target = uniqueFilePath(outputDir, name);
    await mkdir(outputDir, { recursive: true });
    await writeFile(target, buffer);
    files.push(target);
  }
  return files;
}

export async function localGenerate(state, args, signal) {
  const wf = args.workflowId ? state.workflows.find((item) => item.id === args.workflowId) : null;
  if (args.workflowId && !wf) throw new Error("找不到本地工作流：" + args.workflowId);
  let graph;
  let workflowName = "";
  if (wf) {
    workflowName = wf.name;
    let imageRef = "";
    if (args.image) imageRef = await uploadImage(state, args.image, signal);
    const variables = {
      prompt: args.prompt ?? "",
      negative: args.negative ?? "",
      seed: args.seed,
      width: args.width,
      height: args.height,
      steps: args.steps,
      cfg: args.cfg,
      sampler: args.sampler,
      scheduler: args.scheduler,
      model: state.local.model || "",
      duration: args.duration,
      image: imageRef,
      filenamePrefix: args.filenamePrefix || "media-studio"
    };
    graph = substitute(wf.graph, variables);
  } else {
    if (args.kind === "video") {
      throw new Error("本地视频生成需要先在 media_workflow 里添加 API 格式工作流（含 {{prompt}} 等占位符）。");
    }
    if (!state.local.model) {
      const available = await localDiscovery(state, signal);
      state.local.available = available;
      if (available.checkpoints.length) {
        state.local.model = available.checkpoints[0];
        state.local.modelKind = "checkpoint";
      } else {
        throw new Error("本地没有可用 checkpoint；请先刷新并选择模型。");
      }
    }
    graph = autoCheckpointGraph(state, {
      prompt: args.prompt,
      negative: args.negative,
      seed: args.seed,
      width: args.width,
      height: args.height,
      steps: args.steps,
      cfg: args.cfg,
      sampler: args.sampler,
      scheduler: args.scheduler,
      prefix: args.filenamePrefix || "media-studio"
    });
  }
  const submitted = await comfySubmit(state, graph, signal, args.timeoutMs || 300000);
  const files = await downloadComfyItems(state, submitted.items, args.outputDir, args.filenamePrefix || "output", signal);
  return {
    backend: "local",
    provider: "local",
    workflow: workflowName || "auto",
    promptId: submitted.promptId,
    files
  };
}
