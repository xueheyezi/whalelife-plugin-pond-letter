/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { registerTools } from "../src/tools.ts";
import { PondService } from "../src/service.ts";
import { PondStore } from "../src/store.ts";
import { fakeContext, fakeSessions, MemoryFiles, MemoryTransport } from "./helpers.ts";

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
  const ctx: any = fakeContext(files, fakeSessions());
  const store = new PondStore(ctx);
  const service = new PondService(ctx, store, transport);
  await service.init();
  await service.updateSettings({
    email,
    displayName: email.split("@")[0],
    authCode: "test-auth-code",
  });
  return { service, store, ctx, ...attachTools(ctx, service) };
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

  const sendBlocked = await sender.transientTools.get("pond_send_letter").run(
    { toType: "friend", to: recipientCode, body: "本轮不能直接寄出。" },
    { permission: "full", transientContext: true },
  );
  assert.equal(sendBlocked.content.ok, false);
  assert.equal(sendBlocked.content.status, "blocked");
  assert.equal(sendBlocked.content.retryInNextTurn, true);
  assert.equal(sendBlocked.receipt.status, "blocked");
  assert.equal(
    (await sender.service.publicState()).drafts.filter(
      (draft) => draft.status === "pending" || draft.status === "sending",
    ).length,
    0,
    "临时资料轮次不应创建草稿或寄出标记",
  );
  assert.equal((await recipient.service.pollNow()).received, 0);

  const blockBlocked = await sender.transientTools.get("pond_block").run(
    { code: recipientCode },
    { permission: "full", transientContext: true },
  );
  assert.equal(blockBlocked.content.ok, false);
  assert.equal(blockBlocked.content.status, "blocked");
  assert.equal(blockBlocked.content.retryInNextTurn, true);
  const afterBlock = await sender.service.publicState();
  assert.ok(afterBlock.friends.some((friend) => friend.code === recipientCode));
  assert.equal(afterBlock.blockedContacts.length, 0);

  const sent = await sender.transientTools.get("pond_send_letter").run(
    { toType: "friend", to: recipientCode, body: "下一轮可以正常寄出。" },
    { permission: "full" },
  );
  assert.equal(sent.content.status, "sent");
  assert.equal((await recipient.service.pollNow()).received, 1);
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
  assert.equal(sender.transientTools.get("pond_send_letter").schema.required.includes("subject"), false);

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

  const blockedByFish = await recipient.transientTools
    .get("pond_block")
    .run({ email: "fish-b@qq.com" }, { permission: "full" });
  assert.equal(blockedByFish.content.ok, false);
  assert.equal(blockedByFish.content.status, "failed");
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
  const { transientTools } = attachTools(fakeContext(new MemoryFiles()), {
    async readLetter() {
      throw new Error("SMTP 550 secret-recipient@qq.com 服务器原文");
    },
    async block() {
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

  const blocked = await transientTools.get("pond_block").run({ email: "new@qq.com" }, {});
  assert.equal(blocked.content.ok, false);
  assert.match(blocked.content.error, /详细信息未公开/);
  assert.ok(!JSON.stringify(blocked).includes("getter 秘密"));
});
