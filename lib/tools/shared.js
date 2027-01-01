/**
 * lib/tools/shared.js —— 工具输出渲染的小工具。
 */

export function textBlock(text) {
  return [{ type: "text", text }];
}

export function pretty(value) {
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

export function renderGenerationSummary(value) {
  const lines = [`已生成 ${value.kind}（后端 ${value.backend}${value.providerName ? " / " + value.providerName : ""}${value.model ? " / " + value.model : ""}，风格 ${value.style?.name || "无"}，seed ${value.seed}）`];
  for (const file of value.files || []) lines.push("- " + file);
  lines.push("保存目录：" + value.outputDir);
  return textBlock(lines.join("\n"));
}
