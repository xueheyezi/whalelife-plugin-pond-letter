/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { apply } from "../index.ts";
import { fakeSessions, MemoryFiles } from "./helpers.ts";

class MockResponse {
  statusCode = 200;
  headers = new Map<string, unknown>();
  body = "";
  writableEnded = false;
  writableFinished = false;
  destroyed = false;

  setHeader(name: string, value: unknown) {
    this.headers.set(name.toLowerCase(), value);
  }

  end(chunk?: unknown) {
    if (chunk !== undefined) this.body += String(chunk);
    this.writableEnded = true;
    this.writableFinished = true;
  }
}

function mockRequest(method: string, url: string, body?: unknown) {
  const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const req: any = Readable.from(payload);
  req.method = method;
  req.url = url;
  req.headers = body === undefined ? {} : { "content-type": "application/json" };
  req.aborted = false;
  return req;
}

async function hostContext(files: MemoryFiles) {
  const pages = new Map<string, { handler: any; entry: any }>();
  const apis = new Map<string, any>();
  const tools = new Map<string, any>();
  const transientTools = new Map<string, any>();
  const sessions = fakeSessions();
  let contextProvider: ((input: any) => unknown) | undefined;
  const controller = new AbortController();
  const disposers: any[] = [];
  const ctx: any = {
    apiVersion: "1.0.0",
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    config: files.config,
    tools: {
      register(definition: any) {
        tools.set(definition.name, definition);
        return () => {};
      },
      registerTransient(definition: any) {
        transientTools.set(definition.name, definition);
        return () => {};
      },
    },
    web: {
      page(path: string, handler: any, entry?: any) {
        pages.set(path, { handler, entry });
        return () => {};
      },
      api(path: string, handler: any) {
        apis.set(path, handler);
        return () => {};
      },
    },
    sessions: {
      ...sessions.api,
      registerContextProvider(provider: any) {
        contextProvider = provider;
        return () => {};
      },
    },
    personas: { list: () => [{ id: "p1", name: "鲸鲸", model: null }] },
    signal: controller.signal,
    effect(fn: () => any) {
      disposers.push(fn());
      return fn;
    },
    on() {
      return () => {};
    },
    emit() {},
    provide() {},
    get() {},
  };
  return { ctx, pages, apis, tools, transientTools, getProvider: () => contextProvider, disposers };
}

