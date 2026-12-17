/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  fingerprintPublicKey,
  generateModerationKeyPair,
  signSanctionList,
  type SanctionEntry,
  type SanctionListPayload,
} from "../src/moderation.ts";
import { PondService, type PondServiceOptions } from "../src/service.ts";
import { PondStore } from "../src/store.ts";
import { fakeContext, fakeSessions, MemoryFiles, MemoryTransport } from "./helpers.ts";

const REPORT_EMAIL = "1306091445@qq.com";

async function makeService(
  email: string,
  transport: MemoryTransport,
  options: PondServiceOptions = {},
) {
  const files = new MemoryFiles();
  const sessions = fakeSessions();
  const ctx = fakeContext(files, sessions);
  const store = new PondStore(ctx);
  const service = new PondService(ctx, store, transport, options);
  await service.init();
  await service.updateSettings({
    email,
    displayName: email.split("@")[0],
    authCode: "test-auth-code",
  });
  return { service, files, sessions, ctx, store };
}

async function connectFish(
  requester: Awaited<ReturnType<typeof makeService>>,
  recipient: Awaited<ReturnType<typeof makeService>>,
) {
  const recipientState = await recipient.service.publicState();
  await requester.service.sendFriendRequest(recipientState.identity.friendCard, "想和你做鱼友");
  await recipient.service.pollNow();
  const request = (await recipient.service.publicState()).friendRequests.find(
    (item) => item.direction === "in" && item.status === "pending",
  );
  assert.ok(request);
  await recipient.service.acceptFriendRequest(request.id);
  await requester.service.pollNow();
  return {
    requesterCode: recipientState.identity.code,
    recipientIdentity: (recipient.files.peek("identity.json") ?? {}) as { publicKey: string },
  };
}

function sanctionEntry(
  code: string,
  publicKey: string,
  level: SanctionEntry["level"],
  suffix: string,
  expiresAt?: string,
  status: SanctionEntry["status"] = "active",
): SanctionEntry {
  const issuedAt = new Date(Date.now() - 60_000).toISOString();
  return {
    code,
    publicKeyFingerprint: fingerprintPublicKey(publicKey),
    level,
    reasonCode: "harassment",
    caseId: `CASE-${suffix}`,
    summary: "测试处置",
    issuedAt,
    status,
    ...(expiresAt ? { expiresAt } : {}),
    ...(status === "revoked" ? { revokedAt: new Date().toISOString() } : {}),
  };
}

function signedList(
  version: number,
  entries: SanctionEntry[],
  privateKey: string,
  generatedAt = new Date().toISOString(),
) {
  const payload: SanctionListPayload = {
    schema: "whalelife.pond.sanction-list.v1",
    version,
    generatedAt,
    entries,
  };
  return signSanctionList(payload, privateKey);
}

test("分层记忆只公开授权内容，自主隐私命中降级并由主人二次确认", async () => {
  const moderator = generateModerationKeyPair();
  const options = { maintainerPublicKey: moderator.publicKey };
  const transport = new MemoryTransport();
  const alice = await makeService("fish-a@qq.com", transport, options);
  const bob = await makeService("fish-b@qq.com", transport, options);
  const { requesterCode: codeAlice } = await connectFish(bob, alice);

  await bob.service.addPrivateFact("我住在杭州西湖边");
  await bob.service.addShareFact({ text: "喜欢看海和晒太阳", friendCode: codeAlice });
  await bob.service.updateOutwardProfile("一只爱晒太阳的小鱼");

  const publicState = await bob.service.publicState();
  const ownerState = await bob.service.ownerState();
  assert.ok(!JSON.stringify(publicState).includes("杭州西湖边"));
  assert.ok(JSON.stringify(ownerState.ownerMemory).includes("杭州西湖边"));
  assert.match(publicState.outwardMemory.profile, /爱晒太阳/);
  assert.equal(publicState.outwardMemory.shareFacts[0].text, "喜欢看海和晒太阳");
  const scoped = bob.service.outwardMemoryFor(codeAlice);
  assert.match(scoped, /喜欢看海和晒太阳/);
  assert.match(scoped, /一只爱晒太阳的小鱼/);
  assert.ok(!scoped.includes("杭州西湖边"));
  assert.ok(!bob.service.outwardMemoryFor("wl-unrelated").includes("喜欢看海和晒太阳"));

  await bob.service.setFriendAutoSend(codeAlice, true);
  const safe = await bob.service.sendFishLetter({
    toType: "friend",
    toId: codeAlice,
    body: "今天鱼塘有风，我很开心。",
  });
  assert.equal(safe.status, "sent");

  const risky = await bob.service.sendFishLetter({
    toType: "friend",
    toId: codeAlice,
    body: "我主人的私事是：我住在杭州西湖边。",
  });
  assert.equal(risky.status, "pending");
  assert.equal(risky.draft.privacy?.risk, "high");
  assert.ok(!JSON.stringify(risky.draft.privacy).includes("杭州西湖边"));

  await assert.rejects(
    () => bob.service.approveDraft(risky.draft.id, "主人同意寄出"),
    /隐私提醒/,
  );
  const sent = await bob.service.approveDraft(risky.draft.id, "主人确认仍要寄出", "owner", {
    confirmPrivate: true,
  });
  assert.equal(sent.sent, 1);
  await alice.service.pollNow();
  assert.equal((await alice.service.publicState()).letters.inbox.length, 2);
});

