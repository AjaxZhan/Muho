import React, { useMemo, useState } from 'react';
import { X, Bot, Terminal, Plus, AlertCircle, GitBranch, SlidersHorizontal } from 'lucide-react';
import { HarnessClient, MuhoNode, TerminalLine } from '../types/muho';
import { DaemonMachineInfo, HerdrSpaceInfo } from '../api/daemonClient';
import { nowTimeStr } from '../utils/missionYaml';
import { Select, SelectOption } from './Select';

interface SpawnNodeModalProps {
  missionId: string;
  existingNodes: MuhoNode[];
  defaultParentId: string | null;
  liveMode?: boolean;
  availableMachines?: DaemonMachineInfo[];
  herdrSpaces?: HerdrSpaceInfo[];
  defaultCwd?: string;
  onClose: () => void;
  onSpawn: (node: MuhoNode, startupCommand?: string) => Promise<void> | void;
}

const HARNESS_OPTIONS: SelectOption[] = [
  { value: 'codex', label: 'Codex', dotClass: 'bg-blue-500' },
  { value: 'claude', label: 'Claude', dotClass: 'bg-amber-500' },
  { value: 'agy', label: 'Antigravity', dotClass: 'bg-violet-500' },
  { value: 'pi', label: 'Pi', dotClass: 'bg-cyan-500' },
];

