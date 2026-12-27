import { describe, expect, test } from 'bun:test';
import {
  decodeCreditPayload,
  decodeResizePayload,
  encodeCloseFrame,
  encodeDataFrame,
  encodeResizeFrame,
  FrameDecoder,
  HcConnectClient,
  type HcConnectTransport,
  type HcFrame,
  HcFrameKind,
  HcRpcError,
  type HcTerminal,
  type HcTransportExitInfo,
} from '../src/index.ts';

interface FakeServerConnection {
  transport: HcConnectTransport;
  receivedFrames: HcFrame[];
  receivedRpcs: Array<{ id: number; method: string; params: Record<string, unknown> }>;
  sendToClient(bytes: Uint8Array): void;
  crash(code?: number): void;
}

function createFakeHcServer(
  onRpc: (
    conn: FakeServerConnection,
    req: { id: number; method: string; params: Record<string, unknown> },
  ) => unknown | Promise<unknown>,
): { factory: () => HcConnectTransport; connections: FakeServerConnection[] } {
  const connections: FakeServerConnection[] = [];

  const factory = (): HcConnectTransport => {
    const decoder = new FrameDecoder();
    const dataListeners = new Set<(chunk: Uint8Array) => void>();
    const exitListeners = new Set<(info: HcTransportExitInfo) => void>();
    const encoder = new TextEncoder();
    const textDecoder = new TextDecoder();
    let framed = false;
    let exited = false;

    const sendToClient = (bytes: Uint8Array) => {
      if (exited) return;
      for (const cb of dataListeners) cb(bytes);
    };

    const crash = (code = 1) => {
      if (exited) return;
      exited = true;
      for (const cb of exitListeners) cb({ code, stderr: 'simulated crash' });
    };

    const conn: FakeServerConnection = {
      transport: null as unknown as HcConnectTransport,
      receivedFrames: [],
      receivedRpcs: [],
      sendToClient,
      crash,
    };

    const handleRpcObj = async (req: {
      id: number;
      method: string;
      params?: Record<string, unknown>;
    }) => {
      const params = req.params ?? {};
      conn.receivedRpcs.push({ id: req.id, method: req.method, params });
      try {
        const result = await onRpc(conn, { id: req.id, method: req.method, params });
        const line = `${JSON.stringify({ jsonrpc: '2.0', id: req.id, result })}\n`;
        sendToClient(framed ? encodeDataFrame(0, line) : encoder.encode(line));
      } catch (err) {
        const rpcErr =
          err instanceof HcRpcError
            ? {
                code: err.code,
                message: err.message,
                data: err.kind ? { kind: err.kind } : undefined,
              }
            : { code: -32000, message: err instanceof Error ? err.message : String(err) };
        const line = `${JSON.stringify({ jsonrpc: '2.0', id: req.id, error: rpcErr })}\n`;
        sendToClient(framed ? encodeDataFrame(0, line) : encoder.encode(line));
      }
    };

    const transport: HcConnectTransport = {
      write(chunk) {
        if (exited) return;
        const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
        decoder.append(bytes);
        if (!framed) {
          const line = decoder.readLine();
          if (line !== null) {
            const req = JSON.parse(line) as {
              id: number;
              method: string;
              params?: Record<string, unknown>;
            };
            conn.receivedRpcs.push({ id: req.id, method: req.method, params: req.params ?? {} });
            const reply = {
              jsonrpc: '2.0',
              id: req.id,
              result: {
                generation: 1,
                version: '0.1.23',
                core: { id: 'fake-core', name: 'fake-host' },
                framed: true,
                methods: ['hello', 'terminal.run', 'terminal.send', 'events.subscribe'],
                features: ['framed', 'attach', 'events', 'automatic_input'],
              },
            };
            sendToClient(encoder.encode(`${JSON.stringify(reply)}\n`));
            framed = true;
          }
          return;
        }
        const frames = decoder.readFrames();
        for (const f of frames) {
          conn.receivedFrames.push(f);
          if (f.channel === 0 && f.kind === HcFrameKind.DATA) {
            const lines = textDecoder.decode(f.payload).split('\n').filter(Boolean);
            for (const l of lines) {
              const req = JSON.parse(l) as {
                id: number;
                method: string;
                params?: Record<string, unknown>;
              };
              void handleRpcObj(req);
            }
          }
        }
      },
      onData(listener) {
        dataListeners.add(listener);
        return () => dataListeners.delete(listener);
      },
      onExit(listener) {
        exitListeners.add(listener);
        return () => exitListeners.delete(listener);
      },
      close() {
        if (exited) return;
        exited = true;
      },
    };

    conn.transport = transport;
    connections.push(conn);
    return transport;
  };

  return { factory, connections };
}

