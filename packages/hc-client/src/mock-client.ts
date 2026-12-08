import type {
  HcClient,
  HcExecResult,
  HcFileReadResult,
  HcMachine,
  HcRunParams,
  HcSendParams,
  HcSendResult,
  HcTerminal,
} from './types.ts';

/**
 * In-memory deterministic mock of hc-core 0.1.23 for unit & integration testing.
 * Faithfully reproduces hc's strict `if: 'idle'` rejection on `done` terminals.
 */
export class MockHcClient implements HcClient {
  private terminals = new Map<string, HcTerminal>();
  private machines = new Map<string, HcMachine>();
  private files = new Map<string, string>();
  private nextId = 1;
  public sentMessages: Array<HcSendParams> = [];

  constructor(initial?: { terminals?: HcTerminal[]; machines?: HcMachine[] }) {
    for (const t of initial?.terminals ?? []) {
      this.terminals.set(t.address, t);
    }
    for (const m of initial?.machines ?? []) {
      this.machines.set(m.name, m);
    }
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
    if (!found) throw new Error(`not_found: ${terminal}`);
    return found;
  }

  async terminalRun(params: HcRunParams): Promise<HcTerminal> {
    const localAddr = `t${this.nextId++}`;
    const address = params.on && params.on !== 'local' ? `${params.on}/${localAddr}` : localAddr;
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
    };
    this.terminals.set(address, created);
    return created;
  }

  async terminalLabel(terminal: string, labels: Record<string, string>): Promise<void> {
    const t = await this.terminalGet(terminal);
    t.labels = { ...t.labels, ...labels };
  }

  async terminalSend(params: HcSendParams): Promise<HcSendResult> {
    const t = await this.terminalGet(params.terminal);
    if (t.status?.state === 'blocked' && !params.force) {
      throw new Error('blocked: target terminal is blocked');
    }
    if (params.if && t.status?.state !== params.if) {
      throw new Error(`status_mismatch: expected ${params.if}, actual ${t.status?.state}`);
    }
    this.sentMessages.push(params);
    t.turn += 1;
    return { started: true, status: t.status, turn: t.turn };
  }

  async terminalRead(terminal: string): Promise<string> {
    await this.terminalGet(terminal);
    return '';
  }

  async terminalKill(terminal: string): Promise<void> {
    const t = await this.terminalGet(terminal);
    t.state = 'finished';
    t.exit_code = 1;
    t.reason = 'killed';
  }

  async machineList(): Promise<HcMachine[]> {
    return Array.from(this.machines.values());
  }

  async machineExec(): Promise<HcExecResult> {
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

  async fileRead(params: {
    on?: string;
    path: string;
    offset?: number;
    limit?: number;
  }): Promise<HcFileReadResult> {
    const key = `${params.on ?? 'local'}:${params.path}`;
    const raw = this.files.get(key) ?? '';
    const allLines = raw.length === 0 ? [] : raw.split('\n');
    const start = Math.max(1, params.offset ?? 1);
    const limit = params.limit ?? 500;
    const slice = allLines.slice(start - 1, start - 1 + limit);
    return {
      text: slice.join('\n'),
      first: start,
      last: start + slice.length - 1,
      lines: allLines.length,
    };
  }

  async fileWrite(params: {
    on?: string;
    path: string;
    data: string;
  }): Promise<{ bytes: number; path: string }> {
    const key = `${params.on ?? 'local'}:${params.path}`;
    this.files.set(key, params.data);
    return { bytes: Buffer.byteLength(params.data, 'utf8'), path: params.path };
  }
}