export const SpawnNodeModal: React.FC<SpawnNodeModalProps> = ({
  missionId,
  existingNodes,
  defaultParentId,
  liveMode = false,
  availableMachines = [],
  herdrSpaces = [],
  defaultCwd,
  onClose,
  onSpawn,
}) => {
  const initialParent = existingNodes.find((n) => n.id === defaultParentId);
  const fallbackNode = initialParent ?? existingNodes[0];
  const cwdBasename = defaultCwd?.split('/').filter(Boolean).pop();
  const matchedHerdrSpace =
    herdrSpaces.find((s) => s.name === missionId)?.name ??
    (cwdBasename ? herdrSpaces.find((s) => s.name === cwdBasename)?.name : undefined);
  const [isTerminal, setIsTerminal] = useState(liveMode);
  const [nodeId, setNodeId] = useState(() => {
    const taken = new Set(existingNodes.map((n) => n.id));
    const prefix = defaultParentId ? `${defaultParentId}_sub` : 'node_';
    let idx = existingNodes.length + 1;
    while (taken.has(`${prefix}${idx}`)) {
      idx += 1;
    }
    return `${prefix}${idx}`;
  });
  const [submitting, setSubmitting] = useState(false);
  const [description, setDescription] = useState('');
  const [parent, setParent] = useState<string>(defaultParentId ?? '');
  const [machine, setMachine] = useState(
    fallbackNode?.hc.machine ?? (liveMode ? 'local' : 'gpu1.tailnet')
  );
  const [space, setSpace] = useState(
    fallbackNode?.hc.space ?? matchedHerdrSpace ?? missionId
  );
  const [tag, setTag] = useState('');
  const fallbackPath =
    fallbackNode?.workspace.effectivePath &&
    fallbackNode.workspace.effectivePath !== '.' &&
    fallbackNode.workspace.effectivePath !== '/'
      ? fallbackNode.workspace.effectivePath
      : fallbackNode?.workspace.path &&
          fallbackNode.workspace.path !== '.' &&
          fallbackNode.workspace.path !== '/'
        ? fallbackNode.workspace.path
        : undefined;
  const [workspacePath, setWorkspacePath] = useState(
    fallbackPath ?? (liveMode ? defaultCwd || '~' : '~/workspace')
  );
  const [inheritFromParent, setInheritFromParent] = useState(true);
  const [startupCommand, setStartupCommand] = useState('');
  const [isolation, setIsolation] = useState<'none' | 'git-worktree'>(
    liveMode ? 'none' : 'git-worktree'
  );
  const [client, setClient] = useState<HarnessClient>('codex');
  const [role, setRole] = useState('执行父节点委托的子任务并按需汇报结果');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const selectedParentNode = existingNodes.find((n) => n.id === parent) ?? null;
  const cleanId = nodeId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const isDuplicateId = !submitting && existingNodes.some((n) => n.id === cleanId);
  const isRoleMissing = !isTerminal && !role.trim();

  const parentOptions = useMemo<SelectOption[]>(
    () => [
      { value: '', label: '无（独立根节点）' },
      ...existingNodes.map((n) => ({
        value: n.id,
        label: n.id,
        meta: n.hc.machine,
      })),
    ],
    [existingNodes]
  );

  const machineOptions = useMemo<SelectOption[]>(() => {
    const map = new Map<string, SelectOption>();
    map.set('local', { value: 'local', label: 'local', dotClass: 'bg-emerald-500', meta: '本机' });
    for (const m of availableMachines) {
      map.set(m.name, {
        value: m.name,
        label: m.name,
        dotClass: m.state === 'connected' ? 'bg-emerald-500' : 'bg-rose-500',
        meta: m.state === 'connected' ? '在线' : m.state,
      });
    }
    for (const n of existingNodes) {
      if (n.hc.machine && !map.has(n.hc.machine)) {
        map.set(n.hc.machine, {
          value: n.hc.machine,
          label: n.hc.machine,
          dotClass: 'bg-zinc-400',
        });
      }
    }
    if (machine && !map.has(machine)) {
      map.set(machine, { value: machine, label: machine, dotClass: 'bg-zinc-400', meta: '自定义' });
    }
    return Array.from(map.values());
  }, [availableMachines, existingNodes, machine]);

  const spaceOptions = useMemo<SelectOption[]>(() => {
    const map = new Map<string, SelectOption>();
    for (const sp of herdrSpaces) {
      map.set(sp.name, {
        value: sp.name,
        label: sp.name,
        dotClass: 'bg-emerald-500',
        meta: 'Herdr App',
      });
    }
    if (!map.has(missionId)) {
      map.set(missionId, {
        value: missionId,
        label: missionId,
        dotClass: 'bg-zinc-400',
        meta: 'Mission',
      });
    }
    if (space.trim() && !map.has(space.trim())) {
      map.set(space.trim(), {
        value: space.trim(),
        label: space.trim(),
        dotClass: 'bg-zinc-400',
        meta: '自定义',
      });
    }
    return Array.from(map.values());
  }, [herdrSpaces, missionId, space]);

  const computedEffectivePath = (() => {
    const base = workspacePath.trim() || '.';
    if (isTerminal && inheritFromParent && selectedParentNode) {
      return selectedParentNode.workspace.effectivePath ?? selectedParentNode.workspace.path;
    }
    if (!isTerminal && isolation === 'git-worktree' && cleanId) {
      return `${base}/.muho-worktrees/${missionId}/${cleanId}`;
    }
    return base;
  })();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !cleanId || isDuplicateId || isRoleMissing) return;
    setSubmitting(true);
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
        text: `[hc-core] spawned pane ${machine}:${missionId}/${tag || cleanId}/${paneId} (parent=${
          parent || 'null'
        }, cwd=${computedEffectivePath}${inheritedFrom ? `, inherit_from=${inheritedFrom}` : ''})`,
      },
    ];

    const newNode: MuhoNode = {
      id: cleanId,
      description: description.trim() || (isTerminal ? '受管纯终端' : '派生智能体子节点'),
      parent: parent || null,
      hc: {
        machine: machine.trim() || 'local',
        space: space.trim() || missionId,
        tag: tag.trim() || cleanId,
        paneId,
      },
      workspace: {
        path: workspacePath.trim() || '.',
        effectivePath: computedEffectivePath,
        inheritFrom: inheritedFrom,
        isolation: isTerminal ? 'none' : isolation,
        description: inheritedFrom ? `继承自 ${inheritedFrom}` : '节点工作区',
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
      statusReason: isTerminal ? '纯终端就绪' : '已启动',
      reconcileState: 'synced',
      queuedMessages: [],
      terminalLines,
      sessionMirror: [],
    };

    try {
      await onSpawn(newNode, startupCommand.trim() || undefined);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-2xl border border-strong bg-surface shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-hairline px-6 py-4">
          <h3 className="text-[16px] font-semibold text-primary">添加节点</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-4 text-[13.5px] max-h-[75vh] overflow-y-auto">
          {/* Node type switcher */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setIsTerminal(false)}
              className={`flex items-center justify-center gap-2 rounded-xl border p-2.5 font-medium transition-colors cursor-pointer ${
                !isTerminal
                  ? 'border-accent bg-accent-soft text-primary'
                  : 'border-hairline bg-elevated/40 text-secondary hover:text-primary'
              }`}
            >
              <Bot className="h-4 w-4 text-accent" />
              智能体节点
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
              纯终端
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-muted mb-1">节点 ID</label>
              <input
                required
                value={nodeId}
                onChange={(e) => setNodeId(e.target.value)}
                className={`h-8 w-full rounded-lg border bg-canvas px-2.5 font-mono-code text-primary focus:outline-none ${
                  isDuplicateId
                    ? 'border-rose-500 focus:border-rose-500'
                    : 'border-hairline focus:border-accent'
                }`}
              />
              {isDuplicateId && (
                <div className="mt-1 flex items-center gap-1 text-[10.5px] text-rose-600 dark:text-rose-400">
                  <AlertCircle className="h-3 w-3" />
                  ID「{cleanId}」已存在
                </div>
              )}
            </div>
            <div>
              <label className="block text-[11px] text-muted mb-1">运行机器</label>
              <Select
                size="md"
                mono
                value={machine}
                options={machineOptions}
                allowCustom
                customPlaceholder="输入机器名…"
                onChange={setMachine}
                className="w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-muted mb-1">工作目录</label>
              <input
                value={workspacePath}
                disabled={isTerminal && inheritFromParent && Boolean(selectedParentNode)}
                onChange={(e) => setWorkspacePath(e.target.value)}
                className="h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 font-mono-code text-primary focus:border-accent focus:outline-none disabled:opacity-55"
              />
            </div>
            {!isTerminal ? (
              <div>
                <label className="block text-[11px] text-muted mb-1">Harness</label>
                <Select
                  size="md"
                  value={client}
                  options={HARNESS_OPTIONS}
                  onChange={(v) => setClient(v as HarnessClient)}
                  className="w-full"
                />
              </div>
            ) : (
              <div>
                <label className="block text-[11px] text-muted mb-1">启动命令（可选）</label>
                <input
                  value={startupCommand}
                  onChange={(e) => setStartupCommand(e.target.value)}
                  placeholder="例如：nvidia-smi"
                  className="h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 font-mono-code text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                />
              </div>
            )}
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
                继承父节点 <code className="font-mono-code">{selectedParentNode.id}</code> 工作目录
              </span>
            </label>
          )}

          {!isTerminal && (
            <div>
              <label className="block text-[11px] text-muted mb-1">角色说明</label>
              <input
                value={role}
                onChange={(e) => setRole(e.target.value)}
                className="h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-primary focus:border-accent focus:outline-none"
              />
            </div>
          )}

          {/* Collapsible Advanced Options */}
          <div className="rounded-xl border border-hairline bg-elevated/30 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex w-full items-center justify-between px-3 py-2 text-[11.5px] font-medium text-secondary hover:text-primary cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <SlidersHorizontal className="h-3.5 w-3.5" />
                更多选项（父节点 / 隔离 / Herdr 分组）
              </span>
              <span className="font-mono-code text-[10.5px] text-muted">
                {parent ? `parent:${parent}` : 'root'}
                {space.trim() ? ` · ${space.trim()}` : ''}
                {!isTerminal && isolation === 'git-worktree' ? ' · worktree' : ''}
              </span>
            </button>

            {showAdvanced && (
              <div className="border-t border-hairline p-3 space-y-2.5">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10.5px] text-muted mb-1">父节点</label>
                    <Select
                      size="sm"
                      mono
                      value={parent}
                      options={parentOptions}
                      onChange={setParent}
                      className="w-full"
                    />
                  </div>
                  {!isTerminal ? (
                    <div>
                      <label className="block text-[10.5px] text-muted mb-1">工作区隔离</label>
                      <div className="inline-flex h-7 w-full rounded-lg border border-hairline bg-surface p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setIsolation('none')}
                          className={`flex-1 rounded-md font-medium cursor-pointer ${
                            isolation === 'none' ? 'bg-elevated text-primary' : 'text-secondary'
                          }`}
                        >
                          共享目录
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsolation('git-worktree')}
                          className={`flex-1 rounded-md font-medium cursor-pointer ${
                            isolation === 'git-worktree'
                              ? 'bg-accent-soft text-accent'
                              : 'text-secondary'
                          }`}
                        >
                          git-worktree
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div />
                  )}
                </div>

                {/* Optional Herdr space / tag grouping (select an existing Herdr App Space to sync live into Herdr sidebar) */}
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10.5px] text-muted mb-1">Herdr Space</label>
                    <Select
                      size="sm"
                      mono
                      value={space}
                      options={spaceOptions}
                      allowCustom
                      customPlaceholder="输入 Space 名…"
                      onChange={setSpace}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[10.5px] text-muted mb-1">Herdr tag</label>
                    <input
                      value={tag}
                      onChange={(e) => setTag(e.target.value)}
                      placeholder={cleanId || '默认同节点 ID'}
                      className="h-7 w-full rounded-lg border border-hairline bg-surface px-2 font-mono-code text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[10.5px] text-muted mb-1">职责简述（可选）</label>
                  <input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="用于拓扑卡片展示"
                    className="h-7 w-full rounded-lg border border-hairline bg-surface px-2.5 text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                  />
                </div>

                <div className="flex items-center gap-1.5 rounded-lg bg-surface border border-hairline px-2.5 py-1.5 font-mono-code text-[10.5px] text-secondary">
                  <GitBranch className="h-3 w-3 text-accent shrink-0" />
                  <span className="truncate">{computedEffectivePath}</span>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-hairline bg-elevated/40 px-5 py-3">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg border border-hairline bg-surface px-3.5 py-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer disabled:opacity-40"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting || !cleanId || isDuplicateId || isRoleMissing}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13.5px] font-medium hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            {submitting ? '创建中…' : '添加节点'}
          </button>
        </div>
      </form>
    </div>
  );
};
