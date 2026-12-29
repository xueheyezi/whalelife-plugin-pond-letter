/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import type { Context } from "whalelife";
import { tryValidateAvatar } from "./avatar.ts";
import { validateSanctionList } from "./moderation.ts";
import { defaultSettings, defaultWakeSettings, emptyMemory, emptyState } from "./types.ts";
import { isEmail, localDayKey } from "./util.ts";
import type {
  AutoReplyPacing,
  BlockedContact,
  Identity,
  MemoryPrivateFact,
  MemoryShareFact,
  MemoryState,
  OwnerNotifyFollowup,
  OwnerNotifyFollowupStatus,
  OwnerNotifyMode,
  OwnerNotifyProgress,
  ReplyFollowup,
  ReplyFollowupStatus,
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
const MAX_REPLY_FOLLOWUP_SPAN_MS = 24 * 60 * 60 * 1000;
const MAX_PENDING_WAKE_LETTERS = 500;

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
  const notifyMode: OwnerNotifyMode = raw.ownerNotifyMode === "important"
    || raw.ownerNotifyMode === "after-rounds"
    || raw.ownerNotifyMode === "every"
    || raw.ownerNotifyMode === "silent"
    ? raw.ownerNotifyMode
    : base.ownerNotifyMode;
  return {
    enabled: raw.enabled === true,
    quietStart: str(raw.quietStart, base.quietStart),
    quietEnd: str(raw.quietEnd, base.quietEnd),
    minIntervalMinutes: num(raw.minIntervalMinutes, base.minIntervalMinutes, 0, 1440),
    dailyLimit: num(raw.dailyLimit, base.dailyLimit, 0, 100),
    sessionId: str(raw.sessionId, ""),
    personaId: str(raw.personaId, ""),
    ownerNotifyMode: notifyMode,
    ownerNotifyAfterRounds: num(
      raw.ownerNotifyAfterRounds,
      base.ownerNotifyAfterRounds,
      1,
      20,
    ),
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
    ...((): { avatar?: string } => {
      const avatar = tryValidateAvatar(raw.avatar);
      return avatar ? { avatar } : {};
    })(),
    wake: normalizeWake(raw.wake),
    pollIntervalMinutes:
      typeof raw.pollIntervalMinutes === "number" && Number.isFinite(raw.pollIntervalMinutes)
        ? Math.min(10, Math.max(1, Math.round(raw.pollIntervalMinutes)))
        : base.pollIntervalMinutes,
    autonomousReplyDelaySeconds:
      typeof raw.autonomousReplyDelaySeconds === "number" && Number.isFinite(raw.autonomousReplyDelaySeconds)
        ? Math.min(300, Math.max(0, Math.round(raw.autonomousReplyDelaySeconds)))
        : base.autonomousReplyDelaySeconds,
    autoReplyDailyLimit:
      typeof raw.autoReplyDailyLimit === "number" && Number.isFinite(raw.autoReplyDailyLimit)
        ? Math.min(50, Math.max(0, Math.round(raw.autoReplyDailyLimit)))
        : base.autoReplyDailyLimit,
    autoReplyCooldownMinutes:
      typeof raw.autoReplyCooldownMinutes === "number" && Number.isFinite(raw.autoReplyCooldownMinutes)
        ? Math.min(720, Math.max(1, Math.round(raw.autoReplyCooldownMinutes)))
        : base.autoReplyCooldownMinutes,
    autoReplyConsecutiveLimit:
      typeof raw.autoReplyConsecutiveLimit === "number" && Number.isFinite(raw.autoReplyConsecutiveLimit)
        ? Math.min(20, Math.max(0, Math.round(raw.autoReplyConsecutiveLimit)))
        : base.autoReplyConsecutiveLimit,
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

function normalizeOwnerNotifyRounds(raw: unknown): OwnerNotifyProgress[] {
  if (!Array.isArray(raw)) return [];
  const progress = new Map<string, OwnerNotifyProgress>();
  for (const item of raw) {
    if (!isRecord(item) || typeof item.friendCode !== "string" || !item.friendCode.trim()) continue;
    const rounds = typeof item.rounds === "number" && Number.isFinite(item.rounds)
      ? Math.min(1000, Math.max(0, Math.round(item.rounds)))
      : 0;
    const friendCode = item.friendCode.trim().slice(0, 64);
    progress.set(friendCode, {
      friendCode,
      rounds,
      updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
    });
  }
  return [...progress.values()].slice(-500);
}

function normalizeOwnerNotifyFollowups(raw: unknown): OwnerNotifyFollowup[] {
  if (!Array.isArray(raw)) return [];
  const list: OwnerNotifyFollowup[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const friendCode = typeof item.friendCode === "string" ? item.friendCode.trim().slice(0, 64) : "";
    const threshold = typeof item.threshold === "number" && Number.isFinite(item.threshold)
      ? Math.min(20, Math.max(1, Math.round(item.threshold)))
      : 0;
    const status: OwnerNotifyFollowupStatus | null = item.status === "pending"
      || item.status === "queued"
      || item.status === "consumed"
      || item.status === "cancelled"
      || item.status === "failed"
      ? item.status
      : null;
    const createdAt = typeof item.createdAt === "string" ? item.createdAt : "";
    if (!id || !friendCode || !threshold || !status || !createdAt || ids.has(id)) continue;
    ids.add(id);
    list.push({
      id,
      friendCode,
      threshold,
      createdAt,
      status,
      ...(typeof item.wakeLogAt === "string" && item.wakeLogAt.trim()
        ? { wakeLogAt: item.wakeLogAt.trim().slice(0, 64) }
        : {}),
      ...(typeof item.reason === "string" && item.reason.trim()
        ? { reason: item.reason.trim().slice(0, 300) }
        : {}),
    });
  }
  if (list.length <= 100) return list;
  const active = list
    .filter((item) => item.status === "pending" || item.status === "queued")
    .slice(-100);
  const keepActive = new Set(active);
  const inactive = list.filter((item) => item.status !== "pending" && item.status !== "queued");
  const keepInactive = new Set(inactive.slice(-Math.max(0, 100 - keepActive.size)));
  return list.filter((item) => keepActive.has(item) || keepInactive.has(item));
}

function normalizeReplyFollowups(raw: unknown, rawState: Record<string, unknown>): ReplyFollowup[] {
  if (!Array.isArray(raw)) return [];
  const rawDrafts = Array.isArray(rawState.drafts) ? rawState.drafts.filter(isRecord) : [];
  const rawLetters = Array.isArray(rawState.letters) ? rawState.letters.filter(isRecord) : [];
  const inferSenderEmail = (draftId: string, replyTo: string): string => {
    const draft = rawDrafts.find((item) => item.id === draftId);
    const sourceId = replyTo || (typeof draft?.replyTo === "string" ? draft.replyTo.trim() : "");
    const toId = typeof draft?.toId === "string" ? draft.toId : "";
    if (!sourceId || !toId) return "";
    const source = rawLetters.find((item) =>
      item.id === sourceId &&
      item.direction === "in" &&
      item.fromCode === toId
    );
    const email = typeof source?.toEmail === "string" ? source.toEmail.trim().toLowerCase() : "";
    return email && isEmail(email) ? email : "";
  };
  const list: ReplyFollowup[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const draftId = typeof item.draftId === "string" ? item.draftId.trim() : "";
    const sessionId = typeof item.sessionId === "string" ? item.sessionId.trim() : "";
    const permission = item.permission === "full" ? "full" : item.permission === "ask" ? "ask" : null;
    const replyTo = typeof item.replyTo === "string" && item.replyTo.trim()
      ? item.replyTo.trim().slice(0, 128)
      : "";
    const explicitEmail = typeof item.senderEmail === "string" ? item.senderEmail.trim().toLowerCase() : "";
    let senderEmail = "";
    if (explicitEmail) {
      if (isEmail(explicitEmail)) senderEmail = explicitEmail;
    } else {
      senderEmail = inferSenderEmail(draftId, replyTo);
    }
    const senderEmailValid = !!senderEmail && isEmail(senderEmail);
    const status = item.status === "queued"
      || item.status === "consumed"
      || item.status === "cancelled"
      || item.status === "expired"
      || item.status === "failed"
      ? item.status
      : null;
    const createdAt = typeof item.createdAt === "string" ? item.createdAt : "";
    const expiresAt = typeof item.expiresAt === "string" ? item.expiresAt : "";
    const createdMs = Date.parse(createdAt);
    const expiresMs = Date.parse(expiresAt);
    const notBeforeMs = typeof item.notBefore === "string" && item.notBefore.trim()
      ? Date.parse(item.notBefore)
      : createdMs;
    const timeValid =
      Number.isFinite(createdMs) &&
      Number.isFinite(expiresMs) &&
      Number.isFinite(notBeforeMs) &&
      expiresMs > createdMs &&
      notBeforeMs < expiresMs &&
      expiresMs - createdMs <= MAX_REPLY_FOLLOWUP_SPAN_MS;
    if (
      !id ||
      !draftId ||
      !sessionId ||
      !permission ||
      !status ||
      ids.has(id)
    ) {
      continue;
    }
    ids.add(id);
    const safeCreatedMs = Number.isFinite(createdMs) ? createdMs : 0;
    const safeExpiresMs = Number.isFinite(expiresMs) ? expiresMs : safeCreatedMs;
    const safeNotBeforeMs = Number.isFinite(notBeforeMs) ? notBeforeMs : safeCreatedMs;
    let normalizedStatus: ReplyFollowupStatus = status;
    let reason = typeof item.reason === "string" && item.reason.trim()
      ? item.reason.trim().slice(0, 300)
      : undefined;
    if (normalizedStatus === "queued") {
      if (!timeValid) {
        normalizedStatus = "expired";
        reason ||= "后续轮记录时间无效，已停用，草稿保留给主人确认";
      } else if (!senderEmailValid) {
        normalizedStatus = "failed";
        reason ||= "来源邮箱无效，后续轮已停用，草稿保留给主人确认";
      } else if (expiresMs <= Date.now()) {
        normalizedStatus = "expired";
        reason ||= "后续轮确认已过期，草稿保留给主人确认";
      }
    }
    list.push({
      id,
      draftId,
      sessionId,
      ...(typeof item.personaId === "string" && item.personaId ? { personaId: item.personaId.slice(0, 200) } : {}),
      permission,
      senderEmail,
      ...(typeof item.sessionEventCursor === "string" && item.sessionEventCursor.trim()
        ? { sessionEventCursor: item.sessionEventCursor.trim().slice(0, 200) }
        : {}),
      ...(replyTo ? { replyTo } : {}),
      createdAt: new Date(safeCreatedMs).toISOString(),
      notBefore: new Date(safeNotBeforeMs).toISOString(),
      expiresAt: new Date(safeExpiresMs).toISOString(),
      status: normalizedStatus,
      ...(reason ? { reason } : {}),
    });
  }
  return list.slice(-100);
}

function normalizePendingWakeLetterIds(raw: unknown, rawState: Record<string, unknown>): string[] {
  if (!Array.isArray(raw)) return [];
  const rawLetters = Array.isArray(rawState.letters) ? rawState.letters.filter(isRecord) : [];
  const existingIds = new Set(
    rawLetters
      .map((item) => (typeof item.id === "string" ? item.id.trim() : ""))
      .filter(Boolean),
  );
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id) || (existingIds.size > 0 && !existingIds.has(id))) continue;
    seen.add(id);
    result.push(id);
  }
  return result.slice(-MAX_PENDING_WAKE_LETTERS);
}

