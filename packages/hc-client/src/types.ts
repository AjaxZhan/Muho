import type { HcNodeStatus } from '@muho/shared';

/** Structured JSON-RPC 2.0 error returned by hc-core 0.1.23 (carrying stable `data.kind`). */
export class HcRpcError extends Error {
  readonly code: number;
  readonly kind?: string;
  readonly data?: unknown;

  constructor(options: { code: number; message: string; kind?: string; data?: unknown }) {
    super(options.kind ? `${options.kind}: ${options.message}` : options.message);
    this.name = 'HcRpcError';
    this.code = options.code;
    this.kind = options.kind;
    this.data = options.data;
  }
}

/** Mirrors hc 0.1.23 OpenRPC 1.3.2 Status schema (OSC 7501). */
export interface HcTerminalStatus {
  state: HcNodeStatus;
  app?: string;
  kind?: 'permission' | 'question' | 'auth' | null;
  msg?: string;
  progress?: number | null;
  title?: string;
}

export interface HcTerminalForeground {
  argv?: string[];
  cwd?: string;
  name?: string;
  pid?: number | null;
}

/** Mirrors hc 0.1.23 OpenRPC 1.3.2 Terminal schema. */
export interface HcTerminal {
  address: string;
  name: string | null;
  cwd: string;
  state: 'live' | 'finished';
  status: HcTerminalStatus | null;
  turn: number;
  parent: string | null;
  labels: Record<string, string>;
  keep: boolean;
  notify: boolean;
  exit_code: number | null;
  reason: string | null;
  argv?: string[];
  cols?: number;
  rows?: number;
  title?: string;
  pid?: number | null;
  created_ms?: number;
  finished_ms?: number | null;
  reported?: boolean;
  screen?: string;
  foreground?: HcTerminalForeground | null;
}

/** Mirrors hc 0.1.23 OpenRPC 1.3.2 MachineView schema. */
export interface HcMachine {
  name: string;
  state: 'connecting' | 'connected' | 'needs_login' | 'unreachable';
  target?: string | null;
  via?: boolean;
  host?: string;
  id?: string;
  version?: string;
  session?: string | null;
  temporary?: boolean;
  since_ms?: number | null;
  why?: string | null;
  keeps_running_after_logout?: boolean | null;
  logout_linger_user?: string | null;
}

export interface HcMachineAddParams {
  target?: string;
  via?: string;
  name?: string;
  session?: string;
  temporary?: boolean;
  /** When true, invokes `hc machine add --install --json` to auto-install/upgrade `hc` on the remote machine. */
  install?: boolean;
}

export interface HcCoreInfo {
  id: string;
  name: string;
}

export interface HcHelloResult {
  generation: number;
  version: string;
  core: HcCoreInfo;
  framed: boolean;
  methods: string[];
  features: string[];
  keeps_running_after_logout?: boolean | null;
  logout_linger_user?: string | null;
}

export interface HcServerStatus {
  core: HcCoreInfo;
  version: string;
  pid: number;
  uptime_ms: number;
  live: number;
  finished: number;
}

export interface HcInitialSize {
  cols: number;
  rows: number;
}

export interface HcRunParams {
  on?: string;
  name?: string;
  cwd?: string;
  argv?: string[];
  line?: string;
  env?: Record<string, string>;
  labels?: Record<string, string>;
  parent?: string;
  no_parent?: boolean;
  no_notify?: boolean;
  outlive_parent?: boolean;
  keep?: boolean;
  rm?: boolean;
  wait?: boolean;
  timeout?: number;
  display?: HcDisplayFacts;
  size?: HcInitialSize;
  /** Convenience shorthand; serialized as `size: { cols, rows }` on wire. */
  cols?: number;
  /** Convenience shorthand; serialized as `size: { cols, rows }` on wire. */
  rows?: number;
}

export interface HcSendParams {
  terminal: string;
  text: string;
  /** Strictly 'idle' | 'working' in hc 0.1.23; NEVER pass 'idle' when target is 'done'. */
  if?: 'idle' | 'working';
  force?: boolean;
  wait?: boolean;
  timeout?: number;
}

export interface HcSendResult {
  started?: boolean | null;
  /** Program status word when text went in (`idle` | `working` | `done` | `blocked` | `error` | null). */
  status?: HcNodeStatus | null;
  turn: number;
  wait?: unknown | null;
}

export interface HcFileReadParams {
  on?: string;
  cwd?: string;
  path: string;
  offset?: number;
  limit?: number;
}

export interface HcFileReadResult {
  text: string;
  first: number;
  last: number;
  lines: number;
}

export interface HcFileWriteParams {
  on?: string;
  cwd?: string;
  path: string;
  /** UTF-8 string (default) or raw Uint8Array, or pre-encoded base64 if `encoding === 'base64'`. */
  data: string | Uint8Array;
  encoding?: 'utf8' | 'base64';
}

export interface HcFileWriteResult {
  bytes: number;
  path: string;
}

export interface HcExecParams {
  on?: string;
  argv?: string[];
  line?: string;
  cwd?: string;
  env?: Record<string, string>;
  /** Optional base64-encoded stdin bytes. */
  input?: string;
  timeout?: number;
}

