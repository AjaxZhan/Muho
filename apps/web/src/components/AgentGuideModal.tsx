import React, { useMemo, useState } from 'react';
import {
  X,
  Copy,
  Check,
  Sparkles,
  Terminal,
  RefreshCw,
  ArrowRight,
  Cpu,
  Bot,
  BookOpen,
} from 'lucide-react';
import { DaemonMachineInfo } from '../api/daemonClient';

export type GuideClientId = 'codex' | 'claude' | 'agy' | 'kimi' | 'opencode' | 'pi';

export interface ClientGuideSpec {
  id: GuideClientId;
  label: string;
  cliCmd: string;
  skillInstallCmd: string;
  skillPath: string;
}

export const AGENT_CLIENT_GUIDES: ClientGuideSpec[] = [
  {
    id: 'codex',
    label: 'Codex',
    cliCmd: 'codex',
    skillInstallCmd:
      'mkdir -p ~/.agents/skills/muho && cp ~/.muho/skills/muho/SKILL.md ~/.agents/skills/muho/SKILL.md',
    skillPath: '~/.agents/skills/muho/SKILL.md',
  },
  {
    id: 'claude',
    label: 'Claude Code',
    cliCmd: 'claude',
    skillInstallCmd:
      'mkdir -p ~/.claude/skills/muho && cp ~/.muho/skills/muho/SKILL.md ~/.claude/skills/muho/SKILL.md',
    skillPath: '~/.claude/skills/muho/SKILL.md',
  },
  {
    id: 'agy',
    label: 'Antigravity',
    cliCmd: 'agy',
    skillInstallCmd:
      'mkdir -p ~/.gemini/config/skills/muho && cp ~/.muho/skills/muho/SKILL.md ~/.gemini/config/skills/muho/SKILL.md',
    skillPath: '~/.gemini/config/skills/muho/SKILL.md',
  },
  {
    id: 'kimi',
    label: 'Kimi Code',
    cliCmd: 'kimi',
    skillInstallCmd:
      'mkdir -p ~/.kimi-code/skills/muho && cp ~/.muho/skills/muho/SKILL.md ~/.kimi-code/skills/muho/SKILL.md',
    skillPath: '~/.kimi-code/skills/muho/SKILL.md',
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    cliCmd: 'opencode',
    skillInstallCmd:
      'mkdir -p ~/.config/opencode/skills/muho && cp ~/.muho/skills/muho/SKILL.md ~/.config/opencode/skills/muho/SKILL.md',
    skillPath: '~/.config/opencode/skills/muho/SKILL.md',
  },
  {
    id: 'pi',
    label: 'Pi',
    cliCmd: 'pi',
    skillInstallCmd:
      'mkdir -p ~/.pi/agent/skills/muho && cp ~/.muho/skills/muho/SKILL.md ~/.pi/agent/skills/muho/SKILL.md',
    skillPath: '~/.pi/agent/skills/muho/SKILL.md',
  },
];

export function buildAgentCreateMissionPrompt(
  goal: string,
  machines: DaemonMachineInfo[],
  client: GuideClientId
): string {
  const cleanGoal = goal.trim() || '帮我规划并启动一个新的跨机协作 Mission（请先向我确认目标与工作目录）';
  const onlineHosts = [
    'local',
    ...machines.filter((m) => m.state === 'connected').map((m) => m.name),
  ];
  const hostLine = onlineHosts.join(', ');

  return [
    `请使用本地 \`muho\` CLI 帮我创建并启动一个新的 Muho Mission。`,
    ``,
    `任务目标：${cleanGoal}`,
    `当前可用机器：${hostLine}`,
    ``,
    `请按以下步骤执行：`,
    `1. 运行 \`muho --help\` 确认命令用法（若不明确具体目录或拆分方式，先简短向我确认）。`,
    `2. 使用 \`muho mission create <id> --name "<名称>" --bg "<背景>"\` 创建 Mission。`,
    `3. 使用 \`muho node add <node_id> -m <id> --machine <machine> --workspace <path> --client ${client}\` 添加所需节点（子节点可加 \`--parent <parent_id>\`，需代码隔离加 \`--worktree\`，纯终端用 \`--client none\`）。`,
    `4. 运行 \`muho reconcile -m <id> --apply\` 启动受管窗口，并用 \`muho status -m <id>\` 汇报结果。`,
  ].join('\n');
}

interface AgentGuideModalProps {
  availableMachines?: DaemonMachineInfo[];
  liveMode?: boolean;
  onRefreshMissions?: () => void;
  onClose: () => void;
}

