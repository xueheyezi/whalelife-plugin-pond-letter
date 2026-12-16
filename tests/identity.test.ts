/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FISH_CODE_PATTERN,
  decodeFriendCard,
  encodeFriendCard,
  fishCodeFromPublicKey,
  generateIdentity,
  maskEmail,
  signText,
  validateFriendCard,
  verifyText,
  type FriendCard,
} from "../src/identity.ts";
import { base64url, isQqMailbox } from "../src/util.ts";

test("生成身份并派生稳定的鱼码", () => {
  const identity = generateIdentity("2026-12-16T00:00:00.000Z");
  assert.match(identity.code, FISH_CODE_PATTERN);
  assert.equal(identity.code, fishCodeFromPublicKey(identity.publicKey));
  assert.equal(identity.code, fishCodeFromPublicKey(identity.publicKey));
  assert.equal(identity.createdAt, "2026-12-16T00:00:00.000Z");
  const other = generateIdentity();
  assert.notEqual(other.code, identity.code);
  assert.notEqual(other.publicKey, identity.publicKey);
});

test("签名与验签，篡改或错误输入返回 false", () => {
  const identity = generateIdentity();
  const signature = signText(identity.privateKey, "你好，鱼塘");
  assert.equal(verifyText(identity.publicKey, "你好，鱼塘", signature), true);
  assert.equal(verifyText(identity.publicKey, "你好，鱼塘！", signature), false);
  const other = generateIdentity();
  assert.equal(verifyText(other.publicKey, "你好，鱼塘", signature), false);
  assert.equal(verifyText("not-a-key", "你好，鱼塘", signature), false);
  assert.equal(verifyText(identity.publicKey, "你好，鱼塘", "not-a-signature"), false);
  assert.equal(verifyText(identity.publicKey, "你好，鱼塘", ""), false);
});

test("好友卡编码、解码与校验", () => {
  const identity = generateIdentity();
  const card: FriendCard = {
    v: 1,
    code: identity.code,
    name: "小鲸",
    email: "Fish-A@QQ.com",
    publicKey: identity.publicKey,
    issuedAt: "2026-12-16T00:00:00.000Z",
  };
  const encoded = encodeFriendCard(card, identity.privateKey);
  assert.ok(encoded.startsWith("WLF1."));
  const decoded = decodeFriendCard(`  ${encoded}\n`);
  assert.deepEqual(decoded, { ...card, email: "fish-a@qq.com" });
  assert.equal(decodeFriendCard(encoded).code, identity.code);
});

test("好友卡被篡改、格式错误或鱼码不匹配时拒绝", () => {
  const identity = generateIdentity();
  const card: FriendCard = {
    v: 1,
    code: identity.code,
    name: "小鲸",
    email: "fish-a@qq.com",
    publicKey: identity.publicKey,
    issuedAt: "2026-12-16T00:00:00.000Z",
  };
  const encoded = encodeFriendCard(card, identity.privateKey);
  const parts = encoded.split(".");
  assert.throws(() => decodeFriendCard("WLF2." + parts[1] + "." + parts[2]), /格式无效/);
  assert.throws(() => decodeFriendCard("WLF1." + parts[1]), /格式无效/);
  assert.throws(() => decodeFriendCard("WLF1.@@@." + parts[2]), /无法解析/);

  const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  payload.email = "attacker@qq.com";
  const tamperedPayload = base64url(JSON.stringify(payload));
  assert.throws(() => decodeFriendCard(`WLF1.${tamperedPayload}.${parts[2]}`), /签名无效/);

  const badSignature = base64url(Buffer.alloc(64));
  assert.throws(() => decodeFriendCard(`WLF1.${parts[1]}.${badSignature}`), /签名无效/);

  const other = generateIdentity();
  assert.throws(
    () => encodeFriendCard({ ...card, code: other.code }, identity.privateKey),
    /鱼码与公钥不匹配/,
  );
  assert.throws(() => validateFriendCard({ ...card, email: "bad" }), /邮箱无效/);
  assert.throws(() => validateFriendCard({ ...card, name: "" }), /名字/);
  assert.throws(() => validateFriendCard({ ...card, name: "a\nb" }), /控制字符/);
});

test("邮箱掩码不暴露完整地址", () => {
  assert.equal(maskEmail("fish-a@qq.com"), "fi***@qq.com");
  assert.equal(maskEmail("x@qq.com"), "x***@qq.com");
  assert.equal(maskEmail("invalid"), "***");
});

test("仅接受 QQ 邮箱域名", () => {
  assert.equal(isQqMailbox("fish@qq.com"), true);
  assert.equal(isQqMailbox("fish@foxmail.com"), true);
  assert.equal(isQqMailbox("fish@vip.qq.com"), true);
  assert.equal(isQqMailbox("fish@example.com"), false);
});
