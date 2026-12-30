import { CreditController, DEFAULT_CREDIT_WINDOW } from './credit.ts';
import {
  decodeClosePayload,
  decodeResizePayload,
  encodeAutomaticInputFrame,
  encodeCloseFrame,
  encodeCreditFrame,
  encodeDataFrame,
  encodeFactsFrame,
  encodeFocusFrame,
  encodeResizeFrame,
  FrameDecoder,
  type HcFrame,
  HcFrameKind,
} from './framing.ts';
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
  type HcHelloResult,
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

const textEncoder = new TextEncoder();

const DEFAULT_HELLO_FEATURES = [
  'framed',
  'attach',
  'events',
  'status',
  'resize_notifications',
  'automatic_input',
];

export interface HcTransportExitInfo {
  code: number | null;
  signal?: string | number | null;
  stderr?: string;
}

export interface HcConnectTransport {
  write(chunk: Uint8Array | string): void;
  onData(listener: (chunk: Uint8Array) => void): () => void;
  onExit(listener: (info: HcTransportExitInfo) => void): () => void;
  close(): Promise<void> | void;
}

export interface HcConnectClientOptions {
  /** Path to `hc` binary (default: `'hc'`). */
  binary?: string;
  /** Optional `--session <name>` passed to `hc connect`. */
  session?: string;
  /** Optional environment overrides for spawned `hc connect` child process. */
  env?: Record<string, string | undefined>;
  /** Handshake timeout in ms (default: 10_000). */
  handshakeTimeoutMs?: number;
  /** Default RPC request timeout in ms (default: 30_000). */
  rpcTimeoutMs?: number;
  /** Initial CREDIT window per channel in bytes (default: 256 KiB). */
  creditWindowBytes?: number;
  /** Automatically reconnect on unexpected disconnect with exponential backoff (default: true). */
  autoReconnect?: boolean;
  /** Initial reconnect backoff delay in ms (default: 250). */
  reconnectBaseDelayMs?: number;
  /** Max reconnect backoff delay in ms (default: 10_000). */
  reconnectMaxDelayMs?: number;
  /** Automatically reattach active PTY streams with `resumed: true` after reconnect (default: true). */
  autoResumeAttachOnReconnect?: boolean;
  /** Custom transport factory for unit tests. */
  transportFactory?: () => HcConnectTransport;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveSubscriptionState {
  params?: HcSubscribeParams;
  transport: HcConnectTransport | null;
  channel: number | null;
  lastSeq: number;
  closed: boolean;
  lineBuffer: string;
  decoder: TextDecoder;
  bufferedEvents: HcEventPayload[];
  bufferedMissed: HcMissedPayload[];
  bufferedHeartbeats: HcHeartbeatPayload[];
  credit: CreditController;
  eventListeners: Set<(event: HcEventPayload) => void>;
  missedListeners: Set<(snapshot: HcMissedPayload) => void>;
  heartbeatListeners: Set<(hb: HcHeartbeatPayload) => void>;
  closeListeners: Set<(event: HcAttachCloseEvent) => void>;
  handle: HcEventSubscription;
}

interface ActiveAttachState {
  params: HcAttachParams;
  transport: HcConnectTransport | null;
  channel: number;
  terminal: HcTerminal;
  resizeNotifications: boolean;
  automaticInput: boolean;
  closed: boolean;
  credit: CreditController;
  bufferedData: Uint8Array[];
  dataListeners: Set<(chunk: Uint8Array) => void>;
  resizeListeners: Set<(size: { cols: number; rows: number }) => void>;
  closeListeners: Set<(event: HcAttachCloseEvent) => void>;
  handle: HcAttachStream;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
    data?: { kind?: string; [key: string]: unknown } | unknown;
  };
  method?: string;
  params?: unknown;
}

function toRpcError(error: NonNullable<JsonRpcResponse['error']>): HcRpcError {
  const data = error.data;
  const kind =
    data && typeof data === 'object' && 'kind' in data && typeof data.kind === 'string'
      ? data.kind
      : undefined;
  return new HcRpcError({
    code: error.code ?? -32000,
    message: error.message ?? 'unknown rpc error',
    kind,
    data,
  });
}

function spawnHcConnectTransport(options: {
  binary: string;
  session?: string;
  env?: Record<string, string | undefined>;
}): HcConnectTransport {
  const args = [options.binary, 'connect'];
  if (options.session) {
    args.push('--session', options.session);
  }

  const proc = Bun.spawn(args, {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    env: options.env ? { ...process.env, ...options.env } : undefined,
  });

  const dataListeners = new Set<(chunk: Uint8Array) => void>();
  const exitListeners = new Set<(info: HcTransportExitInfo) => void>();
  let stderrTail = '';
  let exitFired = false;

  const fireExit = (info: HcTransportExitInfo) => {
    if (exitFired) return;
    exitFired = true;
    for (const cb of exitListeners) {
      cb({ ...info, stderr: stderrTail || info.stderr });
    }
  };

  const stdoutReader = proc.stdout.getReader();
  void (async () => {
    try {
      while (true) {
        const { done, value } = await stdoutReader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          for (const cb of dataListeners) cb(value);
        }
      }
    } catch {
      // Stream terminated
    }
  })();

  const stderrReader = proc.stderr.getReader();
  const stderrDecoder = new TextDecoder();
  void (async () => {
    try {
      while (true) {
        const { done, value } = await stderrReader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          stderrTail = (stderrTail + stderrDecoder.decode(value, { stream: true })).slice(-8192);
        }
      }
    } catch {
      // Stream terminated
    }
  })();

  void proc.exited.then((code) => {
    fireExit({ code, signal: proc.signalCode ?? null });
  });

  return {
    write(chunk) {
      proc.stdin.write(chunk);
      void proc.stdin.flush();
    },
    onData(listener) {
      dataListeners.add(listener);
      return () => dataListeners.delete(listener);
    },
    onExit(listener) {
      exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
    async close() {
      try {
        proc.stdin.end();
      } catch {
        // Already ended
      }
      try {
        proc.kill();
      } catch {
        // Already exited
      }
      await Promise.race([
        proc.exited.catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 1000)),
      ]);
    },
  };
}

/**
 * Real `hc connect` framed JSON-RPC 2.0 client for `hc 0.1.23`.
 *
 * Features:
 * - `hello({ framed: true, generation: 1 })` binary multiplexing
 * - Per-channel 256 KiB / 50% CREDIT flow control & backpressure
 * - `events.subscribe` with `seq` deduplication and `missed` snapshot reset
 * - `terminal.attach` full-duplex PTY streams (`DATA`/`RESIZE`/`FOCUS`/`FACTS`/`CREDIT`/`CLOSE`/`AUTOMATIC_INPUT`)
 * - Exponential backoff reconnect supervisor with automatic resubscribe & `resumed: true` PTY reattach
 */
