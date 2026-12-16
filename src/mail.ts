/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { createHash } from "node:crypto";
import { ImapFlow } from "imapflow";
// @ts-expect-error nodemailer does not ship type declarations
import nodemailer from "nodemailer";
// @ts-expect-error mailparser does not ship type declarations
import { simpleParser } from "mailparser";

export const QQ_SMTP = { host: "smtp.qq.com", port: 465, secure: true } as const;
export const QQ_IMAP = { host: "imap.qq.com", port: 993, secure: true } as const;

export interface MailCredentials {
  email: string;
  authCode: string;
}

export interface OutgoingMail {
  fromEmail: string;
  fromName: string;
  toEmail: string;
  toName: string;
  subject: string;
  text: string;
  headers: Record<string, string>;
}

export interface IncomingMail {
  uid?: number;
  messageId: string;
  fromEmail: string;
  fromName: string;
  toEmail: string;
  subject: string;
  text: string;
  headers: Record<string, string>;
  date?: string;
}

export interface MailFetchCursor {
  uidValidity: string;
  lastUid: number;
}

export interface MailFetchResult {
  messages: IncomingMail[];
  cursor?: MailFetchCursor;
  hasMore: boolean;
}

export interface MailFetchOptions {
  since?: Date;
  limit?: number;
  cursor?: MailFetchCursor;
  signal?: AbortSignal;
}

export interface MailTransport {
  verify(credentials: MailCredentials, signal?: AbortSignal): Promise<void>;
  send(credentials: MailCredentials, mail: OutgoingMail, signal?: AbortSignal): Promise<{ messageId: string }>;
  fetch(credentials: MailCredentials, options?: MailFetchOptions): Promise<MailFetchResult>;
}

export interface MailServerConfig {
  host: string;
  port: number;
  secure: boolean;
}

export interface MailTransportConfig {
  smtp: MailServerConfig;
  imap: MailServerConfig;
  /** 测试或自定义传输入口；默认使用 nodemailer 的 SMTP 传输。 */
  transportFactory?: (config: MailServerConfig, credentials: MailCredentials) => any;
}

const MAX_RAW_BYTES = 1024 * 1024;
const MAX_FETCH_BYTES = 256 * 1024;
const SMTP_TIMEOUTS = { connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 } as const;
const IMAP_TIMEOUTS = { connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 } as const;

function abortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason;
  return new DOMException("操作已取消", "AbortError");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal);
}

function assertCredentials(credentials: MailCredentials): void {
  if (typeof credentials?.email !== "string" || !credentials.email.trim()) throw new Error("缺少邮箱地址");
  if (typeof credentials?.authCode !== "string" || !credentials.authCode.trim()) throw new Error("缺少邮箱授权码");
}

function cleanAddress(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function firstAddress(input: unknown): { address: string; name: string } {
  const list = Array.isArray(input) ? input : [input];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const value = (item as { value?: unknown }).value;
    const entries = Array.isArray(value) ? value : [value];
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;
      const address = cleanAddress((entry as { address?: unknown }).address);
      if (!address) continue;
      const name = cleanAddress((entry as { name?: unknown }).name);
      return { address, name };
    }
  }
  return { address: "", name: "" };
}

function headerValueToString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(headerValueToString).filter(Boolean).join(", ");
  if (Buffer.isBuffer(value)) return value.toString("utf8").trim();
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object") {
    const text = (value as { text?: unknown }).text;
    if (typeof text === "string") return text.trim();
  }
  return "";
}

function fallbackMessageId(mail: Pick<OutgoingMail, "fromEmail" | "toEmail" | "subject" | "text">): string {
  const digest = createHash("sha256")
    .update([mail.fromEmail, mail.toEmail, mail.subject, mail.text].join("\n"))
    .digest("hex")
    .slice(0, 32);
  return `<pond-${digest}@whalelife.local>`;
}

function rawFallbackMessageId(raw: Buffer, uid?: number): string {
  const digest = createHash("sha256").update(raw).digest("hex").slice(0, 32);
  return `<raw-${uid ?? "0"}-${digest}@whalelife.local>`;
}

