import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Git for Windows provides the POSIX utilities used by the Git probes. Avoid
// System32\bash.exe, which enters WSL with a different filesystem and PATH.
export function machineShell(machine: string): string {
  if (machine !== 'local' || process.platform !== 'win32') return '/bin/sh';
  const git = Bun.which('git.exe');
  const roots = [
    git && dirname(dirname(git)),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Git'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'Git'),
  ];
  for (const root of roots) {
    if (!root) continue;
    const shell = join(root, 'bin', 'bash.exe');
    if (existsSync(shell)) return shell;
  }
  throw new Error('Install Git for Windows with Git Bash to use this operation.');
}

// Native programs receive the original argv. npm also ships extensionless
// shims, which Bash can execute without embedding prompts in a cmd.exe line.
export function windowsHarnessArgv(argv: string[], path: string): string[] {
  const [name, ...args] = argv;
  if (!name) return [];
  const exe = Bun.which(name.endsWith('.exe') ? name : name + '.exe', { PATH: path });
  if (exe) return [exe, ...args];
  return [machineShell('local'), '-c', 'export MSYS2_ARG_CONV_EXCL="*"; exec "$@"', '--', ...argv];
}

export function windowsCliShim(executable: string, entry?: string): string {
  const command = [executable, ...(entry ? [entry] : [])]
    .map((arg) => '"' + arg.replaceAll('%', '%%') + '"')
    .join(' ');
  // cmd reads batch files using its active code page. Select UTF-8 before
  // reading a line that contains a non-ASCII installation or source path.
  const utf8 = /[^\x00-\x7f]/.test(command) ? 'chcp 65001 >nul\r\n' : '';
  return '@echo off\r\nsetlocal DisableDelayedExpansion\r\n' + utf8 + command + ' %*\r\n';
}

// The same hook can be started by cmd, PowerShell, or Git Bash. Pass only a
// constant script as UTF-16LE so the parent shell cannot expand its variables.
export function windowsHookCommand(kind: 'session-start' | 'pre-tool-use', agy = false): string {
  const idle = agy ? "Write-Output '{}'; exit 0" : 'exit 0';
  const script = [
    'if (!$env:MUHO_NODE_TOKEN -or !$env:MUHO_BIN_DIR) { ' + idle + ' }',
    '$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    "$cli = Join-Path $env:MUHO_BIN_DIR 'muho.cmd'",
    '[Console]::In.ReadToEnd() | & $cli _hook ' + kind,
    'if ($LASTEXITCODE -eq 4) { exit 2 }',
    'exit $LASTEXITCODE',
  ].join('\n');
  return (
    'powershell.exe -NoProfile -NonInteractive -EncodedCommand ' +
    Buffer.from(script, 'utf16le').toString('base64')
  );
}