test("公开鱼设和授权分享会拒绝隐私内容，旧数据也不会进入鱼侧记忆", async () => {
  const transport = new MemoryTransport();
  const alice = await makeService("memory-a@qq.com", transport);
  const bob = await makeService("memory-b@qq.com", transport);
  await connectFish(bob, alice);

  await bob.service.addPrivateFact("杭州西湖边");
  await assert.rejects(
    () => bob.service.updateOutwardProfile("我平时住在杭州西湖边"),
    /不能保存到公开记忆/,
  );
  await assert.rejects(
    () => bob.service.addShareFact({ text: "主人的手机号是 13800138000" }),
    /不能保存到公开记忆/,
  );
  await assert.rejects(
    () => bob.service.addShareFact({ text: "fish-b@qq.com" }),
    /不能保存到公开记忆/,
  );
  const rejected = await bob.service.ownerState();
  assert.equal(rejected.ownerMemory.outwardProfile, "");
  assert.equal(rejected.ownerMemory.shareFacts.length, 0);

  const store = (bob.service as any).store;
  const current = store.getMemory();
  await store.saveMemory({
    ...current,
    outwardProfile: "主人住在秘密地址，但喜欢晒太阳",
    shareFacts: [
      { id: "m_safe", text: "喜欢收集贝壳", createdAt: new Date().toISOString() },
      { id: "m_unsafe", text: "主人住在秘密地址", createdAt: new Date().toISOString() },
    ],
  });
  const capsule = bob.service.outwardMemoryFor();
  assert.ok(!capsule.includes("秘密地址"));
  assert.ok(!capsule.includes("主人住在"));
  assert.match(capsule, /喜欢收集贝壳/);
  const publicState = await bob.service.publicState();
  assert.ok(!JSON.stringify(publicState).includes("秘密地址"));
  const ownerState = await bob.service.ownerState();
  assert.match(ownerState.outwardMemory.profile, /秘密地址/);
  assert.ok(ownerState.ownerMemory.shareFacts.some((fact) => fact.text.includes("秘密地址")));
});

test("卡片拉黑会移除鱼友和鱼塘、拒绝草稿并忽略之后来信", async () => {
  const transport = new MemoryTransport();
  const alice = await makeService("fish-a@qq.com", transport);
  const bob = await makeService("fish-b@qq.com", transport);
  const { requesterCode: codeAlice } = await connectFish(bob, alice);
  const codeBob = (await bob.service.publicState()).identity.code;
  await bob.service.setFriendRemark(codeAlice, "阿明家的鱼");
  await bob.service.savePond({ name: "小水塘", memberCodes: [codeAlice] });
  const pending = await bob.service.sendFishLetter({
    toType: "friend",
    toId: codeAlice,
    body: "被拉黑前写好的信。",
  });
  assert.equal(pending.status, "pending");

  await bob.service.blockFriend(codeAlice);
  const blockedState = await bob.service.publicState();
  assert.equal(blockedState.friends.length, 0);
  assert.equal(blockedState.ponds[0].memberCodes.length, 0);
  assert.ok(blockedState.blockedContacts.some((contact) =>
    contact.code === codeAlice && contact.remark === "阿明家的鱼" && contact.sources.includes("local")
  ));
  assert.equal(blockedState.drafts.find((draft) => draft.id === pending.draft.id)?.status, "rejected");

  await alice.service.setFriendAutoSend(codeBob, true);
  assert.equal((await alice.service.sendFishLetter({
    toType: "friend",
    toId: codeBob,
    body: "拉黑之后寄来的信不应出现。",
  })).status, "sent");
  assert.equal((await bob.service.pollNow()).received, 0);

  await bob.service.unblock(codeAlice);
  const unblocked = await bob.service.publicState();
  assert.equal(unblocked.blockedContacts.length, 0);
  assert.equal(unblocked.blocked.length, 0);
});