export async function parseRawMail(raw: Buffer | string, uid?: number): Promise<IncomingMail> {
  const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw ?? ""), "utf8");
  if (!buffer.length) throw new Error("邮件内容为空");
  if (buffer.length > MAX_RAW_BYTES) throw new Error("邮件内容过大");
  let parsed: any;
  try {
    parsed = await simpleParser(buffer, {
      skipHtmlToText: true,
      skipTextToHtml: true,
      skipImageLinks: true,
    });
  } catch {
    throw new Error("无法解析邮件内容");
  }
  const from = firstAddress(parsed?.from);
  const to = firstAddress(parsed?.to);
  const subject = typeof parsed?.subject === "string" ? parsed.subject : "";
  const text = typeof parsed?.text === "string" ? parsed.text : "";
  const messageId = cleanAddress(parsed?.messageId).slice(0, 500) || rawFallbackMessageId(buffer, uid);
  const headers: Record<string, string> = {};
  const rawHeaders = parsed?.headers;
  if (rawHeaders instanceof Map) {
    for (const [rawName, value] of rawHeaders) {
      const name = String(rawName).toLowerCase();
      if (!name.startsWith("x-whalelife-")) continue;
      const text = headerValueToString(value);
      if (text) headers[name] = text;
    }
  } else if (rawHeaders && typeof rawHeaders === "object") {
    for (const [rawName, value] of Object.entries(rawHeaders)) {
      const name = rawName.toLowerCase();
      if (!name.startsWith("x-whalelife-")) continue;
      const text = headerValueToString(value);
      if (text) headers[name] = text;
    }
  }
  const date = parsed?.date instanceof Date && !Number.isNaN(parsed.date.getTime())
    ? parsed.date.toISOString()
    : undefined;
  return {
    ...(uid === undefined ? {} : { uid }),
    messageId,
    fromEmail: from.address,
    fromName: from.name,
    toEmail: to.address,
    subject,
    text,
    headers,
    ...(date ? { date } : {}),
  };
}

function createSmtpTransport(config: MailServerConfig, credentials: MailCredentials) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: credentials.email, pass: credentials.authCode },
    ...SMTP_TIMEOUTS,
  });
}

function createImapClient(config: MailServerConfig, credentials: MailCredentials): ImapFlow {
  return new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: credentials.email, pass: credentials.authCode },
    logger: false,
    ...IMAP_TIMEOUTS,
  });
}

async function verifyImap(config: MailServerConfig, credentials: MailCredentials, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  const client = createImapClient(config, credentials);
  const onAbort = () => {
    try { client.close(); } catch { /* 连接可能尚未建立 */ }
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await client.connect();
    throwIfAborted(signal);
    const lock = await client.getMailboxLock("INBOX");
    try {
      throwIfAborted(signal);
    } finally {
      lock.release();
    }
  } catch (error) {
    if (signal?.aborted) throw abortError(signal);
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    try {
      if (client.usable) await client.logout();
      else client.close();
    } catch {
      try { client.close(); } catch { /* 已关闭 */ }
    }
  }
}

