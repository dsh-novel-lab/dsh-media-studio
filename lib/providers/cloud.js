/**
 * lib/providers/cloud.js —— 云端图像/视频平台配置与两种通用协议适配器。
 *
 * 支持 `openai-images`（POST /images/generations）与 `async-task`（提交后轮询）。
 * 所有报错都会把 provider 的 API Key / 自定义 Header 值替换成 ***，不得外泄。
 */
import { loadState, providerPublic, withState } from "../core/state.js";
import { asArray, asObject, cleanStr, uid } from "../core/util.js";
import { assertHttpUrl, downloadResult, defaultHeaders, dotGet, joinUrl, substitute, withTimeout, clip, sleep } from "./shared.js";

export function providerAdd(statePath, input = {}) {
  if (input.kind !== "image" && input.kind !== "video") throw new Error("kind 必须是 image 或 video");
  if (input.protocol !== "openai-images" && input.protocol !== "async-task") {
    throw new Error("protocol 必须是 openai-images 或 async-task");
  }
  const baseUrl = cleanStr(input.baseUrl);
  if (baseUrl) assertHttpUrl(baseUrl, "baseUrl");
  let id = "";
  withState(statePath, (state) => {
    const item = {
      id: cleanStr(input.id) || uid("provider"),
      name: cleanStr(input.name) || "未命名平台",
      kind: input.kind,
      protocol: input.protocol,
      baseUrl,
      apiKey: typeof input.apiKey === "string" ? input.apiKey : "",
      model: cleanStr(input.model),
      models: asArray(input.models).filter((m) => typeof m === "string" && m.trim() !== ""),
      extra: asObject(input.extra)
    };
    if (item.model && !item.models.includes(item.model)) item.models.push(item.model);
    state.providers.push(item);
    id = item.id;
  });
  return providerPublic(loadState(statePath).providers.find((p) => p.id === id));
}

export function providerUpdate(statePath, id, patch = {}) {
  if (patch.kind !== undefined && patch.kind !== "image" && patch.kind !== "video") {
    throw new Error("kind 必须是 image 或 video");
  }
  if (patch.protocol !== undefined && patch.protocol !== "openai-images" && patch.protocol !== "async-task") {
    throw new Error("protocol 必须是 openai-images 或 async-task");
  }
  if (patch.baseUrl !== undefined && cleanStr(patch.baseUrl) !== "") {
    assertHttpUrl(cleanStr(patch.baseUrl), "baseUrl");
  }
  withState(statePath, (state) => {
    const provider = state.providers.find((p) => p.id === id);
    if (!provider) throw new Error("找不到平台：" + id);
    for (const key of ["name", "baseUrl", "model", "kind", "protocol"]) {
      if (patch[key] !== undefined) provider[key] = cleanStr(patch[key]) || provider[key];
    }
    if (patch.apiKey !== undefined && !(patch.apiKey === "" && !patch.clearApiKey)) {
      provider.apiKey = String(patch.apiKey);
    }
    if (patch.clearApiKey === true) provider.apiKey = "";
    if (Array.isArray(patch.models)) {
      provider.models = patch.models.filter((m) => typeof m === "string" && m.trim() !== "");
    }
    if (patch.extra !== undefined) provider.extra = asObject(patch.extra);
    if (patch.model && !provider.models.includes(patch.model)) provider.models.push(patch.model);
  });
  return providerPublic(loadState(statePath).providers.find((p) => p.id === id));
}

export function providerRemove(statePath, id) {
  withState(statePath, (state) => {
    state.providers = state.providers.filter((p) => p.id !== id);
    for (const kind of ["image", "video"]) if (state.defaults[kind] === id) state.defaults[kind] = "local";
  });
  return { removed: id };
}

export function providerSelectModel(statePath, id, model) {
  const selected = cleanStr(model);
  if (!selected) throw new Error("model 不能为空");
  withState(statePath, (state) => {
    const provider = state.providers.find((p) => p.id === id);
    if (!provider) throw new Error("找不到平台：" + id);
    provider.model = selected;
    if (!provider.models.includes(selected)) provider.models.push(selected);
  });
  return providerPublic(loadState(statePath).providers.find((p) => p.id === id));
}

function secretsOf(provider) {
  const values = [];
  if (typeof provider?.apiKey === "string" && provider.apiKey) values.push(provider.apiKey);
  for (const value of Object.values(asObject(provider?.extra?.headers))) {
    if (typeof value === "string" && value) values.push(value);
  }
  return [...new Set(values)].sort((a, b) => b.length - a.length);
}

function redactProviderText(provider, value) {
  let text = String(value ?? "");
  for (const secret of secretsOf(provider)) text = text.split(secret).join("***");
  return text;
}

function providerError(provider, message) {
  return new Error(redactProviderText(provider, message));
}