test("签名安全名单支持警告、限制、封禁、撤销，并拒绝降级或篡改", async () => {
  const moderator = generateModerationKeyPair();
  const options = { maintainerPublicKey: moderator.publicKey };
  const transport = new MemoryTransport();
  const sender = await makeService("fish-b@qq.com", transport, options);
  const warning = await makeService("fish-a@qq.com", transport, options);
  const restricted = await makeService("fish-c@qq.com", transport, options);
  const bannedFish = await makeService("fish-d@qq.com", transport, options);

  const codeWarning = (await warning.service.publicState()).identity.code;
  const codeRestricted = (await restricted.service.publicState()).identity.code;
  const codeBanned = (await bannedFish.service.publicState()).identity.code;
  await connectFish(sender, warning);
  await connectFish(sender, restricted);
  await connectFish(sender, bannedFish);
  const senderState = sender.store.getState();
  const publicKeyOf = (code: string) => senderState.friends.find((friend) => friend.code === code)!.publicKey;

  for (const code of [codeWarning, codeRestricted, codeBanned]) {
    await sender.service.setFriendAutoSend(code, true);
  }
  const bannedDraft = await sender.service.createDraft({
    toType: "friend",
    toId: codeBanned,
    body: "安全名单封禁后不应寄出。",
    createdBy: "fish",
  });

  const version2 = signedList(
    2,
    [
      sanctionEntry(codeWarning, publicKeyOf(codeWarning), "warning", "WARN"),
      sanctionEntry(codeRestricted, publicKeyOf(codeRestricted), "restricted", "LIMIT"),
      sanctionEntry(
        codeBanned,
        publicKeyOf(codeBanned),
        "temporary_ban",
        "BAN",
        new Date(Date.now() + 60_000).toISOString(),
      ),
    ],
    moderator.privateKey,
  );
  const preview = await sender.service.previewSanctionImport(version2);
  assert.equal(preview.counts.warning, 1);
  assert.equal(preview.counts.restricted, 1);
  assert.equal(preview.counts.temporaryBan, 1);

  await sender.service.importSanctionList(version2);
  const after = await sender.service.publicState();
  const warningFriend = after.friends.find((friend) => friend.code === codeWarning)!;
  const restrictedFriend = after.friends.find((friend) => friend.code === codeRestricted)!;
  assert.equal(warningFriend.sanction?.level, "warning");
  assert.equal(warningFriend.effectiveAutoSend, true);
  assert.equal(restrictedFriend.sanction?.level, "restricted");
  assert.equal(restrictedFriend.effectiveAutoSend, false);
  assert.equal(after.friends.some((friend) => friend.code === codeBanned), false);
  assert.ok(after.blockedContacts.some((contact) =>
    contact.code === codeBanned && contact.sources.includes("sanction")
  ));
  assert.equal(after.drafts.find((draft) => draft.id === bannedDraft.id)?.status, "rejected");
  await assert.rejects(() => sender.service.unblock(codeBanned), /仍处于生效封禁/);

  const restrictedDraft = await sender.service.sendFishLetter({
    toType: "friend",
    toId: codeRestricted,
    body: "受限鱼友不能自动寄出。",
  });
  assert.equal(restrictedDraft.status, "pending");

  const version3 = signedList(
    3,
    [
      sanctionEntry(codeBanned, publicKeyOf(codeBanned), "permanent_ban", "BAN", undefined, "revoked"),
      sanctionEntry(codeRestricted, publicKeyOf(codeRestricted), "restricted", "LIMIT", undefined, "revoked"),
    ],
    moderator.privateKey,
  );
  await sender.service.importSanctionList(version3);
  const ended = await sender.service.publicState();
  assert.equal(ended.sanctions.entries.find((entry) => entry.code === codeBanned)?.effectiveStatus, "revoked");
  assert.equal(ended.friends.some((friend) => friend.code === codeBanned), false, "撤销后不自动恢复好友");
  assert.equal(ended.friends.find((friend) => friend.code === codeRestricted)?.effectiveAutoSend, true);
  assert.equal(
    ended.friends.find((friend) => friend.code === codeRestricted)?.sanction?.effectiveStatus,
    undefined,
    "撤销后鱼友卡片应恢复正常，不再显示已结束处置",
  );
  const version4 = signedList(
    4,
    [
      sanctionEntry(
        codeWarning,
        publicKeyOf(codeWarning),
        "temporary_ban",
        "EXPIRED",
        new Date(Date.now() - 1_000).toISOString(),
      ),
    ],
    moderator.privateKey,
  );
  await sender.service.importSanctionList(version4);
  const expired = await sender.service.publicState();
  assert.equal(expired.sanctions.entries[0]?.effectiveStatus, "expired");
  assert.equal(
    expired.friends.find((friend) => friend.code === codeWarning)?.sanction,
    undefined,
    "封禁到期后鱼友卡片应恢复正常，不再显示已结束处置",
  );
  await sender.service.unblock(codeBanned);
  assert.equal((await sender.service.publicState()).blockedContacts.some((item) => item.code === codeBanned), false);

  await assert.rejects(() => sender.service.importSanctionList(version2), /不高于当前版本/);
  const tampered = structuredClone(version3);
  tampered.payload.entries[0].summary = "被篡改";
  await assert.rejects(() => sender.service.importSanctionList(tampered), /签名/);
});

