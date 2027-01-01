/**
 * lib/core/paths.js —— 写入路径的安全边界与文件名处理。
 *
 * 纯媒体模式只允许把生成结果写入当前工作区内的目录；小说联动只允许写入
 * 只读桥为本插件分配的扩展数据目录。这里只做词法级路径校验，不跟随调用方
 * 传入的 `..` / 路径分隔符 / 绝对路径逃逸。
 */
import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

const ALLOWED_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]);

function normalizeForCompare(p) {
  const resolved = path.resolve(String(p));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function isInsideDir(parentDir, targetPath) {
  const parent = normalizeForCompare(parentDir);
  const target = normalizeForCompare(targetPath);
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

function tryRealpath(p) {
  try {
    return realpathSync.native ? realpathSync.native(p) : realpathSync(p);
  } catch {
    return path.resolve(String(p));
  }
}

/**
 * 校验输入参考图路径：
 * - 必须位于 allowedRoots 之一内部（防任意本机文件读取/上传）；
 * - 扩展名必须为常见图片格式（防读取 .json/.env/.key 等敏感文件）；
 * - 必须为存在的普通文件，且真实路径也不得通过符号链接逃出允许目录。
 */
export function resolveSafeInputImage(requested, allowedRoots = []) {
  if (typeof requested !== "string" || requested.trim() === "") {
    throw new Error("输入图片路径不能为空");
  }
  const raw = requested.trim();
  if (raw.includes("\0")) throw new Error("输入图片路径包含非法字符");
  const roots = allowedRoots
    .filter((root) => typeof root === "string" && root.trim() !== "")
    .map((root) => path.resolve(root));
  if (roots.length === 0) throw new Error("缺少允许的输入图片根目录");
  const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(roots[0], raw);
  if (!roots.some((root) => isInsideDir(root, resolved))) {
    throw new Error("输入图片路径越界：必须位于当前工作区或允许的数据目录内");
  }
  const ext = path.extname(resolved).toLowerCase();
  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    throw new Error("输入图片仅支持常见图片格式（.png/.jpg/.jpeg/.webp/.gif/.bmp）");
  }
  if (!existsSync(resolved)) throw new Error("找不到输入图片：" + resolved);
  let info;
  try { info = statSync(resolved); } catch { throw new Error("无法读取输入图片：" + resolved); }
  if (!info.isFile()) throw new Error("输入图片路径不是普通文件：" + resolved);
  const realTarget = tryRealpath(resolved);
  const realRoots = roots.map(tryRealpath);
  if (!realRoots.some((root) => isInsideDir(root, realTarget))) {
    throw new Error("输入图片真实路径越界（符号链接指向允许目录之外）");
  }
  return resolved;
}
