/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import type { MailFetchCursor } from "./mail.ts";

export type LetterKind = "letter" | "friend-request" | "friend-accept" | "avatar-update";

export interface PondMember {
  code: string;
  name: string;
}

export interface Friend {
  email: string;
  code: string;
  name: string;
  /** Private local note for the owner; never sent in friend cards or mail. */
  remark?: string;
  publicKey: string;
  addedAt: string;
  /** Raster avatar exchanged during the friend handshake or refreshed by an avatar-update letter, "mime:base64". Never trusted blindly. */
  avatar?: string;
  /** Signed letter timestamp, independent of the bounded letter ID history. */
  avatarSentAt?: string;
  /** One signed reply to our request may still be in flight after crossed requests. */
  pendingAcceptFor?: string;
  /** A crossed confirmation may arrive before the sender's original request. */
  pendingRequestId?: string;
  /** null = follow the global auto-send setting. */
  autoSend: boolean | null;
}

export type SanctionLevel = "warning" | "restricted" | "temporary_ban" | "permanent_ban";
export type SanctionEntryStatus = "active" | "revoked";
export type SanctionEffectiveStatus = "active" | "expired" | "revoked";
export type SanctionReasonCode =
  | "harassment"
  | "spam_scam"
  | "privacy_request"
  | "impersonation"
  | "illegal_sexual"
  | "other";

export interface SanctionEntry {
  code: string;
  publicKeyFingerprint: string;
  level: SanctionLevel;
  reasonCode: SanctionReasonCode;
  caseId: string;
  summary: string;
  issuedAt: string;
  expiresAt?: string;
  status: SanctionEntryStatus;
  revokedAt?: string;
}

export interface SanctionListPayload {
  schema: "whalelife.pond.sanction-list.v1";
  version: number;
  generatedAt: string;
  entries: SanctionEntry[];
}

export interface SignedSanctionList {
  payload: SanctionListPayload;
  signature: string;
}

export interface SanctionCenterState {
  source: "none" | "bundled" | "manual" | "sync";
  signedList?: SignedSanctionList;
  autoSync: boolean;
  lastSyncAt?: string;
  lastSyncError?: string;
  updatedAt?: string;
}

export interface SanctionView extends SanctionEntry {
  effectiveStatus: SanctionEffectiveStatus;
  localRelation: "friend" | "blocked" | "none";
}

export interface BlockedContact {
  email: string;
  code?: string;
  publicKeyFingerprint?: string;
  name?: string;
  remark?: string;
  blockedAt: string;
  sources: ("local" | "sanction")[];
}

export interface MemoryShareFact {
  id: string;
  text: string;
  friendCode?: string;
  createdAt: string;
  expiresAt?: string;
}

export interface MemoryPrivateFact {
  id: string;
  text: string;
  createdAt: string;
}

export interface MemoryState {
  version: 1;
  outwardProfile: string;
  shareFacts: MemoryShareFact[];
  privateFacts: MemoryPrivateFact[];
  updatedAt?: string;
}

export interface OutwardMemory {
  profile: string;
  shareFacts: {
    id: string;
    text: string;
    friendCode?: string;
    expiresAt?: string;
  }[];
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
  /** Owner's local bookmark. Never included in the signed mail or fish tools. */
  starred?: boolean;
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
  signature?: string;
  senderPublicKey?: string;
  status: LetterStatus;
  error?: string;
}

/** A private work in progress, never part of the approval queue. */
export interface Composition {
  id: string;
  revision: number;
  updatedAt: string;
  toType: "friend" | "pond" | "members";
  toId?: string;
  replyTo?: string;
  body: string;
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
  privacy?: DraftPrivacy;
}

export interface PrivacyFindingView {
  category: string;
  severity: "warning" | "high";
  message: string;
}

export interface PrivacyReviewView {
  risk: "none" | "warning" | "high";
  findings: PrivacyFindingView[];
}

export interface DraftPrivacy extends PrivacyReviewView {
  checkedAt: string;
}

export type RequestStatus = "pending" | "accepted" | "rejected";

export interface FriendRequest {
  id: string;
  letterId?: string;
  direction: "in" | "out";
  email: string;
  code: string;
  name: string;
  publicKey: string;
  note?: string;
  /** Avatar attached to the request letter, if it passed validation. */
  avatar?: string;
  avatarSentAt?: string;
  createdAt: string;
  status: RequestStatus;
}

export interface PublicFriendRequest extends FriendRequest {
  sanction?: SanctionView;
}

export interface AuditEntry {
  at: string;
  actor: "owner" | "fish" | "system";
  action: string;
  target?: string;
  detail?: string;
}

export type OwnerNotifyMode = "important" | "after-rounds" | "every" | "silent";

export interface OwnerNotifyProgress {
  friendCode: string;
  rounds: number;
  updatedAt: string;
}

export type OwnerNotifyFollowupStatus = "pending" | "queued" | "consumed" | "cancelled" | "failed";

export interface OwnerNotifyFollowup {
  id: string;
  friendCode: string;
  threshold: number;
  createdAt: string;
  status: OwnerNotifyFollowupStatus;
  wakeLogAt?: string;
  reason?: string;
}

export type ReplyFollowupStatus = "queued" | "consumed" | "cancelled" | "expired" | "failed";

