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
