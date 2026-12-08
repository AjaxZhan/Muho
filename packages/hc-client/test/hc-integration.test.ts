import { describe, expect, test } from 'bun:test';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HcConnectClient, type HcEventPayload, HcRpcError } from '../src/index.ts';

const hasHc = Boolean(Bun.which('hc')) && process.env.MUHO_SKIP_HC_INTEGRATION !== '1';

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await Bun.sleep(intervalMs);
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}

describe.skipIf(!hasHc)('@muho/hc-client real hc 0.1.23 integration', () => {
  test('performs framed hello, serverStatus, machine.exec, and file.write/file.read', async () => {
    const client = new HcConnectClient({ autoReconnect: false });
    const tmpPath = join(
      tmpdir(),
      `muho-it-file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`,
    );

    try {
      const hello = await client.connect();
      expect(hello.framed).toBe(true);
      expect(hello.generation).toBe(1);
      expect(hello.features).toContain('framed');

      const status = await client.serverStatus();
      expect(status.version.length).toBeGreaterThan(0);
      expect(status.pid).toBeGreaterThan(0);

      // machine.exec success & base64 stdout
      const execOk = await client.machineExec({
        argv: ['/bin/sh', '-c', 'printf "hello-hc-exec"'],
      });
      expect(execOk.code).toBe(0);
      expect(execOk.timed_out).toBe(false);
      expect(Buffer.from(execOk.stdout, 'base64').toString('utf8')).toBe('hello-hc-exec');

      // machine.exec non-zero exit returns result (not RPC error)
      const execFail = await client.machineExec({
        argv: ['/bin/sh', '-c', 'printf "err-out" >&2; exit 7'],
      });
      expect(execFail.code).toBe(7);
      expect(Buffer.from(execFail.stderr, 'base64').toString('utf8')).toBe('err-out');

      // file.write (UTF-8 -> wire base64) + 1-based offset file.read
      const content = 'line-1\nline-2-μho\nline-3\nline-4\n';
      const written = await client.fileWrite({ path: tmpPath, data: content });
      expect(written.bytes).toBe(Buffer.byteLength(content, 'utf8'));

      const delta = await client.fileRead({ path: tmpPath, offset: 2, limit: 2 });
      expect(delta.first).toBe(2);
      expect(delta.last).toBe(3);
      expect(delta.lines).toBe(4);
      expect(delta.text).toBe('line-2-μho\nline-3\n');
    } finally {
      await client.close();
      await unlink(tmpPath).catch(() => {});
    }
  }, 15_000);

  test('verifies terminal.run, events.subscribe, terminal.send in idle vs done states, and terminal.attach + CREDIT', async () => {
    // Use a small 2 KiB credit window to verify real CREDIT replenishment under live PTY output.
    const client = new HcConnectClient({
      autoReconnect: false,
      creditWindowBytes: 2048,
    });
    const missionId = `muho-it-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let terminalAddress: string | null = null;
    const receivedEvents: HcEventPayload[] = [];

    const sub = await client.eventsSubscribe({
      labels: { 'muho.mission': missionId },
    });
    sub.onEvent((ev) => receivedEvents.push(ev));

    try {
      // Lightweight POSIX sh harness emitting authentic OSC 7501 transitions:
      //   idle -> (receives send #1) -> working -> done -> (receives send #2) -> prints 4 KiB burst -> stays alive
      const script = [
        'stty -echo 2>/dev/null || true',
        'printf "\\033]7501;state=idle\\007"',
        'IFS= read -r msg1',
        'printf "RECV_IDLE:%s\\n" "$msg1"',
        'printf "\\033]7501;state=working\\007"',
        'sleep 0.2',
        'printf "\\033]7501;state=done\\007"',
        'IFS= read -r msg2',
        'printf "RECV_DONE:%s\\n" "$msg2"',
        'i=0; while [ "$i" -lt 60 ]; do printf "BURST_LINE_%02d_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX\\n" "$i"; i=$((i+1)); done',
        'sleep 30',
      ].join('; ');

      const created = await client.terminalRun({
        cwd: tmpdir(),
        argv: ['/bin/sh', '-c', script],
        labels: {
          'muho.managed': '1',
          'muho.mission': missionId,
          'muho.node': 'osc-probe',
        },
        no_notify: true,
        outlive_parent: true,
        keep: true,
        size: { cols: 120, rows: 40 },
      });
      terminalAddress = created.address;
      expect(created.state).toBe('live');
      expect(created.notify).toBe(false);
      expect(created.keep).toBe(true);

      // Wait for OSC 7501 `idle` state to be observed by hc-core
      await waitUntil(async () => {
        const t = await client.terminalGet(created.address);
        return t.status?.state === 'idle';
      }, 8_000);

      // Attach observer stream to capture PTY bytes across send #1, send #2, and the >2 KiB burst
      const stream = await client.terminalAttach({
        terminal: created.address,
        cols: 120,
        rows: 40,
        history: 200,
        observe: true,
        resize_notifications: true,
      });
      let ptyOutput = '';
      let totalPtyBytes = 0;
      stream.onData((chunk) => {
        totalPtyBytes += chunk.byteLength;
        ptyOutput += new TextDecoder().decode(chunk);
      });

      // 1) In `idle` state, `terminal.send({ if: 'idle' })` MUST succeed
      const idleSend = await client.terminalSend({
        terminal: created.address,
        text: 'ping-when-idle',
        if: 'idle',
      });
      expect(idleSend.status).toBe('idle');

      // Wait for script to transition working -> done (incrementing `turn` >= 1)
      await waitUntil(async () => {
        const t = await client.terminalGet(created.address);
        return t.status?.state === 'done' && t.turn >= 1;
      }, 10_000);

      // 2) In `done` state, `terminal.send({ if: 'idle' })` MUST reject with `status_mismatch`
      try {
        await client.terminalSend({
          terminal: created.address,
          text: 'must-fail-if-idle',
          if: 'idle',
        });
        expect.unreachable('hc 0.1.23 must reject if=idle when terminal status is done');
      } catch (err) {
        expect(err).toBeInstanceOf(HcRpcError);
        expect((err as HcRpcError).kind).toBe('status_mismatch');
      }

      // 3) In `done` state, `terminal.send` WITHOUT `if` MUST succeed
      const doneSend = await client.terminalSend({
        terminal: created.address,
        text: 'ping-when-done',
      });
      expect(doneSend.status).toBe('done');

      // Wait until the PTY stream receives both markers AND the >3 KiB burst (exercising CREDIT replenishment > 2 KiB window)
      await waitUntil(
        () =>
          ptyOutput.includes('RECV_IDLE:ping-when-idle') &&
          ptyOutput.includes('RECV_DONE:ping-when-done') &&
          ptyOutput.includes('BURST_LINE_59_'),
        10_000,
      );
      expect(totalPtyBytes).toBeGreaterThan(2048);

      // Confirm `terminal.read` also reflects output and `events.subscribe` received live events
      const screenText = await client.terminalRead(created.address, 100);
      expect(screenText).toContain('BURST_LINE_59_');
      expect(receivedEvents.length).toBeGreaterThan(0);
      expect(sub.lastSeq).toBeGreaterThan(sub.initialSeq);

      stream.close();
      expect(stream.closed).toBe(true);
    } finally {
      sub.close();
      if (terminalAddress) {
        await client.terminalKill(terminalAddress).catch(() => {});
        await client.terminalRm(terminalAddress).catch(() => {});
      }
      await client.close();
    }
  }, 30_000);
});
