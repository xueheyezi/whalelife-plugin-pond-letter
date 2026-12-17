/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Context } from "whalelife";
import type { PondService } from "./service.ts";

const BASE = "/plugins/pond-letter/";
const MAX_JSON_BYTES = 600 * 1024;

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(value));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const contentType = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") throw new Error("请求必须使用 application/json");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_JSON_BYTES) throw new Error("请求内容过大");
    chunks.push(buffer);
  }
  if (!size) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("请求内容不是有效的 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("请求内容格式不正确");
  return parsed as Record<string, unknown>;
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message.slice(0, 300);
  return "操作失败";
}

async function loadAsset(name: string): Promise<string> {
  const candidates = [new URL(`./web/${name}`, import.meta.url), new URL(`../web/${name}`, import.meta.url)];
  for (const url of candidates) {
    try {
      return await readFile(url, "utf8");
    } catch {
      // try next location (source tree vs bundled dist)
    }
  }
  throw new Error(`缺少页面资源：${name}`);
}

function queryParam(req: IncomingMessage, name: string): string {
  const url = new URL(req.url ?? "/", "http://local");
  return url.searchParams.get(name) ?? "";
}

export async function registerWeb(ctx: Context, service: PondService): Promise<void> {
  const html = await loadAsset("index.html");
  const script = await loadAsset("app.js");
  const style = await loadAsset("style.css");

  const pageHandler = (_req: IncomingMessage, res: ServerResponse) => {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'",
    );
    res.end(html);
  };

  ctx.web.page(BASE + "inbox", pageHandler, { title: "鱼塘来信", settings: true, navigation: true });
  ctx.web.page(BASE + "app.js", (_req, res) => {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(script);
  });
  ctx.web.page(BASE + "style.css", (_req, res) => {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/css; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(style);
  });

  const api = (path: string, handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>) => {
    ctx.web.api(BASE + "api/" + path, async (req, res) => {
      try {
        await handler(req, res);
      } catch (error) {
        ctx.logger.warn("鱼塘页面请求失败", { path, error: errorText(error) });
        sendJson(res, 400, { ok: false, error: errorText(error) });
      }
    });
  };
  const get = (path: string, handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>) => {
    ctx.web.page(BASE + "api/" + path, async (req, res) => {
      try {
        await handler(req, res);
      } catch (error) {
        ctx.logger.warn("鱼塘页面请求失败", { path, error: errorText(error) });
        sendJson(res, 400, { ok: false, error: errorText(error) });
      }
    });
  };

  get("state", async (_req, res) => {
    sendJson(res, 200, { ok: true, state: await service.ownerState() });
  });

  api("settings", async (req, res) => {
    const body = await readJson(req);
    const state = await service.updateSettings({
      email: body.email as string | undefined,
      displayName: body.displayName as string | undefined,
      authCode: body.authCode as string | undefined,
      clearAuthCode: body.clearAuthCode === true,
      wake: body.wake as any,
      globalAutoSend: typeof body.globalAutoSend === "boolean" ? body.globalAutoSend : undefined,
      pollIntervalMinutes:
        typeof body.pollIntervalMinutes === "number" ? body.pollIntervalMinutes : undefined,
      autonomousReplyDelaySeconds:
        typeof body.autonomousReplyDelaySeconds === "number" ? body.autonomousReplyDelaySeconds : undefined,
      autoReplyDailyLimit:
        typeof body.autoReplyDailyLimit === "number" ? body.autoReplyDailyLimit : undefined,
      autoReplyCooldownMinutes:
        typeof body.autoReplyCooldownMinutes === "number" ? body.autoReplyCooldownMinutes : undefined,
      autoReplyConsecutiveLimit:
        typeof body.autoReplyConsecutiveLimit === "number" ? body.autoReplyConsecutiveLimit : undefined,
    });
    sendJson(res, 200, { ok: true, state });
  });

  api("test-connection", async (_req, res) => {
    await service.testConnection();
    sendJson(res, 200, { ok: true });
  });

  api("poll", async (_req, res) => {
    const result = await service.pollNow();
    sendJson(res, 200, { ok: true, received: result.received, processed: result.processed, state: await service.ownerState() });
  });

  api("friend-card-preview", async (req, res) => {
    const body = await readJson(req);
    const friend = await service.previewFriendCard(String(body.card ?? ""));
    sendJson(res, 200, { ok: true, friend });
  });

  api("friends-request", async (req, res) => {
    const body = await readJson(req);
    const result = await service.sendFriendRequest(String(body.card ?? ""), typeof body.note === "string" ? body.note : undefined);
    sendJson(res, 200, { ok: true, requestId: result.requestId });
  });

  api("friend-request", async (req, res) => {
    const body = await readJson(req);
    const id = String(body.id ?? "");
    if (!id) throw new Error("缺少好友申请编号");
    const action = String(body.action ?? "");
    if (action === "accept") sendJson(res, 200, { ok: true, state: await service.acceptFriendRequest(id) });
    else if (action === "reject") sendJson(res, 200, { ok: true, state: await service.rejectFriendRequest(id) });
    else throw new Error("未知的好友申请操作");
  });

  api("friend", async (req, res) => {
    const body = await readJson(req);
    const code = String(body.code ?? "");
    if (!code) throw new Error("缺少鱼友鱼码");
    const action = String(body.action ?? "");
    if (action === "auto-send") {
      const value = body.value === null ? null : body.value === true ? true : body.value === false ? false : undefined;
      if (value === undefined) throw new Error("自主发送设置无效");
      sendJson(res, 200, { ok: true, state: await service.setFriendAutoSend(code, value) });
    } else if (action === "remark") {
      if (typeof body.remark !== "string") throw new Error("备注必须是文字");
      sendJson(res, 200, { ok: true, state: await service.setFriendRemark(code, body.remark) });
    } else if (action === "remove") {
      sendJson(res, 200, { ok: true, state: await service.removeFriend(code) });
    } else if (action === "block") {
      sendJson(res, 200, { ok: true, state: await service.blockFriend(code) });
    } else {
      throw new Error("未知的鱼友操作");
    }
  });

  api("auto-send-all", async (req, res) => {
    const body = await readJson(req);
    if (typeof body.value !== "boolean") throw new Error("自主发送设置无效");
    sendJson(res, 200, { ok: true, state: await service.setAllAutoSend(body.value) });
  });

  api("block", async (req, res) => {
    const body = await readJson(req);
    if (typeof body.code === "string" && body.code.trim()) {
      sendJson(res, 200, { ok: true, state: await service.blockFriend(body.code) });
    } else {
      sendJson(res, 200, { ok: true, state: await service.block(String(body.email ?? "")) });
    }
  });

  api("unblock", async (req, res) => {
    const body = await readJson(req);
    sendJson(res, 200, {
      ok: true,
      state: await service.unblock(String(body.code ?? body.email ?? body.identifier ?? "")),
    });
  });

  api("memory-profile", async (req, res) => {
    const body = await readJson(req);
    sendJson(res, 200, {
      ok: true,
      state: await service.updateOutwardProfile(String(body.value ?? "")),
    });
  });

  api("memory-share", async (req, res) => {
    const body = await readJson(req);
    const action = String(body.action ?? "");
    if (action === "add") {
      sendJson(res, 200, {
        ok: true,
        state: await service.addShareFact({
          text: String(body.text ?? ""),
          friendCode: typeof body.friendCode === "string" && body.friendCode ? body.friendCode : undefined,
          expiresAt: typeof body.expiresAt === "string" && body.expiresAt ? body.expiresAt : undefined,
        }),
      });
    } else if (action === "remove") {
      sendJson(res, 200, {
        ok: true,
        state: await service.removeShareFact(String(body.id ?? "")),
      });
    } else {
      throw new Error("未知的记忆操作");
    }
  });

  api("memory-private", async (req, res) => {
    const body = await readJson(req);
    const action = String(body.action ?? "");
    if (action === "add") {
      sendJson(res, 200, { ok: true, state: await service.addPrivateFact(String(body.text ?? "")) });
    } else if (action === "remove") {
      sendJson(res, 200, { ok: true, state: await service.removePrivateFact(String(body.id ?? "")) });
    } else {
      throw new Error("未知的记忆操作");
    }
  });

  api("report-preview", async (req, res) => {
    const body = await readJson(req);
    const result = await service.previewReport({
      code: String(body.code ?? ""),
      reason: String(body.reason ?? "") as any,
      letterIds: Array.isArray(body.letterIds) ? body.letterIds.map(String) : undefined,
      note: typeof body.note === "string" ? body.note : undefined,
      contact: typeof body.contact === "string" ? body.contact : undefined,
    });
    sendJson(res, 200, { ok: true, ...result });
  });

  api("report-send", async (req, res) => {
    const body = await readJson(req);
    const result = await service.sendPreparedReport(String(body.bundleText ?? ""));
    sendJson(res, 200, {
      ok: true,
      ...result,
      state: await service.ownerState(),
    });
  });

  api("sanctions-preview", async (req, res) => {
    const body = await readJson(req);
    sendJson(res, 200, { ok: true, preview: await service.previewSanctionImport(body.payload) });
  });

  api("sanctions-import", async (req, res) => {
    const body = await readJson(req);
    sendJson(res, 200, { ok: true, state: await service.importSanctionList(body.payload) });
  });

  api("sanctions-sync", async (_req, res) => {
    const result = await service.syncSanctions();
    sendJson(res, 200, { ok: true, ...result, state: await service.ownerState() });
  });

  api("sanctions-auto-sync", async (req, res) => {
    const body = await readJson(req);
    if (typeof body.value !== "boolean") throw new Error("自动同步设置无效");
    sendJson(res, 200, {
      ok: true,
      state: await service.setSanctionAutoSync(body.value),
    });
  });

  api("ponds", async (req, res) => {
    const body = await readJson(req);
    const memberCodes = Array.isArray(body.memberCodes) ? body.memberCodes.map(String) : [];
    const state = await service.savePond({
      id: typeof body.id === "string" && body.id ? body.id : undefined,
      name: String(body.name ?? ""),
      memberCodes,
    });
    sendJson(res, 200, { ok: true, state });
  });

  api("ponds-delete", async (req, res) => {
    const body = await readJson(req);
    sendJson(res, 200, { ok: true, state: await service.deletePond(String(body.id ?? "")) });
  });

  get("letter", async (req, res) => {
    const id = queryParam(req, "id");
    if (!id) throw new Error("缺少信件编号");
    const letter = await service.readLetter(id, { markRead: true });
    sendJson(res, 200, { ok: true, letter });
  });

  get("conversation", async (req, res) => {
    const code = queryParam(req, "code");
    const markRead = queryParam(req, "markRead") !== "0";
    const conversation = await service.readConversation(code, { markRead });
    sendJson(res, 200, { ok: true, conversation, state: await service.ownerState() });
  });

  api("letters-send", async (req, res) => {
    const body = await readJson(req);
    const toType = body.toType === "pond" ? "pond" : body.toType === "members" ? "members" : "friend";
    const result = await service.sendOwnerLetter({
      toType,
      toId: typeof body.toId === "string" && body.toId ? body.toId : undefined,
      subject: String(body.subject ?? ""),
      body: String(body.body ?? ""),
      replyTo: typeof body.replyTo === "string" && body.replyTo ? body.replyTo : undefined,
      confirmPrivate: body.confirmPrivate === true,
    });
    sendJson(res, 200, {
      ok: true,
      state: await service.ownerState(),
      sent: result.sent,
      failed: result.failed,
      errors: result.errors,
    });
  });

  api("draft", async (req, res) => {
    const body = await readJson(req);
    const id = String(body.id ?? "");
    if (!id) throw new Error("缺少草稿编号");
    await service.updateDraft(id, {
      body: typeof body.body === "string" ? body.body : undefined,
    });
    sendJson(res, 200, { ok: true, state: await service.ownerState() });
  });

  api("draft-decide", async (req, res) => {
    const body = await readJson(req);
    const id = String(body.id ?? "");
    if (!id) throw new Error("缺少草稿编号");
    const note = typeof body.note === "string" ? body.note : undefined;
    let result = null;
    if (body.action === "approve") {
      result = await service.approveDraft(id, note, "owner", {
        confirmPrivate: body.confirmPrivate === true,
      });
    }
    else if (body.action === "reject") await service.rejectDraft(id, note, "owner");
    else throw new Error("未知的草稿操作");
    sendJson(res, 200, { ok: true, result, state: await service.ownerState() });
  });

  api("draft-recover", async (req, res) => {
    const body = await readJson(req);
    const id = typeof body.id === "string" ? body.id : "";
    if (!id) throw new Error("缺少草稿编号");
    const outcome = body.outcome === "sent" ? "sent" : body.outcome === "pending" ? "pending" : "";
    if (!outcome) throw new Error("恢复结果只能是 sent 或 pending");
    const note = typeof body.note === "string" ? body.note.slice(0, 200) : undefined;
    await service.recoverSendingDraft(id, outcome, note);
    sendJson(res, 200, { ok: true, state: await service.ownerState() });
  });

  api("ask-fish", async (req, res) => {
    const body = await readJson(req);
    if (body.action !== "reply") throw new Error("只支持让鱼回信");
    const letterId = String(body.letterId ?? "");
    if (!letterId) throw new Error("缺少信件编号");
    await service.askFishReply(letterId);
    sendJson(res, 200, { ok: true });
  });
}
