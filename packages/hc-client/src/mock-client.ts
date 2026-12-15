import { CreditController } from './credit.ts';
import {
  type HcAttachCloseEvent,
  type HcAttachParams,
  type HcAttachStream,
  type HcClient,
  type HcDisplayFacts,
  type HcDocGetParams,
  type HcDocGetResult,
  type HcDocSetParams,
  type HcDocSetResult,
  type HcEventPayload,
  type HcEventSubscription,
  type HcExecParams,
  type HcExecResult,
  type HcFileReadParams,
  type HcFileReadResult,
  type HcFileWriteParams,
  type HcFileWriteResult,
  type HcHeartbeatPayload,
  type HcMachine,
  type HcMachineAddParams,
  type HcMissedPayload,
  HcRpcError,
  type HcRunParams,
  type HcSendParams,
  type HcSendResult,
  type HcServerStatus,
  type HcSubscribeParams,
  type HcTerminal,
} from './types.ts';

interface MockSubscriptionEntry {
  params?: HcSubscribeParams;
  emitEvent: (event: HcEventPayload) => void;
  close: () => void;
}

/**
 * In-memory deterministic mock of hc-core 0.1.23 for unit & integration testing.
 * Faithfully reproduces hc's strict `if: 'idle'` rejection on `done` terminals,
 * `HcRpcError(kind)`, UTF-8/base64 `fileWrite`, `eventsSubscribe`, and `terminalAttach`.
 */
export class MockHcClient implements HcClient {
  private terminals = new Map<string, HcTerminal>();
  private machines = new Map<string, HcMachine>();
  private files = new Map<string, string>();
  private docs = new Map<string, { value: unknown; version: number }>();
  private subscriptions = new Set<MockSubscriptionEntry>();
  private nextId = 1;
  private nextChannel = 1;
  private seq = 0;
  public sentMessages: Array<HcSendParams> = [];
  public execHandler?: (params: HcExecParams) => HcExecResult | Promise<HcExecResult>;

  constructor(initial?: { terminals?: HcTerminal[]; machines?: HcMachine[] }) {
    for (const t of initial?.terminals ?? []) {
      this.terminals.set(t.address, t);
    }
    for (const m of initial?.machines ?? []) {
      this.machines.set(m.name, m);
    }
  }

  private emitTerminalEvent(type: string, terminal: HcTerminal, extra?: Record<string, unknown>) {
    this.seq += 1;
    const payload: HcEventPayload = {
      seq: this.seq,
      type,
      kind: type,
      terminal: terminal.address,
      data: extra ?? {},
    };
    for (const sub of this.subscriptions) {
      if (sub.params?.terminal && sub.params.terminal !== terminal.address) continue;
      if (sub.params?.labels) {
        let match = true;
        for (const [k, v] of Object.entries(sub.params.labels)) {
          if (terminal.labels[k] !== v) {
            match = false;
            break;
          }
        }
        if (!match) continue;
      }
      sub.emitEvent(payload);
    }
  }

  private serverVersion = '0.1.23-mock';
  public serverRestartCount = 0;

  setMockVersion(version: string): void {
    this.serverVersion = version;
  }

  async serverStatus(): Promise<HcServerStatus> {
    let live = 0;
    let finished = 0;
    for (const t of this.terminals.values()) {
      if (t.state === 'live') live += 1;
      else finished += 1;
    }
    return {
      core: { id: 'mock-core', name: 'mock-host' },
      version: this.serverVersion,
      pid: process.pid,
      uptime_ms: 1000,
      live,
      finished,
    };
  }

  async serverRestart(): Promise<unknown> {
    this.serverRestartCount += 1;
    return { restarted: true, version: this.serverVersion };
  }

  async updateLocal(options?: { version?: string; force?: boolean }): Promise<unknown> {
    const previous = this.serverVersion;
    if (options?.version) {
      this.serverVersion = options.version;
    }
    return { updated: true, from: previous, to: this.serverVersion };
  }

