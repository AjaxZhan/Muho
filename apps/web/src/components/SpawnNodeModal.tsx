import React, { useState } from 'react';
import { X, Bot, Terminal, Plus, AlertCircle, GitBranch } from 'lucide-react';
import { HarnessClient, MuhoNode, TerminalLine } from '../types/muho';
import { nowTimeStr } from '../utils/missionYaml';

interface SpawnNodeModalProps {
  missionId: string;
  existingNodes: MuhoNode[];
  defaultParentId: string | null;
  liveMode?: boolean;
  onClose: () => void;
  onSpawn: (node: MuhoNode, startupCommand?: string) => void;
}

export const SpawnNodeModal: React.FC<SpawnNodeModalProps> = ({
  missionId,
  existingNodes,
  defaultParentId,
  liveMode = false,
  onClose,
  onSpawn,
}) => {
  const initialParent = existingNodes.find((n) => n.id === defaultParentId);
  const fallbackNode = initialParent ?? existingNodes[0];
  const [isTerminal, setIsTerminal] = useState(liveMode);
  const [nodeId, setNodeId] = useState(
    defaultParentId
      ? `${defaultParentId}_sub${existingNodes.length + 1}`
      : `node_${existingNodes.length + 1}`
  );
  const [description, setDescription] = useState(
    liveMode ? '受管协作子节点' : '远端增量消融/日志观测子节点'
  );
  const [parent, setParent] = useState<string>(defaultParentId ?? '');
  const [machine, setMachine] = useState(
    fallbackNode?.hc.machine ?? (liveMode ? 'local' : 'gpu1.tailnet')
  );
  const [space, setSpace] = useState(missionId);
  const [tag, setTag] = useState(`sub-${existingNodes.length + 1}`);
  const [workspacePath, setWorkspacePath] = useState(
    fallbackNode?.workspace.path ?? (liveMode ? '.' : '/data/work/icse27-code')
  );
  const [inheritFromParent, setInheritFromParent] = useState(true);
  const [startupCommand, setStartupCommand] = useState('');
  const [isolation, setIsolation] = useState<'none' | 'git-worktree'>(
    liveMode ? 'none' : 'git-worktree'
  );
  const [client, setClient] = useState<HarnessClient>('codex');
  const [role, setRole] = useState('执行父节点委托的子任务并按需汇报结果');

  const selectedParentNode = existingNodes.find((n) => n.id === parent) ?? null;
  const cleanId = nodeId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const isDuplicateId = existingNodes.some((n) => n.id === cleanId);
  const isRoleMissing = !isTerminal && !role.trim();

  const computedEffectivePath = (() => {
    const base = workspacePath.trim() || '/data/work/icse27-code';
    if (isTerminal && inheritFromParent && selectedParentNode) {
      return selectedParentNode.workspace.effectivePath ?? selectedParentNode.workspace.path;
    }
    if (!isTerminal && isolation === 'git-worktree' && cleanId) {
      return `${base}/.muho-worktrees/${missionId}/${cleanId}`;
    }
    return base;
  })();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!cleanId || isDuplicateId || isRoleMissing) return;
    const t = nowTimeStr();
    const paneId = `t${10 + existingNodes.length}`;
    const sessionId = `${client.slice(0, 3)}_${cleanId.slice(0, 4)}${Math.floor(
      10 + Math.random() * 89
    )}`;

    const inheritedFrom =
      isTerminal && inheritFromParent && selectedParentNode
        ? selectedParentNode.id
        : undefined;

    const terminalLines: TerminalLine[] = [
      {
        id: `sp-${Date.now()}-1`,
        time: t,
        kind: 'muho' as const,
        text: `[hc-core] spawned pane ${machine}:${space}/${tag}/${paneId} (parent=${
          parent || 'null'
        }, cwd=${computedEffectivePath}${
          inheritedFrom ? `, inherit_from=${inheritedFrom}` : ''
        })`,
      },
      {
        id: `sp-${Date.now()}-2`,
        time: t,
        kind: (isTerminal ? 'prompt' : 'success') as 'prompt' | 'success',
        text: isTerminal
          ? `dev@${machine}:${computedEffectivePath}$ ${
              startupCommand.trim() || '# 纯 Terminal 子节点已挂载（默认 observe: true 只读观察）'
            }`
          : `[muho-sync] 已无损注入全局 Muho Skill 与 missions/${missionId}/AGENTS.md，并自动注册父节点 ${
              parent || 'Priority Inbox'
            } 的完成/阻塞订阅。`,
      },
    ];

    if (isTerminal && startupCommand.trim()) {
      terminalLines.push({
        id: `sp-${Date.now()}-3`,
        time: t,
        kind: 'stdout' as const,
        text: `[pty@${machine}] started startup command in ${computedEffectivePath} (keep=true, outlive_parent=true)`,
      });
    }

    const newNode: MuhoNode = {
      id: cleanId,
      description: description.trim() || '派生子节点',
      parent: parent || null,
      hc: {
        machine: machine.trim() || 'gpu1.tailnet',
        space: space.trim() || missionId,
        tag: tag.trim() || cleanId,
        paneId,
      },
      workspace: {
        path: workspacePath.trim() || '/data/work/icse27-code',
        effectivePath: computedEffectivePath,
        inheritFrom: inheritedFrom,
        isolation: isTerminal ? 'none' : isolation,
        description: inheritedFrom
          ? `继承自 ${inheritedFrom} 的 effective_workspace_path`
          : isTerminal
          ? '纯 Terminal 实验目录'
          : '派生子节点隔离工作区',
      },
      agent: isTerminal
        ? null
        : {
            client,
            sessionId,
            role: role.trim(),
            config: {
              model: client === 'claude' ? 'claude-4.5-sonnet' : 'gpt-5-codex',
              effort: 'medium',
            },
          },
      status: isTerminal ? (startupCommand.trim() ? 'working' : 'idle') : 'working',
      statusReason: isTerminal
        ? startupCommand.trim()
          ? '正在运行启动命令'
          : '纯 Terminal 子节点已就绪'
        : '已由父节点委托启动并同步 Skill',
      reconcileState: 'synced',
      queuedMessages: [],
      terminalLines,
      sessionMirror: isTerminal
        ? []
        : [
            {
              lineOffset: 1,
              timestamp: t,
              type: 'session_meta',
              summary: `Spawned ${client} session ${sessionId} under parent ${parent || 'root'}`,
              rawJson: JSON.stringify({
                event: 'spawn_child',
                node_id: cleanId,
                parent: parent || null,
                effective_workspace_path: computedEffectivePath,
                session_id: sessionId,
              }),
            },
          ],
    };

    onSpawn(newNode, startupCommand.trim() || undefined);
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-2xl border border-strong bg-surface shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
          <div>
            <h3 className="text-[14px] font-semibold text-primary">派生新拓扑节点</h3>
            <p className="text-[11.5px] text-secondary mt-0.5">
              自动写入 <code className="font-mono-code">mission.yaml</code> 并经{' '}
              <code className="font-mono-code">hc-core</code> 创建受管窗口
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5 text-[12px] max-h-[75vh] overflow-y-auto">
          {/* Node type switcher */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setIsTerminal(false)}
              className={`flex items-center justify-center gap-2 rounded-xl border p-2.5 font-medium transition-colors cursor-pointer ${
                !isTerminal
                  ? 'border-sky-500/50 bg-sky-500/10 text-primary'
                  : 'border-hairline bg-elevated/40 text-secondary hover:text-primary'
              }`}
            >
              <Bot className="h-4 w-4 text-sky-600 dark:text-sky-400" />
              智能体节点 (Agent)
            </button>
            <button
              type="button"
              onClick={() => setIsTerminal(true)}
              className={`flex items-center justify-center gap-2 rounded-xl border p-2.5 font-medium transition-colors cursor-pointer ${
                isTerminal
                  ? 'border-violet-500/50 bg-violet-500/12 text-primary'
                  : 'border-hairline bg-elevated/40 text-secondary hover:text-primary'
              }`}
            >
              <Terminal className="h-4 w-4 text-violet-600 dark:text-violet-400" />
              纯 Terminal (agent: null)
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[11px] text-muted">节点 ID</label>
              <input
                required
                value={nodeId}
                onChange={(e) => setNodeId(e.target.value)}
                className={`mt-1 w-full rounded-lg border bg-canvas px-2.5 py-1.5 font-mono-code text-primary focus:outline-none ${
                  isDuplicateId
                    ? 'border-rose-500 focus:border-rose-500'
                    : 'border-hairline focus:border-sky-500'
                }`}
              />
              {isDuplicateId && (
                <div className="mt-1 flex items-center gap-1 text-[10.5px] text-rose-600 dark:text-rose-400">
                  <AlertCircle className="h-3 w-3" />
                  节点 ID「{cleanId}」已存在
                </div>
              )}
            </div>
            <div>
              <label className="text-[11px] text-muted">父节点 (parent)</label>
              <select
                value={parent}
                onChange={(e) => setParent(e.target.value)}
                className="mt-1 w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
              >
                <option value="">null (独立根节点)</option>
                {existingNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.id} ({n.hc.machine})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="text-[11px] text-muted">职责简述</label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-primary focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="text-[11px] text-muted">hc.machine</label>
              <input
                value={machine}
                onChange={(e) => setMachine(e.target.value)}
                className="mt-1 w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="text-[11px] text-muted">hc.space</label>
              <input
                value={space}
                onChange={(e) => setSpace(e.target.value)}
                className="mt-1 w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="text-[11px] text-muted">hc.tag</label>
              <input
                value={tag}
                onChange={(e) => setTag(e.target.value)}
                className="mt-1 w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
              />
            </div>
          </div>

          {isTerminal && selectedParentNode && (
            <label className="flex items-center gap-2 rounded-lg border border-violet-500/25 bg-violet-500/8 px-3 py-2 text-[11.5px] text-primary cursor-pointer">
              <input
                type="checkbox"
                checked={inheritFromParent}
                onChange={(e) => setInheritFromParent(e.target.checked)}
                className="accent-violet-500"
              />
              <span>
                自动继承父节点 <code className="font-mono-code">{selectedParentNode.id}</code> 的{' '}
                <code className="font-mono-code">effective_workspace_path</code>（v1.0{' '}
                <code className="font-mono-code">inherit_from</code>）
              </span>
            </label>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[11px] text-muted">工作区路径 (workspace.path)</label>
              <input
                value={workspacePath}
                disabled={isTerminal && inheritFromParent && Boolean(selectedParentNode)}
                onChange={(e) => setWorkspacePath(e.target.value)}
                className="mt-1 w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono-code text-primary focus:border-sky-500 focus:outline-none disabled:opacity-55"
              />
            </div>
            {!isTerminal ? (
              <div>
                <label className="text-[11px] text-muted">Harness / 隔离策略</label>
                <div className="mt-1 flex gap-1.5">
                  <select
                    value={client}
                    onChange={(e) => setClient(e.target.value as HarnessClient)}
                    className="w-1/2 rounded-lg border border-hairline bg-canvas px-2 py-1.5 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
                  >
                    <option value="codex">codex</option>
                    <option value="claude">claude</option>
                    <option value="agy">agy</option>
                    <option value="pi">pi</option>
                  </select>
                  <select
                    value={isolation}
                    onChange={(e) => setIsolation(e.target.value as 'none' | 'git-worktree')}
                    className="w-1/2 rounded-lg border border-hairline bg-canvas px-2 py-1.5 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
                  >
                    <option value="git-worktree">worktree</option>
                    <option value="none">none</option>
                  </select>
                </div>
              </div>
            ) : (
              <div>
                <label className="text-[11px] text-muted">可选启动命令 (command)</label>
                <input
                  value={startupCommand}
                  onChange={(e) => setStartupCommand(e.target.value)}
                  placeholder="如：nvidia-smi dmon -s u"
                  className="mt-1 w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
                />
              </div>
            )}
          </div>

          {/* Computed effective path preview */}
          <div className="flex items-center gap-1.5 rounded-lg bg-elevated/60 px-3 py-2 font-mono-code text-[11px] text-secondary">
            <GitBranch className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
            <span className="truncate">
              effective_workspace_path: <strong className="text-primary">{computedEffectivePath}</strong>
            </span>
          </div>

          {!isTerminal && (
            <div>
              <label className="text-[11px] text-muted">Agent 角色说明 (agent.role)</label>
              <input
                value={role}
                onChange={(e) => setRole(e.target.value)}
                className="mt-1 w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-primary focus:border-sky-500 focus:outline-none"
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-hairline bg-elevated/40 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-hairline bg-surface px-3.5 py-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={!cleanId || isDuplicateId || isRoleMissing}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-1.5 text-[12px] font-medium text-white hover:bg-sky-500 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            立即派生并同步 hc-core
          </button>
        </div>
      </form>
    </div>
  );
};
