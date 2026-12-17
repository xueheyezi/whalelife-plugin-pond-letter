/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTONOMOUS_REPLY_ORIGIN_ACTION,
  AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
  OWNER_NOTIFY_ORIGIN_ACTION,
  OWNER_NOTIFY_ORIGIN_PLATFORM,
  PondService,
} from "../src/service.ts";
import { PondStore } from "../src/store.ts";
import { buildMailHeaders, decodeMeta, extractHeader, META_HEADER, stripSubjectPrefix } from "../src/protocol.ts";
import { fakeContext, fakeSessions, MemoryFiles, MemoryTransport } from "./helpers.ts";

async function waitFor(predicate: () => boolean, message = "等待异步调度超时"): Promise<void> {
  const deadline = Date.now() + 1000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

type FakeSessionController = ReturnType<typeof fakeSessions>;
interface PendingTransientEntry {
  input: any;
  resolve(value?: string): void;
  reject(reason?: unknown): void;
}

async function waitForPendingTransient(
  sessions: FakeSessionController,
  predicate: (input: any) => boolean,
  message = "等待宿主临时轮入队超时",
): Promise<{ key: string; entry: PendingTransientEntry }> {
  let found: { key: string; entry: PendingTransientEntry } | undefined;
  await waitFor(() => {
    for (const [key, entry] of sessions.pendingTransients) {
      if (!predicate(entry.input)) continue;
      found = { key, entry: entry as PendingTransientEntry };
      return true;
    }
    return false;
  }, message);
  return found!;
}

async function makeService(
  email: string,
  transport: MemoryTransport,
  options: { sessions?: ReturnType<typeof fakeSessions>; autonomousReplyDelaySeconds?: number } = {},
) {
  const files = new MemoryFiles();
  const sessions = options.sessions ?? fakeSessions();
  const ctx = fakeContext(files, sessions);
  const store = new PondStore(ctx);
  const service = new PondService(ctx, store, transport);
  await service.init();
  await service.updateSettings({
    email,
    displayName: email.split("@")[0],
    authCode: "test-auth-code",
    autonomousReplyDelaySeconds: options.autonomousReplyDelaySeconds ?? 0,
  });
  return { service, store, files, sessions, ctx };
}

async function connectFish(
  a: Awaited<ReturnType<typeof makeService>>,
  b: Awaited<ReturnType<typeof makeService>>,
) {
  const stateA = await a.service.publicState();
  const stateB = await b.service.publicState();
  await b.service.previewFriendCard(stateA.identity.friendCard);
  await b.service.sendFriendRequest(stateA.identity.friendCard, "想和你做鱼友");
  await a.service.pollNow();
  const request = (await a.service.publicState()).friendRequests.find(
    (item) => item.direction === "in" && item.status === "pending",
  );
  assert.ok(request, "应收到好友申请");
  await a.service.acceptFriendRequest(request!.id);
  await b.service.pollNow();
  const friendsA = (await a.service.publicState()).friends;
  const friendsB = (await b.service.publicState()).friends;
  assert.ok(friendsA.some((friend) => friend.code === stateB.identity.code));
  assert.ok(friendsB.some((friend) => friend.code === stateA.identity.code));
  return { stateA, stateB, codeA: stateA.identity.code, codeB: stateB.identity.code };
}

async function prepareFollowupFish(
  suffix: string,
  options: {
    sessions?: ReturnType<typeof fakeSessions>;
    autonomousReplyDelaySeconds?: number;
  } = {},
) {
  const transport = new MemoryTransport();
  const sessions = options.sessions ?? fakeSessions();
  const a = await makeService(`followup-${suffix}-a@qq.com`, transport, {
    sessions,
    autonomousReplyDelaySeconds: options.autonomousReplyDelaySeconds,
  });
  const b = await makeService(`followup-${suffix}-b@qq.com`, transport);
  const { codeA, codeB } = await connectFish(a, b);
  await a.service.setFriendAutoSend(codeB, true);
  await b.service.sendOwnerLetter({
    toType: "friend",
    toId: codeA,
    body: `给 ${suffix} 的来信。`,
  });
  assert.equal((await a.service.pollNow()).received, 1);
  const incoming = (await a.service.publicState()).letters.inbox[0];
  assert.ok(incoming);
  return { transport, sessions, a, b, codeA, codeB, incoming };
}

test("好友握手、信件收发、草稿确认与回复全部", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("fish-a@qq.com", transport);
  const b = await makeService("fish-b@qq.com", transport);
  const c = await makeService("fish-c@qq.com", transport);
  const { codeA, codeB, stateB } = await connectFish(a, b);
  await connectFish(b, c);
  await connectFish(a, c);

  const card = a.service.publicState().then((state) => state.identity.friendCard);
  assert.ok(!(await card).includes("fish-a@qq.com"), "好友卡不应直接包含邮箱明文");
  assert.ok(!stateB.identity.code.includes("@"));

  const pending = await b.service.sendFishLetter({
    toType: "friend",
    toId: codeA,
    subject: "第一封信",
    body: "你好，这是一封测试信。",
  });
  assert.equal(pending.status, "pending");
  assert.ok(pending.status === "pending" && pending.draft.id);
  const drafts = (await b.service.publicState()).drafts;
  assert.equal(drafts.filter((item) => item.status === "pending").length, 1);

  await b.service.approveDraft(drafts[0].id, "主人同意寄出");
  const polled = await a.service.pollNow();
  assert.equal(polled.received, 1);
  const inbox = (await a.service.publicState()).letters.inbox;
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].subject, "");
  const summary = await a.service.contextSummary();
  assert.match(summary ?? "", /1 封未读信/);

  const full = await a.service.readLetter(inbox[0].id);
  assert.equal(full.body, "你好，这是一封测试信。");
  assert.ok(full.readAt);
  const replyDraft = await a.service.createReplyDraft({ letterId: full.id, body: "收到啦，回信给你。" });
  assert.equal(replyDraft.status, "pending");
  await a.service.approveDraft(replyDraft.id);
  await b.service.pollNow();
  const bInbox = (await b.service.publicState()).letters.inbox;
  assert.equal(bInbox.length, 1);
  assert.equal(bInbox[0].subject, "");
  assert.equal(bInbox[0].replyTo, full.id);

  await b.service.savePond({ name: "小池塘", memberCodes: [codeA, (await b.service.publicState()).friends[1].code] });
  const pond = (await b.service.publicState()).ponds[0];
  const pondDraft = await b.service.createDraft({
    toType: "pond",
    toId: pond.id,
    subject: "塘信",
    body: "大家好啊。",
    createdBy: "fish",
  });
  await b.service.approveDraft(pondDraft.id);
  await a.service.pollNow();
  await c.service.pollNow();
  const pondOutbox = (await b.service.publicState()).letters.outbox.filter(
    (item) => item.preview.startsWith("大家好啊。"),
  );
  assert.equal(pondOutbox.length, 2, "鱼塘发件箱应保留每位收件人的独立记录");
  assert.equal(new Set(pondOutbox.map((item) => item.id)).size, 2, "多收件人记录不能共用本地编号");
  const recordA = await b.service.readLetter(pondOutbox.find((item) => item.toName === "fish-a")!.id);
  const recordC = await b.service.readLetter(pondOutbox.find((item) => item.toName === "fish-c")!.id);
  assert.equal(recordA.toEmail, "fish-a@qq.com");
  assert.equal(recordC.toEmail, "fish-c@qq.com");
  const aPondLetter = (await a.service.publicState()).letters.inbox.find(
    (item) => item.preview.startsWith("大家好啊。"),
  );
  const cPondLetter = (await c.service.publicState()).letters.inbox.find(
    (item) => item.preview.startsWith("大家好啊。"),
  );
  assert.ok(aPondLetter?.pondName === "小池塘");
  assert.ok(cPondLetter?.pondName === "小池塘");

  const aFull = await a.service.readLetter(aPondLetter!.id);
  assert.deepEqual(
    aFull.members?.map((item) => item.code).sort(),
    [codeA, codeB, (await c.service.publicState()).identity.code].sort(),
  );
  const replyAll = await a.service.createReplyDraft({ letterId: aFull.id, body: "回复大家。", replyAll: true });
  await a.service.approveDraft(replyAll.id);
  await b.service.pollNow();
  await c.service.pollNow();
  assert.ok((await b.service.publicState()).letters.inbox.some((item) => item.preview.startsWith("回复大家。")));
  assert.ok((await c.service.publicState()).letters.inbox.some((item) => item.preview.startsWith("回复大家。")));
  assert.equal(
    (await a.service.publicState()).letters.inbox.filter((item) => item.preview.startsWith("回复大家。")).length,
    0,
    "回复全部不应寄给自己",
  );
});

test("自主发送开关：全局、单鱼友与全部开启", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("fish-a@qq.com", transport);
  const b = await makeService("fish-b@qq.com", transport);
  const { codeA } = await connectFish(a, b);

  const first = await b.service.sendFishLetter({
    toType: "friend",
    toId: codeA,
    subject: "需确认",
    body: "默认要主人确认。",
  });
  assert.equal(first.status, "pending");

  await b.service.setFriendAutoSend(codeA, true);
  const second = await b.service.sendFishLetter({
    toType: "friend",
    toId: codeA,
    subject: "自主寄出",
    body: "这条直接寄出。",
  });
  assert.equal(second.status, "sent");
  await a.service.pollNow();
  assert.equal((await a.service.publicState()).letters.inbox.filter((item) => item.preview.startsWith("这条直接寄出。")).length, 1);

  await b.service.setFriendAutoSend(codeA, false);
  const third = await b.service.sendFishLetter({
    toType: "friend",
    toId: codeA,
    subject: "再次确认",
    body: "又要主人确认了。",
  });
  assert.equal(third.status, "pending");

  await b.service.setFriendAutoSend(codeA, null);
  await b.service.updateSettings({ globalAutoSend: true });
  const fourth = await b.service.sendFishLetter({
    toType: "friend",
    toId: codeA,
    subject: "跟随全局",
    body: "全局开启后直接寄出。",
  });
  assert.equal(fourth.status, "sent");

  await b.service.setFriendAutoSend(codeA, false);
  await b.service.setAllAutoSend(true);
  let friend = (await b.service.publicState()).friends.find((item) => item.code === codeA);
  assert.equal(friend?.autoSend, null);
  assert.equal(friend?.effectiveAutoSend, true);

  await b.service.setFriendAutoSend(codeA, true);
  await b.service.setAllAutoSend(false);
  friend = (await b.service.publicState()).friends.find((item) => item.code === codeA);
  assert.equal(friend?.autoSend, null);
  assert.equal(friend?.effectiveAutoSend, false);
});

test("鱼塘部分投递失败时保留成功记录并提示错误", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("fish-a@qq.com", transport);
  const b = await makeService("fish-b@qq.com", transport);
  const c = await makeService("fish-c@qq.com", transport);
  const { codeA } = await connectFish(a, b);
  const { codeA: codeB, codeB: codeC } = await connectFish(b, c);
  await b.service.savePond({ name: "半塘", memberCodes: [codeA, codeC] });
  const pond = (await b.service.publicState()).ponds[0];
  const draft = await b.service.createDraft({
    toType: "pond",
    toId: pond.id,
    subject: "部分失败测试",
    body: "第一封故意失败。",
    createdBy: "fish",
  });

  transport.failNextSend = new Error("SMTP 暂时不可用");
  const result = await b.service.approveDraft(draft.id, "主人同意");
  assert.equal(result.sent, 1);
  assert.equal(result.failed, 1);
  assert.match(result.errors[0], /SMTP 暂时不可用/);
  const updated = (await b.service.publicState()).drafts.find((item) => item.id === draft.id);
  assert.equal(updated?.status, "sent");
  assert.match(updated?.error ?? "", /SMTP 暂时不可用/);
  await c.service.pollNow();
  assert.equal((await c.service.publicState()).letters.inbox.length, 1);
  assert.notEqual(codeA, codeB);
});

test("拉黑、重复收信去重与未知来信忽略", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("fish-a@qq.com", transport);
  const b = await makeService("fish-b@qq.com", transport);
  const stranger = await makeService("stranger@qq.com", transport);
  const { codeA, codeB } = await connectFish(a, b);

  await b.service.setFriendAutoSend(codeA, true);
  await b.service.sendFishLetter({ toType: "friend", toId: codeA, subject: "会被拉黑", body: "不该收到。" });
  await a.service.block("fish-b@qq.com");
  assert.equal((await a.service.publicState()).friends.some((friend) => friend.code === codeB), false);
  await a.service.pollNow();
  assert.equal((await a.service.publicState()).letters.inbox.length, 0);
  await a.service.unblock("fish-b@qq.com");
  const again = await a.service.pollNow();
  assert.equal(again.received, 0, "已处理过的 Message-ID 不应重复计入");

  await stranger.service.sendFriendRequest((await a.service.publicState()).identity.friendCard);
  await a.service.pollNow();
  const requests = (await a.service.publicState()).friendRequests.filter((item) => item.status === "pending");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].code.startsWith("wl-"), true);
  assert.notEqual(codeA, codeB);
});

test("收信游标：失败不推进，积压邮件分页处理", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("fish-a@qq.com", transport);
  const b = await makeService("fish-b@qq.com", transport);
  const { codeA } = await connectFish(a, b);
  await b.service.setFriendAutoSend(codeA, true);
  await b.service.sendFishLetter({ toType: "friend", toId: codeA, subject: "失败后重试", body: "这封不能被跳过。" });

  const lastPollAt = (await a.service.publicState()).status.lastPollAt;
  transport.failNextFetch = new Error("临时网络故障");
  await assert.rejects(() => a.service.pollNow(), /临时网络故障/);
  const failedState = await a.service.publicState();
  assert.equal(failedState.status.lastPollAt, lastPollAt, "收信失败不应推进成功时间");
  assert.match(failedState.status.lastPollError ?? "", /临时网络故障/);
  assert.equal((await a.service.pollNow()).received, 1, "重试应收到失败期间的新信");

  transport.pageSize = 1;
  for (let index = 0; index < 3; index++) {
    await b.service.sendFishLetter({
      toType: "friend",
      toId: codeA,
      subject: `积压 ${index + 1}`,
      body: "分批收到也不能漏掉。",
    });
  }
  const backlog = await a.service.pollNow();
  assert.equal(backlog.received, 3);
  assert.equal((await a.service.publicState()).letters.inbox.filter((item) => item.preview.startsWith("分批收到也不能漏掉。")).length, 3);
});

test("新信唤醒鱼：可选、限频并记录审计", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  const a = await makeService("fish-a@qq.com", transport, { sessions });
  const b = await makeService("fish-b@qq.com", transport);
  const { codeA } = await connectFish(a, b);
  await a.service.updateSettings({
    wake: {
      enabled: true,
      quietStart: "00:00",
      quietEnd: "00:00",
      minIntervalMinutes: 0,
      dailyLimit: 5,
      sessionId: "",
      personaId: "",
    },
  });
  await b.service.setFriendAutoSend(codeA, true);
  await b.service.sendFishLetter({ toType: "friend", toId: codeA, subject: "叫醒你", body: "有新信啦。" });
  await a.service.pollNow();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const wakeCall = sessions.calls.find((item) => item.method === "enqueueTransient");
  assert.ok(wakeCall, "应调用 enqueueTransient 唤醒鱼");
  assert.match(wakeCall!.input.text, /新的鱼塘来信/);
  assert.equal(wakeCall!.input.origin.action, "唤醒查看新信");
  const state = await a.service.publicState();
  assert.ok(state.status.lastWakeAt);
  assert.ok(state.audit.some((entry) => entry.action === "唤醒鱼查看新信"));
});