  async terminalList(params?: {
    all?: boolean;
    labels?: Record<string, string>;
  }): Promise<HcTerminal[]> {
    return Array.from(this.terminals.values()).filter((t) => {
      if (!params?.all && t.state !== 'live') return false;
      if (params?.labels) {
        for (const [k, v] of Object.entries(params.labels)) {
          if (t.labels[k] !== v) return false;
        }
      }
      return true;
    });
  }

  async terminalGet(terminal: string): Promise<HcTerminal> {
    const found = this.terminals.get(terminal);
    if (!found) {
      throw new HcRpcError({ code: -32000, kind: 'not_found', message: `not_found: ${terminal}` });
    }
    return found;
  }

  async terminalRun(params: HcRunParams): Promise<HcTerminal> {
    const targetMachine = params.on && params.on !== 'local' ? params.on : 'local';
    if (params.parent !== undefined) {
      // Mirror real hc-core: `terminal.run.parent` is resolved on the target machine (`on`),
      // so passing a foreign-machine or unstripped remote address fails with `not_found`.
      const expectedParentAddr =
        targetMachine !== 'local' ? `${targetMachine}/${params.parent}` : params.parent;
      const parentTerm = this.terminals.get(expectedParentAddr);
      if (!parentTerm || parentTerm.state !== 'live') {
        throw new HcRpcError({
          code: -32000,
          kind: 'not_found',
          message: `not_found: no terminal "${params.parent}"`,
        });
      }
    }
    const localAddr = `t${this.nextId++}`;
    const address = targetMachine !== 'local' ? `${targetMachine}/${localAddr}` : localAddr;
    const cols = params.size?.cols ?? params.cols ?? 200;
    const rows = params.size?.rows ?? params.rows ?? 120;
    const created: HcTerminal = {
      address,
      name: params.name ?? null,
      cwd: params.cwd ?? '/',
      state: 'live',
      status: { state: 'idle' },
      turn: 0,
      parent: params.parent ?? null,
      labels: { ...(params.labels ?? {}) },
      keep: params.keep ?? true,
      notify: !(params.no_notify ?? false),
      exit_code: null,
      reason: null,
      argv: params.argv ?? [],
      cols,
      rows,
    };
    this.terminals.set(address, created);
    this.emitTerminalEvent('created', created);
    return created;
  }

  async terminalLabel(terminal: string, labels: Record<string, string>): Promise<void> {
    const t = await this.terminalGet(terminal);
    const updated = { ...t.labels };
    for (const [k, v] of Object.entries(labels)) {
      if (v === '') {
        delete updated[k];
      } else {
        updated[k] = v;
      }
    }
    t.labels = updated;
    this.emitTerminalEvent('labels', t, { labels: updated });
  }

  async terminalSend(params: HcSendParams): Promise<HcSendResult> {
    const t = await this.terminalGet(params.terminal);
    if (t.state !== 'live') {
      throw new HcRpcError({
        code: -32000,
        kind: 'finished',
        message: `terminal ${params.terminal} is finished`,
      });
    }
    if (t.status?.state === 'blocked' && !params.force) {
      throw new HcRpcError({
        code: -32000,
        kind: 'blocked',
        message: 'target terminal is blocked',
      });
    }
    if (params.if && t.status?.state !== params.if) {
      throw new HcRpcError({
        code: -32000,
        kind: 'status_mismatch',
        message: `expected ${params.if}, actual ${t.status?.state ?? 'null'}`,
      });
    }
    this.sentMessages.push(params);
    t.turn += 1;
    this.emitTerminalEvent('turn', t, { turn: t.turn });
    return { started: true, status: t.status?.state ?? null, turn: t.turn };
  }

  setScreen(terminal: string, text: string): void {
    const t = this.terminals.get(terminal);
    if (t) t.screen = text;
  }

  setTerminalStatus(terminal: string, status: HcTerminal['status']): void {
    const t = this.terminals.get(terminal);
    if (!t) return;
    t.status = status;
    this.emitTerminalEvent('status', t, { status });
  }

  async terminalRead(terminal: string, lines?: number): Promise<string> {
    const t = await this.terminalGet(terminal);
    const raw = t.screen ?? '';
    if (!lines || !raw) return raw;
    return raw.split('\n').slice(-lines).join('\n');
  }

