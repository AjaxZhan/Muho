import { join } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import { writeAtomicFile } from '../storage/mission-store.ts';

type ObserverClient = 'pi' | 'opencode';

// Pi reloads extension modules on every session change. Keep the counter and
// previous selection in the TUI process, never on disk or in the child env.
const reporter = `
import { spawn } from 'node:child_process';
import { join } from 'node:path';

function observeLaunch(client) {
  const { MUHO_NODE_TOKEN, MUHO_BIN_DIR, MUHO_HARNESS_PID } = process.env;
  if (!MUHO_NODE_TOKEN || !MUHO_BIN_DIR) return;
  // The npm launcher may be the direct parent of the native TUI.
  if (MUHO_HARNESS_PID && ![process.pid, process.ppid].includes(Number(MUHO_HARNESS_PID))) return;
  const key = Symbol.for('muho.sessionObserver.' + client);
  return globalThis[key] ??= { client, sequence: 0, delivery: Promise.resolve() };
}

function report(state, payload) {
  clearTimeout(state.retry);
  state.failed = undefined;
  state.latest = JSON.stringify({
    ...payload,
    muho_client: state.client,
    muho_foreground: true,
    muho_sequence: ++state.sequence,
  });
  deliver(state, state.latest);
}

// A reloaded extension can confirm the same selection after the retry budget
// runs out. Replay its original evidence and sequence only if still unacknowledged.
function replay(state) {
  if (!state.failed) return;
  state.failed = undefined;
  deliver(state, state.latest, 0);
}

const backoff = [150, 500, 1500];

function deliver(state, body, retry) {
  // Pi can persist the first message immediately after opening an empty
  // session. Deliver in observation order without blocking the TUI.
  state.delivery = state.delivery.then(async () => {
    if (retry !== undefined && body !== state.latest) return;
    const ok = await new Promise(done => send(body, done));
    if (ok || body !== state.latest) return;
    const attempt = retry ?? 0;
    if (attempt === backoff.length) {
      state.failed = true;
      return;
    }
    state.retry = setTimeout(() => deliver(state, body, attempt + 1), backoff[attempt]);
    state.retry.unref();
  });
}

function send(body, done) {
  const windows = process.platform === 'win32';
  const bin = windows ? 'cmd.exe' : join(process.env.MUHO_BIN_DIR, 'muho');
  const args = windows
    ? ['/d', '/s', '/c', '""%MUHO_BIN_DIR%\\\\muho.cmd" _hook session-start"']
    : ['_hook', 'session-start'];
  let deadline;
  let forceKill;
  function finish(ok) {
    clearTimeout(deadline);
    clearTimeout(forceKill);
    done(ok);
  }
  try {
    const child = spawn(bin, args, {
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: true,
      windowsVerbatimArguments: windows,
    });
    child.unref();
    child.once('error', () => finish(false));
    child.once('close', code => finish(code === 0 && !forceKill));
    deadline = setTimeout(() => {
      child.kill('SIGTERM');
      forceKill = setTimeout(() => {
        child.kill('SIGKILL');
        finish(false);
      }, 250);
      forceKill.unref();
    }, 3000);
    deadline.unref();
    child.stdin.on('error', () => {});
    child.stdin.end(body);
  } catch {
    // A missing or unavailable thin client must not interrupt the TUI.
    finish(false);
  }
}
`;

const piExtension = `${reporter}
import { existsSync } from 'node:fs';

export default function muho(pi) {
  const state = observeLaunch('pi');
  if (!state) return;

  pi.on('session_start', (event, ctx) => {
    if (ctx.mode !== 'tui' || !ctx.hasUI) return;
    const id = ctx.sessionManager.getSessionId();
    const file = ctx.sessionManager.getSessionFile();
    if (!id || !file) return;
    const reason = event.reason;
    if (!['startup', 'reload', 'resume', 'new', 'fork'].includes(reason)) return;
    const header = ctx.sessionManager.getHeader?.();
    if (header?.id && header.id !== id) return;
    const child = header?.isSubagent || header?.subagentId;
    if (file === state.file && (child ? state.view === 'child' : state.view === 'root' && state.id === id)) {
      if (state.pending && existsSync(file)) {
        report(state, state.pending);
        state.pending = undefined;
      } else {
        replay(state);
      }
      return;
    }
    if ((reason === 'startup' || reason === 'reload') && state.id && id !== state.id) return;
    if (event.previousSessionFile && state.file && event.previousSessionFile !== state.file) return;

    // A normal top-level fork also carries parentSession. Only explicit
    // subagent metadata identifies a child in Pi's session header.
    if (child) {
      state.file = file;
      state.pending = undefined;
      state.view = 'child';
      report(state, { muho_viewing_child: true });
      return;
    }
    const source = reason === 'startup' || reason === 'reload'
      ? (process.argv.includes('--session') ? 'resume' : 'startup')
      : reason;
    const payload = {
      session_id: id,
      transcript_path: file,
      source,
      previous_session_id: event.previousSessionFile && !state.pending ? state.id : undefined,
      previous_session_file: state.view === 'child' ? undefined : event.previousSessionFile,
    };
    state.id = id;
    state.file = file;
    state.view = 'root';
    state.pending = undefined;
    // Pi allocates an ID before it has a resumable transcript.
    if ((source === 'new' || source === 'startup' || source === 'fork') && !existsSync(file)) {
      state.pending = payload;
      report(state, { muho_pending_new: true });
      return;
    }
    report(state, payload);
  });

  pi.on('message_end', (_event, ctx) => {
    const pending = state.pending;
    if (!pending || ctx.mode !== 'tui' || ctx.sessionManager.getSessionId() !== pending.session_id) return;
    // Pi appends the message after all message_end handlers return.
    setImmediate(() => {
      if (state.pending !== pending || !existsSync(pending.transcript_path)) return;
      state.pending = undefined;
      report(state, pending);
    });
  });
}
`;

