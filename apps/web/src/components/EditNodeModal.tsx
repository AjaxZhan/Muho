import { tr, getLocale } from '../i18n';
import React, { useMemo, useState } from 'react';
import { X, Save, Bot, Terminal, Check } from 'lucide-react';
import { getHarnessDotOptions } from '../config/harnesses';
import { HarnessClient, MuhoNode, nodeDisplayName } from '../types/muho';
import { DaemonMachineInfo, HerdrSpaceInfo } from '../api/daemonClient';
import { Select, SelectOption } from './Select';
import { DirectoryPicker } from './DirectoryPicker';
import { ModelEffortFields } from './ModelEffortPicker';

export interface NodeUpdatePayload {
  name?: string | null;
  description: string;
  parent: string | null;
  hc: { machine: string; space: string; tag: string };
  workspace: { path: string; isolation: 'none' | 'git-worktree' };
  agent?: {
    client: HarnessClient;
    role: string;
    config?: { model?: string; effort?: string };
  };
  permissions?: { spawn_machines: 'self' | 'all' | string[] } | null;
  restart?: boolean;
}

interface EditNodeModalProps {
  missionId: string;
  node: MuhoNode;
  existingNodes: MuhoNode[];
  liveMode?: boolean;
  availableMachines?: DaemonMachineInfo[];
  herdrSpaces?: HerdrSpaceInfo[];
  onClose: () => void;
  onSave: (nodeId: string, patch: NodeUpdatePayload) => Promise<void> | void;
}

const HARNESS_OPTIONS: SelectOption[] = getHarnessDotOptions();

function collectDescendants(rootId: string, nodes: MuhoNode[]): Set<string> {
  const blocked = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of nodes) {
      if (n.parent && blocked.has(n.parent) && !blocked.has(n.id)) {
        blocked.add(n.id);
        changed = true;
      }
    }
  }
  return blocked;
}

