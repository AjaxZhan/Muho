import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { DEFAULT_OVERLEAF_COOKIE_NAME, KNOWN_OVERLEAF_COOKIE_NAMES } from './credentials.ts';
import { OverleafAdapterError } from './errors.ts';
import type {
  OverleafBrowserCookie,
  OverleafCdpTransport,
  OverleafRunningBrowser,
  OverleafStartBrowser,
} from './types.ts';

export const BROWSER_LOGIN_DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
export const BROWSER_LOGIN_DEFAULT_POLL_MS = 1000;
export const BROWSER_LOGIN_DEFAULT_RECHECK_MS = 7000;

export interface BrowserLookupOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  exists?: (path: string) => boolean;
  readText?: (path: string) => string | undefined;
}

export interface FoundBrowser {
  path: string;
  name: string;
}

const MAC_APPS = ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser'];
const LINUX_BINARIES = [
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
  'microsoft-edge',
  'microsoft-edge-stable',
  'brave-browser',
];
const WINDOWS_BINARIES: Array<[string, string]> = [
  ['Google\\Chrome\\Application\\chrome.exe', 'Google Chrome'],
  ['Microsoft\\Edge\\Application\\msedge.exe', 'Microsoft Edge'],
  ['Chromium\\Application\\chrome.exe', 'Chromium'],
  ['BraveSoftware\\Brave-Browser\\Application\\brave.exe', 'Brave'],
];