const sampleTerminal: HcTerminal = {
  address: 't1',
  name: 'writer',
  cwd: '/tmp',
  state: 'live',
  status: { state: 'idle' },
  turn: 0,
  parent: null,
  labels: { 'muho.mission': 'm1', 'muho.node': 'writer' },
  keep: true,
  notify: false,
  exit_code: null,
  reason: null,
};

describe('@muho/hc-client HcConnectClient (mock transport)', () => {
  test('completes hello(framed: true), serializes RPC contracts accurately, and maps HcRpcError.kind', async () => {
    const server = createFakeHcServer((_conn, req) => {
      if (req.method === 'terminal.run') return sampleTerminal;
      if (req.method === 'terminal.keys') return { status: 'idle', turn: 2 };
      if (req.method === 'file.write') {
        const raw = Buffer.from(String(req.params.data), 'base64');
        return { path: req.params.path, bytes: raw.byteLength };
      }
      if (req.method === 'terminal.send') {
        if (req.params.if === 'idle') {
          throw new HcRpcError({ code: -32000, kind: 'status_mismatch', message: 'not idle' });
        }
        return { started: true, status: 'done', turn: 2 };
      }
      throw new HcRpcError({ code: -32601, kind: 'method_not_found', message: req.method });
    });

    const client = new HcConnectClient({
      transportFactory: server.factory,
      autoReconnect: false,
    });

    const hello = await client.connect();
    expect(hello.framed).toBe(true);
    expect(hello.version).toBe('0.1.23');

    const term = await client.terminalRun({
      on: 'local',
      cwd: '/tmp',
      cols: 140,
      rows: 45,
      no_notify: true,
      outlive_parent: true,
      keep: true,
      display: { fg: '#1f2328', bg: '#ffffff', cursor: '#1f2328' },
    });
    expect(term.address).toBe('t1');

    const runReq = server.connections[0].receivedRpcs.find((r) => r.method === 'terminal.run');
    expect(runReq?.params.on).toBeUndefined();
    expect(runReq?.params.size).toEqual({ cols: 140, rows: 45 });
    expect(runReq?.params.cols).toBeUndefined();
    expect(runReq?.params.display).toEqual({ fg: '#1f2328', bg: '#ffffff', cursor: '#1f2328' });

    const written = await client.fileWrite({
      on: 'local',
      path: '/tmp/test.txt',
      data: 'hello μho',
    });
    expect(written.bytes).toBe(Buffer.byteLength('hello μho', 'utf8'));
    const writeReq = server.connections[0].receivedRpcs.find((r) => r.method === 'file.write');
    expect(writeReq?.params.on).toBeUndefined();
    expect(writeReq?.params.data).toBe(Buffer.from('hello μho', 'utf8').toString('base64'));

    try {
      await client.terminalSend({ terminal: 't1', text: 'hi', if: 'idle' });
      expect.unreachable('expected status_mismatch');
    } catch (err) {
      expect(err).toBeInstanceOf(HcRpcError);
      expect((err as HcRpcError).kind).toBe('status_mismatch');
    }

    const sent = await client.terminalSend({ terminal: 't1', text: 'hi' });
    expect(sent.turn).toBe(2);
    expect(sent.status).toBe('done');
    const sendReq = server.connections[0].receivedRpcs.find(
      (r) => r.method === 'terminal.send' && r.params.if === undefined,
    );
    expect(sendReq?.params.caller).toBeUndefined();

    await client.terminalKeys('t1', ['right', 'enter']);
    const keys = server.connections[0].receivedRpcs.find((r) => r.method === 'terminal.keys');
    expect(keys?.params).toEqual({ terminal: 't1', keys: ['right', 'enter'] });

    await client.close();
  });

  test('deduplicates events by seq, handles missed snapshot reset, and auto-replenishes CREDIT', async () => {
    const server = createFakeHcServer((_conn, req) => {
      if (req.method === 'events.subscribe') {
        return { channel: 1, seq: 10, terminals: [sampleTerminal] };
      }
      return {};
    });

    const client = new HcConnectClient({
      transportFactory: server.factory,
      creditWindowBytes: 200, // 50% threshold = 100 bytes
      autoReconnect: false,
    });

    const sub = await client.eventsSubscribe({ labels: { 'muho.mission': 'm1' } });
    expect(sub.initialSeq).toBe(10);
    expect(sub.initialTerminals).toHaveLength(1);

    const events: number[] = [];
    const missedSeqs: number[] = [];
    const heartbeats: number[] = [];
    sub.onEvent((e) => events.push(e.seq));
    sub.onMissed((m) => missedSeqs.push(m.seq));
    sub.onHeartbeat((h) => heartbeats.push(h.seq));

    const conn = server.connections[0];
    // Duplicate / stale seq <= 10 must be dropped
    conn.sendToClient(
      encodeDataFrame(1, '{"jsonrpc":"2.0","method":"event","params":{"seq":9,"kind":"turn"}}\n'),
    );
    conn.sendToClient(
      encodeDataFrame(1, '{"jsonrpc":"2.0","method":"event","params":{"seq":10,"kind":"turn"}}\n'),
    );
    // Fresh seq 11 accepted
    conn.sendToClient(
      encodeDataFrame(1, '{"jsonrpc":"2.0","method":"event","params":{"seq":11,"kind":"turn"}}\n'),
    );
    // Missed snapshot advances seq to 20 -> seq 19 & 20 must be dropped, 21 accepted
    conn.sendToClient(
      encodeDataFrame(
        1,
        '{"jsonrpc":"2.0","method":"missed","params":{"seq":20,"terminals":[]}}\n',
      ),
    );
    conn.sendToClient(
      encodeDataFrame(1, '{"jsonrpc":"2.0","method":"event","params":{"seq":19,"kind":"turn"}}\n'),
    );
    conn.sendToClient(
      encodeDataFrame(1, '{"jsonrpc":"2.0","method":"event","params":{"seq":20,"kind":"turn"}}\n'),
    );
    conn.sendToClient(
      encodeDataFrame(
        1,
        '{"jsonrpc":"2.0","method":"event","params":{"seq":21,"kind":"status"}}\n',
      ),
    );
    conn.sendToClient(
      encodeDataFrame(1, '{"jsonrpc":"2.0","method":"heartbeat","params":{"seq":21}}\n'),
    );

    expect(events).toEqual([11, 21]);
    expect(missedSeqs).toEqual([20]);
    expect(heartbeats).toEqual([21]);
    expect(sub.lastSeq).toBe(21);

    const creditFrames = conn.receivedFrames.filter(
      (f) => f.channel === 1 && f.kind === HcFrameKind.CREDIT,
    );
    expect(creditFrames.length).toBeGreaterThanOrEqual(2);
    const totalCredited = creditFrames.reduce((sum, f) => sum + decodeCreditPayload(f.payload), 0);
    expect(totalCredited).toBeGreaterThanOrEqual(400);

    sub.close();
    expect(conn.receivedFrames.some((f) => f.channel === 1 && f.kind === HcFrameKind.CLOSE)).toBe(
      true,
    );
    await client.close();
  });

  test('supports terminal.attach early initial paint, RESIZE, FOCUS, FACTS, AUTOMATIC_INPUT, and CREDIT backpressure', async () => {
    const server = createFakeHcServer((conn, req) => {
      if (req.method === 'terminal.attach') {
        // Queue initial paint immediately after RPC reply on channel 2
        queueMicrotask(() => {
          conn.sendToClient(encodeDataFrame(2, 'INITIAL-PAINT-'));
        });
        return {
          channel: 2,
          terminal: sampleTerminal,
          resize_notifications: true,
          automatic_input: true,
        };
      }
      return {};
    });

    const client = new HcConnectClient({
      transportFactory: server.factory,
      creditWindowBytes: 40, // threshold = 20 bytes
      autoReconnect: false,
    });

    const stream = await client.terminalAttach({
      terminal: 't1',
      cols: 120,
      rows: 40,
      history: 500,
      observe: true,
      resize_notifications: true,
    });

    // Wait a microtask so initial paint arrives BEFORE onData listener is attached
    await Promise.resolve();
    await Promise.resolve();

    const chunks: string[] = [];
    const resizes: Array<{ cols: number; rows: number }> = [];
    const closes: Array<{ reason?: string; raw?: unknown }> = [];

    stream.pause();
    stream.onData((chunk) => chunks.push(new TextDecoder().decode(chunk)));
    stream.onResize((sz) => resizes.push(sz));
    stream.onClose((ev) => closes.push(ev));

    const conn = server.connections[0];
    conn.sendToClient(encodeDataFrame(2, 'MORE-PTY-OUTPUT-BYTES-OVER-20'));
    conn.sendToClient(encodeResizeFrame(2, 180, 50));

    expect(chunks.join('')).toBe('INITIAL-PAINT-MORE-PTY-OUTPUT-BYTES-OVER-20');
    expect(resizes).toEqual([{ cols: 180, rows: 50 }]);

    // While paused, no CREDIT frame should have been sent yet
    expect(
      conn.receivedFrames.filter((f) => f.channel === 2 && f.kind === HcFrameKind.CREDIT),
    ).toHaveLength(0);

    // Resuming flushes all consumed credit
    stream.resume();
    const credits = conn.receivedFrames.filter(
      (f) => f.channel === 2 && f.kind === HcFrameKind.CREDIT,
    );
    expect(credits).toHaveLength(1);
    expect(decodeCreditPayload(credits[0].payload)).toBe(
      Buffer.byteLength('INITIAL-PAINT-MORE-PTY-OUTPUT-BYTES-OVER-20'),
    );

    stream.write('ls\n');
    stream.writeAutomaticInput('\x1b[?1;2c');
    stream.resize(100, 30);
    stream.focus(true);
    stream.facts({ fg: '#eeeeee' });

    const ch2Out = conn.receivedFrames.filter((f) => f.channel === 2);
    expect(ch2Out.some((f) => f.kind === HcFrameKind.DATA)).toBe(true);
    expect(ch2Out.some((f) => f.kind === HcFrameKind.AUTOMATIC_INPUT)).toBe(true);
    const resizeOut = ch2Out.find((f) => f.kind === HcFrameKind.RESIZE);
    expect(resizeOut && decodeResizePayload(resizeOut.payload)).toEqual({ cols: 100, rows: 30 });
    expect(ch2Out.some((f) => f.kind === HcFrameKind.FOCUS)).toBe(true);
    expect(ch2Out.some((f) => f.kind === HcFrameKind.FACTS)).toBe(true);

    conn.sendToClient(encodeCloseFrame(2, 'finished'));
    expect(stream.closed).toBe(true);
    expect(closes).toEqual([{ reason: 'finished', raw: { reason: 'finished' } }]);

    await client.close();
  });

  test('reconnects with backoff and restores events.subscribe & terminal.attach(resumed: true)', async () => {
    let subCounter = 0;
    const attachResumedFlags: boolean[] = [];

    const server = createFakeHcServer((_conn, req) => {
      if (req.method === 'events.subscribe') {
        subCounter += 1;
        return { channel: 1, seq: subCounter * 100, terminals: [sampleTerminal] };
      }
      if (req.method === 'terminal.attach') {
        attachResumedFlags.push(Boolean(req.params.resumed));
        return {
          channel: 2,
          terminal: sampleTerminal,
          resize_notifications: false,
          automatic_input: false,
        };
      }
      return {};
    });

    const client = new HcConnectClient({
      transportFactory: server.factory,
      autoReconnect: true,
      reconnectBaseDelayMs: 10,
      reconnectMaxDelayMs: 40,
    });

    const sub = await client.eventsSubscribe({ labels: { 'muho.mission': 'm1' } });
    const attach = await client.terminalAttach({ terminal: 't1', cols: 120, rows: 40 });

    const missedSnapshots: number[] = [];
    sub.onMissed((snap) => missedSnapshots.push(snap.seq));

    let disconnectCount = 0;
    client.onDisconnect(() => {
      disconnectCount += 1;
    });

    const reconnected = new Promise<void>((resolve) => {
      client.onReconnect(() => resolve());
    });

    // Simulate hc connect process crash
    server.connections[0].crash(137);
    await reconnected;

    expect(disconnectCount).toBe(1);
    expect(server.connections).toHaveLength(2);
    expect(missedSnapshots).toEqual([200]);
    expect(sub.lastSeq).toBe(200);
    expect(attachResumedFlags).toEqual([false, true]);
    expect(attach.closed).toBe(false);

    await client.close();
  });
});
