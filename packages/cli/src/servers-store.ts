import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  normalizeServersConfig,
  parseServersYaml,
  type ServerProfile,
  type ServersConfig,
  stringifyServersYaml,
} from '@muho/shared';

export interface ActiveTunnelEntry {
  server_id: string;
  pid: number;
  local_port: number;
  remote_port: number;
  ssh_host: string;
  started_at: number;
}

interface ServerCredentialsFile {
  version: 1;
  credentials: Record<string, string>;
}

function writeAtomicPrivate(path: string, content: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  try {
    writeFileSync(tmp, content, { mode, flag: 'wx' });
    chmodSync(tmp, mode);
    renameSync(tmp, path);
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

export function serversYamlPath(muhoHome: string): string {
  return join(muhoHome, 'servers.yaml');
}

export function serverCredentialsPath(muhoHome: string): string {
  return join(muhoHome, 'server-credentials.json');
}

export function tunnelsJsonPath(muhoHome: string): string {
  return join(muhoHome, 'tunnels.json');
}

export function loadServersConfig(muhoHome: string): ServersConfig {
  const p = serversYamlPath(muhoHome);
  if (!existsSync(p)) {
    return normalizeServersConfig();
  }
  try {
    return parseServersYaml(readFileSync(p, 'utf8'));
  } catch {
    return normalizeServersConfig();
  }
}

/**
 * Strict loader used before mutating `servers.yaml` so a syntax/IO error never silently overwrites
 * existing remote Server profiles with defaults (LESSONS_LEARNED.md §5 / STRIDE M-14).
 */
export function loadServersConfigStrict(muhoHome: string): ServersConfig {
  const p = serversYamlPath(muhoHome);
  if (!existsSync(p)) {
    return normalizeServersConfig();
  }
  const raw = readFileSync(p, 'utf8');
  try {
    return parseServersYaml(raw);
  } catch (err) {
    throw new Error(
      `Refusing to overwrite corrupted ${p}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function saveServersConfig(muhoHome: string, config: ServersConfig): ServersConfig {
  const normalized = normalizeServersConfig(config);
  writeAtomicPrivate(serversYamlPath(muhoHome), stringifyServersYaml(normalized), 0o600);
  return normalized;
}

function loadServerCredentialsStrict(muhoHome: string): Record<string, string> {
  const p = serverCredentialsPath(muhoHome);
  if (!existsSync(p)) return {};
  const raw = readFileSync(p, 'utf8');
  let parsed: Partial<ServerCredentialsFile>;
  try {
    parsed = JSON.parse(raw) as Partial<ServerCredentialsFile>;
  } catch (err) {
    throw new Error(
      `Refusing to overwrite corrupted ${p}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!parsed || typeof parsed.credentials !== 'object' || parsed.credentials === null) {
    throw new Error(`Refusing to overwrite invalid credentials format in ${p}`);
  }
  return { ...parsed.credentials };
}

export function loadServerCredentials(muhoHome: string): Record<string, string> {
  try {
    return loadServerCredentialsStrict(muhoHome);
  } catch {
    return {};
  }
}

export function saveServerCredential(muhoHome: string, ref: string, token: string): void {
  const creds = loadServerCredentialsStrict(muhoHome);
  creds[ref] = token;
  const payload: ServerCredentialsFile = { version: 1, credentials: creds };
  writeAtomicPrivate(
    serverCredentialsPath(muhoHome),
    `${JSON.stringify(payload, null, 2)}\n`,
    0o600,
  );
}

export function deleteServerCredential(muhoHome: string, ref: string): void {
  const creds = loadServerCredentialsStrict(muhoHome);
  if (!(ref in creds)) return;
  delete creds[ref];
  const payload: ServerCredentialsFile = { version: 1, credentials: creds };
  writeAtomicPrivate(
    serverCredentialsPath(muhoHome),
    `${JSON.stringify(payload, null, 2)}\n`,
    0o600,
  );
}

export function getServerProfile(muhoHome: string, id: string): ServerProfile | null {
  const cfg = loadServersConfig(muhoHome);
  return cfg.servers.find((s) => s.id === id) ?? null;
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function findLiveTunnelForServer(
  muhoHome: string,
  serverId: string,
): ActiveTunnelEntry | null {
  const p = tunnelsJsonPath(muhoHome);
  if (!existsSync(p)) return null;
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as { tunnels?: ActiveTunnelEntry[] };
    const entries = Array.isArray(parsed.tunnels) ? parsed.tunnels : [];
    for (const entry of entries) {
      if (
        entry &&
        entry.server_id === serverId &&
        typeof entry.local_port === 'number' &&
        entry.local_port > 0 &&
        isProcessAlive(entry.pid)
      ) {
        return entry;
      }
    }
  } catch {
    // Ignore unreadable tunnels.json
  }
  return null;
}

/** Deterministic priority port in 47200..48199 matching Desktop LoopbackProxy / CLI reuse. */
export function deterministicPortForServer(serverId: string, base = 47200, span = 1000): number {
  let hash = 2166136261;
  for (let i = 0; i < serverId.length; i++) {
    hash ^= serverId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return base + (Math.abs(hash) % span);
}

/** Validates an SSH host target against option injection (`-o...`) and whitespace/control chars. */
export function validateSshHost(raw: string): string {
  const host = raw.trim();
  if (!host) throw new Error('SSH host cannot be empty');
  if (host.startsWith('-')) {
    throw new Error(`Invalid SSH host "${host}": cannot start with "-"`);
  }
  for (let i = 0; i < host.length; i += 1) {
    const code = host.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      throw new Error(`Invalid SSH host "${host}": whitespace or control characters are forbidden`);
    }
  }
  return host;
}

/** Safe POSIX single-quote shell escaping (prevents $(...), `...`, and $VAR expansion). */
export function posixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Private 0700 ControlPath under `$MUHO_HOME/ssh-control` (falling back to per-uid tmpdir if >85 bytes to reserve 17B OpenSSH mux suffix). */
export function privateSshControlPath(muhoHome: string, serverId: string): string {
  const digest = createHash('sha256').update(serverId).digest('hex').slice(0, 12);
  let dir = join(muhoHome, 'ssh-control');
  const candidate = join(dir, `${digest}.s`);
  // Reserve 17 bytes for OpenSSH ControlMaster temporary socket suffix under macOS 104B sun_path limit
  if (Buffer.byteLength(candidate, 'utf8') + 17 >= 103) {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';
    dir = join(tmpdir(), `muho-ssh-${uid}`);
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`SSH control directory "${dir}" is not a regular directory`);
  }
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
    throw new Error(`SSH control directory "${dir}" is not owned by current user`);
  }
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Best effort on non-POSIX filesystems
  }
  return join(dir, `${digest}.s`);
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function systemdQuote(value: string): string {
  if (/^[a-zA-Z0-9._/:=-]+$/.test(value)) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function renderServiceTemplate(options: {
  platform: NodeJS.Platform;
  muhoBin: string;
  muhoHome: string;
  host: string;
  port: number;
  publicUrl?: string;
}): { filename: string; defaultPath: string; content: string; instructions: string } {
  const args = [
    'serve',
    '--headless',
    '--host',
    options.host,
    '--port',
    String(options.port),
    ...(options.host === '0.0.0.0' ? ['--allow-insecure-bind'] : []),
    ...(options.publicUrl ? ['--public-url', options.publicUrl] : []),
  ];

  if (options.platform === 'win32') {
    const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
    const command = [
      `$env:MUHO_HOME = ${quote(options.muhoHome)}`,
      `& ${[options.muhoBin, ...args].map(quote).join(' ')}`,
      'exit $LASTEXITCODE',
    ].join('\r\n');
    const encoded = Buffer.from(command, 'utf16le').toString('base64');
    const filename = 'register-muho-server.ps1';
    const defaultPath = join(options.muhoHome, filename);
    return {
      filename,
      defaultPath,
      content: [
        "$ErrorActionPreference = 'Stop'",
        '$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name',
        `$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${encoded}'`,
        '$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user',
        '$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries',
        "Register-ScheduledTask -TaskName 'Muho Server' -Action $action -Trigger $trigger -User $user -Settings $settings",
        '',
      ].join('\r\n'),
      instructions: `Register for the current user in PowerShell: & ${quote(defaultPath)}`,
    };
  }

  if (options.platform === 'darwin') {
    const plistArgs = [options.muhoBin, ...args]
      .map((a) => `      <string>${xmlEscape(a)}</string>`)
      .join('\n');
    const escapedHome = xmlEscape(options.muhoHome);
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>dev.muho.server</string>
    <key>ProgramArguments</key>
    <array>
${plistArgs}
    </array>
    <key>EnvironmentVariables</key>
    <dict>
      <key>MUHO_HOME</key>
      <string>${escapedHome}</string>
      <key>MUHO_SUPERVISED</key>
      <string>1</string>
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>${escapedHome}/server.stdout.log</string>
    <key>StandardErrorPath</key>
    <string>${escapedHome}/server.stderr.log</string>
  </dict>
</plist>
`;
    return {
      filename: 'dev.muho.server.plist',
      defaultPath: join(
        process.env.HOME ?? '~',
        'Library',
        'LaunchAgents',
        'dev.muho.server.plist',
      ),
      content,
      instructions:
        'Load with: launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.muho.server.plist',
    };
  }

  const execStart = [options.muhoBin, ...args].map(systemdQuote).join(' ');
  const content = `[Unit]
Description=Muho Headless Server (ADR-0010)
After=network-online.target

[Service]
Type=simple
Environment=${systemdQuote(`MUHO_HOME=${options.muhoHome}`)}
Environment=MUHO_SUPERVISED=1
ExecStart=${execStart}
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
`;
  return {
    filename: 'muho-server.service',
    defaultPath: join(process.env.HOME ?? '~', '.config', 'systemd', 'user', 'muho-server.service'),
    content,
    instructions:
      'Enable with: systemctl --user daemon-reload && systemctl --user enable --now muho-server.service',
  };
}