async function providerFetch(provider, url, init) {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    const reason = error?.name === "TimeoutError" ? "请求超时" : (error?.message ?? error);
    throw providerError(provider, "云端请求失败：" + reason);
  }
}

export async function providerRefreshModels(statePath, id, signal) {
  const state = loadState(statePath);
  const provider = state.providers.find((p) => p.id === id);
  if (!provider) throw new Error("找不到平台：" + id);
  const url = provider.extra?.modelsUrl
    ? joinUrl(provider.baseUrl, provider.extra.modelsUrl)
    : joinUrl(provider.baseUrl, "/models");
  const response = await providerFetch(provider, url, {
    headers: defaultHeaders(provider),
    signal: withTimeout(signal, 30000)
  });
  const text = await response.text();
  if (!response.ok) throw providerError(provider, `获取模型列表失败（${response.status}）：` + clip(text, 300));
  let json;
  try { json = JSON.parse(text); } catch { throw providerError(provider, `获取模型列表返回非 JSON（${response.status}）：` + clip(text, 300)); }
  const ids = [];
  for (const item of asArray(json?.data)) {
    const modelId = item?.id ?? item?.model ?? item?.name;
    if (typeof modelId === "string" && modelId) ids.push(modelId);
  }
  for (const item of asArray(json?.models)) {
    const modelId = typeof item === "string" ? item : item?.id ?? item?.name;
    if (typeof modelId === "string" && modelId) ids.push(modelId);
  }
  if (ids.length === 0) throw new Error("模型列表为空：可在面板里手动添加模型 ID");
  const saved = acrossStateWithProvider(statePath, id, (current) => {
    current.models = [...new Set([...current.models, ...ids])];
  });
  return { models: saved.models, current: saved.model };
}

/** 只改指定平台的字段，避免把网络请求期间被别的工具改写的其他状态覆盖掉。 */
function acrossStateWithProvider(statePath, id, mutate) {
  let result = null;
  withState(statePath, (state) => {
    const provider = state.providers.find((p) => p.id === id);
    if (!provider) throw new Error("找不到平台：" + id);
    mutate(provider);
    result = provider;
  });
  return providerPublic(result);
}

async function cloudOpenAiImages(provider, args, signal) {
  const url = provider.extra?.endpoint
    ? joinUrl(provider.baseUrl, provider.extra.endpoint)
    : joinUrl(provider.baseUrl, "/images/generations");
  const body = { model: provider.model, prompt: args.prompt, n: 1, ...asObject(provider.extra?.body) };
  if (args.negative && !provider.extra?.negativeField) body.prompt = `${args.prompt}\nNegative prompt: ${args.negative}`;
  else if (args.negative && provider.extra?.negativeField) body[provider.extra.negativeField] = args.negative;
  if (provider.extra?.includeSize !== false) {
    const width = args.width ?? 1024;
    const height = args.height ?? 1024;
    body.size = `${width}x${height}`;
  }
  if (args.seed !== undefined && provider.extra?.seedField) body[provider.extra.seedField] = args.seed;
  const response = await providerFetch(provider, url, {
    method: "POST",
    headers: defaultHeaders(provider),
    body: JSON.stringify(body),
    signal: withTimeout(signal, 180000)
  });
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { throw providerError(provider, `云端图片接口返回非 JSON（${response.status}）：` + clip(text, 300)); }
  if (!response.ok) throw providerError(provider, `云端图片接口错误（${response.status}）：` + clip(json?.error ?? json, 600));
  const data = Array.isArray(json?.data) ? json.data : Array.isArray(json?.images) ? json.images : [];
  const results = [];
  for (const item of data) {
    if (item?.url) results.push(item.url);
    else if (item?.b64_json) results.push({ b64_json: item.b64_json });
  }
  if (results.length === 0) throw providerError(provider, "云端图片接口没有返回图片：" + clip(json, 500));
  return results;
}