  async terminalKill(terminal: string): Promise<void> {
    const t = await this.terminalGet(terminal);
    t.state = 'finished';
    t.exit_code = 1;
    t.reason = 'killed';
    this.emitTerminalEvent('finished', t, { exit_code: 1, reason: 'killed' });
  }

  async terminalRm(terminal: string): Promise<{ removed: string }> {
    const t = await this.terminalGet(terminal);
    if (t.state === 'live') {
      throw new HcRpcError({
        code: -32000,
        kind: 'live',
        message: `terminal ${terminal} is still live`,
      });
    }
    this.terminals.delete(terminal);
    this.emitTerminalEvent('removed', t);
    return { removed: terminal };
  }

  async terminalAttach(params: HcAttachParams): Promise<HcAttachStream> {
    const t = await this.terminalGet(params.terminal);
    if (t.state !== 'live') {
      throw new HcRpcError({
        code: -32000,
        kind: 'finished',
        message: `terminal ${params.terminal} is finished`,
      });
    }
    const channel = this.nextChannel++;
    const dataListeners = new Set<(chunk: Uint8Array) => void>();
    const resizeListeners = new Set<(size: { cols: number; rows: number }) => void>();
    const closeListeners = new Set<(event: HcAttachCloseEvent) => void>();
    const credit = new CreditController({ onReplenish: () => {} });
    const encoder = new TextEncoder();
    let closed = false;

    const stream: HcAttachStream = {
      channel,
      terminal: t,
      resizeNotifications: params.resize_notifications ?? false,
      automaticInput: true,
      get closed() {
        return closed;
      },
      onData(listener) {
        dataListeners.add(listener);
        return () => dataListeners.delete(listener);
      },
      onResize(listener) {
        resizeListeners.add(listener);
        return () => resizeListeners.delete(listener);
      },
      onClose(listener) {
        closeListeners.add(listener);
        return () => closeListeners.delete(listener);
      },
      write(data) {
        if (closed) return;
        const bytes = typeof data === 'string' ? encoder.encode(data) : data;
        for (const cb of dataListeners) cb(bytes);
        if (params.autoCredit !== false) credit.consume(bytes.byteLength);
      },
      writeAutomaticInput(data) {
        stream.write(data);
      },
      resize(cols, rows) {
        if (closed) return;
        t.cols = cols;
        t.rows = rows;
        for (const cb of resizeListeners) cb({ cols, rows });
      },
      focus(_focused: boolean) {},
      facts(_display: HcDisplayFacts) {},
      ack(bytes: number) {
        credit.consume(bytes);
      },
      pause() {
        credit.pause();
      },
      resume() {
        credit.resume();
      },
      close() {
        if (closed) return;
        closed = true;
        for (const cb of closeListeners) cb({ reason: 'client_closed' });
      },
    };
    return stream;
  }

  async eventsSubscribe(params?: HcSubscribeParams): Promise<HcEventSubscription> {
    const channel = this.nextChannel++;
    const initialTerminals = await this.terminalList({
      labels: params?.labels,
    });
    const filtered = params?.terminal
      ? initialTerminals.filter((t) => t.address === params.terminal)
      : initialTerminals;
    const initialSeq = this.seq;
    let lastSeq = initialSeq;
    let closed = false;

    const eventListeners = new Set<(event: HcEventPayload) => void>();
    const missedListeners = new Set<(snapshot: HcMissedPayload) => void>();
    const heartbeatListeners = new Set<(hb: HcHeartbeatPayload) => void>();
    const closeListeners = new Set<(event: HcAttachCloseEvent) => void>();

    const entry: MockSubscriptionEntry = {
      params,
      emitEvent(ev) {
        if (closed || ev.seq <= lastSeq) return;
        lastSeq = ev.seq;
        for (const cb of eventListeners) cb(ev);
      },
      close() {
        if (closed) return;
        closed = true;
        for (const cb of closeListeners) cb({ reason: 'closed' });
      },
    };
    this.subscriptions.add(entry);

    return {
      channel,
      initialSeq,
      initialTerminals: filtered,
      get lastSeq() {
        return lastSeq;
      },
      get closed() {
        return closed;
      },
      onEvent(listener) {
        eventListeners.add(listener);
        return () => eventListeners.delete(listener);
      },
      onMissed(listener) {
        missedListeners.add(listener);
        return () => missedListeners.delete(listener);
      },
      onHeartbeat(listener) {
        heartbeatListeners.add(listener);
        return () => heartbeatListeners.delete(listener);
      },
      onClose(listener) {
        closeListeners.add(listener);
        return () => closeListeners.delete(listener);
      },
      close: () => {
        this.subscriptions.delete(entry);
        entry.close();
      },
    };
  }

