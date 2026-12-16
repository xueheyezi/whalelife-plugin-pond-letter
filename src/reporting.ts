/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { createHash, randomBytes } from "node:crypto";

export const REPORT_SCHEMA = "whalelife.pond-letter.report.v1";
export const MAX_REPORT_LETTERS = 20;
export const MAX_REPORT_TEXT_BYTES = 256 * 1024;

export const REPORT_REASONS = [
  { id: "harassment", label: "骚扰辱骂" },
  { id: "scam", label: "广告诈骗" },
  { id: "privacy_request", label: "索取隐私" },
  { id: "impersonation", label: "冒充" },
  { id: "illegal_sexual", label: "色情违法" },
  { id: "other", label: "其他" },
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number]["id"];

const REPORT_REASON_MAP = new Map<string, string>(
  REPORT_REASONS.map((reason) => [reason.id, reason.label]),
);
const FISH_CODE_PATTERN = /^wl-[a-z0-9]{10}$/;
const FINGERPRINT_PATTERN = /^[a-f0-9]{32}$/;
const CASE_REF_PATTERN = /^PL-\d{8}-[A-F0-9]{8}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{8,512}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const LETTER_STATUSES = new Set(["received", "sent", "failed"]);

export interface ReportLetterLike {
  id: string;
  direction: "in" | "out";
  fromCode: string;
  fromName: string;
  toCode?: string;
  toName?: string;
  sentAt: string;
  receivedAt?: string;
  readAt?: string;
  body: string;
  pondName?: string;
  members?: readonly unknown[];
  status: string;
  originalSignature?: string;
  signature?: string;
  senderPublicKey?: string;
  fromEmail?: string;
  toEmail?: string;
  messageId?: string;
  error?: string;
  remark?: string;
  [field: string]: unknown;
}

export interface ReportEvidenceLetter {
  id: string;
  fromCode: string;
  fromName: string;
  sentAt: string;
  receivedAt: string | null;
  readAt: string | null;
  body: string;
  bodySha256: string;
  isPondLetter: boolean;
  originalSignature: string | null;
  signatureSha256: string | null;
  senderPublicKeyFingerprint: string | null;
}

export interface ReportBundle {
  schema: typeof REPORT_SCHEMA;
  version: 1;
  caseRef: string;
  createdAt: string;
  reason: {
    code: ReportReason;
    label: string;
  };
  reported: {
    code: string;
    name: string;
    publicKeyFingerprint: string | null;
  };
  note: string | null;
  contact: string | null;
  letters: ReportEvidenceLetter[];
}

export interface BuildReportInput {
  reported: {
    code: string;
    name: string;
    publicKey?: string;
    publicKeyFingerprint?: string;
  };
  reason: ReportReason;
  selectedLetters: readonly ReportLetterLike[];
  note?: string;
  contact?: string;
  createdAt?: string;
  caseRef?: string;
  /** Optional local values such as the reporter's email/auth code/remark to scrub from text. */
  redactValues?: readonly string[];
  /** Accepted for compatibility but never emitted into the report. */
  reporterCode?: string;
}

function cleanSingleLine(value: unknown, max: number, emptyError: string): string {
  if (typeof value !== "string") throw new Error(emptyError);
  const cleaned = value.replace(/[\r\n\t]+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!cleaned) throw new Error(emptyError);
  if (cleaned.length > max) throw new Error(`举报内容过长（最多 ${max} 个字符）`);
  return cleaned;
}

function cleanOptionalText(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error("举报附言格式不正确");
  const cleaned = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
  if (!cleaned) return null;
  if (cleaned.length > max) throw new Error(`举报附言不能超过 ${max} 个字符`);
  return cleaned;
}

function cleanBody(value: unknown): string {
  if (typeof value !== "string") throw new Error("举报信件正文格式不正确");
  const cleaned = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
  if (!cleaned) throw new Error("举报信件正文不能为空");
  if (cleaned.length > 4000) throw new Error("举报信件正文不能超过 4000 个字符");
  return cleaned;
}

