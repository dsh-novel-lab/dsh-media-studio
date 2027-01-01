/**
 * lib/core/state.js —— 媒体状态（本地 ComfyUI / 云端平台 / 固定风格 / 工作流）的唯一读写入口。
 *
 * 状态文件位于 `~/.dsh/dsh-media-studio/state.json`（可用 DSH_MEDIA_STUDIO_STATE 覆盖）。
 * API Key 只保存在本机状态文件内，publicState()/providerPublic() 负责脱敏；
 * 任何异常信息都不得把 Key 拼进去。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { asArray, asObject, cleanStr, uid } from "./util.js";

export const ENGINE_VERSION = 1;

export function defaultStatePath() {
  return process.env.DSH_MEDIA_STUDIO_STATE || path.join(homedir(), ".dsh", "dsh-media-studio", "state.json");
}

export function defaultState() {
  return {
    version: ENGINE_VERSION,
    styles: [],
    activeStyleId: "",
    local: {
      baseUrl: "http://127.0.0.1:8188",
      model: "",
      modelKind: "checkpoint",
      available: { checkpoints: [], unets: [], clips: [], clipTypes: [], vaes: [], loras: [] },
      params: { steps: 20, cfg: 6, sampler: "euler", scheduler: "normal", width: 1024, height: 1024 }
    },
    providers: [],
    defaults: { image: "local", video: "local" },
    workflows: []
  };
}

export function normalizeState(raw) {
  const base = defaultState();
  const s = asObject(raw);
  const localRaw = asObject(s.local);
  const st = {
    version: ENGINE_VERSION,
    styles: asArray(s.styles).filter((x) => x && typeof x === "object").map((x) => ({
      id: cleanStr(x.id) || uid("style"),
      name: cleanStr(x.name) || "未命名风格",
      prompt: typeof x.prompt === "string" ? x.prompt : "",
      negative: typeof x.negative === "string" ? x.negative : "",
      note: typeof x.note === "string" ? x.note : "",
      enabled: x.enabled !== false
    })),
    activeStyleId: typeof s.activeStyleId === "string" ? s.activeStyleId : "",
    local: {
      ...base.local,
      ...localRaw,
      available: { ...base.local.available, ...asObject(localRaw.available) },
      params: { ...base.local.params, ...asObject(localRaw.params) }
    },
    providers: asArray(s.providers).filter((x) => x && typeof x === "object").map((x) => ({
      id: cleanStr(x.id) || uid("provider"),
      name: cleanStr(x.name) || cleanStr(x.id) || "未命名平台",
      kind: x.kind === "video" ? "video" : "image",
      protocol: x.protocol === "async-task" ? "async-task" : "openai-images",
      baseUrl: typeof x.baseUrl === "string" ? x.baseUrl.replace(/\/+$/, "") : "",
      apiKey: typeof x.apiKey === "string" ? x.apiKey : "",
      model: typeof x.model === "string" ? x.model : "",
      models: asArray(x.models).filter((m) => typeof m === "string" && m.trim() !== ""),
      extra: asObject(x.extra)
    })),
    defaults: {
      image: cleanStr(asObject(s.defaults).image) || "local",
      video: cleanStr(asObject(s.defaults).video) || "local"
    },
    workflows: asArray(s.workflows).filter((x) => x && typeof x === "object").map((x) => ({
      id: cleanStr(x.id) || uid("workflow"),
      name: cleanStr(x.name) || "未命名工作流",
      kind: x.kind === "video" ? "video" : "image",
      graph: asObject(x.graph),
      note: typeof x.note === "string" ? x.note : ""
    }))
  };
  for (const p of st.providers) if (p.model && !p.models.includes(p.model)) p.models.push(p.model);
  if (st.activeStyleId && !st.styles.some((x) => x.id === st.activeStyleId)) st.activeStyleId = "";
  return st;
}

export function loadState(statePath = defaultStatePath()) {
  try {
    if (!existsSync(statePath)) return defaultState();
    return normalizeState(JSON.parse(readFileSync(statePath, "utf8")));
  } catch {
    return defaultState();
  }
}

function replaceFile(tmp, target) {
  try {
    renameSync(tmp, target);
    return;
  } catch { /* Windows / 跨卷时回退到复制后删除临时文件 */ }
  writeFileSync(target, readFileSync(tmp), { encoding: "utf8", mode: 0o600 });
  try { unlinkSync(tmp); } catch { /* ignore */ }
}

export function saveState(statePath, state) {
  const st = normalizeState(state);
  mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
  const tmp = statePath + "." + process.pid + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(st, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    replaceFile(tmp, statePath);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw error;
  }
  return st;
}

export function publicState(state) {
  const st = normalizeState(state);
  return {
    ...st,
    providers: st.providers.map((provider) => providerPublic(provider))
  };
}

function publicExtra(extra) {
  if (!extra || typeof extra !== "object" || Array.isArray(extra)) return extra;
  const copy = { ...extra };
  if (copy.headers && typeof copy.headers === "object" && !Array.isArray(copy.headers)) {
    copy.headers = Object.fromEntries(Object.keys(copy.headers).map((key) => [key, "***"]));
  }
  return copy;
}

/** 平台公开视图：去掉顶层 apiKey，并隐藏 extra.headers 中的自定义凭据值。 */
export function providerPublic(provider) {
  if (!provider || typeof provider !== "object") return provider;
  const { apiKey, ...rest } = provider;
  return { ...rest, extra: publicExtra(rest.extra), hasApiKey: !!apiKey };
}

/** 读取 → 修改 → 写入 的同步事务助手（写盘仍走 saveState 的脱敏原子路径）。 */
export function withState(statePath, mutate) {
  const st = loadState(statePath);
  const out = mutate(st);
  return saveState(statePath, out || st);
}