export function createMailTransport(config: MailTransportConfig): MailTransport {
  if (!config?.smtp?.host || !config?.imap?.host) throw new Error("邮件服务器配置无效");
  const makeTransporter = config.transportFactory ?? createSmtpTransport;
  return {
    async verify(credentials, signal) {
      assertCredentials(credentials);
      throwIfAborted(signal);
      const transporter = makeTransporter(config.smtp, credentials);
      const onAbort = () => {
        try { transporter.close(); } catch { /* 连接可能尚未建立 */ }
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        await transporter.verify();
        throwIfAborted(signal);
      } catch (error) {
        if (signal?.aborted) throw abortError(signal);
        throw error;
      } finally {
        signal?.removeEventListener("abort", onAbort);
        try { transporter.close(); } catch { /* 已关闭 */ }
      }
      await verifyImap(config.imap, credentials, signal);
    },

    async send(credentials, mail, signal) {
      assertCredentials(credentials);
      if (!mail?.fromEmail || !mail?.toEmail) throw new Error("缺少发件人或收件人地址");
      if (typeof mail.subject !== "string" || typeof mail.text !== "string") throw new Error("邮件内容无效");
      throwIfAborted(signal);
      const transporter = makeTransporter(config.smtp, credentials);
      const onAbort = () => {
        try { transporter.close(); } catch { /* 连接可能尚未建立 */ }
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const info = await transporter.sendMail({
          from: { name: mail.fromName || credentials.email, address: mail.fromEmail },
          to: { name: mail.toName || mail.toEmail, address: mail.toEmail },
          subject: mail.subject,
          text: mail.text,
          headers: { ...mail.headers },
        });
        return {
          messageId: typeof info?.messageId === "string" && info.messageId
            ? info.messageId
            : fallbackMessageId(mail),
        };
      } catch (error) {
        if (signal?.aborted) throw abortError(signal);
        throw error;
      } finally {
        signal?.removeEventListener("abort", onAbort);
        try { transporter.close(); } catch { /* 已关闭 */ }
      }
    },

    async fetch(credentials, options = {}) {
      assertCredentials(credentials);
      throwIfAborted(options.signal);
      const limit = Math.min(Math.max(Math.floor(options.limit ?? 50), 1), 200);
      const client = createImapClient(config.imap, credentials);
      const onAbort = () => {
        try { client.close(); } catch { /* 连接可能尚未建立 */ }
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      let lock: { release(): void } | undefined;
      try {
        await client.connect();
        throwIfAborted(options.signal);
        lock = await client.getMailboxLock("INBOX");
        throwIfAborted(options.signal);
        const uidValidity = client.mailbox && "uidValidity" in client.mailbox
          ? String(client.mailbox.uidValidity)
          : "";
        const cursor = options.cursor && uidValidity && options.cursor.uidValidity === uidValidity
          ? options.cursor
          : undefined;
        const query: Record<string, unknown> = { header: { "X-WhaleLife-Pond": "1" } };
        if (cursor) query.uid = `${Math.max(0, cursor.lastUid) + 1}:*`;
        else if (options.since) query.since = options.since;
        const found = await client.search(query as any, { uid: true });
        throwIfAborted(options.signal);
        const allUids = Array.isArray(found)
          ? [...new Set(found.filter((uid) => Number.isInteger(uid) && uid > (cursor?.lastUid ?? 0)))].sort((a, b) => a - b)
          : [];
        const uids = allUids.slice(0, limit);
        const lastUid = uids.length
          ? Math.max(cursor?.lastUid ?? 0, uids[uids.length - 1])
          : cursor?.lastUid ?? 0;
        const nextCursor = uidValidity ? { uidValidity, lastUid } : undefined;
        if (!uids.length) return { messages: [], ...(nextCursor ? { cursor: nextCursor } : {}), hasMore: false };
        const messages = await client.fetchAll(
          uids,
          { uid: true, source: { maxLength: MAX_FETCH_BYTES }, internalDate: true },
          { uid: true },
        );
        throwIfAborted(options.signal);
        const result: IncomingMail[] = [];
        for (const message of messages) {
          if (!message?.source) continue;
          try {
            const parsed = await parseRawMail(message.source, message.uid);
            if (message.internalDate instanceof Date && !Number.isNaN(message.internalDate.getTime())) {
              parsed.date = message.internalDate.toISOString();
            }
            result.push(parsed);
          } catch {
            // 无法解析的单封邮件跳过，不影响其他信件。
          }
        }
        result.sort((a, b) => {
          if (a.uid !== undefined && b.uid !== undefined && a.uid !== b.uid) return a.uid - b.uid;
          const left = a.date ? Date.parse(a.date) : Number.NaN;
          const right = b.date ? Date.parse(b.date) : Number.NaN;
          if (Number.isNaN(left) && Number.isNaN(right)) return (a.uid ?? 0) - (b.uid ?? 0);
          if (Number.isNaN(left)) return -1;
          if (Number.isNaN(right)) return 1;
          return left - right;
        });
        return {
          messages: result,
          ...(nextCursor ? { cursor: nextCursor } : {}),
          hasMore: allUids.length > uids.length,
        };
      } catch (error) {
        if (options.signal?.aborted) throw abortError(options.signal);
        throw error;
      } finally {
        options.signal?.removeEventListener("abort", onAbort);
        try { lock?.release(); } catch { /* 已释放 */ }
        try {
          if (client.usable) await client.logout();
          else client.close();
        } catch {
          try { client.close(); } catch { /* 已关闭 */ }
        }
      }
    },
  };
}

export const qqMailTransport: MailTransport = createMailTransport({ smtp: QQ_SMTP, imap: QQ_IMAP });
