import type { HcClient } from '@muho/hc-client';
import { z } from 'zod';
import { wrapArgvWithShellProfile } from '../harnesses/index.ts';
import { machineShell } from '../system/windows.ts';
import { connection, MemoryError } from './openviking-client.ts';

// Only these literal installer targets may cross the machine.exec boundary.
const targets = {
  cli: 'cli',
  server: 'server',
  codex: 'codex',
  claude: 'claude',
  agy: 'antigravity',
  opencode: 'opencode',
  kimi: 'kimicode',
  pi: 'pi',
  mcode: 'mcode',
} as const;

const machine = z.string().min(1).max(256);
const operation = z.discriminatedUnion('action', [
  z.object({ action: z.literal('inspect'), machine }).strict(),
  z
    .object({
      action: z.literal('install'),
      machine,
      includeCli: z.boolean().optional(),
      withDependencies: z.boolean().optional(),
      target: z.enum([
        'cli',
        'server',
        'codex',
        'claude',
        'agy',
        'opencode',
        'kimi',
        'pi',
        'mcode',
      ]),
    })
    .strict(),
  connection.extend({ action: z.literal('connect'), machine }).strict(),
  z
    .object({
      action: z.literal('cloud'),
      machine,
      apiKey: connection.shape.apiKey.refine((key) => key.length > 0),
    })
    .strict(),
]);

type State = 'enabled' | 'disabled' | 'installed' | 'missing' | 'unknown' | 'unavailable';
type Target = keyof typeof targets;

const probe = `
export PATH="$HOME/.local/bin:$PATH:/opt/homebrew/bin:/usr/local/bin"
export OPENVIKING_LANG=en
cd "$HOME" || exit 1
`;

const pluginFiles = {
  agy: 'test -d "$HOME/.gemini/config/plugins/openviking-memory"',
  opencode:
    'test -f "$HOME/.config/opencode/plugins/openviking.js" && test -f "$HOME/.config/opencode/plugins/openviking/index.mjs"',
  kimi: 'test -d "${KIMI_CODE_HOME:-$HOME/.kimi-code}/plugins/managed/openviking-memory"',
  pi: 'test -d "$HOME/.pi/agent/extensions/openviking"',
  mcode: 'grep -qi openviking "${MINIMAX_DATA_DIR:-$HOME/.minimax}/hooks.json"',
};

// The Codex marketplace command can wait on remote registries even when listing local plugins.
// Only inspect this plugin's manifest and enabled flag, never copy the full user config.
const codexProbe = `
codex_dir="\${CODEX_HOME:-$HOME/.codex}"
config="\${CODEX_CONFIG_FILE:-$codex_dir/config.toml}"
for manifest in "$codex_dir"/plugins/cache/openviking/openviking-memory/*/.codex-plugin/plugin.json; do
  if test -f "$manifest"; then
    echo plugin:codex
    break
  fi
done
if test -r "$config"; then
  awk '
    /^[[:space:]]*\\[/ { section = ($0 ~ /^[[:space:]]*\\[plugins\\."openviking-memory@openviking"\\]/) }
    section && /^[[:space:]]*enabled[[:space:]]*=[[:space:]]*true[[:space:]]*(#.*)?$/ { print "enabled:codex" }
    section && /^[[:space:]]*enabled[[:space:]]*=[[:space:]]*false[[:space:]]*(#.*)?$/ { print "disabled:codex" }
  ' "$config"
fi
`;

function claudePluginState(output: string): State {
  try {
    const list = JSON.parse(output);
    if (!Array.isArray(list)) return 'unknown';
    const row = list.find((p) => (p?.pluginId ?? p?.id) === 'openviking-memory@openviking');
    if (!row || row.installed === false) return 'missing';
    if (row.enabled === false) return 'disabled';
    return row.enabled === true ? 'enabled' : 'installed';
  } catch {
    return 'unknown';
  }
}

export class OpenVikingTools {
  private busy = new Set<string>();

  constructor(private hc: HcClient) {}

  private async execute(
    on: string,
    script: string,
    args: string[] = [],
    timeout = 10,
    input?: string,
  ) {
    const command = [machineShell(on), '-c', probe + script, 'muho-ov', ...args];
    const windows = on === 'local' && process.platform === 'win32';
    const result = await this.hc.machineExec({
      on,
      argv: windows ? command : wrapArgvWithShellProfile(command),
      timeout,
      ...(input ? { input: Buffer.from(input).toString('base64') } : {}),
    });
    if (result.timed_out || result.signal || result.truncated)
      throw new MemoryError('OpenViking 操作中断，请刷新状态');
    return { code: result.code, output: Buffer.from(result.stdout, 'base64').toString().trim() };
  }