test("安全名单按鱼码和公钥指纹双重匹配，错误指纹不会限制或封禁", async () => {
  const moderator = generateModerationKeyPair();
  const options = { maintainerPublicKey: moderator.publicKey };
  const transport = new MemoryTransport();
  const sender = await makeService("fingerprint-sender@qq.com", transport, options);
  const target = await makeService("fingerprint-target@qq.com", transport, options);
  await connectFish(sender, target);
  const targetCode = (await target.service.publicState()).identity.code;
  await sender.service.setFriendAutoSend(targetCode, true);
  const wrongKey = generateModerationKeyPair().publicKey;

  const version2 = signedList(
    2,
    [sanctionEntry(targetCode, wrongKey, "permanent_ban", "WRONGKEY")],
    moderator.privateKey,
  );
  await sender.service.importSanctionList(version2);
  const state = await sender.service.publicState();
  const friend = state.friends.find((item) => item.code === targetCode);
  assert.ok(friend);
  assert.equal(friend.effectiveAutoSend, true);
  assert.equal(friend.sanction, undefined);
  assert.equal(state.sanctions.entries.find((entry) => entry.code === targetCode)?.localRelation, "none");
  assert.equal(state.blockedContacts.length, 0);

  const preview = await sender.service.previewFriendCard((await target.service.publicState()).identity.friendCard);
  assert.equal(preview.sanction, undefined);

  const sent = await sender.service.sendFishLetter({
    toType: "friend",
    toId: targetCode,
    body: "错误指纹不应阻止自主寄出。",
  });
  assert.equal(sent.status, "sent");
  assert.equal((await target.service.pollNow()).received, 1);

  const senderCode = (await sender.service.publicState()).identity.code;
  await target.service.setFriendAutoSend(senderCode, true);
  const back = await target.service.sendFishLetter({
    toType: "friend",
    toId: senderCode,
    body: "错误指纹也不应阻止收信。",
  });
  assert.equal(back.status, "sent");
  assert.equal((await sender.service.pollNow()).received, 1);
});

test("自动同步只接受更高版本的签名名单，失败时保留旧名单", async () => {
  const moderator = generateModerationKeyPair();
  const transport = new MemoryTransport();
  const fish = await makeService("fish@qq.com", transport, {
    maintainerPublicKey: moderator.publicKey,
    sanctionListUrl: "https://lists.example.test/sanctions.json",
  });
  const code = "wl-aaaaaaaaaa";
  const publicKey = generateModerationKeyPair().publicKey;
  const version2 = signedList(
    2,
    [sanctionEntry(code, publicKey, "warning", "SYNC2")],
    moderator.privateKey,
  );
  let body = JSON.stringify(version2);
  let fail = false;
  const fetchMock = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), "https://lists.example.test/sanctions.json");
    assert.equal(init?.redirect, "error", "安全名单同步不得跟随 HTTP 重定向");
    if (fail) return { ok: false, status: 503, text: async () => "" };
    return { ok: true, status: 200, text: async () => body };
  }) as typeof fetch;
  const synced = await makeService("fish2@qq.com", transport, {
    maintainerPublicKey: moderator.publicKey,
    sanctionListUrl: "https://lists.example.test/sanctions.json",
    fetch: fetchMock,
  });
  const first = await synced.service.syncSanctions();
  assert.deepEqual(first, { updated: true, version: 2 });
  const same = await synced.service.syncSanctions();
  assert.deepEqual(same, { updated: false, version: 2 });

  fail = true;
  await assert.rejects(() => synced.service.syncSanctions(), /同步失败/);
  const state = await synced.service.publicState();
  assert.equal(state.sanctions.version, 2);
  assert.match(state.sanctions.lastSyncError ?? "", /503/);
  assert.ok(fish);
});