export interface ReplyFollowup {
  id: string;
  draftId: string;
  sessionId: string;
  personaId?: string;
  permission: "ask" | "full";
  senderEmail: string;
  sessionEventCursor?: string;
  replyTo?: string;
  createdAt: string;
  notBefore: string;
  expiresAt: string;
  status: ReplyFollowupStatus;
  reason?: string;
}

export interface AutoReplyPacing {
  friendCode: string;
  dayKey: string;
  dailyRounds: number;
  cooldownUntil?: string;
  cooldownDay?: string;
  consecutiveRounds: number;
  updatedAt: string;
}

export interface WakeSettings {
  enabled: boolean;
  quietStart: string;
  quietEnd: string;
  minIntervalMinutes: number;
  dailyLimit: number;
  sessionId: string;
  personaId: string;
  ownerNotifyMode: OwnerNotifyMode;
  ownerNotifyAfterRounds: number;
}

export interface Settings {
  version: 1;
  email: string;
  displayName: string;
  authCode: string;
  /** Owner's own avatar (validated raster), sent in friend handshakes. */
  avatar?: string;
  wake: WakeSettings;
  pollIntervalMinutes: number;
  autonomousReplyDelaySeconds: number;
  autoReplyDailyLimit: number;
  autoReplyCooldownMinutes: number;
  autoReplyConsecutiveLimit: number;
  createdAt?: string;
}

export interface State {
  version: 1;
  friends: Friend[];
  ponds: Pond[];
  letters: LetterRecord[];
  compositions: Composition[];
  drafts: Draft[];
  friendRequests: PublicFriendRequest[];
  blocked: string[];
  blockedContacts: BlockedContact[];
  sanctionCenter: SanctionCenterState;
  reportTimestamps: string[];
  processedMessageIds: string[];
  processedLetterIds: string[];
  globalAutoSend: boolean;
  outgoingRequests: {
    letterId?: string;
    email: string;
    code: string;
    name: string;
    publicKey: string;
    sentAt: string;
  }[];
  audit: AuditEntry[];
  wakeLog: string[];
  pendingWakeLetterIds: string[];
  ownerNotifyRounds: OwnerNotifyProgress[];
  ownerNotifyFollowups: OwnerNotifyFollowup[];
  replyFollowups: ReplyFollowup[];
  autoReplyPacing: AutoReplyPacing[];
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
  starred?: boolean;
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

export interface ConversationLetter {
  id: string;
  direction: "in" | "out";
  fromName: string;
  fromCode: string;
  toName: string;
  toCode?: string;
  subject: string;
  body: string;
  sentAt: string;
  receivedAt?: string;
  readAt?: string;
  replyTo?: string;
  pondName?: string;
  members?: PondMember[];
  status: LetterStatus;
}

export interface Conversation {
  code: string;
  friend: {
    code: string;
    name: string;
    remark?: string;
  } | null;
  letters: ConversationLetter[];
  total: number;
  unread: number;
  markedRead: number;
}

export interface PublicState {
  configured: boolean;
  settings: {
    email: string;
    displayName: string;
    hasAuthCode: boolean;
    avatar?: string;
    wake: WakeSettings;
    globalAutoSend: boolean;
    pollIntervalMinutes: number;
    autonomousReplyDelaySeconds: number;
    autoReplyDailyLimit: number;
    autoReplyCooldownMinutes: number;
    autoReplyConsecutiveLimit: number;
  };
  identity: {
    code: string;
    friendCard: string;
  };
  friends: (Omit<Friend, "publicKey" | "email"> & {
    email: string;
    emailMasked: string;
    effectiveAutoSend: boolean;
    sanction?: SanctionView;
  })[];
  ponds: (Pond & { members: PondMember[] })[];
  letters: {
    inbox: LetterSummary[];
    outbox: LetterSummary[];
  };
  drafts: Draft[];
  friendRequests: FriendRequest[];
  blocked: string[];
  blockedContacts: BlockedContact[];
  outwardMemory: OutwardMemory;
  sanctions: {
    version: number;
    source: SanctionCenterState["source"];
    autoSync: boolean;
    lastSyncAt?: string;
    lastSyncError?: string;
    updatedAt?: string;
    entries: SanctionView[];
  };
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

export interface OwnerState extends PublicState {
  compositions: Composition[];
  draftReviews: { id: string; recipients: PondMember[]; skipped: string[]; error?: string }[];
  ownerMemory: MemoryState;
  reportRecipient: string;
}

export function emptyState(): State {
  return {
    version: 1,
    friends: [],
    ponds: [],
    letters: [],
    compositions: [],
    drafts: [],
    friendRequests: [],
    blocked: [],
    blockedContacts: [],
    sanctionCenter: {
      source: "none",
      autoSync: false,
    },
    reportTimestamps: [],
    processedMessageIds: [],
    processedLetterIds: [],
    globalAutoSend: false,
    outgoingRequests: [],
    audit: [],
    wakeLog: [],
    pendingWakeLetterIds: [],
    ownerNotifyRounds: [],
    ownerNotifyFollowups: [],
    replyFollowups: [],
    autoReplyPacing: [],
    ignoredUnknown: 0,
  };
}

export function emptyMemory(): MemoryState {
  return {
    version: 1,
    outwardProfile: "",
    shareFacts: [],
    privateFacts: [],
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
    ownerNotifyMode: "important",
    ownerNotifyAfterRounds: 3,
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
    autonomousReplyDelaySeconds: 30,
    autoReplyDailyLimit: 10,
    autoReplyCooldownMinutes: 60,
    autoReplyConsecutiveLimit: 6,
  };
}
