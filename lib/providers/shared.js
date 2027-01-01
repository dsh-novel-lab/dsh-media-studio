/**
 * lib/providers/shared.js —— 云端适配器复用的超时、URL/模板与文件下载工具。
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { sanitizeSegment, uniqueFilePath } from "../core/paths.js";
import { asObject } from "../core/util.js";

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error("操作已取消"), { name: "AbortError" }));
      return;
    }
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    const onAbort = () => {
      cleanup();
      reject(Object.assign(new Error("操作已取消"), { name: "AbortError" }));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function withTimeout(signal, ms) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

/** 仅允许 http:// 或 https:// 协议，阻断 file:// 等非法 URL 注入。 */
export function assertHttpUrl(rawUrl, label = "URL") {
  const text = String(rawUrl ?? "").trim();
  if (!text) throw new Error(label + " 不能为空");
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error(label + " 不是合法的 HTTP/HTTPS 地址");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(label + " 仅支持 http:// 或 https:// 协议");
  }
  return text;
}

export function joinUrl(base, suffix) {
  if (!suffix) return assertHttpUrl(base, "baseUrl");
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(suffix)) return assertHttpUrl(suffix, "URL");
  const safeBase = assertHttpUrl(base, "baseUrl");
  return safeBase.replace(/\/+$/, "") + "/" + String(suffix).replace(/^\/+/, "");
}

export function clip(value, max = 1200) {
  let text;
  if (typeof value === "string") text = value;
  else { try { text = JSON.stringify(value); } catch { text = String(value); } }
  if (text === undefined) text = String(value);
  return text.length > max ? text.slice(0, max) + "…" : text;
}

export function dotGet(obj, pathText) {
  if (!pathText) return obj;
  let current = obj;
  for (const segment of String(pathText).split(".").filter(Boolean)) {
    const match = segment.match(/^([^\[]+)?(?:\[(\d+)\])?$/);
    if (!match) return undefined;
    if (match[1]) current = current == null ? undefined : current[match[1]];
    if (match[2] !== undefined) current = Array.isArray(current) ? current[Number(match[2])] : undefined;
    if (current === undefined) return undefined;
  }
  return current;
}

export function substitute(value, variables) {
  if (Array.isArray(value)) return value.map((item) => substitute(item, variables));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = substitute(item, variables);
    return out;
  }
  if (typeof value === "string") {
    const exact = value.match(/^\{\{([a-zA-Z0-9_]+)\}\}$/);
    if (exact) {
      const key = exact[1];
      return Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : value;
    }
    return value.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (match, key) => (
      Object.prototype.hasOwnProperty.call(variables, key) ? String(variables[key] ?? "") : match
    ));
  }
  return value;
}

export function defaultHeaders(provider) {
  const headers = { "Content-Type": "application/json", ...asObject(provider.extra?.headers) };
  if (provider.apiKey && !Object.keys(headers).some((key) => key.toLowerCase() === "authorization")) {
    headers.Authorization = "Bearer " + provider.apiKey;
  }
  return headers;
}

function extFromContentType(contentType) {
  const type = String(contentType || "").toLowerCase();
  if (type.includes("png")) return ".png";
  if (type.includes("jpeg") || type.includes("jpg")) return ".jpg";
  if (type.includes("webp")) return ".webp";
  if (type.includes("mp4")) return ".mp4";
  if (type.includes("webm")) return ".webm";
  if (type.includes("gif")) return ".gif";
  return "";
}

export function guessExtFromUrl(url, kind) {
  try {
    const ext = path.extname(new URL(url).pathname);
    if (ext && ext.length <= 6) return ext;
  } catch { /* 非法 URL 按类型使用默认扩展名 */ }
  return kind === "video" ? ".mp4" : ".png";
}

function safePrefix(prefix, kind) {
  try { return sanitizeSegment(String(prefix || kind), "filenamePrefix"); }
  catch { return kind; }
}

/** 把云端/本地返回的 URL、data URL 或 base64 对象统一落盘为本地文件。 */
export async function downloadResult(result, kind, outputDir, prefix, index, signal, maxBytes = MAX_DOWNLOAD_BYTES) {
  let buf;
  let ext = "";
  if (typeof result === "string") {
    if (/^data:/.test(result)) {
      const match = result.match(/^data:([^;]+);base64,(.*)$/s);
      if (!match) throw new Error("无法解析 data URL 结果");
      ext = extFromContentType(match[1]) || (kind === "video" ? ".mp4" : ".png");
      buf = Buffer.from(match[2], "base64");
    } else {
      const safeUrl = assertHttpUrl(result, "下载 URL");
      const response = await fetch(safeUrl, { signal: withTimeout(signal, 180000) });
      if (!response.ok) throw new Error(`下载生成结果失败（${response.status}）`);
      const declaredLen = Number(response.headers.get("content-length"));
      if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
        throw new Error(`下载生成结果超出体积上限（${declaredLen} > ${maxBytes} 字节）`);
      }
      buf = Buffer.from(await response.arrayBuffer());
      ext = extFromContentType(response.headers.get("content-type")) || guessExtFromUrl(safeUrl, kind);
    }
  } else if (result && typeof result === "object") {
    if (result.url) return downloadResult(result.url, kind, outputDir, prefix, index, signal, maxBytes);
    if (result.b64_json || result.base64) {
      const base64 = String(result.b64_json || result.base64).replace(/^data:[^,]+,/, "");
      buf = Buffer.from(base64, "base64");
      ext = kind === "video" ? ".mp4" : ".png";
    }
  }
  if (!buf) throw new Error("无法解析生成结果：" + clip(result, 400));
  if (buf.length > maxBytes) {
    throw new Error(`生成结果体积超出上限（${buf.length} > ${maxBytes} 字节）`);
  }
  await mkdir(outputDir, { recursive: true });
  const name = safePrefix(prefix, kind) + (index > 0 ? `-${index + 1}` : "") + ext;
  const target = uniqueFilePath(outputDir, name);
  await writeFile(target, buf);
  return target;
}
