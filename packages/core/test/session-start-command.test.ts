import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeGatedCodexHooks } from '../src/harnesses/codex-assets.ts';
import {
  mergeGatedAgyHooks,
  mergeGatedClaudeHooks,
  mergeGatedKimiHooks,
} from '../src/harnesses/harness-assets.ts';
import { wrapArgvWithShellProfile } from '../src/harnesses/index.ts';
import { windowsHookCommand } from '../src/system/windows.ts';

function decodeWindowsHook(command: string) {
  expect(command).toStartWith('powershell.exe -NoProfile -NonInteractive -EncodedCommand ');
  return Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le');
}

test('Windows SessionStart scopes client identity and process checks to managed native hooks', () => {
  const kimi = Bun.TOML.parse(mergeGatedKimiHooks(null, true)) as {
    hooks: Array<{ event: string; command: string }>;
  };
  const commands = {
    codex: mergeGatedCodexHooks(null, true).hooks!.SessionStart[0].hooks[0].command,
    claude: mergeGatedClaudeHooks(null, true).hooks!.SessionStart[0].hooks[0].command,
    kimi: kimi.hooks.find((hook) => hook.event === 'SessionStart')!.command,
    agy: mergeGatedAgyHooks(null, true).muho.SessionStart![0].command,
  };
  for (const [client, command] of Object.entries(commands)) {
    const script = decodeWindowsHook(command);
    expect(script).toStartWith('if (!$env:MUHO_NODE_TOKEN -or !$env:MUHO_BIN_DIR)');
    expect(script).toContain(`$env:MUHO_HOOK_CLIENT = '${client}'`);
    expect(script).toContain('[Console]::In.ReadToEnd() | & $cli _hook session-start');
    expect(script.includes('Get-CimInstance')).toBe(client !== 'agy');
  }
  expect(decodeWindowsHook(commands.agy)).toContain("Write-Output '{}'; exit 0");
  expect(decodeWindowsHook(windowsHookCommand('session-start'))).not.toContain('MUHO_HOOK_CLIENT');
  expect(windowsHookCommand('pre-tool-use', false, 'claude')).toBe(
    windowsHookCommand('pre-tool-use'),
  );
});

const powershell = Bun.which('powershell.exe') ?? Bun.which('pwsh');
test.skipIf(!powershell)(
  'PowerShell only suppresses confirmed nested CLI ancestry',
  () => {
    const checks = decodeWindowsHook(windowsHookCommand('session-start', false, 'kimi')).split(
      '$OutputEncoding',
    )[0];
    const script = `
function Get-CimInstance {
  param($ClassName, $Filter, $Property, $ErrorAction)
  $name = ($env:TEST_TREE -split ',')[$script:index]
  if (!$name) { throw 'unavailable' }
  $script:index++
  $created = if ($name -eq $env:TEST_REUSED) { 101 } else { 100 - $script:index }
  [pscustomobject]@{ Name=$name; ParentProcessId=$script:index; CreationDate=$created }
}
$script:index = 0
${checks}
Write-Output $env:MUHO_HOOK_CLIENT`;
    function report(tree: string, reused = '') {
      const result = Bun.spawnSync(
        [
          powershell!,
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          Buffer.from(script, 'utf16le').toString('base64'),
        ],
        {
          env: {
            ...process.env,
            MUHO_NODE_TOKEN: 'mock',
            MUHO_BIN_DIR: 'mock',
            TEST_TREE: 'powershell.exe,cmd.exe,' + tree,
            TEST_REUSED: reused,
          },
        },
      );
      expect(result.exitCode).toBe(0);
      return result.stdout.toString().trim();
    }
    expect(report('kimi-code.exe,node.exe,terminal.exe')).toBe('kimi');
    expect(report('kimi.exe,cmd.exe,kimi.exe')).toBe('');
    expect(report('kimi-code.exe,sh.exe,claude.exe')).toBe('');
    expect(report('kimi.exe,cmd.exe,claude.exe', 'claude.exe')).toBe('kimi');
    expect(report('kimi.exe')).toBe('kimi');
  },
  20000,
);

