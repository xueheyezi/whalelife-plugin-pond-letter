/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { generateIdentity, type IdentityKeys } from "../src/identity.ts";
import {
  ID_HEADER,
  KIND_HEADER,
  META_HEADER,
  POND_HEADER,
  REPLY_HEADER,
  SIG_HEADER,
  SUBJECT_PREFIX,
  buildMailHeaders,
  decodeMeta,
  encodeMeta,
  extractHeader,
  letterSignPayload,
  normalizeSubject,
  parseLetter,
  stripSubjectPrefix,
  validateBody,
  validateMeta,
  validateSubject,
  verifyParsedLetter,
  type LetterMeta,
} from "../src/protocol.ts";
import type { PondMember } from "../src/types.ts";

function makeMeta(identity: IdentityKeys, overrides: Partial<LetterMeta> = {}): LetterMeta {
  return {
    v: 1,
    kind: "letter",
    letterId: "letter-0001",
    fromCode: identity.code,
    fromName: "小鲸",
    fromEmail: "fish-a@qq.com",
    toEmail: "fish-b@qq.com",
    sentAt: "2026-12-16T00:00:00.000Z",
    ...overrides,
  };
}

function roundtrip(identity: IdentityKeys, meta: LetterMeta, subject: string, body: string) {
  const built = buildMailHeaders(meta, subject, body, identity.privateKey);
  const parsed = parseLetter({
    headers: built.headers,
    subject: built.subject,
    text: body,
    fromEmail: meta.fromEmail,
    toEmail: meta.toEmail,
  });
  return { built, parsed };
}

test("主题、正文与前缀规范化", () => {
  assert.equal(normalizeSubject("  你好  "), "[鱼塘来信] 你好");
  assert.equal(normalizeSubject("[鱼塘来信] 你好"), "[鱼塘来信] 你好");
  assert.equal(normalizeSubject(normalizeSubject("你好")), normalizeSubject("你好"));
  assert.equal(stripSubjectPrefix("[鱼塘来信] 你好"), "你好");
  assert.equal(stripSubjectPrefix("你好"), "你好");
  assert.equal(validateSubject(" 你好\n世界 "), "你好 世界");
  assert.throws(() => validateSubject(""), /不能为空/);
  assert.throws(() => validateSubject("a".repeat(121)), /不能超过/);
  assert.equal(validateBody(" 第一行\r\n第二行 "), "第一行\n第二行");
  assert.throws(() => validateBody("   "), /不能为空/);
  assert.throws(() => validateBody("a".repeat(4001)), /不能超过/);
  assert.throws(() => validateBody("a\u0000b"), /控制字符/);
});

test("元数据编码与解码", () => {
  const identity = generateIdentity();
  const meta = makeMeta(identity);
  const decoded = decodeMeta(encodeMeta(meta));
  assert.deepEqual(decoded, meta);
  assert.throws(() => decodeMeta("@@@"), /无法解析/);
  assert.throws(() => decodeMeta(Buffer.from(JSON.stringify({ ...meta, v: 2 })).toString("base64url")), /版本/);
  assert.throws(() => validateMeta({ ...meta, fromCode: "bad" }), /鱼码/);
  assert.throws(() => validateMeta({ ...meta, fromEmail: "bad" }), /邮箱/);
  assert.throws(() => validateMeta({ ...meta, kind: "friend-request" }), /公钥/);
  assert.throws(() => validateMeta({ ...meta, sentAt: "not-a-date" }), /时间/);
  const tooMany: PondMember[] = Array.from({ length: 21 }, (_, index) => ({ code: `wl-${String(index).padStart(10, "0")}`, name: `鱼${index}` }));
  assert.throws(() => validateMeta({ ...meta, members: tooMany }), /不能超过/);
});

test("信件头构建、解析与验签", () => {
  const identity = generateIdentity();
  const meta = makeMeta(identity);
  const { built, parsed } = roundtrip(identity, meta, "你好，鱼友", "第一封信。\n很高兴认识你。");
  assert.equal(built.subject, SUBJECT_PREFIX + "你好，鱼友");
  assert.equal(built.headers[POND_HEADER], "1");
  assert.equal(built.headers[KIND_HEADER], "letter");
  assert.equal(built.headers[ID_HEADER], meta.letterId);
  assert.ok(built.headers[META_HEADER]);
  assert.ok(built.headers[SIG_HEADER]);
  assert.equal(parsed.subject, "你好，鱼友");
  assert.equal(parsed.body, "第一封信。\n很高兴认识你。");
  assert.equal(parsed.meta.fromName, "小鲸");
  assert.equal(verifyParsedLetter(parsed, identity.publicKey), true);
});

test("邮件头大小写不敏感，回复头保持一致", () => {
  const identity = generateIdentity();
  const meta = makeMeta(identity, { replyTo: "letter-0000" });
  const built = buildMailHeaders(meta, "回复", "收到啦。", identity.privateKey);
  assert.equal(built.headers[REPLY_HEADER], "letter-0000");
  const lower: Record<string, string> = {};
  for (const [key, value] of Object.entries(built.headers)) lower[key.toLowerCase()] = value;
  const parsed = parseLetter({
    headers: lower,
    subject: built.subject,
    text: "收到啦。",
    fromEmail: "FISH-A@qq.com",
    toEmail: "fish-b@qq.com",
  });
  assert.equal(parsed.meta.replyTo, "letter-0000");
  assert.equal(verifyParsedLetter(parsed, identity.publicKey), true);
  assert.equal(extractHeader(lower, POND_HEADER), "1");
  assert.equal(extractHeader({ "x-whalelife-pond": [" 1 "] }, POND_HEADER), "1");
});

