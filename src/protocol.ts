/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { createHash } from "node:crypto";
import { FISH_CODE_PATTERN, isValidPublicKey, normalizeEmail, signText, validateFriendName, validateFishCode, verifyText } from "./identity.ts";
import { tryValidateAvatar, validateAvatar } from "./avatar.ts";
import type { LetterKind, PondMember } from "./types.ts";
import { base64url, fromBase64url, hasControlChars, isEmail } from "./util.ts";

export const POND_HEADER = "X-WhaleLife-Pond";
export const KIND_HEADER = "X-WhaleLife-Kind";
export const META_HEADER = "X-WhaleLife-Meta";
export const SIG_HEADER = "X-WhaleLife-Sig";
export const ID_HEADER = "X-WhaleLife-Letter-Id";
export const REPLY_HEADER = "X-WhaleLife-Reply-To";
export const AVATAR_HEADER = "X-WhaleLife-Avatar";
export const AVATAR_SIG_HEADER = "X-WhaleLife-Avatar-Sig";
export const SUBJECT_PREFIX = "[鱼塘来信] ";

export const MAX_SUBJECT_LENGTH = 120;
export const MAX_BODY_LENGTH = 4000;
export const MAX_MEMBERS = 20;

const LETTER_KINDS: readonly LetterKind[] = ["letter", "friend-request", "friend-accept", "avatar-update"];
// Only these kinds may carry an avatar header; a plain letter or pond letter never does.
const AVATAR_KINDS: readonly LetterKind[] = ["friend-request", "friend-accept", "avatar-update"];
const LETTER_ID_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/;
const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/;

export interface LetterMeta {
  v: 1;
  kind: LetterKind;
  letterId: string;
  fromCode: string;
  fromName: string;
  fromEmail: string;
  toEmail: string;
  toCode?: string;
  toName?: string;
  replyTo?: string;
  pondId?: string;
  pondName?: string;
  members?: PondMember[];
  sentAt: string;
  publicKey?: string;
}

export interface ParsedLetter {
  meta: LetterMeta;
  subject: string;
  body: string;
  signature: string;
  fromEmail: string;
  toEmail: string;
  /** Canonical "mime:base64" avatar carried by friend-request / friend-accept / avatar-update, if valid. */
  avatar?: string;
  avatarSignature?: string;
}

export function extractHeader(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue;
    if (Array.isArray(value)) {
      const first = value.find(item => typeof item === "string" && item.trim());
      return first?.trim();
    }
    if (typeof value === "string") return value.trim() || undefined;
  }
  return undefined;
}

export function validateSubject(
  value: unknown,
  max = MAX_SUBJECT_LENGTH,
  options: { allowEmpty?: boolean } = {},
): string {
  if (typeof value !== "string") throw new Error("信件主题无效");
  const cleaned = value.replace(/[\r\n]+/g, " ").trim();
  if (!cleaned && !options.allowEmpty) throw new Error("信件主题不能为空");
  if (cleaned.length > max) throw new Error(`信件主题不能超过 ${max} 个字符`);
  if (hasControlChars(cleaned)) throw new Error("信件主题不能包含控制字符");
  return cleaned;
}

export function validateLetterSubject(value: unknown, max = MAX_SUBJECT_LENGTH): string {
  return validateSubject(value, max, { allowEmpty: true });
}

export function validateBody(value: unknown, max = MAX_BODY_LENGTH): string {
  if (typeof value !== "string") throw new Error("信件正文无效");
  const cleaned = value.replace(/\r\n?/g, "\n").trim();
  if (!cleaned) throw new Error("信件正文不能为空");
  if (cleaned.length > max) throw new Error(`信件正文不能超过 ${max} 个字符`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(cleaned)) throw new Error("信件正文包含不允许的控制字符");
  return cleaned;
}

