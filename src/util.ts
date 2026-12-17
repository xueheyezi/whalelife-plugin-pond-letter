/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { randomBytes } from "node:crypto";

export function isoNow(): string {
  return new Date().toISOString();
}

export function localDayKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function localClockLabel(date: Date): string {
  if (!Number.isFinite(date.getTime())) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function randomId(prefix = ""): string {
  return prefix + randomBytes(16).toString("hex");
}

export function base64url(input: Buffer | Uint8Array | string): string {
  return Buffer.from(input).toString("base64url");
}

export function fromBase64url(input: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) throw new Error("无效的 base64url 数据");
  return Buffer.from(input, "base64url");
}

export function hasControlChars(value: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(value);
}

export function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n/g, "\n").trim().slice(0, max);
}

export function isEmail(value: string): boolean {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value) && value.length <= 254;
}

export function isQqMailbox(value: string): boolean {
  const email = value.trim().toLowerCase();
  if (!isEmail(email)) return false;
  const domain = email.slice(email.lastIndexOf("@") + 1);
  return domain === "qq.com" || domain === "foxmail.com" || domain === "vip.qq.com";
}

export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "***";
  const local = email.slice(0, at);
  const domain = email.slice(at);
  const head = local.slice(0, Math.min(2, local.length));
  return `${head}***${domain}`;
}

export function isQuietTime(now: Date, start: string, end: string): boolean {
  const parse = (value: string) => {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  };
  const a = parse(start);
  const b = parse(end);
  if (a === null || b === null || a === b) return false;
  const current = now.getHours() * 60 + now.getMinutes();
  return a < b ? current >= a && current < b : current >= a || current < b;
}
