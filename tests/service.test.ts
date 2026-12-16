/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { PondService } from "../src/service.ts";
import { PondStore } from "../src/store.ts";
import { buildMailHeaders, decodeMeta, extractHeader, META_HEADER, stripSubjectPrefix } from "../src/protocol.ts";
import { fakeContext, fakeSessions, MemoryFiles, MemoryTransport } from "./helpers.ts";

async function makeService(
  email: string,
  transport: MemoryTransport,
  options: { sessions?: ReturnType<typeof fakeSessions> } = {},
) {
  const files = new MemoryFiles();
  const sessions = options.sessions ?? fakeSessions();
  const ctx = fakeContext(files, sessions);
  const store = new PondStore(ctx);
  const service = new PondService(ctx, store, transport);
  await service.init();
  await service.updateSettings({ email, displayName: email.split("@")[0], authCode: "test-auth-code" });
  return { service, files, sessions, ctx };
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
  assert.equal(inbox[0].subject, "第一封信");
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
  assert.equal(bInbox[0].subject, "Re: 第一封信");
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
  const pondOutbox = (await b.service.publicState()).letters.outbox.filter((item) => item.subject === "塘信");
  assert.equal(pondOutbox.length, 2, "鱼塘发件箱应保留每位收件人的独立记录");
  assert.equal(new Set(pondOutbox.map((item) => item.id)).size, 2, "多收件人记录不能共用本地编号");
  const recordA = await b.service.readLetter(pondOutbox.find((item) => item.toName === "fish-a")!.id);
  const recordC = await b.service.readLetter(pondOutbox.find((item) => item.toName === "fish-c")!.id);
  assert.equal(recordA.toEmail, "fish-a@qq.com");
  assert.equal(recordC.toEmail, "fish-c@qq.com");
  const aPondLetter = (await a.service.publicState()).letters.inbox.find((item) => item.subject === "塘信");
  const cPondLetter = (await c.service.publicState()).letters.inbox.find((item) => item.subject === "塘信");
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
  assert.ok((await b.service.publicState()).letters.inbox.some((item) => item.subject === "Re: 塘信"));
  assert.ok((await c.service.publicState()).letters.inbox.some((item) => item.subject === "Re: 塘信"));
  assert.equal(
    (await a.service.publicState()).letters.inbox.filter((item) => item.subject === "Re: 塘信").length,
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
  assert.equal((await a.service.publicState()).letters.inbox.filter((item) => item.subject === "自主寄出").length, 1);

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
  assert.equal((await a.service.publicState()).letters.inbox.filter((item) => item.subject.startsWith("积压 ")).length, 3);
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
  assert.equal((await a.service.publicState()).letters.inbox.filter((item) => item.subject === "并发批准").length, 1);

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
  assert.equal((await a.service.publicState()).letters.inbox.filter((item) => item.subject === "重放测试").length, 1);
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
  assert.equal((await a.service.publicState()).letters.inbox.filter((item) => item.subject === "核对为未寄出").length, 1);
});