export const EditNodeModal: React.FC<EditNodeModalProps> = ({
  missionId,
  node,
  existingNodes,
  liveMode = false,
  availableMachines = [],
  herdrSpaces = [],
  onClose,
  onSave,
}) => {
  const isTerminal = node.agent === null;
  const [name, setName] = useState(node.name ?? '');
  const [description, setDescription] = useState(node.description);
  const [parent, setParent] = useState(node.parent ?? '');
  const [machine, setMachine] = useState(node.hc.machine);
  const [space, setSpace] = useState(node.hc.space);
  const [tag, setTag] = useState(node.hc.tag);
  const [workspacePath, setWorkspacePath] = useState(node.workspace.path);
  const [isolation, setIsolation] = useState<'none' | 'git-worktree'>(
    node.workspace.isolation ?? 'none'
  );
  const [client, setClient] = useState<HarnessClient>(node.agent?.client ?? 'codex');
  const [model, setModel] = useState(node.agent?.config?.model ?? '');
  const [effort, setEffort] = useState(node.agent?.config?.effort ?? '');
  const [role, setRole] = useState(node.agent?.role ?? '');
  const initialSpawnPerm = node.permissions?.spawn_machines ?? 'self';
  const [spawnPermMode, setSpawnPermMode] = useState<'self' | 'custom' | 'all'>(
    initialSpawnPerm === 'all'
      ? 'all'
      : Array.isArray(initialSpawnPerm)
        ? 'custom'
        : 'self'
  );
  const [customSpawnMachines, setCustomSpawnMachines] = useState<string[]>(
    Array.isArray(initialSpawnPerm) ? initialSpawnPerm : [node.hc.machine]
  );
  const [restartOnSave, setRestartOnSave] = useState(true);
  const [saving, setSaving] = useState(false);

  const blockedParents = useMemo(
    () => collectDescendants(node.id, existingNodes),
    [node.id, existingNodes]
  );

  const parentOptions = useMemo<SelectOption[]>(
    () => [
      { value: '', label: tr('无（独立根节点）') },
      ...existingNodes
        .filter((n) => !blockedParents.has(n.id))
        .map((n) => {
          const displayName = nodeDisplayName(n);
          return {
            value: n.id,
            label: displayName !== n.id ? `${displayName} (${n.id})` : n.id,
            meta: n.hc.machine,
          };
        }),
    ],
    [getLocale(), existingNodes, blockedParents]
  );

  const machineOptions = useMemo<SelectOption[]>(() => {
    const map = new Map<string, SelectOption>();
    map.set('local', { value: 'local', label: 'local', dotClass: 'bg-emerald-500', meta: tr('本机') });
    for (const m of availableMachines) {
      map.set(m.name, {
        value: m.name,
        label: m.name,
        dotClass: m.state === 'connected' ? 'bg-emerald-500' : 'bg-rose-500',
        meta: m.state === 'connected' ? tr('在线') : m.state,
      });
    }
    for (const n of existingNodes) {
      if (n.hc.machine && !map.has(n.hc.machine)) {
        map.set(n.hc.machine, { value: n.hc.machine, label: n.hc.machine, dotClass: 'bg-zinc-400' });
      }
    }
    if (machine.trim() && !map.has(machine.trim())) {
      map.set(machine.trim(), {
        value: machine.trim(),
        label: machine.trim(),
        dotClass: 'bg-zinc-400',
        meta: tr('自定义'),
      });
    }
    return Array.from(map.values());
  }, [getLocale(), availableMachines, existingNodes, machine]);

  const spaceOptions = useMemo<SelectOption[]>(() => {
    const map = new Map<string, SelectOption>();
    const missionHasLiveHerdrSpace = herdrSpaces.some((sp) => sp.name === missionId);
    map.set(missionId, {
      value: missionId,
      label: missionId,
      dotClass: missionHasLiveHerdrSpace ? 'bg-emerald-500' : 'bg-zinc-400',
      meta: missionHasLiveHerdrSpace ? 'Herdr App' : 'Mission',
    });
    for (const sp of herdrSpaces) {
      if (!map.has(sp.name)) {
        map.set(sp.name, {
          value: sp.name,
          label: sp.name,
          dotClass: 'bg-emerald-500',
          meta: 'Herdr App',
        });
      }
    }
    if (space.trim() && !map.has(space.trim())) {
      map.set(space.trim(), {
        value: space.trim(),
        label: space.trim(),
        dotClass: 'bg-zinc-400',
        meta: tr('自定义'),
      });
    }
    return Array.from(map.values());
  }, [getLocale(), herdrSpaces, missionId, space]);

  const machineChanged = machine.trim() !== node.hc.machine;
  const clientChanged = !isTerminal && client !== (node.agent?.client ?? 'codex');
  const modelChanged = !isTerminal && model.trim() !== (node.agent?.config?.model ?? '');
  const effortChanged = !isTerminal && effort !== (node.agent?.config?.effort ?? '');
  const targetPath = workspacePath.trim() || node.workspace.path;
  const workspaceChanged =
    targetPath !== node.workspace.path || isolation !== (node.workspace.isolation ?? 'none');
  const agentRuntimeChanged = clientChanged || modelChanged || effortChanged || workspaceChanged;
  const isRoleMissing = !isTerminal && !role.trim();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || isRoleMissing) return;
    setSaving(true);
    try {
      await onSave(node.id, {
        name: name.trim() || null,
        description: description.trim() || (isTerminal ? tr('受管纯终端') : tr('智能体节点')),
        parent: parent || null,
        hc: {
          machine: machine.trim() || 'local',
          space: space.trim() || missionId,
          tag: tag.trim() || node.id,
        },
        workspace: {
          path: targetPath,
          isolation: isTerminal ? 'none' : isolation,
        },
        ...(isTerminal
          ? {}
          : {
              agent: {
                client,
                role: role.trim(),
                config: {
                  model: model.trim(),
                  effort,
                },
              },
              permissions:
                spawnPermMode === 'all'
                  ? { spawn_machines: 'all' as const }
                  : spawnPermMode === 'custom' && customSpawnMachines.length > 0
                    ? { spawn_machines: Array.from(new Set(customSpawnMachines)) }
                    : { spawn_machines: 'self' as const },
              restart: liveMode && agentRuntimeChanged && restartOnSave,
            }),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-2xl border border-strong bg-surface shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-hairline px-6 py-4">
          <div className="flex items-center gap-2">
            {isTerminal ? (
              <Terminal className="h-4 w-4 text-violet-600 dark:text-violet-400" />
            ) : (
              <Bot className="h-4 w-4 text-accent" />
            )}
            <h3 className="text-[16px] font-semibold text-primary">
              {tr('编辑节点')} <code className="font-mono-code text-[14.5px]">{node.id}</code>
            </h3>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-4 text-[13.5px] max-h-[75vh] overflow-y-auto">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-[11px] text-muted">{tr('节点名称（显示名）')}</label>
              <span className="text-[10.5px] text-muted">
                ID <code className="font-mono-code">{node.id}</code> {tr('不可变')}
              </span>
            </div>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={node.id}
              className="h-9 w-full rounded-lg border border-hairline bg-canvas px-3 text-primary placeholder:text-muted focus:border-accent focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] text-muted mb-1">{tr('职责简述')}</label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="h-9 w-full rounded-lg border border-hairline bg-canvas px-3 text-primary focus:border-accent focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-muted mb-1">{tr('运行机器')}</label>
              <Select
                size="md"
                mono
                value={machine}
                options={machineOptions}
                allowCustom
                customPlaceholder={tr('输入机器名…')}
                onChange={setMachine}
                className="w-full"
              />
            </div>
            <div>
              <label className="block text-[11px] text-muted mb-1">{tr('父节点')}</label>
              <Select
                size="md"
                mono
                value={parent}
                options={parentOptions}
                onChange={setParent}
                className="w-full"
              />
            </div>
          </div>

          {machineChanged && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-800 dark:text-amber-300">
              {tr('变更运行机器后需在 Reconcile 中重建终端生效。')}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-muted mb-1">{tr('工作目录')}</label>
              <DirectoryPicker
                value={workspacePath}
                machine={machine}
                liveMode={liveMode}
                onChange={setWorkspacePath}
              />
            </div>
            {!isTerminal ? (
              <div>
                <label className="block text-[11px] text-muted mb-1">Harness</label>
                <Select
                  size="md"
                  value={client}
                  options={HARNESS_OPTIONS}
                  onChange={(v) => {
                    const next = v as HarnessClient;
                    if (next !== client) {
                      setClient(next);
                      setModel('');
                      setEffort('');
                    }
                  }}
                  className="w-full"
                />
              </div>
            ) : (
              <div>
                <label className="block text-[11px] text-muted mb-1">Herdr tag</label>
                <input
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  className="h-9 w-full rounded-lg border border-hairline bg-canvas px-3 font-mono-code text-primary focus:border-accent focus:outline-none"
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-muted mb-1">Herdr Space</label>
              <Select
                size="md"
                mono
                value={space}
                options={spaceOptions}
                allowCustom
                customPlaceholder={tr('输入 Space 名…')}
                onChange={setSpace}
                className="w-full"
              />
            </div>
            {!isTerminal ? (
              <div>
                <label className="block text-[11px] text-muted mb-1">Herdr tag</label>
                <input
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  className="h-9 w-full rounded-lg border border-hairline bg-canvas px-3 font-mono-code text-primary focus:border-accent focus:outline-none"
                />
              </div>
            ) : (
              <div />
            )}
          </div>

          {!isTerminal && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <ModelEffortFields
                  client={client}
                  model={model}
                  effort={effort}
                  liveMode={liveMode}
                  allowEmptyModel
                  modelLabel={tr('模型')}
                  effortLabel="Effort"
                  size="md"
                  onChangeModel={setModel}
                  onChangeEffort={setEffort}
                />
              </div>

              {agentRuntimeChanged && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-[12px] text-amber-900 dark:text-amber-200 space-y-2">
                  <div>
                    {clientChanged
                      ? tr('切换 Harness 将自动清空原会话 ID 并以新 Harness 重新启动（不影响看板与通信账本）。')
                      : workspaceChanged
                        ? tr('重启节点后，Agent 将在新的工作区中运行。')
                        : tr('变更模型或 Effort 需要重启当前节点终端后生效。')}
                  </div>
                  {liveMode && (
                    <label className="inline-flex items-center gap-2 cursor-pointer text-[12px] font-medium">
                      <input
                        type="checkbox"
                        checked={restartOnSave}
                        onChange={(e) => setRestartOnSave(e.target.checked)}
                        className="h-3.5 w-3.5 cursor-pointer"
                      />
                      <span>{tr('保存后立即重启节点生效')}</span>
                    </label>
                  )}
                </div>
              )}

              <div>
                <label className="block text-[11px] text-muted mb-1">{tr('角色说明')}</label>
                <input
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  className="h-9 w-full rounded-lg border border-hairline bg-canvas px-3 text-primary focus:border-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-muted mb-1">{tr('工作区隔离')}</label>
                <div className="inline-flex h-9 w-full rounded-lg border border-hairline bg-elevated/40 p-0.5 text-[12.5px]">
                  <button
                    type="button"
                    onClick={() => setIsolation('none')}
                    className={`flex-1 rounded-md font-medium cursor-pointer ${
                      isolation === 'none' ? 'bg-surface text-primary shadow-2xs' : 'text-secondary'
                    }`}
                  >
                    {tr('共享目录')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsolation('git-worktree')}
                    className={`flex-1 rounded-md font-medium cursor-pointer ${
                      isolation === 'git-worktree'
                        ? 'bg-surface text-primary shadow-2xs'
                        : 'text-secondary'
                    }`}
                  >
                    git-worktree
                  </button>
                </div>
              </div>
              <div className="rounded-xl border border-hairline bg-rail p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] font-medium text-secondary">
                    {tr('允许开终端/派生的设备')}
                  </label>
                  <span className="text-[10.5px] text-muted">
                    {tr('默认仅限节点所在设备')}
                  </span>
                </div>
                <div className="inline-flex h-8 w-full items-center gap-0.5 rounded-lg border border-hairline bg-surface p-0.5 text-[11.5px]">
                  <button
                    type="button"
                    onClick={() => setSpawnPermMode('self')}
                    className={`flex-1 h-full rounded-md font-medium cursor-pointer transition-colors ${
                      spawnPermMode === 'self'
                        ? 'bg-elevated text-primary'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    {tr('仅当前设备')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSpawnPermMode('custom');
                      if (customSpawnMachines.length === 0) {
                        setCustomSpawnMachines([machine.trim() || 'local']);
                      }
                    }}
                    className={`flex-1 h-full rounded-md font-medium cursor-pointer transition-colors ${
                      spawnPermMode === 'custom'
                        ? 'bg-accent-soft text-accent'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    {tr('指定设备')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSpawnPermMode('all')}
                    className={`flex-1 h-full rounded-md font-medium cursor-pointer transition-colors ${
                      spawnPermMode === 'all'
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    {tr('全部设备')}
                  </button>
                </div>
                {spawnPermMode === 'custom' && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {machineOptions.map((opt) => {
                      const checked = customSpawnMachines.includes(opt.value);
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() =>
                            setCustomSpawnMachines((prev) =>
                              prev.includes(opt.value)
                                ? prev.filter((m) => m !== opt.value)
                                : [...prev, opt.value]
                            )
                          }
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono-code text-[11px] transition-colors cursor-pointer ${
                            checked
                              ? 'border-accent bg-accent-soft text-accent'
                              : 'border-hairline bg-surface text-secondary hover:text-primary'
                          }`}
                        >
                          {checked && <Check className="h-3 w-3" />}
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-hairline bg-elevated/40 px-5 py-3">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="h-9 rounded-lg border border-hairline bg-surface px-4 text-[13.5px] text-secondary hover:text-primary cursor-pointer disabled:opacity-40"
          >
            {tr('取消')}
          </button>
          <button
            type="submit"
            disabled={saving || isRoleMissing}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13.5px] font-medium hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? tr('保存中…') : tr('保存修改')}
          </button>
        </div>
      </form>
    </div>
  );
};