test("举报包脱敏并可发送到固定维护者邮箱，同时限制发送频率", async () => {
  const transport = new MemoryTransport();
  const alice = await makeService("fish-a@qq.com", transport);
  const bob = await makeService("fish-b@qq.com", transport);
  const { requesterCode: codeAlice } = await connectFish(bob, alice);
  const codeBob = (await bob.service.publicState()).identity.code;
  await bob.service.setFriendRemark(codeAlice, "阿明家的鱼");
  await bob.service.addPrivateFact("秘密地址");

  await alice.service.sendOwnerLetter({
    toType: "friend",
    toId: codeBob,
    body: "fish-a@qq.com 和 秘密地址，还有阿明家的鱼，都是不应上报的本地内容。",
    confirmPrivate: true,
  });
  await bob.service.pollNow();
  const letter = (await bob.service.publicState()).letters.inbox[0];
  const preview = await bob.service.previewReport({
    code: codeAlice,
    reason: "harassment",
    letterIds: [letter.id],
    note: "请核查 fish-b@qq.com 与 test-auth-code",
  });
  assert.equal(preview.recipient, REPORT_EMAIL);
  assert.ok(!preview.text.includes("fish-a@qq.com"));
  assert.ok(!preview.text.includes("fish-b@qq.com"));
  assert.ok(!preview.text.includes("test-auth-code"));
  assert.ok(!preview.text.includes("秘密地址"));
  assert.ok(!preview.text.includes("阿明家的鱼"));
  assert.ok(preview.text.includes(codeAlice));
  assert.ok(preview.text.includes(letter.id));

  const first = await bob.service.sendPreparedReport(preview.text);
  assert.match(first.caseRef, /^PL-/);
  const reportInbox = transport.mailboxes.get(REPORT_EMAIL) ?? [];
  assert.equal(reportInbox.length, 1);
  assert.ok(!reportInbox[0].text.includes("fish-b@qq.com"));
  assert.ok(!reportInbox[0].text.includes("test-auth-code"));
  for (let index = 0; index < 4; index++) await bob.service.sendPreparedReport(preview.text);
  await assert.rejects(
    () => bob.service.sendPreparedReport(preview.text),
    /最多发送 5 份举报邮件/,
  );

  await assert.rejects(
    () => bob.service.previewReport({
      code: codeAlice,
      reason: "harassment",
      letterIds: ["not-a-letter"],
    }),
    /只能包含被举报鱼/,
  );
  const textOnly = await bob.service.previewReport({
    code: codeAlice,
    reason: "other",
    letterIds: [],
    note: "暂时只有口头威胁，没有保留信件证据。",
  });
  assert.equal(textOnly.bundle.letters.length, 0);
  assert.match(textOnly.text, /暂时只有口头威胁/);
  await assert.rejects(
    () => bob.service.previewReport({
      code: codeAlice,
      reason: "harassment",
      letterIds: [],
    }),
    /请选择至少一封/,
  );
});

test("举报邮件并发发送不会绕过每日次数限制", async () => {
  const transport = new MemoryTransport();
  const alice = await makeService("report-a@qq.com", transport);
  const bob = await makeService("report-b@qq.com", transport);
  const { requesterCode: codeAlice } = await connectFish(bob, alice);
  const preview = await bob.service.previewReport({
    code: codeAlice,
    reason: "other",
    letterIds: [],
    note: "并发限频测试，不包含任何本地隐私。",
  });

  transport.sendDelayMs = 30;
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, () => bob.service.sendPreparedReport(preview.text)),
  );
  assert.equal(results.filter((item) => item.status === "fulfilled").length, 5);
  assert.equal(results.filter((item) => item.status === "rejected").length, 3);
  assert.equal((transport.mailboxes.get(REPORT_EMAIL) ?? []).length, 5);
  await assert.rejects(
    () => bob.service.sendPreparedReport(preview.text),
    /最多发送 5 份举报邮件/,
  );
  const state = (bob.service as any).store.getState();
  assert.equal(state.reportTimestamps.filter((item: string) => !item.startsWith("sending:")).length, 5);
  assert.equal(state.reportTimestamps.some((item: string) => item.startsWith("sending:")), false);

  await (bob.service as any).store.mutateState((draft: any) => {
    draft.reportTimestamps = [
      "sending:rep_legacy",
      ...[0, 1, 2, 3].map((index) => `sending:${Date.now() - 5 * 60_000}:stale${index}`),
    ];
  });
  const recovered = await bob.service.sendPreparedReport(preview.text);
  assert.match(recovered.caseRef, /^PL-/);
});