test("旧版设置和状态会补齐主人通知策略与后续轮字段", async () => {
  const files = new MemoryFiles();
  await files.config.save("settings.json", {
    version: 1,
    email: "legacy@qq.com",
    displayName: "旧版鱼",
    authCode: "test-auth-code",
    wake: {
      enabled: true,
      quietStart: "23:00",
      quietEnd: "07:00",
      minIntervalMinutes: 30,
      dailyLimit: 6,
      sessionId: "s1",
      personaId: "",
    },
    pollIntervalMinutes: 2,
  });
  await files.config.save("state.json", {
    version: 1,
    friends: [],
    ponds: [],
    letters: [],
    drafts: [],
    friendRequests: [],
    blocked: [],
    blockedContacts: [],
    reportTimestamps: [],
    processedMessageIds: [],
    processedLetterIds: [],
    globalAutoSend: false,
    outgoingRequests: [],
    audit: [],
    wakeLog: [],
    ignoredUnknown: 0,
  });
  const store = new PondStore(fakeContext(files));
  await store.load();
  assert.equal(store.getSettings().wake.ownerNotifyMode, "important");
  assert.equal(store.getSettings().wake.ownerNotifyAfterRounds, 3);
  assert.equal(store.getSettings().autonomousReplyDelaySeconds, 30);
  assert.equal(store.getSettings().autoReplyDailyLimit, 10);
  assert.equal(store.getSettings().autoReplyCooldownMinutes, 60);
  assert.equal(store.getSettings().autoReplyConsecutiveLimit, 6);
  assert.deepEqual(store.getState().ownerNotifyRounds, []);
  assert.deepEqual(store.getState().ownerNotifyFollowups, []);
  assert.deepEqual(store.getState().pendingWakeLetterIds, []);
  assert.deepEqual(store.getState().replyFollowups, []);
  assert.deepEqual(store.getState().autoReplyPacing, []);
  await assert.rejects(
    () => new PondService(fakeContext(files), store, new MemoryTransport()).updateSettings({
      wake: { ownerNotifyAfterRounds: 0 },
    }),
    /先交流轮数/,
  );
});

test("主人通知策略控制唤醒提示，先聊几轮按成功去信跨门槛触发一次自主判断轮", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  const a = await makeService("policy-a@qq.com", transport, { sessions });
  const b = await makeService("policy-b@qq.com", transport);
  const { codeA, codeB } = await connectFish(a, b);
  await a.service.updateSettings({
    wake: {
      enabled: true,
      quietStart: "00:00",
      quietEnd: "00:00",
      minIntervalMinutes: 0,
      dailyLimit: 20,
      sessionId: "",
      personaId: "",
      ownerNotifyMode: "after-rounds",
      ownerNotifyAfterRounds: 3,
    },
  });

  const waitWake = async (expectedCalls: number) => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(sessions.calls.length, expectedCalls);
    return sessions.calls[expectedCalls - 1]!.input.text as string;
  };
  const sendToA = async (body: string) => {
    await b.service.sendOwnerLetter({ toType: "friend", toId: codeA, body });
    assert.equal((await a.service.pollNow()).received, 1);
  };
  const replyFromA = async (body: string) => {
    await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body });
  };

  await sendToA("第一轮正文不能进入唤醒提示");
  const first = await waitWake(1);
  assert.match(first, /尚未达到汇报门槛/);
  assert.doesNotMatch(first, /已达到累计往来 3 封去信/);
  assert.match(first, /隐私拦截/);
  assert.match(first, /待审批草稿/);
  assert.match(first, /寄信失败/);
  assert.match(first, /安全风险/);
  assert.ok(!first.includes("第一轮正文不能进入唤醒提示"));
  assert.ok(!first.includes("policy-b"));
  assert.equal((a.files.peek("state.json") as any).ownerNotifyRounds.length, 0);
  const summary = await a.service.contextSummary();
  assert.match(summary ?? "", /先和鱼友往来几轮再判断/);
  assert.match(summary ?? "", /隐私拦截.*待审批.*寄信失败.*安全风险/);

  await replyFromA("本机鱼第一封回信");
  await replyFromA("本机鱼第二封回信");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(sessions.calls.length, 1, "未达到门槛时不应主动唤醒");
  assert.equal((a.files.peek("state.json") as any).ownerNotifyRounds[0].rounds, 2);

  await replyFromA("本机鱼第三封回信");
  await waitFor(
    () => sessions.calls.length === 2 &&
      (a.files.peek("state.json") as any).ownerNotifyFollowups[0]?.status === "consumed",
    "第三封去信成功后应安排一次独立判断轮",
  );
  const judgment = sessions.calls[1]!.input;
  assert.equal(judgment.origin.platform, OWNER_NOTIFY_ORIGIN_PLATFORM);
  assert.equal(judgment.origin.action, OWNER_NOTIFY_ORIGIN_ACTION);
  assert.match(judgment.text, new RegExp(`鱼友 ${codeB} 累计寄出 3 封去信`));
  assert.ok(!judgment.text.includes("本机鱼第三封回信"));
  assert.ok(!judgment.text.includes("@qq.com"));
  assert.ok(!judgment.text.includes("policy-b"));
  let raw = a.files.peek("state.json") as any;
  assert.equal(raw.ownerNotifyRounds.length, 0);
  assert.equal(raw.ownerNotifyFollowups.length, 1);
  assert.equal(raw.ownerNotifyFollowups[0].status, "consumed");

  await a.service.pollNow();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(sessions.calls.length, 2, "同一门槛机会不应被重复消费");

  await a.service.updateSettings({ wake: { ownerNotifyMode: "every" } });
  assert.equal((a.files.peek("state.json") as any).ownerNotifyRounds.length, 0);
  await sendToA("每封通知模式正文");
  assert.match(await waitWake(3), /每封新信到达后/);

  await a.service.updateSettings({ wake: { ownerNotifyMode: "silent" } });
  await sendToA("静默模式正文");
  const silent = await waitWake(4);
  assert.match(silent, /普通来信不要主动联系主人/);
  assert.match(silent, /隐私拦截.*待审批.*寄信失败.*安全风险/);

  await a.service.updateSettings({ wake: { ownerNotifyMode: "important" } });
  await sendToA("重要有趣模式正文");
  assert.match(await waitWake(5), /不要逐封向主人转述来信/);
  assert.match(codeB, /^wl-/);
});

test("旧版已达到通知门槛的记录仍会在下次新信时消费且不影响其他鱼友", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  const a = await makeService("policy-cross-a@qq.com", transport, { sessions });
  const b = await makeService("policy-cross-b@qq.com", transport);
  const c = await makeService("policy-cross-c@qq.com", transport);
  const { codeB } = await connectFish(a, b);
  const { codeB: codeC } = await connectFish(a, c);
  await a.service.updateSettings({
    wake: {
      enabled: true,
      quietStart: "00:00",
      quietEnd: "00:00",
      minIntervalMinutes: 0,
      dailyLimit: 20,
      ownerNotifyMode: "after-rounds",
      ownerNotifyAfterRounds: 3,
    },
  });
  const before = a.store.getState();
  await a.store.replaceState({
    ...before,
    ownerNotifyRounds: [{ friendCode: codeB, rounds: 3, updatedAt: new Date().toISOString() }],
    ownerNotifyFollowups: [],
  });
  await c.service.sendOwnerLetter({
    toType: "friend",
    toId: (await a.service.publicState()).identity.code,
    body: "由鱼友 C 触发唤醒",
  });
  assert.equal((await a.service.pollNow()).received, 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const prompt = sessions.calls.at(-1)!.input.text as string;
  assert.match(prompt, new RegExp(`鱼友 ${codeB} 已达到累计往来 3 封去信的门槛`));
  assert.match(prompt, new RegExp(`鱼友 ${codeC} 尚未达到汇报门槛`));
  assert.match(prompt, /隐私拦截.*待审批草稿.*寄信失败.*安全风险/);
  assert.equal((a.files.peek("state.json") as any).ownerNotifyRounds.length, 0);

  await c.service.sendOwnerLetter({
    toType: "friend",
    toId: (await a.service.publicState()).identity.code,
    body: "第二封触发新信",
  });
  assert.equal((await a.service.pollNow()).received, 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const nextPrompt = sessions.calls.at(-1)!.input.text as string;
  assert.doesNotMatch(nextPrompt, new RegExp(`鱼友 ${codeB} 已达到累计往来`));
});

test("通知判断轮遵守唤醒开关，开启后只消费一次", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  const a = await makeService("policy-disabled-a@qq.com", transport, { sessions });
  const b = await makeService("policy-disabled-b@qq.com", transport);
  const { codeB } = await connectFish(a, b);
  await a.service.updateSettings({
    wake: {
      enabled: false,
      quietStart: "00:00",
      quietEnd: "00:00",
      minIntervalMinutes: 0,
      dailyLimit: 20,
      ownerNotifyMode: "after-rounds",
      ownerNotifyAfterRounds: 3,
    },
  });
  for (let index = 0; index < 3; index++) {
    await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: `关闭唤醒时的去信 ${index + 1}` });
  }
  assert.equal(sessions.calls.length, 0);
  let raw = a.files.peek("state.json") as any;
  assert.equal(raw.ownerNotifyFollowups.length, 1);
  assert.equal(raw.ownerNotifyFollowups[0].status, "pending");

  await a.service.updateSettings({ wake: { enabled: true } });
  await waitFor(
    () => sessions.calls.length === 1 &&
      (a.files.peek("state.json") as any).ownerNotifyFollowups[0]?.status === "consumed",
    "启用唤醒后应安排一次通知判断轮",
  );
  assert.equal(sessions.calls[0]!.input.origin.action, OWNER_NOTIFY_ORIGIN_ACTION);
  assert.equal(await sessions.calls[0]!.input.beforeRun(), true);
  raw = a.files.peek("state.json") as any;
  assert.equal(raw.ownerNotifyFollowups[0].status, "consumed");

  await a.service.pollNow();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(sessions.calls.length, 1, "重复调度不应再次消耗同一门槛机会");
});