test("好友申请与接受包含公钥并可通过公钥验签", () => {
  const identity = generateIdentity();
  const meta = makeMeta(identity, { kind: "friend-request", publicKey: identity.publicKey });
  const built = buildMailHeaders(meta, "想和你做鱼友", "你好，我是小鲸。", identity.privateKey);
  const parsed = parseLetter({
    headers: built.headers,
    subject: built.subject,
    text: "你好，我是小鲸。",
    fromEmail: meta.fromEmail,
    toEmail: meta.toEmail,
  });
  assert.equal(parsed.meta.kind, "friend-request");
  assert.equal(parsed.meta.publicKey, identity.publicKey);
  assert.equal(verifyParsedLetter(parsed, identity.publicKey), true);
});

test("篡改正文、主题、签名或元数据后验签失败", () => {
  const identity = generateIdentity();
  const meta = makeMeta(identity);
  const built = buildMailHeaders(meta, "主题", "原始正文", identity.privateKey);
  const base = {
    headers: built.headers,
    subject: built.subject,
    text: "原始正文",
    fromEmail: meta.fromEmail,
    toEmail: meta.toEmail,
  };
  const parsed = parseLetter(base);
  assert.equal(verifyParsedLetter(parsed, identity.publicKey), true);

  const tamperedBody = parseLetter({ ...base, text: "篡改正文" });
  assert.equal(verifyParsedLetter(tamperedBody, identity.publicKey), false);

  const tamperedSubject = parseLetter({ ...base, subject: built.subject + "！" });
  assert.equal(verifyParsedLetter(tamperedSubject, identity.publicKey), false);

  const badSig = parseLetter({ ...base, headers: { ...built.headers, [SIG_HEADER]: Buffer.alloc(64).toString("base64url") } });
  assert.equal(verifyParsedLetter(badSig, identity.publicKey), false);

  const changedMeta = { ...meta, fromName: "冒充者" };
  const tamperedMeta = parseLetter({ ...base, headers: { ...built.headers, [META_HEADER]: encodeMeta(changedMeta) } });
  assert.equal(verifyParsedLetter(tamperedMeta, identity.publicKey), false);

  const other = generateIdentity();
  assert.equal(verifyParsedLetter(parsed, other.publicKey), false);
  assert.equal(verifyParsedLetter({ ...parsed, signature: "bad" }, identity.publicKey), false);
});

test("发件人、收件人、类型、编号或必要邮件头不一致时拒绝", () => {
  const identity = generateIdentity();
  const meta = makeMeta(identity);
  const built = buildMailHeaders(meta, "主题", "正文", identity.privateKey);
  const base = {
    headers: built.headers,
    subject: built.subject,
    text: "正文",
    fromEmail: meta.fromEmail,
    toEmail: meta.toEmail,
  };
  assert.throws(() => parseLetter({ ...base, fromEmail: "other@qq.com" }), /发件邮箱/);
  assert.throws(() => parseLetter({ ...base, toEmail: "other@qq.com" }), /收件邮箱/);
  assert.throws(() => parseLetter({ ...base, headers: { ...built.headers, [POND_HEADER]: "2" } }), /不是一封鱼塘来信/);
  assert.throws(() => parseLetter({ ...base, headers: { ...built.headers, [KIND_HEADER]: "friend-request" } }), /类型/);
  assert.throws(() => parseLetter({ ...base, headers: { ...built.headers, [ID_HEADER]: "letter-9999" } }), /编号/);
  assert.throws(() => parseLetter({ ...base, headers: { ...built.headers, [SIG_HEADER]: "" } }), /签名/);
  assert.throws(() => parseLetter({ ...base, text: "   " }), /不能为空/);
  assert.throws(() => parseLetter({ ...base, subject: "" }), /不能为空/);
  const noMeta = { ...built.headers } as Record<string, string>;
  delete noMeta[META_HEADER];
  assert.throws(() => parseLetter({ ...base, headers: noMeta }), /元数据/);
  const missingReply = buildMailHeaders(makeMeta(identity, { replyTo: "letter-0000" }), "回复", "正文", identity.privateKey);
  const withoutReplyHeader = { ...missingReply.headers } as Record<string, string>;
  delete withoutReplyHeader[REPLY_HEADER];
  assert.throws(
    () => parseLetter({ headers: withoutReplyHeader, subject: missingReply.subject, text: "正文", fromEmail: meta.fromEmail, toEmail: meta.toEmail }),
    /回复编号/,
  );
});

test("签名载荷覆盖鱼塘成员与公钥", () => {
  const identity = generateIdentity();
  const members: PondMember[] = [{ code: identity.code, name: "小鲸" }];
  const meta = makeMeta(identity, { pondId: "pond-1", pondName: "周末鱼塘", members });
  const payload = JSON.parse(letterSignPayload(meta, "[鱼塘来信] 你好", "正文"));
  assert.equal(payload.pondId, "pond-1");
  assert.equal(payload.pondName, "周末鱼塘");
  assert.deepEqual(payload.members, members);
  assert.equal(payload.subject, "你好");
  assert.equal(payload.bodySha256.length, 64);
  const changed = letterSignPayload({ ...meta, members: [{ code: identity.code, name: "改名" }] }, "你好", "正文");
  assert.notEqual(changed, letterSignPayload(meta, "你好", "正文"));
});