export function stripSubjectPrefix(subject: string): string {
  const trimmed = subject.trim();
  if (trimmed === SUBJECT_PREFIX.trimEnd()) return "";
  return trimmed.startsWith(SUBJECT_PREFIX) ? trimmed.slice(SUBJECT_PREFIX.length).trim() : trimmed;
}

export function normalizeSubject(subject: unknown): string {
  if (typeof subject !== "string") throw new Error("信件主题无效");
  const stripped = stripSubjectPrefix(subject.replace(/[\r\n]+/g, " "));
  const clean = validateLetterSubject(stripped, MAX_SUBJECT_LENGTH);
  return clean ? SUBJECT_PREFIX + clean : SUBJECT_PREFIX.trimEnd();
}

function validateOptionalName(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  return validateFriendName(value);
}

function validateOptionalId(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !SAFE_ID_PATTERN.test(value)) throw new Error(`${label}无效`);
  return value;
}

function validateMembers(value: unknown): PondMember[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new Error("鱼塘成员列表无效");
  if (value.length > MAX_MEMBERS) throw new Error(`鱼塘成员不能超过 ${MAX_MEMBERS} 个`);
  const members: PondMember[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("鱼塘成员无效");
    const raw = item as Record<string, unknown>;
    const code = validateFishCode(raw.code);
    if (seen.has(code)) throw new Error("鱼塘成员重复");
    seen.add(code);
    members.push({ code, name: validateFriendName(raw.name) });
  }
  return members.length ? members : undefined;
}

export function validateMeta(input: unknown): LetterMeta {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("信件元数据无效");
  const raw = input as Record<string, unknown>;
  if (raw.v !== 1) throw new Error("信件元数据版本不受支持");
  if (typeof raw.kind !== "string" || !LETTER_KINDS.includes(raw.kind as LetterKind)) throw new Error("信件类型无效");
  const kind = raw.kind as LetterKind;
  if (typeof raw.letterId !== "string" || !LETTER_ID_PATTERN.test(raw.letterId)) throw new Error("信件编号无效");
  const fromCode = validateFishCode(raw.fromCode);
  const fromName = validateFriendName(raw.fromName);
  if (typeof raw.fromEmail !== "string" || !isEmail(raw.fromEmail.trim())) throw new Error("发件邮箱无效");
  if (typeof raw.toEmail !== "string" || !isEmail(raw.toEmail.trim())) throw new Error("收件邮箱无效");
  const toCode = raw.toCode === undefined || raw.toCode === null || raw.toCode === "" ? undefined : validateFishCode(raw.toCode);
  const toName = validateOptionalName(raw.toName);
  const replyTo = validateOptionalId(raw.replyTo, "回复编号");
  const pondId = validateOptionalId(raw.pondId, "鱼塘编号");
  let pondName: string | undefined;
  if (raw.pondName !== undefined && raw.pondName !== null && raw.pondName !== "") {
    if (typeof raw.pondName !== "string") throw new Error("鱼塘名称无效");
    pondName = raw.pondName.trim();
    if (!pondName || pondName.length > 60 || hasControlChars(pondName)) throw new Error("鱼塘名称无效");
  }
  const members = validateMembers(raw.members);
  if (typeof raw.sentAt !== "string" || !raw.sentAt || raw.sentAt.length > 40 || Number.isNaN(Date.parse(raw.sentAt))) {
    throw new Error("信件时间无效");
  }
  let publicKey: string | undefined;
  if (raw.publicKey !== undefined && raw.publicKey !== null && raw.publicKey !== "") {
    if (typeof raw.publicKey !== "string" || !isValidPublicKey(raw.publicKey)) throw new Error("公钥无效");
    publicKey = raw.publicKey;
  }
  if (kind !== "letter" && !publicKey) throw new Error("好友信件缺少公钥");
  const meta: LetterMeta = {
    v: 1,
    kind,
    letterId: raw.letterId,
    fromCode,
    fromName,
    fromEmail: normalizeEmail(raw.fromEmail),
    toEmail: normalizeEmail(raw.toEmail),
    sentAt: raw.sentAt,
  };
  if (toCode) meta.toCode = toCode;
  if (toName) meta.toName = toName;
  if (replyTo) meta.replyTo = replyTo;
  if (pondId) meta.pondId = pondId;
  if (pondName) meta.pondName = pondName;
  if (members) meta.members = members;
  if (publicKey) meta.publicKey = publicKey;
  return meta;
}

