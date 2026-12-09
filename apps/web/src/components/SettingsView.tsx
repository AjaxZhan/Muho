import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Search,
  X,
  Cpu,
  Bot,
  SlidersHorizontal,
  Palette,
  Server,
  FolderCog,
  Archive,
  FileCode2,
  Plus,
  Pencil,
  Trash2,
  RefreshCw,
  CheckCircle2,
  Save,
  RotateCcw,
} from 'lucide-react';
import {
  ArchivedSessionItem,
  GlobalModelProfile,
  HarnessClient,
  Mission,
  ThemeId,
} from '../types/muho';
import { daemonApi, DaemonMachineInfo } from '../api/daemonClient';
import { ThemePicker } from './ThemePicker';

export type SettingsSectionId =
  | 'models'
  | 'harnesses'
  | 'scheduler'
  | 'appearance'
  | 'machines'
  | 'storage'
  | 'archives'
  | 'skills';

interface SettingsNavItem {
  id: SettingsSectionId;
  group: 'AI 能力' | '通用设置' | '工作流程';
  label: string;
  keywords: string;
  icon: React.ReactNode;
  badge?: string;
}

const NAV_ITEMS: SettingsNavItem[] = [
  {
    id: 'models',
    group: 'AI 能力',
    label: '模型目录',
    keywords: 'model effort provider codex claude agy pi opencode kimi 模型 描述',
    icon: <Cpu className="h-4 w-4" />,
  },
  {
    id: 'harnesses',
    group: 'AI 能力',
    label: '代理与 Harness',
    keywords: 'codex claude agy pi opencode kimi cli resume hooks 代理',
    icon: <Bot className="h-4 w-4" />,
  },
  {
    id: 'scheduler',
    group: 'AI 能力',
    label: '调度与自愈',
    keywords: 'scheduler dispatcher recovery auto resume 断网 休眠 并发',
    icon: <SlidersHorizontal className="h-4 w-4" />,
  },
  {
    id: 'appearance',
    group: '通用设置',
    label: '外观与主题',
    keywords: 'theme dark light appearance 主题 外观',
    icon: <Palette className="h-4 w-4" />,
  },
  {
    id: 'machines',
    group: '通用设置',
    label: '机器与跨机隧道',
    keywords: 'hc machine ssh tunnel tailnet 机器 隧道',
    icon: <Server className="h-4 w-4" />,
  },
  {
    id: 'storage',
    group: '通用设置',
    label: '工作区与清理',
    keywords: 'muho home trash worktree ephemeral 存储 清理',
    icon: <FolderCog className="h-4 w-4" />,
  },
  {
    id: 'archives',
    group: '工作流程',
    label: '会话归档搜索',
    keywords: 'archive session restore resume 归档 会话 搜索',
    icon: <Archive className="h-4 w-4" />,
  },
  {
    id: 'skills',
    group: '工作流程',
    label: '全局 Skill 与规则',
    keywords: 'skill agents.md kanban spec 规则 规范',
    icon: <FileCode2 className="h-4 w-4" />,
  },
];

const DEFAULT_DEMO_MODELS: GlobalModelProfile[] = [
  {
    id: 'codex-light',
    client: 'codex',
    model_name: 'gpt-5-mini',
    effort: 'low',
    description: '适合文档小修、补单测、局部脚本修改等改动面小且明确的轻量任务',
  },
  {
    id: 'codex-standard',
    client: 'codex',
    model_name: 'gpt-5-codex',
    effort: 'medium',
    description: '适合常规功能实现、多文件重构与常规 Bug 修复',
  },
  {
    id: 'codex-deep',
    client: 'codex',
    model_name: 'gpt-5-codex',
    effort: 'high',
    description: '适合大型新功能设计、跨模块架构改动、疑难排障与核心实验',
  },
];