test("通知判断轮在免打扰期间保留机会，解除后安排", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  const a = await makeService("policy-quiet-a@qq.com", transport, { sessions });
  const b = await makeService("policy-quiet-b@qq.com", transport);
  const { codeB } = await connectFish(a, b);
  const now = new Date();
  const currentMinute = now.getHours() * 60 + now.getMinutes();
  const formatMinute = (minute: number) =>
    `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  await a.service.updateSettings({
    wake: {
      enabled: true,
      quietStart: formatMinute((currentMinute + 1439) % 1440),
      quietEnd: formatMinute((currentMinute + 1) % 1440),
      minIntervalMinutes: 0,
      dailyLimit: 20,
      ownerNotifyMode: "after-rounds",
      ownerNotifyAfterRounds: 3,
    },
  });
  for (let index = 0; index < 3; index++) {
    await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: `免打扰时去信 ${index + 1}` });
  }
  assert.equal(sessions.calls.length, 0);
  let raw = a.files.peek("state.json") as any;
  assert.equal(raw.ownerNotifyFollowups[0].status, "pending");

  await a.service.updateSettings({ wake: { quietStart: "00:00", quietEnd: "00:00" } });
  await waitFor(
    () => sessions.calls.length === 1 &&
      (a.files.peek("state.json") as any).ownerNotifyFollowups[0]?.status === "consumed",
    "解除免打扰后应安排通知判断轮",
  );
  raw = a.files.peek("state.json") as any;
  assert.equal(raw.ownerNotifyFollowups[0].status, "consumed");
});

test("通知判断轮遵守最小间隔，调低间隔后安排", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  const a = await makeService("policy-interval-a@qq.com", transport, { sessions });
  const b = await makeService("policy-interval-b@qq.com", transport);
  const { codeA, codeB } = await connectFish(a, b);
  await a.service.updateSettings({
    wake: {
      enabled: true,
      quietStart: "00:00",
      quietEnd: "00:00",
      minIntervalMinutes: 30,
      dailyLimit: 20,
      ownerNotifyMode: "after-rounds",
      ownerNotifyAfterRounds: 3,
    },
  });
  await b.service.sendOwnerLetter({ toType: "friend", toId: codeA, body: "先产生一次唤醒记录" });
  assert.equal((await a.service.pollNow()).received, 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(sessions.calls.length, 1);

  for (let index = 0; index < 3; index++) {
    await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: `最小间隔时去信 ${index + 1}` });
  }
  assert.equal(sessions.calls.length, 1);
  let raw = a.files.peek("state.json") as any;
  assert.equal(raw.ownerNotifyFollowups[0].status, "pending");

  await a.service.updateSettings({ wake: { minIntervalMinutes: 0 } });
  await waitFor(
    () => sessions.calls.length === 2 &&
      (a.files.peek("state.json") as any).ownerNotifyFollowups[0]?.status === "consumed",
    "调低最小间隔后应安排通知判断轮",
  );
  raw = a.files.peek("state.json") as any;
  assert.equal(raw.ownerNotifyFollowups[0].status, "consumed");
});

test("通知判断轮遵守每日上限，提高上限后安排", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  const a = await makeService("policy-daily-a@qq.com", transport, { sessions });
  const b = await makeService("policy-daily-b@qq.com", transport);
  const { codeA, codeB } = await connectFish(a, b);
  await a.service.updateSettings({
    wake: {
      enabled: true,
      quietStart: "00:00",
      quietEnd: "00:00",
      minIntervalMinutes: 0,
      dailyLimit: 1,
      ownerNotifyMode: "after-rounds",
      ownerNotifyAfterRounds: 3,
    },
  });
  await b.service.sendOwnerLetter({ toType: "friend", toId: codeA, body: "占用当日一次唤醒额度" });
  assert.equal((await a.service.pollNow()).received, 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(sessions.calls.length, 1);

  for (let index = 0; index < 3; index++) {
    await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: `每日上限时去信 ${index + 1}` });
  }
  assert.equal(sessions.calls.length, 1);
  let raw = a.files.peek("state.json") as any;
  assert.equal(raw.ownerNotifyFollowups[0].status, "pending");

  await a.service.updateSettings({ wake: { dailyLimit: 2 } });
  await waitFor(
    () => sessions.calls.length === 2 &&
      (a.files.peek("state.json") as any).ownerNotifyFollowups[0]?.status === "consumed",
    "提高每日上限后应安排通知判断轮",
  );
  raw = a.files.peek("state.json") as any;
  assert.equal(raw.ownerNotifyFollowups[0].status, "consumed");
});

test("寄信失败不计入先聊门槛，成功跨门槛才安排一次判断轮", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  const a = await makeService("policy-fail-a@qq.com", transport, { sessions });
  const b = await makeService("policy-fail-b@qq.com", transport);
  const { codeB } = await connectFish(a, b);
  await a.service.updateSettings({
    wake: {
      enabled: true,
      quietStart: "00:00",
      quietEnd: "00:00",
      minIntervalMinutes: 0,
      dailyLimit: 20,
      ownerNotifyMode: "after-rounds",
      ownerNotifyAfterRounds: 3,
    },
  });
  await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: "第一封成功去信" });
  await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: "第二封成功去信" });
  assert.equal((a.files.peek("state.json") as any).ownerNotifyRounds[0].rounds, 2);

  transport.failNextSend = new Error("SMTP 暂时不可用");
  await assert.rejects(
    () => a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: "第三封发送失败" }),
    /SMTP 暂时不可用/,
  );
  let raw = a.files.peek("state.json") as any;
  assert.equal(raw.ownerNotifyRounds[0].rounds, 2);
  assert.equal(raw.ownerNotifyFollowups.length, 0);
  assert.equal(sessions.calls.length, 0);

  await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: "第三次成功去信" });
  await waitFor(
    () => sessions.calls.length === 1 &&
      (a.files.peek("state.json") as any).ownerNotifyFollowups[0]?.status === "consumed",
    "成功跨门槛后应安排判断轮",
  );
  assert.match(sessions.calls[0]!.input.text, new RegExp(`鱼友 ${codeB} 累计寄出 3 封去信`));
  raw = a.files.peek("state.json") as any;
  assert.equal(raw.ownerNotifyRounds.length, 0);
  assert.equal(raw.ownerNotifyFollowups.length, 1);
  assert.equal(raw.ownerNotifyFollowups[0].status, "consumed");
});

test("通知判断轮调度不阻塞当前工具返回，等待释放后才完成入队", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  let queuedStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    queuedStarted = resolve;
  });
  let release!: () => void;
  const queueGate = new Promise<string>((resolve) => {
    release = () => resolve("ok");
  });
  let notifyCalls = 0;
  let notifyInput: any;
  const originalEnqueueTransient = sessions.api.enqueueTransient;
  sessions.api.enqueueTransient = async (input: any) => {
    if (typeof input?.key === "string" && input.key.startsWith("pond-letter-owner-notify-")) {
      notifyCalls++;
      notifyInput = input;
      queuedStarted();
      return queueGate;
    }
    return originalEnqueueTransient(input);
  };
  const a = await makeService("policy-nonblocking-a@qq.com", transport, { sessions });
  const b = await makeService("policy-nonblocking-b@qq.com", transport);
  const { codeB } = await connectFish(a, b);
  await a.service.updateSettings({
    wake: {
      enabled: true,
      quietStart: "00:00",
      quietEnd: "00:00",
      minIntervalMinutes: 0,
      dailyLimit: 20,
      sessionId: "s1",
      ownerNotifyMode: "after-rounds",
      ownerNotifyAfterRounds: 3,
    },
  });
  await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: "第一封不阻塞" });
  await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: "第二封不阻塞" });

  let timeout: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: "第三封不等待后续轮" }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("寄信工具被后续轮调度阻塞")), 200);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
  await started;
  assert.equal(notifyCalls, 1);
  assert.equal((a.files.peek("state.json") as any).ownerNotifyFollowups[0].status, "queued");
  assert.equal(typeof notifyInput.beforeRun, "function");

  release();
  await waitFor(
    () => (a.files.peek("state.json") as any).ownerNotifyFollowups[0].status === "consumed",
    "释放当前轮后判断轮应完成入队记录",
  );
  assert.equal((a.files.peek("state.json") as any).wakeLog.length, 1);
  assert.equal(await notifyInput.beforeRun(), true);
});

test("修改通知策略会取消尚未执行的通知判断机会", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  const a = await makeService("policy-change-a@qq.com", transport, { sessions });
  const b = await makeService("policy-change-b@qq.com", transport);
  const { codeB } = await connectFish(a, b);
  await a.service.updateSettings({
    wake: {
      enabled: false,
      quietStart: "00:00",
      quietEnd: "00:00",
      minIntervalMinutes: 0,
      dailyLimit: 20,
      ownerNotifyMode: "after-rounds",
      ownerNotifyAfterRounds: 3,
    },
  });
  for (let index = 0; index < 3; index++) {
    await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: `策略变更前 ${index + 1}` });
  }
  assert.equal((a.files.peek("state.json") as any).ownerNotifyFollowups[0].status, "pending");
  await a.service.updateSettings({ wake: { ownerNotifyMode: "silent", enabled: true } });
  const followup = (a.files.peek("state.json") as any).ownerNotifyFollowups[0];
  assert.equal(followup.status, "cancelled");
  assert.match(followup.reason, /通知策略已变更/);
  assert.equal(sessions.calls.length, 0);
});

test("通知判断轮排队中关闭唤醒会释放额度，重新开启后仍可正常安排", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions({
    deferTransient: (input) => input?.origin?.action === OWNER_NOTIFY_ORIGIN_ACTION,
  });
  const a = await makeService("policy-disable-queued-a@qq.com", transport, { sessions });
  const b = await makeService("policy-disable-queued-b@qq.com", transport);
  try {
    const { codeB } = await connectFish(a, b);
    await a.service.updateSettings({
      wake: {
        enabled: true,
        quietStart: "00:00",
        quietEnd: "00:00",
        minIntervalMinutes: 30,
        dailyLimit: 20,
        sessionId: "s1",
        ownerNotifyMode: "after-rounds",
        ownerNotifyAfterRounds: 1,
      },
    });
    await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: "触发通知判断轮。" });
    const pending = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === OWNER_NOTIFY_ORIGIN_ACTION,
    );
    let raw = a.files.peek("state.json") as any;
    assert.equal(raw.ownerNotifyFollowups[0].status, "queued");
    assert.ok(raw.ownerNotifyFollowups[0].wakeLogAt, "排队时应记录本次唤醒时间");
    assert.equal(raw.wakeLog.length, 1);

    await a.service.updateSettings({ wake: { enabled: false } });
    assert.equal(await pending.entry.input.beforeRun(), false);
    raw = a.files.peek("state.json") as any;
    assert.equal(raw.ownerNotifyFollowups[0].status, "pending");
    assert.equal(raw.ownerNotifyFollowups[0].wakeLogAt, undefined);
    assert.equal(raw.wakeLog.length, 0, "被拦截的通知判断轮不应占用唤醒额度");

    assert.equal(sessions.failTransient(pending.key, new Error("排队请求已失效，未执行")), true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(
      sessions.calls.filter((item) => item.method === "enqueueTransient").length,
      1,
      "关闭唤醒后不应继续重试入队",
    );

    await a.service.updateSettings({ wake: { enabled: true } });
    const resumed = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === OWNER_NOTIFY_ORIGIN_ACTION,
      "重新开启后应恢复通知判断轮",
    );
    raw = a.files.peek("state.json") as any;
    assert.equal(raw.ownerNotifyFollowups[0].status, "queued");
    assert.equal(raw.wakeLog.length, 1);
    assert.equal(sessions.finishTransient(resumed.key), true);
    await waitFor(
      () => (a.files.peek("state.json") as any).ownerNotifyFollowups[0]?.status === "consumed",
      "恢复后的通知判断轮应正常完成",
    );
    assert.equal((a.files.peek("state.json") as any).wakeLog.length, 1);
  } finally {
    a.service.dispose();
    b.service.dispose();
  }
});

test("通知判断轮等待当前会话时使用最新会话与人格设置", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  const a = await makeService("policy-session-race-a@qq.com", transport, { sessions });
  const b = await makeService("policy-session-race-b@qq.com", transport);
  try {
    const { codeB } = await connectFish(a, b);
    let entered!: () => void;
    let release!: () => void;
    const enteredCurrent = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    sessions.api.current = async () => {
      entered();
      await gate;
      return "s1";
    };
    await a.service.updateSettings({
      wake: {
        enabled: true,
        quietStart: "00:00",
        quietEnd: "00:00",
        minIntervalMinutes: 0,
        dailyLimit: 20,
        sessionId: "",
        personaId: "p1",
        ownerNotifyMode: "after-rounds",
        ownerNotifyAfterRounds: 1,
      },
    });
    await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: "等待会话设置。" });
    await enteredCurrent;
    await a.service.updateSettings({ wake: { sessionId: "s2", personaId: "p2" } });
    release();
    await waitFor(
      () => sessions.calls.some((item) => item.method === "enqueueTransient") &&
        (a.files.peek("state.json") as any).ownerNotifyFollowups[0]?.status === "consumed",
      "释放当前会话后应使用最新设置完成通知判断轮",
    );
    const call = sessions.calls.find((item) => item.method === "enqueueTransient")!;
    assert.equal(call.input.sessionId, "s2");
    assert.equal(call.input.persona, "p2");
  } finally {
    a.service.dispose();
    b.service.dispose();
  }
});

test("移除正在判断的鱼友不会阻塞其他鱼友的通知判断轮", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions({
    deferTransient: (input) => input?.origin?.action === OWNER_NOTIFY_ORIGIN_ACTION,
  });
  const a = await makeService("policy-remove-active-a@qq.com", transport, { sessions });
  const b = await makeService("policy-remove-active-b@qq.com", transport);
  const c = await makeService("policy-remove-active-c@qq.com", transport);
  try {
    const { codeB } = await connectFish(a, b);
    const { codeB: codeC } = await connectFish(a, c);
    await a.service.updateSettings({
      wake: {
        enabled: true,
        quietStart: "00:00",
        quietEnd: "00:00",
        minIntervalMinutes: 0,
        dailyLimit: 20,
        sessionId: "s1",
        ownerNotifyMode: "after-rounds",
        ownerNotifyAfterRounds: 1,
      },
    });
    await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: "先判断鱼友 B。" });
    const first = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === OWNER_NOTIFY_ORIGIN_ACTION && input.text.includes(codeB),
      "应先为鱼友 B 安排通知判断轮",
    );
    await a.service.sendOwnerLetter({ toType: "friend", toId: codeC, body: "再等待判断鱼友 C。" });
    await waitFor(
      () => (a.files.peek("state.json") as any).ownerNotifyFollowups.some(
        (item: any) => item.friendCode === codeC && item.status === "pending",
      ),
      "鱼友 C 的通知判断机会应保留在队列中",
    );
    assert.equal(await first.entry.input.beforeRun(), true);
    await a.service.removeFriend(codeB);
    assert.equal(sessions.finishTransient(first.key), true);
    const second = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === OWNER_NOTIFY_ORIGIN_ACTION &&
        input.key !== first.key &&
        input.text.includes(codeC),
      "鱼友 B 被移除后应继续安排鱼友 C 的通知判断轮",
    );
    const raw = a.files.peek("state.json") as any;
    assert.equal(raw.ownerNotifyFollowups.find((item: any) => item.friendCode === codeB)?.status, "cancelled");
    assert.equal(raw.ownerNotifyFollowups.find((item: any) => item.friendCode === codeC)?.status, "queued");
    assert.equal(raw.wakeLog.length, 1, "被取消的鱼友不应占用唤醒额度");
    assert.equal(sessions.finishTransient(second.key), true);
    await waitFor(
      () => (a.files.peek("state.json") as any).ownerNotifyFollowups.find(
        (item: any) => item.friendCode === codeC,
      )?.status === "consumed",
    );
  } finally {
    a.service.dispose();
    b.service.dispose();
    c.service.dispose();
  }
});

test("通知判断轮已完成但状态落盘失败时不会重复安排", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions({
    deferTransient: (input) => input?.origin?.action === OWNER_NOTIFY_ORIGIN_ACTION,
  });
  const a = await makeService("policy-finalize-fail-a@qq.com", transport, { sessions });
  const b = await makeService("policy-finalize-fail-b@qq.com", transport);
  try {
    const { codeB } = await connectFish(a, b);
    await a.service.updateSettings({
      wake: {
        enabled: true,
        quietStart: "00:00",
        quietEnd: "00:00",
        minIntervalMinutes: 0,
        dailyLimit: 20,
        sessionId: "s1",
        ownerNotifyMode: "after-rounds",
        ownerNotifyAfterRounds: 1,
      },
    });
    await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: "完成状态落盘测试。" });
    const pending = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === OWNER_NOTIFY_ORIGIN_ACTION,
    );
    const originalSave = a.files.config.save;
    let failNextStateSave = true;
    let failed = false;
    a.files.config.save = async <T>(file: string, value: T): Promise<void> => {
      if (failNextStateSave && file === "state.json") {
        failNextStateSave = false;
        failed = true;
        throw new Error("模拟状态落盘失败");
      }
      await originalSave(file, value);
    };
    assert.equal(sessions.finishTransient(pending.key), true);
    await waitFor(() => failed, "应模拟到状态落盘失败");
    await waitFor(
      () => (a.files.peek("state.json") as any).ownerNotifyFollowups[0]?.status === "queued",
    );
    await a.service.updateSettings({});
    await waitFor(
      () => (a.files.peek("state.json") as any).ownerNotifyFollowups[0]?.status === "consumed",
      "重试核对后应按已消费收敛",
    );
    assert.equal(
      sessions.calls.filter((item) => item.method === "enqueueTransient").length,
      1,
      "已完成的通知判断轮不应再次入队",
    );
  } finally {
    a.service.dispose();
    b.service.dispose();
  }
});

test("唤醒等待会话期间修改通知策略时使用最新设置", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  let entered!: () => void;
  let release!: () => void;
  const enteredCurrent = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  sessions.api.current = async () => {
    entered();
    await gate;
    return "s1";
  };
  const a = await makeService("policy-race-a@qq.com", transport, { sessions });
  const b = await makeService("policy-race-b@qq.com", transport);
  const { codeA } = await connectFish(a, b);
  await a.service.updateSettings({
    wake: {
      enabled: true,
      quietStart: "00:00",
      quietEnd: "00:00",
      minIntervalMinutes: 0,
      dailyLimit: 20,
      sessionId: "",
      ownerNotifyMode: "every",
    },
  });
  await b.service.sendOwnerLetter({ toType: "friend", toId: codeA, body: "等待中的来信" });
  await a.service.pollNow();
  await enteredCurrent;
  await a.service.updateSettings({ wake: { ownerNotifyMode: "silent" } });
  release();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(sessions.calls.length, 1);
  assert.match(sessions.calls[0]!.input.text, /普通来信不要主动联系主人/);
  assert.doesNotMatch(sessions.calls[0]!.input.text, /每封新信到达后/);
});

test("新信唤醒在整轮结束前保留队列，发起即记 wakeLog，失败会回滚重试", async () => {
  const transport = new MemoryTransport();
  let deferWake = true;
  const sessions = fakeSessions({
    deferTransient: (input) => deferWake && input?.origin?.action === "唤醒查看新信",
  });
  const a = await makeService("wake-queue-a@qq.com", transport, { sessions });
  const b = await makeService("wake-queue-b@qq.com", transport);
  try {
    const { codeA } = await connectFish(a, b);
    await a.service.updateSettings({
      wake: {
        enabled: true,
        quietStart: "00:00",
        quietEnd: "00:00",
        minIntervalMinutes: 0,
        dailyLimit: 5,
        sessionId: "s1",
      },
    });
    const startedAt = Date.now();
    await b.service.sendOwnerLetter({ toType: "friend", toId: codeA, body: "等待宿主整轮结束的新信。" });
    assert.equal((await a.service.pollNow()).received, 1);
    const pending = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === "唤醒查看新信",
      "应等待宿主整轮结束后再清理待唤醒信件",
    );
    const incoming = a.store.getState().letters.find((letter) => letter.direction === "in")!;
    let state = a.store.getState();
    assert.equal(state.wakeLog.length, 1, "应在发起入队时立即记录 wakeLog");
    const wakeAt = Date.parse(state.wakeLog[0]);
    assert.ok(wakeAt >= startedAt && wakeAt <= Date.now());
    assert.deepEqual(state.pendingWakeLetterIds, [incoming.id]);
    assert.equal(
      sessions.calls.filter((item) => item.method === "enqueueTransient").length,
      1,
      "宿主整轮尚未结束时不应重复入队",
    );

    assert.equal(sessions.failTransient(pending.key, new Error("临时队列不可用")), true);
    await waitFor(
      () => a.store.getState().wakeLog.length === 0,
      "入队失败后应回滚 wakeLog",
    );
    state = a.store.getState();
    assert.deepEqual(state.pendingWakeLetterIds, [incoming.id], "入队失败后应保留待唤醒信件");

    deferWake = false;
    await a.service.pollNow();
    await waitFor(
      () => sessions.calls.filter((item) => item.method === "enqueueTransient").length === 2 &&
        a.store.getState().pendingWakeLetterIds.length === 0,
      "失败回滚后应能重新唤醒同一封信",
    );
    state = a.store.getState();
    assert.equal(state.wakeLog.length, 1);
    assert.equal(state.pendingWakeLetterIds.length, 0);
  } finally {
    a.service.dispose();
    b.service.dispose();
  }
});

test("新信唤醒排队中关闭开关会回滚额度，重新开启后立即恢复", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions({
    deferTransient: (input) => input?.origin?.action === "唤醒查看新信",
  });
  const a = await makeService("wake-disabled-queued-a@qq.com", transport, { sessions });
  const b = await makeService("wake-disabled-queued-b@qq.com", transport);
  try {
    const { codeA } = await connectFish(a, b);
    await a.service.updateSettings({
      wake: {
        enabled: true,
        quietStart: "00:00",
        quietEnd: "00:00",
        minIntervalMinutes: 30,
        dailyLimit: 20,
        sessionId: "s1",
      },
    });
    await b.service.sendOwnerLetter({ toType: "friend", toId: codeA, body: "排队中关闭唤醒。" });
    assert.equal((await a.service.pollNow()).received, 1);
    const pending = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === "唤醒查看新信",
    );
    assert.equal(a.store.getState().wakeLog.length, 1);
    await a.service.updateSettings({ wake: { enabled: false } });
    assert.equal(await pending.entry.input.beforeRun(), false);
    assert.equal(sessions.failTransient(pending.key, new Error("排队请求已失效，未执行")), true);
    await waitFor(
      () => a.store.getState().wakeLog.length === 0,
      "被拦截的新信唤醒应回滚唤醒额度",
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(a.store.getState().pendingWakeLetterIds.length, 1, "新信不应因排队拦截丢失");

    await a.service.updateSettings({ wake: { enabled: true } });
    const resumed = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === "唤醒查看新信",
      "重新开启后应立即恢复新信唤醒",
    );
    assert.equal(
      sessions.calls.filter((item) => item.method === "enqueueTransient").length,
      2,
    );
    assert.equal(a.store.getState().wakeLog.length, 1);
    assert.equal(sessions.finishTransient(resumed.key), true);
    await waitFor(
      () => a.store.getState().pendingWakeLetterIds.length === 0,
      "恢复后的唤醒应清理待唤醒队列",
    );
  } finally {
    a.service.dispose();
    b.service.dispose();
  }
});

test("新信唤醒清理待处理队列失败时不会在同一进程重复唤醒", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions({
    deferTransient: (input) => input?.origin?.action === "唤醒查看新信",
  });
  const a = await makeService("wake-cleanup-fail-a@qq.com", transport, { sessions });
  const b = await makeService("wake-cleanup-fail-b@qq.com", transport);
  try {
    const { codeA } = await connectFish(a, b);
    await a.service.updateSettings({
      wake: {
        enabled: true,
        quietStart: "00:00",
        quietEnd: "00:00",
        minIntervalMinutes: 0,
        dailyLimit: 20,
        sessionId: "s1",
      },
    });
    await b.service.sendOwnerLetter({ toType: "friend", toId: codeA, body: "清理失败不能重复唤醒。" });
    assert.equal((await a.service.pollNow()).received, 1);
    const pending = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === "唤醒查看新信",
    );
    const originalSave = a.files.config.save;
    let failStateSave = true;
    let stateSaveFailures = 0;
    a.files.config.save = async <T>(file: string, value: T): Promise<void> => {
      if (failStateSave && file === "state.json") {
        stateSaveFailures++;
        throw new Error("模拟状态落盘失败");
      }
      await originalSave(file, value);
    };
    assert.equal(sessions.finishTransient(pending.key), true);
    await waitFor(
      () => stateSaveFailures >= 2,
      "应覆盖首次清理和自动重试清理的落盘失败",
    );
    assert.equal(
      sessions.calls.filter((item) => item.method === "enqueueTransient").length,
      1,
      "清理失败时同一封信不应被重复唤醒",
    );
    assert.equal(a.store.getState().pendingWakeLetterIds.length, 1);

    failStateSave = false;
    await a.service.updateSettings({});
    await waitFor(
      () => a.store.getState().pendingWakeLetterIds.length === 0,
      "恢复落盘后应补清已完成的待唤醒队列",
    );
    assert.equal(
      sessions.calls.filter((item) => item.method === "enqueueTransient").length,
      1,
      "补清队列时不应再次入队",
    );
  } finally {
    a.service.dispose();
    b.service.dispose();
  }
});

test("唤醒运行中及最小间隔期间到达的新信会保留，条件恢复后继续唤醒", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions({
    deferTransient: (input) => input?.origin?.action === "唤醒查看新信",
  });
  const a = await makeService("wake-running-a@qq.com", transport, { sessions });
  const b = await makeService("wake-running-b@qq.com", transport);
  const c = await makeService("wake-running-c@qq.com", transport);
  try {
    const { codeA } = await connectFish(a, b);
    await connectFish(a, c);
    await a.service.updateSettings({
      wake: {
        enabled: true,
        quietStart: "00:00",
        quietEnd: "00:00",
        minIntervalMinutes: 30,
        dailyLimit: 5,
        sessionId: "s1",
      },
    });
    await b.service.sendOwnerLetter({ toType: "friend", toId: codeA, body: "触发第一次唤醒。" });
    assert.equal((await a.service.pollNow()).received, 1);
    const firstPending = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === "唤醒查看新信",
    );
    const incomingFirst = a.store.getState().letters.find(
      (letter) => letter.direction === "in" && letter.body.includes("第一次唤醒"),
    )!;
    const incomingSecond = await (async () => {
      await c.service.sendOwnerLetter({ toType: "friend", toId: codeA, body: "唤醒运行期间的新信。" });
      assert.equal((await a.service.pollNow()).received, 1);
      return a.store.getState().letters.find(
        (letter) => letter.direction === "in" && letter.body.includes("唤醒运行期间"),
      )!;
    })();
    await waitFor(
      () => a.store.getState().pendingWakeLetterIds.length === 2,
      "运行中的新信应进入持久化待唤醒队列",
    );
    assert.equal(sessions.calls.filter((item) => item.method === "enqueueTransient").length, 1);

    assert.equal(sessions.finishTransient(firstPending.key), true);
    await waitFor(
      () => a.store.getState().pendingWakeLetterIds.length === 1 &&
        a.store.getState().pendingWakeLetterIds[0] === incomingSecond.id,
      "第一轮结束后应只保留尚未处理的新信",
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(
      sessions.calls.filter((item) => item.method === "enqueueTransient").length,
      1,
      "最小间隔未满足时不应立即发起第二次唤醒",
    );
    assert.ok(!a.store.getState().pendingWakeLetterIds.includes(incomingFirst.id));

    await a.service.updateSettings({ wake: { minIntervalMinutes: 0 } });
    const secondPending = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === "唤醒查看新信",
      "放宽最小间隔后应继续唤醒尚未处理的新信",
    );
    assert.equal(sessions.calls.filter((item) => item.method === "enqueueTransient").length, 2);
    assert.match(secondPending.entry.input.text, /你收到了 1 封新的鱼塘来信/);
    assert.deepEqual(a.store.getState().pendingWakeLetterIds, [incomingSecond.id]);
    assert.equal(sessions.finishTransient(secondPending.key), true);
    await waitFor(
      () => a.store.getState().pendingWakeLetterIds.length === 0 && a.store.getState().wakeLog.length === 2,
      "第二轮结束后应清理待唤醒队列",
    );
  } finally {
    a.service.dispose();
    b.service.dispose();
    c.service.dispose();
  }
});

test("通知判断轮占用唤醒通道时到达的新信会等待其结束后继续唤醒", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions({
    deferTransient: (input) =>
      input?.origin?.action === OWNER_NOTIFY_ORIGIN_ACTION ||
      input?.origin?.action === "唤醒查看新信",
  });
  const a = await makeService("notify-running-a@qq.com", transport, { sessions });
  const b = await makeService("notify-running-b@qq.com", transport);
  try {
    const { codeA, codeB } = await connectFish(a, b);
    await a.service.updateSettings({
      wake: {
        enabled: true,
        quietStart: "00:00",
        quietEnd: "00:00",
        minIntervalMinutes: 0,
        dailyLimit: 20,
        sessionId: "s1",
        ownerNotifyMode: "after-rounds",
        ownerNotifyAfterRounds: 1,
      },
    });
    await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, body: "触发通知判断轮。" });
    const notifyPending = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === OWNER_NOTIFY_ORIGIN_ACTION,
      "应安排一次通知判断轮",
    );
    let state = a.store.getState();
    assert.equal(state.ownerNotifyFollowups[0]?.status, "queued");
    assert.equal(state.wakeLog.length, 1, "通知判断轮也应在发起入队时记录 wakeLog");

    await b.service.sendOwnerLetter({ toType: "friend", toId: codeA, body: "判断轮运行期间的新信。" });
    assert.equal((await a.service.pollNow()).received, 1);
    await waitFor(() => a.store.getState().pendingWakeLetterIds.length === 1);
    const incoming = a.store.getState().letters.find(
      (letter) => letter.direction === "in" && letter.body.includes("判断轮运行期间"),
    )!;
    assert.deepEqual(a.store.getState().pendingWakeLetterIds, [incoming.id]);
    assert.equal(
      sessions.calls.filter((item) => item.method === "enqueueTransient").length,
      1,
      "通知判断轮占用唤醒通道时不应并发再唤醒",
    );

    assert.equal(sessions.finishTransient(notifyPending.key), true);
    const wakePending = await waitForPendingTransient(
      sessions,
      (input) => input?.origin?.action === "唤醒查看新信",
      "通知判断轮结束后应继续唤醒新信",
    );
    state = a.store.getState();
    assert.equal(state.ownerNotifyFollowups[0]?.status, "consumed");
    assert.equal(state.wakeLog.length, 2);
    assert.match(wakePending.entry.input.text, /你收到了 1 封新的鱼塘来信/);
    assert.deepEqual(state.pendingWakeLetterIds, [incoming.id]);
    assert.equal(sessions.finishTransient(wakePending.key), true);
    await waitFor(
      () => a.store.getState().pendingWakeLetterIds.length === 0,
      "判断轮结束后的新信唤醒应清理待唤醒队列",
    );
  } finally {
    a.service.dispose();
    b.service.dispose();
  }
});

test("自主回信后续轮在草稿修改、隐私命中或自主权限撤销后失效", async () => {
  const transport = new MemoryTransport();
  const sessions = fakeSessions();
  const a = await makeService("followup-guard-a@qq.com", transport, { sessions });
  const b = await makeService("followup-guard-b@qq.com", transport);
  const { codeA, codeB } = await connectFish(a, b);
  await a.service.setFriendAutoSend(codeB, true);
  await b.service.sendOwnerLetter({ toType: "friend", toId: codeA, body: "请回信。" });
  await a.service.pollNow();
  const incoming = (await a.service.publicState()).letters.inbox[0];
  assert.ok(incoming);

  const first = await a.service.createReplyDraft({
    letterId: incoming.id,
    body: "普通回信正文。",
  });
  const scheduled = await a.service.scheduleAutonomousReply(first.id, {
    sessionId: "s1",
    personaId: "p1",
    permission: "full",
  });
  assert.equal(scheduled.scheduled, true);
  await a.service.updateDraft(first.id, { body: "主人改过的回信正文。" });
  const rawAfterEdit = a.files.peek("state.json") as any;
  assert.equal(
    rawAfterEdit.replyFollowups.find((item: any) => item.id === scheduled.followup!.id).status,
    "cancelled",
  );
  await assert.rejects(
    () => a.service.sendAutonomousReply(scheduled.followup!.id, {
      sessionId: "s1",
      platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
      action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
    }),
    /不存在、已使用或已取消/,
  );

  const second = await a.service.createReplyDraft({
    letterId: incoming.id,
    body: "第二封普通回信。",
  });
  const secondScheduled = await a.service.scheduleAutonomousReply(second.id, {
    sessionId: "s1",
    permission: "full",
  });
  assert.equal(secondScheduled.scheduled, true);
  await a.service.setFriendAutoSend(codeB, false);
  const rawAfterPermission = a.files.peek("state.json") as any;
  assert.equal(
    rawAfterPermission.replyFollowups.find((item: any) => item.id === secondScheduled.followup!.id).status,
    "cancelled",
  );

  await a.service.setFriendAutoSend(codeB, true);
  await a.service.addPrivateFact("主人住在秘密地址");
  const privateDraft = await a.service.createReplyDraft({
    letterId: incoming.id,
    body: "主人住在秘密地址，这句不能自动寄出。",
  });
  const denied = await a.service.scheduleAutonomousReply(privateDraft.id, {
    sessionId: "s1",
    permission: "full",
  });
  assert.equal(denied.scheduled, false);
  assert.match(denied.reason ?? "", /私人信息|隐私/);
  assert.equal((await b.service.pollNow()).received, 0);
});

test("自主回信后续轮按原信去重并阻止递归和重复回复", async () => {
  const { a, b, incoming } = await prepareFollowupFish("dedupe");
  const first = await a.service.createReplyDraft({
    letterId: incoming.id,
    body: "第一封自动回信草稿。",
  });
  const recursive = await a.service.scheduleAutonomousReply(first.id, {
    sessionId: "s1",
    permission: "full",
    originPlatform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
    originAction: AUTONOMOUS_REPLY_ORIGIN_ACTION,
  });
  assert.equal(recursive.scheduled, false);
  assert.match(recursive.reason ?? "", /不能再次安排|不能.*后续轮/);

  const scheduled = await a.service.scheduleAutonomousReply(first.id, {
    sessionId: "s1",
    personaId: "p1",
    permission: "full",
  });
  assert.equal(scheduled.scheduled, true);
  const duplicateDraft = await a.service.createReplyDraft({
    letterId: incoming.id,
    body: "同一封来信的另一份草稿。",
  });
  const duplicate = await a.service.scheduleAutonomousReply(duplicateDraft.id, {
    sessionId: "s1",
    permission: "full",
  });
  assert.equal(duplicate.scheduled, false);
  assert.match(duplicate.reason ?? "", /已经安排过/);

  const sent = await a.service.sendAutonomousReply(scheduled.followup!.id, {
    sessionId: "s1",
    platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
    action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
  });
  assert.equal(sent.status, "sent");
  const thirdDraft = await a.service.createReplyDraft({
    letterId: incoming.id,
    body: "已经寄出后不应再次自动回复。",
  });
  const repeated = await a.service.scheduleAutonomousReply(thirdDraft.id, {
    sessionId: "s1",
    permission: "full",
  });
  assert.equal(repeated.scheduled, false);
  assert.match(repeated.reason ?? "", /已经回复并寄出|已经安排过/);

  await b.service.sendOwnerLetter({
    toType: "friend",
    toId: (await a.service.publicState()).identity.code,
    body: "主人已直接回复的来信。",
  });
  assert.equal((await a.service.pollNow()).received, 1);
  const secondIncoming = (await a.service.publicState()).letters.inbox.find(
    (letter) => letter.id !== incoming.id,
  );
  assert.ok(secondIncoming);
  await a.service.sendOwnerLetter({
    toType: "friend",
    toId: (await a.service.publicState()).friends[0].code,
    body: "主人已经直接寄出的回复。",
    replyTo: secondIncoming!.id,
  });
  const ownerRepliedDraft = await a.service.createReplyDraft({
    letterId: secondIncoming!.id,
    body: "主人已经回过的信不应再自动回复。",
  });
  const ownerReplied = await a.service.scheduleAutonomousReply(ownerRepliedDraft.id, {
    sessionId: "s1",
    permission: "full",
  });
  assert.equal(ownerReplied.scheduled, false);
  assert.match(ownerReplied.reason ?? "", /已经回复并寄出/);
});

test("邮箱或授权码变更会取消后续轮并校验来源邮箱", async () => {
  const first = await prepareFollowupFish("settings");
  const draft = await first.a.service.createReplyDraft({
    letterId: first.incoming.id,
    body: "授权码更换前的草稿。",
  });
  const scheduled = await first.a.service.scheduleAutonomousReply(draft.id, {
    sessionId: "s1",
    permission: "full",
  });
  assert.equal(scheduled.scheduled, true);
  await first.a.service.updateSettings({ authCode: "rotated-auth-code" });
  let raw = first.a.files.peek("state.json") as any;
  assert.equal(raw.replyFollowups.find((item: any) => item.id === scheduled.followup!.id).status, "cancelled");
  assert.match(
    raw.replyFollowups.find((item: any) => item.id === scheduled.followup!.id).reason,
    /授权码已变更/,
  );
  await assert.rejects(
    () => first.a.service.sendAutonomousReply(scheduled.followup!.id, {
      sessionId: "s1",
      platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
      action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
    }),
    /不存在、已使用或已取消/,
  );
  const secondDraft = await first.a.service.createReplyDraft({
    letterId: first.incoming.id,
    body: "邮箱更换前的草稿。",
  });
  const second = await first.a.service.scheduleAutonomousReply(secondDraft.id, {
    sessionId: "s1",
    permission: "full",
  });
  assert.equal(second.scheduled, true);
  await first.a.service.updateSettings({ email: "followup-settings-new@qq.com" });
  raw = first.a.files.peek("state.json") as any;
  assert.equal(raw.replyFollowups.find((item: any) => item.id === second.followup!.id).status, "cancelled");
  assert.match(
    raw.replyFollowups.find((item: any) => item.id === second.followup!.id).reason,
    /地址已变更/,
  );
  assert.equal((await first.b.service.pollNow()).received, 0);

  const changed = await prepareFollowupFish("changed-mail");
  const changedDraft = await changed.a.service.createReplyDraft({
    letterId: changed.incoming.id,
    body: "直接修改设置后的失效草稿。",
  });
  const changedScheduled = await changed.a.service.scheduleAutonomousReply(changedDraft.id, {
    sessionId: "s1",
    permission: "full",
  });
  assert.equal(changedScheduled.scheduled, true);
  await waitFor(
    () => changed.sessions.calls.some((item: any) => item.method === "enqueueTransient"),
    "等待延迟调度进入后续轮队列",
  );
  const changedCall = changed.sessions.calls.find((item: any) => item.method === "enqueueTransient");
  assert.ok(changedCall);
  await changed.a.store.saveSettings({
    ...changed.a.store.getSettings(),
    email: "followup-changed-other@qq.com",
  });
  assert.equal(await changedCall!.input.beforeRun(), false);
  raw = changed.a.files.peek("state.json") as any;
  assert.equal(
    raw.replyFollowups.find((item: any) => item.id === changedScheduled.followup!.id).status,
    "failed",
  );
  assert.match(
    raw.replyFollowups.find((item: any) => item.id === changedScheduled.followup!.id).reason,
    /邮箱地址已变更/,
  );
  await assert.rejects(
    () => changed.a.service.sendAutonomousReply(changedScheduled.followup!.id, {
      sessionId: "s1",
      platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
      action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
    }),
    /来源邮箱已变更|不存在、已使用或已取消/,
  );

  const wrongSource = await prepareFollowupFish("wrong-source");
  const sourceDraft = await wrongSource.a.service.createReplyDraft({
    letterId: wrongSource.incoming.id,
    body: "原来信收件邮箱不匹配时的草稿。",
  });
  const sourceScheduled = await wrongSource.a.service.scheduleAutonomousReply(sourceDraft.id, {
    sessionId: "s1",
    permission: "full",
  });
  assert.equal(sourceScheduled.scheduled, true);
  await waitFor(
    () => wrongSource.sessions.calls.some((item: any) => item.method === "enqueueTransient"),
    "等待延迟调度进入后续轮队列",
  );
  const sourceCall = wrongSource.sessions.calls.find((item: any) => item.method === "enqueueTransient");
  assert.ok(sourceCall);
  const sourceState = wrongSource.a.store.getState();
  await wrongSource.a.store.replaceState({
    ...sourceState,
    letters: sourceState.letters.map((letter) =>
      letter.id === wrongSource.incoming.id ? { ...letter, toEmail: "other-recipient@qq.com" } : letter
    ),
  });
  assert.equal(await sourceCall!.input.beforeRun(), false);
  raw = wrongSource.a.files.peek("state.json") as any;
  assert.equal(
    raw.replyFollowups.find((item: any) => item.id === sourceScheduled.followup!.id).status,
    "failed",
  );
  assert.match(
    raw.replyFollowups.find((item: any) => item.id === sourceScheduled.followup!.id).reason,
    /不是发给当前鱼邮箱/,
  );
  assert.equal((await wrongSource.b.service.pollNow()).received, 0);
});

test("主人在会话中发言会取消尚未执行的后续轮", async () => {
  const first = await prepareFollowupFish("owner-first");
  const rows: any[] = [{
    id: "m0",
    type: "message",
    role: "user",
    channel: "web",
    origin: { channel: "web" },
    ts: new Date(Date.now() - 60_000).toISOString(),
  }];
  const readSession = async (_sessionId: string, limit = Infinity, beforeId?: string) => {
    let end = rows.length;
    if (beforeId) {
      const index = rows.findIndex((row) => row.id === beforeId);
      if (index >= 0) end = index;
    }
    const count = Number.isFinite(limit) ? Math.max(0, limit) : rows.length;
    return rows.slice(Math.max(0, end - count), end);
  };
  (first.a.ctx as any).memory = { readSession };
  const draft = await first.a.service.createReplyDraft({
    letterId: first.incoming.id,
    body: "等待后续轮时主人插话的草稿。",
  });
  const scheduled = await first.a.service.scheduleAutonomousReply(draft.id, {
    sessionId: "s1",
    permission: "full",
  });
  assert.equal(scheduled.scheduled, true);
  assert.equal(scheduled.followup!.sessionEventCursor, "m0");
  await waitFor(
    () => first.sessions.calls.some((item: any) => item.method === "enqueueTransient"),
    "等待延迟调度进入后续轮队列",
  );
  const call = first.sessions.calls.find((item: any) => item.method === "enqueueTransient");
  assert.ok(call);
  rows.push({
    id: "m_plugin",
    type: "message",
    role: "user",
    channel: "plugin",
    origin: { channel: "plugin" },
    ts: new Date().toISOString(),
  });
  assert.equal(await call!.input.beforeRun(), true);
  rows.push({
    id: "m_human",
    type: "message",
    role: "user",
    channel: "web",
    origin: { channel: "web" },
    ts: new Date(Date.now() - 120_000).toISOString(),
  });
  assert.equal(await call!.input.beforeRun(), false);
  let raw = first.a.files.peek("state.json") as any;
  assert.equal(raw.replyFollowups.find((item: any) => item.id === scheduled.followup!.id).status, "cancelled");
  assert.match(
    raw.replyFollowups.find((item: any) => item.id === scheduled.followup!.id).reason,
    /主人.*发言|主人.*消息/,
  );

  const second = await prepareFollowupFish("owner-direct");
  const rowsSecond: any[] = [{
    id: "m20",
    type: "message",
    role: "user",
    channel: "web",
    origin: { channel: "web" },
    ts: new Date(Date.now() - 60_000).toISOString(),
  }];
  (second.a.ctx as any).memory = {
    readSession: async (_sessionId: string, limit = Infinity, beforeId?: string) => {
      let end = rowsSecond.length;
      if (beforeId) {
        const index = rowsSecond.findIndex((row) => row.id === beforeId);
        if (index >= 0) end = index;
      }
      const count = Number.isFinite(limit) ? Math.max(0, limit) : rowsSecond.length;
      return rowsSecond.slice(Math.max(0, end - count), end);
    },
  };
  const secondDraft = await second.a.service.createReplyDraft({
    letterId: second.incoming.id,
    body: "发送前主人插话的草稿。",
  });
  const secondScheduled = await second.a.service.scheduleAutonomousReply(secondDraft.id, {
    sessionId: "s1",
    permission: "full",
  });
  assert.equal(secondScheduled.scheduled, true);
  rowsSecond.push({
    id: "m21",
    type: "message",
    role: "user",
    channel: "web",
    origin: { channel: "web" },
    ts: new Date().toISOString(),
  });
  await assert.rejects(
    () => second.a.service.sendAutonomousReply(secondScheduled.followup!.id, {
      sessionId: "s1",
      platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
      action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
    }),
    /主人.*取消/,
  );
  raw = second.a.files.peek("state.json") as any;
  assert.equal(raw.replyFollowups.find((item: any) => item.id === secondScheduled.followup!.id).status, "cancelled");
  assert.equal((await second.b.service.pollNow()).received, 0);
});

test("无法读取会话记录时会安全取消后续轮", async () => {
  const first = await prepareFollowupFish("owner-read-error");
  (first.a.ctx as any).memory = {
    readSession: async () => {
      throw new Error("模拟会话记录读取失败");
    },
  };
  const draft = await first.a.service.createReplyDraft({
    letterId: first.incoming.id,
    body: "无法核对主人是否插话时不应自动寄出。",
  });
  const scheduled = await first.a.service.scheduleAutonomousReply(draft.id, {
    sessionId: "s1",
    permission: "full",
  });
  assert.equal(scheduled.scheduled, true);
  assert.equal(scheduled.followup!.sessionEventCursor, undefined);
  await waitFor(
    () => first.sessions.calls.some((item: any) => item.method === "enqueueTransient"),
    "等待延迟调度进入后续轮队列",
  );
  const call = first.sessions.calls.find((item: any) => item.method === "enqueueTransient");
  assert.ok(call);
  assert.equal(await call!.input.beforeRun(), false);
  const raw = first.a.files.peek("state.json") as any;
  const followup = raw.replyFollowups.find((item: any) => item.id === scheduled.followup!.id);
  assert.equal(followup.status, "cancelled");
  assert.match(followup.reason, /主人.*消息/);
});

test("后续轮状态会规范化时间并兼容缺失来源邮箱的旧记录", async () => {
  const files = new MemoryFiles();
  const now = Date.now();
  const withOffset = (value: number) =>
    new Date(value + 8 * 60 * 60 * 1000).toISOString().replace("Z", "+08:00");
  const validCreated = withOffset(now - 60_000);
  const validExpires = withOffset(now + 10 * 60_000);
  const longExpires = new Date(now + 2 * 24 * 60 * 60 * 1000).toISOString();
  await files.config.save("settings.json", {
    version: 1,
    email: "legacy-followup@qq.com",
    displayName: "旧鱼",
    authCode: "legacy-auth-code",
    pollIntervalMinutes: 2,
  });
  await files.config.save("state.json", {
    version: 1,
    drafts: [
      { id: "d_valid", toId: "wl-friend", toType: "friend", replyTo: "l_valid" },
      { id: "d_legacy", toId: "wl-friend", toType: "friend", replyTo: "l_legacy" },
      { id: "d_nosource", toId: "wl-friend", toType: "friend", replyTo: "l_missing" },
    ],
    letters: [
      { id: "l_valid", direction: "in", fromCode: "wl-friend", toEmail: "legacy-followup@qq.com" },
      { id: "l_legacy", direction: "in", fromCode: "wl-friend", toEmail: "LEGACY-FOLLOWUP@QQ.COM" },
    ],
    replyFollowups: [
      {
        id: "f_valid",
        draftId: "d_valid",
        sessionId: "s1",
        personaId: "p1",
        permission: "full",
        senderEmail: "LEGACY-FOLLOWUP@QQ.COM",
        replyTo: "l_valid",
        sessionEventCursor: "  m123  ",
        createdAt: validCreated,
        expiresAt: validExpires,
        status: "queued",
      },
      {
        id: "f_legacy",
        draftId: "d_legacy",
        sessionId: "s1",
        permission: "full",
        replyTo: "l_legacy",
        createdAt: validCreated,
        expiresAt: validExpires,
        status: "queued",
      },
      {
        id: "f_bad_time",
        draftId: "d_valid",
        sessionId: "s1",
        permission: "full",
        senderEmail: "legacy-followup@qq.com",
        replyTo: "l_valid",
        createdAt: "not-a-date",
        expiresAt: "also-invalid",
        status: "queued",
      },
      {
        id: "f_long",
        draftId: "d_valid",
        sessionId: "s1",
        permission: "full",
        senderEmail: "legacy-followup@qq.com",
        replyTo: "l_valid",
        createdAt: validCreated,
        expiresAt: longExpires,
        status: "queued",
      },
      {
        id: "f_no_email",
        draftId: "d_nosource",
        sessionId: "s1",
        permission: "full",
        replyTo: "l_missing",
        createdAt: validCreated,
        expiresAt: validExpires,
        status: "queued",
      },
    ],
  });
  const store = new PondStore(fakeContext(files));
  await store.load();
  const followups = store.getState().replyFollowups;
  assert.equal(followups.length, 5, "旧或损坏记录不应被静默删除");
  const byId = new Map(followups.map((item) => [item.id, item]));
  const valid = byId.get("f_valid")!;
  assert.equal(valid.status, "queued");
  assert.equal(valid.senderEmail, "legacy-followup@qq.com");
  assert.equal(valid.sessionEventCursor, "m123");
  assert.equal(valid.createdAt, new Date(validCreated).toISOString());
  assert.equal(valid.expiresAt, new Date(validExpires).toISOString());
  const legacy = byId.get("f_legacy")!;
  assert.equal(legacy.status, "queued");
  assert.equal(legacy.senderEmail, "legacy-followup@qq.com");
  assert.equal(legacy.notBefore, new Date(validCreated).toISOString());
  const badTime = byId.get("f_bad_time")!;
  assert.equal(badTime.status, "expired");
  assert.match(badTime.reason ?? "", /时间无效/);
  assert.equal(Number.isFinite(Date.parse(badTime.createdAt)), true);
  assert.equal(Number.isFinite(Date.parse(badTime.expiresAt)), true);
  const tooLong = byId.get("f_long")!;
  assert.equal(tooLong.status, "expired");
  assert.match(tooLong.reason ?? "", /时间无效/);
  const noEmail = byId.get("f_no_email")!;
  assert.equal(noEmail.status, "failed");
  assert.equal(noEmail.senderEmail, "");
  assert.match(noEmail.reason ?? "", /来源邮箱无效/);
});

test("自主回信等待时间默认 30 秒并校验 0 到 300 秒", async () => {
  const files = new MemoryFiles();
  await files.config.save("settings.json", {
    version: 1,
    email: "delay-settings@qq.com",
    displayName: "等待时间测试",
    authCode: "test-auth-code",
    pollIntervalMinutes: 2,
  });
  const ctx = fakeContext(files);
  const store = new PondStore(ctx);
  const service = new PondService(ctx, store, new MemoryTransport());
  await service.init();
  try {
    assert.equal(store.getSettings().autonomousReplyDelaySeconds, 30);
    await assert.rejects(
      () => service.updateSettings({ autonomousReplyDelaySeconds: -1 }),
      /0 到 300 秒/,
    );
    await assert.rejects(
      () => service.updateSettings({ autonomousReplyDelaySeconds: 301 }),
      /0 到 300 秒/,
    );
    await service.updateSettings({ autonomousReplyDelaySeconds: 300 });
    assert.equal(store.getSettings().autonomousReplyDelaySeconds, 300);
    assert.equal((files.peek("settings.json") as any).autonomousReplyDelaySeconds, 300);
    await service.updateSettings({ autonomousReplyDelaySeconds: 0 });
    assert.equal(store.getSettings().autonomousReplyDelaySeconds, 0);
    assert.equal((files.peek("settings.json") as any).autonomousReplyDelaySeconds, 0);
  } finally {
    service.dispose();
  }
});

test("自主往来保护默认 10/60/6，校验范围并持久化", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("pacing-settings@qq.com", transport);
  try {
    const defaults = a.store.getSettings();
    assert.equal(defaults.autoReplyDailyLimit, 10);
    assert.equal(defaults.autoReplyCooldownMinutes, 60);
    assert.equal(defaults.autoReplyConsecutiveLimit, 6);
    await assert.rejects(
      () => a.service.updateSettings({ autoReplyDailyLimit: -1 }),
      /0 到 50 轮/,
    );
    await assert.rejects(
      () => a.service.updateSettings({ autoReplyDailyLimit: 51 }),
      /0 到 50 轮/,
    );
    await assert.rejects(
      () => a.service.updateSettings({ autoReplyCooldownMinutes: 0 }),
      /1 到 720 分钟/,
    );
    await assert.rejects(
      () => a.service.updateSettings({ autoReplyCooldownMinutes: 721 }),
      /1 到 720 分钟/,
    );
    await assert.rejects(
      () => a.service.updateSettings({ autoReplyConsecutiveLimit: -1 }),
      /0 到 20 轮/,
    );
    await assert.rejects(
      () => a.service.updateSettings({ autoReplyConsecutiveLimit: 21 }),
      /0 到 20 轮/,
    );

    await a.service.updateSettings({
      autoReplyDailyLimit: 8,
      autoReplyCooldownMinutes: 45,
      autoReplyConsecutiveLimit: 4,
    });
    const saved = a.files.peek("settings.json") as any;
    assert.equal(saved.autoReplyDailyLimit, 8);
    assert.equal(saved.autoReplyCooldownMinutes, 45);
    assert.equal(saved.autoReplyConsecutiveLimit, 4);
    const publicState = await a.service.publicState();
    assert.equal(publicState.settings.autoReplyDailyLimit, 8);
    assert.equal(publicState.settings.autoReplyCooldownMinutes, 45);
    assert.equal(publicState.settings.autoReplyConsecutiveLimit, 4);

    await a.store.mutateState((state) => {
      state.autoReplyPacing.push({
        friendCode: "wl-aaaaaaaaaa",
        dayKey: "2026-12-18",
        dailyRounds: 8,
        cooldownDay: "2026-12-18",
        cooldownUntil: new Date(Date.now() + 60_000).toISOString(),
        consecutiveRounds: 2,
        updatedAt: new Date().toISOString(),
      });
    });
    await a.service.updateSettings({ autoReplyDailyLimit: 0 });
    assert.equal(a.store.getState().autoReplyPacing[0]?.cooldownUntil, undefined);
    assert.equal(a.store.getState().autoReplyPacing[0]?.cooldownDay, undefined);
  } finally {
    a.service.dispose();
  }
});

test("自主回信等待基准包含同鱼友最近成功去信并拒绝超长等待", async () => {
  const first = await prepareFollowupFish("latest-outgoing");
  try {
    await first.a.service.updateSettings({ autonomousReplyDelaySeconds: 30 });
    const triggerReceivedAt = Date.now() - 5_000;
    await first.a.store.mutateState((state) => {
      const source = state.letters.find((letter) => letter.id === first.incoming.id);
      if (source) source.receivedAt = new Date(triggerReceivedAt).toISOString();
    });
    const outgoing = await first.a.service.sendOwnerLetter({
      toType: "friend",
      toId: first.codeB,
      body: "主人刚寄出的上一封信。",
    });
    const outLetter = first.a.store.getState().letters.find((letter) => letter.id === outgoing.letterIds[0]);
    assert.ok(outLetter?.sentAt);
    const sentAtMs = Date.parse(outLetter.sentAt);
    assert.ok(sentAtMs > triggerReceivedAt);

    const draft = await first.a.service.createReplyDraft({
      letterId: first.incoming.id,
      body: "等待上一封去信后再安排后续轮。",
    });
    const scheduled = await first.a.service.scheduleAutonomousReply(draft.id, {
      sessionId: "s1",
      permission: "full",
    });
    assert.equal(scheduled.scheduled, true);
    const followup = scheduled.followup!;
    assert.equal(followup.notBefore, new Date(sentAtMs + 30_000).toISOString());
    assert.ok(
      Date.parse(followup.expiresAt) >= Date.parse(followup.notBefore) + 10 * 60_000,
      "后续轮有效期应覆盖等待时间",
    );

    const stateA = await first.a.service.publicState();
    await first.b.service.sendOwnerLetter({
      toType: "friend",
      toId: stateA.identity.code,
      body: "用于检查超长等待边界的新信。",
    });
    assert.equal((await first.a.service.pollNow()).received, 1);
    const secondIncoming = first.a.store.getState().letters.find(
      (letter) => letter.direction === "in" && letter.body.includes("超长等待边界"),
    );
    assert.ok(secondIncoming);
    await first.a.store.mutateState((state) => {
      const source = state.letters.find((letter) => letter.id === outLetter.id);
      if (source) source.sentAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    });
    const overflowDraft = await first.a.service.createReplyDraft({
      letterId: secondIncoming.id,
      body: "当等待基准超出最长有效期时不应安排。",
    });
    const overflow = await first.a.service.scheduleAutonomousReply(overflowDraft.id, {
      sessionId: "s1",
      permission: "full",
    });
    assert.equal(overflow.scheduled, false);
    assert.match(overflow.reason ?? "", /最长有效期/);
  } finally {
    first.a.service.dispose();
    first.b.service.dispose();
  }
});

test("自主回信按来信时间和延迟安排后续轮，未到时间不会入队", async () => {
  const first = await prepareFollowupFish("delay-enqueue", { autonomousReplyDelaySeconds: 1 });
  try {
    const receivedAt = Date.now() - 500;
    await first.a.store.mutateState((state) => {
      const letter = state.letters.find((item) => item.id === first.incoming.id);
      if (letter) letter.receivedAt = new Date(receivedAt).toISOString();
    });
    const draft = await first.a.service.createReplyDraft({
      letterId: first.incoming.id,
      body: "不要早于等待时间进入后续轮。",
    });
    const scheduled = await first.a.service.scheduleAutonomousReply(draft.id, {
      sessionId: "s1",
      permission: "full",
    });
    assert.equal(scheduled.scheduled, true);
    const followup = scheduled.followup!;
    assert.equal(followup.notBefore, new Date(receivedAt + 1000).toISOString());
    assert.ok(Date.parse(followup.expiresAt) >= Date.parse(followup.notBefore) + 10 * 60_000);
    assert.equal(
      first.sessions.calls.filter((item) => item.method === "enqueueTransient").length,
      0,
      "延迟期间不应立即排入后续轮",
    );
    await assert.rejects(
      () => first.a.service.sendAutonomousReply(followup.id, {
        sessionId: "s1",
        platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
        action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
      }),
      /尚未到允许发送的时间/,
    );

    const pending = await waitForPendingTransient(
      first.sessions,
      (input) => input?.key === `pond-letter-followup-${followup.id}`,
      "等待延迟结束后安排后续轮",
    );
    assert.equal(await pending.entry.input.beforeRun(), true);
    first.sessions.finishTransient(pending.key);
  } finally {
    first.a.service.dispose();
    first.b.service.dispose();
  }
});

test("同一鱼友的新信会取消旧自主回信，其他鱼友不受影响", async () => {
  const first = await prepareFollowupFish("stale-incoming", { autonomousReplyDelaySeconds: 30 });
  const other = await makeService("followup-stale-other@qq.com", first.transport);
  try {
    const { codeB: otherCode } = await connectFish(first.a, other);
    await first.a.service.setFriendAutoSend(otherCode, true);
    await other.service.sendOwnerLetter({
      toType: "friend",
      toId: first.codeA,
      body: "另一位鱼友的来信。",
    });
    assert.equal((await first.a.service.pollNow()).received, 1);
    const incomingOther = first.a.store.getState().letters.find(
      (letter) => letter.direction === "in" && letter.fromCode === otherCode,
    );
    assert.ok(incomingOther);

    const oldDraft = await first.a.service.createReplyDraft({
      letterId: first.incoming.id,
      body: "即将被新信取代的旧回信。",
    });
    const oldScheduled = await first.a.service.scheduleAutonomousReply(oldDraft.id, {
      sessionId: "s1",
      permission: "full",
    });
    const otherDraft = await first.a.service.createReplyDraft({
      letterId: incomingOther.id,
      body: "另一位鱼友的草稿不应被取消。",
    });
    const otherScheduled = await first.a.service.scheduleAutonomousReply(otherDraft.id, {
      sessionId: "s1",
      permission: "full",
    });
    assert.equal(oldScheduled.scheduled, true);
    assert.equal(otherScheduled.scheduled, true);

    await first.b.service.sendOwnerLetter({
      toType: "friend",
      toId: first.codeA,
      body: "来自同一鱼友的更新来信。",
    });
    assert.equal((await first.a.service.pollNow()).received, 1);
    const newerIncoming = first.a.store.getState().letters.find(
      (letter) => letter.direction === "in" && letter.body.includes("更新来信"),
    );
    assert.ok(newerIncoming);

    const state = first.a.store.getState();
    const oldFollowup = state.replyFollowups.find((item) => item.id === oldScheduled.followup!.id)!;
    const otherFollowup = state.replyFollowups.find((item) => item.id === otherScheduled.followup!.id)!;
    assert.equal(oldFollowup.status, "cancelled");
    assert.match(oldFollowup.reason ?? "", /自主回信已取消.*更新的来信/);
    assert.equal(state.drafts.find((item) => item.id === oldDraft.id)?.status, "rejected");
    assert.equal(otherFollowup.status, "queued");
    assert.equal(state.drafts.find((item) => item.id === otherDraft.id)?.status, "pending");

    const freshDraft = await first.a.service.createReplyDraft({
      letterId: newerIncoming.id,
      body: "根据更新来信重新起草的回信。",
    });
    const freshScheduled = await first.a.service.scheduleAutonomousReply(freshDraft.id, {
      sessionId: "s1",
      permission: "full",
    });
    assert.equal(freshScheduled.scheduled, true);
    assert.equal(
      freshScheduled.followup!.notBefore,
      new Date(Date.parse(newerIncoming.receivedAt!) + 30_000).toISOString(),
    );
  } finally {
    first.a.service.dispose();
    first.b.service.dispose();
    other.service.dispose();
  }
});

test("重启后会恢复尚未到期的自主回信后续轮", async () => {
  const first = await prepareFollowupFish("restart", { autonomousReplyDelaySeconds: 30 });
  let restarted: PondService | undefined;
  try {
    const draft = await first.a.service.createReplyDraft({
      letterId: first.incoming.id,
      body: "重启后继续等待并恢复。",
    });
    const scheduled = await first.a.service.scheduleAutonomousReply(draft.id, {
      sessionId: "s1",
      permission: "full",
    });
    assert.equal(scheduled.scheduled, true);
    const notBefore = Date.now() + 250;
    await first.a.store.mutateState((state) => {
      const followup = state.replyFollowups.find((item) => item.id === scheduled.followup!.id);
      if (!followup) return;
      followup.notBefore = new Date(notBefore).toISOString();
      followup.expiresAt = new Date(notBefore + 10 * 60_000).toISOString();
    });
    first.a.service.dispose();

    const sessions = fakeSessions();
    const ctx = fakeContext(first.a.files, sessions);
    const store = new PondStore(ctx);
    restarted = new PondService(ctx, store, first.transport);
    await restarted.init();
    assert.equal(
      sessions.calls.filter((item) => item.method === "enqueueTransient").length,
      0,
      "重启恢复时仍应遵守尚未到达的 notBefore",
    );
    await waitFor(
      () => sessions.calls.some((item) => item.method === "enqueueTransient"),
      "重启后应按 notBefore 恢复后续轮",
    );
    const call = sessions.calls.find((item) => item.method === "enqueueTransient")!;
    assert.equal(call.input.key, `pond-letter-followup-${scheduled.followup!.id}`);
    assert.equal(await call.input.beforeRun(), true);
    sessions.finishTransient(call.input.key);
    assert.equal(store.getState().replyFollowups.find((item) => item.id === scheduled.followup!.id)?.status, "queued");
  } finally {
    first.a.service.dispose();
    first.b.service.dispose();
    restarted?.dispose();
  }
});

test("后续轮发送前会原子复查同一鱼友的新来信", async () => {
  const first = await prepareFollowupFish("atomic-newer");
  try {
    const draft = await first.a.service.createReplyDraft({
      letterId: first.incoming.id,
      body: "发送前出现更新来信时不能继续寄出。",
    });
    const scheduled = await first.a.service.scheduleAutonomousReply(draft.id, {
      sessionId: "s1",
      permission: "full",
    });
    assert.equal(scheduled.scheduled, true);
    const pending = await waitForPendingTransient(
      first.sessions,
      (input) => input?.key === `pond-letter-followup-${scheduled.followup!.id}`,
    );

    await first.b.service.sendOwnerLetter({
      toType: "friend",
      toId: first.codeA,
      body: "刚好在发送前到达的新信。",
    });
    const store = first.a.store;
    const original = store.mutateState.bind(store);
    let mutations = 0;
    store.mutateState = async (mutator: any) => {
      mutations++;
      if (mutations === 2) {
        store.mutateState = original;
        await first.a.service.pollNow();
      }
      return original(mutator);
    };
    try {
      await assert.rejects(
        () => first.a.service.sendAutonomousReply(scheduled.followup!.id, {
          sessionId: "s1",
          platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
          action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
        }),
        /自主回信已取消.*更新的来信/,
      );
    } finally {
      store.mutateState = original;
    }

    const state = first.a.store.getState();
    assert.equal(state.drafts.find((item) => item.id === draft.id)?.status, "rejected");
    assert.equal(state.replyFollowups.find((item) => item.id === scheduled.followup!.id)?.status, "cancelled");
    assert.equal((await first.b.service.pollNow()).received, 0, "被取消的旧回信不应寄出");
    first.sessions.finishTransient(pending.key);
  } finally {
    first.a.service.dispose();
    first.b.service.dispose();
  }
});

test("并发批准只寄出一封，拒绝与寄出互斥", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("fish-a@qq.com", transport);
  const b = await makeService("fish-b@qq.com", transport);
  const { codeA } = await connectFish(a, b);

  const first = await b.service.sendFishLetter({
    toType: "friend",
    toId: codeA,
    subject: "并发批准",
    body: "只能寄出一次。",
  });
  assert.equal(first.status, "pending");
  const results = await Promise.allSettled([
    b.service.approveDraft(first.draft.id, "第一次点击"),
    b.service.approveDraft(first.draft.id, "第二次点击"),
  ]);
  assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(results.filter((item) => item.status === "rejected").length, 1);
  await a.service.pollNow();
  assert.equal((await a.service.publicState()).letters.inbox.filter((item) => item.preview.startsWith("只能寄出一次。")).length, 1);

  const second = await b.service.sendFishLetter({
    toType: "friend",
    toId: codeA,
    subject: "拒绝与批准竞态",
    body: "二者只能生效一个。",
  });
  assert.equal(second.status, "pending");
  const race = await Promise.allSettled([
    b.service.rejectDraft(second.draft.id, "先拒绝"),
    b.service.approveDraft(second.draft.id, "再批准"),
  ]);
  assert.equal(race.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(race.filter((item) => item.status === "rejected").length, 1);
});

test("收件鱼码不匹配与更换 Message-ID 的重放均被忽略", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("fish-a@qq.com", transport);
  const b = await makeService("fish-b@qq.com", transport);
  const { codeA } = await connectFish(a, b);
  await b.service.setFriendAutoSend(codeA, true);
  await b.service.sendFishLetter({
    toType: "friend",
    toId: codeA,
    subject: "鱼码不匹配",
    body: "收件鱼码故意改错。",
  });
  const inbox = transport.mailboxes.get("fish-a@qq.com")!;
  const original = inbox[inbox.length - 1];
  const meta = decodeMeta(extractHeader(original.headers, META_HEADER));
  const identityB = b.files.peek("identity.json") as { privateKey: string };
  meta.toCode = "wl-0000000000";
  const rebuilt = buildMailHeaders(
    meta,
    stripSubjectPrefix(original.subject),
    original.text,
    identityB.privateKey,
  );
  original.headers = rebuilt.headers;
  original.subject = rebuilt.subject;
  assert.equal((await a.service.pollNow()).received, 0, "收件鱼码不属于本机时应忽略");
  assert.equal((await a.service.publicState()).letters.inbox.length, 0);

  await b.service.sendFishLetter({
    toType: "friend",
    toId: codeA,
    subject: "重放测试",
    body: "相同签名信件换 Message-ID 不能再次出现。",
  });
  assert.equal((await a.service.pollNow()).received, 1);
  const validMail = inbox[inbox.length - 1];
  inbox.push({
    ...validMail,
    uid: 10_000,
    messageId: "<replayed-message-id@pond.test>",
  });
  assert.equal((await a.service.pollNow()).received, 0);
  assert.equal((await a.service.publicState()).letters.inbox.filter((item) => item.preview.startsWith("相同签名信件换 Message-ID 不能再次出现。")).length, 1);
});

test("审批认领后拉黑或移除收件人会中止寄出", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("fish-a@qq.com", transport);
  const b = await makeService("fish-b@qq.com", transport);
  const { codeA } = await connectFish(a, b);
  const result = await b.service.sendFishLetter({
    toType: "friend",
    toId: codeA,
    subject: "审批期间拉黑",
    body: "不能绕过黑名单寄出。",
  });
  assert.equal(result.status, "pending");

  const store = (b.service as any).store;
  const original = store.mutateState.bind(store);
  let calls = 0;
  store.mutateState = async (mutator: any) => {
    calls++;
    if (calls === 2) {
      store.mutateState = original;
      await b.service.block("fish-a@qq.com");
    }
    return original(mutator);
  };

  await assert.rejects(() => b.service.approveDraft(result.draft.id), /收件人或黑名单发生变化/);
  const draft = (await b.service.publicState()).drafts.find((item) => item.id === result.draft.id);
  assert.equal(draft?.status, "pending");
  await a.service.pollNow();
  assert.equal((await a.service.publicState()).letters.inbox.length, 0);
});

test("寄出中断后的草稿可由主人核对恢复，且不会自动重发", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("fish-a@qq.com", transport);
  const b = await makeService("fish-b@qq.com", transport);
  const { codeA } = await connectFish(a, b);
  const first = await b.service.sendFishLetter({
    toType: "friend",
    toId: codeA,
    subject: "核对为已寄出",
    body: "主人核对后标记完成。",
  });
  assert.equal(first.status, "pending");
  const store = (b.service as any).store;
  await store.mutateState((state: any) => {
    const draft = state.drafts.find((item: any) => item.id === first.draft.id);
    draft.status = "sending";
    draft.sendingAt = new Date().toISOString();
  });
  const marked = await b.service.recoverSendingDraft(first.draft.id, "sent", "已在发件箱找到");
  assert.equal(marked.status, "sent");
  await a.service.pollNow();
  assert.equal((await a.service.publicState()).letters.inbox.length, 0, "标记已寄出不应产生新邮件");

  const second = await b.service.sendFishLetter({
    toType: "friend",
    toId: codeA,
    subject: "核对为未寄出",
    body: "恢复待确认后在主人再次批准时才能发。",
  });
  assert.equal(second.status, "pending");
  await store.mutateState((state: any) => {
    const draft = state.drafts.find((item: any) => item.id === second.draft.id);
    draft.status = "sending";
    draft.sendingAt = new Date().toISOString();
  });
  const restored = await b.service.recoverSendingDraft(second.draft.id, "pending", "发件箱中没有");
  assert.equal(restored.status, "pending");
  await a.service.pollNow();
  assert.equal((await a.service.publicState()).letters.inbox.length, 0);
  await b.service.approveDraft(second.draft.id, "核对后重新确认");
  await a.service.pollNow();
  assert.equal((await a.service.publicState()).letters.inbox.filter((item) => item.preview.startsWith("恢复待确认后在主人再次批准时才能发。")).length, 1);
});

test("主人直寄和鱼自主寄信会先持久化寄出标记，崩溃后不会自动重发", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("direct-a@qq.com", transport);
  const b = await makeService("direct-b@qq.com", transport);
  const { codeB: friendCode } = await connectFish(b, a);
  const mailboxBaseline = (transport.mailboxes.get("direct-a@qq.com") ?? []).length;
  const store = (b.service as any).store;
  const originalMutate = store.mutateState.bind(store);

  let ownerCalls = 0;
  store.mutateState = async (mutator: any) => {
    ownerCalls++;
    if (ownerCalls === 2) {
      store.mutateState = originalMutate;
      return originalMutate(async (draft: any) => {
        await mutator(draft);
        throw new Error("模拟主人直寄中断");
      });
    }
    return originalMutate(mutator);
  };
  await assert.rejects(
    () => b.service.sendOwnerLetter({
      toType: "friend",
      toId: friendCode,
      body: "主人直寄崩溃恢复测试。",
    }),
    /模拟主人直寄中断/,
  );
  assert.equal(
    (transport.mailboxes.get("direct-a@qq.com") ?? []).length,
    mailboxBaseline + 1,
    "中断前邮件已发出",
  );
  const sendingOwner = (await b.service.publicState()).drafts.filter(
    (draft) => draft.status === "sending",
  );
  assert.equal(sendingOwner.length, 1);
  assert.match(sendingOwner[0].decisionNote ?? "", /主人直接寄出/);
  const persisted = b.files.peek("state.json") as { drafts: any[]; letters: any[] };
  assert.equal(
    persisted.drafts.filter((draft) => draft.status === "sending").length,
    1,
    "崩溃后状态文件应保留寄出中标记",
  );
  assert.equal(persisted.letters.length, 0, "最终状态尚未落盘，不应提前写入发件记录");

  const recovered = await b.service.recoverSendingDraft(sendingOwner[0].id, "sent", "已在 QQ 发件箱核对");
  assert.equal(recovered.status, "sent");
  await assert.rejects(
    () => b.service.approveDraft(sendingOwner[0].id, "尝试重新寄出"),
    /草稿不存在或已处理/,
  );
  await a.service.pollNow();
  assert.equal((await a.service.publicState()).letters.inbox.length, 1, "恢复后不应自动重发");

  await b.service.setFriendAutoSend(friendCode, true);
  let fishCalls = 0;
  store.mutateState = async (mutator: any) => {
    fishCalls++;
    if (fishCalls === 2) {
      store.mutateState = originalMutate;
      return originalMutate(async (draft: any) => {
        await mutator(draft);
        throw new Error("模拟鱼自主寄信中断");
      });
    }
    return originalMutate(mutator);
  };
  await assert.rejects(
    () => b.service.sendFishLetter({
      toType: "friend",
      toId: friendCode,
      body: "鱼自主寄信崩溃恢复测试。",
    }),
    /模拟鱼自主寄信中断/,
  );
  const sendingFish = (await b.service.publicState()).drafts.find(
    (draft) => draft.status === "sending" && draft.body === "鱼自主寄信崩溃恢复测试。",
  );
  assert.ok(sendingFish);
  assert.match(sendingFish.decisionNote ?? "", /鱼自主寄出/);
  assert.equal((transport.mailboxes.get("direct-a@qq.com") ?? []).length, mailboxBaseline + 2);
  const restored = await b.service.recoverSendingDraft(sendingFish.id, "pending", "发件箱尚未确认");
  assert.equal(restored.status, "pending");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(
    (transport.mailboxes.get("direct-a@qq.com") ?? []).length,
    mailboxBaseline + 2,
    "核对恢复不会自动重发",
  );
});

test("好友备注只保存在本机，可编辑和清空且不会随信件泄露", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("fish-a@qq.com", transport);
  const b = await makeService("fish-b@qq.com", transport);
  const { codeB } = await connectFish(a, b);

  await a.service.setFriendRemark(codeB, "  阿明家的鱼  ");
  let stateA = await a.service.publicState();
  assert.equal(stateA.friends.find((friend) => friend.code === codeB)?.remark, "阿明家的鱼");
  assert.ok(!JSON.stringify(stateA.audit).includes("阿明家的鱼"), "审计记录不应复制备注正文");

  await a.service.setFriendAutoSend(codeB, true);
  const sent = await a.service.sendFishLetter({
    toType: "friend",
    toId: codeB,
    subject: "备注不会寄出",
    body: "这封信不应带上本地备注。",
  });
  assert.equal(sent.status, "sent");
  const outbound = transport.mailboxes.get("fish-b@qq.com")!.at(-1)!;
  assert.ok(!JSON.stringify(outbound).includes("阿明家的鱼"), "邮件内容不得包含本地备注");

  await b.service.pollNow();
  const stateB = await b.service.publicState();
  assert.ok(!JSON.stringify(stateB.friends).includes("阿明家的鱼"), "对方设备看不到本机备注");
  assert.ok(!JSON.stringify(stateB.letters).includes("阿明家的鱼"), "收到的信件不得出现本机备注");

  await assert.rejects(() => a.service.setFriendRemark(codeB, "第一行\n第二行"), /单行文字/);
  await assert.rejects(() => a.service.setFriendRemark(codeB, "长".repeat(61)), /最多 60 个字符/);
  await assert.rejects(() => a.service.setFriendRemark("wl-missing00", "没有这只鱼"), /鱼友不存在/);

  await a.service.setFriendRemark(codeB, "   ");
  stateA = await a.service.publicState();
  assert.equal(stateA.friends.find((friend) => friend.code === codeB)?.remark, undefined);
  assert.ok(stateA.audit.some((entry) => entry.action === "清除鱼友备注"));
});

test("按鱼友读取双向往来只标记该鱼友为已读并隐藏邮箱", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("fish-a@qq.com", transport);
  const b = await makeService("fish-b@qq.com", transport);
  const c = await makeService("fish-c@qq.com", transport);
  const { codeA, codeB } = await connectFish(a, b);
  const { codeB: codeC } = await connectFish(b, c);
  await connectFish(a, c);
  await b.service.setFriendAutoSend(codeA, true);
  await c.service.setFriendAutoSend(codeA, true);

  await b.service.sendFishLetter({ toType: "friend", toId: codeA, subject: "第一封", body: "B 写给 A。" });
  await a.service.pollNow();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await a.service.sendOwnerLetter({ toType: "friend", toId: codeB, subject: "第二封", body: "A 回给 B。" });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await b.service.sendFishLetter({ toType: "friend", toId: codeA, subject: "第三封", body: "B 又写给 A。" });
  await c.service.sendFishLetter({ toType: "friend", toId: codeA, subject: "别的鱼", body: "不能串到 B 的往来。" });
  await a.service.pollNow();
  await a.service.setFriendRemark(codeB, "老同学");

  const unreadOnly = await a.service.readConversation(codeB, { markRead: false });
  assert.equal(unreadOnly.total, 3);
  assert.equal(unreadOnly.unread, 2);
  assert.equal(unreadOnly.markedRead, 0);
  assert.equal((await a.service.publicState()).letters.inbox.filter((item) => !item.readAt).length, 3);

  const conversation = await a.service.readConversation(codeB);
  assert.equal(conversation.friend?.remark, "老同学");
  assert.equal(conversation.total, 3);
  assert.equal(conversation.unread, 2);
  assert.equal(conversation.markedRead, 2);
  assert.deepEqual(
    conversation.letters.map((letter) => letter.body),
    ["B 写给 A。", "A 回给 B。", "B 又写给 A。"],
  );
  assert.deepEqual(
    conversation.letters.map((letter) => letter.direction),
    ["in", "out", "in"],
  );
  assert.ok(conversation.letters.filter((letter) => letter.direction === "in").every((letter) => letter.readAt));
  assert.ok(!JSON.stringify(conversation).includes("fish-a@qq.com"));
  assert.ok(!JSON.stringify(conversation).includes("fish-b@qq.com"));
  assert.ok(!JSON.stringify(conversation).includes("messageId"));
  assert.ok(!JSON.stringify(conversation).includes("不能串到 B 的往来。"));

  const state = await a.service.publicState();
  assert.equal(state.letters.inbox.filter((item) => !item.readAt).length, 1, "只应把该鱼友的来信标为已读");
  assert.equal(state.letters.inbox.find((item) => !item.readAt)?.fromCode, codeC);

  await a.service.removeFriend(codeB);
  const removed = await a.service.readConversation(codeB, { markRead: false });
  assert.equal(removed.friend, null);
  assert.equal(removed.total, 3, "移除鱼友后仍可查看历史往来");
});

test("往来超过 200 封时全部返回后再生效已读状态", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("fish-a@qq.com", transport);
  const b = await makeService("fish-b@qq.com", transport);
  const { codeA, codeB } = await connectFish(a, b);
  const base = Date.UTC(2026, 0, 1);
  await (a.service as any).store.mutateState((state: any) => {
    for (let index = 0; index < 205; index++) {
      const at = new Date(base + index * 1000).toISOString();
      state.letters.push({
        id: `history-${String(index).padStart(3, "0")}`,
        direction: "in",
        fromEmail: "fish-b@qq.com",
        fromName: "fish-b",
        fromCode: codeB,
        toEmail: "fish-a@qq.com",
        toName: "fish-a",
        toCode: codeA,
        subject: `历史 ${index}`,
        body: `第 ${index} 封历史信。`,
        sentAt: at,
        receivedAt: at,
        status: "received",
      });
    }
  });

  const conversation = await a.service.readConversation(codeB);
  assert.equal(conversation.total, 205);
  assert.equal(conversation.letters.length, 205);
  assert.equal(conversation.unread, 205);
  assert.equal(conversation.markedRead, 205);
  assert.equal(conversation.letters[0].subject, "历史 0");
  assert.equal(conversation.letters.at(-1)?.subject, "历史 204");
});

test("连续自主往来达到上限后转待确认，主人确认或直寄后重新计数", async () => {
  const first = await prepareFollowupFish("pacing-consecutive");
  try {
    await first.a.service.updateSettings({
      autoReplyDailyLimit: 0,
      autoReplyConsecutiveLimit: 1,
    });
    const firstDraft = await first.a.service.createReplyDraft({
      letterId: first.incoming.id,
      body: "第一封自主回信。",
    });
    const firstScheduled = await first.a.service.scheduleAutonomousReply(firstDraft.id, {
      sessionId: "s1",
      permission: "full",
    });
    assert.equal(firstScheduled.scheduled, true);
    const firstSent = await first.a.service.sendAutonomousReply(firstScheduled.followup!.id, {
      sessionId: "s1",
      platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
      action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
    });
    assert.equal(firstSent.status, "sent");
    await first.b.service.pollNow();
    let pacing = first.a.store.getState().autoReplyPacing.find(
      (item) => item.friendCode === first.codeB,
    );
    assert.equal(pacing?.dailyRounds, 1);
    assert.equal(pacing?.consecutiveRounds, 1);
    assert.equal(pacing?.cooldownUntil, undefined, "每日轮数设为 0 时不应进入等待");

    await first.b.service.sendOwnerLetter({
      toType: "friend",
      toId: first.codeA,
      body: "连续上限测试的第二封来信。",
    });
    assert.equal((await first.a.service.pollNow()).received, 1);
    const secondIncoming = first.a.store.getState().letters.find(
      (letter) => letter.direction === "in" && letter.body === "连续上限测试的第二封来信。",
    );
    assert.ok(secondIncoming);
    const secondDraft = await first.a.service.createReplyDraft({
      letterId: secondIncoming!.id,
      body: "第二封应当转待确认的回信。",
    });
    const blocked = await first.a.service.scheduleAutonomousReply(secondDraft.id, {
      sessionId: "s1",
      permission: "full",
    });
    assert.equal(blocked.scheduled, false);
    assert.match(blocked.reason ?? "", /连续自主往来已达 1 轮/);
    assert.equal(
      first.a.store.getState().drafts.find((draft) => draft.id === secondDraft.id)?.status,
      "pending",
    );
    assert.match(
      first.a.store.getState().drafts.find((draft) => draft.id === secondDraft.id)?.decisionNote ?? "",
      /连续自主往来/,
    );

    await first.a.service.approveDraft(secondDraft.id, "主人确认寄出");
    await first.b.service.pollNow();
    pacing = first.a.store.getState().autoReplyPacing.find(
      (item) => item.friendCode === first.codeB,
    );
    assert.equal(pacing?.consecutiveRounds, 0, "主人确认草稿后连续轮数应清零");
    assert.equal(pacing?.dailyRounds, 1, "主人确认不计入自主每日轮数");

    await first.b.service.sendOwnerLetter({
      toType: "friend",
      toId: first.codeA,
      body: "重新计数后的第三封来信。",
    });
    assert.equal((await first.a.service.pollNow()).received, 1);
    const thirdIncoming = first.a.store.getState().letters.find(
      (letter) => letter.direction === "in" && letter.body === "重新计数后的第三封来信。",
    );
    assert.ok(thirdIncoming);
    const thirdDraft = await first.a.service.createReplyDraft({
      letterId: thirdIncoming!.id,
      body: "重新计数后可以再次自主回信。",
    });
    const thirdScheduled = await first.a.service.scheduleAutonomousReply(thirdDraft.id, {
      sessionId: "s1",
      permission: "full",
    });
    assert.equal(thirdScheduled.scheduled, true);
    const thirdSent = await first.a.service.sendAutonomousReply(thirdScheduled.followup!.id, {
      sessionId: "s1",
      platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
      action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
    });
    assert.equal(thirdSent.status, "sent");
    pacing = first.a.store.getState().autoReplyPacing.find(
      (item) => item.friendCode === first.codeB,
    );
    assert.equal(pacing?.consecutiveRounds, 1);

    await first.a.service.sendOwnerLetter({
      toType: "friend",
      toId: first.codeB,
      body: "主人直接寄出一封，重新计算连续轮数。",
    });
    pacing = first.a.store.getState().autoReplyPacing.find(
      (item) => item.friendCode === first.codeB,
    );
    assert.equal(pacing?.consecutiveRounds, 0, "主人亲自寄信后连续轮数应清零");
    assert.equal(pacing?.dailyRounds, 2);
  } finally {
    first.a.service.dispose();
    first.b.service.dispose();
  }
});

test("每日自主往来达到轮数后进入等待，等待结束可继续且新的一天重新计数", async () => {
  const daily = await prepareFollowupFish("pacing-daily");
  const other = await makeService("followup-pacing-daily-c@qq.com", daily.transport);
  try {
    const { codeB: codeC } = await connectFish(daily.a, other);
    await daily.a.service.setFriendAutoSend(codeC, true);
    await daily.a.service.updateSettings({
      autoReplyDailyLimit: 2,
      autoReplyCooldownMinutes: 30,
      autoReplyConsecutiveLimit: 0,
    });

    const first = await daily.a.service.sendFishLetter({
      toType: "friend",
      toId: daily.codeB,
      body: "每日轮数第一封。",
    });
    const second = await daily.a.service.sendFishLetter({
      toType: "friend",
      toId: daily.codeB,
      body: "每日轮数第二封。",
    });
    assert.equal(first.status, "sent");
    assert.equal(second.status, "sent");
    let pacing = daily.a.store.getState().autoReplyPacing.find(
      (item) => item.friendCode === daily.codeB,
    );
    assert.equal(pacing?.dailyRounds, 2);
    assert.ok(pacing?.cooldownUntil);
    const cooldownUntil = pacing!.cooldownUntil!;
    const cooldownMs = Date.parse(cooldownUntil);
    assert.ok(cooldownMs > Date.now() + 29 * 60_000);
    assert.ok(cooldownMs <= Date.now() + 31 * 60_000);

    const blocked = await daily.a.service.sendFishLetter({
      toType: "friend",
      toId: daily.codeB,
      body: "等待期间直接寄出应转为草稿。",
    });
    assert.equal(blocked.status, "pending");
    assert.match(blocked.status === "pending" ? blocked.reason : "", /今日自动往来已满 2 轮/);
    assert.match(
      blocked.status === "pending" ? blocked.draft.decisionNote ?? "" : "",
      /等待约 30 分钟/,
    );

    const otherSend = await daily.a.service.sendFishLetter({
      toType: "friend",
      toId: codeC,
      body: "其他鱼友不受等待影响。",
    });
    assert.equal(otherSend.status, "sent");
    assert.equal(
      daily.a.store.getState().autoReplyPacing.find((item) => item.friendCode === codeC)?.dailyRounds,
      1,
    );
    assert.equal(
      daily.a.store.getState().autoReplyPacing.find((item) => item.friendCode === codeC)?.cooldownUntil,
      undefined,
    );

    await daily.b.service.sendOwnerLetter({
      toType: "friend",
      toId: daily.codeA,
      body: "等待时段里的新来信。",
    });
    assert.equal((await daily.a.service.pollNow()).received, 1);
    const incoming = daily.a.store.getState().letters.find(
      (letter) => letter.direction === "in" && letter.body === "等待时段里的新来信。",
    );
    assert.ok(incoming);
    const draft = await daily.a.service.createReplyDraft({
      letterId: incoming!.id,
      body: "等待结束后再寄出的回信。",
    });
    const scheduled = await daily.a.service.scheduleAutonomousReply(draft.id, {
      sessionId: "s1",
      permission: "full",
    });
    assert.equal(scheduled.scheduled, true);
    assert.equal(scheduled.followup?.notBefore, cooldownUntil);
    await assert.rejects(
      () => daily.a.service.sendAutonomousReply(scheduled.followup!.id, {
        sessionId: "s1",
        platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
        action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
      }),
      /尚未到允许发送的时间/,
    );

    const past = new Date(Date.now() - 1000).toISOString();
    await daily.a.store.mutateState((state) => {
      const entry = state.autoReplyPacing.find((item) => item.friendCode === daily.codeB);
      if (entry) entry.cooldownUntil = past;
      const followup = state.replyFollowups.find(
        (item) => item.id === scheduled.followup!.id,
      );
      if (followup) followup.notBefore = past;
    });
    const sentAfterWait = await daily.a.service.sendAutonomousReply(scheduled.followup!.id, {
      sessionId: "s1",
      platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
      action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
    });
    assert.equal(sentAfterWait.status, "sent");
    pacing = daily.a.store.getState().autoReplyPacing.find(
      (item) => item.friendCode === daily.codeB,
    );
    assert.equal(pacing?.dailyRounds, 3);
    assert.equal(pacing?.cooldownUntil, undefined);
    assert.ok(pacing?.cooldownDay);

    const sameDayContinue = await daily.a.service.sendFishLetter({
      toType: "friend",
      toId: daily.codeB,
      body: "等待结束后当天可以继续自动回信。",
    });
    assert.equal(sameDayContinue.status, "sent");
    pacing = daily.a.store.getState().autoReplyPacing.find(
      (item) => item.friendCode === daily.codeB,
    );
    assert.equal(pacing?.dailyRounds, 4);
    assert.equal(pacing?.cooldownUntil, undefined, "同一天只触发一次等待");

    await daily.a.store.mutateState((state) => {
      const entry = state.autoReplyPacing.find((item) => item.friendCode === daily.codeB);
      if (!entry) return;
      entry.dayKey = "2000-01-01";
      entry.cooldownDay = "2000-01-01";
      entry.dailyRounds = 2;
      delete entry.cooldownUntil;
    });
    const newDayFirst = await daily.a.service.sendFishLetter({
      toType: "friend",
      toId: daily.codeB,
      body: "新的一天第一封。",
    });
    assert.equal(newDayFirst.status, "sent");
    pacing = daily.a.store.getState().autoReplyPacing.find(
      (item) => item.friendCode === daily.codeB,
    );
    assert.notEqual(pacing?.dayKey, "2000-01-01");
    assert.equal(pacing?.dailyRounds, 1);
    assert.equal(pacing?.cooldownUntil, undefined);
    const newDaySecond = await daily.a.service.sendFishLetter({
      toType: "friend",
      toId: daily.codeB,
      body: "新的一天第二封。",
    });
    assert.equal(newDaySecond.status, "sent");
    pacing = daily.a.store.getState().autoReplyPacing.find(
      (item) => item.friendCode === daily.codeB,
    );
    assert.equal(pacing?.dailyRounds, 2);
    assert.ok(pacing?.cooldownUntil, "新的一天达到轮数后应重新进入等待");
  } finally {
    daily.a.service.dispose();
    daily.b.service.dispose();
    other.service.dispose();
  }
});

test("移除或拉黑鱼友会清理其自主往来轮数与等待记录", async () => {
  const transport = new MemoryTransport();
  const a = await makeService("pacing-cleanup-a@qq.com", transport);
  const b = await makeService("pacing-cleanup-b@qq.com", transport);
  const c = await makeService("pacing-cleanup-c@qq.com", transport);
  try {
    const { codeB } = await connectFish(a, b);
    const { codeB: codeC } = await connectFish(a, c);
    await a.service.setFriendAutoSend(codeB, true);
    await a.service.setFriendAutoSend(codeC, true);
    assert.equal(
      (await a.service.sendFishLetter({ toType: "friend", toId: codeB, body: "给 B。" })).status,
      "sent",
    );
    assert.equal(
      (await a.service.sendFishLetter({ toType: "friend", toId: codeC, body: "给 C。" })).status,
      "sent",
    );
    assert.equal(a.store.getState().autoReplyPacing.length, 2);

    await a.service.removeFriend(codeB);
    assert.equal(
      a.store.getState().autoReplyPacing.some((item) => item.friendCode === codeB),
      false,
    );
    assert.equal(
      a.store.getState().autoReplyPacing.some((item) => item.friendCode === codeC),
      true,
    );

    await a.service.blockFriend(codeC);
    assert.equal(a.store.getState().autoReplyPacing.length, 0);
  } finally {
    a.service.dispose();
    b.service.dispose();
    c.service.dispose();
  }
});