test("插件入口注册页面、固定 API 路由、工具与上下文提供者", async () => {
  const files = new MemoryFiles();
  const host = await hostContext(files);
  await apply(host.ctx);

  assert.ok(host.pages.has("/plugins/pond-letter/inbox"));
  assert.equal(host.pages.get("/plugins/pond-letter/inbox")!.entry.settings, true);
  assert.equal(host.pages.get("/plugins/pond-letter/inbox")!.entry.navigation, true);
  assert.ok(host.pages.has("/plugins/pond-letter/app.js"));
  assert.ok(host.pages.has("/plugins/pond-letter/style.css"));
  assert.ok(host.pages.has("/plugins/pond-letter/api/state"));
  assert.ok(host.pages.has("/plugins/pond-letter/api/letter"));
  assert.ok(host.pages.has("/plugins/pond-letter/api/conversation"));
  const inboxResponse = new MockResponse();
  host.pages.get("/plugins/pond-letter/inbox")!.handler(
    mockRequest("GET", "/plugins/pond-letter/inbox"),
    inboxResponse,
  );
  assert.match(inboxResponse.body, /class="auth-guide"/);
  assert.match(inboxResponse.body, /如何获取 QQ 邮箱授权码/);
  assert.match(inboxResponse.body, /账号与安全/);

  const expectedApis = [
    "settings",
    "test-connection",
    "poll",
    "friend-card-preview",
    "friends-request",
    "friend-request",
    "friend",
    "auto-send-all",
    "block",
    "unblock",
    "memory-profile",
    "memory-share",
    "memory-private",
    "report-preview",
    "report-send",
    "sanctions-preview",
    "sanctions-import",
    "sanctions-sync",
    "sanctions-auto-sync",
    "ponds",
    "ponds-delete",
    "letters-send",
    "draft",
    "draft-decide",
    "draft-recover",
    "ask-fish",
  ];
  for (const name of expectedApis) {
    assert.ok(host.apis.has(`/plugins/pond-letter/api/${name}`), `缺少 API：${name}`);
  }
  assert.deepEqual([...host.tools.keys()].sort(), [
    "pond_block",
    "pond_decide",
    "pond_send_autonomous_reply",
    "pond_send_letter",
    "pond_status",
  ]);
  assert.deepEqual([...host.transientTools.keys()].sort(), [
    "pond_draft_letter",
    "pond_draft_reply",
    "pond_list_friends",
    "pond_list_letters",
    "pond_pending",
    "pond_read_letter",
    "pond_read_memory",
  ]);
  assert.equal(typeof host.getProvider(), "function");
  assert.equal(host.tools.get("pond_decide").danger, "ask");
  assert.deepEqual(host.tools.get("pond_decide").schema.required, ["decision"]);
  assert.equal(host.tools.get("pond_decide").schema.properties.draftIds.type, "array");
  assert.match(host.tools.get("pond_decide").description, /draftIds/);
  assert.equal(host.tools.get("pond_send_letter").danger, "ask");
  assert.equal(host.tools.get("pond_block").danger, "ask");
  assert.equal(host.tools.get("pond_send_autonomous_reply").danger, "ask");

  const call = async (name: string, method: string, url: string, body?: unknown) => {
    const res = new MockResponse();
    const route = `/plugins/pond-letter/api/${name}`;
    const handler = host.apis.get(route) ?? host.pages.get(route)?.handler;
    assert.ok(handler, `缺少路由：${name}`);
    await handler(
      mockRequest(method, url, body),
      res,
      { signal: host.ctx.signal },
    );
    return { status: res.statusCode, json: JSON.parse(res.body) };
  };

  const initial = await call("state", "GET", "/plugins/pond-letter/api/state");
  assert.equal(initial.status, 200);
  assert.equal(initial.json.ok, true);
  assert.equal(initial.json.state.configured, false);
  assert.equal(initial.json.state.settings.autonomousReplyDelaySeconds, 30);
  assert.equal(initial.json.state.settings.autoReplyDailyLimit, 10);
  assert.equal(initial.json.state.settings.autoReplyCooldownMinutes, 60);
  assert.equal(initial.json.state.settings.autoReplyConsecutiveLimit, 6);
  assert.match(initial.json.state.identity.code, /^wl-[a-z0-9]{10}$/);

  const missingCode = await call("conversation", "GET", "/plugins/pond-letter/api/conversation");
  assert.equal(missingCode.status, 400);
  assert.match(missingCode.json.error, /鱼友鱼码/);

  const saved = await call("settings", "POST", "/plugins/pond-letter/api/settings", {
    email: "fish@qq.com",
    displayName: "小鱼",
    authCode: "secret-auth-code",
    autonomousReplyDelaySeconds: 120,
    autoReplyDailyLimit: 12,
    autoReplyCooldownMinutes: 30,
    autoReplyConsecutiveLimit: 5,
  });
  assert.equal(saved.json.ok, true);
  assert.equal(saved.json.state.configured, true);
  assert.equal(saved.json.state.settings.autonomousReplyDelaySeconds, 120);
  assert.equal(saved.json.state.settings.autoReplyDailyLimit, 12);
  assert.equal(saved.json.state.settings.autoReplyCooldownMinutes, 30);
  assert.equal(saved.json.state.settings.autoReplyConsecutiveLimit, 5);
  assert.ok(!JSON.stringify(saved.json).includes("secret-auth-code"), "状态接口不得回传授权码");
  const invalidDelay = await call("settings", "POST", "/plugins/pond-letter/api/settings", {
    autonomousReplyDelaySeconds: 301,
  });
  assert.equal(invalidDelay.status, 400);
  assert.equal(invalidDelay.json.ok, false);
  assert.match(invalidDelay.json.error, /0 到 300 秒/);
  assert.equal((files.peek("settings.json") as any).autonomousReplyDelaySeconds, 120);

  const invalidPacing = await call("settings", "POST", "/plugins/pond-letter/api/settings", {
    autoReplyDailyLimit: 51,
  });
  assert.equal(invalidPacing.status, 400);
  assert.equal(invalidPacing.json.ok, false);
  assert.match(invalidPacing.json.error, /0 到 50 轮/);
  assert.equal((files.peek("settings.json") as any).autoReplyDailyLimit, 12);

  const preview = await call("friend-card-preview", "POST", "/plugins/pond-letter/api/friend-card-preview", {
    card: saved.json.state.identity.friendCard,
  });
  assert.equal(preview.json.ok, true);
  assert.equal(preview.json.friend.code, saved.json.state.identity.code);
  assert.ok(!preview.json.friend.emailMasked.includes("fish@qq.com"));

  const provider = host.getProvider()!;
  assert.equal(await provider({ sessionId: "s1", personaId: "p1", channel: "qq", text: "在吗" }), null);
});

test("鱼侧审批结构化拒绝临时外部资料轮次和非法决定值", async () => {
  const files = new MemoryFiles();
  const host = await hostContext(files);
  await apply(host.ctx);
  const decide = host.tools.get("pond_decide");

  const blocked = await decide.run(
    { id: "d_123", decision: "approve" },
    { permission: "full", transientContext: true },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.retryInNextTurn, true);
  assert.match(blocked.message, /本轮包含临时外部资料/);

  const invalid = await decide.run({ id: "d_123", decision: "allow" }, { permission: "full" });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.status, "invalid");
  assert.match(invalid.error, /决定只能是 approve 或 reject/);

  const missing = await decide.run({ id: "d_123" }, { permission: "full" });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, "invalid");
  assert.match(missing.error, /决定只能是 approve 或 reject/);
});

test("临时工具异常返回合法回执而不是抛出", async () => {
  const files = new MemoryFiles();
  const host = await hostContext(files);
  await apply(host.ctx);
  const read = host.transientTools.get("pond_read_letter");
  const block = host.tools.get("pond_block");

  const missingId = await read.run({}, { permission: "full" });
  assert.equal(missingId.content.ok, false);
  assert.equal(missingId.content.status, "failed");
  assert.equal(missingId.content.retryable, false);
  assert.match(missingId.content.error, /缺少信件编号/);
  assert.deepEqual(missingId.receipt, { action: "pond_read_letter", status: "failed" });

  const badEmail = await block.run({ email: 42 }, { permission: "full" });
  assert.equal(badEmail.ok, false);
  assert.equal(badEmail.status, "failed");
});