  private async inspect(on: string) {
    // File probes report installation only. Native plugin lists can also report disablement.
    const scan = await this.execute(
      on,
      [
        'for tool in ov node uv openviking-server codex claude agy opencode kimi pi mcode; do',
        '  if command -v "$tool" >/dev/null 2>&1; then echo "tool:$tool"; fi',
        'done',
        codexProbe,
        ...Object.entries(pluginFiles).map(
          ([client, check]) => `${check} && echo "plugin:${client}"`,
        ),
        'echo scan-complete',
      ].join('\n'),
    );
    const lines = new Set(scan.output.split(/\r?\n/));
    if (scan.code !== 0 || !lines.has('scan-complete')) throw new MemoryError('执行机检测失败');
    const plugins: Partial<Record<Target, State>> = {};
    for (const client of Object.keys(pluginFiles) as Array<keyof typeof pluginFiles>) {
      plugins[client] = lines.has('tool:' + client)
        ? lines.has('plugin:' + client)
          ? 'installed'
          : 'missing'
        : 'unavailable';
    }

    const hasCli = lines.has('tool:ov');
    plugins.codex = lines.has('tool:codex') ? 'missing' : 'unavailable';
    if (lines.has('plugin:codex')) {
      plugins.codex = 'installed';
      if (lines.has('enabled:codex')) plugins.codex = 'enabled';
      if (lines.has('disabled:codex')) plugins.codex = 'disabled';
    }
    const [version, health, settings, claude] = await Promise.allSettled([
      hasCli ? this.execute(on, 'ov --version') : null,
      hasCli ? this.execute(on, 'ov health') : null,
      hasCli ? this.execute(on, 'ov config show -o json') : null,
      lines.has('tool:claude') ? this.execute(on, 'claude plugin list --json') : null,
    ]);
    plugins.claude = lines.has('tool:claude') ? 'unknown' : 'unavailable';
    if (claude.status === 'fulfilled' && claude.value?.code === 0)
      plugins.claude = claudePluginState(claude.value.output);
    let endpoint: string | null = null;
    if (settings.status === 'fulfilled' && settings.value?.code === 0) {
      try {
        const url = JSON.parse(settings.value.output)?.result?.url;
        const parsed = connection.shape.endpoint.safeParse(url);
        if (parsed.success) endpoint = parsed.data;
      } catch {
        // Older CLIs may not support JSON. Never relay raw command output.
      }
    }
    return {
      machine: on,
      plugins,
      hasCli,
      endpoint,
      hasServer: lines.has('tool:openviking-server'),
      hasUv: lines.has('tool:uv'),
      hasNode: lines.has('tool:node'),
      version:
        version.status === 'fulfilled' && version.value?.code === 0
          ? (version.value.output.match(/openviking\s+v?([\d.]+)/i)?.[1] ?? null)
          : null,
      online: hasCli ? health.status === 'fulfilled' && health.value?.code === 0 : null,
    };
  }

  async run(body: unknown) {
    const parsed = operation.safeParse(body);
    if (!parsed.success) throw new MemoryError('无效的 OpenViking 操作');
    const request = parsed.data;
    const on = request.machine;
    if (
      on !== 'local' &&
      !(await this.hc.machineList()).some((m) => m.name === on && m.state === 'connected')
    )
      throw new MemoryError('执行机未连接');
    if (this.busy.has(on)) throw new MemoryError('此执行机正在配置 OpenViking');
    if (request.action === 'inspect') return this.inspect(on);
    this.busy.add(on);
    try {
      if (request.action === 'install') {
        const { target, includeCli, withDependencies } = request;
        if (includeCli && (target === 'server' || target === 'cli'))
          throw new MemoryError('无效的 OpenViking 操作');
        if (target === 'server') {
          const installServer = `
            set -eu
            if ! command -v uv >/dev/null 2>&1 && [ "$1" = dependencies ]; then
              installer=$(mktemp)
              trap 'rm -f "$installer"' EXIT
              curl --proto '=https' --proto-redir '=https' --max-time 45 -fsSL https://astral.sh/uv/install.sh -o "$installer"
              UV_NO_MODIFY_PATH=1 sh "$installer"
            fi
            uv tool install --python 3.13 openviking
          `;
          const result = await this.execute(
            on,
            installServer,
            [withDependencies ? 'dependencies' : ''],
            300,
          );
          if (result.code !== 0) throw new MemoryError('服务端安装失败，请检查 uv 和 Python 3.13');
        } else {
          const installer = `
            set -eu
            installer=$(mktemp)
            trap 'rm -f "$installer"' EXIT
            curl --proto '=https' --proto-redir '=https' --max-time 45 -fsSL https://openviking.ai/install -o "$installer"
            bash "$installer" --yes "$@"
          `;
          const args = withDependencies ? ['--with-dependencies'] : [];
          const harness = includeCli ? targets[target] + ',cli' : targets[target];
          args.push('--harness', harness);
          const result = await this.execute(on, installer, args, 300);
          if (result.code !== 0) throw new MemoryError('安装失败，请检查网络与执行机安装权限');
        }
      } else {
        const args =
          request.action === 'cloud' ? ['ov-service'] : ['custom', '--url', request.endpoint];
        if (request.apiKey) args.push('--api-key-stdin');
        const result = await this.execute(
          on,
          'ov config add "$@" --activate',
          args,
          30,
          request.apiKey,
        );
        if (result.code !== 0) throw new MemoryError('连接失败，请检查 ov 版本、地址与用户密钥');
      }
      return await this.inspect(on);
    } finally {
      this.busy.delete(on);
    }
  }
}