export const AgentGuideModal: React.FC<AgentGuideModalProps> = ({
  availableMachines = [],
  liveMode = false,
  onRefreshMissions,
  onClose,
}) => {
  const [clientId, setClientId] = useState<GuideClientId>('codex');
  const [goal, setGoal] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const client =
    AGENT_CLIENT_GUIDES.find((c) => c.id === clientId) ?? AGENT_CLIENT_GUIDES[0]!;

  const promptText = useMemo(
    () => buildAgentCreateMissionPrompt(goal, availableMachines, clientId),
    [goal, availableMachines, clientId]
  );

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1500);
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-accent" />
            <h2 className="text-[15px] font-semibold text-primary">在 Agent 客户端中使用 Muho</h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Client Selector Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-elevated/35 px-5 py-2.5">
          <div className="inline-flex flex-wrap rounded-lg border border-hairline bg-surface p-0.5 text-[12px]">
            {AGENT_CLIENT_GUIDES.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setClientId(c.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors cursor-pointer ${
                  clientId === c.id
                    ? 'bg-accent-soft text-accent'
                    : 'text-secondary hover:text-primary'
                }`}
              >
                {c.id === 'codex' ? (
                  <Cpu className="h-3.5 w-3.5" />
                ) : c.id === 'claude' ? (
                  <Sparkles className="h-3.5 w-3.5" />
                ) : (
                  <Bot className="h-3.5 w-3.5" />
                )}
                {c.label}
              </button>
            ))}
          </div>

          <div className="hidden sm:flex items-center gap-1.5 text-[11px] font-mono-code text-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            <span>local</span>
            {availableMachines
              .filter((m) => m.state === 'connected')
              .slice(0, 2)
              .map((m) => (
                <React.Fragment key={m.name}>
                  <span>·</span>
                  <span>{m.name}</span>
                </React.Fragment>
              ))}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Step 1: CLI + Skill */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-primary">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent-soft font-mono-code text-[11px] text-accent">
                1
              </span>
              <span>配置 CLI 与 {client.label} Skill（首次一次）</span>
            </div>

            <div className="space-y-2 pl-7">
              <div className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-elevated/45 px-3 py-2 font-mono-code text-[11.5px]">
                <span className="truncate text-primary">bun link --cwd packages/cli</span>
                <button
                  type="button"
                  onClick={() => copyText('link', 'bun link --cwd packages/cli')}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11px] text-secondary hover:text-primary cursor-pointer"
                >
                  {copiedKey === 'link' ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-500" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      复制
                    </>
                  )}
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-elevated/45 px-3 py-2 font-mono-code text-[11.5px]">
                <span className="truncate text-primary" title={client.skillInstallCmd}>
                  {client.skillInstallCmd}
                </span>
                <button
                  type="button"
                  onClick={() => copyText('skill', client.skillInstallCmd)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11px] text-secondary hover:text-primary cursor-pointer"
                >
                  {copiedKey === 'skill' ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-500" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      复制
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Step 2: Copy-ready Prompt */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-primary">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent-soft font-mono-code text-[11px] text-accent">
                2
              </span>
              <span>打开 {client.label}，直接发这句话让它创建 Mission</span>
            </div>

            <div className="space-y-2.5 pl-7">
              <input
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="一句话描述目标（可选），如：本机写论文，devcloud 跑消融实验"
                className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-[12.5px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
              />

              <div className="rounded-xl border border-hairline bg-terminal overflow-hidden">
                <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2 text-[11px] text-zinc-400">
                  <span className="inline-flex items-center gap-1.5 font-mono-code">
                    <Terminal className="h-3 w-3 text-sky-400" />
                    发给 {client.label} 的指令
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText('prompt', promptText)}
                    className="inline-flex items-center gap-1 rounded-md bg-zinc-100 px-2.5 py-1 text-[11px] font-semibold text-zinc-900 hover:bg-white cursor-pointer"
                  >
                    {copiedKey === 'prompt' ? (
                      <>
                        <Check className="h-3 w-3" />
                        已复制 Prompt
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        复制 Prompt
                      </>
                    )}
                  </button>
                </div>
                <pre className="whitespace-pre-wrap break-words p-3.5 font-mono-code text-[11.5px] leading-relaxed text-zinc-200 max-h-64 overflow-y-auto">
                  {promptText}
                </pre>
              </div>
            </div>
          </div>

          {/* Step 3: Everyday management commands */}
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-primary">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent-soft font-mono-code text-[11px] text-accent">
                3
              </span>
              <span>日常管理（自动通过 cwd 识别 Mission）</span>
            </div>

            <div className="pl-7 grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono-code text-[11px]">
              {[
                { cmd: 'cd ~/.muho/missions/<id> && ' + client.cliCmd, label: '在 Mission 目录启动操控端' },
                { cmd: 'muho status', label: '查看拓扑与节点状态' },
                { cmd: 'muho node add <id> --machine <m> --workspace <p>', label: '随时追加新节点' },
                { cmd: 'muho reconcile --apply', label: '对齐漂移 / 恢复退出窗口' },
              ].map((row) => (
                <button
                  key={row.cmd}
                  type="button"
                  onClick={() => copyText(row.cmd, row.cmd)}
                  className="flex flex-col items-start gap-0.5 rounded-lg border border-hairline bg-elevated/35 px-3 py-2 text-left hover:border-strong transition-colors cursor-pointer"
                >
                  <span className="text-[10.5px] font-sans text-muted flex items-center justify-between w-full">
                    <span>{row.label}</span>
                    {copiedKey === row.cmd && (
                      <span className="text-emerald-600 dark:text-emerald-400">已复制</span>
                    )}
                  </span>
                  <span className="text-primary truncate w-full">$ {row.cmd}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-hairline bg-elevated/40 px-5 py-3">
          {liveMode && onRefreshMissions ? (
            <button
              type="button"
              onClick={onRefreshMissions}
              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] text-primary hover:bg-elevated cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5 text-accent" />
              检测 Agent 新建的 Mission
            </button>
          ) : (
            <span className="text-[11.5px] text-muted">
              创建完成后网页将自动同步新 Mission
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-lg bg-accent px-4 py-1.5 text-[12px] font-medium hover:opacity-90 cursor-pointer"
          >
            知道了
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
