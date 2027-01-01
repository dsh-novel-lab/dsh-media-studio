/**
 * lib/core/paths.js —— 写入路径的安全边界与文件名处理。
 *
 * 纯媒体模式只允许把生成结果写入当前工作区内的目录；小说联动只允许写入
 * 只读桥为本插件分配的扩展数据目录。这里只做词法级路径校验，不跟随调用方
 * 传入的 `..` / 路径分隔符 / 绝对路径逃逸。
 */
import { existsSync } from "node:fs";
import path from "node:path";

export function isInsideDir(parentDir, targetPath) {
  const parent = path.resolve(String(parentDir));
  const target = path.resolve(String(targetPath));
  const prefix = parent.endsWith(path.sep) ? parent : parent + path.sep;
  return target === parent || target.startsWith(prefix);
}

export function assertInsideDir(parentDir, targetPath, label = "路径") {
  if (!isInsideDir(parentDir, targetPath)) {
    throw new Error(label + "越界：必须位于允许的目录内");
  }
  return path.resolve(String(targetPath));
}

/** 把一个名称收敛成单层文件名/目录名；发现路径穿越片段直接拒绝。 */
export function sanitizeSegment(value, label = "名称") {
  if (typeof value !== "string") throw new Error(label + "必须是字符串");
  const raw = value.trim();
  if (!raw) throw new Error(label + "不能为空");
  if (raw.includes("\0") || /[\\/]/.test(raw) || raw.includes("..")) {
    throw new Error(label + "包含非法路径片段");
  }
  let clean = raw.replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/u, "").trim();
  if (!clean || clean === "." || clean === "..") throw new Error(label + "非法");
  if (clean.length > 120) clean = clean.slice(0, 120);
  return clean;
}

function dateStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}`;
}

/**
 * 纯媒体生成的输出目录：显式 outputDir 时相对会话 cwd 解析并限制在 cwd 内；
 * 省略时使用 `<cwd>/<defaultSub>/<YYYYMMDD>/`。
 */
export function resolveSafeOutputDir(requested, cwd, defaultSub = "media-output") {
  const base = path.resolve(String(cwd || process.cwd()));
  let target;
  if (typeof requested === "string" && requested.trim() !== "") {
    const raw = requested.trim();
    if (raw.includes("\0")) throw new Error("outputDir 包含非法字符");
    target = path.resolve(base, raw);
    assertInsideDir(base, target, "outputDir");
    return target;
  }
  target = path.join(base, defaultSub, dateStamp());
  assertInsideDir(base, target, "outputDir");
  return target;
}

/** 在同一目录内生成不重名的文件路径（filename 只取 basename）。 */
export function uniqueFilePath(dir, filename) {
  const base = sanitizeSegment(path.basename(String(filename || "output")), "文件名");
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length) || "output";
  let target = path.join(dir, base);
  for (let i = 1; existsSync(target) && i < 100000; i += 1) {
    target = path.join(dir, `${stem}-${i}${ext}`);
  }
  return target;
}