export class HcConnectClient implements HcClient {
  private readonly binary: string;
  private readonly session?: string;
  private readonly env?: Record<string, string | undefined>;
  private readonly handshakeTimeoutMs: number;
  private readonly rpcTimeoutMs: number;
  private readonly creditWindowBytes: number;
  private readonly autoReconnect: boolean;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly autoResumeAttachOnReconnect: boolean;
  private readonly transportFactory: () => HcConnectTransport;

  private transport: HcConnectTransport | null = null;
  private decoder = new FrameDecoder();
  private controlDecoder = new TextDecoder();
  private framed = false;
  private everConnected = false;
  private needsStreamRestore = false;
  private rpcLineBuffer = '';
  private nextRpcId = 1;
  private pendingRpc = new Map<number, PendingRpc>();
  private helloResult: HcHelloResult | null = null;
  private connectPromise: Promise<HcHelloResult> | null = null;
  private cancelHandshake: ((err: Error) => void) | null = null;
  private intentionallyClosed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;

  private subscriptionsByChannel = new Map<number, ActiveSubscriptionState>();
  private activeSubscriptions = new Set<ActiveSubscriptionState>();
  private attachesByChannel = new Map<number, ActiveAttachState>();
  private activeAttaches = new Set<ActiveAttachState>();
  private earlyFrames = new Map<number, HcFrame[]>();

  private disconnectListeners = new Set<(info: HcTransportExitInfo) => void>();
  private reconnectListeners = new Set<(hello: HcHelloResult) => void>();

  constructor(options: HcConnectClientOptions = {}) {
    this.binary = options.binary ??
      (process.platform === 'win32' ? Bun.which('herdr-core.exe') ?? 'hc.exe' : 'hc');
    this.session = options.session;
    this.env = options.env;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 30_000;
    this.creditWindowBytes = options.creditWindowBytes ?? DEFAULT_CREDIT_WINDOW;
    this.autoReconnect = options.autoReconnect ?? true;
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? 250;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? 10_000;
    this.autoResumeAttachOnReconnect = options.autoResumeAttachOnReconnect ?? true;
    this.transportFactory =
      options.transportFactory ??
      (() =>
        spawnHcConnectTransport({
          binary: this.binary,
          session: this.session,
          env: this.env,
        }));
  }

  get connected(): boolean {
    return this.transport !== null && this.framed && !this.intentionallyClosed;
  }

  get serverHello(): HcHelloResult | null {
    return this.helloResult;
  }

