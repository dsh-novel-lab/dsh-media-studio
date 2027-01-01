/**
 * lib/core/styles.js —— 固定风格提示词集：增删改查、激活与生成前自动套用。
 */
import { normalizeState, withState } from "./state.js";
import { uid } from "./util.js";

const clean = (v) => (typeof v === "string" ? v.trim() : "");

export function listStyles(state) {
  const st = normalizeState(state);
  return { activeStyleId: st.activeStyleId, styles: st.styles };
}

export function styleAdd(statePath, input = {}) {
  let id = "";
  const st = withState(statePath, (s) => {
    const item = {
      id: uid("style"),
      name: clean(input.name) || "未命名风格",
      prompt: String(input.prompt ?? ""),
      negative: String(input.negative ?? ""),
      note: String(input.note ?? ""),
      enabled: input.enabled !== false
    };
    if (!item.prompt.trim() && !item.negative.trim()) throw new Error("风格提示词不能为空");
    s.styles.push(item);
    id = item.id;
    if (input.activate === true) s.activeStyleId = item.id;
  });
  return st.styles.find((x) => x.id === id);
}

export function styleUpdate(statePath, id, patch = {}) {
  let found = null;
  withState(statePath, (s) => {
    const item = s.styles.find((x) => x.id === id);
    if (!item) throw new Error("找不到风格：" + id);
    if (patch.name !== undefined) item.name = clean(patch.name) || item.name;
    if (patch.prompt !== undefined) item.prompt = String(patch.prompt);
    if (patch.negative !== undefined) item.negative = String(patch.negative);
    if (patch.note !== undefined) item.note = String(patch.note);
    if (patch.enabled !== undefined) item.enabled = patch.enabled !== false;
    found = item;
  });
  return found;
}

export function styleRemove(statePath, id) {
  withState(statePath, (s) => {
    s.styles = s.styles.filter((x) => x.id !== id);
    if (s.activeStyleId === id) s.activeStyleId = "";
  });
  return { removed: id };
}

export function styleActivate(statePath, id) {
  withState(statePath, (s) => {
    if (id && !s.styles.some((x) => x.id === id)) throw new Error("找不到风格：" + id);
    s.activeStyleId = id || "";
  });
  return { activeStyleId: id || "" };
}

/** 当前会话/全局激活且启用的风格；供固定风格系统提示段读取。 */
export function getActiveStyle(state) {
  const st = normalizeState(state);
  const style = st.styles.find((x) => x.id === st.activeStyleId && x.enabled !== false);
  return style || null;
}

/** 生成前自动套用固定风格：prompt 含 {{prompt}} 则替换，否则作为前缀。 */
export function applyStyle(state, { prompt, negative, styleId } = {}) {
  const st = normalizeState(state);
  const chosenId = styleId === "none" ? "" : styleId || st.activeStyleId;
  const style = chosenId ? st.styles.find((x) => x.id === chosenId) : null;
  if (styleId && styleId !== "none" && !style) throw new Error("找不到风格：" + styleId);
  if (!style || style.enabled === false) {
    return { prompt: String(prompt ?? ""), negative: String(negative ?? ""), style: null };
  }
  const basePrompt = String(prompt ?? "");
  const outPrompt = style.prompt.includes("{{prompt}}")
    ? style.prompt.split("{{prompt}}").join(basePrompt)
    : [style.prompt.trim(), basePrompt.trim()].filter(Boolean).join(", ");
  const outNeg = [style.negative.trim(), String(negative ?? "").trim()].filter(Boolean).join(", ");
  return { prompt: outPrompt.trim(), negative: outNeg, style: { id: style.id, name: style.name } };
}
