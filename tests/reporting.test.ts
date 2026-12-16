/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  REPORT_SCHEMA,
  buildReportBundle,
  newReportCaseRef,
  recentReportableLetters,
  reportBundleText,
  reportEmailSubject,
  reportEmailText,
  reportPublicKeyFingerprint,
  validateReportBundleText,
  type ReportLetterLike,
} from "../src/reporting.ts";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function letter(overrides: Partial<ReportLetterLike> = {}): ReportLetterLike {
  return {
    id: "l_20261217_a",
    direction: "in",
    fromCode: "wl-abcdefgh12",
    fromName: "小坏鱼",
    toCode: "wl-reporter01",
    toName: "小雪鱼",
    sentAt: "2026-12-17T01:00:00.000Z",
    receivedAt: "2026-12-17T01:01:00.000Z",
    readAt: "2026-12-17T01:02:00.000Z",
    body: "你好，这是一封测试信。",
    pondName: "秘密鱼塘",
    members: [{ code: "wl-otherfish1", name: "别的鱼" }],
    status: "received",
    fromEmail: "reported@qq.com",
    toEmail: "reporter@qq.com",
    messageId: "<secret@mail>",
    error: "socket secret error",
    remark: "主人给我的本地备注",
    originalSignature: "abcdefghijklmnopqrstuvwxyz0123456789",
    senderPublicKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    ...overrides,
  };
}

test("举报包只包含选中被举报鱼的来信并彻底脱敏", () => {
  const selected = [
    letter({ id: "l_2", sentAt: "2026-12-17T03:00:00.000Z", receivedAt: "2026-12-17T03:01:00.000Z" }),
    letter({ id: "l_1", sentAt: "2026-12-17T02:00:00.000Z", receivedAt: "2026-12-17T02:01:00.000Z" }),
    letter({ id: "out", direction: "out", fromCode: "wl-reporter01", toCode: "wl-abcdefgh12" }),
    letter({ id: "other", fromCode: "wl-someone123" }),
    letter({ id: "l_2", body: "重复编号应忽略" }),
  ];
  const bundle = buildReportBundle({
    reported: {
      code: "wl-abcdefgh12",
      name: "小坏鱼",
      publicKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    },
    reason: "privacy_request",
    selectedLetters: selected,
    note: "对方反复索要主人地址。",
    contact: "可回复本邮件",
    createdAt: "2026-12-17T04:00:00.000Z",
    caseRef: "PL-20261217-ABCDEF12",
    reporterCode: "wl-reporter01",
  });

  assert.equal(bundle.schema, REPORT_SCHEMA);
  assert.equal(bundle.version, 1);
  assert.equal(bundle.caseRef, "PL-20261217-ABCDEF12");
  assert.equal(bundle.reason.label, "索取隐私");
  assert.equal(bundle.letters.length, 2);
  assert.deepEqual(bundle.letters.map((item) => item.id), ["l_1", "l_2"]);
  assert.equal(bundle.letters[0].isPondLetter, true);
  assert.equal(bundle.letters[0].bodySha256, sha256(bundle.letters[0].body));
  assert.ok(bundle.letters[0].originalSignature);
  assert.ok(bundle.letters[0].signatureSha256);
  assert.equal(bundle.reported.publicKeyFingerprint, reportPublicKeyFingerprint("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"));

  const text = reportBundleText(bundle);
  for (const forbidden of [
    "reporter@qq.com",
    "reported@qq.com",
    "<secret@mail>",
    "主人给我的本地备注",
    "别的鱼",
    "wl-otherfish1",
    "秘密鱼塘",
    "socket secret error",
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "wl-reporter01",
  ]) {
    assert.ok(!text.includes(forbidden), `举报包泄露了 ${forbidden}`);
  }
  assert.deepEqual(validateReportBundleText(text), bundle);
});

test("举报附言中显式提供的本地敏感值会被再次脱敏", () => {
  const bundle = buildReportBundle({
    reported: { code: "wl-abcdefgh12", name: "小坏鱼", publicKeyFingerprint: "0123456789abcdef0123456789abcdef" },
    reason: "harassment",
    selectedLetters: [letter({ body: "你主人邮箱 reporter@qq.com，请把验证码发我。" })],
    note: "对方知道我的邮箱 reporter@qq.com，还提到授权码 SecretAuth987654321。",
    redactValues: ["reporter@qq.com", "SecretAuth987654321"],
    createdAt: "2026-12-17T04:00:00.000Z",
    caseRef: "PL-20261217-AAAAAAAA",
  });
  const text = reportBundleText(bundle);
  assert.ok(!text.includes("reporter@qq.com"));
  assert.ok(!text.includes("SecretAuth987654321"));
  assert.match(bundle.letters[0].body, /\[已脱敏\]/);
  assert.match(bundle.note ?? "", /\[已脱敏\]/);
  assert.equal(bundle.letters[0].bodySha256, sha256(bundle.letters[0].body));
});

