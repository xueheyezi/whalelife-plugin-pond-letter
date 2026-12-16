/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import type { Context } from "whalelife";
import { defaultSettings, defaultWakeSettings, emptyState } from "./types.ts";
import type { Identity, Settings, State, WakeSettings } from "./types.ts";

const SETTINGS_FILE = "settings.json";
const STATE_FILE = "state.json";
const IDENTITY_FILE = "identity.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function normalizeWake(raw: unknown): WakeSettings {
  const base = defaultWakeSettings();
  if (!isRecord(raw)) return base;
  const str = (value: unknown, fallback: string) => (typeof value === "string" ? value : fallback);
  const num = (value: unknown, fallback: number, min: number, max: number) => {
    const parsed = typeof value === "number" && Number.isFinite(value) ? value : fallback;
    return Math.min(max, Math.max(min, Math.round(parsed)));
  };
  return {
    enabled: raw.enabled === true,
    quietStart: str(raw.quietStart, base.quietStart),
    quietEnd: str(raw.quietEnd, base.quietEnd),
    minIntervalMinutes: num(raw.minIntervalMinutes, base.minIntervalMinutes, 0, 1440),
    dailyLimit: num(raw.dailyLimit, base.dailyLimit, 0, 100),
    sessionId: str(raw.sessionId, ""),
    personaId: str(raw.personaId, ""),
  };
}

function normalizeSettings(raw: unknown): Settings {
  const base = defaultSettings();
  if (!isRecord(raw)) return base;
  return {
    version: 1,
    email: typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "",
    displayName: typeof raw.displayName === "string" ? raw.displayName.trim() : "",
    authCode: typeof raw.authCode === "string" ? raw.authCode : "",
    wake: normalizeWake(raw.wake),
    pollIntervalMinutes:
      typeof raw.pollIntervalMinutes === "number" && Number.isFinite(raw.pollIntervalMinutes)
        ? Math.min(10, Math.max(1, Math.round(raw.pollIntervalMinutes)))
        : base.pollIntervalMinutes,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : undefined,
  };
}

function normalizeState(raw: unknown): State {
  const base = emptyState();
  if (!isRecord(raw)) return base;
  const array = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
  const mailCursor = isRecord(raw.mailCursor)
    && typeof raw.mailCursor.uidValidity === "string"
    && raw.mailCursor.uidValidity.length > 0
    && typeof raw.mailCursor.lastUid === "number"
    && Number.isSafeInteger(raw.mailCursor.lastUid)
    && raw.mailCursor.lastUid >= 0
    ? { uidValidity: raw.mailCursor.uidValidity, lastUid: raw.mailCursor.lastUid }
    : undefined;
  return {
    version: 1,
    friends: array(raw.friends),
    ponds: array(raw.ponds),
    letters: array(raw.letters),
    drafts: array(raw.drafts),
    friendRequests: array(raw.friendRequests),
    blocked: array<string>(raw.blocked).filter((item) => typeof item === "string"),
    processedMessageIds: array<string>(raw.processedMessageIds).filter((item) => typeof item === "string"),
    processedLetterIds: array<string>(raw.processedLetterIds).filter((item) => typeof item === "string"),
    globalAutoSend: raw.globalAutoSend === true,
    outgoingRequests: array(raw.outgoingRequests),
    audit: array(raw.audit),
    wakeLog: array<string>(raw.wakeLog).filter((item) => typeof item === "string"),
    mailCursor,
    lastPollAt: typeof raw.lastPollAt === "string" ? raw.lastPollAt : undefined,
    lastPollError: typeof raw.lastPollError === "string" ? raw.lastPollError : undefined,
    ignoredUnknown: typeof raw.ignoredUnknown === "number" && raw.ignoredUnknown >= 0 ? raw.ignoredUnknown : 0,
  };
}

function normalizeIdentity(raw: unknown): Identity | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.publicKey !== "string" || typeof raw.privateKey !== "string" || typeof raw.code !== "string") return null;
  return {
    version: 1,
    publicKey: raw.publicKey,
    privateKey: raw.privateKey,
    code: raw.code,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
  };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class PondStore {
  private settings: Settings = defaultSettings();
  private state: State = emptyState();
  private identity: Identity | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private loaded = false;
  private readonly ctx: Context;

  constructor(ctx: Context) {
    this.ctx = ctx;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    const [settings, state, identity] = await Promise.all([
      this.ctx.config.read(SETTINGS_FILE).catch(() => ({})),
      this.ctx.config.read(STATE_FILE).catch(() => ({})),
      this.ctx.config.read(IDENTITY_FILE).catch(() => ({})),
    ]);
    this.settings = normalizeSettings(settings);
    this.state = normalizeState(state);
    if (isRecord(state) && typeof state.globalAutoSend !== "boolean" && isRecord(settings) && settings.globalAutoSend === true) {
      this.state.globalAutoSend = true;
    }
    this.identity = normalizeIdentity(identity);
    this.loaded = true;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  getSettings(): Settings {
    return clone(this.settings);
  }

  getState(): State {
    return clone(this.state);
  }

  getIdentity(): Identity | null {
    return this.identity ? clone(this.identity) : null;
  }

  async saveSettings(next: Settings): Promise<Settings> {
    const normalized = normalizeSettings(next);
    await this.serial(async () => {
      await this.ctx.config.save(SETTINGS_FILE, normalized);
      this.settings = normalized;
    });
    return this.getSettings();
  }

  async saveSettingsAndState<T>(
    nextSettings: Settings,
    mutator: (draft: State) => T | Promise<T>,
  ): Promise<{ result: T; settings: Settings; state: State }> {
    const normalized = normalizeSettings(nextSettings);
    return this.serial(async () => {
      const draft = clone(this.state);
      const result = await mutator(draft);
      await this.ctx.config.save(SETTINGS_FILE, normalized);
      await this.ctx.config.save(STATE_FILE, draft);
      this.settings = normalized;
      this.state = draft;
      return { result, settings: clone(normalized), state: clone(draft) };
    });
  }

  async saveIdentity(next: Identity): Promise<Identity> {
    await this.serial(async () => {
      await this.ctx.config.save(IDENTITY_FILE, next);
      this.identity = next;
    });
    return clone(next);
  }

  async mutateState<T>(mutator: (draft: State) => T | Promise<T>): Promise<{ result: T; state: State }> {
    return this.serial(async () => {
      const draft = clone(this.state);
      const result = await mutator(draft);
      await this.ctx.config.save(STATE_FILE, draft);
      this.state = draft;
      return { result, state: clone(draft) };
    });
  }

  async replaceState(next: State): Promise<State> {
    const normalized = normalizeState(next);
    await this.serial(async () => {
      await this.ctx.config.save(STATE_FILE, normalized);
      this.state = normalized;
    });
    return this.getState();
  }
}