const openCodePlugin = `${reporter}
import { createEffect, createRoot } from 'solid-js';

export default {
  id: 'muho-session-observer',
  async tui(api) {
    const state = observeLaunch('opencode');
    if (!state) return;
    const resuming = process.argv.includes('--session');
    let first = true;
    function select(view, id, payload) {
      if (state.view === view && state.id === id) {
        if (first) replay(state);
      } else {
        state.view = view;
        state.id = id;
        report(state, payload);
      }
      first = false;
    }
    createRoot(dispose => {
      api.lifecycle.onDispose(dispose);
      createEffect(() => {
        if (!api.state.ready) return;
        const route = api.route.current;
        if (route.name === 'home') {
          if (!state.view && resuming) return;
          select('home', undefined, { muho_pending_new: true });
          return;
        }
        if (route.name !== 'session') return;
        const id = route.params?.sessionID;
        if (!id) return;
        // A route can precede its metadata. The reactive lookup reruns once
        // OpenCode has actually loaded this selection, including its parent.
        const session = api.state.session.get(id);
        if (!session || session.id !== id || session.time?.archived != null) return;
        if (session.parentID != null) {
          select('child', state.id, { muho_viewing_child: true });
          return;
        }
        const source = !state.view && resuming ? 'resume' : 'switch';
        select('root', id, { session_id: id, source, previous_session_id: state.id });
      });
    });
  },
};
`;

// OpenCode resolves plugin paths relative to the additional TUI config.
// Keep this separate from OPENCODE_CONFIG_CONTENT and the user's tui.json.
function observerFiles(client: ObserverClient): [string, string][] {
  if (client === 'pi') return [['pi-muho-extension.mjs', piExtension]];
  return [
    ['opencode-muho-tui.mjs', openCodePlugin],
    ['opencode-muho-tui.json', JSON.stringify({ plugin: ['./opencode-muho-tui.mjs'] })],
  ];
}

export function prepareLocalSessionObserver(client: ObserverClient, muhoHome: string): string {
  let path = '';
  for (const [name, content] of observerFiles(client)) {
    path = join(muhoHome, 'runtime', name);
    writeAtomicFile(path, content, { mode: 0o600 });
  }
  return path;
}

export async function prepareRemoteSessionObserver(
  client: ObserverClient,
  hc: HcClient,
  machine: string,
  muhoHome: string,
): Promise<string> {
  if (!muhoHome.startsWith('/')) throw new Error('Missing remote home for session observer');
  let path = '';
  for (const [name, content] of observerFiles(client)) {
    path = muhoHome + '/runtime/' + name;
    await installRemoteHook(hc, machine, path, content);
  }
  return path;
}

/** Keep hook sources and the MiniMax credential shim out of process arguments. */
export async function installRemoteHook(
  hc: HcClient,
  machine: string,
  path: string,
  content: string,
  executable = false,
): Promise<void> {
  if (!path.startsWith('/')) throw new Error('Missing remote home for session hook');
  const result = await hc.machineExec({
    on: machine,
    argv: [
      '/bin/sh',
      '-ec',
      `
        umask 077
        mkdir -p "$(dirname "$1")"
        test ! -d "$1"
        tmp=$(mktemp "$1.XXXXXXXX")
        trap 'rm -f "$tmp"' EXIT
        cat > "$tmp"
        test "$(wc -c < "$tmp" | tr -d ' ')" = "$3"
        chmod "$2" "$tmp"
        mv -f "$tmp" "$1"
      `,
      '--',
      path,
      executable ? '700' : '600',
      String(Buffer.byteLength(content)),
    ],
    input: Buffer.from(content).toString('base64'),
    timeout: 10,
  });
  if (result.code !== 0 || result.timed_out) throw new Error('Failed to install session hook');
}