  onDisconnect(listener: (info: HcTransportExitInfo) => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  onReconnect(listener: (hello: HcHelloResult) => void): () => void {
    this.reconnectListeners.add(listener);
    return () => this.reconnectListeners.delete(listener);
  }

  private isTransportActive(transport: HcConnectTransport): boolean {
    return !this.intentionallyClosed && this.transport === transport && this.framed;
  }

  async connect(): Promise<HcHelloResult> {
    if (this.connected && this.helloResult && !this.needsStreamRestore) {
      return this.helloResult;
    }
    if (this.intentionallyClosed) {
      throw new HcRpcError({
        code: -32000,
        kind: 'closed',
        message: 'HcConnectClient has been closed',
      });
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const shouldRestore = this.needsStreamRestore;
    const attempt: Promise<HcHelloResult> = this.openTransportAndHandshake()
      .then(async ({ hello, transport }) => {
        if (shouldRestore) {
          const restored = await this.restoreStreamsAfterReconnect(transport);
          if (!restored || !this.isTransportActive(transport)) {
            if (this.intentionallyClosed) {
              throw new HcRpcError({
                code: -32000,
                kind: 'closed',
                message: 'HcConnectClient has been closed',
              });
            }
            throw new HcRpcError({
              code: -32000,
              kind: 'disconnected',
              message: 'hc connect disconnected while restoring streams',
            });
          }
          this.needsStreamRestore = false;
          this.reconnectAttempts = 0;
          if (this.connectPromise === attempt) {
            this.connectPromise = null;
          }
          for (const cb of this.reconnectListeners) {
            try {
              cb(hello);
            } catch {
              // Isolate listener exceptions
            }
          }
        } else {
          if (!this.isTransportActive(transport)) {
            if (this.intentionallyClosed) {
              throw new HcRpcError({
                code: -32000,
                kind: 'closed',
                message: 'HcConnectClient has been closed',
              });
            }
            throw new HcRpcError({
              code: -32000,
              kind: 'disconnected',
              message: 'hc connect disconnected after handshake',
            });
          }
          this.reconnectAttempts = 0;
        }
        return hello;
      })
      .catch((err) => {
        if (this.connectPromise === attempt) {
          this.connectPromise = null;
        }
        if (
          this.everConnected &&
          this.autoReconnect &&
          !this.intentionallyClosed &&
          !this.connected
        ) {
          this.scheduleReconnect();
        }
        throw err;
      })
      .finally(() => {
        if (this.connectPromise === attempt) {
          this.connectPromise = null;
        }
      });

    this.connectPromise = attempt;
    return attempt;
  }

  private async openTransportAndHandshake(): Promise<{
    hello: HcHelloResult;
    transport: HcConnectTransport;
  }> {
    const transport = this.transportFactory();
    this.transport = transport;
    this.decoder = new FrameDecoder();
    this.controlDecoder = new TextDecoder();
    this.framed = false;
    this.rpcLineBuffer = '';
    this.earlyFrames.clear();

    const helloId = this.nextRpcId++;

    const helloPromise = new Promise<HcHelloResult>((resolve, reject) => {
      let settled = false;
      const clearCancel = () => {
        if (this.cancelHandshake === finishReject) {
          this.cancelHandshake = null;
        }
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        clearCancel();
        reject(
          new HcRpcError({
            code: -32000,
            kind: 'timeout',
            message: `hc connect hello handshake timed out after ${this.handshakeTimeoutMs}ms`,
          }),
        );
      }, this.handshakeTimeoutMs);

      const finishResolve = (res: HcHelloResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearCancel();
        resolve(res);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearCancel();
        reject(err);
      };

      this.cancelHandshake = finishReject;

      transport.onData((chunk) => {
        if (this.transport !== transport) return;
        try {
          this.decoder.append(chunk);
          if (!this.framed) {
            const line = this.decoder.readLine();
            if (line === null) return;
            const msg = JSON.parse(line) as JsonRpcResponse;
            if (msg.id !== helloId) {
              finishReject(new Error(`Unexpected handshake reply id: ${String(msg.id)}`));
              return;
            }
            if (msg.error) {
              finishReject(toRpcError(msg.error));
              return;
            }
            const result = msg.result as HcHelloResult | undefined;
            if (!result?.framed) {
              finishReject(new Error('hc connect did not confirm framed: true'));
              return;
            }
            this.helloResult = result;
            this.framed = true;
            this.everConnected = true;
            finishResolve(result);
            // Process any framed bytes that arrived in the same chunk after hello's newline.
            this.drainIncomingFrames();
            return;
          }
          this.drainIncomingFrames();
        } catch (err) {
          const error = err instanceof Error ? err : new Error(String(err));
          if (!this.framed) {
            finishReject(error);
          } else {
            this.handleTransportDrop(transport, { code: null, stderr: error.message });
          }
        }
      });

      transport.onExit((info) => {
        if (!settled) {
          finishReject(
            new HcRpcError({
              code: -32000,
              kind: 'disconnected',
              message: `hc connect exited during handshake (code=${info.code})${info.stderr ? `: ${info.stderr.trim()}` : ''}`,
            }),
          );
          // Do not trigger reconnect loop if initial connect() never succeeded
          if (!this.everConnected) {
            if (this.transport === transport) {
              this.transport = null;
              this.framed = false;
            }
            return;
          }
        }
        this.handleTransportDrop(transport, info);
      });

      const helloPayload = `${JSON.stringify({
        jsonrpc: '2.0',
        id: helloId,
        method: 'hello',
        params: {
          framed: true,
          generation: 1,
          features: DEFAULT_HELLO_FEATURES,
        },
      })}\n`;
      transport.write(helloPayload);
    });

    try {
      const hello = await helloPromise;
      return { hello, transport };
    } catch (err) {
      if (this.transport === transport) {
        this.transport = null;
        this.framed = false;
      }
      await Promise.resolve(transport.close()).catch(() => {});
      throw err;
    }
  }

  private handleTransportDrop(transport: HcConnectTransport, info: HcTransportExitInfo): void {
    if (this.transport !== transport) return;
    this.transport = null;
    this.framed = false;
    this.earlyFrames.clear();
    this.subscriptionsByChannel.clear();
    this.attachesByChannel.clear();
    for (const sub of this.activeSubscriptions) {
      if (sub.transport === transport) {
        sub.transport = null;
      }
    }
    for (const attach of this.activeAttaches) {
      if (attach.transport === transport) {
        attach.transport = null;
      }
    }
    void Promise.resolve(transport.close()).catch(() => {});

    const dropErr = new HcRpcError({
      code: -32000,
      kind: 'disconnected',
      message: `hc connect disconnected (code=${info.code})${info.stderr ? `: ${info.stderr.trim()}` : ''}`,
    });
    for (const [, pending] of this.pendingRpc) {
      clearTimeout(pending.timer);
      pending.reject(dropErr);
    }
    this.pendingRpc.clear();

    if (this.intentionallyClosed) return;

    // Both close and disconnect listeners may synchronously start a new RPC.
    if (this.autoReconnect) {
      this.needsStreamRestore = true;
      this.scheduleReconnect();
    }
    if (!this.autoReconnect || !this.autoResumeAttachOnReconnect) {
      for (const attach of Array.from(this.activeAttaches)) {
        this.finalizeAttachClose(attach, { reason: 'disconnected' });
      }
    }

    if (!this.autoReconnect) {
      for (const sub of Array.from(this.activeSubscriptions)) {
        this.finalizeSubscriptionClose(sub, { reason: 'disconnected' });
      }
    }

    for (const cb of this.disconnectListeners) {
      try {
        cb(info);
      } catch {
        // Isolate listener exceptions
      }
    }
  }

  private abortRestore(transport: HcConnectTransport, error: unknown): boolean {
    if (!this.isTransportActive(transport)) return true;
    if (!(error instanceof HcRpcError) || error.kind !== 'timeout') return false;
    // A late reply may allocate a channel with no owner. Retire the transport
    // and replay all still-open handles on the next connection.
    this.handleTransportDrop(transport, { code: null, stderr: error.message });
    return true;
  }

  private scheduleReconnect(): void {
    if (this.intentionallyClosed || this.reconnectTimer !== null) return;
    const delay = Math.min(
      this.reconnectMaxDelayMs,
      this.reconnectBaseDelayMs * 2 ** this.reconnectAttempts,
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.intentionallyClosed) return;
      void this.performReconnect();
    }, delay);
  }

  private async performReconnect(): Promise<void> {
    try {
      await this.connect();
    } catch {
      if (!this.intentionallyClosed && this.autoReconnect) {
        this.scheduleReconnect();
      }
    }
  }

  private async restoreStreamsAfterReconnect(transport: HcConnectTransport): Promise<boolean> {
    for (const sub of Array.from(this.activeSubscriptions)) {
      if (!this.isTransportActive(transport)) return false;
      if (sub.closed) continue;
      // Skip subscriptions already bound to this connection
      if (sub.transport === transport) continue;
      try {
        const res = await this.rpcOnTransport<{
          channel: number | null;
          seq: number;
          terminals: HcTerminal[];
        }>(transport, 'events.subscribe', this.serializeSubscribeParams(sub.params));

        if (!this.isTransportActive(transport)) return false;

        // Handle close-in-flight race: if user closed handle while RPC was in flight, close new channel
        if (sub.closed) {
          if (res.channel !== null) {
            this.sendFrameOnTransport(transport, encodeCloseFrame(res.channel));
          }
          continue;
        }

        sub.transport = transport;
        sub.channel = res.channel;
        sub.lastSeq = res.seq;
        sub.lineBuffer = '';
        sub.decoder = new TextDecoder();
        sub.credit = new CreditController({
          windowBytes: this.creditWindowBytes,
          onReplenish: (bytes) => {
            if (
              !sub.closed &&
              sub.channel !== null &&
              sub.transport !== null &&
              sub.transport === this.transport
            ) {
              this.sendFrameIfConnected(encodeCreditFrame(sub.channel, bytes));
            }
          },
        });
        if (res.channel !== null) {
          this.subscriptionsByChannel.set(res.channel, sub);
        }
        const snapshot: HcMissedPayload = { seq: res.seq, terminals: res.terminals };
        if (sub.missedListeners.size === 0) {
          sub.bufferedMissed.push(snapshot);
        } else {
          for (const cb of sub.missedListeners) {
            try {
              cb(snapshot);
            } catch {
              // Isolate listener exceptions
            }
          }
        }
        if (res.channel !== null && this.isTransportActive(transport)) {
          this.replayEarlyFrames(res.channel);
        }
      } catch (err) {
        if (this.abortRestore(transport, err)) {
          return false;
        }
        this.finalizeSubscriptionClose(sub, {
          reason: err instanceof HcRpcError ? (err.kind ?? err.message) : 'resubscribe_failed',
          raw: err,
        });
      }
    }

    if (this.autoResumeAttachOnReconnect) {
      for (const attach of Array.from(this.activeAttaches)) {
        if (!this.isTransportActive(transport)) return false;
        if (attach.closed) continue;
        if (attach.transport === transport) continue;
        try {
          const res = await this.rpcOnTransport<{
            channel: number;
            terminal: HcTerminal;
            resize_notifications: boolean;
            automatic_input: boolean;
          }>(
            transport,
            'terminal.attach',
            this.serializeAttachParams({ ...attach.params, resumed: true }),
          );

          if (!this.isTransportActive(transport)) return false;

          if (attach.closed) {
            this.sendFrameOnTransport(transport, encodeCloseFrame(res.channel));
            continue;
          }

          const wasPaused = attach.credit.isPaused;
          attach.transport = transport;
          attach.channel = res.channel;
          attach.terminal = res.terminal;
          attach.resizeNotifications = res.resize_notifications;
          attach.automaticInput = res.automatic_input;
          attach.bufferedData = [];
          attach.credit = new CreditController({
            windowBytes: this.creditWindowBytes,
            onReplenish: (bytes) => {
              if (
                !attach.closed &&
                attach.transport !== null &&
                attach.transport === this.transport
              ) {
                this.sendFrameIfConnected(encodeCreditFrame(attach.channel, bytes));
              }
            },
          });
          if (wasPaused) attach.credit.pause();
          this.attachesByChannel.set(res.channel, attach);
          this.replayEarlyFrames(res.channel);
        } catch (err) {
          if (this.abortRestore(transport, err)) {
            return false;
          }
          this.finalizeAttachClose(attach, {
            reason: err instanceof HcRpcError ? (err.kind ?? err.message) : 'reattach_failed',
            raw: err,
          });
        }
      }
    }

    return this.isTransportActive(transport);
  }

  private sendFrame(frame: Uint8Array): void {
    if (!this.transport || !this.framed) {
      throw new HcRpcError({
        code: -32000,
        kind: 'disconnected',
        message: 'hc connect is not connected in framed mode',
      });
    }
    this.transport.write(frame);
  }

  private sendFrameOnTransport(transport: HcConnectTransport, frame: Uint8Array): void {
    if (this.transport !== transport || !this.framed) return;
    try {
      transport.write(frame);
    } catch {
      // Ignore write failures during teardown
    }
  }

  private sendFrameIfConnected(frame: Uint8Array): void {
    if (!this.transport || !this.framed) return;
    try {
      this.transport.write(frame);
    } catch {
      // Ignore write failures during teardown
    }
  }

  private drainIncomingFrames(): void {
    const frames = this.decoder.readFrames();
    for (const frame of frames) {
      this.dispatchFrame(frame);
    }
  }

  private dispatchFrame(frame: HcFrame): void {
    if (frame.channel === 0) {
      if (frame.kind === HcFrameKind.DATA) {
        this.handleControlChannelData(frame.payload);
      }
      return;
    }

    const sub = this.subscriptionsByChannel.get(frame.channel);
    if (sub) {
      this.handleSubscriptionFrame(sub, frame);
      return;
    }

    const attach = this.attachesByChannel.get(frame.channel);
    if (attach) {
      this.handleAttachFrame(attach, frame);
      return;
    }

    // Buffer frames that arrived in the same chunk as the RPC response before the caller
    // finishes registering the channel handler (strictly bounded to prevent leaks/OOM).
    let totalEarlyFrames = 0;
    let totalEarlyBytes = 0;
    for (const q of this.earlyFrames.values()) {
      totalEarlyFrames += q.length;
      for (const f of q) totalEarlyBytes += f.payload.byteLength;
    }
    if (totalEarlyFrames >= 64 || totalEarlyBytes + frame.payload.byteLength > 1024 * 1024) {
      return;
    }
    const queue = this.earlyFrames.get(frame.channel) ?? [];
    queue.push(frame);
    this.earlyFrames.set(frame.channel, queue);
  }

  private replayEarlyFrames(channel: number): void {
    const queued = this.earlyFrames.get(channel);
    if (!queued) return;
    this.earlyFrames.delete(channel);
    for (const frame of queued) {
      this.dispatchFrame(frame);
    }
  }

  private handleControlChannelData(payload: Uint8Array): void {
    const chunk = this.controlDecoder.decode(payload, { stream: true });
    // In hc 0.1.23 framed mode, channel 0 DATA frames typically carry one complete
    // JSON-RPC message per frame WITHOUT a trailing newline, though we also support
    // newline-delimited frames or multi-frame fragments gracefully.
    if (this.rpcLineBuffer.length === 0) {
      const trimmed = chunk.trim();
      if (trimmed.length > 0 && !trimmed.includes('\n')) {
        try {
          const parsed = JSON.parse(trimmed) as JsonRpcResponse;
          this.handleControlJsonMessage(parsed);
          return;
        } catch {
          // Incomplete fragment; fall through to line buffering
        }
      }
    }

    this.rpcLineBuffer += chunk;
    if (this.rpcLineBuffer.length > 16 * 1024 * 1024) {
      this.rpcLineBuffer = '';
      throw new Error('Control channel RPC line buffer exceeded 16 MiB cap');
    }
    let nl = this.rpcLineBuffer.indexOf('\n');
    while (nl !== -1) {
      const line = this.rpcLineBuffer.slice(0, nl).trim();
      this.rpcLineBuffer = this.rpcLineBuffer.slice(nl + 1);
      if (line.length > 0) {
        this.handleControlJsonLine(line);
      }
      nl = this.rpcLineBuffer.indexOf('\n');
    }
    const remainder = this.rpcLineBuffer.trim();
    if (remainder.length > 0 && (remainder.endsWith('}') || remainder.endsWith(']'))) {
      try {
        const parsed = JSON.parse(remainder) as JsonRpcResponse;
        this.rpcLineBuffer = '';
        this.handleControlJsonMessage(parsed);
      } catch {
        // Wait for more bytes
      }
    }
  }

  private handleControlJsonLine(line: string): void {
    let msg: JsonRpcResponse;
    try {
      msg = JSON.parse(line) as JsonRpcResponse;
    } catch {
      return;
    }
    this.handleControlJsonMessage(msg);
  }

  private handleControlJsonMessage(msg: JsonRpcResponse): void {
    if (typeof msg.id === 'number') {
      const pending = this.pendingRpc.get(msg.id);
      if (!pending) return;
      this.pendingRpc.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(toRpcError(msg.error));
      } else {
        pending.resolve(msg.result);
      }
    }
  }

  private handleSubscriptionFrame(sub: ActiveSubscriptionState, frame: HcFrame): void {
    if (sub.closed) return;
    if (frame.kind === HcFrameKind.CLOSE) {
      this.finalizeSubscriptionClose(sub, decodeClosePayload(frame.payload));
      return;
    }
    if (frame.kind !== HcFrameKind.DATA) return;

    sub.lineBuffer += sub.decoder.decode(frame.payload, { stream: true });
    if (sub.lineBuffer.length > 16 * 1024 * 1024) {
      sub.lineBuffer = '';
      this.finalizeSubscriptionClose(sub, { reason: 'subscription_buffer_overflow' });
      return;
    }
    let nl = sub.lineBuffer.indexOf('\n');
    while (nl !== -1) {
      const line = sub.lineBuffer.slice(0, nl).trim();
      sub.lineBuffer = sub.lineBuffer.slice(nl + 1);
      if (line.length > 0) {
        this.handleSubscriptionNotificationLine(sub, line);
      }
      nl = sub.lineBuffer.indexOf('\n');
    }

    // Only replenish CREDIT when at least one listener is attached or buffer is below cap,
    // so an unconsumed event subscription exerts backpressure instead of growing unboundedly.
    const hasAnyListener =
      sub.eventListeners.size > 0 ||
      sub.missedListeners.size > 0 ||
      sub.heartbeatListeners.size > 0;
    const totalBuffered =
      sub.bufferedEvents.length + sub.bufferedMissed.length + sub.bufferedHeartbeats.length;
    if (hasAnyListener || totalBuffered < 512) {
      sub.credit.consume(frame.payload.byteLength);
    }
  }

  private handleSubscriptionNotificationLine(sub: ActiveSubscriptionState, line: string): void {
    let notif: JsonRpcResponse;
    try {
      notif = JSON.parse(line) as JsonRpcResponse;
    } catch {
      return;
    }

    if (notif.method === 'event') {
      const ev = (notif.params ?? {}) as HcEventPayload;
      if (typeof ev.seq === 'number') {
        if (ev.seq <= sub.lastSeq) return;
        sub.lastSeq = ev.seq;
      }
      if (sub.eventListeners.size === 0) {
        if (sub.bufferedEvents.length >= 2048) sub.bufferedEvents.shift();
        sub.bufferedEvents.push(ev);
      } else {
        for (const cb of sub.eventListeners) {
          try {
            cb(ev);
          } catch {
            // Isolate listener errors so one faulty callback never drops the transport
          }
        }
      }
      return;
    }

    if (notif.method === 'missed') {
      const snapshot = (notif.params ?? {}) as HcMissedPayload;
      if (typeof snapshot.seq === 'number') {
        sub.lastSeq = snapshot.seq;
      }
      if (sub.missedListeners.size === 0) {
        if (sub.bufferedMissed.length >= 128) sub.bufferedMissed.shift();
        sub.bufferedMissed.push(snapshot);
      } else {
        for (const cb of sub.missedListeners) {
          try {
            cb(snapshot);
          } catch {
            // Isolate listener errors
          }
        }
      }
      return;
    }

    if (notif.method === 'heartbeat') {
      const hb = (notif.params ?? {}) as HcHeartbeatPayload;
      if (sub.heartbeatListeners.size === 0) {
        if (sub.bufferedHeartbeats.length >= 64) sub.bufferedHeartbeats.shift();
        sub.bufferedHeartbeats.push(hb);
      } else {
        for (const cb of sub.heartbeatListeners) {
          try {
            cb(hb);
          } catch {
            // Isolate listener errors
          }
        }
      }
    }
  }

  private handleAttachFrame(attach: ActiveAttachState, frame: HcFrame): void {
    if (attach.closed) return;
    if (frame.kind === HcFrameKind.DATA) {
      if (attach.dataListeners.size === 0) {
        attach.bufferedData.push(frame.payload);
      } else {
        for (const cb of attach.dataListeners) {
          try {
            cb(frame.payload);
          } catch {
            // Isolate listener errors
          }
        }
        if (attach.params.autoCredit !== false) {
          attach.credit.consume(frame.payload.byteLength);
        }
      }
      return;
    }

    if (frame.kind === HcFrameKind.RESIZE) {
      let size: { cols: number; rows: number };
      try {
        size = decodeResizePayload(frame.payload);
      } catch {
        // Isolate malformed RESIZE frames to this attach channel instead of dropping the whole transport
        this.finalizeAttachClose(attach, { reason: 'malformed_resize_frame' });
        return;
      }
      for (const cb of attach.resizeListeners) {
        try {
          cb(size);
        } catch {
          // Isolate listener errors
        }
      }
      return;
    }

    if (frame.kind === HcFrameKind.CLOSE) {
      this.finalizeAttachClose(attach, decodeClosePayload(frame.payload));
    }
  }

  private finalizeSubscriptionClose(sub: ActiveSubscriptionState, event: HcAttachCloseEvent): void {
    if (sub.closed) return;
    sub.closed = true;
    sub.transport = null;
    this.activeSubscriptions.delete(sub);
    if (sub.channel !== null && this.subscriptionsByChannel.get(sub.channel) === sub) {
      this.subscriptionsByChannel.delete(sub.channel);
    }
    for (const cb of sub.closeListeners) {
      try {
        cb(event);
      } catch {
        // Isolate listener errors
      }
    }
  }

  private finalizeAttachClose(attach: ActiveAttachState, event: HcAttachCloseEvent): void {
    if (attach.closed) return;
    attach.closed = true;
    attach.transport = null;
    this.activeAttaches.delete(attach);
    if (this.attachesByChannel.get(attach.channel) === attach) {
      this.attachesByChannel.delete(attach.channel);
    }
    for (const cb of attach.closeListeners) {
      try {
        cb(event);
      } catch {
        // Isolate listener errors
      }
    }
  }

  private rpcOnTransport<T>(
    transport: HcConnectTransport,
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = this.rpcTimeoutMs,
  ): Promise<T> {
    if (this.intentionallyClosed) {
      return Promise.reject(
        new HcRpcError({
          code: -32000,
          kind: 'closed',
          message: 'HcConnectClient has been closed',
        }),
      );
    }
    if (this.transport !== transport || !this.framed) {
      return Promise.reject(
        new HcRpcError({
          code: -32000,
          kind: 'disconnected',
          message: 'hc connect is not connected in framed mode',
        }),
      );
    }

    const id = this.nextRpcId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(id);
        reject(
          new HcRpcError({
            code: -32000,
            kind: 'timeout',
            message: `RPC ${method} timed out after ${timeoutMs}ms`,
          }),
        );
      }, timeoutMs);

      this.pendingRpc.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      try {
        if (this.transport !== transport || !this.framed) {
          throw new HcRpcError({
            code: -32000,
            kind: 'disconnected',
            message: 'hc connect is not connected in framed mode',
          });
        }
        transport.write(encodeDataFrame(0, payload));
      } catch (err) {
        const writeErr =
          err instanceof HcRpcError
            ? err
            : new HcRpcError({
                code: -32000,
                kind: 'disconnected',
                message: `hc connect write failed: ${err instanceof Error ? err.message : String(err)}`,
              });
        if (this.transport === transport) {
          this.handleTransportDrop(transport, { code: null, stderr: writeErr.message });
        } else {
          clearTimeout(timer);
          this.pendingRpc.delete(id);
          reject(writeErr);
        }
      }
    });
  }

  async rpc<T>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = this.rpcTimeoutMs,
  ): Promise<T> {
    await this.connect();
    const transport = this.transport;
    if (!transport || !this.framed) {
      throw new HcRpcError({
        code: -32000,
        kind: 'disconnected',
        message: 'hc connect is not connected in framed mode',
      });
    }
    return this.rpcOnTransport<T>(transport, method, params, timeoutMs);
  }

  async serverStatus(): Promise<HcServerStatus> {
    return this.rpc<HcServerStatus>('server.status', {});
  }

  async terminalList(params?: {
    all?: boolean;
    labels?: Record<string, string>;
  }): Promise<HcTerminal[]> {
    const wire: Record<string, unknown> = {};
    if (params?.all !== undefined) wire.all = params.all;
    if (params?.labels && Object.keys(params.labels).length > 0) wire.labels = params.labels;
    const res = await this.rpc<{ terminals: HcTerminal[] }>('terminal.list', wire);
    return res.terminals;
  }

  async terminalGet(terminal: string): Promise<HcTerminal> {
    return this.rpc<HcTerminal>('terminal.get', { terminal });
  }

  async terminalRun(params: HcRunParams): Promise<HcTerminal> {
    const wire: Record<string, unknown> = {};
    if (params.on && params.on !== 'local') wire.on = params.on;
    if (params.name !== undefined) wire.name = params.name;
    if (params.cwd !== undefined) wire.cwd = params.cwd;
    if (params.argv && params.argv.length > 0) wire.argv = params.argv;
    if (params.line !== undefined) wire.line = params.line;
    if (params.env && Object.keys(params.env).length > 0) wire.env = params.env;
    if (params.labels && Object.keys(params.labels).length > 0) wire.labels = params.labels;
    if (params.parent !== undefined) wire.parent = params.parent;
    if (params.no_parent !== undefined) wire.no_parent = params.no_parent;
    if (params.no_notify !== undefined) wire.no_notify = params.no_notify;
    if (params.outlive_parent !== undefined) wire.outlive_parent = params.outlive_parent;
    if (params.keep !== undefined) wire.keep = params.keep;
    if (params.rm !== undefined) wire.rm = params.rm;
    if (params.wait !== undefined) wire.wait = params.wait;
    if (params.timeout !== undefined) wire.timeout = params.timeout;
    if (params.display !== undefined) wire.display = params.display;

    const size =
      params.size ??
      (params.cols !== undefined && params.rows !== undefined
        ? { cols: params.cols, rows: params.rows }
        : undefined);
    if (size) wire.size = size;

    return this.rpc<HcTerminal>('terminal.run', wire);
  }

  async terminalLabel(terminal: string, labels: Record<string, string>): Promise<void> {
    await this.rpc<HcTerminal>('terminal.label', { terminal, labels });
  }

  async terminalSend(params: HcSendParams): Promise<HcSendResult> {
    // Deliberately omit `caller` per 03-comm-mcp-and-tunnel.md §4.3 so hc never wraps
    // Muho envelopes inside an extra `<hc from="...">` shell.
    const wire: Record<string, unknown> = {
      terminal: params.terminal,
      text: params.text,
    };
    if (params.if !== undefined) wire.if = params.if;
    if (params.force !== undefined) wire.force = params.force;
    if (params.wait !== undefined) wire.wait = params.wait;
    if (params.timeout !== undefined) wire.timeout = params.timeout;

    const timeoutMs =
      params.timeout !== undefined
        ? Math.max(this.rpcTimeoutMs, (params.timeout + 15) * 1000)
        : Math.max(this.rpcTimeoutMs, 75_000);

    return this.rpc<HcSendResult>('terminal.send', wire, timeoutMs);
  }

  async terminalKeys(terminal: string, keys: string[]): Promise<void> {
    await this.rpc('terminal.keys', { terminal, keys });
  }

  async terminalRead(terminal: string, lines?: number): Promise<string> {
    const wire: Record<string, unknown> = { terminal };
    if (lines !== undefined) wire.lines = lines;
    const res = await this.rpc<{ text: string }>('terminal.read', wire);
    return res.text;
  }

  async terminalKill(terminal: string): Promise<void> {
    await this.rpc<HcTerminal>('terminal.kill', { terminal });
  }

  async terminalRm(terminal: string): Promise<{ removed: string }> {
    return this.rpc<{ removed: string }>('terminal.rm', { terminal });
  }

  private serializeAttachParams(params: HcAttachParams): Record<string, unknown> {
    if (params.history !== undefined && (!Number.isInteger(params.history) || params.history < 0)) {
      throw new Error('terminal.attach history must be a non-negative integer line count');
    }
    const wire: Record<string, unknown> = {
      terminal: params.terminal,
      cols: params.cols,
      rows: params.rows,
    };
    if (params.history !== undefined) wire.history = params.history;
    if (params.observe !== undefined) wire.observe = params.observe;
    if (params.resize_notifications !== undefined) {
      wire.resize_notifications = params.resize_notifications;
    }
    if (params.resumed !== undefined) wire.resumed = params.resumed;
    if (params.display !== undefined) wire.display = params.display;
    return wire;
  }

  async terminalAttach(params: HcAttachParams): Promise<HcAttachStream> {
    await this.connect();
    const transport = this.transport;
    if (!transport || !this.framed) {
      throw new HcRpcError({
        code: -32000,
        kind: 'disconnected',
        message: 'hc connect is not connected in framed mode',
      });
    }
    const res = await this.rpcOnTransport<{
      channel: number;
      terminal: HcTerminal;
      resize_notifications: boolean;
      automatic_input: boolean;
    }>(transport, 'terminal.attach', this.serializeAttachParams(params));

    if (!this.isTransportActive(transport)) {
      throw new HcRpcError({
        code: -32000,
        kind: this.intentionallyClosed ? 'closed' : 'disconnected',
        message: 'hc connect disconnected during terminal.attach',
      });
    }

    const state: ActiveAttachState = {
      params,
      transport,
      channel: res.channel,
      terminal: res.terminal,
      resizeNotifications: res.resize_notifications,
      automaticInput: res.automatic_input,
      closed: false,
      bufferedData: [],
      dataListeners: new Set(),
      resizeListeners: new Set(),
      closeListeners: new Set(),
      credit: new CreditController({
        windowBytes: this.creditWindowBytes,
        onReplenish: (bytes) => {
          if (!state.closed && state.transport !== null && state.transport === this.transport) {
            this.sendFrameIfConnected(encodeCreditFrame(state.channel, bytes));
          }
        },
      }),
      handle: null as unknown as HcAttachStream,
    };

    const ensureBound = () => {
      if (state.transport === null || state.transport !== this.transport) {
        throw new HcRpcError({
          code: -32000,
          kind: 'disconnected',
          message: 'hc connect attach stream is not bound to active transport',
        });
      }
    };

    const handle: HcAttachStream = {
      get channel() {
        return state.channel;
      },
      get terminal() {
        return state.terminal;
      },
      get resizeNotifications() {
        return state.resizeNotifications;
      },
      get automaticInput() {
        return state.automaticInput;
      },
      get closed() {
        return state.closed;
      },
      onData: (listener) => {
        state.dataListeners.add(listener);
        if (state.bufferedData.length > 0) {
          const pending = state.bufferedData.splice(0, state.bufferedData.length);
          for (const chunk of pending) {
            try {
              listener(chunk);
            } catch {
              // Isolate listener errors so credit replenishment is never lost
            } finally {
              if (state.params.autoCredit !== false) {
                state.credit.consume(chunk.byteLength);
              }
            }
          }
        }
        return () => state.dataListeners.delete(listener);
      },
      onResize: (listener) => {
        state.resizeListeners.add(listener);
        return () => state.resizeListeners.delete(listener);
      },
      onClose: (listener) => {
        state.closeListeners.add(listener);
        return () => state.closeListeners.delete(listener);
      },
      write: (data) => {
        if (state.closed) return;
        ensureBound();
        this.sendFrame(encodeDataFrame(state.channel, data));
      },
      writeAutomaticInput: (data) => {
        if (state.closed) return;
        ensureBound();
        const frame = state.automaticInput
          ? encodeAutomaticInputFrame(state.channel, data)
          : encodeDataFrame(state.channel, data);
        this.sendFrame(frame);
      },
      resize: (cols, rows) => {
        if (state.closed) return;
        state.params = { ...state.params, cols, rows };
        ensureBound();
        this.sendFrame(encodeResizeFrame(state.channel, cols, rows));
      },
      focus: (focused) => {
        if (state.closed) return;
        ensureBound();
        this.sendFrame(encodeFocusFrame(state.channel, focused));
      },
      facts: (display: HcDisplayFacts) => {
        if (state.closed) return;
        ensureBound();
        this.sendFrame(encodeFactsFrame(state.channel, display));
      },
      ack: (bytes: number) => {
        if (state.closed) return;
        state.credit.consume(bytes);
      },
      pause: () => {
        state.credit.pause();
      },
      resume: () => {
        state.credit.resume();
      },
      close: () => {
        if (state.closed) return;
        const ch = state.channel;
        const boundTransport = state.transport;
        this.finalizeAttachClose(state, { reason: 'client_closed' });
        if (boundTransport !== null && boundTransport === this.transport) {
          this.sendFrameIfConnected(encodeCloseFrame(ch));
        }
      },
    };

    state.handle = handle;
    this.activeAttaches.add(state);
    this.attachesByChannel.set(res.channel, state);
    this.replayEarlyFrames(res.channel);

    return handle;
  }

  private serializeSubscribeParams(params?: HcSubscribeParams): Record<string, unknown> {
    const wire: Record<string, unknown> = {};
    if (params?.terminal !== undefined) wire.terminal = params.terminal;
    if (params?.children_of !== undefined) wire.children_of = params.children_of;
    if (params?.labels && Object.keys(params.labels).length > 0) wire.labels = params.labels;
    if (params?.docs && params.docs.length > 0) wire.docs = params.docs;
    return wire;
  }

  async eventsSubscribe(params?: HcSubscribeParams): Promise<HcEventSubscription> {
    await this.connect();
    const transport = this.transport;
    if (!transport || !this.framed) {
      throw new HcRpcError({
        code: -32000,
        kind: 'disconnected',
        message: 'hc connect is not connected in framed mode',
      });
    }
    const res = await this.rpcOnTransport<{
      channel: number | null;
      seq: number;
      terminals: HcTerminal[];
    }>(transport, 'events.subscribe', this.serializeSubscribeParams(params));

    if (!this.isTransportActive(transport)) {
      throw new HcRpcError({
        code: -32000,
        kind: this.intentionallyClosed ? 'closed' : 'disconnected',
        message: 'hc connect disconnected during events.subscribe',
      });
    }

    const state: ActiveSubscriptionState = {
      params,
      transport,
      channel: res.channel,
      lastSeq: res.seq,
      closed: false,
      lineBuffer: '',
      decoder: new TextDecoder(),
      bufferedEvents: [],
      bufferedMissed: [],
      bufferedHeartbeats: [],
      eventListeners: new Set(),
      missedListeners: new Set(),
      heartbeatListeners: new Set(),
      closeListeners: new Set(),
      credit: new CreditController({
        windowBytes: this.creditWindowBytes,
        onReplenish: (bytes) => {
          if (
            !state.closed &&
            state.channel !== null &&
            state.transport !== null &&
            state.transport === this.transport
          ) {
            this.sendFrameIfConnected(encodeCreditFrame(state.channel, bytes));
          }
        },
      }),
      handle: null as unknown as HcEventSubscription,
    };

    const handle: HcEventSubscription = {
      get channel() {
        return state.channel;
      },
      initialSeq: res.seq,
      initialTerminals: res.terminals,
      get lastSeq() {
        return state.lastSeq;
      },
      get closed() {
        return state.closed;
      },
      onEvent: (listener) => {
        state.eventListeners.add(listener);
        if (state.bufferedEvents.length > 0) {
          const pending = state.bufferedEvents.splice(0, state.bufferedEvents.length);
          for (const ev of pending) listener(ev);
        }
        return () => state.eventListeners.delete(listener);
      },
      onMissed: (listener) => {
        state.missedListeners.add(listener);
        if (state.bufferedMissed.length > 0) {
          const pending = state.bufferedMissed.splice(0, state.bufferedMissed.length);
          for (const snap of pending) listener(snap);
        }
        return () => state.missedListeners.delete(listener);
      },
      onHeartbeat: (listener) => {
        state.heartbeatListeners.add(listener);
        if (state.bufferedHeartbeats.length > 0) {
          const pending = state.bufferedHeartbeats.splice(0, state.bufferedHeartbeats.length);
          for (const hb of pending) listener(hb);
        }
        return () => state.heartbeatListeners.delete(listener);
      },
      onClose: (listener) => {
        state.closeListeners.add(listener);
        return () => state.closeListeners.delete(listener);
      },
      close: () => {
        if (state.closed) return;
        const ch = state.channel;
        const boundTransport = state.transport;
        this.finalizeSubscriptionClose(state, { reason: 'client_closed' });
        if (ch !== null && boundTransport !== null && boundTransport === this.transport) {
          this.sendFrameIfConnected(encodeCloseFrame(ch));
        }
      },
    };

    state.handle = handle;
    this.activeSubscriptions.add(state);
    if (res.channel !== null) {
      this.subscriptionsByChannel.set(res.channel, state);
      this.replayEarlyFrames(res.channel);
    }

    return handle;
  }

  async machineList(): Promise<HcMachine[]> {
    const res = await this.rpc<{ machines: HcMachine[] }>('machine.list', {});
    return res.machines;
  }

  private async runHcCliJson<T>(args: string[], timeoutMs = 120_000): Promise<T> {
    const cmd = [this.binary, ...args];
    const proc = Bun.spawn(cmd, {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: this.env ? { ...process.env, ...this.env } : undefined,
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);

    const drainBounded = async (
      stream: ReadableStream<Uint8Array> | null | undefined,
      maxBytes: number,
    ): Promise<string> => {
      if (!stream) return '';
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          if (total < maxBytes) {
            const take = Math.min(value.byteLength, maxBytes - total);
            chunks.push(take === value.byteLength ? value : value.subarray(0, take));
            total += take;
          }
        }
      } finally {
        reader.releaseLock();
      }
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
      }
      return new TextDecoder().decode(out);
    };

    const [stdoutText, stderrText, exitCode] = await Promise.all([
      drainBounded(proc.stdout, 4 * 1024 * 1024),
      drainBounded(proc.stderr, 512 * 1024),
      proc.exited,
    ]);
    clearTimeout(timer);

    const combined = stdoutText.trim() || stderrText.trim();
    if (timedOut) {
      throw new HcRpcError({
        code: -32000,
        kind: 'timeout',
        message: `hc ${args.slice(0, 2).join(' ')} timed out after ${Math.round(timeoutMs / 1000)}s`,
      });
    }

    let parsed: Record<string, unknown> | null = null;
    if (combined) {
      try {
        parsed = JSON.parse(combined) as Record<string, unknown>;
      } catch {
        const lines = combined.split(/\r?\n/).filter((line) => line.trim().startsWith('{'));
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            parsed = JSON.parse(lines[i] ?? '') as Record<string, unknown>;
            break;
          } catch {
            // continue
          }
        }
      }
    }

    if (exitCode !== 0) {
      const errObj =
        parsed && typeof parsed.error === 'object' && parsed.error !== null
          ? (parsed.error as { kind?: string; message?: string; hint?: string })
          : null;
      const detail = errObj?.message
        ? errObj.hint
          ? `${errObj.message} (${errObj.hint})`
          : errObj.message
        : stderrText.trim() || stdoutText.trim() || `hc exited with code ${exitCode}`;
      throw new HcRpcError({
        code: -32000,
        kind: errObj?.kind ?? 'cli_error',
        message: detail,
        data: errObj ?? undefined,
      });
    }

    return (parsed ?? {}) as T;
  }

  async machineAdd(params: HcMachineAddParams): Promise<HcMachine> {
    if (params.install) {
      const args = ['machine', 'add', '--install', '--json'];
      if (params.via) args.push('--via', params.via);
      if (params.name) args.push('--name', params.name);
      if (params.session) args.push('--session', params.session);
      if (params.temporary) args.push('--temp');
      if (params.target) args.push('--', params.target);
      const res = await this.runHcCliJson<HcMachine & { state?: HcMachine['state'] }>(
        args,
        120_000,
      );
      return {
        ...res,
        state: res.state ?? 'connected',
      };
    }
    const wire: Record<string, unknown> = {};
    if (params.target) wire.target = params.target;
    if (params.via) wire.via = params.via;
    if (params.name) wire.name = params.name;
    if (params.session) wire.session = params.session;
    if (params.temporary) wire.temporary = true;
    const res = await this.rpc<HcMachine & { state?: HcMachine['state'] }>(
      'machine.add',
      wire,
      60_000,
    );
    return {
      ...res,
      state: res.state ?? 'connected',
    };
  }

  async machineConnect(machine: string): Promise<HcMachine> {
    return this.rpc<HcMachine>('machine.connect', { machine }, 60_000);
  }

  async machineRename(machine: string, newName: string): Promise<HcMachine> {
    const res = await this.rpc<HcMachine & { state?: HcMachine['state'] }>('machine.rename', {
      machine,
      new_name: newName,
    });
    return {
      ...res,
      state: res.state ?? 'connected',
    };
  }

  async machineRm(machine: string): Promise<{ removed: string }> {
    return this.rpc<{ removed: string }>('machine.rm', { machine });
  }

  async machineUpdate(machine: string): Promise<unknown> {
    return this.runHcCliJson<unknown>(['machine', 'update', '--json', '--', machine], 120_000);
  }

  async serverRestart(): Promise<unknown> {
    return this.runHcCliJson<unknown>(['server', 'restart', '--json'], 60_000);
  }

  async updateLocal(options?: { version?: string; force?: boolean }): Promise<unknown> {
    const args = ['update', '--json'];
    if (options?.version) {
      args.push('--version', options.version);
    }
    if (options?.force) {
      args.push('--force');
    }
    return this.runHcCliJson<unknown>(args, 180_000);
  }

  async machineExec(params: HcExecParams): Promise<HcExecResult> {
    const wire: Record<string, unknown> = {};
    if (params.on && params.on !== 'local') wire.on = params.on;
    if (params.argv && params.argv.length > 0) wire.argv = params.argv;
    if (params.line !== undefined) wire.line = params.line;
    if (params.cwd !== undefined) wire.cwd = params.cwd;
    if (params.env && Object.keys(params.env).length > 0) wire.env = params.env;
    if (params.input !== undefined) wire.input = params.input;
    if (params.timeout !== undefined) wire.timeout = params.timeout;

    const timeoutMs =
      params.timeout !== undefined
        ? Math.max(this.rpcTimeoutMs, (params.timeout + 10) * 1000)
        : Math.max(this.rpcTimeoutMs, 70_000);

    return this.rpc<HcExecResult>('machine.exec', wire, timeoutMs);
  }

  async fileRead(params: HcFileReadParams): Promise<HcFileReadResult> {
    const wire: Record<string, unknown> = { path: params.path };
    if (params.on && params.on !== 'local') wire.on = params.on;
    if (params.cwd !== undefined) wire.cwd = params.cwd;
    if (params.offset !== undefined) wire.offset = params.offset;
    if (params.limit !== undefined) wire.limit = params.limit;
    return this.rpc<HcFileReadResult>('file.read', wire);
  }

  async fileWrite(params: HcFileWriteParams): Promise<HcFileWriteResult> {
    let base64Data: string;
    if (params.data instanceof Uint8Array) {
      base64Data = Buffer.from(params.data).toString('base64');
    } else if (params.encoding === 'base64') {
      base64Data = params.data;
    } else {
      base64Data = Buffer.from(textEncoder.encode(params.data)).toString('base64');
    }

    const wire: Record<string, unknown> = {
      path: params.path,
      data: base64Data,
    };
    if (params.on && params.on !== 'local') wire.on = params.on;
    if (params.cwd !== undefined) wire.cwd = params.cwd;

    return this.rpc<HcFileWriteResult>('file.write', wire);
  }

  async docGet(params: HcDocGetParams): Promise<HcDocGetResult> {
    const wire: Record<string, unknown> = { name: params.name };
    if (params.on && params.on !== 'local') wire.on = params.on;
    return this.rpc<HcDocGetResult>('doc.get', wire);
  }

  async docSet(params: HcDocSetParams): Promise<HcDocSetResult> {
    const wire: Record<string, unknown> = {
      name: params.name,
      value: params.value,
      version: params.version,
    };
    if (params.on && params.on !== 'local') wire.on = params.on;
    return this.rpc<HcDocSetResult>('doc.set', wire);
  }

  async close(): Promise<void> {
    this.intentionallyClosed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    for (const sub of Array.from(this.activeSubscriptions)) {
      sub.handle.close();
    }
    for (const attach of Array.from(this.activeAttaches)) {
      attach.handle.close();
    }

    const closeErr = new HcRpcError({
      code: -32000,
      kind: 'closed',
      message: 'HcConnectClient closed',
    });
    const cancelHandshake = this.cancelHandshake;
    this.cancelHandshake = null;
    if (cancelHandshake) {
      cancelHandshake(closeErr);
    }
    for (const [, pending] of this.pendingRpc) {
      clearTimeout(pending.timer);
      pending.reject(closeErr);
    }
    this.pendingRpc.clear();

    const transport = this.transport;
    this.transport = null;
    this.framed = false;
    if (transport) {
      await Promise.resolve(transport.close());
    }
  }
}
