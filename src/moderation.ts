/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { base64url, fromBase64url, hasControlChars } from "./util.ts";

export const SANCTION_LIST_SCHEMA = "whalelife.pond.sanction-list.v1";
export const SANCTION_PUBLIC_KEY_TYPE = "ed25519";
export const MAX_SANCTION_ENTRIES = 500;
export const MAX_SANCTION_LIST_BYTES = 512 * 1024;

const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;
const FISH_CODE_PATTERN = /^wl-[a-z0-9]{10}$/;
const FINGERPRINT_PATTERN = /^[0-9a-f]{32}$/;
const CASE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

export const SANCTION_LEVELS = [
  "warning",
  "restricted",
  "temporary_ban",
  "permanent_ban",
] as const;

export const SANCTION_REASON_CODES = [
  "harassment",
  "spam_scam",
  "privacy_request",
  "impersonation",
  "illegal_sexual",
  "other",
] as const;

export type SanctionLevel = (typeof SANCTION_LEVELS)[number];
export type SanctionReasonCode = (typeof SANCTION_REASON_CODES)[number];
export type SanctionEntryStatus = "active" | "revoked";
export type SanctionEffectiveState = "active" | "expired" | "revoked";

export interface SanctionEntry {
  code: string;
  publicKeyFingerprint: string;
  level: SanctionLevel;
  reasonCode: SanctionReasonCode;
  caseId: string;
  summary: string;
  issuedAt: string;
  expiresAt?: string;
  status: SanctionEntryStatus;
  revokedAt?: string;
}

export interface SanctionListPayload {
  schema: typeof SANCTION_LIST_SCHEMA;
  version: number;
  generatedAt: string;
  entries: SanctionEntry[];
}

export interface SignedSanctionList {
  payload: SanctionListPayload;
  signature: string;
}

export interface ModerationKeyPair {
  publicKey: string;
  privateKey: string;
  fingerprint: string;
}

export interface PublicSanctionEntry extends SanctionEntry {
  effectiveStatus: SanctionEffectiveState;
}

export interface PublicSanctionSummary {
  schema: typeof SANCTION_LIST_SCHEMA;
  version: number;
  generatedAt: string;
  entries: PublicSanctionEntry[];
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function assertExactKeys(value: UnknownRecord, required: string[], optional: string[], label: string): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`${label}包含未知字段`);
  }
  for (const key of required) {
    if (!(key in value)) throw new Error(`${label}缺少字段：${key}`);
  }
}

function normalizeTime(value: unknown, label: string): string {
  if (typeof value !== "string" || !value || value.length > 40) throw new Error(`${label}无效`);
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`${label}无效`);
  return new Date(parsed).toISOString();
}

function normalizeNow(now: Date | string | number | undefined): number {
  if (now === undefined) return Date.now();
  const parsed = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (!Number.isFinite(parsed)) throw new Error("当前时间无效");
  return parsed;
}

function validateCleanText(
  value: unknown,
  label: string,
  options: { min: number; max: number; pattern?: RegExp },
): string {
  if (typeof value !== "string") throw new Error(`${label}无效`);
  const cleaned = value.trim();
  if (cleaned.length < options.min || cleaned.length > options.max) {
    throw new Error(`${label}长度应为 ${options.min} 至 ${options.max} 个字符`);
  }
  if (hasControlChars(cleaned)) throw new Error(`${label}包含控制字符`);
  if (options.pattern && !options.pattern.test(cleaned)) throw new Error(`${label}格式无效`);
  return cleaned;
}

function validateFingerprint(value: unknown): string {
  if (typeof value !== "string" || !FINGERPRINT_PATTERN.test(value)) throw new Error("公钥指纹格式无效");
  return value;
}