async function cloudAsyncTask(provider, args, signal) {
  const extra = asObject(provider.extra);
  const submitUrl = extra.submitUrl ? joinUrl(provider.baseUrl, extra.submitUrl) : joinUrl(provider.baseUrl, "/v1/generate");
  const variables = {
    prompt: args.prompt ?? "",
    negative: args.negative ?? "",
    model: provider.model,
    width: args.width,
    height: args.height,
    duration: args.duration,
    seed: args.seed,
    image: args.image || "",
    apiKey: provider.apiKey || ""
  };
  const headers = defaultHeaders(provider);
  let bodyTemplate = extra.submitBody;
  if (bodyTemplate === undefined) {
    bodyTemplate = {
      model: "{{model}}",
      prompt: "{{prompt}}",
      negative_prompt: "{{negative}}",
      width: "{{width}}",
      height: "{{height}}",
      duration: "{{duration}}"
    };
  }
  const bodyValue = substitute(bodyTemplate, variables);
  const response = await providerFetch(provider, submitUrl, {
    method: String(extra.submitMethod || "POST").toUpperCase(),
    headers,
    body: typeof bodyValue === "string" ? bodyValue : JSON.stringify(bodyValue),
    signal: withTimeout(signal, 60000)
  });
  const submitText = await response.text();
  let submitted;
  try { submitted = JSON.parse(submitText); } catch { throw providerError(provider, `云端提交接口返回非 JSON（${response.status}）：` + clip(submitText, 300)); }
  if (!response.ok) throw providerError(provider, `云端提交失败（${response.status}）：` + clip(submitted?.error ?? submitted, 600));
  const taskId = (() => { const value = dotGet(submitted, extra.taskIdPath || "id"); return value == null ? "" : String(value); })();
  if (!taskId) throw providerError(provider, "云端响应里没有找到任务 ID：" + clip(submitted, 400));
  const pollUrl = extra.pollUrl
    ? joinUrl(provider.baseUrl, extra.pollUrl.replace(/\{\{taskId\}\}/g, encodeURIComponent(taskId)).replace(/\{\{id\}\}/g, encodeURIComponent(taskId)))
    : joinUrl(provider.baseUrl, "/v1/tasks/" + encodeURIComponent(taskId));
  const successValues = asArray(extra.successValues).map(String);
  const failValues = asArray(extra.failValues).map(String);
  const successSet = new Set((successValues.length ? successValues : ["succeeded", "success", "completed", "done", "finished"]).map((s) => s.toLowerCase()));
  const failSet = new Set((failValues.length ? failValues : ["failed", "error", "canceled", "cancelled"]).map((s) => s.toLowerCase()));
  const timeoutMs = (Number(extra.timeoutSeconds) > 0 ? Number(extra.timeoutSeconds) : 600) * 1000;
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    await sleep(Math.max(1000, Number(extra.pollIntervalMs) || 4000), signal);
    const pollResponse = await providerFetch(provider, pollUrl, {
      method: String(extra.pollMethod || "GET").toUpperCase(),
      headers: defaultHeaders(provider),
      signal: withTimeout(signal, 30000)
    });
    const pollText = await pollResponse.text();
    let polled;
    try { polled = JSON.parse(pollText); } catch {
      if (!pollResponse.ok) throw providerError(provider, `云端查询失败（${pollResponse.status}）：` + clip(pollText, 300));
      continue;
    }
    if (!pollResponse.ok) throw providerError(provider, `云端查询失败（${pollResponse.status}）：` + clip(polled?.error ?? polled, 500));
    last = polled;
    const status = String(dotGet(polled, extra.statusPath || "status") ?? "").toLowerCase();
    if (failSet.has(status)) throw providerError(provider, `云端任务失败（${status}）：` + clip(polled?.error ?? polled, 500));
    if ((status && successSet.has(status)) || !extra.statusPath) {
      const resultPath = extra.resultPath || "data";
      const raw = dotGet(polled, resultPath);
      const value = raw !== undefined ? raw : polled;
      const list = Array.isArray(value) ? value : [value];
      const results = [];
      for (const item of list) {
        if (typeof item === "string") results.push(item);
        else if (item && typeof item === "object") {
          if (typeof item.url === "string") results.push(item.url);
          else if (typeof item.b64_json === "string") results.push({ b64_json: item.b64_json });
          else if (typeof item.video_url === "string") results.push(item.video_url);
          else if (typeof item.image_url === "string") results.push(item.image_url);
        }
      }
      if (results.length) return results;
      if (status && successSet.has(status)) throw providerError(provider, "任务成功但未按 resultPath 找到结果：" + clip(polled, 500));
    }
  }
  throw providerError(provider, "云端任务等待超时；最后状态：" + clip(last, 400));
}

export async function cloudGenerate(provider, args, signal) {
  if (args.kind !== provider.kind) {
    throw new Error(`平台「${provider.name}」是 ${provider.kind} 类型，不能用于 ${args.kind} 生成`);
  }
  if (!provider.model) throw new Error(`平台「${provider.name}」尚未选择模型；请先切换模型。`);
  let results;
  if (provider.protocol === "openai-images") {
    if (provider.kind !== "image") throw new Error("openai-images 协议仅支持 image；视频请使用 async-task 协议。");
    results = await cloudOpenAiImages(provider, args, signal);
  } else if (provider.protocol === "async-task") {
    results = await cloudAsyncTask(provider, args, signal);
  } else {
    throw new Error("不支持的云端协议：" + provider.protocol);
  }
  const files = [];
  for (let i = 0; i < results.length; i += 1) {
    try {
      files.push(await downloadResult(results[i], args.kind, args.outputDir, args.filenamePrefix || "output", i, signal));
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw providerError(provider, "下载生成结果失败：" + String(error?.message ?? error));
    }
  }
  return {
    backend: "cloud",
    provider: provider.id,
    providerName: provider.name,
    model: provider.model,
    protocol: provider.protocol,
    taskId: null,
    files
  };
}