function validIsoTime(value: unknown, label: string, optional = false): string | null {
  if ((value === undefined || value === null || value === "") && optional) return null;
  if (typeof value !== "string" || !value || value.length > 40 || Number.isNaN(Date.parse(value))) {
    throw new Error(`${label}无效`);
  }
  return new Date(value).toISOString();
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function redact(value: string, values: readonly string[] | undefined): string {
  let result = value;
  const unique = [...new Set((values ?? []).map((item) => item.trim()).filter((item) => item.length >= 3))]
    .sort((a, b) => b.length - a.length);
  for (const item of unique) {
    result = result.replace(new RegExp(escapeRegExp(item), "gi"), "[已脱敏]");
  }
  result = result.replace(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+/gi, "[已脱敏邮箱]");
  return result;
}

export function reportPublicKeyFingerprint(publicKey: string): string {
  if (typeof publicKey !== "string" || !publicKey || publicKey.length > 4096 || !BASE64URL_PATTERN.test(publicKey)) {
    throw new Error("被举报鱼公钥格式无效");
  }
  const raw = Buffer.from(publicKey, "base64url");
  if (raw.length < 32) throw new Error("被举报鱼公钥格式无效");
  return sha256(raw).slice(0, 32);
}

export function newReportCaseRef(now: Date = new Date()): string {
  const date = now.toISOString().slice(0, 10).replace(/-/g, "");
  return `PL-${date}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

export function recentReportableLetters<T extends ReportLetterLike>(
  letters: readonly T[],
  reportedCode: string,
  limit = 3,
): T[] {
  const count = Math.max(1, Math.min(MAX_REPORT_LETTERS, Math.floor(limit) || 3));
  const seen = new Set<string>();
  return letters
    .filter((letter) => {
      if (letter.direction !== "in" || letter.fromCode !== reportedCode) return false;
      if (typeof letter.id !== "string" || !letter.id || seen.has(letter.id)) return false;
      seen.add(letter.id);
      return true;
    })
    .sort((a, b) => {
      const left = Date.parse(a.sentAt || a.receivedAt || "");
      const right = Date.parse(b.sentAt || b.receivedAt || "");
      return (Number.isFinite(right) ? right : 0) - (Number.isFinite(left) ? left : 0);
    })
    .slice(0, count);
}

function evidenceLetterOf(
  letter: ReportLetterLike,
  redactValues: readonly string[] | undefined,
): ReportEvidenceLetter {
  if (letter.direction !== "in") throw new Error("只能举报收到的信件");
  if (typeof letter.id !== "string" || !letter.id || letter.id.length > 80 || /[\u0000-\u001f\u007f]/.test(letter.id)) {
    throw new Error("举报信件编号无效");
  }
  if (typeof letter.fromCode !== "string" || !FISH_CODE_PATTERN.test(letter.fromCode)) {
    throw new Error("举报信件发件鱼码无效");
  }
  const fromName = cleanSingleLine(letter.fromName, 40, "举报信件发件鱼名无效");
  const sentAt = validIsoTime(letter.sentAt, "举报信件发送时间")!;
  const receivedAt = validIsoTime(letter.receivedAt, "举报信件接收时间", true);
  const readAt = validIsoTime(letter.readAt, "举报信件阅读时间", true);
  const body = redact(cleanBody(letter.body), redactValues);
  const rawSignature = typeof letter.originalSignature === "string"
    ? letter.originalSignature
    : typeof letter.signature === "string"
      ? letter.signature
      : "";
  const originalSignature = rawSignature && SIGNATURE_PATTERN.test(rawSignature) ? rawSignature : null;
  let senderPublicKeyFingerprint: string | null = null;
  if (typeof letter.senderPublicKey === "string" && letter.senderPublicKey) {
    senderPublicKeyFingerprint = reportPublicKeyFingerprint(letter.senderPublicKey);
  }
  return {
    id: letter.id,
    fromCode: letter.fromCode,
    fromName,
    sentAt,
    receivedAt,
    readAt,
    body,
    bodySha256: sha256(body),
    isPondLetter: !!(letter.pondName || (letter.members && letter.members.length > 0)),
    originalSignature,
    signatureSha256: originalSignature ? sha256(originalSignature) : null,
    senderPublicKeyFingerprint,
  };
}

function validReason(value: unknown): ReportReason {
  if (typeof value !== "string" || !REPORT_REASON_MAP.has(value)) throw new Error("举报原因无效");
  return value as ReportReason;
}

function selectEvidence(
  letters: readonly ReportLetterLike[],
  reportedCode: string,
  redactValues: readonly string[] | undefined,
): ReportEvidenceLetter[] {
  const seen = new Set<string>();
  const eligible: ReportLetterLike[] = [];
  for (const letter of letters) {
    if (letter.direction !== "in" || letter.fromCode !== reportedCode) continue;
    if (seen.has(letter.id)) continue;
    seen.add(letter.id);
    eligible.push(letter);
  }
  if (eligible.length > MAX_REPORT_LETTERS) {
    throw new Error(`一次最多举报 ${MAX_REPORT_LETTERS} 封信`);
  }
  return eligible
    .sort((a, b) => {
      const left = Date.parse(a.sentAt || a.receivedAt || "");
      const right = Date.parse(b.sentAt || b.receivedAt || "");
      return (Number.isFinite(left) ? left : 0) - (Number.isFinite(right) ? right : 0) ||
        a.id.localeCompare(b.id);
    })
    .map((letter) => evidenceLetterOf(letter, redactValues));
}

export function buildReportBundle(input: BuildReportInput): ReportBundle {
  if (!input || typeof input !== "object") throw new Error("举报内容无效");
  const reason = validReason(input.reason);
  const reportedCode = cleanSingleLine(input.reported?.code, 64, "被举报鱼码无效");
  if (!FISH_CODE_PATTERN.test(reportedCode)) throw new Error("被举报鱼码无效");
  const reportedName = cleanSingleLine(input.reported?.name, 40, "被举报鱼名无效");
  const redactValues = Array.isArray(input.redactValues) ? input.redactValues : undefined;
  const rawNote = cleanOptionalText(input.note, 2000);
  const note = rawNote ? redact(rawNote, redactValues) : null;
  const contact = cleanOptionalText(input.contact, 200);
  const selected = Array.isArray(input.selectedLetters) ? [...input.selectedLetters] : [];
  const letters = selectEvidence(selected, reportedCode, redactValues);
  if (!letters.length && !(reason === "other" && note)) {
    throw new Error("请选择至少一封符合条件的来信作为举报证据，或选择“其他”并填写说明");
  }
  const createdAt = validIsoTime(input.createdAt, "举报时间", true) ?? new Date().toISOString();
  const caseRef = input.caseRef === undefined
    ? newReportCaseRef(new Date(createdAt))
    : cleanSingleLine(input.caseRef, 64, "举报编号无效");
  if (!CASE_REF_PATTERN.test(caseRef)) throw new Error("举报编号无效");

  let publicKeyFingerprint: string | null = null;
  if (input.reported.publicKeyFingerprint !== undefined && input.reported.publicKeyFingerprint !== null) {
    if (
      typeof input.reported.publicKeyFingerprint !== "string" ||
      !FINGERPRINT_PATTERN.test(input.reported.publicKeyFingerprint)
    ) {
      throw new Error("被举报鱼公钥指纹无效");
    }
    publicKeyFingerprint = input.reported.publicKeyFingerprint;
  } else if (input.reported.publicKey !== undefined) {
    publicKeyFingerprint = reportPublicKeyFingerprint(input.reported.publicKey);
  } else {
    publicKeyFingerprint = letters.find((letter) => letter.senderPublicKeyFingerprint)?.senderPublicKeyFingerprint ?? null;
  }

  return {
    schema: REPORT_SCHEMA,
    version: 1,
    caseRef,
    createdAt,
    reason: { code: reason, label: REPORT_REASON_MAP.get(reason)! },
    reported: {
      code: reportedCode,
      name: reportedName,
      publicKeyFingerprint,
    },
    note,
    contact,
    letters,
  };
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      result[key] = stableValue((value as Record<string, unknown>)[key]);
    }
    return result;
  }
  return value;
}

export function reportBundleText(bundle: ReportBundle): string {
  return JSON.stringify(stableValue(bundle), null, 2) + "\n";
}

function assertExactKeys(value: unknown, keys: readonly string[], label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label}格式无效`);
  const actual = Object.keys(value as Record<string, unknown>);
  const expected = new Set(keys);
  if (actual.length !== keys.length || actual.some((key) => !expected.has(key))) {
    throw new Error(`${label}包含无效字段`);
  }
}

