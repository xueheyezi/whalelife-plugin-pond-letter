/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error nodemailer does not ship type declarations
import nodemailer from "nodemailer";
import { createMailTransport, parseRawMail, QQ_IMAP, QQ_SMTP } from "../src/mail.ts";

const credentials = { email: "fish@qq.com", authCode: "authorization-code" };

test("QQ 预设指向 QQ 邮箱的加密端口", () => {
  assert.deepEqual(QQ_SMTP, { host: "smtp.qq.com", port: 465, secure: true });
  assert.deepEqual(QQ_IMAP, { host: "imap.qq.com", port: 993, secure: true });
});

test("parseRawMail 只保留纯文本正文和 X-WhaleLife 头", async () => {
  const raw = [
    "From: =?UTF-8?B?5bCP6bG8?= <fish-a@qq.com>",
    "To: =?UTF-8?B?5bCP6bG8?= <fish-b@qq.com>, other@qq.com",
    "Subject: =?UTF-8?B?W+mxvOWhmOadpeS/oV0g5L2g5aW9?=",
    "Message-ID: <letter-1@qq.com>",
    "Date: Tue, 16 Dec 2026 08:00:00 +0800",
    "X-WhaleLife-Pond: 1",
    "X-WhaleLife-Kind: letter",
    "X-WhaleLife-Letter-Id: letter-1",
    "X-Other: ignored",
    "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="boundary-1"',
    "",
    "--boundary-1",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    "你好，这是一封鱼塘来信。",
    "--boundary-1",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>HTML 不应被采用</p>",
    "--boundary-1--",
    "",
  ].join("\r\n");
  const parsed = await parseRawMail(raw, 7);
  assert.equal(parsed.uid, 7);
  assert.equal(parsed.fromEmail, "fish-a@qq.com");
  assert.equal(parsed.fromName, "小鱼");
  assert.equal(parsed.toEmail, "fish-b@qq.com");
  assert.equal(parsed.messageId, "<letter-1@qq.com>");
  assert.match(parsed.subject, /鱼塘来信/);
  assert.match(parsed.text, /你好，这是一封鱼塘来信。/);
  assert.doesNotMatch(parsed.text, /HTML 不应被采用/);
  assert.equal(parsed.headers["x-whalelife-pond"], "1");
  assert.equal(parsed.headers["x-whalelife-kind"], "letter");
  assert.equal(parsed.headers["x-whalelife-letter-id"], "letter-1");
  assert.equal(parsed.headers["x-other"], undefined);
  assert.equal(parsed.date, "2026-12-16T00:00:00.000Z");
});

test("parseRawMail 对空内容和超大内容给出受控错误", async () => {
  await assert.rejects(() => parseRawMail(""), /邮件内容为空/);
  await assert.rejects(() => parseRawMail(Buffer.alloc(1024 * 1024 + 1)), /邮件内容过大/);
});

test("parseRawMail 限制超长 Message-ID", async () => {
  const raw = [
    "From: fish-a@qq.com",
    "To: fish-b@qq.com",
    `Message-ID: <${"x".repeat(800)}@qq.com>`,
    "Subject: 测试",
    "",
    "正文",
  ].join("\r\n");
  const parsed = await parseRawMail(raw);
  assert.ok(parsed.messageId.length <= 500);
});

test("send 组装中文信件并保留自定义头", async () => {
  const sent: Buffer[] = [];
  const transport = createMailTransport({
    smtp: { host: "127.0.0.1", port: 1, secure: false },
    imap: { host: "127.0.0.1", port: 1, secure: false },
    transportFactory: () => {
      const inner = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "windows" });
      return {
        verify: () => Promise.resolve(true),
        close: () => {},
        sendMail: async (options: unknown) => {
          const info = await inner.sendMail(options);
          sent.push(Buffer.from(info.message));
          return info;
        },
      };
    },
  });
  const result = await transport.send(credentials, {
    fromEmail: "fish-a@qq.com",
    fromName: "小鱼",
    toEmail: "fish-b@qq.com",
    toName: "小鲸",
    subject: "[鱼塘来信] 今天海里有什么",
    text: "今天的浪很轻，想和你分享。",
    headers: {
      "X-WhaleLife-Pond": "1",
      "X-WhaleLife-Kind": "letter",
      "X-WhaleLife-Letter-Id": "letter-2",
      "X-WhaleLife-Meta": "eyJ2IjoxfQ",
      "X-WhaleLife-Sig": "c2ln",
    },
  });
  assert.ok(result.messageId);
  assert.equal(sent.length, 1);
  const parsed = await parseRawMail(sent[0]);
  assert.equal(parsed.fromEmail, "fish-a@qq.com");
  assert.equal(parsed.fromName, "小鱼");
  assert.equal(parsed.toEmail, "fish-b@qq.com");
  assert.equal(parsed.subject, "[鱼塘来信] 今天海里有什么");
  assert.match(parsed.text, /今天的浪很轻，想和你分享。/);
  assert.equal(parsed.headers["x-whalelife-pond"], "1");
  assert.equal(parsed.headers["x-whalelife-letter-id"], "letter-2");
  assert.equal(parsed.headers["x-whalelife-meta"], "eyJ2IjoxfQ");
});

test("send 缺少凭据或已取消时拒绝发送", async () => {
  const transport = createMailTransport({
    smtp: { host: "127.0.0.1", port: 1, secure: false },
    imap: { host: "127.0.0.1", port: 1, secure: false },
  });
  const mail = {
    fromEmail: "fish-a@qq.com",
    fromName: "小鱼",
    toEmail: "fish-b@qq.com",
    toName: "小鲸",
    subject: "[鱼塘来信] 测试",
    text: "正文",
    headers: {},
  };
  await assert.rejects(() => transport.send({ email: "fish-a@qq.com", authCode: "" }, mail), /缺少邮箱授权码/);
  await assert.rejects(
    () => transport.send(credentials, mail, AbortSignal.abort()),
    (error: unknown) => (error as { name?: string }).name === "AbortError",
  );
});
