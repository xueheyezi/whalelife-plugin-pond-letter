/*! WhaleLife plugin API contracts used by Pond Letter.
 * Copyright (c) 2026 iinukami and contributors.
 * Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { IncomingMessage, ServerResponse } from "node:http";

export type Permission = "off" | "ask" | "full";
export type Origin = { plugin?: string; channel?: string; platform?: string; action?: string };
export type OriginDetails = Pick<Origin, "platform" | "action">;
export type Dispose = () => void | Promise<void>;
export type Disposable = Dispose | { dispose: Dispose };

export interface PluginLogger {
  log(level: "debug" | "info" | "warn" | "error", message: string, extra?: unknown): void;
  debug(message: string, extra?: unknown): void;
  info(message: string, extra?: unknown): void;
  warn(message: string, extra?: unknown): void;
  error(message: string, extra?: unknown): void;
}

export interface PluginConfig {
  <T = Record<string, unknown>>(file?: string): T;
  read<T = Record<string, unknown>>(file?: string): Promise<T>;
  save<T>(file: string, value: T): Promise<void>;
}

export interface ToolSession {
  id?: string;
  permission: Permission;
  signal?: AbortSignal;
  personaId?: string;
  origin?: Origin;
  channel?: string;
  account?: string;
  peer?: string;
  sender?: string;
  readonly transientContext?: boolean;
  readonly contextScope?: "isolated" | "task";
  readonly contextScopeId?: string;
  readonly allowedTools?: readonly string[];
  [field: string]: unknown;
}

export type ToolSchema = Record<string, unknown>;

export interface ToolDefinition<Arguments = Record<string, unknown>, Result = unknown> {
  name: string;
  description: string;
  schema: ToolSchema;
  danger?: "safe" | "ask" | "full";
  origin?: OriginDetails;
  run(args: Arguments, session: ToolSession): Result | Promise<Result>;
}

export interface TransientToolOutput<Content = unknown, Receipt = unknown> {
  content: Content;
  receipt: Receipt | null;
}

export interface ToolsAPI {
  register<Arguments = Record<string, unknown>, Result = unknown>(
    tool: ToolDefinition<Arguments, Result>,
  ): Dispose;
  registerTransient<Arguments = Record<string, unknown>, Content = unknown, Receipt = unknown>(
    tool: ToolDefinition<Arguments, TransientToolOutput<Content, Receipt>>,
  ): Dispose;
}

export interface PersonaChoice {
  id: string;
  name: string;
  model: string | null;
}

export interface PersonasAPI {
  list(): PersonaChoice[];
}

export interface SessionInfo {
  id: string;
  name: string;
  updatedAt?: string;
}

export interface SessionRun {
  sessionId?: string;
  persona?: string;
  text: string;
  permission?: Permission;
  origin?: OriginDetails;
  signal?: AbortSignal;
  onChunk?: (text: string) => void;
}

export interface SessionQueuedRun extends SessionRun {
  priority?: number;
  key?: string;
  beforeRun?: () => boolean | Promise<boolean>;
}

export type TransientTaskData =
  | null
  | boolean
  | number
  | string
  | TransientTaskData[]
  | { [key: string]: TransientTaskData };

export interface TransientContext {
  mode: "isolated";
  tools?: readonly string[];
}

export interface TransientTask {
  data: TransientTaskData;
  excludeTools?: readonly string[];
}

export interface SessionTransientRun extends SessionRun {
  context?: TransientContext;
  task?: TransientTask;
}

export interface SessionQueuedTransientRun extends SessionQueuedRun {
  context?: TransientContext;
  task?: TransientTask;
}

export interface SessionContextInput {
  readonly sessionId: string;
  readonly personaId: string;
  readonly channel: string;
  readonly text: string;
  readonly signal: AbortSignal;
}

export type SessionContextProvider = (
  input: SessionContextInput,
) => string | null | undefined | Promise<string | null | undefined>;

export interface SessionAPI {
  readonly isolatedContext?: true;
  readonly transientTaskData?: true;
  list(): Promise<SessionInfo[]>;
  current(): Promise<string>;
  registerContextProvider?(provider: SessionContextProvider): Dispose;
  enqueue(input: SessionQueuedRun): Promise<string>;
  enqueueTransient(input: SessionQueuedTransientRun): Promise<string>;
}

export interface MemoryEvent {
  id?: string;
  ts?: string;
  session?: string;
  type?: string;
  role?: string;
  text?: string;
  name?: string;
  channel?: string;
  origin?: Origin;
  [field: string]: unknown;
}

export interface MemoryAPI {
  readSession(sessionId: string, limit?: number, beforeId?: string): Promise<MemoryEvent[]>;
}

export type PluginHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  context: { signal: AbortSignal },
) => unknown | Promise<unknown>;

export interface PageOptions {
  title: string;
  settings?: boolean;
  navigation?: boolean;
}

export interface PluginWeb {
  page(path: string, handler: PluginHandler, entry?: PageOptions): Dispose;
  api(path: string, handler: PluginHandler): Dispose;
}

export interface Context {
  readonly apiVersion: string;
  logger: PluginLogger;
  tools: ToolsAPI;
  memory: MemoryAPI;
  web: PluginWeb;
  signal: AbortSignal;
  personas: PersonasAPI;
  sessions: SessionAPI;
  config: PluginConfig;
  effect<T extends Disposable>(fn: () => T): T;
  on<Payload = unknown>(name: string, fn: (payload: Payload) => unknown | Promise<unknown>): Dispose;
  emit<Payload>(name: string, payload: Payload): void;
}