function validateSanctionEntry(raw: unknown, index: number): SanctionEntry {
  if (!isRecord(raw)) throw new Error(`第 ${index + 1} 条处置记录无效`);
  assertExactKeys(
    raw,
    ["code", "publicKeyFingerprint", "level", "reasonCode", "caseId", "summary", "issuedAt"],
    ["expiresAt", "status", "revokedAt"],
    `第 ${index + 1} 条处置记录`,
  );
  if (typeof raw.code !== "string" || !FISH_CODE_PATTERN.test(raw.code)) {
    throw new Error(`第 ${index + 1} 条处置记录的鱼码格式无效`);
  }
  if (typeof raw.level !== "string" || !SANCTION_LEVELS.includes(raw.level as SanctionLevel)) {
    throw new Error(`第 ${index + 1} 条处置记录的处置等级无效`);
  }
  if (
    typeof raw.reasonCode !== "string" ||
    !SANCTION_REASON_CODES.includes(raw.reasonCode as SanctionReasonCode)
  ) {
    throw new Error(`第 ${index + 1} 条处置记录的原因类别无效`);
  }
  const issuedAt = normalizeTime(raw.issuedAt, "签发时间");
  const expiresAt = raw.expiresAt === undefined ? undefined : normalizeTime(raw.expiresAt, "到期时间");
  if (expiresAt !== undefined && Date.parse(expiresAt) <= Date.parse(issuedAt)) {
    throw new Error(`第 ${index + 1} 条处置记录的到期时间必须晚于签发时间`);
  }
  const level = raw.level as SanctionLevel;
  if (level === "temporary_ban" && !expiresAt) {
    throw new Error(`第 ${index + 1} 条临时封禁必须设置到期时间`);
  }
  if (level === "permanent_ban" && expiresAt) {
    throw new Error(`第 ${index + 1} 条永久封禁不能设置到期时间`);
  }
  const status = raw.status === undefined ? "active" : raw.status;
  if (status !== "active" && status !== "revoked") {
    throw new Error(`第 ${index + 1} 条处置记录的状态无效`);
  }
  const revokedAt = raw.revokedAt === undefined ? undefined : normalizeTime(raw.revokedAt, "撤销时间");
  if (status === "revoked" && !revokedAt) throw new Error(`第 ${index + 1} 条已撤销处置缺少撤销时间`);
  if (status === "active" && revokedAt) throw new Error(`第 ${index + 1} 条处置记录状态与撤销时间不一致`);
  if (revokedAt && Date.parse(revokedAt) < Date.parse(issuedAt)) {
    throw new Error(`第 ${index + 1} 条处置记录的撤销时间不能早于签发时间`);
  }

  const entry: SanctionEntry = {
    code: raw.code,
    publicKeyFingerprint: validateFingerprint(raw.publicKeyFingerprint),
    level,
    reasonCode: raw.reasonCode as SanctionReasonCode,
    caseId: validateCleanText(raw.caseId, "公开案件编号", {
      min: 3,
      max: 40,
      pattern: CASE_ID_PATTERN,
    }),
    summary: validateCleanText(raw.summary, "处置摘要", { min: 1, max: 240 }),
    issuedAt,
    status,
  };
  if (expiresAt) entry.expiresAt = expiresAt;
  if (revokedAt) entry.revokedAt = revokedAt;
  return entry;
}

export function validateSanctionList(input: unknown): SanctionListPayload {
  if (!isRecord(input)) throw new Error("安全名单格式无效");
  assertExactKeys(input, ["schema", "version", "generatedAt", "entries"], [], "安全名单");
  if (input.schema !== SANCTION_LIST_SCHEMA) throw new Error("安全名单协议版本不受支持");
  if (
    typeof input.version !== "number" ||
    !Number.isSafeInteger(input.version) ||
    input.version < 0
  ) {
    throw new Error("安全名单版本号无效");
  }
  if (!Array.isArray(input.entries)) throw new Error("安全名单条目无效");
  if (input.entries.length > MAX_SANCTION_ENTRIES) {
    throw new Error(`安全名单最多包含 ${MAX_SANCTION_ENTRIES} 条记录`);
  }
  const entries = input.entries.map(validateSanctionEntry);
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.code)) throw new Error("安全名单包含重复鱼码");
    seen.add(entry.code);
  }
  return {
    schema: SANCTION_LIST_SCHEMA,
    version: input.version,
    generatedAt: normalizeTime(input.generatedAt, "名单生成时间"),
    entries,
  };
}

