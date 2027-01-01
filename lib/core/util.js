/**
 * lib/core/util.js —— 零业务依赖的小工具（状态层与适配层共用）。
 */
import { randomUUID } from "node:crypto";

export function asArray(value) {
  return Array.isArray(value) ? value : [];
}

export function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function cleanStr(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function uid(prefix) {
  return prefix + "-" + randomUUID().slice(0, 8);
}