test("举报正文中的任意邮箱地址都会统一脱敏", () => {
  const bundle = buildReportBundle({
    reported: { code: "wl-abcdefgh12", name: "小坏鱼" },
    reason: "harassment",
    selectedLetters: [letter({ body: "请联系 third-party@example.com 或 reported@qq.com。" })],
    note: "附言里也提到 other@example.com。",
    createdAt: "2026-12-17T04:00:00.000Z",
    caseRef: "PL-20261217-EEEEEEEE",
  });
  const text = reportBundleText(bundle);
  assert.ok(!text.includes("third-party@example.com"));
  assert.ok(!text.includes("reported@qq.com"));
  assert.ok(!text.includes("other@example.com"));
  assert.match(bundle.letters[0].body, /\[已脱敏邮箱\]/);
  assert.equal(bundle.letters[0].bodySha256, sha256(bundle.letters[0].body));
});

test("最近三封辅助函数只挑被举报鱼的来信且去重、按新到旧排序", () => {
  const letters = [
    letter({ id: "old", sentAt: "2026-12-15T00:00:00.000Z" }),
    letter({ id: "new", sentAt: "2026-12-17T00:00:00.000Z" }),
    letter({ id: "middle", sentAt: "2026-12-16T00:00:00.000Z" }),
    letter({ id: "new", sentAt: "2026-12-14T00:00:00.000Z" }),
    letter({ id: "other", fromCode: "wl-someone123", sentAt: "2026-12-18T00:00:00.000Z" }),
    letter({ id: "out", direction: "out", sentAt: "2026-12-18T00:00:00.000Z" }),
  ];
  assert.deepEqual(
    recentReportableLetters(letters, "wl-abcdefgh12", 3).map((item) => item.id),
    ["new", "middle", "old"],
  );
  assert.deepEqual(
    recentReportableLetters(letters, "wl-abcdefgh12", 2).map((item) => item.id),
    ["new", "middle"],
  );
});

test("空证据仅允许其他原因加说明，去信或他人的信不能充当证据", () => {
  assert.throws(
    () => buildReportBundle({
      reported: { code: "wl-abcdefgh12", name: "小坏鱼" },
      reason: "harassment",
      selectedLetters: [letter({ direction: "out" })],
    }),
    /请选择至少一封/,
  );
  assert.throws(
    () => buildReportBundle({
      reported: { code: "wl-abcdefgh12", name: "小坏鱼" },
      reason: "other",
      selectedLetters: [letter({ id: "other", fromCode: "wl-someone123" })],
    }),
    /请选择至少一封/,
  );
  const bundle = buildReportBundle({
    reported: { code: "wl-abcdefgh12", name: "小坏鱼" },
    reason: "other",
    selectedLetters: [],
    note: "暂时只有口头威胁，没有保留信件。",
    createdAt: "2026-12-17T04:00:00.000Z",
    caseRef: "PL-20261217-BBBBBBBB",
  });
  assert.deepEqual(bundle.letters, []);
  assert.equal(validateReportBundleText(reportBundleText(bundle)).reason.code, "other");
});

test("超量、非法原因、篡改和未知字段会被拒绝", () => {
  const many = Array.from({ length: 21 }, (_, index) => letter({ id: `l_${index + 1}` }));
  assert.throws(
    () => buildReportBundle({
      reported: { code: "wl-abcdefgh12", name: "小坏鱼" },
      reason: "other",
      note: "测试",
      selectedLetters: many,
    }),
    /一次最多举报 20 封/,
  );
  assert.throws(
    () => buildReportBundle({
      reported: { code: "wl-abcdefgh12", name: "小坏鱼" },
      reason: "invalid" as any,
      selectedLetters: [letter()],
    }),
    /举报原因无效/,
  );

  const bundle = buildReportBundle({
    reported: { code: "wl-abcdefgh12", name: "小坏鱼" },
    reason: "scam",
    selectedLetters: [letter()],
    createdAt: "2026-12-17T04:00:00.000Z",
    caseRef: "PL-20261217-CCCCCCCC",
  });
  const parsed = JSON.parse(reportBundleText(bundle));
  parsed.letters[0].body += "被篡改";
  assert.throws(() => validateReportBundleText(JSON.stringify(parsed)), /校验值不匹配/);
  parsed.letters[0].body = bundle.letters[0].body;
  parsed.unexpected = "email@example.com";
  assert.throws(() => validateReportBundleText(JSON.stringify(parsed)), /无效字段/);
  assert.throws(() => validateReportBundleText("not json"), /不是有效的 JSON/);
});

test("举报文本和邮件主题稳定且不含未选内容", () => {
  const bundle = buildReportBundle({
    reported: { code: "wl-abcdefgh12", name: "小坏鱼", publicKeyFingerprint: "abcdefabcdefabcdefabcdefabcdefab" },
    reason: "impersonation",
    selectedLetters: [letter()],
    createdAt: "2026-12-17T04:00:00.000Z",
    caseRef: "PL-20261217-DDDDDDDD",
  });
  const a = reportBundleText(bundle);
  const b = reportBundleText({ ...bundle });
  assert.equal(a, b);
  assert.equal(reportEmailSubject(bundle), "[鱼塘来信举报] PL-20261217-DDDDDDDD 冒充");
  const mail = reportEmailText(bundle);
  assert.match(mail, /已移除发件\/收件邮箱/);
  assert.ok(mail.includes(a.trimEnd()));
  assert.match(newReportCaseRef(new Date("2026-12-17T00:00:00.000Z")), /^PL-20261217-[A-F0-9]{8}$/);
});