/**
 * Deterministic JSON used for signatures. Object keys and any nested object
 * keys are sorted, while arrays keep their declared order.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("签名字段包含无效数字");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined && typeof value[key] !== "function")
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new Error("签名字段包含不支持的数据类型");
}

function parsePublicKey(publicKey: string) {
  if (
    typeof publicKey !== "string" ||
    !publicKey ||
    publicKey.length > 512 ||
    !BASE64URL_PATTERN.test(publicKey)
  ) {
    throw new Error("维护者公钥格式无效");
  }
  let key;
  try {
    key = createPublicKey({ key: fromBase64url(publicKey), format: "der", type: "spki" });
  } catch {
    throw new Error("维护者公钥格式无效");
  }
  if (key.asymmetricKeyType !== SANCTION_PUBLIC_KEY_TYPE) throw new Error("维护者公钥类型无效");
  return key;
}

function parsePrivateKey(privateKey: string) {
  if (
    typeof privateKey !== "string" ||
    !privateKey ||
    privateKey.length > 1024 ||
    !BASE64URL_PATTERN.test(privateKey)
  ) {
    throw new Error("维护者私钥格式无效");
  }
  let key;
  try {
    key = createPrivateKey({ key: fromBase64url(privateKey), format: "der", type: "pkcs8" });
  } catch {
    throw new Error("维护者私钥格式无效");
  }
  if (key.asymmetricKeyType !== SANCTION_PUBLIC_KEY_TYPE) throw new Error("维护者私钥类型无效");
  return key;
}

export function fingerprintPublicKey(publicKey: string): string {
  const key = parsePublicKey(publicKey);
  const der = key.export({ format: "der", type: "spki" });
  return createHash("sha256").update(der as Buffer).digest("hex").slice(0, 32);
}

export function generateModerationKeyPair(): ModerationKeyPair {
  const pair = generateKeyPairSync("ed25519");
  const publicKey = base64url(pair.publicKey.export({ format: "der", type: "spki" }) as Buffer);
  const privateKey = base64url(pair.privateKey.export({ format: "der", type: "pkcs8" }) as Buffer);
  return {
    publicKey,
    privateKey,
    fingerprint: fingerprintPublicKey(publicKey),
  };
}

export function signSanctionList(payload: unknown, privateKey: string): SignedSanctionList {
  const clean = validateSanctionList(payload);
  const body = canonicalJson(clean);
  if (Buffer.byteLength(body, "utf8") > MAX_SANCTION_LIST_BYTES) throw new Error("安全名单内容过大");
  const key = parsePrivateKey(privateKey);
  const signature = sign(null, Buffer.from(body, "utf8"), key).toString("base64url");
  return { payload: clean, signature };
}

function parseSignedList(input: unknown): UnknownRecord {
  if (typeof input === "string") {
    if (Buffer.byteLength(input, "utf8") > MAX_SANCTION_LIST_BYTES + 4096) {
      throw new Error("安全名单内容过大");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(input);
    } catch {
      throw new Error("安全名单不是有效的 JSON");
    }
    if (!isRecord(parsed)) throw new Error("安全名单格式无效");
    return parsed;
  }
  if (!isRecord(input)) throw new Error("安全名单格式无效");
  return input;
}

export function verifySanctionList(
  input: unknown,
  trustedPublicKey: string,
  now?: Date | string | number,
): SanctionListPayload {
  const envelope = parseSignedList(input);
  assertExactKeys(envelope, ["payload", "signature"], [], "签名名单");
  if (
    typeof envelope.signature !== "string" ||
    !envelope.signature ||
    envelope.signature.length > 512 ||
    !BASE64URL_PATTERN.test(envelope.signature)
  ) {
    throw new Error("安全名单签名格式无效");
  }
  const payload = validateSanctionList(envelope.payload);
  const body = canonicalJson(payload);
  if (Buffer.byteLength(body, "utf8") > MAX_SANCTION_LIST_BYTES) throw new Error("安全名单内容过大");

  const key = parsePublicKey(trustedPublicKey);
  const valid = verify(
    null,
    Buffer.from(body, "utf8"),
    key,
    fromBase64url(envelope.signature),
  );
  if (!valid) throw new Error("安全名单签名校验失败");

  const nowMs = normalizeNow(now);
  if (Date.parse(payload.generatedAt) > nowMs + MAX_CLOCK_SKEW_MS) {
    throw new Error("安全名单生成时间晚于本机时间过多");
  }
  if (payload.entries.some((entry) => Date.parse(entry.issuedAt) > nowMs + MAX_CLOCK_SKEW_MS)) {
    throw new Error("安全名单包含异常的未来签发时间");
  }
  return payload;
}

export function sanctionState(
  entry: SanctionEntry,
  now: Date | string | number = new Date(),
): SanctionEffectiveState {
  if (entry.status === "revoked") return "revoked";
  const nowMs = normalizeNow(now);
  if (entry.expiresAt && Date.parse(entry.expiresAt) <= nowMs) return "expired";
  return "active";
}

export function isBlockingSanction(
  entry: SanctionEntry,
  now: Date | string | number = new Date(),
): boolean {
  if (sanctionState(entry, now) !== "active") return false;
  return entry.level === "temporary_ban" || entry.level === "permanent_ban";
}

export function isRestrictionSanction(
  entry: SanctionEntry,
  now: Date | string | number = new Date(),
): boolean {
  return sanctionState(entry, now) === "active" && entry.level === "restricted";
}

export function sanctionPublicSummary(
  payload: SanctionListPayload,
  now: Date | string | number = new Date(),
): PublicSanctionSummary {
  const clean = validateSanctionList(payload);
  return {
    schema: clean.schema,
    version: clean.version,
    generatedAt: clean.generatedAt,
    entries: clean.entries.map((entry) => ({
      ...entry,
      effectiveStatus: sanctionState(entry, now),
    })),
  };
}
