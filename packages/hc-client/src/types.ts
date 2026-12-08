import type { HcNodeStatus } from '@muho/shared';

/** Mirrors hc 0.1.23 OpenRPC 1.3.2 Status schema (OSC 7501). */
export interface HcTerminalStatus {
  state: HcNodeStatus;
  app?: string;
  kind?: 'permission' | 'question' | 'auth' | null;
  msg?: string;
  progress?: number | null;
  title?: string;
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
}

export interface HcMachine {
  name: string;
  state: 'connecting' | 'connected' | 'needs_login' | 'unreachable';
  target?: string | null;
  via?: string | null;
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
  no_notify?: boolean;
  outlive_parent?: boolean;
  keep?: boolean;
  cols?: number;
  rows?: number;
}

export interface HcSendParams {
  terminal: string;
  text: string;
  /** Strictly 'idle' | 'working' in hc 0.1.23; NEVER pass 'idle' when target is 'done'. */
  if?: 'idle' | 'working';
  force?: boolean;
}

export interface HcSendResult {
  started: boolean | null;
  status: HcTerminalStatus | null;
  turn: number | null;
}

export interface HcFileReadResult {
  text: string;
  first: number;
  last: number;
  lines: number;
}

export interface HcExecResult {
  code: number | null;
  signal: number | null;
  stdout: string; // base64
  stderr: string; // base64
  truncated: boolean;
  timed_out: boolean;
  ms: number;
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
}

/**
 * Contract for communicating with hc-core (real `hc connect` framed JSON-RPC 2.0
 * implementation or deterministic MockHcClient in unit tests).
 */
export interface HcClient {
  terminalList(params?: { all?: boolean; labels?: Record<string, string> }): Promise<HcTerminal[]>;
  terminalGet(terminal: string): Promise<HcTerminal>;
  terminalRun(params: HcRunParams): Promise<HcTerminal>;
  terminalLabel(terminal: string, labels: Record<string, string>): Promise<void>;
  terminalSend(params: HcSendParams): Promise<HcSendResult>;
  terminalRead(terminal: string, lines?: number): Promise<string>;
  terminalKill(terminal: string): Promise<void>;
  machineList(): Promise<HcMachine[]>;
  machineExec(params: {
    on?: string;
    argv?: string[];
    line?: string;
    cwd?: string;
    timeout?: number;
  }): Promise<HcExecResult>;
  fileRead(params: {
    on?: string;
    path: string;
    offset?: number;
    limit?: number;
  }): Promise<HcFileReadResult>;
  fileWrite(params: {
    on?: string;
    path: string;
    data: string;
  }): Promise<{ bytes: number; path: string }>;
}
