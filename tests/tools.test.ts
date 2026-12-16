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

  const pending = await sender.transientTools.get("pond_pending").run({}, { permission: "full" });
  assert.match(pending.content.notice, /不能在同一轮调用 pond_decide/);

  const blocked = await sender.tools.get("pond_decide").run(
    { decision: "approve" },
    { permission: "full", transientContext: true },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.retryInNextTurn, true);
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
    (await recipient.service.publicState()).letters.inbox.some((letter) => letter.subject === "初次见面"),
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
  assert.equal(calls.length, 0);
  const multipleJson = JSON.stringify(multiple);
  for (const secret of ["私密主题一", "私密正文一", "私密鱼友", "私密申请人", "私密申请备注"]) {
    assert.ok(!multipleJson.includes(secret), `needs_choice 不应泄露内容：${secret}`);
  }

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

  state.friendRequests = [];
  state.drafts = [
    { id: "d_one", status: "pending", subject: "主题", body: "正文", toName: "鱼友" },
  ];
  const draftHandled = await decide.run({ decision: "approve", note: "主人同意" }, {});
  assert.equal(draftHandled.ok, true);
  assert.equal(draftHandled.status, "sent");
  assert.deepEqual(calls[1], { id: "d_one", decision: "approve", note: "主人同意" });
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
