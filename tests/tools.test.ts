/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { registerTools } from "../src/tools.ts";
import {
  AUTONOMOUS_REPLY_ORIGIN_ACTION,
  AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
  OWNER_NOTIFY_ORIGIN_ACTION,
  OWNER_NOTIFY_ORIGIN_PLATFORM,
  PondService,
} from "../src/service.ts";
import { PondStore } from "../src/store.ts";
import { fakeContext, fakeSessions, MemoryFiles, MemoryTransport } from "./helpers.ts";

async function waitFor(predicate: () => boolean, message = "等待异步调度超时"): Promise<void> {
  const deadline = Date.now() + 1000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function attachTools(ctx: any, service: any) {
  const tools = new Map<string, any>();
  const transientTools = new Map<string, any>();
  ctx.tools = {
    register(definition: any) {
      tools.set(definition.name, definition);
      return () => {};
    },
    registerTransient(definition: any) {
      transientTools.set(definition.name, definition);
      return () => {};
    },
  };
  registerTools(ctx, service);
  return { tools, transientTools };
}

async function makeFish(email: string, transport: MemoryTransport) {
  const files = new MemoryFiles();
  const sessions = fakeSessions();
  const ctx: any = fakeContext(files, sessions);
  const store = new PondStore(ctx);
  const service = new PondService(ctx, store, transport);
  await service.init();
  await service.updateSettings({
    email,
    displayName: email.split("@")[0],
    authCode: "test-auth-code",
    autonomousReplyDelaySeconds: 0,
  });
  return { service, store, ctx, files, sessions, ...attachTools(ctx, service) };
}

async function connectFish(
  requester: Awaited<ReturnType<typeof makeFish>>,
  recipient: Awaited<ReturnType<typeof makeFish>>,
) {
  const recipientState = await recipient.service.publicState();
  await requester.service.sendFriendRequest(recipientState.identity.friendCard, "想和你做鱼友");
  await recipient.service.pollNow();
  const request = (await recipient.service.publicState()).friendRequests.find(
    (item) => item.direction === "in" && item.status === "pending",
  );
  assert.ok(request, "应收到好友申请");
  await recipient.service.acceptFriendRequest(request.id);
  await requester.service.pollNow();
}

async function prepareAutoReply(suffix: string) {
  const transport = new MemoryTransport();
  const recipient = await makeFish(`auto-${suffix}-a@qq.com`, transport);
  const sender = await makeFish(`auto-${suffix}-b@qq.com`, transport);
  await connectFish(sender, recipient);
  const recipientState = await recipient.service.publicState();
  const senderState = await sender.service.publicState();
  await recipient.service.setFriendAutoSend(senderState.identity.code, true);
  await sender.service.sendOwnerLetter({
    toType: "friend",
    toId: recipientState.identity.code,
    body: `给 ${suffix} 的来信。`,
  });
  assert.equal((await recipient.service.pollNow()).received, 1);
  const incoming = (await recipient.service.publicState()).letters.inbox[0];
  assert.ok(incoming);
  return { transport, recipient, sender, incoming, senderCode: senderState.identity.code };
}

test("唯一草稿可省略编号审批，临时资料轮次不会执行决定", async () => {
  const transport = new MemoryTransport();
  const recipient = await makeFish("fish-a@qq.com", transport);
  const sender = await makeFish("fish-b@qq.com", transport);
  await connectFish(sender, recipient);

  const recipientState = await recipient.service.publicState();
  const drafted = await sender.transientTools.get("pond_draft_letter").run(
    {
      toType: "friend",
      to: recipientState.identity.code,
      subject: "初次见面",
      body: "这是一封等待主人确认的信。",
    },
    { permission: "full" },
  );
  assert.equal(drafted.content.status, "pending");
  const summary = await sender.service.contextSummary();
  assert.ok(summary?.includes(drafted.receipt.draftId), "上下文应提供待确认草稿编号");
  assert.ok(!summary?.includes("初次见面"), "上下文编号提示不应包含外部正文或主题");
  assert.ok(!summary?.includes("这是一封等待主人确认的信"), "上下文编号提示不应包含信件正文");

  const pending = await sender.transientTools.get("pond_pending").run({}, { permission: "full" });
  assert.match(pending.content.notice, /不能在同一轮调用 pond_decide/);

  const blocked = await sender.tools.get("pond_decide").run(
    { decision: "approve" },
    { permission: "full", transientContext: true },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.retryInNextTurn, true);

  const batchBlocked = await sender.tools.get("pond_decide").run(
    { decision: "approve", draftIds: [drafted.receipt.draftId] },
    { permission: "full", transientContext: true },
  );
  assert.equal(batchBlocked.status, "blocked");
  assert.equal(
    (await sender.service.publicState()).drafts.filter((draft) => draft.status === "pending").length,
    1,
    "临时资料轮次不能修改草稿状态",
  );
  assert.equal((await recipient.service.pollNow()).received, 0);

  const approved = await sender.tools.get("pond_decide").run(
    { decision: "approve", note: "主人说寄吧" },
    { permission: "full" },
  );
  assert.equal(approved.ok, true);
  assert.equal(approved.status, "sent");
  assert.equal(approved.sent, 1);
  assert.equal((await recipient.service.pollNow()).received, 1);
  assert.ok(
    (await recipient.service.publicState()).letters.inbox.some(
      (letter) => letter.preview.startsWith("这是一封等待主人确认的信。"),
    ),
  );
});

test("临时资料轮次不会直接寄信或拉黑", async () => {
  const transport = new MemoryTransport();
  const recipient = await makeFish("transient-a@qq.com", transport);
  const sender = await makeFish("transient-b@qq.com", transport);
  await connectFish(sender, recipient);
  const recipientCode = (await recipient.service.publicState()).identity.code;
  await sender.service.setFriendAutoSend(recipientCode, true);

  const sendBlocked = await sender.tools.get("pond_send_letter").run(
    { toType: "friend", to: recipientCode, body: "本轮不能直接寄出。" },
    { permission: "full", transientContext: true },
  );
  assert.equal(sendBlocked.ok, false);
  assert.equal(sendBlocked.status, "blocked");
  assert.equal(sendBlocked.retryInNextTurn, true);
  assert.equal(
    (await sender.service.publicState()).drafts.filter(
      (draft) => draft.status === "pending" || draft.status === "sending",
    ).length,
    0,
    "临时资料轮次不应创建草稿或寄出标记",
  );
  assert.equal((await recipient.service.pollNow()).received, 0);

  const blockBlocked = await sender.tools.get("pond_block").run(
    { code: recipientCode },
    { permission: "full", transientContext: true },
  );
  assert.equal(blockBlocked.ok, false);
  assert.equal(blockBlocked.status, "blocked");
  assert.equal(blockBlocked.retryInNextTurn, true);
  const afterBlock = await sender.service.publicState();
  assert.ok(afterBlock.friends.some((friend) => friend.code === recipientCode));
  assert.equal(afterBlock.blockedContacts.length, 0);

  const sent = await sender.tools.get("pond_send_letter").run(
    { toType: "friend", to: recipientCode, body: "下一轮可以正常寄出。" },
    { permission: "full" },
  );
  assert.equal(sent.status, "sent");
  assert.equal((await recipient.service.pollNow()).received, 1);
});

test("按真实宿主语义，临时工具只阻断同一轮而不会让寄信工具永久失效", async () => {
  const transport = new MemoryTransport();
  const recipient = await makeFish("host-turn-a@qq.com", transport);
  const sender = await makeFish("host-turn-b@qq.com", transport);
  await connectFish(sender, recipient);
  const recipientCode = (await recipient.service.publicState()).identity.code;
  await sender.service.setFriendAutoSend(recipientCode, true);

  const turn = { transient: false };
  const call = async (name: string, args: Record<string, unknown>) => {
    const transient = sender.transientTools.get(name);
    const definition = transient ?? sender.tools.get(name);
    assert.ok(definition, `缺少工具 ${name}`);
    if (transient) turn.transient = true;
    return definition.run(args, {
      id: "s1",
      permission: "full",
      transientContext: turn.transient,
    });
  };

  await call("pond_list_friends", {});
  const blocked = await call("pond_send_letter", {
    toType: "friend",
    to: recipientCode,
    body: "同一轮读了临时资料，不能寄。",
  });
  assert.equal(blocked.status, "blocked");
  assert.equal((await recipient.service.pollNow()).received, 0);

  turn.transient = false;
  const sent = await call("pond_send_letter", {
    toType: "friend",
    to: recipientCode,
    body: "下一轮没有临时资料，可以寄出。",
  });
  assert.equal(sent.status, "sent");
  assert.equal((await recipient.service.pollNow()).received, 1);
});

test("自主回信只安排一次独立后续轮，后续轮只能发送绑定草稿", async () => {
  const transport = new MemoryTransport();
  const recipient = await makeFish("followup-a@qq.com", transport);
  const sender = await makeFish("followup-b@qq.com", transport);
  await connectFish(sender, recipient);
  const recipientState = await recipient.service.publicState();
  const senderState = await sender.service.publicState();
  await recipient.service.setFriendAutoSend(senderState.identity.code, true);
  await sender.service.sendOwnerLetter({
    toType: "friend",
    toId: recipientState.identity.code,
    body: "一封需要后续轮回复的来信。",
  });
  assert.equal((await recipient.service.pollNow()).received, 1);
  const incoming = (await recipient.service.publicState()).letters.inbox[0];
  assert.ok(incoming);

  const replyBody = "这是回信正文，不应出现在独立后续轮的提示里。";
  const drafted = await recipient.transientTools.get("pond_draft_reply").run(
    {
      letterId: incoming.id,
      body: replyBody,
      scheduleAutoSend: true,
    },
    {
      id: "s1",
      personaId: "p1",
      permission: "full",
      transientContext: true,
    },
  );
  assert.equal(drafted.content.autoFollowup, true);
  await waitFor(
    () => recipient.sessions.calls.some((item: any) => item.method === "enqueueTransient"),
    "应通过 enqueueTransient 安排独立后续轮",
  );
  const followupCall = recipient.sessions.calls.find(
    (item: any) => item.method === "enqueueTransient",
  );
  assert.ok(followupCall, "应通过 enqueueTransient 安排独立后续轮");
  assert.equal(followupCall!.input.sessionId, "s1");
  assert.equal(followupCall!.input.permission, "full");
  assert.equal(followupCall!.input.priority, -100);
  assert.equal(typeof followupCall!.input.beforeRun, "function");
  assert.ok(followupCall!.input.signal instanceof AbortSignal);
  assert.equal(followupCall!.input.origin.platform, AUTONOMOUS_REPLY_ORIGIN_PLATFORM);
  assert.equal(followupCall!.input.origin.action, AUTONOMOUS_REPLY_ORIGIN_ACTION);
  assert.ok(!followupCall!.input.text.includes(replyBody), "后续轮提示不应重复回信正文");
  assert.ok(!followupCall!.input.text.includes("@qq.com"), "后续轮提示不应包含邮箱地址");
  assert.doesNotMatch(drafted.content.message, /也不要联系主人/, "不应无条件禁止联系主人");
  assert.match(drafted.content.message, /重要或有趣时才通知/);
  assert.match(drafted.content.message, /隐私拦截.*待审批.*寄信失败.*安全风险/);
  assert.match(followupCall!.input.text, /重要或有趣时才通知/);

  const rawState = recipient.files.peek("state.json") as any;
  const followup = rawState.replyFollowups.find((item: any) => item.draftId === drafted.content.draftId);
  assert.ok(followup, "应持久化一次性后续轮记录");
  assert.equal(followup.status, "queued");
  assert.equal(followup.sessionId, "s1");
  assert.equal(followup.permission, "full");
  assert.equal(followup.senderEmail, "followup-a@qq.com");
  assert.equal(recipient.sessions.pendingFollowups.has(followupCall!.input.key), true);
  assert.equal(await followupCall!.input.beforeRun(), true);

  const sendTool = recipient.tools.get("pond_send_autonomous_reply");
  const wrongOrigin = await sendTool.run(
    { continuationId: followup.id },
    {
      id: "s1",
      permission: "full",
      origin: { platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM, action: "其他动作" },
    },
  );
  assert.equal(wrongOrigin.ok, false);
  assert.equal(wrongOrigin.status, "blocked");
  const sameTurn = await sendTool.run(
    { continuationId: followup.id },
    {
      id: "s1",
      permission: "full",
      transientContext: true,
      origin: {
        platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
        action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
      },
    },
  );
  assert.equal(sameTurn.ok, false);
  assert.equal(sameTurn.status, "blocked");
  assert.equal((await sender.service.pollNow()).received, 0);

  const sent = await sendTool.run(
    { continuationId: followup.id },
    {
      id: "s1",
      permission: "full",
      origin: {
        platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
        action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
      },
    },
  );
  assert.equal(sent.ok, true);
  assert.equal(sent.status, "sent");
  assert.equal(sent.sent, 1);
  assert.equal((await sender.service.pollNow()).received, 1);
  assert.equal(recipient.sessions.finishFollowup(followupCall!.input.key), true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(
    (recipient.files.peek("state.json") as any).replyFollowups.find((item: any) => item.id === followup.id).status,
    "consumed",
    "后续轮成功后正常结束不应覆盖已消费状态",
  );

  const replay = await sendTool.run(
    { continuationId: followup.id },
    {
      id: "s1",
      permission: "full",
      origin: {
        platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
        action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
      },
    },
  );
  assert.equal(replay.ok, false);
  assert.equal(replay.status, "failed");
  assert.equal((await sender.service.pollNow()).received, 0);
});

test("自主回信工具回执遵循通知策略并保留必须联系主人的例外", async () => {
  const every = await prepareAutoReply("notify-every");
  await every.recipient.service.updateSettings({ wake: { ownerNotifyMode: "every" } });
  const everyDraft = await every.recipient.transientTools.get("pond_draft_reply").run(
    { letterId: every.incoming.id, body: "每封通知模式下的回信。", scheduleAutoSend: true },
    { id: "s1", permission: "full", transientContext: true },
  );
  assert.doesNotMatch(everyDraft.content.message, /也不要联系主人/);
  assert.match(everyDraft.content.message, /每封新信到达后/);
  assert.match(everyDraft.content.message, /自主回信安排或完成时也可简要说明进展/);
  await waitFor(
    () => every.recipient.sessions.calls.some((item: any) => item.method === "enqueueTransient"),
  );
  const everyCall = every.recipient.sessions.calls.find((item: any) => item.method === "enqueueTransient");
  assert.ok(everyCall);
  assert.match(everyCall!.input.text, /每封新信到达后/);

  const rounds = await prepareAutoReply("notify-rounds");
  await rounds.recipient.service.updateSettings({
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
  const roundsDraft = await rounds.recipient.transientTools.get("pond_draft_reply").run(
    { letterId: rounds.incoming.id, body: "先聊几轮模式下的回信。", scheduleAutoSend: true },
    { id: "s1", permission: "full", transientContext: true },
  );
  assert.doesNotMatch(roundsDraft.content.message, /也不要联系主人/);
  assert.match(roundsDraft.content.message, /先和鱼友往来几轮再判断/);
  assert.match(roundsDraft.content.message, /隐私拦截.*待审批.*寄信失败.*安全风险/);
  await waitFor(
    () => rounds.recipient.sessions.calls.some((item: any) => item.method === "enqueueTransient"),
  );
  const roundsCall = rounds.recipient.sessions.calls.find((item: any) => item.method === "enqueueTransient");
  assert.ok(roundsCall);
  assert.match(roundsCall!.input.text, /先和鱼友往来几轮再判断/);
  assert.match(roundsCall!.input.text, /隐私拦截.*待审批.*安全风险/);

  const silent = await prepareAutoReply("notify-silent");
  await silent.recipient.service.updateSettings({ wake: { ownerNotifyMode: "silent" } });
  const silentDraft = await silent.recipient.transientTools.get("pond_draft_reply").run(
    { letterId: silent.incoming.id, body: "不主动通知模式下的回信。", scheduleAutoSend: true },
    { id: "s1", permission: "full", transientContext: true },
  );
  assert.doesNotMatch(silentDraft.content.message, /本轮不要寄出，也不要联系主人/);
  assert.match(silentDraft.content.message, /不主动通知/);
  assert.match(silentDraft.content.message, /隐私拦截.*待审批.*寄信失败.*安全风险/);

  const privacy = await prepareAutoReply("notify-private");
  await privacy.recipient.service.addPrivateFact("主人住在某个秘密地点");
  const privateDraft = await privacy.recipient.transientTools.get("pond_draft_reply").run(
    {
      letterId: privacy.incoming.id,
      body: "主人住在某个秘密地点，这封不能自动寄出。",
      scheduleAutoSend: true,
    },
    { id: "s1", permission: "full", transientContext: true },
  );
  assert.match(privateDraft.content.message, /必须现在告诉主人/);
  assert.match(privateDraft.content.message, /私人信息保护提醒/);
});

test("自主往来保护会通过工具回执转为待确认并说明原因", async () => {
  const consecutive = await prepareAutoReply("pacing-consecutive-tool");
  await consecutive.recipient.service.updateSettings({
    autoReplyDailyLimit: 0,
    autoReplyConsecutiveLimit: 1,
  });
  const recipientCode = (await consecutive.recipient.service.publicState()).identity.code;
  const firstDraft = await consecutive.recipient.transientTools.get("pond_draft_reply").run(
    {
      letterId: consecutive.incoming.id,
      body: "第一封工具自动回信。",
      scheduleAutoSend: true,
    },
    { id: "s1", permission: "full", transientContext: true },
  );
  assert.equal(firstDraft.content.autoFollowup, true);
  await waitFor(
    () => consecutive.recipient.sessions.calls.some((item: any) => item.method === "enqueueTransient"),
    "应安排自主回信后续轮",
  );
  const firstFollowupCall = consecutive.recipient.sessions.calls.find(
    (item: any) => item.method === "enqueueTransient",
  );
  assert.ok(firstFollowupCall);
  const firstFollowup = (consecutive.recipient.files.peek("state.json") as any)
    .replyFollowups.find((item: any) => item.draftId === firstDraft.content.draftId);
  assert.ok(firstFollowup);
  const firstSent = await consecutive.recipient.tools.get("pond_send_autonomous_reply").run(
    { continuationId: firstFollowup.id },
    {
      id: "s1",
      permission: "full",
      origin: {
        platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
        action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
      },
    },
  );
  assert.equal(firstSent.status, "sent");
  consecutive.recipient.sessions.finishFollowup(firstFollowupCall!.input.key);

  await consecutive.sender.service.sendOwnerLetter({
    toType: "friend",
    toId: recipientCode,
    body: "连续上限后的第二封来信。",
  });
  assert.equal((await consecutive.recipient.service.pollNow()).received, 1);
  const secondIncoming = consecutive.recipient.store.getState().letters.find(
    (letter) => letter.direction === "in" && letter.body === "连续上限后的第二封来信。",
  );
  assert.ok(secondIncoming);
  const secondDraft = await consecutive.recipient.transientTools.get("pond_draft_reply").run(
    {
      letterId: secondIncoming!.id,
      body: "第二封应等待主人确认。",
      scheduleAutoSend: true,
    },
    { id: "s1", permission: "full", transientContext: true },
  );
  assert.equal(secondDraft.content.autoFollowup, false);
  assert.match(secondDraft.content.autoFollowupReason, /连续自主往来已达 1 轮/);
  assert.match(secondDraft.content.message, /未安排自主寄信后续轮/);
  assert.match(secondDraft.content.message, /必须由主人处理/);
  const pending = consecutive.recipient.store.getState().drafts.find(
    (draft) => draft.id === secondDraft.content.draftId,
  );
  assert.equal(pending?.status, "pending");
  assert.match(pending?.decisionNote ?? "", /连续自主往来/);

  const daily = await prepareAutoReply("pacing-daily-tool");
  await daily.recipient.service.updateSettings({
    autoReplyDailyLimit: 1,
    autoReplyCooldownMinutes: 30,
    autoReplyConsecutiveLimit: 0,
  });
  const sendTool = daily.recipient.tools.get("pond_send_letter");
  const first = await sendTool.run(
    { toType: "friend", to: daily.senderCode, body: "每日轮数第一封。" },
    { permission: "full" },
  );
  assert.equal(first.status, "sent");
  const second = await sendTool.run(
    { toType: "friend", to: daily.senderCode, body: "等待期间应转待确认。" },
    { permission: "full" },
  );
  assert.equal(second.status, "pending");
  assert.match(second.reason, /今日自动往来已满 1 轮/);
  assert.match(second.message, /已保存为草稿，等待主人确认/);
});

test("自主回信后续轮固定来源只允许调用绑定发送工具", async () => {
  const { recipient, incoming, senderCode } = await prepareAutoReply("guard");
  const followupSession = {
    id: "s1",
    personaId: "p1",
    permission: "full",
    origin: {
      platform: AUTONOMOUS_REPLY_ORIGIN_PLATFORM,
      action: AUTONOMOUS_REPLY_ORIGIN_ACTION,
    },
  };
  const before = await recipient.service.unreadCount();
  for (const [name, definition] of recipient.tools) {
    if (name === "pond_send_autonomous_reply") continue;
    const result = await definition.run({}, followupSession);
    assert.equal(result.ok, false, `${name} 应被来源限制拦截`);
    assert.equal(result.status, "blocked", `${name} 应返回 blocked`);
    assert.equal(result.retryable, false);
  }
  for (const [name, definition] of recipient.transientTools) {
    const result = await definition.run({}, followupSession);
    assert.equal(result.content.ok, false, `${name} 应被来源限制拦截`);
    assert.equal(result.content.status, "blocked", `${name} 应返回 blocked`);
    assert.equal(result.receipt.status, "blocked");
  }
  const after = await recipient.service.unreadCount();
  assert.deepEqual(after, before, "被拦截的后续轮工具不应产生读信、草稿或拉黑副作用");
  const recipientState = await recipient.service.publicState();
  assert.ok(recipientState.friends.some((friend) => friend.code === senderCode));
  assert.equal(incoming.id, (await recipient.service.publicState()).letters.inbox[0].id);
});

test("通知判断轮硬拦截全部鱼塘来信工具，不能借机寄信或改动状态", async () => {
  const { recipient, incoming, senderCode } = await prepareAutoReply("notify-origin-guard");
  const session = {
    id: "s1",
    permission: "full",
    origin: {
      platform: OWNER_NOTIFY_ORIGIN_PLATFORM,
      action: OWNER_NOTIFY_ORIGIN_ACTION,
    },
  };
  const beforeState = await recipient.service.publicState();
  const beforeUnread = await recipient.service.unreadCount();
  for (const [name, definition] of recipient.tools) {
    const result = await definition.run({}, session);
    assert.equal(result.ok, false, `${name} 应在通知判断轮被拦截`);
    assert.equal(result.status, "blocked", `${name} 应返回 blocked`);
    assert.equal(result.retryable, false);
    assert.match(result.message, /通知判断轮只用于判断是否联系主人/);
  }
  for (const [name, definition] of recipient.transientTools) {
    const result = await definition.run({}, session);
    assert.equal(result.content.ok, false, `${name} 应在通知判断轮被拦截`);
    assert.equal(result.content.status, "blocked", `${name} 应返回 blocked`);
    assert.equal(result.receipt.status, "blocked");
  }
  const afterState = await recipient.service.publicState();
  assert.deepEqual(await recipient.service.unreadCount(), beforeUnread);
  assert.equal(afterState.drafts.length, beforeState.drafts.length);
  assert.equal(afterState.friends.length, beforeState.friends.length);
  assert.ok(afterState.friends.some((friend) => friend.code === senderCode));
  assert.equal(afterState.letters.inbox[0].id, incoming.id);
});

test("自主回信后续轮会随原轮取消，正常结束未寄出时原子取消", async () => {
  const cancelled = await prepareAutoReply("cancel");
  const controller = new AbortController();
  const drafted = await cancelled.recipient.transientTools.get("pond_draft_reply").run(
    {
      letterId: cancelled.incoming.id,
      body: "这一封会在取消原轮后失效。",
      scheduleAutoSend: true,
    },
    {
      id: "s1",
      personaId: "p1",
      permission: "full",
      transientContext: true,
      signal: controller.signal,
    },
  );
  assert.equal(drafted.content.autoFollowup, true);
  await waitFor(
    () => cancelled.recipient.sessions.calls.some((item: any) => item.method === "enqueueTransient"),
  );
  const cancelCall = cancelled.recipient.sessions.calls.find(
    (item: any) => item.method === "enqueueTransient",
  );
  assert.ok(cancelCall);
  const cancelFollowup = (cancelled.recipient.files.peek("state.json") as any)
    .replyFollowups.find((item: any) => item.draftId === drafted.content.draftId);
  controller.abort(new Error("原轮已取消"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(
    (cancelled.recipient.files.peek("state.json") as any)
      .replyFollowups.find((item: any) => item.id === cancelFollowup.id).status,
    "cancelled",
  );
  assert.match(
    (cancelled.recipient.files.peek("state.json") as any)
      .replyFollowups.find((item: any) => item.id === cancelFollowup.id).reason,
    /排队已取消/,
  );
  assert.equal(cancelled.recipient.sessions.pendingFollowups.has(cancelCall!.input.key), false);

  const finished = await prepareAutoReply("finish");
  const second = await finished.recipient.transientTools.get("pond_draft_reply").run(
    {
      letterId: finished.incoming.id,
      body: "这一封后续轮没有调用工具。",
      scheduleAutoSend: true,
    },
    {
      id: "s1",
      personaId: "p1",
      permission: "full",
      transientContext: true,
    },
  );
  assert.equal(second.content.autoFollowup, true);
  await waitFor(
    () => finished.recipient.sessions.calls.some((item: any) => item.method === "enqueueTransient"),
  );
  const finishCall = finished.recipient.sessions.calls.find(
    (item: any) => item.method === "enqueueTransient",
  );
  assert.ok(finishCall);
  const finishFollowup = (finished.recipient.files.peek("state.json") as any)
    .replyFollowups.find((item: any) => item.draftId === second.content.draftId);
  assert.equal(await finishCall!.input.beforeRun(), true);
  assert.equal(finished.recipient.sessions.finishFollowup(finishCall!.input.key), true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const afterFinish = (finished.recipient.files.peek("state.json") as any)
    .replyFollowups.find((item: any) => item.id === finishFollowup.id);
  assert.equal(afterFinish.status, "cancelled");
  assert.match(afterFinish.reason, /正常结束但未寄出/);
  assert.equal(
    (finished.recipient.files.peek("state.json") as any)
      .drafts.find((item: any) => item.id === second.content.draftId).status,
    "pending",
  );
});

test("自动选择仅在唯一待确认项时生效且不泄露多项内容", async () => {
  const calls: any[] = [];
  const state = {
    drafts: [
      {
        id: "d_one",
        status: "pending",
        subject: "私密主题一",
        body: "私密正文一",
        toName: "私密鱼友",
      },
      {
        id: "d_two",
        status: "pending",
        subject: "私密主题二",
        body: "私密正文二",
        toName: "另一位鱼友",
      },
    ],
    friendRequests: [
      {
        id: "r_one",
        direction: "in",
        status: "pending",
        name: "私密申请人",
        note: "私密申请备注",
      },
    ],
  };
  const service: any = {
    async publicState() {
      return state;
    },
    async decide(id: string, decision: string, note?: string) {
      calls.push({ id, decision, note });
      if (id === "r_one") return { type: "friend-request", state };
      return {
        type: "draft",
        draft: { status: decision === "approve" ? "sent" : "rejected" },
        result: decision === "approve" ? { sent: 1, failed: 0 } : null,
      };
    },
  };
  const { tools } = attachTools(fakeContext(new MemoryFiles()), service);
  const decide = tools.get("pond_decide");

  const blocked = await decide.run({ decision: "approve" }, { transientContext: true });
  assert.equal(blocked.status, "blocked");
  assert.equal(calls.length, 0);

  const multiple = await decide.run({ decision: "approve" }, {});
  assert.equal(multiple.ok, false);
  assert.equal(multiple.status, "needs_choice");
  assert.equal(multiple.pendingDrafts, 2);
  assert.equal(multiple.pendingFriendRequests, 1);
  assert.deepEqual(multiple.draftIds, ["d_one", "d_two"]);
  assert.deepEqual(multiple.friendRequestIds, ["r_one"]);
  assert.match(multiple.message, /draftIds/);
  assert.match(multiple.message, /不要调用 pond_pending/);
  assert.equal(calls.length, 0);
  const multipleJson = JSON.stringify(multiple);
  for (const secret of ["私密主题一", "私密正文一", "私密鱼友", "私密申请人", "私密申请备注"]) {
    assert.ok(!multipleJson.includes(secret), `needs_choice 不应泄露内容：${secret}`);
  }

  const batch = await decide.run(
    { decision: "approve", draftIds: multiple.draftIds, note: "主人说两封都寄" },
    {},
  );
  assert.equal(batch.ok, true);
  assert.equal(batch.type, "drafts");
  assert.equal(batch.status, "completed");
  assert.equal(batch.processed, 2);
  assert.equal(batch.succeeded, 2);
  assert.equal(batch.failedItems, 0);
  assert.equal(batch.sent, 2);
  assert.equal(batch.failed, 0);
  assert.deepEqual(calls, [
    { id: "d_one", decision: "approve", note: "主人说两封都寄" },
    { id: "d_two", decision: "approve", note: "主人说两封都寄" },
  ]);
  calls.length = 0;

  state.drafts = [];
  state.friendRequests = [];
  const none = await decide.run({ decision: "reject" }, {});
  assert.equal(none.ok, false);
  assert.equal(none.status, "none");

  state.friendRequests = [
    { id: "r_one", direction: "in", status: "pending", name: "申请鱼", note: "你好" },
  ];
  const requestHandled = await decide.run({ decision: "approve" }, {});
  assert.equal(requestHandled.ok, true);
  assert.equal(requestHandled.type, "friend-request");
  assert.deepEqual(calls, [{ id: "r_one", decision: "approve", note: undefined }]);
  calls.length = 0;

  state.friendRequests = [];
  state.drafts = [
    { id: "d_one", status: "pending", subject: "主题", body: "正文", toName: "鱼友" },
  ];
  const draftHandled = await decide.run({ decision: "approve", note: "主人同意" }, {});
  assert.equal(draftHandled.ok, true);
  assert.equal(draftHandled.status, "sent");
  assert.deepEqual(calls[0], { id: "d_one", decision: "approve", note: "主人同意" });
});

test("多项草稿返回编号后可在同一轮直接批量寄出而不调用 pond_pending", async () => {
  const transport = new MemoryTransport();
  const firstRecipient = await makeFish("multi-a@qq.com", transport);
  const secondRecipient = await makeFish("multi-b@qq.com", transport);
  const sender = await makeFish("multi-sender@qq.com", transport);
  await connectFish(sender, firstRecipient);
  await connectFish(sender, secondRecipient);
  const firstState = await firstRecipient.service.publicState();
  const secondState = await secondRecipient.service.publicState();
  await sender.service.createDraft({
    toType: "friend",
    toId: firstState.identity.code,
    subject: "给第一位鱼友",
    body: "第一封等待确认的信。",
    createdBy: "fish",
  });
  await sender.service.createDraft({
    toType: "friend",
    toId: secondState.identity.code,
    subject: "给第二位鱼友",
    body: "第二封等待确认的信。",
    createdBy: "fish",
  });

  const decide = sender.tools.get("pond_decide");
  const needsChoice = await decide.run({ decision: "approve" }, { permission: "full" });
  assert.equal(needsChoice.status, "needs_choice");
  assert.equal(needsChoice.draftIds.length, 2);

  const completed = await decide.run(
    { decision: "approve", draftIds: needsChoice.draftIds, note: "主人说两封都寄" },
    { permission: "full" },
  );
  assert.equal(completed.ok, true);
  assert.equal(completed.status, "completed");
  assert.equal(completed.processed, 2);
  assert.equal(completed.succeeded, 2);
  assert.equal(completed.sent, 2);
  assert.equal(completed.failed, 0);

  assert.equal((await firstRecipient.service.pollNow()).received, 1);
  assert.equal((await secondRecipient.service.pollNow()).received, 1);
  assert.equal(
    (await sender.service.publicState()).drafts.filter((draft) => draft.status === "pending").length,
    0,
  );
});

test("鱼侧只能读取主人设置的本地好友备注", async () => {
  const transport = new MemoryTransport();
  const recipient = await makeFish("remark-a@qq.com", transport);
  const sender = await makeFish("remark-b@qq.com", transport);
  await connectFish(sender, recipient);
  const recipientState = await recipient.service.publicState();
  await sender.service.setFriendRemark(recipientState.identity.code, "阿明家的鱼");

  const result = await sender.transientTools.get("pond_list_friends").run({}, { permission: "full" });
  assert.equal(result.content.friends[0].remark, "阿明家的鱼");
  assert.ok(!JSON.stringify(result.content).includes("@qq.com"));
});

test("分层记忆工具只返回对外层，隐私草稿不能由鱼直接审批", async () => {
  const transport = new MemoryTransport();
  const recipient = await makeFish("fish-a@qq.com", transport);
  const sender = await makeFish("fish-b@qq.com", transport);
  await connectFish(sender, recipient);
  const recipientCode = (await recipient.service.publicState()).identity.code;

  await sender.service.updateOutwardProfile("爱看海的小鱼");
  await sender.service.addShareFact({ text: "喜欢收集贝壳", friendCode: recipientCode });
  await sender.service.addPrivateFact("主人住在某个秘密地点");
  const memory = await sender.transientTools.get("pond_read_memory").run(
    { friendCode: recipientCode },
    { permission: "full" },
  );
  assert.match(memory.content.memory, /爱看海的小鱼/);
  assert.match(memory.content.memory, /喜欢收集贝壳/);
  assert.ok(!JSON.stringify(memory).includes("主人住在某个秘密地点"));
  assert.equal(sender.transientTools.get("pond_draft_letter").schema.required.includes("subject"), false);
  assert.equal(sender.tools.get("pond_send_letter").schema.required.includes("subject"), false);

  const drafted = await sender.transientTools.get("pond_draft_letter").run(
    {
      toType: "friend",
      to: recipientCode,
      body: "主人住在某个秘密地点，这是不该直接寄出的信。",
    },
    { permission: "full" },
  );
  assert.equal(drafted.content.status, "pending");
  assert.equal(drafted.content.privacyWarning, true);
  const blocked = await sender.tools.get("pond_decide").run(
    { decision: "approve", note: "替主人直接寄出" },
    { permission: "full" },
  );
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /隐私提醒/);
  assert.equal(
    (await sender.service.publicState()).drafts.find((draft) => draft.id === drafted.receipt.draftId)?.status,
    "pending",
  );
  assert.equal((await recipient.service.pollNow()).received, 0);

  const blockedByFish = await recipient.tools
    .get("pond_block")
    .run({ email: "fish-b@qq.com" }, { permission: "full" });
  assert.equal(blockedByFish.ok, false);
  assert.equal(blockedByFish.status, "failed");
});

test("批量编号校验、部分失败和目标过期不会推测或重复执行", async () => {
  const calls: string[] = [];
  let state: any = {
    drafts: [
      { id: "d_ok", status: "pending" },
      { id: "d_extra", status: "pending" },
    ],
    friendRequests: [{ id: "r_wait", direction: "in", status: "pending" }],
  };
  const service: any = {
    async publicState() {
      return state;
    },
    async decide(id: string) {
      calls.push(id);
      if (id === "d_fail") throw new Error("SMTP 550 secret@example.com");
      return {
        type: "draft",
        draft: { status: "sent" },
        result: { sent: 1, failed: 0 },
      };
    },
  };
  const { tools } = attachTools(fakeContext(new MemoryFiles()), service);
  const decide = tools.get("pond_decide");

  const conflict = await decide.run({ decision: "approve", id: "d_ok", draftIds: ["d_ok"] }, {});
  assert.equal(conflict.status, "invalid");
  const duplicate = await decide.run({ decision: "approve", draftIds: ["d_ok", "d_ok"] }, {});
  assert.equal(duplicate.status, "invalid");
  const stale = await decide.run({ decision: "approve", draftIds: ["d_ok", "d_missing"] }, {});
  assert.equal(stale.status, "stale_targets");
  assert.equal(stale.retryable, false);
  assert.equal(calls.length, 0);

  state = {
    drafts: [
      { id: "d_fail", status: "pending" },
      { id: "d_ok", status: "pending" },
      { id: "d_extra", status: "pending" },
    ],
    friendRequests: [{ id: "r_wait", direction: "in", status: "pending" }],
  };
  const partial = await decide.run(
    { decision: "approve", draftIds: ["d_fail", "d_ok"], note: "主人授权这两封" },
    {},
  );
  assert.equal(partial.ok, false);
  assert.equal(partial.status, "partial");
  assert.equal(partial.processed, 2);
  assert.equal(partial.succeeded, 1);
  assert.equal(partial.failedItems, 1);
  assert.equal(partial.sent, 1);
  assert.equal(partial.failed, 0);
  assert.equal(partial.retryable, false);
  assert.deepEqual(calls, ["d_fail", "d_ok"]);
  assert.ok(!calls.includes("d_extra"), "目标快照之外的新草稿不能被带入");
  assert.ok(!calls.includes("r_wait"), "批量草稿不能处理好友申请");
  assert.ok(!JSON.stringify(partial).includes("secret@example.com"));
});

test("普通工具异常也返回结构化失败且不会冒泡到宿主", async () => {
  let decideCalls = 0;
  const service: any = {
    async publicState() {
      throw new Error("状态文件读取失败");
    },
    async decide() {
      decideCalls++;
      throw new Error("不应调用");
    },
  };
  const { tools } = attachTools(fakeContext(new MemoryFiles()), service);

  const status = await tools.get("pond_status").run({}, {});
  assert.equal(status.ok, false);
  assert.equal(status.status, "failed");
  assert.match(status.error, /详细信息未公开/);
  assert.ok(!JSON.stringify(status).includes("状态文件读取失败"));

  service.publicState = async () => ({
    drafts: [{ id: "d_fail", status: "pending" }],
    friendRequests: [],
  });
  service.decide = async () => {
    decideCalls++;
    throw new Error("寄信通道暂时不可用");
  };
  const decided = await tools.get("pond_decide").run({ decision: "approve" }, {});
  assert.equal(decided.ok, false);
  assert.equal(decided.status, "failed");
  assert.equal(decided.retryable, false);
  assert.match(decided.error, /详细信息未公开/);
  assert.ok(!JSON.stringify(decided).includes("寄信通道暂时不可用"));
  assert.equal(decideCalls, 1);
});

test("底层异常原文和格式化故障都不会泄露或冒泡", async () => {
  const { tools, transientTools } = attachTools(fakeContext(new MemoryFiles()), {
    async readLetter() {
      throw new Error("SMTP 550 secret-recipient@qq.com 服务器原文");
    },
    async blockFriend() {
      throw Object.defineProperty(Object.create(Error.prototype), "message", {
        get() {
          throw new Error("getter 秘密");
        },
      });
    },
  });

  const read = await transientTools.get("pond_read_letter").run({ id: "l_1" }, {});
  assert.equal(read.content.ok, false);
  assert.equal(read.content.status, "failed");
  assert.match(read.content.error, /详细信息未公开/);
  assert.ok(!JSON.stringify(read).includes("secret-recipient@qq.com"));
  assert.ok(!JSON.stringify(read).includes("SMTP 550"));
  assert.equal(read.receipt.status, "failed");

  const blocked = await tools.get("pond_block").run({ code: "wl-abc1234567" }, {});
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /详细信息未公开/);
  assert.ok(!JSON.stringify(blocked).includes("getter 秘密"));
});
