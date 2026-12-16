/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { randomUUID } from "node:crypto";
import type { Context } from "whalelife";
import type { IncomingMail, MailCredentials, MailTransport, OutgoingMail } from "../src/mail.ts";

export class MemoryFiles {
  private readonly files = new Map<string, string>();

  readonly config = {
    read: async <T = Record<string, unknown>>(file = "config.json"): Promise<T> => {
      const raw = this.files.get(file);
      return (raw ? JSON.parse(raw) : {}) as T;
    },
    save: async <T>(file: string, value: T): Promise<void> => {
      this.files.set(file, JSON.stringify(value));
    },
  };

  peek(file: string): unknown {
    const raw = this.files.get(file);
    return raw ? JSON.parse(raw) : undefined;
  }
}

export interface FakeSessions {
  calls: { method: string; input: any }[];
  api: {
    list(): Promise<{ id: string; name: string; updatedAt?: string }[]>;
    current(): Promise<string>;
    enqueue(input: any): Promise<string>;
    enqueueTransient(input: any): Promise<string>;
  };
}

export function fakeSessions(options: { current?: string; supportsTransient?: boolean } = {}): FakeSessions {
  const calls: { method: string; input: any }[] = [];
  const api: any = {
    list: async () => [{ id: "s1", name: "主会话" }],
    current: async () => options.current ?? "s1",
    enqueue: async (input: any) => {
      calls.push({ method: "enqueue", input });
      return "ok";
    },
  };
  if (options.supportsTransient !== false) {
    api.enqueueTransient = async (input: any) => {
      calls.push({ method: "enqueueTransient", input });
      return "ok";
    };
  }
  return { calls, api };
}

export function fakeContext(files: MemoryFiles, sessions = fakeSessions()): Context {
  const controller = new AbortController();
  const ctx: any = {
    apiVersion: "1.0.0",
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    config: files.config,
    sessions: sessions.api,
    personas: { list: () => [{ id: "p1", name: "鲸鲸", model: null }] },
    signal: controller.signal,
    effect(fn: () => any) {
      return fn();
    },
    on() {
      return () => {};
    },
    emit() {},
  };
  return ctx as Context;
}

export class MemoryTransport implements MailTransport {
  readonly mailboxes = new Map<string, IncomingMail[]>();
  private readonly nextUid = new Map<string, number>();
  failNextSend: Error | null = null;
  failNextFetch: Error | null = null;
  pageSize = 50;
  verifyCalls = 0;
  sendDelayMs = 0;

  async verify(_credentials: MailCredentials): Promise<void> {
    this.verifyCalls++;
  }

  async send(_credentials: MailCredentials, mail: OutgoingMail): Promise<{ messageId: string }> {
    if (this.sendDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.sendDelayMs));
    }
    if (this.failNextSend) {
      const error = this.failNextSend;
      this.failNextSend = null;
      throw error;
    }
    const messageId = `<${randomUUID()}@pond.test>`;
    const key = mail.toEmail.toLowerCase();
    const uid = (this.nextUid.get(key) ?? 0) + 1;
    this.nextUid.set(key, uid);
    const incoming: IncomingMail = {
      uid,
      messageId,
      fromEmail: mail.fromEmail,
      fromName: mail.fromName,
      toEmail: mail.toEmail,
      subject: mail.subject,
      text: mail.text,
      headers: { ...mail.headers },
      date: new Date().toISOString(),
    };
    const list = this.mailboxes.get(key) ?? [];
    list.push(incoming);
    this.mailboxes.set(key, list);
    return { messageId };
  }

  async fetch(credentials: MailCredentials, options: Parameters<MailTransport["fetch"]>[1] = {}) {
    if (this.failNextFetch) {
      const error = this.failNextFetch;
      this.failNextFetch = null;
      throw error;
    }
    const key = credentials.email.toLowerCase();
    const uidValidity = "memory-1";
    const cursor = options.cursor?.uidValidity === uidValidity ? options.cursor.lastUid : 0;
    const matching = (this.mailboxes.get(key) ?? [])
      .filter((item) => (item.uid ?? 0) > cursor)
      .filter((item) => !options.since || !item.date || Date.parse(item.date) >= options.since.getTime());
    const messages = matching.slice(0, Math.max(1, Math.min(this.pageSize, options.limit ?? this.pageSize)));
    const lastUid = messages.length ? messages[messages.length - 1].uid ?? cursor : cursor;
    return {
      messages,
      cursor: { uidValidity, lastUid },
      hasMore: matching.length > messages.length,
    };
  }
}
