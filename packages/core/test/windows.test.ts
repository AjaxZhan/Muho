import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { renderServiceTemplate } from '../../cli/src/servers-store.ts';
import { confirmWindowsCodexSend } from '../src/comm/windows-codex.ts';
import { normalizeExternalFilePath, normalizeRelativeSubpath } from '../src/files/mission-files.ts';
import { evaluatePreToolUseCommand, mergeGatedCodexHooks } from '../src/harnesses/codex-assets.ts';
import { parseWindowsListeningOutput } from '../src/ports/port-tunnel.ts';
import { isPlainInteractiveShellArgv } from '../src/reconciler.ts';
import { SystemNotificationService } from '../src/system/notification-service.ts';
import { getPlatformTarget, MuhoUpdateService } from '../src/system/update-service.ts';
import { machineShell, windowsCliShim, windowsHookCommand } from '../src/system/windows.ts';

test('Codex recovery rejects transcript echoes, edits, uncertain receipts and changed targets', async () => {
  const text = '[muho_batch id=SAB-42]\n检查文件';
  const receipt = { started: false, status: 'idle', turn: 1 } as const;
  const keys: string[][] = [];
  const hc = Object.assign(new MockHcClient(), {
    terminalKeys: async (_address: string, names: string[]) => { keys.push(names); },
  });
  const term = await hc.terminalRun({ cwd: 'C:\\test' });
  term.turn = 1;
  term.status = { app: 'codex', state: 'idle' };
  const original = structuredClone(term);
  const draft = `» ${text}\n? for shortcuts`;
  for (const screen of [
    '', `› ${text}\n› `, `› ${text} changed`, `› ${text}\nApprove? [y/n]`,
    '› [Pasted Content 2000 chars]', '› [muho_batch id=SAB-42]', '› other',
  ]) {
    hc.setScreen(term.address, screen);
    expect(await confirmWindowsCodexSend(hc, original, text, receipt, () => true)).toBe(receipt);
  }
  hc.setScreen(term.address, draft);
  for (const started of [null, true]) {
    await confirmWindowsCodexSend(hc, original, text, { ...receipt, started }, () => true);
  }
  await confirmWindowsCodexSend(hc, original, text, receipt, () => false);
  for (const state of ['working', 'blocked', 'done'] as const) {
    term.status = { app: 'codex', state };
    await confirmWindowsCodexSend(hc, original, text, receipt, () => true);
  }
  term.status = original.status;
  term.turn++;
  await confirmWindowsCodexSend(hc, original, text, receipt, () => true);
  term.turn--;
  let reads = 0;
  hc.terminalRead = async () => ++reads === 1 ? draft : '› user typing';
  await confirmWindowsCodexSend(hc, original, text, receipt, () => true);
  expect(reads).toBe(2);
  expect(keys).toEqual([]);
});

test('Windows native desktop owns sound, standalone respects mute and headless skips local audio', async () => {
  const muhoHome = mkdtempSync(join(tmpdir(), 'muho-notifications-'));
  try {
    let connected = false;
    const desktop: string[] = [];
    const local: string[] = [];
    const service = new SystemNotificationService({
      muhoHome, platform: 'win32',
      sender: async ({ sound }) => { local.push(sound); },
      desktopDispatcher: {
        hasClients: () => connected,
        dispatch: ({ sound }) => { desktop.push(sound); return true; },
      },
    });
    expect(service.provider).toBe('windows_sound');
    expect((await service.sendTestNotification()).delivered).toBe(true);
    service.updateConfig({ sound: '' });
    expect((await service.sendTestNotification()).skippedReason).toBe('muted');
    connected = true;
    expect(service.provider).toBe('desktop_native');
    await service.sendTestNotification();
    service.updateConfig({ sound: 'Ping' });
    await service.sendTestNotification();
    expect(desktop).toEqual(['', 'Ping']);
    expect(local).toEqual(['Glass']);
    const headless = new SystemNotificationService({ muhoHome, platform: 'win32', disableOsFallback: true });
    expect((await headless.sendTestNotification()).skippedReason).toBe('unsupported_platform');
    expect(new SystemNotificationService({ muhoHome, platform: 'win32' }).provider).toBe('windows_sound');
  } finally {
    rmSync(muhoHome, { recursive: true, force: true });
  }
});

test('Windows paths keep drive letters outside relative file scopes', () => {
  const path = 'D:\\My Projects\\测试.md';
  expect(normalizeExternalFilePath(path)).toBe(path);
  expect(() => normalizeRelativeSubpath(path)).toThrow();
  expect(() => normalizeRelativeSubpath('C:secret')).toThrow();
  expect(() => normalizeRelativeSubpath('dir\\..\\secret')).toThrow();
  expect(normalizeRelativeSubpath('src\\main.rs')).toBe('src/main.rs');
  expect(machineShell('remote')).toBe('/bin/sh');
  expect(windowsCliShim('D:\\User Data\\100%\\muho.exe')).toContain(
    '"D:\\User Data\\100%%\\muho.exe" %*',
  );
});

