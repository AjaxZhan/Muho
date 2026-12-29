import { tr, getLocale } from '../i18n';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  X,
  Bot,
  Terminal,
  Plus,
  AlertCircle,
  GitBranch,
  SlidersHorizontal,
  Link2,
  RefreshCw,
  Search,
  Check,
  Loader2,
  FolderOpen,
  Lock,
  ChevronDown,
} from 'lucide-react';
import { getHarnessDotOptions, HARNESS_UI_META, resolveWebHarnessAlias } from '../config/harnesses';
import { HarnessClient, MuhoNode, TerminalLine } from '../types/muho';
import {
  AdoptTerminalInput,
  daemonApi,
  DaemonMachineInfo,
  HcLiveTerminalInfo,
  HerdrSpaceInfo,
} from '../api/daemonClient';
import { nowTimeStr } from '../utils/missionYaml';
import { Select, SelectOption } from './Select';
import { DirectoryPicker } from './DirectoryPicker';
import { ModelEffortFields } from './ModelEffortPicker';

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
  onAdopt?: (items: AdoptTerminalInput[]) => Promise<void> | void;
}

const HARNESS_OPTIONS: SelectOption[] = getHarnessDotOptions();

function suggestNodeIdForTerminal(term: HcLiveTerminalInfo, taken: Set<string>): string {
  const sanitizeCandidate = (raw?: string | null): string | null => {
    if (!raw) return null;
    const tokens = raw
      .trim()
      .split(/\s+/)
      .filter((t) => t && !t.startsWith('-'));
    if (tokens.length === 0) return null;
    const firstBase = tokens[0]?.split('/').pop() ?? '';
    if (
      tokens.length === 1 &&
      (/^(zsh|bash|sh|fish|node|bun|python3?)$/i.test(firstBase) ||
        resolveWebHarnessAlias(firstBase) !== null)
    ) {
      return null;
    }
    return tokens.join('_');
  };
  const cwdBase = term.cwd ? term.cwd.split('/').filter(Boolean).pop() : undefined;
  const firstArgBase = term.argv[0]?.split('/').pop()?.toLowerCase() ?? '';
  const clientHint = resolveWebHarnessAlias(firstArgBase) ?? undefined;
  const candidates = [
    term.herdrTag,
    sanitizeCandidate(term.name),
    cwdBase && clientHint ? `${cwdBase}-${clientHint}` : cwdBase,
    clientHint,
    `term_${term.address.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
  ];
  let base = '';
  for (const c of candidates) {
    if (!c) continue;
    const cleaned = c
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 36);
    if (cleaned && /^[a-zA-Z0-9_-]+$/.test(cleaned)) {
      base = cleaned;
      break;
    }
  }
  if (!base) {
    base = `term_${term.address.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  }
  if (!taken.has(base)) return base;
  let idx = 2;
  while (taken.has(`${base}_${idx}`)) idx += 1;
  return `${base}_${idx}`;
}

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
  onAdopt,
}) => {
  const [modalMode, setModalMode] = useState<'create' | 'adopt'>('create');
  const initialParent = existingNodes.find((n) => n.id === defaultParentId);
  const fallbackNode = initialParent ?? existingNodes[0];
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
  const [space, setSpace] = useState(fallbackNode?.hc.space ?? missionId);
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
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [role, setRole] = useState(tr('执行父节点委托的子任务并按需汇报结果'));
  const [spawnPermMode, setSpawnPermMode] = useState<'self' | 'custom' | 'all'>('self');
  const [customSpawnMachines, setCustomSpawnMachines] = useState<string[]>([]);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Adopt existing hc terminal state
  const [hcTerminals, setHcTerminals] = useState<HcLiveTerminalInfo[]>([]);
  const [discoveredSpaces, setDiscoveredSpaces] = useState<HerdrSpaceInfo[]>(herdrSpaces);
  const [loadingTerminals, setLoadingTerminals] = useState(false);
  const [adoptLoadError, setAdoptLoadError] = useState<string | null>(null);
  const [adoptSpaceFilter, setAdoptSpaceFilter] = useState<string>('');
  const [adoptQuery, setAdoptQuery] = useState('');
  const [unmanagedOnly, setUnmanagedOnly] = useState(true);
  const [selectedAddrs, setSelectedAddrs] = useState<string[]>([]);
  const [adoptNodeIds, setAdoptNodeIds] = useState<Record<string, string>>({});

  const fetchLiveHcTerminals = useCallback(async () => {
    if (!liveMode) return;
    setLoadingTerminals(true);
    setAdoptLoadError(null);
    try {
      const res = await daemonApi.listHcTerminals();
      setHcTerminals(res.terminals);
      if (res.herdrSpaces.length > 0) {
        setDiscoveredSpaces(res.herdrSpaces);
      }
    } catch (err) {
      setAdoptLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingTerminals(false);
    }
  }, [liveMode]);

  useEffect(() => {
    if (modalMode === 'adopt' && liveMode) {
      void fetchLiveHcTerminals();
    }
  }, [modalMode, liveMode, fetchLiveHcTerminals]);

  const filteredHcTerminals = useMemo(() => {
    const q = adoptQuery.trim().toLowerCase();
    return hcTerminals.filter((t) => {
      if (unmanagedOnly && t.managedBy) return false;
      if (
        adoptSpaceFilter &&
        t.herdrSpaceName !== adoptSpaceFilter &&
        t.herdrSpaceId !== adoptSpaceFilter
      ) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        t.address,
        t.machine,
        t.herdrSpaceName ?? '',
        t.herdrTag ?? '',
        t.name ?? '',
        t.title ?? '',
        t.cwd,
        t.argv.join(' '),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [hcTerminals, unmanagedOnly, adoptSpaceFilter, adoptQuery]);

  const adoptSpaceOptions = useMemo<SelectOption[]>(() => {
    const map = new Map<string, SelectOption>();
    map.set('', { value: '', label: tr('全部 Space') });
    for (const sp of discoveredSpaces) {
      map.set(sp.name, {
        value: sp.name,
        label: sp.name,
        dotClass: 'bg-emerald-500',
        meta: 'Herdr',
      });
    }
    for (const t of hcTerminals) {
      if (t.herdrSpaceName && !map.has(t.herdrSpaceName)) {
        map.set(t.herdrSpaceName, {
          value: t.herdrSpaceName,
          label: t.herdrSpaceName,
          dotClass: 'bg-sky-500',
        });
      }
    }
    return Array.from(map.values());
  }, [getLocale(), discoveredSpaces, hcTerminals]);

  const toggleSelectTerminal = (term: HcLiveTerminalInfo) => {
    if (term.managedBy) return;
    setSelectedAddrs((prev) => {
      if (prev.includes(term.address)) {
        return prev.filter((a) => a !== term.address);
      }
      setAdoptNodeIds((idMap) => {
        if (idMap[term.address]) return idMap;
        const taken = new Set<string>([
          ...existingNodes.map((n) => n.id),
          ...prev.map((a) => idMap[a]).filter((id): id is string => Boolean(id)),
        ]);
        return {
          ...idMap,
          [term.address]: suggestNodeIdForTerminal(term, taken),
        };
      });
      return [...prev, term.address];
    });
  };

  const adoptValidation = useMemo(() => {
    const existingSet = new Set(existingNodes.map((n) => n.id));
    const seen = new Set<string>();
    const errors: Record<string, string> = {};
    for (const addr of selectedAddrs) {
      const id = (adoptNodeIds[addr] ?? '').trim();
      if (!id) {
        errors[addr] = tr('节点 ID 不能为空');
      } else if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
        errors[addr] = tr('仅支持字母、数字、下划线和短横线');
      } else if (existingSet.has(id)) {
        errors[addr] = tr('ID「{0}」已存在', id);
      } else if (seen.has(id)) {
        errors[addr] = tr('ID「{0}」与所选其他终端重复', id);
      } else {
        seen.add(id);
      }
    }
    return {
      errors,
      hasErrors: Object.keys(errors).length > 0,
    };
  }, [getLocale(), selectedAddrs, adoptNodeIds, existingNodes]);

  const selectedParentNode = existingNodes.find((n) => n.id === parent) ?? null;
  const cleanId = nodeId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const isDuplicateId = !submitting && existingNodes.some((n) => n.id === cleanId);
  const isRoleMissing = !isTerminal && !role.trim();

  const parentOptions = useMemo<SelectOption[]>(
    () => [
      { value: '', label: tr('无（独立根节点）') },
      ...existingNodes.map((n) => ({
        value: n.id,
        label: n.id,
        meta: n.hc.machine,
      })),
    ],
    [getLocale(), existingNodes]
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
        map.set(n.hc.machine, {
          value: n.hc.machine,
          label: n.hc.machine,
          dotClass: 'bg-zinc-400',
        });
      }
    }
    if (machine && !map.has(machine)) {
      map.set(machine, { value: machine, label: machine, dotClass: 'bg-zinc-400', meta: tr('自定义') });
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
    if (modalMode === 'adopt') {
      if (submitting || selectedAddrs.length === 0 || adoptValidation.hasErrors || !onAdopt) return;
      setSubmitting(true);
      try {
        const termByAddr = new Map(hcTerminals.map((t) => [t.address, t]));
        const items: AdoptTerminalInput[] = selectedAddrs.map((addr) => {
          const t = termByAddr.get(addr);
          return {
            address: addr,
            node_id: (adoptNodeIds[addr] ?? '').trim(),
            parent: parent || null,
            space: t?.herdrSpaceName ?? undefined,
            tag: t?.herdrTag ?? undefined,
          };
        });
        await onAdopt(items);
      } finally {
        setSubmitting(false);
      }
      return;
    }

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

    const trimmedModel = model.trim();
    const trimmedEffort = effort.trim();
    const explicitConfig =
      trimmedModel || trimmedEffort
        ? {
            ...(trimmedModel ? { model: trimmedModel } : {}),
            ...(trimmedEffort ? { effort: trimmedEffort } : {}),
          }
        : undefined;

    const effectiveSpawnMachines: 'self' | 'all' | string[] =
      spawnPermMode === 'all'
        ? 'all'
        : spawnPermMode === 'custom' && customSpawnMachines.length > 0
          ? Array.from(new Set(customSpawnMachines))
          : 'self';

    const newNode: MuhoNode = {
      id: cleanId,
      description: description.trim() || (isTerminal ? tr('受管纯终端') : tr('派生智能体子节点')),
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
        description: inheritedFrom ? tr('继承自 {0}', inheritedFrom) : tr('节点工作区'),
      },
      agent: isTerminal
        ? null
        : {
            client,
            sessionId,
            role: role.trim(),
            ...(liveMode
              ? explicitConfig
                ? { config: explicitConfig }
                : {}
              : {
                  config: {
                    model: trimmedModel || HARNESS_UI_META[client].demoModel,
                    effort: trimmedEffort || 'medium',
                  },
                }),
          },
      ...(!isTerminal && effectiveSpawnMachines !== 'self'
        ? { permissions: { spawn_machines: effectiveSpawnMachines } }
        : {}),
      status: isTerminal ? (startupCommand.trim() ? 'working' : 'idle') : 'working',
      statusReason: isTerminal ? tr('纯终端就绪') : tr('已启动'),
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
    >
      <form
        onSubmit={handleSubmit}
        className={`w-full ${modalMode === 'adopt' ? 'max-w-xl' : 'max-w-lg'} rounded-2xl border border-strong bg-surface shadow-2xl overflow-hidden transition-all`}
      >
        <div className="flex items-center justify-between gap-3 border-b border-hairline px-6 py-4">
          <div className="flex items-center gap-3">
            <h3 className="text-[16px] font-semibold text-primary">{tr('添加节点')}</h3>
            {onAdopt && (
              <div
                role="tablist"
                aria-label={tr('添加节点方式')}
                className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-elevated p-1 text-[12px]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={modalMode === 'create'}
                  onClick={() => setModalMode('create')}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition-all cursor-pointer ${
                    modalMode === 'create'
                      ? 'border-hairline bg-surface text-primary shadow-xs'
                      : 'border-transparent text-secondary hover:bg-subtle hover:text-primary'
                  }`}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {tr('新建节点')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={modalMode === 'adopt'}
                  onClick={() => setModalMode('adopt')}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition-all cursor-pointer ${
                    modalMode === 'adopt'
                      ? 'border-hairline bg-surface text-primary shadow-xs'
                      : 'border-transparent text-secondary hover:bg-subtle hover:text-primary'
                  }`}
                >
                  <Link2 className="h-3.5 w-3.5" />
                  {tr('接入已有终端')}
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {modalMode === 'adopt' ? (
          <div className="p-5 space-y-3.5 text-[13px] max-h-[75vh] overflow-y-auto">
            {!liveMode ? (
              <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 text-[12.5px] text-amber-800 dark:text-amber-300">
                {tr('当前处于离线演示模式，需要连接 Muho Server 与 hc-core 后才能扫描并接入现有终端。')}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[160px]">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted" />
                    <input
                      value={adoptQuery}
                      onChange={(e) => setAdoptQuery(e.target.value)}
                      placeholder={tr('搜索地址、Tag、进程命令或路径…')}
                      className="h-8 w-full rounded-lg border border-hairline bg-canvas pl-8 pr-2.5 text-[12.5px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div className="w-36 shrink-0">
                    <Select
                      size="md"
                      value={adoptSpaceFilter}
                      options={adoptSpaceOptions}
                      onChange={setAdoptSpaceFilter}
                      className="w-full"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void fetchLiveHcTerminals()}
                    disabled={loadingTerminals}
                    title={tr('刷新活终端列表')}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-hairline bg-canvas px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingTerminals ? 'animate-spin' : ''}`} />
                    {tr('刷新')}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3 text-[12px]">
                  <label className="inline-flex items-center gap-1.5 text-secondary cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={unmanagedOnly}
                      onChange={(e) => setUnmanagedOnly(e.target.checked)}
                      className="accent-emerald-500"
                    />
                    <span>{tr('仅显示未接入终端')}</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-muted">{tr('挂载父节点')}</span>
                    <div className="w-40">
                      <Select
                        size="sm"
                        mono
                        value={parent}
                        options={parentOptions}
                        onChange={setParent}
                        className="w-full"
                      />
                    </div>
                  </div>
                </div>

                {adoptLoadError && (
                  <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-700 dark:text-rose-300">
                    {tr('读取 hc 终端失败：')}{adoptLoadError}
                  </div>
                )}

                <div className="rounded-xl border border-hairline bg-canvas divide-y divide-hairline max-h-64 overflow-y-auto">
                  {loadingTerminals && hcTerminals.length === 0 ? (
                    <div className="flex items-center justify-center gap-2 py-10 text-secondary">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{tr('正在扫描 hc-core 活跃终端…')}</span>
                    </div>
                  ) : filteredHcTerminals.length === 0 ? (
                    <div className="py-10 text-center text-[12.5px] text-muted">
                      {tr('没有找到符合条件的活跃 hc 终端')}
                    </div>
                  ) : (
                    filteredHcTerminals.map((term) => {
                      const isSelected = selectedAddrs.includes(term.address);
                      const isLocked = Boolean(term.managedBy);
                      const cmdPreview =
                        term.title?.trim() ||
                        (term.argv.length > 0 ? term.argv.join(' ') : '') ||
                        term.name ||
                        'shell';
                      return (
                        <button
                          key={term.address}
                          type="button"
                          disabled={isLocked}
                          onClick={() => toggleSelectTerminal(term)}
                          className={`w-full text-left px-3.5 py-2.5 flex items-start gap-3 transition-colors ${
                            isLocked
                              ? 'opacity-55 cursor-not-allowed'
                              : isSelected
                                ? 'bg-accent-soft cursor-pointer'
                                : 'hover:bg-elevated cursor-pointer'
                          }`}
                        >
                          <div
                            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                              isLocked
                                ? 'border-hairline bg-elevated text-muted'
                                : isSelected
                                  ? 'border-accent bg-accent text-white'
                                  : 'border-strong bg-surface'
                            }`}
                          >
                            {isLocked ? (
                              <Lock className="h-2.5 w-2.5" />
                            ) : isSelected ? (
                              <Check className="h-3 w-3" />
                            ) : null}
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center flex-wrap gap-1.5">
                              <code className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[11px] font-semibold text-primary">
                                {term.address}
                              </code>
                              <span className="rounded border border-hairline bg-surface px-1.5 py-0.5 font-mono-code text-[10.5px] text-secondary">
                                {term.machine}
                              </span>
                              {(term.herdrSpaceName || term.herdrTag) && (
                                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono-code text-[10.5px] text-emerald-700 dark:text-emerald-300">
                                  {term.herdrSpaceName ?? 'default'}
                                  {term.herdrTag ? ` / ${term.herdrTag}` : ''}
                                </span>
                              )}
                              {term.managedBy && (
                                <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono-code text-[10.5px] text-amber-800 dark:text-amber-300">
                                  {tr('已归属')} {term.managedBy.missionId}
                                  {term.managedBy.nodeId ? `:${term.managedBy.nodeId}` : ''}
                                </span>
                              )}
                            </div>
                            <div className="truncate text-[12px] text-primary">{cmdPreview}</div>
                            <div className="flex items-center gap-1 truncate font-mono-code text-[11px] text-muted">
                              <FolderOpen className="h-3 w-3 shrink-0" />
                              <span className="truncate">{term.cwd}</span>
                            </div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>

                {selectedAddrs.length > 0 && (
                  <div className="rounded-xl border border-hairline bg-rail p-3 space-y-2">
                    <div className="flex items-center justify-between text-[11.5px] font-medium text-secondary">
                      <span>{tr('已选终端（将无损接入，不中断进程，保留原 Herdr 分组）')}</span>
                      <span className="font-mono-code text-primary">{selectedAddrs.length} {tr('个')}</span>
                    </div>
                    <div className="space-y-1.5">
                      {selectedAddrs.map((addr) => {
                        const err = adoptValidation.errors[addr];
                        return (
                          <div key={addr} className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <code className="w-24 shrink-0 truncate font-mono-code text-[11.5px] text-secondary">
                                {addr}
                              </code>
                              <input
                                value={adoptNodeIds[addr] ?? ''}
                                onChange={(e) =>
                                  setAdoptNodeIds((prev) => ({
                                    ...prev,
                                    [addr]: e.target.value,
                                  }))
                                }
                                placeholder={tr('节点 ID')}
                                className={`h-7 flex-1 rounded-lg border bg-surface px-2 font-mono-code text-[12px] text-primary focus:outline-none ${
                                  err
                                    ? 'border-rose-500 focus:border-rose-500'
                                    : 'border-hairline focus:border-accent'
                                }`}
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedAddrs((prev) => prev.filter((a) => a !== addr))
                                }
                                className="rounded p-1 text-muted hover:bg-elevated hover:text-primary cursor-pointer"
                                title={tr('取消选择')}
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                            {err && (
                              <div className="pl-26 flex items-center gap-1 text-[10.5px] text-rose-600 dark:text-rose-400">
                                <AlertCircle className="h-3 w-3" />
                                {err}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
        <div className="p-6 space-y-4 text-[13.5px] max-h-[75vh] overflow-y-auto">
          {/* Node type switcher */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setIsTerminal(false)}
              className={`flex items-center justify-center gap-2 rounded-xl border p-2.5 font-medium transition-colors cursor-pointer ${
                !isTerminal
                  ? 'border-accent bg-accent-soft text-primary'
                  : 'border-hairline bg-surface text-secondary hover:bg-rail hover:text-primary'
              }`}
            >
              <Bot className="h-4 w-4 text-accent" />
              {tr('智能体节点')}
            </button>
            <button
              type="button"
              onClick={() => setIsTerminal(true)}
              className={`flex items-center justify-center gap-2 rounded-xl border p-2.5 font-medium transition-colors cursor-pointer ${
                isTerminal
                  ? 'border-violet-500/50 bg-violet-500/12 text-primary'
                  : 'border-hairline bg-surface text-secondary hover:bg-rail hover:text-primary'
              }`}
            >
              <Terminal className="h-4 w-4 text-violet-600 dark:text-violet-400" />
              {tr('纯终端')}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-muted mb-1">{tr('节点 ID')}</label>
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
                  {tr('ID「{0}」已存在', cleanId)}
                </div>
              )}
            </div>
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
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-muted mb-1">{tr('工作目录')}</label>
              <DirectoryPicker
                value={workspacePath}
                machine={machine}
                liveMode={liveMode}
                disabled={isTerminal && inheritFromParent && Boolean(selectedParentNode)}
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
                <label className="block text-[11px] text-muted mb-1">{tr('启动命令（可选）')}</label>
                <input
                  value={startupCommand}
                  onChange={(e) => setStartupCommand(e.target.value)}
                  placeholder={tr('例如：nvidia-smi')}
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
                {tr('继承父节点')} <code className="font-mono-code">{selectedParentNode.id}</code> {tr('工作目录')}
              </span>
            </label>
          )}

          {!isTerminal && (
            <div className="grid grid-cols-2 gap-3">
              <ModelEffortFields
                client={client}
                model={model}
                effort={effort}
                liveMode={liveMode}
                allowEmptyModel
                modelLabel={tr('模型')}
                effortLabel="Effort"
                size="sm"
                onChangeModel={setModel}
                onChangeEffort={setEffort}
              />
            </div>
          )}

          {!isTerminal && (
            <div>
              <label className="block text-[11px] text-muted mb-1">{tr('角色说明')}</label>
              <input
                value={role}
                onChange={(e) => setRole(e.target.value)}
                className="h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-primary focus:border-accent focus:outline-none"
              />
            </div>
          )}

          {!isTerminal && (
            <div className="rounded-xl border border-hairline bg-rail p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-medium text-secondary">
                  {tr('允许开终端/派生的设备')}
                </label>
                <span className="text-[10.5px] text-muted">
                  {tr('默认仅限节点所在设备')}
                </span>
              </div>
              <div className="inline-flex h-7 w-full items-center gap-0.5 rounded-lg border border-hairline bg-surface p-0.5 text-[11px]">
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
          )}

          {/* Collapsible Advanced Options */}
          <div className="rounded-xl border border-hairline bg-rail overflow-hidden">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              className="flex w-full items-center justify-between gap-3 px-3 py-2 text-[12px] font-medium text-secondary hover:text-primary transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap">
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-muted" />
                <span>{tr('更多选项')}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 min-w-0">
                {!showAdvanced && (
                  <span className="truncate font-mono-code text-[11px] font-normal text-muted">
                    {[
                      parent || 'root',
                      space.trim(),
                      !isTerminal && isolation === 'git-worktree' ? 'worktree' : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${
                    showAdvanced ? 'rotate-180' : ''
                  }`}
                />
              </span>
            </button>

            {showAdvanced && (
              <div className="border-t border-hairline p-3 space-y-2.5">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10.5px] text-muted mb-1">{tr('父节点')}</label>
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
                      <label className="block text-[10.5px] text-muted mb-1">{tr('工作区隔离')}</label>
                      <div className="inline-flex h-7 w-full items-center gap-0.5 rounded-lg border border-hairline bg-surface p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setIsolation('none')}
                          className={`flex-1 h-full rounded-md font-medium cursor-pointer transition-colors ${
                            isolation === 'none'
                              ? 'bg-elevated text-primary'
                              : 'text-secondary hover:text-primary'
                          }`}
                        >
                          {tr('共享目录')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsolation('git-worktree')}
                          className={`flex-1 h-full rounded-md font-medium cursor-pointer transition-colors ${
                            isolation === 'git-worktree'
                              ? 'bg-accent-soft text-accent'
                              : 'text-secondary hover:text-primary'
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
                      customPlaceholder={tr('输入 Space 名…')}
                      onChange={setSpace}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[10.5px] text-muted mb-1">Herdr tag</label>
                    <input
                      value={tag}
                      onChange={(e) => setTag(e.target.value)}
                      placeholder={cleanId || tr('默认同节点 ID')}
                      className="h-7 w-full rounded-lg border border-hairline bg-surface px-2 font-mono-code text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[10.5px] text-muted mb-1">{tr('职责简述（可选）')}</label>
                  <input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder={tr('用于拓扑卡片展示')}
                    className="h-7 w-full rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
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
        )}

        <div className="flex items-center justify-end gap-2 border-t border-hairline bg-rail px-5 py-3">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="h-9 rounded-lg border border-hairline bg-surface px-4 text-[13.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer disabled:opacity-40"
          >
            {tr('取消')}
          </button>
          {modalMode === 'adopt' ? (
            <button
              type="submit"
              disabled={
                submitting ||
                !liveMode ||
                selectedAddrs.length === 0 ||
                adoptValidation.hasErrors
              }
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13.5px] font-medium hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <Link2 className="h-4 w-4" />
              {submitting
                ? tr('接入中…')
                : tr('接入所选终端{0}', selectedAddrs.length > 0 ? ` (${selectedAddrs.length})` : '')}
            </button>
          ) : (
            <button
              type="submit"
              disabled={submitting || !cleanId || isDuplicateId || isRoleMissing}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13.5px] font-medium hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              {submitting ? tr('创建中…') : tr('添加节点')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
};