export interface HcExecResult {
  code: number | null;
  signal: number | null;
  /** Base64-encoded stdout (first 8 MiB). */
  stdout: string;
  /** Base64-encoded stderr (first 1 MiB). */
  stderr: string;
  truncated: boolean;
  timed_out: boolean;
  ms: number;
}

export interface HcDisplayFacts {
  fg?: string | null;
  bg?: string | null;
  cursor?: string | null;
  cell?: [number, number] | null;
}

export interface HcAttachParams {
  terminal: string;
  cols: number;
  rows: number;
  /** Line count (uint), NEVER boolean! */
  history?: number;
  observe?: boolean;
  resize_notifications?: boolean;
  resumed?: boolean;
  display?: HcDisplayFacts;
  /**
   * When true (default), incoming PTY bytes are automatically acknowledged to the
   * CREDIT controller after delivering to `onData` listeners. Set to false to drive
   * backpressure explicitly via `stream.ack(bytes)` / `stream.pause()` / `stream.resume()`.
   */
  autoCredit?: boolean;
}

export interface HcAttachCloseEvent {
  reason?: string;
  raw?: unknown;
}

export interface HcAttachStream {
  readonly channel: number;
  readonly terminal: HcTerminal;
  readonly resizeNotifications: boolean;
  readonly automaticInput: boolean;
  readonly closed: boolean;
  onData(listener: (chunk: Uint8Array) => void): () => void;
  onResize(listener: (size: { cols: number; rows: number }) => void): () => void;
  onClose(listener: (event: HcAttachCloseEvent) => void): () => void;
  write(data: Uint8Array | string): void;
  writeAutomaticInput(data: Uint8Array | string): void;
  resize(cols: number, rows: number): void;
  focus(focused: boolean): void;
  facts(display: HcDisplayFacts): void;
  ack(bytes: number): void;
  pause(): void;
  resume(): void;
  close(): void;
}

export interface HcSubscribeParams {
  terminal?: string;
  children_of?: string;
  labels?: Record<string, string>;
  docs?: string[];
}

export interface HcEventPayload {
  seq: number;
  kind?: string;
  type?: string;
  terminal?: string | HcTerminal;
  [key: string]: unknown;
}

export interface HcMissedPayload {
  seq: number;
  terminals: HcTerminal[];
  [key: string]: unknown;
}

export interface HcHeartbeatPayload {
  seq: number;
}

export interface HcEventSubscription {
  readonly channel: number | null;
  readonly initialSeq: number;
  readonly initialTerminals: HcTerminal[];
  readonly lastSeq: number;
  readonly closed: boolean;
  onEvent(listener: (event: HcEventPayload) => void): () => void;
  onMissed(listener: (snapshot: HcMissedPayload) => void): () => void;
  onHeartbeat(listener: (hb: HcHeartbeatPayload) => void): () => void;
  onClose(listener: (event: HcAttachCloseEvent) => void): () => void;
  close(): void;
}

export interface HcDocGetParams {
  name: string;
  on?: string;
}

export interface HcDocGetResult {
  value: unknown;
  version: number;
}

export interface HcDocSetParams {
  name: string;
  on?: string;
  value: unknown;
  version: number;
}

export interface HcDocSetResult {
  version: number;
}

/**
 * Contract for communicating with hc-core (real `hc connect` framed JSON-RPC 2.0
 * implementation or deterministic MockHcClient in unit tests).
 */
export interface HcClient {
  serverStatus(): Promise<HcServerStatus>;
  serverRestart?(): Promise<unknown>;
  updateLocal?(options?: { version?: string; force?: boolean }): Promise<unknown>;
  terminalList(params?: { all?: boolean; labels?: Record<string, string> }): Promise<HcTerminal[]>;
  terminalGet(terminal: string): Promise<HcTerminal>;
  terminalRun(params: HcRunParams): Promise<HcTerminal>;
  terminalLabel(terminal: string, labels: Record<string, string>): Promise<void>;
  terminalSend(params: HcSendParams): Promise<HcSendResult>;
  terminalKeys?(terminal: string, keys: string[]): Promise<void>;
  terminalRead(terminal: string, lines?: number): Promise<string>;
  terminalKill(terminal: string): Promise<void>;
  terminalRm(terminal: string): Promise<{ removed: string }>;
  terminalAttach(params: HcAttachParams): Promise<HcAttachStream>;
  eventsSubscribe(params?: HcSubscribeParams): Promise<HcEventSubscription>;
  machineList(): Promise<HcMachine[]>;
  machineAdd?(params: HcMachineAddParams): Promise<HcMachine>;
  machineConnect?(machine: string): Promise<HcMachine>;
  machineRename?(machine: string, newName: string): Promise<HcMachine>;
  machineRm?(machine: string): Promise<{ removed: string }>;
  machineUpdate?(machine: string): Promise<unknown>;
  machineExec(params: HcExecParams): Promise<HcExecResult>;
  fileRead(params: HcFileReadParams): Promise<HcFileReadResult>;
  fileWrite(params: HcFileWriteParams): Promise<HcFileWriteResult>;
  docGet?(params: HcDocGetParams): Promise<HcDocGetResult>;
  docSet?(params: HcDocSetParams): Promise<HcDocSetResult>;
  close?(): Promise<void>;
}
