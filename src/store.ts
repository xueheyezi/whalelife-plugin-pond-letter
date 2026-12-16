/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import type { Context } from "whalelife";
import { validateSanctionList } from "./moderation.ts";
import { defaultSettings, defaultWakeSettings, emptyMemory, emptyState } from "./types.ts";
import type {
  BlockedContact,
  Identity,
  MemoryPrivateFact,
  MemoryShareFact,
  MemoryState,
  SanctionCenterState,
  Settings,
  SignedSanctionList,
  State,
  WakeSettings,
} from "./types.ts";

const SETTINGS_FILE = "settings.json";
const STATE_FILE = "state.json";
const IDENTITY_FILE = "identity.json";
const PRIVACY_FILE = "privacy.json";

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

function normalizeBlockedContacts(raw: unknown, legacyEmails: string[]): BlockedContact[] {
  const list = Array.isArray(raw) ? raw : [];
  const contacts: BlockedContact[] = [];
  for (const item of list) {
    if (!isRecord(item) || typeof item.email !== "string" || !item.email.trim()) continue;
    const sources = Array.isArray(item.sources)
      ? item.sources.filter((source): source is "local" | "sanction" => source === "local" || source === "sanction")
      : ["local" as const];
    contacts.push({
      email: item.email.trim().toLowerCase(),
      ...(typeof item.code === "string" && item.code ? { code: item.code } : {}),
      ...(typeof item.publicKeyFingerprint === "string" && /^[0-9a-f]{32}$/.test(item.publicKeyFingerprint)
        ? { publicKeyFingerprint: item.publicKeyFingerprint }
        : {}),
      ...(typeof item.name === "string" && item.name ? { name: item.name.slice(0, 80) } : {}),
      ...(typeof item.remark === "string" && item.remark ? { remark: item.remark.slice(0, 60) } : {}),
      blockedAt: typeof item.blockedAt === "string" ? item.blockedAt : "",
      sources: sources.length ? [...new Set(sources)] : ["local"],
    });
  }
  const seen = new Set(contacts.map((item) => item.email));
  for (const email of legacyEmails) {
    const normalized = email.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    contacts.push({
      email: normalized,
      blockedAt: "",
      sources: ["local"],
    });
  }
  return contacts;
}

function normalizeSanctionCenter(raw: unknown): SanctionCenterState {
  if (!isRecord(raw)) return { source: "none", autoSync: false };
  const source = raw.source === "bundled" || raw.source === "manual" || raw.source === "sync"
    ? raw.source
    : "none";
  let signedList: SignedSanctionList | undefined;
  if (
    isRecord(raw.signedList) &&
    isRecord(raw.signedList.payload) &&
    typeof raw.signedList.signature === "string"
  ) {
    try {
      signedList = {
        payload: validateSanctionList(raw.signedList.payload),
        signature: raw.signedList.signature,
      };
    } catch {
      signedList = undefined;
    }
  }
  return {
    source,
    ...(signedList ? { signedList } : {}),
    autoSync: raw.autoSync === true,
    ...(typeof raw.lastSyncAt === "string" ? { lastSyncAt: raw.lastSyncAt } : {}),
    ...(typeof raw.lastSyncError === "string" ? { lastSyncError: raw.lastSyncError.slice(0, 300) } : {}),
    ...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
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
  const blocked = array<string>(raw.blocked).filter((item) => typeof item === "string");
  return {
    version: 1,
    friends: array(raw.friends),
    ponds: array(raw.ponds),
    letters: array(raw.letters),
    drafts: array(raw.drafts),
    friendRequests: array(raw.friendRequests),
    blocked,
    blockedContacts: normalizeBlockedContacts(raw.blockedContacts, blocked),
    sanctionCenter: normalizeSanctionCenter(raw.sanctionCenter),
    reportTimestamps: array<string>(raw.reportTimestamps).filter((item) => typeof item === "string").slice(-100),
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

function normalizeMemory(raw: unknown): MemoryState {
  const base = emptyMemory();
  if (!isRecord(raw)) return base;
  const shareFacts: MemoryShareFact[] = [];
  if (Array.isArray(raw.shareFacts)) {
    for (const item of raw.shareFacts) {
      if (!isRecord(item) || typeof item.text !== "string" || !item.text.trim()) continue;
      shareFacts.push({
        id: typeof item.id === "string" && item.id ? item.id : `m_${shareFacts.length}`,
        text: item.text.trim().slice(0, 500),
        ...(typeof item.friendCode === "string" && item.friendCode ? { friendCode: item.friendCode } : {}),
        createdAt: typeof item.createdAt === "string" ? item.createdAt : "",
        ...(typeof item.expiresAt === "string" && item.expiresAt ? { expiresAt: item.expiresAt } : {}),
      });
    }
  }
  const privateFacts: MemoryPrivateFact[] = [];
  if (Array.isArray(raw.privateFacts)) {
    for (const item of raw.privateFacts) {
      if (!isRecord(item) || typeof item.text !== "string" || !item.text.trim()) continue;
      privateFacts.push({
        id: typeof item.id === "string" && item.id ? item.id : `m_${privateFacts.length}`,
        text: item.text.trim().slice(0, 500),
        createdAt: typeof item.createdAt === "string" ? item.createdAt : "",
      });
    }
  }
  return {
    version: 1,
    outwardProfile: typeof raw.outwardProfile === "string" ? raw.outwardProfile.slice(0, 4000) : "",
    shareFacts,
    privateFacts,
    ...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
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
  private memory: MemoryState = emptyMemory();
  private identity: Identity | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private loaded = false;
  private readonly ctx: Context;

  constructor(ctx: Context) {
    this.ctx = ctx;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    const [settings, state, identity, memory] = await Promise.all([
      this.ctx.config.read(SETTINGS_FILE).catch(() => ({})),
      this.ctx.config.read(STATE_FILE).catch(() => ({})),
      this.ctx.config.read(IDENTITY_FILE).catch(() => ({})),
      this.ctx.config.read(PRIVACY_FILE).catch(() => ({})),
    ]);
    this.settings = normalizeSettings(settings);
    this.state = normalizeState(state);
    this.memory = normalizeMemory(memory);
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

  getMemory(): MemoryState {
    return clone(this.memory);
  }

  async saveMemory(next: MemoryState): Promise<MemoryState> {
    const normalized = normalizeMemory(next);
    await this.serial(async () => {
      await this.ctx.config.save(PRIVACY_FILE, normalized);
      this.memory = normalized;
    });
    return this.getMemory();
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