export function encodeMeta(meta: LetterMeta): string {
  const clean = validateMeta(meta);
  return base64url(JSON.stringify(clean));
}

export function decodeMeta(raw: unknown): LetterMeta {
  if (typeof raw !== "string" || !raw || raw.length > 32768) throw new Error("信件元数据无效");
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromBase64url(raw).toString("utf8"));
  } catch {
    throw new Error("信件元数据无法解析");
  }
  return validateMeta(parsed);
}

export function letterSignPayload(meta: LetterMeta, subject: string, body: string): string {
  const clean = validateMeta(meta);
  const cleanSubject = validateLetterSubject(stripSubjectPrefix(subject));
  const cleanBody = validateBody(body);
  const bodySha256 = createHash("sha256").update(cleanBody, "utf8").digest("hex");
  return JSON.stringify({
    v: 1,
    kind: clean.kind,
    letterId: clean.letterId,
    fromCode: clean.fromCode,
    fromName: clean.fromName,
    fromEmail: clean.fromEmail,
    toEmail: clean.toEmail,
    toCode: clean.toCode ?? "",
    toName: clean.toName ?? "",
    replyTo: clean.replyTo ?? "",
    pondId: clean.pondId ?? "",
    pondName: clean.pondName ?? "",
    members: (clean.members ?? []).map(member => ({ code: member.code, name: member.name })),
    publicKey: clean.publicKey ?? "",
    sentAt: clean.sentAt,
    subject: cleanSubject,
    bodySha256,
  });
}

/** Payload covered by the avatar signature; binds the avatar to its sender, kind and the exact letter it rode on. */
export function avatarSignPayload(meta: LetterMeta, avatar: string): string {
  return JSON.stringify({
    v: 1,
    kind: meta.kind,
    letterId: meta.letterId,
    fromCode: meta.fromCode,
    toCode: meta.toCode ?? "",
    toEmail: meta.toEmail,
    avatar,
  });
}

/** RFC 5322 header folding (CRLF + space) so long values stay under 78 columns. */
function foldHeaderValue(value: string, width = 76): string {
  if (value.length <= width) return value;
  const parts: string[] = [];
  for (let i = 0; i < value.length; i += width) parts.push(value.slice(i, i + width));
  return parts.join("\r\n ");
}

export function buildMailHeaders(
  meta: LetterMeta,
  subject: string,
  body: string,
  privateKey: string,
  avatarInput?: string,
): { headers: Record<string, string>; subject: string } {
  const clean = validateMeta(meta);
  const cleanSubject = validateLetterSubject(stripSubjectPrefix(subject));
  const cleanBody = validateBody(body);
  const signature = signText(privateKey, letterSignPayload(clean, cleanSubject, cleanBody));
  const headers: Record<string, string> = {
    [POND_HEADER]: "1",
    [KIND_HEADER]: clean.kind,
    [ID_HEADER]: clean.letterId,
    [META_HEADER]: encodeMeta(clean),
    [SIG_HEADER]: signature,
  };
  if (clean.replyTo) headers[REPLY_HEADER] = clean.replyTo;
  // Avatars only ride on friend handshakes. Anything else is dropped rather than signed.
  // A bad local avatar must never block the handshake letter: degrade to no avatar.
  if (avatarInput !== undefined && AVATAR_KINDS.includes(clean.kind)) {
    const avatar = tryValidateAvatar(avatarInput);
    if (avatar) {
      headers[AVATAR_HEADER] = foldHeaderValue(avatar);
      headers[AVATAR_SIG_HEADER] = signText(privateKey, avatarSignPayload(clean, avatar));
    }
  }
  return { headers, subject: cleanSubject ? SUBJECT_PREFIX + cleanSubject : SUBJECT_PREFIX.trimEnd() };
}