function defaultExists(targetPath: string): boolean {
  try {
    statSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function defaultReadText(targetPath: string): string | undefined {
  try {
    return readFileSync(targetPath, 'utf8');
  } catch {
    return undefined;
  }
}

export function isHeadlessExecutionEnvironment(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (platform === 'linux') {
    const hasDisplay = Boolean(env.DISPLAY?.trim() || env.WAYLAND_DISPLAY?.trim());
    return !hasDisplay;
  }
  return false;
}

export function appBundleExecutable(
  appPath: string,
  readText: (path: string) => string | undefined = defaultReadText,
): string {
  const app = appPath.replace(/\/+$/, '');
  const plist = readText(join(app, 'Contents', 'Info.plist'));
  const declared = plist?.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
  return join(app, 'Contents', 'MacOS', declared ?? basename(app).replace(/\.app$/i, ''));
}

export function findInstalledBrowser(lookup: BrowserLookupOptions = {}): FoundBrowser {
  const env = lookup.env ?? process.env;
  const platform = lookup.platform ?? process.platform;
  const home = lookup.home ?? homedir();
  const exists = lookup.exists ?? defaultExists;
  const readText = lookup.readText ?? defaultReadText;

  const override = env.OLCLI_BROWSER?.trim();
  if (override) {
    const target = /\.app\/?$/i.test(override) ? appBundleExecutable(override, readText) : override;
    if (!exists(target)) {
      throw new OverleafAdapterError(
        'browser_unavailable',
        `OLCLI_BROWSER points to "${override}", but "${target}" does not exist. Use existing olcli authorization or cookie import instead.`,
      );
    }
    return { path: target, name: basename(target).replace(/\.exe$/i, '') };
  }

  if (platform === 'darwin') {
    for (const dir of ['/Applications', join(home, 'Applications')]) {
      for (const app of MAC_APPS) {
        const bundle = join(dir, `${app}.app`);
        if (!exists(bundle)) continue;
        const bin = appBundleExecutable(bundle, readText);
        if (exists(bin)) return { path: bin, name: app };
      }
    }
  } else if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(
      (r): r is string => Boolean(r),
    );
    for (const [relative, name] of WINDOWS_BINARIES) {
      for (const root of roots) {
        const bin = `${root.replace(/\\+$/, '')}\\${relative}`;
        if (exists(bin)) return { path: bin, name };
      }
    }
  } else {
    const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
    for (const binary of LINUX_BINARIES) {
      for (const dir of dirs) {
        const bin = join(dir, binary);
        if (exists(bin)) return { path: bin, name: binary };
      }
    }
  }

  throw new OverleafAdapterError(
    'browser_unavailable',
    'No Chrome, Edge, Chromium, or Brave installation was found on this machine. Reuse an existing olcli authorization or import a session cookie instead.',
  );
}

function cookieDomainMatches(cookieDomain: string, host: string): boolean {
  const domain = cookieDomain.replace(/^\./, '').toLowerCase();
  const target = host.replace(/^\[|\]$/g, '').toLowerCase();
  return target === domain || target.endsWith(`.${domain}`);
}

export function pickOverleafSessionCookie(
  cookies: OverleafBrowserCookie[],
  instanceUrl: string,
  preferredName: string = DEFAULT_OVERLEAF_COOKIE_NAME,
): { name: string; value: string } | undefined {
  const host = new URL(instanceUrl).hostname;
  const candidateNames = [
    preferredName,
    ...KNOWN_OVERLEAF_COOKIE_NAMES.filter((name) => name !== preferredName),
  ];
  for (const name of candidateNames) {
    const match = cookies.find(
      (cookie) => cookie.name === name && cookie.value && cookieDomainMatches(cookie.domain, host),
    );
    if (match) {
      return { name: match.name, value: match.value };
    }
  }
  return undefined;
}

export function buildIsolatedBrowserArgs(profileDir: string, loginUrl: string): string[] {
  return [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--use-mock-keychain',
    '--password-store=basic',
    '--new-window',
    loginUrl,
  ];
}

function requireGlobalWebSocket(): typeof WebSocket {
  if (typeof globalThis.WebSocket !== 'function') {
    throw new OverleafAdapterError(
      'runtime_incompatible',
      'Browser sign-in requires a runtime with global WebSocket (Node >= 22 or Bun).',
    );
  }
  return globalThis.WebSocket;
}

export async function connectCdpWebSocket(endpoint: string): Promise<OverleafCdpTransport> {
  const Ws = requireGlobalWebSocket();
  const socket = new Ws(endpoint);
  let nextId = 1;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();

  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener(
      'error',
      () =>
        reject(
          new OverleafAdapterError(
            'browser_unavailable',
            `Could not connect to browser DevTools endpoint ${endpoint}.`,
          ),
        ),
      { once: true },
    );
  });

  const failAll = (error: Error) => {
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  };

  socket.addEventListener('message', (event) => {
    let parsed: { id?: unknown; error?: { message?: string }; result?: unknown };
    try {
      parsed = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (typeof parsed.id !== 'number') return;
    const waiter = pending.get(parsed.id);
    if (!waiter) return;
    pending.delete(parsed.id);
    if (parsed.error) {
      waiter.reject(
        new OverleafAdapterError(
          'unknown',
          `Browser DevTools protocol error: ${parsed.error.message ?? 'unknown'}`,
        ),
      );
    } else {
      waiter.resolve(parsed.result);
    }
  });

  socket.addEventListener('close', () => {
    failAll(new OverleafAdapterError('login_cancelled', 'Browser closed the DevTools connection.'));
  });

  return {
    send(method, params = {}, sessionId) {
      if (socket.readyState !== socket.OPEN) {
        return Promise.reject(
          new OverleafAdapterError('login_cancelled', 'Browser closed the DevTools connection.'),
        );
      }
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
        socket.send(JSON.stringify(payload));
      });
    },
    close() {
      try {
        socket.close();
      } catch {
        // already closed
      }
    },
  };
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function guardedBrowserCall<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  timeoutMs: number,
  what: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(new OverleafAdapterError('login_cancelled', 'Overleaf login was cancelled.'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new OverleafAdapterError('login_cancelled', 'Overleaf login was cancelled.'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      reject(
        new OverleafAdapterError(
          'timeout',
          `Browser did not respond to ${what} within ${Math.round(timeoutMs / 1000)}s.`,
        ),
      );
    }, timeoutMs);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export function createChromiumLauncher(executable: string): OverleafStartBrowser {
  return async (profileDir, loginUrl, signal): Promise<OverleafRunningBrowser> => {
    requireGlobalWebSocket();
    const child = spawn(executable, buildIsolatedBrowserArgs(profileDir, loginUrl), {
      stdio: 'ignore',
      detached: false,
    });
    let exitedFlag = false;
    const exited = new Promise<void>((resolve) => {
      child.once('exit', () => {
        exitedFlag = true;
        resolve();
      });
      child.once('error', () => {
        exitedFlag = true;
        resolve();
      });
    });

    const killChild = async () => {
      if (exitedFlag) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      await Promise.race([exited, sleepWithAbort(3000)]);
      if (!exitedFlag) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        await Promise.race([exited, sleepWithAbort(2000)]);
      }
    };

    try {
      const portFile = join(profileDir, 'DevToolsActivePort');
      const deadline = Date.now() + 30_000;
      let endpoint: string | undefined;
      while (!endpoint) {
        if (signal.aborted) {
          throw new OverleafAdapterError('login_cancelled', 'Overleaf login was cancelled.');
        }
        if (exitedFlag) {
          throw new OverleafAdapterError(
            'browser_unavailable',
            `Browser (${basename(executable)}) exited before opening its DevTools endpoint.`,
          );
        }
        if (Date.now() > deadline) {
          throw new OverleafAdapterError(
            'timeout',
            'Browser did not open its DevTools port within 30 seconds.',
          );
        }
        const lines = existsSync(portFile) ? readFileSync(portFile, 'utf8').split('\n') : [];
        const port = lines[0]?.trim() ?? '';
        const wsPath = lines[1]?.trim() ?? '';
        if (/^\d+$/.test(port) && wsPath.startsWith('/')) {
          endpoint = `ws://127.0.0.1:${port}${wsPath}`;
        } else {
          await sleepWithAbort(100, signal);
        }
      }
      const cdp = await connectCdpWebSocket(endpoint);
      return {
        cdp,
        exited,
        async stop() {
          if (!exitedFlag) {
            await Promise.race([
              cdp.send('Browser.close').catch(() => undefined),
              sleepWithAbort(2000),
            ]);
            await Promise.race([exited, sleepWithAbort(3000)]);
          }
          cdp.close();
          await killChild();
        },
      };
    } catch (err) {
      await killChild();
      throw err;
    }
  };
}