test('Windows shell fallback and hooks protect the same managed terminals', () => {
  expect(isPlainInteractiveShellArgv(['C:\\Windows\\PowerShell.EXE', '-NoLogo'])).toBe(true);
  expect(isPlainInteractiveShellArgv(['pwsh.exe', '-Command', 'echo hi'])).toBe(false);
  expect(evaluatePreToolUseCommand('C:\\tools\\HC.exe send tab msg').allowed).toBe(false);
  expect(evaluatePreToolUseCommand('herdr-core.exe kill tab').allowed).toBe(false);
  expect(evaluatePreToolUseCommand('& "C:\\Program Files\\hc.exe" kill tab').allowed).toBe(false);
  const hooks = mergeGatedCodexHooks(null, true);
  expect(hooks.hooks?.SessionStart?.[0]?.hooks[0]?.command).toStartWith('powershell.exe ');
  expect(mergeGatedCodexHooks(JSON.stringify(hooks), true)).toEqual(hooks);
  expect(mergeGatedCodexHooks(null).hooks?.SessionStart?.[0]?.hooks[0]?.command).toContain(
    'command -v muho',
  );
});

test.skipIf(process.platform !== 'win32')('Git Bash and PowerShell preserve Windows paths, hook input and block status', () => {
  const dir = mkdtempSync(join(tmpdir(), 'Muho 工作区 '));
  try {
    const result = Bun.spawnSync([machineShell('local'), '-c', 'cd "$1" && git --version', '--', dir]);
    expect(result.exitCode).toBe(0);
    const entry = join(dir, 'hook.ts');
    writeFileSync(entry, 'console.log((await Bun.stdin.text()).trim()); process.exit(4);');
    writeFileSync(join(dir, 'muho.cmd'), windowsCliShim(process.execPath, entry));
    const command = windowsHookCommand('pre-tool-use').split(' ');
    const input = JSON.stringify({ command: 'echo 你好 & echo "%PATH%"' });
    const hook = Bun.spawnSync(command, {
      stdin: Buffer.from(input),
      env: { ...process.env, MUHO_NODE_TOKEN: 'test', MUHO_BIN_DIR: dir },
    });
    expect(hook.stdout.toString().trim()).toBe(input);
    expect(hook.exitCode).toBe(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);

test('Windows logon task keeps quoted paths and arguments intact', () => {
  const template = renderServiceTemplate({
    platform: 'win32',
    muhoBin: "C:\\O'Neil\\muho.exe",
    muhoHome: 'C:\\用户 数据',
    host: '127.0.0.1',
    port: 3721,
  });
  const encoded = /-EncodedCommand ([\w+/=]+)/.exec(template.content)?.[1];
  const script = Buffer.from(encoded ?? '', 'base64').toString('utf16le');
  expect(script).toContain("'C:\\O''Neil\\muho.exe' 'serve' '--headless'");
  expect(script).toContain("'C:\\用户 数据'");
});

test('netstat lists only loopback-reachable listeners, grouped by port', () => {
  const ports = parseWindowsListeningOutput(
    [
      ' TCP  0.0.0.0:8080  0.0.0.0:0  LISTENING  12',
      ' TCP  [::1]:8080    [::]:0     LISTENING  12',
      ' TCP  127.0.0.1:3721 0.0.0.0:0 LISTENING  13',
      ' TCP  10.0.0.1:80 0.0.0.0:0 LISTENING 14',
      ' TCP  127.0.0.1:123 127.0.0.1:443 ESTABLISHED 15',
    ].join('\r\n'),
    new Set([3721]),
  );
  expect(ports).toHaveLength(1);
  expect(ports[0]).toMatchObject({ port: 8080, pid: 12, addresses: ['0.0.0.0', '::1'] });
});

test('Windows updates verify NSIS before handoff and never overwrite running executables', async () => {
  const home = mkdtempSync(join(tmpdir(), 'muho 用户 '));
  const desktop = join(home, 'muho-desktop.exe');
  const installer = 'muho-desktop-1.3.0-windows-x64-setup.exe';
  const standalone = 'muho-1.3.0-windows-x64.zip';
  const sha = createHash('sha256').update('installer').digest('hex');
  let checksum = '0'.repeat(64);
  const fetchFn = (async (url: string) => {
    if (url.endsWith(installer)) return new Response('installer');
    if (url.endsWith('SHA256SUMS.txt')) return new Response(checksum + '  ' + installer);
    return Response.json({
      tag_name: 'v1.3.0',
      assets: [standalone, installer, 'SHA256SUMS.txt'].map((name) => ({
        name,
        browser_download_url: 'https://example.test/' + name,
      })),
    });
  }) as typeof fetch;
  const options = {
    muhoHome: home,
    currentVersion: '1.0.0',
    platform: 'win32',
    arch: 'x64',
    fetchFn,
  };
  try {
    expect(getPlatformTarget('win32', 'x64')).toBe('windows-x64');
    writeFileSync(desktop, 'existing');
    const updater = new MuhoUpdateService({
      ...options,
      runtimeMode: 'desktop_sidecar',
      desktopAppPath: desktop,
    });
    const available = await updater.checkForUpdates({ force: true });
    expect(available.release?.asset?.name).toBe(installer);
    const staged = join(home, 'updates', 'staging', 'windows', 'setup.exe');
    await expect(updater.startApplyUpdate({ waitForCompletion: true })).rejects.toThrow('SHA-256');
    expect(existsSync(staged)).toBe(false);
    checksum = sha;
    const ready = await updater.startApplyUpdate({ waitForCompletion: true });
    expect(ready.phase).toBe('ready_to_restart');
    expect(ready.installerSha256).toBe(sha);
    expect(readFileSync(staged, 'utf8')).toBe('installer');
    expect(readFileSync(desktop, 'utf8')).toBe('existing');
    const cli = new MuhoUpdateService({ ...options, runtimeMode: 'standalone_binary' });
    const status = await cli.checkForUpdates({ force: true });
    expect(status.release?.asset?.name).toBe(standalone);
    expect(status.canSelfUpdate).toBe(false);
    await expect(cli.startApplyUpdate()).rejects.toThrow('ZIP');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