function validateEvidenceLetter(value: unknown): ReportEvidenceLetter {
  assertExactKeys(
    value,
    [
      "id",
      "fromCode",
      "fromName",
      "sentAt",
      "receivedAt",
      "readAt",
      "body",
      "bodySha256",
      "isPondLetter",
      "originalSignature",
      "signatureSha256",
      "senderPublicKeyFingerprint",
    ],
    "举报信件证据",
  );
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || !raw.id || raw.id.length > 80 || /[\u0000-\u001f\u007f]/.test(raw.id)) {
    throw new Error("举报信件编号无效");
  }
  if (typeof raw.fromCode !== "string" || !FISH_CODE_PATTERN.test(raw.fromCode)) throw new Error("举报信件鱼码无效");
  const fromName = cleanSingleLine(raw.fromName, 40, "举报信件鱼名无效");
  const sentAt = validIsoTime(raw.sentAt, "举报信件发送时间")!;
  const receivedAt = validIsoTime(raw.receivedAt, "举报信件接收时间", true);
  const readAt = validIsoTime(raw.readAt, "举报信件阅读时间", true);
  const body = cleanBody(raw.body);
  if (typeof raw.bodySha256 !== "string" || raw.bodySha256 !== sha256(body)) throw new Error("举报信件正文校验值不匹配");
  if (typeof raw.isPondLetter !== "boolean") throw new Error("举报信件类型无效");
  let originalSignature: string | null = null;
  if (raw.originalSignature !== null) {
    if (typeof raw.originalSignature !== "string" || !SIGNATURE_PATTERN.test(raw.originalSignature)) {
      throw new Error("举报信件签名证据无效");
    }
    originalSignature = raw.originalSignature;
  }
  const expectedSignatureHash = originalSignature ? sha256(originalSignature) : null;
  if (raw.signatureSha256 !== expectedSignatureHash) throw new Error("举报信件签名校验值不匹配");
  let senderPublicKeyFingerprint: string | null = null;
  if (raw.senderPublicKeyFingerprint !== null) {
    if (typeof raw.senderPublicKeyFingerprint !== "string" || !FINGERPRINT_PATTERN.test(raw.senderPublicKeyFingerprint)) {
      throw new Error("举报信件公钥指纹无效");
    }
    senderPublicKeyFingerprint = raw.senderPublicKeyFingerprint;
  }
  return {
    id: raw.id,
    fromCode: raw.fromCode,
    fromName,
    sentAt,
    receivedAt,
    readAt,
    body,
    bodySha256: raw.bodySha256,
    isPondLetter: raw.isPondLetter,
    originalSignature,
    signatureSha256: expectedSignatureHash,
    senderPublicKeyFingerprint,
  };
}