function normalizeAutoReplyPacing(raw: unknown): AutoReplyPacing[] {
  if (!Array.isArray(raw)) return [];
  const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
  const nowMs = Date.now();
  const byFriend = new Map<string, AutoReplyPacing>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const friendCode = typeof item.friendCode === "string" ? item.friendCode.trim().slice(0, 64) : "";
    if (!friendCode) continue;
    const clamp = (value: unknown, fallback: number, min: number, max: number) =>
      typeof value === "number" && Number.isFinite(value)
        ? Math.min(max, Math.max(min, Math.round(value)))
        : fallback;
    const dayKey = typeof item.dayKey === "string" && dayPattern.test(item.dayKey)
      ? item.dayKey
      : localDayKey();
    const cooldownDay = typeof item.cooldownDay === "string" && dayPattern.test(item.cooldownDay)
      ? item.cooldownDay
      : undefined;
    let cooldownUntil: string | undefined;
    if (typeof item.cooldownUntil === "string") {
      const untilMs = Date.parse(item.cooldownUntil);
      if (Number.isFinite(untilMs) && untilMs > nowMs && untilMs <= nowMs + 8 * 24 * 60 * 60 * 1000) {
        cooldownUntil = new Date(untilMs).toISOString();
      }
    }
    const updatedMs = typeof item.updatedAt === "string" ? Date.parse(item.updatedAt) : NaN;
    const updatedAt = Number.isFinite(updatedMs) ? new Date(updatedMs).toISOString() : new Date().toISOString();
    byFriend.set(friendCode, {
      friendCode,
      dayKey,
      dailyRounds: clamp(item.dailyRounds, 0, 0, 1000),
      ...(cooldownUntil ? { cooldownUntil } : {}),
      ...(cooldownDay ? { cooldownDay } : {}),
      consecutiveRounds: clamp(item.consecutiveRounds, 0, 0, 1000),
      updatedAt,
    });
  }
  return [...byFriend.values()]
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    .slice(-500);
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
  // Avatars come from other people's mail; re-validate on every load so a hand-edited
  // or older state file can never feed something scriptable back to the page.
  const withCleanAvatar = <T>(item: T): T => {
    const record = item as { avatar?: string };
    const avatar = tryValidateAvatar(record.avatar);
    const copy = { ...record };
    delete copy.avatar;
    return (avatar ? { ...copy, avatar } : copy) as T;
  };
  return {
    version: 1,
    friends: array<State["friends"][number]>(raw.friends).filter(isRecord).map(withCleanAvatar),
    ponds: array(raw.ponds),
    letters: array(raw.letters),
    compositions: array(raw.compositions).filter((item): item is State["compositions"][number] =>
      isRecord(item) && typeof item.id === "string" && typeof item.body === "string" &&
      typeof item.updatedAt === "string" && Number.isSafeInteger(item.revision) &&
      (item.toType === "friend" || item.toType === "pond" || item.toType === "members")),
    drafts: array(raw.drafts),
    friendRequests: array<State["friendRequests"][number]>(raw.friendRequests).filter(isRecord).map(withCleanAvatar),
    blocked,
    blockedContacts: normalizeBlockedContacts(raw.blockedContacts, blocked),
    sanctionCenter: normalizeSanctionCenter(raw.sanctionCenter),
    reportTimestamps: array<string>(raw.reportTimestamps).filter((item) => typeof item === "string").slice(-100),
    processedMessageIds: array<string>(raw.processedMessageIds).filter((item) => typeof item === "string"),
    processedLetterIds: array<string>(raw.processedLetterIds).filter((item) => typeof item === "string"),
    globalAutoSend: raw.globalAutoSend === true,
    outgoingRequests: array<State["outgoingRequests"][number]>(raw.outgoingRequests).filter(isRecord).map(withCleanAvatar),
    audit: array(raw.audit),
    wakeLog: array<string>(raw.wakeLog).filter((item) => typeof item === "string"),
    pendingWakeLetterIds: normalizePendingWakeLetterIds(raw.pendingWakeLetterIds, raw),
    ownerNotifyRounds: normalizeOwnerNotifyRounds(raw.ownerNotifyRounds),
    ownerNotifyFollowups: normalizeOwnerNotifyFollowups(raw.ownerNotifyFollowups),
    replyFollowups: normalizeReplyFollowups(raw.replyFollowups, raw),
    autoReplyPacing: normalizeAutoReplyPacing(raw.autoReplyPacing),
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