export function parseLetter(input: {
  headers: Record<string, string | string[] | undefined>;
  subject?: string;
  text?: string;
  fromEmail: string;
  toEmail: string;
}): ParsedLetter {
  const headers = input.headers ?? {};
  if (extractHeader(headers, POND_HEADER) !== "1") throw new Error("这不是一封鱼塘来信");
  const meta = decodeMeta(extractHeader(headers, META_HEADER));
  const kindHeader = extractHeader(headers, KIND_HEADER);
  if (kindHeader !== meta.kind) throw new Error("信件类型与元数据不一致");
  const idHeader = extractHeader(headers, ID_HEADER);
  if (idHeader !== meta.letterId) throw new Error("信件编号与元数据不一致");
  const replyHeader = extractHeader(headers, REPLY_HEADER);
  if (replyHeader && replyHeader !== meta.replyTo) throw new Error("回复编号与元数据不一致");
  if (meta.replyTo && !replyHeader) throw new Error("缺少回复编号邮件头");
  const fromEmail = normalizeEmail(input.fromEmail ?? "");
  const toEmail = normalizeEmail(input.toEmail ?? "");
  if (!fromEmail || fromEmail !== meta.fromEmail) throw new Error("发件邮箱与信件元数据不一致");
  if (!toEmail || toEmail !== meta.toEmail) throw new Error("收件邮箱与信件元数据不一致");
  const rawSubject = typeof input.subject === "string" ? input.subject : "";
  const subject = validateLetterSubject(stripSubjectPrefix(rawSubject));
  const body = validateBody(input.text ?? "");
  const signature = extractHeader(headers, SIG_HEADER);
  if (!signature) throw new Error("信件缺少签名");
  if (signature.length > 512) throw new Error("信件签名过长");
  let avatar: string | undefined;
  let avatarSignature: string | undefined;
  if (AVATAR_KINDS.includes(meta.kind)) {
    const rawAvatar = extractHeader(headers, AVATAR_HEADER)?.replace(/\s+/g, "");
    const rawAvatarSig = extractHeader(headers, AVATAR_SIG_HEADER)?.replace(/\s+/g, "");
    if (rawAvatar) {
      // A malformed avatar is ignored instead of failing the whole letter: the
      // friend handshake still has to work for senders that carry a broken image.
      try {
        avatar = validateAvatar(rawAvatar);
        avatarSignature = rawAvatarSig && rawAvatarSig.length <= 512 ? rawAvatarSig : undefined;
      } catch {
        avatar = undefined;
        avatarSignature = undefined;
      }
    }
  }
  return {
    meta,
    subject,
    body,
    signature,
    fromEmail: meta.fromEmail,
    toEmail: meta.toEmail,
    ...(avatar ? { avatar } : {}),
    ...(avatarSignature ? { avatarSignature } : {}),
  };
}

/** True only when the letter carries a well-formed avatar whose signature checks out. */
export function verifyParsedAvatar(parsed: ParsedLetter, publicKey: string): boolean {
  if (!parsed.avatar || !parsed.avatarSignature) return false;
  try {
    return verifyText(
      publicKey,
      avatarSignPayload(parsed.meta, parsed.avatar),
      parsed.avatarSignature,
    );
  } catch {
    return false;
  }
}

export function verifyParsedLetter(parsed: ParsedLetter, publicKey: string): boolean {
  try {
    const payload = letterSignPayload(parsed.meta, parsed.subject, parsed.body);
    return verifyText(publicKey, payload, parsed.signature);
  } catch {
    return false;
  }
}

export { FISH_CODE_PATTERN };