export function validateReportBundleText(text: string): ReportBundle {
  if (typeof text !== "string") throw new Error("举报包必须是文字");
  if (Buffer.byteLength(text, "utf8") > MAX_REPORT_TEXT_BYTES) throw new Error("举报包内容过大");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("举报包不是有效的 JSON");
  }
  assertExactKeys(
    parsed,
    ["schema", "version", "caseRef", "createdAt", "reason", "reported", "note", "contact", "letters"],
    "举报包",
  );
  const raw = parsed as Record<string, unknown>;
  if (raw.schema !== REPORT_SCHEMA || raw.version !== 1) throw new Error("举报包版本不受支持");
  if (typeof raw.caseRef !== "string" || !CASE_REF_PATTERN.test(raw.caseRef)) throw new Error("举报编号无效");
  const createdAt = validIsoTime(raw.createdAt, "举报时间")!;
  assertExactKeys(raw.reason, ["code", "label"], "举报原因");
  const reasonObj = raw.reason as Record<string, unknown>;
  const reason = validReason(reasonObj.code);
  const expectedLabel = REPORT_REASON_MAP.get(reason)!;
  if (reasonObj.label !== expectedLabel) throw new Error("举报原因与代码不匹配");
  assertExactKeys(raw.reported, ["code", "name", "publicKeyFingerprint"], "被举报鱼信息");
  const reported = raw.reported as Record<string, unknown>;
  if (typeof reported.code !== "string" || !FISH_CODE_PATTERN.test(reported.code)) throw new Error("被举报鱼码无效");
  const reportedName = cleanSingleLine(reported.name, 40, "被举报鱼名无效");
  let publicKeyFingerprint: string | null = null;
  if (reported.publicKeyFingerprint !== null) {
    if (typeof reported.publicKeyFingerprint !== "string" || !FINGERPRINT_PATTERN.test(reported.publicKeyFingerprint)) {
      throw new Error("被举报鱼公钥指纹无效");
    }
    publicKeyFingerprint = reported.publicKeyFingerprint;
  }
  const note = cleanOptionalText(raw.note, 2000);
  const contact = cleanOptionalText(raw.contact, 200);
  if (!Array.isArray(raw.letters) || raw.letters.length > MAX_REPORT_LETTERS) {
    throw new Error(`举报证据最多 ${MAX_REPORT_LETTERS} 封`);
  }
  const letters = raw.letters.map(validateEvidenceLetter);
  if (letters.some((letter) => letter.fromCode !== reported.code)) throw new Error("举报证据中包含其他鱼的信件");
  const ids = new Set(letters.map((letter) => letter.id));
  if (ids.size !== letters.length) throw new Error("举报证据包含重复信件");
  if (!letters.length && !(reason === "other" && note)) throw new Error("举报包缺少可用证据或说明");
  return {
    schema: REPORT_SCHEMA,
    version: 1,
    caseRef: raw.caseRef,
    createdAt,
    reason: { code: reason, label: expectedLabel },
    reported: {
      code: reported.code,
      name: reportedName,
      publicKeyFingerprint,
    },
    note,
    contact,
    letters,
  };
}

export function reportEmailSubject(bundle: ReportBundle): string {
  const checked = validateReportBundleText(reportBundleText(bundle));
  return `[鱼塘来信举报] ${checked.caseRef} ${checked.reason.label}`;
}

export function reportEmailText(bundle: ReportBundle): string {
  const checked = validateReportBundleText(reportBundleText(bundle));
  return [
    "这是一份由“鱼塘来信”插件生成的举报材料。",
    "包内已移除发件/收件邮箱、本地备注、其他鱼友成员列表、未选信件和底层错误信息。",
    "正文中由举报人明确提供的附言和联系方式会原样保留；请只通过受信任的邮箱环境处理。",
    "",
    reportBundleText(checked).trimEnd(),
    "",
  ].join("\n");
}
