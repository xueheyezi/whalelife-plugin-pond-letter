/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import type { MailFetchCursor } from "./mail.ts";

export type LetterKind = "letter" | "friend-request" | "friend-accept";

export interface PondMember {
  code: string;
  name: string;
}

export interface Friend {
  email: string;
  code: string;
  name: string;
  publicKey: string;
  addedAt: string;
  /** null = follow the global auto-send setting. */
  autoSend: boolean | null;
}

export interface Pond {
  id: string;
  name: string;
  memberCodes: string[];
  createdAt: string;
}

export type LetterStatus = "received" | "sent" | "failed";

export interface LetterRecord {
  id: string;
  direction: "in" | "out";
  fromEmail: string;
  fromName: string;
  fromCode: string;
  toEmail: string;
  toName: string;
  toCode?: string;
  subject: string;
  body: string;
  sentAt: string;
  receivedAt?: string;
  readAt?: string;
  replyTo?: string;
  pondId?: string;
  pondName?: string;
  members?: PondMember[];
  messageId?: string;
  status: LetterStatus;
  error?: string;
}

export type DraftStatus = "pending" | "sending" | "sent" | "rejected";

export interface DraftRecipient {
  email: string;
  code: string;
  name: string;
}

export interface Draft {
  id: string;
  toType: "friend" | "pond";
  toId: string;
  toName: string;
  subject: string;
  body: string;
  replyTo?: string;
  pondId?: string;
  pondName?: string;
  members?: PondMember[];
  createdBy: "fish" | "owner";
  createdAt: string;
  status: DraftStatus;
  decidedAt?: string;
  decisionNote?: string;
  sendingAt?: string;
  sentAt?: string;
  error?: string;
  recipients?: DraftRecipient[];
}

export type RequestStatus = "pending" | "accepted" | "rejected";

export interface FriendRequest {
  id: string;
  direction: "in" | "out";
  email: string;
  code: string;
  name: string;
  publicKey: string;
  note?: string;
  createdAt: string;
  status: RequestStatus;
}

export interface AuditEntry {
  at: string;
  actor: "owner" | "fish" | "system";
  action: string;
  target?: string;
  detail?: string;
}

export interface WakeSettings {
  enabled: boolean;
  quietStart: string;
  quietEnd: string;
  minIntervalMinutes: number;
  dailyLimit: number;
  sessionId: string;
  personaId: string;
}

export interface Settings {
  version: 1;
  email: string;
  displayName: string;
  authCode: string;
  wake: WakeSettings;
  pollIntervalMinutes: number;
  createdAt?: string;
}

export interface State {
  version: 1;
  friends: Friend[];
  ponds: Pond[];
  letters: LetterRecord[];
  drafts: Draft[];
  friendRequests: FriendRequest[];
  blocked: string[];
  processedMessageIds: string[];
  processedLetterIds: string[];
  globalAutoSend: boolean;
  outgoingRequests: {
    email: string;
    code: string;
    name: string;
    publicKey: string;
    sentAt: string;
  }[];
  audit: AuditEntry[];
  wakeLog: string[];
  mailCursor?: MailFetchCursor;
  lastPollAt?: string;
  lastPollError?: string;
  ignoredUnknown: number;
}

export interface Identity {
  version: 1;
  publicKey: string;
  privateKey: string;
  code: string;
  createdAt: string;
}

export interface LetterSummary {
  id: string;
  direction: "in" | "out";
  fromName: string;
  fromCode: string;
  toName: string;
  toCode?: string;
  subject: string;
  sentAt: string;
  receivedAt?: string;
  readAt?: string;
  replyTo?: string;
  pondName?: string;
  status: LetterStatus;
  preview: string;
}

export interface PublicState {
  configured: boolean;
  settings: {
    email: string;
    displayName: string;
    hasAuthCode: boolean;
    wake: WakeSettings;
    globalAutoSend: boolean;
    pollIntervalMinutes: number;
  };
  identity: {
    code: string;
    friendCard: string;
  };
  friends: (Omit<Friend, "publicKey" | "email"> & {
    email: string;
    emailMasked: string;
    effectiveAutoSend: boolean;
  })[];
  ponds: (Pond & { members: PondMember[] })[];
  letters: {
    inbox: LetterSummary[];
    outbox: LetterSummary[];
  };
  drafts: Draft[];
  friendRequests: FriendRequest[];
  blocked: string[];
  status: {
    lastPollAt?: string;
    lastPollError?: string;
    polling: boolean;
    lastWakeAt?: string;
  };
  audit: AuditEntry[];
  sessions: { id: string; name: string }[];
  personas: { id: string; name: string }[];
}

export function emptyState(): State {
  return {
    version: 1,
    friends: [],
    ponds: [],
    letters: [],
    drafts: [],
    friendRequests: [],
    blocked: [],
    processedMessageIds: [],
    processedLetterIds: [],
    globalAutoSend: false,
    outgoingRequests: [],
    audit: [],
    wakeLog: [],
    ignoredUnknown: 0,
  };
}

export function defaultWakeSettings(): WakeSettings {
  return {
    enabled: false,
    quietStart: "23:00",
    quietEnd: "07:00",
    minIntervalMinutes: 30,
    dailyLimit: 6,
    sessionId: "",
    personaId: "",
  };
}

export function defaultSettings(): Settings {
  return {
    version: 1,
    email: "",
    displayName: "",
    authCode: "",
    wake: defaultWakeSettings(),
    pollIntervalMinutes: 2,
  };
}