describe.skipIf(process.platform === 'win32')('POSIX native SessionStart hooks', () => {
  let home: string;
  const payload = '{"session_id":"test","source":"resume"}\n';
  const managedPid = '9000001';

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'muho-session-hook-'));
    writeFileSync(
      join(home, 'muho'),
      `#!/bin/sh
echo "$@ \${MUHO_HOOK_CLIENT-unset}"
cat
if [ "$2" = pre-tool-use ]; then exit 4; fi
`,
      { mode: 0o700 },
    );
    // Supply only the metadata requested for each parent. The first PID
    // belongs to the actual shell running the hook and varies between runs.
    writeFileSync(
      join(home, 'ps'),
      `#!/bin/sh
[ "$*" = "-p $2 -o ppid= -o comm=" ] || exit 1
case "$2" in
  9000001) echo "  1 $LAUNCHER" ;;
  9000002) echo "  9000001 /opt/node" ;;
  9000003) echo "  9000002 /opt/tools/$PRIMARY" ;;
  9000004) echo "  9000003 /bin/bash" ;;
  9000005) echo "  9000004 /opt/another/claude" ;;
  *) [ -n "$FIRST_ROW" ] || exit 1
     echo "$FIRST_ROW" ;;
esac
`,
      { mode: 0o700 },
    );
  });

  afterAll(() => rmSync(home, { recursive: true, force: true }));

  function run(command: string, extra: Record<string, string> = {}, exitCode = 0) {
    const result = Bun.spawnSync(['/bin/sh', '-c', command], {
      stdin: Buffer.from(payload),
      env: {
        HOME: home,
        PATH: `${home}:/usr/bin:/bin`,
        MUHO_NODE_TOKEN: 'mock',
        MUHO_HARNESS_PID: managedPid,
        LAUNCHER: '/bin/sh',
        ...extra,
      },
    });
    expect(result.stderr.toString()).toBe('');
    expect(result.exitCode).toBe(exitCode);
    return result.stdout.toString();
  }

  test('the profile wrapper exports the exec PID over an inherited value', () => {
    const wrapped = wrapArgvWithShellProfile(['/bin/sh', '-c', 'test "$MUHO_HARNESS_PID" = "$$"'], {
      preferredShell: '/bin/bash',
    });
    const proc = Bun.spawnSync(wrapped, {
      env: { HOME: home, PATH: '/usr/bin:/bin', MUHO_HARNESS_PID: managedPid },
    });
    expect(proc.exitCode).toBe(0);
  });

  test('AGY tags shared-service starts even with a different parent and preserves its idle response', () => {
    const command = mergeGatedAgyHooks().muho.SessionStart![0].command;
    expect(run(command, { FIRST_ROW: '1 service', MUHO_HOOK_CLIENT: 'codex' })).toBe(
      `_hook session-start agy\n${payload}`,
    );
    expect(run(command, { MUHO_NODE_TOKEN: '' })).toBe('{}');
  });

  const kimi = Bun.TOML.parse(mergeGatedKimiHooks()) as {
    hooks: Array<{ event: string; command: string }>;
  };
  const codex = mergeGatedCodexHooks().hooks!;
  const claude = mergeGatedClaudeHooks().hooks!;
  for (const [client, command] of Object.entries({
    codex: (event: string) => codex[event][0].hooks[0].command,
    claude: (event: string) => claude[event][0].hooks[0].command,
    'kimi-code': (event: string) => kimi.hooks.find((hook) => hook.event === event)!.command,
  })) {
    const start = command('SessionStart');
    const guard = command('PreToolUse');
    const forwarded = `_hook session-start ${client === 'kimi-code' ? 'kimi' : client}\n${payload}`;
    const nested = { FIRST_ROW: '9000005 /bin/sh', PRIMARY: client };

    test(`${client} accepts the primary behind shell and npm wrappers and preserves stdin`, () => {
      expect(run(start, { FIRST_ROW: '9000001 /bin/sh', LAUNCHER: client })).toBe(forwarded);
      expect(run(start, { FIRST_ROW: '9000003 /bin/zsh', PRIMARY: client })).toBe(forwarded);
      expect(run(start, { FIRST_ROW: `9000001 /opt/${client}`, LAUNCHER: '/bin/node' })).toBe(
        forwarded,
      );
    });

    test(`${client} skips nested CLIs and detached teammates while enforcing PreToolUse`, () => {
      expect(run(start, nested)).toBe('');
      expect(run(start, { FIRST_ROW: `9000001 /opt/${client}`, LAUNCHER: client })).toBe('');
      expect(run(start, { FIRST_ROW: `1 /opt/${client}` })).toBe('');
      expect(run(guard, nested, 2)).toBe(`_hook pre-tool-use unset\n${payload}`);
    });

    test(`${client} tolerates legacy launches and unavailable ps and requires a token`, () => {
      expect(run(start, { ...nested, MUHO_HARNESS_PID: '' })).toBe(forwarded);
      expect(run(start, { ...nested, MUHO_HARNESS_PID: 'bad' })).toBe(forwarded);
      expect(run(start, { MUHO_HOOK_CLIENT: 'mcode' })).toBe(forwarded);
      expect(run(start, { MUHO_NODE_TOKEN: '' })).toBe('');
    });
  }
});