interface SettingsViewProps {
  daemonConnected: boolean;
  theme: ThemeId;
  missions: Mission[];
  initialSection?: SettingsSectionId;
  onChangeTheme: (theme: ThemeId) => void;
  onClose: () => void;
  onEditMission?: (missionId: string) => void;
  onRestoreArchive?: (archive: ArchivedSessionItem) => void;
  onNotify?: (title: string, description?: string, tone?: 'info' | 'success' | 'warning') => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  daemonConnected,
  theme,
  missions,
  initialSection = 'models',
  onChangeTheme,
  onClose,
  onEditMission,
  onRestoreArchive,
  onNotify,
}) => {
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [navSearch, setNavSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  // Global Model Catalog state
  const [models, setModels] = useState<GlobalModelProfile[]>(DEFAULT_DEMO_MODELS);
  const [loadingModels, setLoadingModels] = useState(false);
  const [showAddModel, setShowAddModel] = useState(false);
  const [newModelId, setNewModelId] = useState('');
  const [newModelClient, setNewModelClient] = useState<HarnessClient>('codex');
  const [newModelName, setNewModelName] = useState('');
  const [newModelEffort, setNewModelEffort] = useState<'low' | 'medium' | 'high'>('medium');
  const [newModelDesc, setNewModelDesc] = useState('');

  // Harnesses & Machines state
  const [harnesses, setHarnesses] = useState<
    Array<{
      client: HarnessClient;
      resumeSyntax: string;
      capabilities: Record<string, boolean>;
      providerMode: string;
    }>
  >([]);
  const [machines, setMachines] = useState<DaemonMachineInfo[]>([]);
  const [muhoHome, setMuhoHome] = useState('~/.muho');

  // Global AGENTS.md & SKILL.md
  const [globalAgentsMd, setGlobalAgentsMd] = useState('');
  const [globalSkillMd, setGlobalSkillMd] = useState('');
  const [savingGlobalDocs, setSavingGlobalDocs] = useState(false);

  // Archived sessions
  const [archives, setArchives] = useState<ArchivedSessionItem[]>([]);
  const [archiveQuery, setArchiveQuery] = useState('');
  const [archiveClientFilter, setArchiveClientFilter] = useState<string>('ALL');
  const [loadingArchives, setLoadingArchives] = useState(false);
  const [previewArchiveId, setPreviewArchiveId] = useState<string | null>(null);
  const [previewTurns, setPreviewTurns] = useState<
    Array<{ index: number; role: string; text: string }>
  >([]);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  // ⌘F focuses settings search, Esc closes settings view
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const loadSettingsData = async () => {
    if (!daemonConnected) return;
    setLoadingModels(true);
    try {
      const [mRes, hRes, agRes, skRes] = await Promise.all([
        daemonApi.listModels(),
        daemonApi.getHarnesses(),
        daemonApi.getGlobalAgentsMd(),
        daemonApi.getGlobalSkill(),
      ]);
      setModels(mRes.models);
      setHarnesses(hRes.harnesses);
      setMachines(hRes.machines);
      setMuhoHome(hRes.muhoHome);
      setGlobalAgentsMd(agRes.content);
      setGlobalSkillMd(skRes.content);
    } catch {
      // Keep local defaults on transient fetch failure
    } finally {
      setLoadingModels(false);
    }
  };

  const loadArchives = async () => {
    if (!daemonConnected) return;
    setLoadingArchives(true);
    try {
      const res = await daemonApi.listArchives({
        q: archiveQuery.trim() || undefined,
        client: archiveClientFilter === 'ALL' ? undefined : archiveClientFilter,
      });
      setArchives(res.archives ?? []);
    } catch {
      setArchives([]);
    } finally {
      setLoadingArchives(false);
    }
  };

  useEffect(() => {
    void loadSettingsData();
  }, [daemonConnected]);

  useEffect(() => {
    if (section === 'archives') {
      void loadArchives();
    }
  }, [section, daemonConnected, archiveQuery, archiveClientFilter]);

  const filteredNav = useMemo(() => {
    const q = navSearch.trim().toLowerCase();
    if (!q) return NAV_ITEMS;
    return NAV_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q),
    );
  }, [navSearch]);

  const groups: Array<'AI 能力' | '通用设置' | '工作流程'> = ['AI 能力', '通用设置', '工作流程'];
  const activeNav = NAV_ITEMS.find((n) => n.id === section) ?? NAV_ITEMS[0];

  const handleAddModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newModelId.trim() || !newModelName.trim()) return;
    const profile: GlobalModelProfile = {
      id: newModelId.trim(),
      client: newModelClient,
      model_name: newModelName.trim(),
      effort: newModelEffort,
      description: newModelDesc.trim(),
    };
    if (daemonConnected) {
      try {
        const res = await daemonApi.upsertModel(profile);
        setModels(res.models);
        onNotify?.('已保存模型配置', `${profile.client}/${profile.model_name} [${profile.effort}]`, 'success');
      } catch (err) {
        onNotify?.('保存失败', err instanceof Error ? err.message : String(err), 'warning');
        return;
      }
    } else {
      setModels((prev) => [...prev.filter((m) => m.id !== profile.id), profile]);
    }
    setNewModelId('');
    setNewModelName('');
    setNewModelDesc('');
    setShowAddModel(false);
  };

  const handleDeleteModel = async (id: string) => {
    if (daemonConnected) {
      try {
        const res = await daemonApi.deleteModel(id);
        setModels(res.catalog.models);
        onNotify?.('已移除模型配置', id, 'info');
      } catch (err) {
        onNotify?.('删除失败', err instanceof Error ? err.message : String(err), 'warning');
      }
    } else {
      setModels((prev) => prev.filter((m) => m.id !== id));
    }
  };

  const handleSaveGlobalDocs = async () => {
    if (!daemonConnected) {
      onNotify?.('演示模式', '连接真实 Muho Daemon 后可落盘保存', 'info');
      return;
    }
    setSavingGlobalDocs(true);
    try {
      await Promise.all([
        daemonApi.saveGlobalAgentsMd(globalAgentsMd),
        daemonApi.saveGlobalSkill(globalSkillMd),
      ]);
      onNotify?.('已保存全局规则与 Skill', '后续 Reconcile / Sync 将自动差量同步至节点', 'success');
    } catch (err) {
      onNotify?.('保存失败', err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setSavingGlobalDocs(false);
    }
  };

  return (
    <div className="flex h-full w-full bg-canvas text-primary select-none">
      {/* Left Secondary Settings Sidebar (Orca-style) */}
      <aside className="flex h-full w-[248px] shrink-0 flex-col border-r border-hairline bg-rail">
        <div className="flex h-12 items-center px-3">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13.5px] font-medium text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>返回应用</span>
          </button>
        </div>

        <div className="px-3 pb-3">
          <div className="flex h-9 items-center gap-2 rounded-lg border border-hairline bg-surface px-2.5 focus-within:border-strong">
            <Search className="h-3.5 w-3.5 text-muted shrink-0" />
            <input
              ref={searchRef}
              type="text"
              value={navSearch}
              onChange={(e) => setNavSearch(e.target.value)}
              placeholder="搜索设置"
              className="w-full bg-transparent text-[13px] text-primary placeholder:text-muted focus:outline-none"
            />
            <span className="font-mono-code text-[11px] text-muted shrink-0">⌘F</span>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 pb-4 space-y-4">
          {groups.map((grp) => {
            const items = filteredNav.filter((i) => i.group === grp);
            if (items.length === 0) return null;
            return (
              <div key={grp} className="space-y-0.5">
                <div className="px-2.5 pb-1 text-[11.5px] font-medium text-muted">{grp}</div>
                {items.map((item) => {
                  const active = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSection(item.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[13.5px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-elevated text-primary font-medium'
                          : 'text-secondary hover:bg-elevated/60 hover:text-primary'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span className={active ? 'text-primary' : 'text-muted'}>{item.icon}</span>
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge && (
                        <span className="rounded bg-subtle px-1.5 py-0.5 text-[10.5px] text-muted">
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>
      </aside>

      {/* Right Settings Detail Canvas */}
      <main className="flex flex-1 flex-col min-w-0 overflow-hidden bg-surface">
        {/* Top Breadcrumb Header */}
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-hairline px-6">
          <div className="flex items-center gap-2 text-[13.5px] text-muted">
            <span>设置</span>
            <span>/</span>
            <span className="font-medium text-primary">{activeNav.label}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="关闭设置 (Esc)"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-8 py-7 select-text">
          <div className="mx-auto max-w-3xl space-y-6">
            {/* MODELS SECTION */}
            {section === 'models' && (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h1 className="text-[22px] font-semibold text-primary">模型目录</h1>
                    <p className="mt-1 text-[13.5px] text-secondary">
                      全局维护可供 Dispatcher 选型的模型清单（默认继承各 Coding Agent 原生 Provider 与鉴权，仅标注 model_name、effort 与一句自然语言描述）。
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void loadSettingsData()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-3 text-[13px] text-secondary hover:bg-elevated cursor-pointer"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingModels ? 'animate-spin' : ''}`} />
                      <span>刷新</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowAddModel((v) => !v)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-medium hover:opacity-90 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>新增模型</span>
                    </button>
                  </div>
                </div>

                {showAddModel && (
                  <form
                    onSubmit={handleAddModel}
                    className="rounded-xl border border-strong bg-canvas/50 p-4 space-y-3"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-[12px] text-muted mb-1">档位 ID</label>
                        <input
                          required
                          value={newModelId}
                          onChange={(e) => setNewModelId(e.target.value)}
                          placeholder="如 agy-deep"
                          className="h-9 w-full rounded-lg border border-hairline bg-surface px-3 text-[13px] text-primary"
                        />
                      </div>
                      <div>
                        <label className="block text-[12px] text-muted mb-1">客户端</label>
                        <select
                          value={newModelClient}
                          onChange={(e) => setNewModelClient(e.target.value as HarnessClient)}
                          className="h-9 w-full rounded-lg border border-hairline bg-surface px-2.5 text-[13px] text-primary"
                        >
                          <option value="codex">codex</option>
                          <option value="claude">claude</option>
                          <option value="agy">agy</option>
                          <option value="pi">pi</option>
                          <option value="opencode">opencode</option>
                          <option value="kimi">kimi</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[12px] text-muted mb-1">model_name</label>
                        <input
                          required
                          value={newModelName}
                          onChange={(e) => setNewModelName(e.target.value)}
                          placeholder="如 gemini-4-neon"
                          className="h-9 w-full rounded-lg border border-hairline bg-surface px-3 text-[13px] text-primary"
                        />
                      </div>
                      <div>
                        <label className="block text-[12px] text-muted mb-1">effort</label>
                        <select
                          value={newModelEffort}
                          onChange={(e) =>
                            setNewModelEffort(e.target.value as 'low' | 'medium' | 'high')
                          }
                          className="h-9 w-full rounded-lg border border-hairline bg-surface px-2.5 text-[13px] text-primary"
                        >
                          <option value="low">low</option>
                          <option value="medium">medium</option>
                          <option value="high">high</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="block text-[12px] text-muted mb-1">
                        适用场景描述（供 Dispatcher 判断任务强度选型）
                      </label>
                      <input
                        value={newModelDesc}
                        onChange={(e) => setNewModelDesc(e.target.value)}
                        placeholder="一句话描述适合哪类任务，例如：适合大型新功能开发与跨模块架构改动"
                        className="h-9 w-full rounded-lg border border-hairline bg-surface px-3 text-[13px] text-primary"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowAddModel(false)}
                        className="h-8 rounded-lg border border-hairline px-3 text-[12.5px] text-secondary hover:bg-elevated cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        className="h-8 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
                      >
                        保存至 models.yaml
                      </button>
                    </div>
                  </form>
                )}

                <div className="rounded-xl border border-hairline bg-surface divide-y divide-[var(--border-hairline)]">
                  {models.map((m) => (
                    <div
                      key={m.id}
                      className="flex items-start justify-between gap-4 px-5 py-4"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-semibold text-primary">{m.id}</span>
                          <span className="rounded-md bg-elevated px-2 py-0.5 font-mono-code text-[11.5px] text-secondary">
                            {m.client} / {m.model_name}
                          </span>
                          <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            effort: {m.effort}
                          </span>
                          <span className="rounded-full bg-subtle px-2 py-0.5 text-[11px] text-muted">
                            原生 Provider 继承
                          </span>
                        </div>
                        <p className="text-[13px] text-secondary">
                          {m.description || '未填写描述'}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setNewModelId(m.id);
                            setNewModelClient(m.client);
                            setNewModelName(m.model_name);
                            setNewModelEffort(m.effort);
                            setNewModelDesc(m.description);
                            setShowAddModel(true);
                          }}
                          title="编辑模型档位"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteModel(m.id)}
                          title="删除模型档位"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-rose-500/12 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                  {models.length === 0 && (
                    <div className="px-5 py-8 text-center text-[13px] text-muted">
                      暂无模型档位，点击右上角「新增模型」添加。
                    </div>
                  )}
                </div>
              </>
            )}

            {/* HARNESSES SECTION */}
            {section === 'harnesses' && (
              <>
                <div>
                  <h1 className="text-[22px] font-semibold text-primary">代理与 Harness</h1>
                  <p className="mt-1 text-[13.5px] text-secondary">
                    Muho 零侵入复用本地与远端原生 CLI Coding Harness，并通过统一 HarnessAdapter 隔离不同客户端的 Resume 语法。
                  </p>
                </div>
                <div className="rounded-xl border border-hairline bg-surface divide-y divide-[var(--border-hairline)]">
                  {(harnesses.length > 0
                    ? harnesses
                    : [
                        {
                          client: 'codex' as HarnessClient,
                          resumeSyntax: 'codex --no-daemon ... resume <session_id>',
                          capabilities: { supportsResume: true, supportsHooks: true },
                          providerMode: 'native_inherited',
                        },
                        {
                          client: 'claude' as HarnessClient,
                          resumeSyntax: 'claude --resume <session_id>',
                          capabilities: { supportsResume: true, supportsHooks: true },
                          providerMode: 'native_inherited',
                        },
                        {
                          client: 'agy' as HarnessClient,
                          resumeSyntax: 'agy --conversation <session_id>',
                          capabilities: { supportsResume: true, supportsHooks: true },
                          providerMode: 'native_inherited',
                        },
                        {
                          client: 'pi' as HarnessClient,
                          resumeSyntax: 'pi --session <session_id_or_path>',
                          capabilities: { supportsResume: true, supportsHooks: false },
                          providerMode: 'native_inherited',
                        },
                        {
                          client: 'opencode' as HarnessClient,
                          resumeSyntax: 'opencode --session <session_id>',
                          capabilities: { supportsResume: true, supportsHooks: false },
                          providerMode: 'native_inherited',
                        },
                        {
                          client: 'kimi' as HarnessClient,
                          resumeSyntax: 'kimi --session <session_id>',
                          capabilities: { supportsResume: true, supportsHooks: true },
                          providerMode: 'native_inherited',
                        },
                      ]
                  ).map((h) => (
                    <div key={h.client} className="flex items-center justify-between gap-4 px-5 py-4">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[14.5px] font-semibold text-primary uppercase">
                            {h.client}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" />
                            原生 Provider 继承
                          </span>
                        </div>
                        <p className="font-mono-code text-[12px] text-muted">{h.resumeSyntax}</p>
                      </div>
                      <span className="rounded-md bg-elevated px-2.5 py-1 text-[12px] text-secondary">
                        {h.capabilities.supportsResume ? '支持原生 Resume' : '镜像降级恢复'}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* SCHEDULER & RECOVERY OVERVIEW SECTION */}
            {section === 'scheduler' && (
              <>
                <div>
                  <h1 className="text-[22px] font-semibold text-primary">调度与断网自愈</h1>
                  <p className="mt-1 text-[13.5px] text-secondary">
                    看板自动调度（scheduler）与断网/休眠恢复自动续跑（recovery）均按 Mission 独立配置，互不耦合；并发上限自动排除 dispatcher_node、纯终端节点及独立 Review Agent。
                  </p>
                </div>
                <div className="rounded-xl border border-hairline bg-surface divide-y divide-[var(--border-hairline)]">
                  {missions.map((m) => (
                    <div key={m.id} className="flex items-center justify-between gap-4 px-5 py-4">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[14px] font-semibold text-primary">{m.id}</span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              m.scheduler?.enabled
                                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                : 'bg-subtle text-muted'
                            }`}
                          >
                            自动调度：{m.scheduler?.enabled ? '开启' : '关闭'}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              m.recovery?.auto_resume
                                ? 'bg-sky-500/12 text-sky-700 dark:text-sky-300'
                                : 'bg-subtle text-muted'
                            }`}
                          >
                            断网自愈：{m.recovery?.auto_resume ? '开启' : '关闭'}
                          </span>
                        </div>
                        <p className="text-[12.5px] text-muted">
                          并发上限 {m.scheduler?.max_concurrent_nodes ?? 3} · 最大返工{' '}
                          {m.scheduler?.max_rework_rounds ?? 2} 次 · 续跑上限{' '}
                          {m.recovery?.max_attempts ?? 3} 次
                        </p>
                      </div>
                      {onEditMission && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onEditMission(m.id);
                          }}
                          className="h-8 rounded-lg border border-hairline px-3 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                        >
                          配置 Mission
                        </button>
                      )}
                    </div>
                  ))}
                  {missions.length === 0 && (
                    <div className="px-5 py-8 text-center text-[13px] text-muted">
                      暂无 Mission。
                    </div>
                  )}
                </div>
              </>
            )}

            {/* APPEARANCE SECTION */}
            {section === 'appearance' && (
              <>
                <div>
                  <h1 className="text-[22px] font-semibold text-primary">外观与主题</h1>
                  <p className="mt-1 text-[13.5px] text-secondary">
                    切换工作台内置的 5 套明暗主题，立即生效。
                  </p>
                </div>
                <div className="rounded-xl border border-hairline bg-surface p-5 flex items-center justify-between">
                  <div>
                    <div className="text-[14px] font-medium text-primary">当前主题</div>
                    <div className="text-[12.5px] text-muted mt-0.5">
                      支持 Obsidian / Espresso / Nordic / Porcelain / Paper
                    </div>
                  </div>
                  <ThemePicker theme={theme} onChange={onChangeTheme} align="right" direction="down" />
                </div>
              </>
            )}

            {/* MACHINES SECTION */}
            {section === 'machines' && (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h1 className="text-[22px] font-semibold text-primary">机器与跨机隧道</h1>
                    <p className="mt-1 text-[13.5px] text-secondary">
                      基于 hc-core 统一代理本机与远端算力机，自动选用 Direct / SSH -R / hc-relay 回连控制面。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadSettingsData()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-3 text-[13px] text-secondary hover:bg-elevated cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>重新检查</span>
                  </button>
                </div>
                <div className="rounded-xl border border-hairline bg-surface divide-y divide-[var(--border-hairline)]">
                  <div className="flex items-center justify-between px-5 py-4">
                    <div>
                      <div className="text-[14px] font-semibold text-primary">local</div>
                      <div className="text-[12.5px] text-muted">中心控制面所在本机</div>
                    </div>
                    <span className="rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-300">
                      就绪
                    </span>
                  </div>
                  {machines
                    .filter((m) => m.name !== 'local')
                    .map((m) => (
                      <div key={m.name} className="flex items-center justify-between px-5 py-4">
                        <div>
                          <div className="text-[14px] font-semibold text-primary">{m.name}</div>
                          <div className="text-[12.5px] text-muted">
                            {m.target || m.why || 'hc remote machine'}
                          </div>
                        </div>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${
                            m.state === 'connected'
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {m.state}
                        </span>
                      </div>
                    ))}
                </div>
              </>
            )}

            {/* STORAGE SECTION */}
            {section === 'storage' && (
              <>
                <div>
                  <h1 className="text-[22px] font-semibold text-primary">工作区与清理</h1>
                  <p className="mt-1 text-[13.5px] text-secondary">
                    极简控制树位置与安全删除红线（Muho 永不删除用户业务源码目录）。
                  </p>
                </div>
                <div className="rounded-xl border border-hairline bg-surface divide-y divide-[var(--border-hairline)]">
                  <div className="px-5 py-4">
                    <div className="text-[13.5px] font-medium text-primary">MUHO_HOME 控制树</div>
                    <div className="mt-1 font-mono-code text-[12.5px] text-muted">{muhoHome}</div>
                  </div>
                  <div className="px-5 py-4">
                    <div className="text-[13.5px] font-medium text-primary">Mission 安全软删</div>
                    <div className="mt-1 text-[12.5px] text-muted">
                      默认将已删 Mission 控制目录移入 <code className="font-mono-code">.trash/</code>，并提前将活跃会话归档至全局归档库。
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* ARCHIVED SESSIONS SEARCH SECTION (ADR-0008) */}
            {section === 'archives' && (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h1 className="text-[22px] font-semibold text-primary">会话归档搜索</h1>
                    <p className="mt-1 text-[13.5px] text-secondary">
                      只归档会话、不占活跃节点；跨 Mission 检索临时任务与已清理 ephemeral 会话，一键重建新节点并按原 Harness CLI 恢复。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadArchives()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-3 text-[13px] text-secondary hover:bg-elevated cursor-pointer"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingArchives ? 'animate-spin' : ''}`} />
                    <span>刷新</span>
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 flex-1 items-center gap-2 rounded-lg border border-hairline bg-canvas/50 px-3">
                    <Search className="h-3.5 w-3.5 text-muted" />
                    <input
                      value={archiveQuery}
                      onChange={(e) => setArchiveQuery(e.target.value)}
                      placeholder="按标题、摘要、标签、节点或工作区搜索归档会话…"
                      className="w-full bg-transparent text-[13px] text-primary placeholder:text-muted focus:outline-none"
                    />
                  </div>
                  <select
                    value={archiveClientFilter}
                    onChange={(e) => setArchiveClientFilter(e.target.value)}
                    className="h-9 rounded-lg border border-hairline bg-surface px-2.5 text-[13px] text-primary"
                  >
                    <option value="ALL">全部 Harness</option>
                    <option value="codex">codex</option>
                    <option value="claude">claude</option>
                    <option value="agy">agy</option>
                    <option value="pi">pi</option>
                    <option value="opencode">opencode</option>
                    <option value="kimi">kimi</option>
                  </select>
                </div>

                <div className="rounded-xl border border-hairline bg-surface divide-y divide-[var(--border-hairline)]">
                  {archives.map((arc) => {
                    const isPreviewOpen = previewArchiveId === arc.archive_id;
                    return (
                      <div key={arc.archive_id} className="px-5 py-4 space-y-2.5">
                        <div className="flex items-start justify-between gap-4">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[14px] font-semibold text-primary">
                                {arc.title}
                              </span>
                              <span className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[11px] text-secondary">
                                {arc.client}
                              </span>
                              <span className="rounded bg-subtle px-1.5 py-0.5 font-mono-code text-[11px] text-muted">
                                {arc.mission_id}
                                {arc.origin_mission_deleted ? ' (已删)' : ''}
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                                  arc.resume_mode === 'native'
                                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-sky-500/12 text-sky-700 dark:text-sky-300'
                                }`}
                              >
                                {arc.resume_mode === 'native' ? '原生 Resume' : '摘要降级'}
                              </span>
                            </div>
                            <div className="font-mono-code text-[11.5px] text-muted">
                              {arc.machine} · {arc.workspace_path}
                              {arc.tags.length > 0 ? ` · #${arc.tags.join(' #')}` : ''}
                            </div>
                            {arc.summary && (
                              <p className="text-[13px] text-secondary">{arc.summary}</p>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={async () => {
                                if (isPreviewOpen) {
                                  setPreviewArchiveId(null);
                                  setPreviewTurns([]);
                                  return;
                                }
                                setPreviewArchiveId(arc.archive_id);
                                if (daemonConnected) {
                                  const detail = await daemonApi
                                    .getArchiveDetail(arc.archive_id, 12)
                                    .catch(() => null);
                                  setPreviewTurns(detail?.turns ?? []);
                                }
                              }}
                              className="h-8 rounded-lg border border-hairline px-2.5 text-[12px] text-secondary hover:bg-elevated cursor-pointer"
                            >
                              {isPreviewOpen ? '收起轨迹' : '查看轨迹'}
                            </button>
                            {onRestoreArchive && (
                              <button
                                type="button"
                                onClick={() => onRestoreArchive(arc)}
                                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                <span>恢复为节点</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={async () => {
                                if (daemonConnected) {
                                  await daemonApi.deleteArchive(arc.archive_id).catch(() => {});
                                  await loadArchives();
                                  onNotify?.('已清除归档记录', arc.archive_id, 'info');
                                }
                              }}
                              title="永久删除归档"
                              className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-rose-500/12 hover:text-rose-600 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {isPreviewOpen && (
                          <div className="rounded-lg border border-hairline bg-canvas/60 p-3 font-mono-code text-[11.5px] space-y-1.5 max-h-56 overflow-y-auto">
                            {previewTurns.length === 0 ? (
                              <div className="text-muted">暂无可读镜像轨迹</div>
                            ) : (
                              previewTurns.map((t) => (
                                <div key={t.index} className="text-secondary whitespace-pre-wrap">
                                  <span className="text-primary font-semibold">[{t.role}] </span>
                                  {t.text}
                                </div>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {archives.length === 0 && (
                    <div className="px-5 py-8 text-center text-[13px] text-muted">
                      {loadingArchives ? '加载中…' : '暂无已归档会话。在节点菜单点击「归档」后将显示在此处。'}
                    </div>
                  )}
                </div>
              </>
            )}

            {/* GLOBAL SKILLS & AGENTS.MD SECTION */}
            {section === 'skills' && (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h1 className="text-[22px] font-semibold text-primary">全局 Skill 与规则</h1>
                    <p className="mt-1 text-[13.5px] text-secondary">
                      管理全局 AGENTS.md 与内置 Muho Skill（含任务卡片编写规范），自动同步至各节点。
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={savingGlobalDocs}
                    onClick={() => void handleSaveGlobalDocs()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{savingGlobalDocs ? '保存中…' : '保存更改'}</span>
                  </button>
                </div>

                <div className="space-y-4">
                  <div className="rounded-xl border border-hairline bg-surface p-4 space-y-2">
                    <div className="text-[13px] font-semibold text-primary">
                      全局行为准则 (.muho/AGENTS.md)
                    </div>
                    <textarea
                      rows={6}
                      value={globalAgentsMd}
                      onChange={(e) => setGlobalAgentsMd(e.target.value)}
                      className="w-full rounded-lg border border-hairline bg-canvas/50 p-3 font-mono-code text-[12px] text-primary focus:border-strong focus:outline-none"
                    />
                  </div>
                  <div className="rounded-xl border border-hairline bg-surface p-4 space-y-2">
                    <div className="text-[13px] font-semibold text-primary">
                      全局 Muho Skill (.muho/skills/muho/SKILL.md — 含任务卡片编写规范)
                    </div>
                    <textarea
                      rows={14}
                      value={globalSkillMd}
                      onChange={(e) => setGlobalSkillMd(e.target.value)}
                      className="w-full rounded-lg border border-hairline bg-canvas/50 p-3 font-mono-code text-[12px] text-primary focus:border-strong focus:outline-none"
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