  async machineList(): Promise<HcMachine[]> {
    return Array.from(this.machines.values());
  }

  async machineAdd(params: HcMachineAddParams): Promise<HcMachine> {
    if (!params.target && !params.via) {
      throw new HcRpcError({
        code: -32602,
        kind: 'invalid_argument',
        message: 'Either target or via is required',
      });
    }
    if (params.via && !params.name) {
      throw new HcRpcError({
        code: -32602,
        kind: 'invalid_argument',
        message: 'name is required when using via',
      });
    }
    const inferredName =
      params.name?.trim() ||
      (params.target ?? '')
        .replace(/^ssh:\/\//, '')
        .replace(/^[^@]+@/, '')
        .replace(/:\d+$/, '')
        .trim();
    if (!inferredName || inferredName === 'local') {
      throw new HcRpcError({
        code: -32602,
        kind: 'invalid_argument',
        message: `Invalid machine name: ${inferredName || '(empty)'}`,
      });
    }
    if (this.machines.has(inferredName)) {
      throw new HcRpcError({
        code: -32000,
        kind: 'already_exists',
        message: `Machine "${inferredName}" already exists`,
      });
    }
    const machine: HcMachine = {
      name: inferredName,
      state: 'connected',
      target: params.via ?? params.target ?? inferredName,
      via: Boolean(params.via),
      host: inferredName,
      id: `mock-machine-${inferredName}`,
      version: '0.1.23',
      session: params.session ?? null,
      temporary: Boolean(params.temporary),
      since_ms: null,
      why: null,
    };
    this.machines.set(inferredName, machine);
    return machine;
  }

  async machineConnect(machine: string): Promise<HcMachine> {
    const existing = this.machines.get(machine);
    if (!existing) {
      throw new HcRpcError({
        code: -32000,
        kind: 'not_found',
        message: `Machine "${machine}" not found`,
      });
    }
    const updated: HcMachine = { ...existing, state: 'connected', why: null, since_ms: null };
    this.machines.set(machine, updated);
    return updated;
  }

  async machineRename(machine: string, newName: string): Promise<HcMachine> {
    const existing = this.machines.get(machine);
    if (!existing) {
      throw new HcRpcError({
        code: -32000,
        kind: 'not_found',
        message: `Machine "${machine}" not found`,
      });
    }
    if (this.machines.has(newName)) {
      throw new HcRpcError({
        code: -32000,
        kind: 'already_exists',
        message: `Machine "${newName}" already exists`,
      });
    }
    const renamed: HcMachine = { ...existing, name: newName };
    this.machines.delete(machine);
    this.machines.set(newName, renamed);
    return renamed;
  }

  async machineRm(machine: string): Promise<{ removed: string }> {
    if (!this.machines.has(machine)) {
      throw new HcRpcError({
        code: -32000,
        kind: 'not_found',
        message: `Machine "${machine}" not found`,
      });
    }
    this.machines.delete(machine);
    return { removed: machine };
  }

  async machineUpdate(machine: string): Promise<unknown> {
    const existing = this.machines.get(machine);
    if (!existing) {
      throw new HcRpcError({
        code: -32000,
        kind: 'not_found',
        message: `Machine "${machine}" not found`,
      });
    }
    return { ok: true, machine, version: existing.version ?? '0.1.23' };
  }

  async machineExec(params: HcExecParams): Promise<HcExecResult> {
    if (this.execHandler) {
      return await this.execHandler(params);
    }
    return {
      code: 0,
      signal: null,
      stdout: '',
      stderr: '',
      truncated: false,
      timed_out: false,
      ms: 1,
    };
  }

  async fileRead(params: HcFileReadParams): Promise<HcFileReadResult> {
    const key = `${params.on ?? 'local'}:${params.path}`;
    const raw = this.files.get(key);
    if (raw === undefined) {
      throw new HcRpcError({
        code: -32000,
        kind: 'not_found',
        message: `not_found: ${params.path}`,
      });
    }
    if (raw.length === 0) {
      return { text: '', first: Math.max(1, params.offset ?? 1), last: 0, lines: 0 };
    }
    const lineChunks = raw.match(/[^\n]*\n|[^\n]+/g) ?? [];
    const start = Math.max(1, params.offset ?? 1);
    const limit = params.limit ?? lineChunks.length;
    const slice = lineChunks.slice(start - 1, start - 1 + limit);
    return {
      text: slice.join(''),
      first: start,
      last: slice.length === 0 ? start - 1 : start + slice.length - 1,
      lines: lineChunks.length,
    };
  }

  async fileWrite(params: HcFileWriteParams): Promise<HcFileWriteResult> {
    const key = `${params.on ?? 'local'}:${params.path}`;
    let bytes: Buffer;
    if (params.data instanceof Uint8Array) {
      bytes = Buffer.from(params.data);
    } else if (params.encoding === 'base64') {
      bytes = Buffer.from(params.data, 'base64');
    } else {
      bytes = Buffer.from(params.data, 'utf8');
    }
    this.files.set(key, bytes.toString('utf8'));
    return { bytes: bytes.byteLength, path: params.path };
  }

  async docGet(params: HcDocGetParams): Promise<HcDocGetResult> {
    const key = `${params.on && params.on !== 'local' ? params.on : 'local'}:${params.name}`;
    const entry = this.docs.get(key);
    if (!entry) {
      return { value: null, version: 0 };
    }
    return {
      value: structuredClone(entry.value),
      version: entry.version,
    };
  }

  async docSet(params: HcDocSetParams): Promise<HcDocSetResult> {
    const key = `${params.on && params.on !== 'local' ? params.on : 'local'}:${params.name}`;
    const existing = this.docs.get(key);
    const currentVersion = existing?.version ?? 0;
    if (params.version !== currentVersion) {
      throw new HcRpcError({
        code: -32000,
        kind: 'conflict',
        message: `doc version conflict: expected ${currentVersion}, got ${params.version}`,
      });
    }
    const nextVersion = currentVersion + 1;
    this.docs.set(key, {
      value: structuredClone(params.value),
      version: nextVersion,
    });
    return { version: nextVersion };
  }

  getTerminalArgv(address: string): string[] | undefined {
    return this.terminals.get(address)?.argv;
  }

  /**
   * Simulates `hc run --keep` recovering a terminal after reboot/restart without an OSC 7577
   * resume command: terminal stays `live` with original labels/address, but `argv` & `foreground`
   * fall back to a bare interactive login shell and `status` clears to `null`.
   */
  simulateShellFallback(
    address: string,
    options?: { shell?: string; emitEvent?: boolean; createdMs?: number },
  ): HcTerminal {
    const t = this.terminals.get(address);
    if (!t) {
      throw new Error(`Mock terminal "${address}" not found`);
    }
    const shell = options?.shell ?? '/bin/zsh';
    const shellName = shell.split('/').pop() ?? 'zsh';
    t.state = 'live';
    t.status = null;
    t.argv = [shell, '-l'];
    t.reported = false;
    t.pid = t.pid ?? 1175;
    t.created_ms = options?.createdMs ?? Date.now() - 120_000;
    t.foreground = {
      argv: [shell, '-l'],
      cwd: t.cwd,
      name: shellName,
      pid: t.pid,
    };
    if (options?.emitEvent) {
      this.emitTerminalEvent('status', t, { status: null });
    }
    return t;
  }

  async close(): Promise<void> {
    for (const sub of this.subscriptions) {
      sub.close();
    }
    this.subscriptions.clear();
  }
}
