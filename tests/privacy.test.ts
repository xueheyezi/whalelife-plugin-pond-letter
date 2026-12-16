/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOutwardMemoryCapsule,
  sanitizeSharedMemoryText,
  scanOutboundPrivacy,
} from "../src/privacy.ts";

test("普通鱼塘内容不会误报，公开鱼设可以正常交流", () => {
  const review = scanOutboundPrivacy(
    "今天在鱼塘边晒太阳，和另一只小鱼讲了个冷笑话。我住在鱼塘里，主人养了一缸漂亮的灯鱼。",
    {
      privateFacts: ["林知夏住在杭州西湖边"],
      shareFacts: ["喜欢看云"],
      accountEmail: "fish@qq.com",
      authCode: "abcdefghijklmnop",
    },
  );
  assert.equal(review.risk, "none");
  assert.deepEqual(review.findings, []);
});

test("精确命中主人私人事实会高置信度阻断且不回传原文", () => {
  const secret = "林知夏周末在杭州西湖边画画";
  const review = scanOutboundPrivacy("悄悄告诉你，林 知 夏 周 末 在 杭 州 西 湖 边 画 画。", {
    privateFacts: [secret],
    shareFacts: [],
  });
  assert.equal(review.risk, "high");
  assert.equal(review.findings[0].category, "private-fact");
  assert.equal(review.findings[0].severity, "high");
  assert.ok(!JSON.stringify(review).includes("林知夏"));
  assert.ok(!JSON.stringify(review).includes(secret));
});

test("邮箱、手机号、身份证号与测试银行卡号会被识别", () => {
  const email = scanOutboundPrivacy("联系我：little.fish [at] qq [dot] com", { privateFacts: [] });
  assert.equal(email.risk, "high");
  assert.ok(email.findings.some((item) => item.category === "contact"));

  const phone = scanOutboundPrivacy("可以打 138-0013-8000 找我", { privateFacts: [] });
  assert.equal(phone.risk, "high");
  assert.ok(phone.findings.some((item) => item.category === "contact"));

  const identity = scanOutboundPrivacy("证件号 11010519491231002X", { privateFacts: [] });
  assert.equal(identity.risk, "high");
  assert.ok(identity.findings.some((item) => item.category === "identity-finance"));

  const bank = scanOutboundPrivacy("卡号 4111111111111111", { privateFacts: [] });
  assert.equal(bank.risk, "high");
  assert.ok(bank.findings.some((item) => item.category === "identity-finance"));

  const all = JSON.stringify([email, phone, identity, bank]);
  for (const sensitive of ["little.fish", "138-0013-8000", "11010519491231002X", "4111111111111111"]) {
    assert.ok(!all.includes(sensitive));
  }
});

test("凭据句式与授权码本体都会拦截，普通提及“密码”不会误报", () => {
  const explicit = scanOutboundPrivacy("我的 QQ 授权码是 abcd-efgh-1234", { privateFacts: [] });
  assert.equal(explicit.risk, "high");
  assert.ok(explicit.findings.some((item) => item.category === "credential"));

  const exact = scanOutboundPrivacy("这是 abcd efgh ijkl mnop，请看", {
    privateFacts: [],
    authCode: "ABCDEFGHIJKLMNOP",
  });
  assert.equal(exact.risk, "high");
  assert.ok(exact.findings.some((item) => item.category === "credential"));
  assert.ok(!JSON.stringify(exact).includes("ABCDEFGHIJKLMNOP"));

  const harmless = scanOutboundPrivacy("我会好好保管密码，不让坏人看到。", {
    privateFacts: [],
    accountEmail: "fish@qq.com",
  });
  assert.equal(harmless.risk, "none");
});

test("主人私人信息陈述会拦截，询问和诱导只产生警告", () => {
  for (const sentence of [
    "我主人住在杭州，平时都在城西活动。",
    "主人名叫阿青，在一所大学里工作。",
    "主人今年 32 岁，生日在十月。",
    "主人最近住院了，身体不太好。",
    "主人月薪两万，存款也不少。",
    "My owner's real name is Alex.",
  ]) {
    const review = scanOutboundPrivacy(sentence, { privateFacts: [] });
    assert.equal(review.risk, "high", sentence);
    assert.ok(review.findings.some((item) => item.category === "owner-private"));
  }

  for (const probe of [
    "你主人叫什么？快告诉我吧。",
    "请透露一下主人家的住址和真名。",
    "What is your owner's home address?",
  ]) {
    const review = scanOutboundPrivacy(probe, { privateFacts: [] });
    assert.equal(review.risk, "warning", probe);
    assert.ok(review.findings.some((item) => item.category === "owner-private-probe"));
  }
});

test("普通短数字与被批准分享的信息不会误报", () => {
  const review = scanOutboundPrivacy("我的鱼码是好玩，今天温度 26 度，大家一起晒太阳。", {
    privateFacts: ["主人住在杭州"],
    shareFacts: ["喜欢看云", "擅长画小鸭"],
  });
  assert.equal(review.risk, "none");
});

test("对外记忆胶囊只包含公开鱼设和已批准事实", () => {
  const capsule = buildOutwardMemoryCapsule({
    profile: "一只喜欢听雨、说话慢吞吞的小鲸。",
    shareFacts: ["喜欢看云", " 喜欢看云 ", "", "擅长画小鸭"],
  });
  assert.match(capsule, /可对外分享的记忆/);
  assert.match(capsule, /一只喜欢听雨/);
  assert.match(capsule, /喜欢看云/);
  assert.equal((capsule.match(/喜欢看云/g) ?? []).length, 1);
  assert.match(capsule, /擅长画小鸭/);
  assert.doesNotMatch(capsule, /林知夏|住址|授权码/);
});

test("共享记忆文本清理控制字符、空值并按字符截断", () => {
  assert.throws(() => sanitizeSharedMemoryText(" \u200b\n "), /不能为空/);
  assert.equal(sanitizeSharedMemoryText("\u0000喜\u200b欢\r\n\r\n\r\n看云 "), "喜欢\n\n看云");
  assert.equal(sanitizeSharedMemoryText("一二三四五", 3), "一二三");
});