export function removeTemporaryProfile(profileDir: string): void {
  try {
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // Best-effort cleanup
  }
}

export interface RunIsolatedBrowserLoginParams {
  instanceUrl: string;
  cookieName?: string;
  startBrowser: OverleafStartBrowser;
  validate: (cookie: { name: string; value: string }) => Promise<boolean>;
  signal?: AbortSignal;
  timeoutMs?: number;
  pollMs?: number;
  recheckMs?: number;
  tmpRoot?: string;
  onProfileCreated?: (profileDir: string) => void;
}

/**
 * Opens `<instanceUrl>/login` in a fresh, isolated temporary browser profile
 * and watches ONLY cookies scoped to `<instanceUrl>/` via CDP until `validate`
 * accepts the session cookie.
 *
 * Always closes the browser and removes the temporary profile on success,
 * cancellation, timeout, or error.
 */
export async function runIsolatedBrowserLogin(
  params: RunIsolatedBrowserLoginParams,
): Promise<{ name: string; value: string }> {
  const timeoutMs = params.timeoutMs ?? BROWSER_LOGIN_DEFAULT_TIMEOUT_MS;
  const pollMs = params.pollMs ?? BROWSER_LOGIN_DEFAULT_POLL_MS;
  const recheckMs = params.recheckMs ?? BROWSER_LOGIN_DEFAULT_RECHECK_MS;
  const cookieName = params.cookieName || DEFAULT_OVERLEAF_COOKIE_NAME;
  const base = params.instanceUrl.replace(/\/+$/, '');

  const profileDir = mkdtempSync(join(params.tmpRoot ?? tmpdir(), 'muho-olcli-browser-'));
  try {
    chmodSync(profileDir, 0o700);
  } catch {
    // Ignore on platforms where chmod is unsupported
  }
  params.onProfileCreated?.(profileDir);

  const localAbort = new AbortController();
  const combinedSignal = params.signal
    ? AbortSignal.any([params.signal, localAbort.signal])
    : localAbort.signal;

  let browser: OverleafRunningBrowser | undefined;
  let closedByUser = false;

  try {
    if (combinedSignal.aborted) {
      throw new OverleafAdapterError('login_cancelled', 'Overleaf login was cancelled.');
    }
    browser = await params.startBrowser(profileDir, `${base}/login`, combinedSignal);
    void browser.exited.then(() => {
      closedByUser = true;
      localAbort.abort();
    });

    const cdp = browser.cdp;
    const call = (method: string, args?: Record<string, unknown>, sessionId?: string) =>
      guardedBrowserCall(cdp.send(method, args, sessionId), combinedSignal, 15_000, method);

    const attachPage = async (): Promise<string | undefined> => {
      const result = (await call('Target.getTargets')) as {
        targetInfos?: Array<{ type?: string; targetId?: string }>;
      };
      const page = result?.targetInfos?.find((t) => t.type === 'page' && t.targetId);
      if (!page?.targetId) return undefined;
      const attached = (await call('Target.attachToTarget', {
        targetId: page.targetId,
        flatten: true,
      })) as { sessionId?: string };
      return attached?.sessionId;
    };

    let sessionId = await attachPage();
    if (!sessionId) {
      throw new OverleafAdapterError(
        'browser_unavailable',
        'Browser did not open a sign-in page target.',
      );
    }

    const deadline = Date.now() + timeoutMs;
    let lastCheckedValue: string | undefined;
    let lastCheckedAt = 0;

    while (Date.now() < deadline) {
      if (combinedSignal.aborted) break;

      let cookies: OverleafBrowserCookie[] = [];
      try {
        const res = (await call('Network.getCookies', { urls: [`${base}/`] }, sessionId)) as {
          cookies?: OverleafBrowserCookie[];
        };
        cookies = res?.cookies ?? [];
      } catch {
        if (combinedSignal.aborted) break;
        sessionId = await attachPage().catch(() => undefined);
        if (combinedSignal.aborted) break;
        if (!sessionId) {
          throw new OverleafAdapterError(
            'login_cancelled',
            'Browser window was closed before Overleaf sign-in completed.',
          );
        }
        continue;
      }

      const candidate = pickOverleafSessionCookie(cookies, base, cookieName);
      if (
        candidate &&
        (candidate.value !== lastCheckedValue || Date.now() - lastCheckedAt >= recheckMs)
      ) {
        lastCheckedValue = candidate.value;
        lastCheckedAt = Date.now();
        let valid = false;
        try {
          valid = await guardedBrowserCall(
            params.validate(candidate),
            combinedSignal,
            60_000,
            'session validation',
          );
        } catch (err) {
          if (err instanceof OverleafAdapterError && err.code === 'login_cancelled') {
            throw err;
          }
          valid = false;
        }
        if (valid) {
          return candidate;
        }
      }

      await sleepWithAbort(pollMs, combinedSignal);
    }

    if (params.signal?.aborted) {
      throw new OverleafAdapterError('login_cancelled', 'Overleaf login was cancelled.');
    }
    if (closedByUser) {
      throw new OverleafAdapterError(
        'login_cancelled',
        'Browser window was closed before Overleaf sign-in completed.',
      );
    }
    throw new OverleafAdapterError(
      'timeout',
      `Overleaf browser sign-in timed out after ${Math.round(timeoutMs / 1000)}s.`,
    );
  } finally {
    if (browser) {
      await browser.stop().catch(() => undefined);
    }
    removeTemporaryProfile(profileDir);
  }
}
