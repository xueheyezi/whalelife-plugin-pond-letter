/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { base64url, fromBase64url, hasControlChars, isEmail, maskEmail } from "./util.ts";

export { maskEmail };

export interface IdentityKeys {
  publicKey: string;
  privateKey: string;
  code: string;
  createdAt: string;
}

export interface FriendCard {
  v: 1;
  code: string;
  name: string;
  email: string;
  publicKey: string;
  issuedAt: string;
}

const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const FISH_CODE_PATTERN = /^wl-[a-z0-9]{10}$/;
export const FRIEND_CARD_PREFIX = "WLF1.";

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function publicKeyObject(publicKey: string) {
  return createPublicKey({ key: fromBase64url(publicKey), format: "der", type: "spki" });
}

export function isValidPublicKey(publicKey: string): boolean {
  try {
    publicKeyObject(publicKey);
    return true;
  } catch {
    return false;
  }
}

export function fishCodeFromPublicKey(publicKey: string): string {
  const key = publicKeyObject(publicKey);
  const digest = createHash("sha256").update(key.export({ format: "der", type: "spki" }) as Buffer).digest();
  let code = "";
  for (let i = 0; i < 10; i++) code += CODE_ALPHABET[digest[i] % CODE_ALPHABET.length];
  return "wl-" + code;
}

export function generateIdentity(now?: string): IdentityKeys {
  const pair = generateKeyPairSync("ed25519");
  const publicKey = base64url(pair.publicKey.export({ format: "der", type: "spki" }) as Buffer);
  const privateKey = base64url(pair.privateKey.export({ format: "der", type: "pkcs8" }) as Buffer);
  return {
    publicKey,
    privateKey,
    code: fishCodeFromPublicKey(publicKey),
    createdAt: now ?? new Date().toISOString(),
  };
}

export function signText(privateKey: string, text: string): string {
  const key = createPrivateKey({ key: fromBase64url(privateKey), format: "der", type: "pkcs8" });
  return sign(null, Buffer.from(text, "utf8"), key).toString("base64url");
}

export function verifyText(publicKey: string, text: string, signature: string): boolean {
  try {
    const key = publicKeyObject(publicKey);
    return verify(null, Buffer.from(text, "utf8"), key, fromBase64url(signature));
  } catch {
    return false;
  }
}

export function validateFriendName(name: unknown): string {
  if (typeof name !== "string") throw new Error("鱼的名字无效");
  const value = name.trim();
  if (!value || value.length > 40) throw new Error("鱼的名字需要 1 至 40 个字符");
  if (hasControlChars(value)) throw new Error("鱼的名字不能包含控制字符");
  return value;
}

export function validateFishCode(code: unknown): string {
  if (typeof code !== "string" || !FISH_CODE_PATTERN.test(code)) throw new Error("鱼码格式无效");
  return code;
}

export function validateFriendCard(card: unknown): FriendCard {
  if (!card || typeof card !== "object" || Array.isArray(card)) throw new Error("好友卡内容无效");
  const raw = card as Record<string, unknown>;
  if (raw.v !== 1) throw new Error("好友卡版本不受支持");
  if (typeof raw.publicKey !== "string" || !isValidPublicKey(raw.publicKey)) throw new Error("好友卡公钥无效");
  const code = validateFishCode(raw.code);
  if (fishCodeFromPublicKey(raw.publicKey) !== code) throw new Error("好友卡鱼码与公钥不匹配");
  const name = validateFriendName(raw.name);
  if (typeof raw.email !== "string" || !isEmail(raw.email.trim())) throw new Error("好友卡邮箱无效");
  if (typeof raw.issuedAt !== "string" || !raw.issuedAt || raw.issuedAt.length > 40) throw new Error("好友卡时间无效");
  return {
    v: 1,
    code,
    name,
    email: normalizeEmail(raw.email),
    publicKey: raw.publicKey,
    issuedAt: raw.issuedAt,
  };
}

function cardPayload(card: FriendCard): string {
  return JSON.stringify({
    v: card.v,
    code: card.code,
    name: card.name,
    email: card.email,
    publicKey: card.publicKey,
    issuedAt: card.issuedAt,
  });
}

export function encodeFriendCard(card: FriendCard, privateKey: string): string {
  const clean = validateFriendCard(card);
  const payload = cardPayload(clean);
  const signature = signText(privateKey, payload);
  return FRIEND_CARD_PREFIX + base64url(payload) + "." + signature;
}

export function decodeFriendCard(text: string): FriendCard {
  if (typeof text !== "string") throw new Error("好友卡内容无效");
  const trimmed = text.trim();
  if (!trimmed.startsWith(FRIEND_CARD_PREFIX)) throw new Error("好友卡格式无效");
  const rest = trimmed.slice(FRIEND_CARD_PREFIX.length);
  const separator = rest.indexOf(".");
  if (separator <= 0 || separator === rest.length - 1) throw new Error("好友卡格式无效");
  const payloadPart = rest.slice(0, separator);
  const signaturePart = rest.slice(separator + 1);
  if (payloadPart.length > 8192 || signaturePart.length > 256) throw new Error("好友卡内容过长");
  let payload: string;
  let parsed: unknown;
  try {
    payload = fromBase64url(payloadPart).toString("utf8");
    parsed = JSON.parse(payload);
  } catch {
    throw new Error("好友卡内容无法解析");
  }
  const card = validateFriendCard(parsed);
  if (!verifyText(card.publicKey, payload, signaturePart)) throw new Error("好友卡签名无效");
  return card;
}
