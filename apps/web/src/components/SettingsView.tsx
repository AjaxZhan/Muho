import { tr, getLocale } from '../i18n';
import { HARNESS_CLIENTS, HARNESS_UI_META } from '../config/harnesses';
import { LanguagePicker } from './LanguagePicker';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ToggleSwitch } from './ToggleSwitch';
import { OpenVikingPanel } from './superagent/OpenVikingPanel';
import {
  ArrowLeft,
  Search,
  X,
  Brain,
  Cpu,
  SlidersHorizontal,
  Palette,
  Archive,
  FileCode2,
  Plus,
  Pencil,
  Trash2,
  RefreshCw,
  Save,
  RotateCcw,
  Check,
  Copy,
  Sun,
  Moon,
  Sparkles,
  BookMarked,
  Server,
  Bell,
  ChevronDown,
  ChevronRight,
  Volume2,
  VolumeX,
  MessageSquare,
} from 'lucide-react';
import {
  ArchivedSessionItem,
  GlobalModelProfile,
  GlossaryDefaults,
  GlossaryScope,
  GlossaryTriggerModifier,
  HarnessClient,
  Mission,
  SuperAgentConfig,
  SuperAgentRuntimeState,
  ThemeId,
} from '../types/muho';
import {
  daemonApi,
  type normalizeFeishuStatus,
  NotificationConfig,
  NotificationStatusResult,
  SystemInfoResult,
} from '../api/daemonClient';
import { THEMES } from './ThemePicker';
import { ModelEffortFields } from './ModelEffortPicker';
import { SystemSettingsPanel } from './SystemSettingsPanel';
import { NodeAppIcon } from './NodeAppIcon';
import {
  HarnessSelector,
  SegmentedControl,
  SelectableChipGroup,
  SelectableChipOption,
  SettingsCard,
  SettingsPageHeader,
  SettingsRow,
} from './SettingsControls';
import { isTauriDesktop } from '../utils/desktopBridge';

export type SettingsSectionId =
  | 'operator'
  | 'memory'
  | 'models'
  | 'scheduler'
  | 'glossary'
  | 'skills'
  | 'archives'
  | 'appearance'
  | 'notifications'
  | 'system';

type SettingsGroup = '总控' | 'Dispatch' | 'Agent' | '通用';

interface SettingsNavItem {
  id: SettingsSectionId;
  group: SettingsGroup;
  label: string;
  keywords: string;
  icon: React.ReactNode;
}

const GROUPS: SettingsGroup[] = ['总控', 'Dispatch', 'Agent', '通用'];

function groupLabel(group: SettingsGroup) {
  return group === '总控' || group === '通用' ? tr(group) : group;
}

const NAV_ITEMS: SettingsNavItem[] = [
  {
    id: 'operator',
    group: '总控',
    get label() {
      return tr('SuperAgent 路由');
    },
    keywords:
      'superagent operator 总控 全局 路由 harness model effort rotate codex claude agy kimi pi opencode omp mcode minimax 飞书 feishu',
    icon: <Sparkles className="h-4 w-4" />,
  },
  {
    id: 'models',
    group: 'Dispatch',
    get label() {
      return tr('模型管理');
    },
    keywords:
      'dispatch model effort provider codex claude agy pi opencode kimi omp mcode minimax 模型 档位',
    icon: <Cpu className="h-4 w-4" />,
  },
  {
    id: 'scheduler',
    group: 'Dispatch',
    get label() {
      return tr('调度策略');
    },
    keywords: 'dispatch scheduler recovery auto resume 调度 自愈 断网 休眠 并发 返工',
    icon: <SlidersHorizontal className="h-4 w-4" />,
  },
  {
    id: 'memory',
    group: 'Agent',
    get label() {
      return tr('记忆');
    },
    keywords: 'openviking ov memory plugin recall 个人记忆 偏好 笔记 插件 消息过滤',
    icon: <Brain className="h-4 w-4" />,
  },
  {
    id: 'glossary',
    group: 'Agent',
    get label() {
      return tr('术语解释');
    },
    keywords: 'glossary term 术语 词库 解释 划词 快捷键 harness model 便宜 模型',
    icon: <BookMarked className="h-4 w-4" />,
  },
  {
    id: 'skills',
    group: 'Agent',
    get label() {
      return tr('规则与 Skill');
    },
    keywords: 'agent skill agents.md kanban spec 规则 准则 规范',
    icon: <FileCode2 className="h-4 w-4" />,
  },
  {
    id: 'archives',
    group: 'Agent',
    get label() {
      return tr('会话归档');
    },
    keywords: 'agent archive session restore resume 归档 会话 恢复 搜索',
    icon: <Archive className="h-4 w-4" />,
  },
  {
    id: 'appearance',
    group: '通用',
    get label() {
      return tr('外观');
    },
    keywords: 'theme dark light appearance language locale 语言 中文 英文 主题 外观 明暗',
    icon: <Palette className="h-4 w-4" />,
  },
  {
    id: 'notifications',
    group: '通用',
    get label() {
      return tr('系统通知');
    },
    keywords: 'notification alert macos windows sound done complete blocked inbox 通知 提醒 声音 完成',
    icon: <Bell className="h-4 w-4" />,
  },
  {
    id: 'system',
    group: '通用',
    get label() {
      return tr('系统与更新');
    },
    keywords:
      'system daemon restart update hc-core harness codex claude agy kimi pi opencode omp mcode minimax cli version github release remote pair token 重启 更新 升级 检测 版本 远程 配对 令牌 运行时 诊断',
    icon: <Server className="h-4 w-4" />,
  },
];

const DEFAULT_DEMO_MODELS: GlobalModelProfile[] = [
  {
    id: 'codex-light',
    client: 'codex',
    model_name: 'gpt-5-mini',
    effort: 'low',
    get description() {
      return tr('适合文档小修、补单测、局部脚本修改等改动面小且明确的轻量任务');
    },
  },
  {
    id: 'codex-standard',
    client: 'codex',
    model_name: 'gpt-5-codex',
    effort: 'medium',
    get description() {
      return tr('适合常规功能实现、多文件重构与常规 Bug 修复');
    },
  },
  {
    id: 'codex-deep',
    client: 'codex',
    model_name: 'gpt-5-codex',
    effort: 'high',
    get description() {
      return tr('适合大型新功能设计、跨模块架构改动、疑难排障与核心实验');
    },
  },
];

const ROTATE_TURN_PRESETS = [20, 40, 80, 120] as const;

interface SettingsViewProps {
  daemonConnected: boolean;
  theme: ThemeId;
  missions: Mission[];
  initialSection?: SettingsSectionId;
  memoryMissionId?: string;
  onChangeTheme: (theme: ThemeId) => void;
  onClose: () => void;
  onEditMission?: (missionId: string) => void;
  onRestoreArchive?: (archive: ArchivedSessionItem) => void;
  onSuperAgentConfigSaved?: (
    config: SuperAgentConfig,
    state?: SuperAgentRuntimeState,
  ) => void;
  glossaryDefaults?: GlossaryDefaults;
  onGlossaryDefaultsSaved?: (defaults: GlossaryDefaults) => void;
  onOpenMachinesSkills?: () => void;
  restartingDaemon?: boolean;
  onRestartDaemon?: () => Promise<void> | void;
  onNotify?: (title: string, description?: string, tone?: 'info' | 'success' | 'warning') => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  daemonConnected,
  theme,
  missions,
  initialSection = 'operator',
  memoryMissionId,
  onChangeTheme,
  onClose,
  onEditMission,
  onRestoreArchive,
  onSuperAgentConfigSaved,
  glossaryDefaults,
  onGlossaryDefaultsSaved,
  onOpenMachinesSkills,
  restartingDaemon = false,
  onRestartDaemon,
  onNotify,
}) => {
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [navSearch, setNavSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const navRef = useRef<HTMLElement>(null);

  // Global SuperAgent Router config state
  const [saClient, setSaClient] = useState<HarnessClient>('codex');
  const [saModel, setSaModel] = useState('');
  const [saEffort, setSaEffort] = useState('');
  const [saAutoRotateTurns, setSaAutoRotateTurns] = useState(40);
  const [saProactiveCallbacks, setSaProactiveCallbacks] = useState(true);
  const [feishu, setFeishu] = useState<ReturnType<typeof normalizeFeishuStatus>>(null);
  const [savingSaConfig, setSavingSaConfig] = useState(false);

  // Glossary Defaults state (opt-in feature, off by default)
  const [glEnabled, setGlEnabled] = useState<boolean>(glossaryDefaults?.enabled ?? false);
  const [glClient, setGlClient] = useState<HarnessClient>(glossaryDefaults?.client ?? 'codex');
  const [glModel, setGlModel] = useState<string>(glossaryDefaults?.model ?? '');
  const [glEffort, setGlEffort] = useState<string>(glossaryDefaults?.effort ?? '');
  const [glTrigger, setGlTrigger] = useState<GlossaryTriggerModifier>(
    glossaryDefaults?.trigger_modifier ?? 'meta',
  );
  const [glContextLines, setGlContextLines] = useState<number>(
    glossaryDefaults?.context_lines ?? 8,
  );
  const [glScope, setGlScope] = useState<GlossaryScope>(
    glossaryDefaults?.default_scope ?? 'mission',
  );
  const [glCustomPrompt, setGlCustomPrompt] = useState<string>(
    glossaryDefaults?.custom_instructions ?? '',
  );
  const [glShowAdvanced, setGlShowAdvanced] = useState(false);
  const [savingGlossaryDefaults, setSavingGlossaryDefaults] = useState(false);
  const [showNotifHistory, setShowNotifHistory] = useState(false);

  // Dispatch Model Catalog & Default Dispatcher state
  const [models, setModels] = useState<GlobalModelProfile[]>(DEFAULT_DEMO_MODELS);
  const [loadingModels, setLoadingModels] = useState(false);
  const [defaultDispClient, setDefaultDispClient] = useState<HarnessClient>('codex');
  const [defaultDispModel, setDefaultDispModel] = useState('');
  const [defaultDispEffort, setDefaultDispEffort] = useState('');
  const [savingDispDefaults, setSavingDispDefaults] = useState(false);
  const [showModelForm, setShowModelForm] = useState(false);
  const [editingModelId, setEditingModelId] = useState<string | null>(null);
  const [modelIdDraft, setModelIdDraft] = useState('');
  const [modelClientDraft, setModelClientDraft] = useState<HarnessClient>('codex');
  const [modelNameDraft, setModelNameDraft] = useState('');
  const [modelEffortDraft, setModelEffortDraft] = useState('');
  const [modelDescDraft, setModelDescDraft] = useState('');

  // Control-plane path shown quietly in sidebar footer
  const [muhoHome, setMuhoHome] = useState('~/.muho');
  const [copiedHome, setCopiedHome] = useState(false);

  // System runtime info
  const [systemInfo, setSystemInfo] = useState<SystemInfoResult | null>(null);
  const [loadingSystemInfo, setLoadingSystemInfo] = useState(false);

  // Desktop notifications are played by the client, which may be on a different OS.
  const [notifStatus, setNotifStatus] = useState<NotificationStatusResult | null>(null);
  const windowsSoundOnly = notifStatus?.provider === 'windows_sound';
  const windowsDesktop =
    notifStatus?.provider === 'desktop_native' &&
    isTauriDesktop() &&
    typeof navigator !== 'undefined' &&
    /Windows/i.test(navigator.userAgent);
  const sound = notifStatus?.config?.sound?.trim() ?? '';
  const windowsDefault =
    windowsSoundOnly || (windowsDesktop && !['Ping', 'Pop', 'Hero', 'Submarine'].includes(sound));
  const selectedSound = sound && windowsDefault ? 'Glass' : sound;
  const [loadingNotif, setLoadingNotif] = useState(false);
  const [testingNotif, setTestingNotif] = useState(false);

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

  useEffect(() => {
    const activeBtn = navRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    activeBtn?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [section]);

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
      const [mRes, hRes, agRes, skRes, saRes, glRes] = await Promise.all([
        daemonApi.listModels(),
        daemonApi.getHarnesses(),
        daemonApi.getGlobalAgentsMd(),
        daemonApi.getGlobalSkill(),
        daemonApi.getSuperAgentState().catch(() => null),
        daemonApi.getGlossaryDefaults().catch(() => null),
      ]);
      setModels(mRes?.models ?? []);
      setFeishu(saRes?.feishu ?? null);
      if (mRes.dispatcher_defaults) {
        setDefaultDispClient(mRes.dispatcher_defaults.client);
        setDefaultDispModel(mRes.dispatcher_defaults.model ?? '');
        setDefaultDispEffort(mRes.dispatcher_defaults.effort ?? '');
      }
      if (saRes?.config) {
        setSaClient(saRes.config.client);
        setSaModel(saRes.config.model ?? '');
        setSaEffort(saRes.config.effort ?? '');
        setSaAutoRotateTurns(saRes.config.auto_rotate_turns);
        setSaProactiveCallbacks(saRes.config.proactive_callbacks);
      }
      if (glRes?.defaults) {
        setGlEnabled(glRes.defaults.enabled);
        setGlClient(glRes.defaults.client);
        setGlModel(glRes.defaults.model ?? '');
        setGlEffort(glRes.defaults.effort ?? '');
        setGlTrigger(glRes.defaults.trigger_modifier);
        setGlContextLines(glRes.defaults.context_lines);
        setGlScope(glRes.defaults.default_scope);
        setGlCustomPrompt(glRes.defaults.custom_instructions ?? '');
      }
      if (hRes.muhoHome) setMuhoHome(hRes.muhoHome);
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

  const loadSystemInfo = async () => {
    if (!daemonConnected) return;
    setLoadingSystemInfo(true);
    try {
      const info = await daemonApi.getSystemInfo();
      setSystemInfo(info);
      if (info.muhoHome) setMuhoHome(info.muhoHome);
    } catch {
      // Keep previous system info on transient failure
    } finally {
      setLoadingSystemInfo(false);
    }
  };

  useEffect(() => {
    void loadSettingsData();
    void loadSystemInfo();
  }, [daemonConnected]);

  useEffect(() => {
    if (section === 'archives') {
      void loadArchives();
    }
  }, [section, daemonConnected, archiveQuery, archiveClientFilter]);

  const loadNotifStatus = async () => {
    if (!daemonConnected) return;
    setLoadingNotif(true);
    try {
      const status = await daemonApi.getNotificationSettings();
      setNotifStatus(status);
    } catch {
      // Ignore transient errors
    } finally {
      setLoadingNotif(false);
    }
  };

  const handlePatchNotif = async (patch: {
    enabled?: boolean;
    sound?: string;
    events?: Partial<NotificationConfig['events']>;
  }) => {
    if (!daemonConnected) return;
    try {
      const next = await daemonApi.updateNotificationSettings(patch);
      setNotifStatus(next);
    } catch (err) {
      onNotify?.(
        tr('保存通知配置失败'),
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    }
  };

  const handleSendTestNotif = async () => {
    if (!daemonConnected || testingNotif) return;
    setTestingNotif(true);
    try {
      const res = await daemonApi.sendTestNotification();
      setNotifStatus(res.status);
      if (res.delivered) {
        if (res.status.provider === 'windows_sound') {
          onNotify?.(tr('已播放测试提示音'), tr('声音由 Server 所在的 Windows 设备播放。'), 'success');
        } else {
          onNotify?.(tr('已发送系统测试通知'), tr('请查看系统通知中心'), 'success');
        }
      } else if (res.skippedReason === 'muted') {
        onNotify?.(tr('提示音已静音'), tr('请选择提示音后再测试。'), 'warning');
      } else {
        onNotify?.(
          tr('未能发送系统通知'),
          res.error ?? res.skippedReason ?? tr('当前平台暂不支持'),
          'warning',
        );
      }
    } catch (err) {
      onNotify?.(
        tr('发送测试通知失败'),
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    } finally {
      setTestingNotif(false);
    }
  };

  useEffect(() => {
    if (section === 'notifications') {
      void loadNotifStatus();
    }
  }, [section, daemonConnected]);

  const filteredNav = useMemo(() => {
    const q = navSearch.trim().toLowerCase();
    if (!q) return NAV_ITEMS;
    return NAV_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        groupLabel(item.group).toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q),
    );
  }, [navSearch, getLocale()]);

  const activeNav = NAV_ITEMS.find((n) => n.id === section) ?? NAV_ITEMS[0];

  const resetModelForm = () => {
    setEditingModelId(null);
    setModelIdDraft('');
    setModelClientDraft('codex');
    setModelNameDraft('');
    setModelEffortDraft('');
    setModelDescDraft('');
    setShowModelForm(false);
  };

  const openCreateModelForm = () => {
    setEditingModelId(null);
    setModelIdDraft('');
    setModelClientDraft('codex');
    setModelNameDraft('');
    setModelEffortDraft('');
    setModelDescDraft('');
    setShowModelForm(true);
  };

  const openEditModelForm = (m: GlobalModelProfile) => {
    setEditingModelId(m.id);
    setModelIdDraft(m.id);
    setModelClientDraft(m.client);
    setModelNameDraft(m.model_name);
    setModelEffortDraft(m.effort ?? '');
    setModelDescDraft(m.description);
    setShowModelForm(true);
  };

  const handleSaveModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modelIdDraft.trim() || !modelNameDraft.trim()) return;
    const profile: GlobalModelProfile = {
      id: modelIdDraft.trim(),
      client: modelClientDraft,
      model_name: modelNameDraft.trim(),
      ...(modelEffortDraft.trim() ? { effort: modelEffortDraft.trim() } : {}),
      description: modelDescDraft.trim(),
    };
    if (daemonConnected) {
      try {
        const res = await daemonApi.upsertModel(profile);
        setModels(res.models);
        onNotify?.(
          editingModelId ? tr('已更新模型配置') : tr('已保存模型配置'),
          `${profile.client}/${profile.model_name}${profile.effort ? ` [${profile.effort}]` : ''}`,
          'success',
        );
      } catch (err) {
        onNotify?.(tr('保存失败'), err instanceof Error ? err.message : String(err), 'warning');
        return;
      }
    } else {
      setModels((prev) => [...prev.filter((m) => m.id !== profile.id), profile]);
    }
    resetModelForm();
  };

  const handleDeleteModel = async (id: string) => {
    if (daemonConnected) {
      try {
        const res = await daemonApi.deleteModel(id);
        setModels(res.catalog.models);
        onNotify?.(tr('已移除模型配置'), id, 'info');
      } catch (err) {
        onNotify?.(tr('删除失败'), err instanceof Error ? err.message : String(err), 'warning');
      }
    } else {
      setModels((prev) => prev.filter((m) => m.id !== id));
    }
    if (editingModelId === id) {
      resetModelForm();
    }
  };

  const handleSaveDispatcherDefaults = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!daemonConnected) {
      onNotify?.(tr('演示模式'), tr('连接真实 Muho Server 后可保存默认 Dispatcher 配置'), 'info');
      return;
    }
    setSavingDispDefaults(true);
    try {
      const res = await daemonApi.saveDispatcherDefaults({
        client: defaultDispClient,
        ...(defaultDispModel.trim() ? { model: defaultDispModel.trim() } : {}),
        ...(defaultDispEffort ? { effort: defaultDispEffort } : {}),
      });
      setDefaultDispClient(res.defaults.client);
      setDefaultDispModel(res.defaults.model ?? '');
      setDefaultDispEffort(res.defaults.effort ?? '');
      onNotify?.(
        tr('已保存 Dispatcher 默认配置'),
        `${res.defaults.client}${res.defaults.model ? ` / ${res.defaults.model}` : tr('（原生默认模型）')}${res.defaults.effort ? ` · ${res.defaults.effort}` : ''}`,
        'success',
      );
    } catch (err) {
      onNotify?.(tr('保存失败'), err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setSavingDispDefaults(false);
    }
  };

  const handleSaveGlobalDocs = async () => {
    if (!daemonConnected) {
      onNotify?.(tr('演示模式'), tr('连接真实 Muho Server 后可落盘保存'), 'info');
      return;
    }
    setSavingGlobalDocs(true);
    try {
      await Promise.all([
        daemonApi.saveGlobalAgentsMd(globalAgentsMd),
        daemonApi.saveGlobalSkill(globalSkillMd),
      ]);
      onNotify?.(tr('已保存规则与 Skill'), tr('后续 Reconcile / Sync 将自动同步至节点'), 'success');
    } catch (err) {
      onNotify?.(tr('保存失败'), err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setSavingGlobalDocs(false);
    }
  };

  const persistGlossaryDefaults = async (
    overrides?: Partial<GlossaryDefaults>,
    opts?: { silentSuccessToast?: boolean },
  ) => {
    const nextEnabled = overrides?.enabled ?? glEnabled;
    const nextDefaults: GlossaryDefaults = {
      enabled: nextEnabled,
      client: overrides?.client ?? glClient,
      ...(glModel.trim() ? { model: glModel.trim() } : {}),
      ...(glEffort.trim() ? { effort: glEffort.trim() } : {}),
      trigger_modifier: overrides?.trigger_modifier ?? glTrigger,
      context_lines: Math.max(0, Math.min(30, Math.round(glContextLines))),
      default_scope: overrides?.default_scope ?? glScope,
      ...(glCustomPrompt.trim() ? { custom_instructions: glCustomPrompt.trim() } : {}),
      ...overrides,
    };
    if (!daemonConnected) {
      onGlossaryDefaultsSaved?.(nextDefaults);
      if (!opts?.silentSuccessToast) {
        onNotify?.(tr('已保存术语配置（演示模式）'), undefined, 'success');
      }
      return;
    }
    setSavingGlossaryDefaults(true);
    try {
      const res = await daemonApi.updateGlossaryDefaults(nextDefaults);
      onGlossaryDefaultsSaved?.(res.defaults);
      if (!opts?.silentSuccessToast) {
        onNotify?.(tr('已保存术语配置'), undefined, 'success');
      }
    } catch (err) {
      if (overrides?.enabled !== undefined) {
        setGlEnabled(!overrides.enabled);
      }
      onNotify?.(
        tr('保存术语配置失败'),
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    } finally {
      setSavingGlossaryDefaults(false);
    }
  };

  const handleCopyHome = () => {
    navigator.clipboard?.writeText(muhoHome);
    setCopiedHome(true);
    window.setTimeout(() => setCopiedHome(false), 1400);
  };

  const archiveFilterOptions: SelectableChipOption<string>[] = useMemo(
    () => [
      { value: 'ALL', label: tr('全部 Harness') },
      ...HARNESS_CLIENTS.map((id) => ({
        value: id,
        label: HARNESS_UI_META[id].shortLabel,
        icon: (
          <NodeAppIcon
            node={{ agent: { client: id, sessionId: '', role: '' }, runningApp: id }}
            className="h-3.5 w-3.5"
          />
        ),
      })),
    ],
    [getLocale()],
  );

  const soundOptions: SelectableChipOption<string>[] = useMemo(() => {
    const opts: SelectableChipOption<string>[] = [
      {
        value: 'Glass',
        label: windowsSoundOnly || windowsDesktop ? tr('系统默认') : tr('Glass（默认）'),
        icon: <Volume2 className="h-3.5 w-3.5 text-muted" />,
      },
    ];
    if (windowsDesktop) {
      opts.push(
        { value: 'Ping', label: tr('即时消息'), icon: <Volume2 className="h-3.5 w-3.5 text-muted" /> },
        { value: 'Pop', label: tr('邮件'), icon: <Volume2 className="h-3.5 w-3.5 text-muted" /> },
        { value: 'Hero', label: tr('提醒'), icon: <Volume2 className="h-3.5 w-3.5 text-muted" /> },
        { value: 'Submarine', label: tr('短信'), icon: <Volume2 className="h-3.5 w-3.5 text-muted" /> },
      );
    } else if (!windowsSoundOnly) {
      for (const name of ['Ping', 'Pop', 'Hero', 'Submarine', 'Basso', 'Funk', 'Purr']) {
        opts.push({
          value: name,
          label: name,
          icon: <Volume2 className="h-3.5 w-3.5 text-muted" />,
        });
      }
    }
    opts.push({
      value: '',
      label: tr('静音'),
      icon: <VolumeX className="h-3.5 w-3.5 text-muted" />,
    });
    return opts;
  }, [getLocale(), windowsSoundOnly, windowsDesktop]);

  const matchedDispatcherPresetId = useMemo(
    () =>
      models.find(
        (m) =>
          m.client === defaultDispClient &&
          m.model_name === defaultDispModel.trim() &&
          (m.effort ?? '') === defaultDispEffort.trim(),
      )?.id ?? '',
    [models, defaultDispClient, defaultDispModel, defaultDispEffort],
  );

  return (
    <div className="muho-settings flex h-full w-full flex-col md:flex-row bg-canvas text-primary select-none">
      {/* Navigation Sidebar (Desktop) / Sticky Top Navigation Bar (Narrow) */}
      <aside className="flex w-full shrink-0 flex-col border-b border-hairline bg-rail md:h-full md:w-[244px] md:border-b-0 md:border-r">
        {/* Back + Search Header */}
        <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 md:flex-col md:items-stretch md:gap-0 md:p-0">
          <div data-tauri-drag-region className="flex items-center md:h-12 md:px-3 shrink-0">
            <button
              type="button"
              onClick={onClose}
              aria-label={tr('返回应用')}
              className="inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13.5px] font-medium text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              <span className="hidden sm:inline">{tr('返回应用')}</span>
            </button>
          </div>

          <div className="min-w-[140px] flex-1 md:flex-none md:px-3 md:pb-3">
            <div className="flex h-8.5 items-center gap-2 rounded-lg border border-hairline bg-surface px-2.5 focus-within:border-strong">
              <Search className="h-3.5 w-3.5 text-muted shrink-0" />
              <input
                ref={searchRef}
                type="text"
                value={navSearch}
                onChange={(e) => setNavSearch(e.target.value)}
                placeholder={tr('搜索设置')}
                className="w-full min-w-0 bg-transparent text-[13px] text-primary placeholder:text-muted focus:outline-none"
              />
              {navSearch ? (
                <button
                  type="button"
                  onClick={() => setNavSearch('')}
                  className="text-muted hover:text-primary cursor-pointer shrink-0"
                  title={tr('清空搜索')}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : (
                <span className="hidden md:inline font-mono-code text-[11px] text-muted shrink-0">
                  ⌘F
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            title={tr('关闭设置 (Esc)')}
            className="flex md:hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation Links: horizontal pills on narrow, grouped vertical rail on desktop */}
        <nav
          ref={navRef}
          aria-label={tr('设置')}
          className="flex flex-row items-center gap-1.5 overflow-x-auto no-scrollbar border-t border-hairline/70 px-3 py-2 md:block md:flex-1 md:overflow-y-auto md:border-t-0 md:px-2.5 md:py-0 md:pb-4 md:space-y-5"
        >
          {GROUPS.map((grp) => {
            const items = filteredNav.filter((i) => i.group === grp);
            if (items.length === 0) return null;
            return (
              <div
                key={grp}
                className="flex shrink-0 items-center gap-1 md:block md:space-y-0.5"
              >
                <div className="hidden md:block px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted">
                  {groupLabel(grp)}
                </div>
                {items.map((item) => {
                  const active = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => setSection(item.id)}
                      className={`flex shrink-0 md:w-full items-center gap-2 md:gap-2.5 rounded-lg border px-2.5 py-1.5 md:py-2 text-[13px] md:text-[13.5px] whitespace-nowrap transition-all cursor-pointer ${
                        active
                          ? 'border-hairline bg-surface text-primary font-medium shadow-xs'
                          : 'border-transparent text-secondary hover:bg-elevated/60 hover:text-primary'
                      }`}
                    >
                      <span className={active ? 'text-accent' : 'text-muted'}>{item.icon}</span>
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}

          {filteredNav.length === 0 && (
            <div className="w-full px-3 py-2 md:py-6 text-center text-[12.5px] text-muted">
              {tr('未找到匹配设置')}
            </div>
          )}
        </nav>

        {/* Subtle MUHO_HOME footer (Desktop) */}
        <div className="hidden md:block border-t border-hairline px-3 py-2.5">
          <button
            type="button"
            onClick={handleCopyHome}
            title={tr('复制数据目录：{0}', muhoHome)}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] text-muted hover:bg-elevated hover:text-secondary transition-colors cursor-pointer"
          >
            <span className="truncate font-mono-code">{muhoHome}</span>
            {copiedHome ? (
              <Check className="h-3 w-3 text-emerald-500 shrink-0" />
            ) : (
              <Copy className="h-3 w-3 shrink-0 opacity-70" />
            )}
          </button>
        </div>
      </aside>

      {/* Right Settings Detail Canvas */}
      <main className="flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden bg-canvas">
        {/* Desktop Top Breadcrumb Header */}
        <header
          data-tauri-drag-region
          className="muho-toolbar hidden md:flex h-12 shrink-0 items-center justify-between border-b border-hairline bg-surface/75 px-6 backdrop-blur-sm"
        >
          <div className="flex items-center gap-2 text-[13px] text-muted min-w-0">
            <span>{tr('设置')}</span>
            <span className="opacity-50">/</span>
            <span>{activeNav && groupLabel(activeNav.group)}</span>
            <span className="opacity-50">/</span>
            <span className="font-medium text-primary truncate">{activeNav?.label ?? ''}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            title={tr('关闭设置 (Esc)')}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6 md:px-8 md:py-7 select-text">
          <div className="mx-auto max-w-[820px] space-y-6">
            {/* AGENT -> MEMORY (OPENVIKING) */}
            {section === 'memory' && (
              <OpenVikingPanel
                missions={missions}
                initialMission={memoryMissionId}
                connected={daemonConnected}
              />
            )}

            {/* OPERATOR -> SUPERAGENT ROUTER CONFIG */}
            {section === 'operator' && (
              <>
                <SettingsPageHeader
                  title={tr('SuperAgent 路由配置')}
                  description={
                    <>
                      {tr('全局常驻 SuperAgent 复用本地 CLI Harness 驱动（固定运行于')}{' '}
                      <code className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[11.5px] text-primary">
                        {muhoHome}/superagent
                      </code>
                      {tr('），支持主视图与右侧常驻栏双形态。')}
                    </>
                  }
                />

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const nextConfig: SuperAgentConfig = {
                      client: saClient,
                      ...(saModel.trim() ? { model: saModel.trim() } : {}),
                      ...(saEffort.trim() ? { effort: saEffort.trim() } : {}),
                      auto_rotate_turns: Math.min(200, Math.max(10, Number(saAutoRotateTurns) || 40)),
                      proactive_callbacks: saProactiveCallbacks,
                    };
                    if (!daemonConnected) {
                      onSuperAgentConfigSaved?.(nextConfig);
                      onNotify?.(tr('已保存 SuperAgent 路由配置（演示模式）'), undefined, 'success');
                      return;
                    }
                    setSavingSaConfig(true);
                    try {
                      const res = await daemonApi.updateSuperAgentConfig({
                        ...nextConfig,
                        restart: true,
                      });
                      onSuperAgentConfigSaved?.(res.config, res.state);
                      onNotify?.(
                        tr('已保存 SuperAgent 路由配置'),
                        tr(
                          '当前驱动：{0}{1}',
                          res.config.client,
                          res.config.model ? ` · ${res.config.model}` : '',
                        ),
                        'success',
                      );
                    } catch (err) {
                      onNotify?.(
                        tr('保存 SuperAgent 配置失败'),
                        err instanceof Error ? err.message : String(err),
                        'warning',
                      );
                    } finally {
                      setSavingSaConfig(false);
                    }
                  }}
                >
                  <SettingsCard
                    icon={<Sparkles className="h-4 w-4" />}
                    title={tr('底层 Harness')}
                    footer={
                      <>
                        <span className="text-[12px] text-muted">
                          {HARNESS_UI_META[saClient].displayName}
                          {saModel.trim() ? ` · ${saModel.trim()}` : ''}
                          {saEffort.trim() ? ` · ${saEffort.trim()}` : ''}
                        </span>
                        <button
                          type="submit"
                          disabled={savingSaConfig}
                          className="inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                        >
                          <Save className="h-3.5 w-3.5" />
                          <span>{savingSaConfig ? tr('保存中…') : tr('保存')}</span>
                        </button>
                      </>
                    }
                    bodyClassName="space-y-5"
                  >
                    <HarnessSelector
                      ariaLabel={tr('底层 Harness')}
                      value={saClient}
                      showMeta
                      onChange={(next) => {
                        setSaClient(next);
                        setSaModel('');
                        setSaEffort('');
                      }}
                    />

                    <div className="border-t border-hairline pt-4">
                      <ModelEffortFields
                        client={saClient}
                        model={saModel}
                        effort={saEffort}
                        liveMode={daemonConnected}
                        layout="inline"
                        onChangeModel={setSaModel}
                        onChangeEffort={setSaEffort}
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-hairline pt-4">
                      <div className="rounded-xl border border-hairline bg-canvas/55 p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-[12.5px] font-medium text-primary">
                            {tr('自动换会话间隔（轮）')}
                          </label>
                          <input
                            type="number"
                            min={10}
                            max={200}
                            value={saAutoRotateTurns}
                            onChange={(e) => setSaAutoRotateTurns(Number(e.target.value) || 40)}
                            className="h-8 w-20 rounded-lg border border-hairline bg-surface px-2.5 text-right font-mono-code text-[12.5px] text-primary focus:border-accent focus:outline-none"
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {ROTATE_TURN_PRESETS.map((turns) => {
                            const active = saAutoRotateTurns === turns;
                            return (
                              <button
                                key={turns}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setSaAutoRotateTurns(turns)}
                                className={`rounded-md border px-2 py-0.5 font-mono-code text-[11px] transition-colors cursor-pointer ${
                                  active
                                    ? 'border-accent bg-accent-soft text-primary font-medium'
                                    : 'border-hairline bg-surface text-secondary hover:border-strong hover:text-primary'
                                }`}
                              >
                                {turns}
                              </button>
                            );
                          })}
                        </div>
                        <p className="text-[11.5px] leading-relaxed text-muted">
                          {tr(
                            '对话自动保存。达到设定轮数后，Bot 会在空闲时切换会话并自动找回相关内容。',
                          )}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-3 rounded-xl border border-hairline bg-canvas/55 p-3.5">
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-primary">
                            {tr('委派收敛主动汇报')}
                          </div>
                          <div className="mt-1 text-[11.5px] leading-relaxed text-muted">
                            {tr('仅在总控委派节点完成时安静唤醒')}
                          </div>
                        </div>
                        <ToggleSwitch
                          checked={saProactiveCallbacks}
                          label={tr('委派收敛主动汇报')}
                          onChange={setSaProactiveCallbacks}
                        />
                      </div>
                    </div>
                  </SettingsCard>
                </form>

                {daemonConnected && feishu && (
                  <SettingsCard
                    icon={<MessageSquare className="h-4 w-4" />}
                    title={tr('飞书私聊')}
                    headerAction={
                      <button
                        type="button"
                        disabled={loadingModels}
                        onClick={async () => {
                          try {
                            setFeishu((await daemonApi.getSuperAgentState()).feishu);
                          } catch {
                            onNotify?.(tr('飞书连接状态刷新失败'), undefined, 'warning');
                          }
                        }}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-canvas/60 px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                        title={tr('刷新连接状态')}
                      >
                        <span>{feishu.label}</span>
                        <RefreshCw className={`h-3.5 w-3.5 ${loadingModels ? 'animate-spin' : ''}`} />
                      </button>
                    }
                  >
                    <p className="text-[12.5px] text-muted break-all">
                      {tr('在 Muho Server 上配置')}{' '}
                      <code className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[11.5px] text-primary">
                        {muhoHome}/feishu.json
                      </code>
                      {tr('，重启 Server 后生效。')}
                    </p>
                    {(feishu.pending > 0 || feishu.unconfirmed > 0) && (
                      <p className="mt-2 text-[12px] text-secondary">
                        {tr('待回传')} {feishu.pending} {tr('条 · 发送结果待核实')}{' '}
                        {feishu.unconfirmed} {tr('条')}
                      </p>
                    )}
                  </SettingsCard>
                )}
              </>
            )}

            {/* DISPATCH -> MODELS */}
            {section === 'models' && (
              <>
                <SettingsPageHeader
                  title={tr('模型管理')}
                  description={tr('供自动调度选型的模型档位。')}
                  actions={
                    <>
                      <button
                        type="button"
                        onClick={() => void loadSettingsData()}
                        className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${loadingModels ? 'animate-spin' : ''}`} />
                        <span>{tr('刷新')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          showModelForm && !editingModelId ? resetModelForm() : openCreateModelForm()
                        }
                        className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{tr('新增模型')}</span>
                      </button>
                    </>
                  }
                />

                {showModelForm && (
                  <form onSubmit={handleSaveModel}>
                    <SettingsCard
                      highlighted
                      icon={<Cpu className="h-4 w-4" />}
                      title={
                        editingModelId ? tr('编辑档位：{0}', editingModelId) : tr('新增模型档位')
                      }
                      bodyClassName="space-y-4"
                      footer={
                        <div className="flex w-full justify-end gap-2">
                          <button
                            type="button"
                            onClick={resetModelForm}
                            className="h-8.5 rounded-lg border border-hairline bg-surface px-3.5 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                          >
                            {tr('取消')}
                          </button>
                          <button
                            type="submit"
                            className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
                          >
                            <Save className="h-3.5 w-3.5" />
                            <span>{editingModelId ? tr('更新') : tr('保存')}</span>
                          </button>
                        </div>
                      }
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        <div>
                          <label className="block text-[12px] font-medium text-secondary mb-1.5">
                            {tr('档位 ID')}
                          </label>
                          <input
                            required
                            value={modelIdDraft}
                            onChange={(e) => setModelIdDraft(e.target.value)}
                            placeholder={tr('如 agy-deep')}
                            className="h-9 w-full rounded-lg border border-hairline bg-canvas/60 px-3 text-[13px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[12px] font-medium text-secondary mb-1.5">
                            {tr('适用场景')}
                          </label>
                          <input
                            value={modelDescDraft}
                            onChange={(e) => setModelDescDraft(e.target.value)}
                            placeholder={tr('一句话描述适合的任务类型，供 Dispatcher 选型参考')}
                            className="h-9 w-full rounded-lg border border-hairline bg-canvas/60 px-3 text-[13px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                          />
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="text-[12px] font-medium text-secondary">Harness</div>
                        <HarnessSelector
                          ariaLabel="Harness"
                          compact
                          value={modelClientDraft}
                          onChange={(next) => {
                            if (next !== modelClientDraft) {
                              setModelClientDraft(next);
                              setModelNameDraft('');
                              setModelEffortDraft('');
                            }
                          }}
                        />
                      </div>

                      <div className="border-t border-hairline pt-4">
                        <ModelEffortFields
                          client={modelClientDraft}
                          model={modelNameDraft}
                          effort={modelEffortDraft}
                          liveMode={daemonConnected}
                          allowEmptyModel={false}
                          modelLabel={tr('模型名')}
                          effortLabel="Effort"
                          layout="inline"
                          onChangeModel={setModelNameDraft}
                          onChangeEffort={setModelEffortDraft}
                        />
                      </div>
                    </SettingsCard>
                  </form>
                )}

                <SettingsCard noPadding>
                  <div className="divide-y divide-hairline">
                    {models.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-start justify-between gap-4 px-4 py-4 sm:px-5 hover:bg-canvas/40 transition-colors"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-hairline bg-canvas/60">
                            <NodeAppIcon
                              node={{
                                agent: { client: m.client, sessionId: '', role: '' },
                                runningApp: m.client,
                              }}
                              className="h-4 w-4"
                            />
                          </span>
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[14px] font-semibold text-primary">{m.id}</span>
                              <span className="rounded-md bg-elevated px-2 py-0.5 font-mono-code text-[11.5px] text-secondary">
                                {m.client} / {m.model_name}
                              </span>
                              {m.effort && (
                                <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                                  {m.effort}
                                </span>
                              )}
                            </div>
                            <p className="text-[12.5px] leading-relaxed text-secondary">
                              {m.description || tr('未填写适用场景')}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => openEditModelForm(m)}
                            title={tr('编辑')}
                            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteModel(m.id)}
                            title={tr('删除')}
                            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-rose-500/12 hover:text-rose-600 transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                    {models.length === 0 && (
                      <div className="px-5 py-10 text-center text-[13px] text-muted">
                        {tr('暂无模型档位，点击右上角「新增模型」添加。')}
                      </div>
                    )}
                  </div>
                </SettingsCard>
              </>
            )}

            {/* DISPATCH -> SCHEDULER */}
            {section === 'scheduler' && (
              <>
                <SettingsPageHeader
                  title={tr('调度策略')}
                  description={tr('默认 Dispatcher 模型与各 Mission 调度状态。')}
                />

                {/* Global Dispatcher Defaults Card */}
                <form onSubmit={handleSaveDispatcherDefaults}>
                  <SettingsCard
                    icon={<SlidersHorizontal className="h-4 w-4" />}
                    title={tr('默认 Dispatcher')}
                    subtitle={tr('自动调度拉起 Dispatcher 时使用。')}
                    bodyClassName="space-y-4"
                    footer={
                      <>
                        <span className="font-mono-code text-[11.5px] text-muted">
                          {HARNESS_UI_META[defaultDispClient].shortLabel}
                          {defaultDispModel.trim()
                            ? ` / ${defaultDispModel.trim()}`
                            : ` ${tr('（原生默认模型）')}`}
                          {defaultDispEffort.trim() ? ` · ${defaultDispEffort.trim()}` : ''}
                        </span>
                        <button
                          type="submit"
                          disabled={savingDispDefaults}
                          className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                        >
                          <Save className="h-3.5 w-3.5" />
                          <span>{savingDispDefaults ? tr('保存中…') : tr('保存')}</span>
                        </button>
                      </>
                    }
                  >
                    {/* Direct Preset Chips (replaces model tier dropdown) */}
                    {models.length > 0 && (
                      <div className="space-y-2 rounded-xl border border-hairline bg-canvas/50 p-3.5">
                        <div className="text-[11.5px] font-medium text-muted">
                          {tr('快速套用档位')}
                        </div>
                        <SelectableChipGroup
                          ariaLabel={tr('快速套用档位')}
                          value={matchedDispatcherPresetId}
                          searchThreshold={8}
                          size="sm"
                          options={models.map((m) => ({
                            value: m.id,
                            label: m.id,
                            sublabel: `${m.client}/${m.model_name}`,
                            icon: (
                              <NodeAppIcon
                                node={{
                                  agent: { client: m.client, sessionId: '', role: '' },
                                  runningApp: m.client,
                                }}
                                className="h-3.5 w-3.5"
                              />
                            ),
                            title: m.description
                              ? `${m.id} (${m.client}/${m.model_name}) — ${m.description}`
                              : `${m.id} (${m.client}/${m.model_name})`,
                          }))}
                          onChange={(pickedId) => {
                            const picked = models.find((m) => m.id === pickedId);
                            if (!picked) return;
                            setDefaultDispClient(picked.client);
                            setDefaultDispModel(picked.model_name);
                            setDefaultDispEffort(picked.effort ?? '');
                          }}
                        />
                      </div>
                    )}

                    <div className="space-y-2">
                      <div className="text-[12.5px] font-medium text-secondary">
                        {tr('默认 Harness')}
                      </div>
                      <HarnessSelector
                        ariaLabel={tr('默认 Harness')}
                        compact
                        value={defaultDispClient}
                        onChange={(next) => {
                          if (next !== defaultDispClient) {
                            setDefaultDispClient(next);
                            setDefaultDispModel('');
                            setDefaultDispEffort('');
                          }
                        }}
                      />
                    </div>

                    <div className="border-t border-hairline pt-4">
                      <ModelEffortFields
                        client={defaultDispClient}
                        model={defaultDispModel}
                        effort={defaultDispEffort}
                        liveMode={daemonConnected}
                        allowEmptyModel
                        modelLabel={tr('默认模型')}
                        effortLabel={tr('默认 Effort')}
                        layout="inline"
                        onChangeModel={setDefaultDispModel}
                        onChangeEffort={setDefaultDispEffort}
                      />
                    </div>
                  </SettingsCard>
                </form>

                <SettingsCard noPadding>
                  <div className="divide-y divide-hairline">
                    {missions.map((m) => (
                      <div
                        key={m.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14px] font-semibold text-primary">{m.id}</span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                m.scheduler?.enabled
                                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-subtle text-muted'
                              }`}
                            >
                              {tr('自动调度：')}
                              {m.scheduler?.enabled ? tr('开启') : tr('关闭')}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                m.recovery?.auto_resume
                                  ? 'bg-sky-500/12 text-sky-700 dark:text-sky-300'
                                  : 'bg-subtle text-muted'
                              }`}
                            >
                              {tr('断网自愈：')}
                              {m.recovery?.auto_resume ? tr('开启') : tr('关闭')}
                            </span>
                          </div>
                          <p className="text-[12.5px] text-muted">
                            {tr('并发')} {m.scheduler?.max_concurrent_nodes ?? 3} {tr('· 返工')}{' '}
                            {m.scheduler?.max_rework_rounds ?? 2} {tr('次 · 续跑')}{' '}
                            {m.recovery?.max_attempts ?? 3} {tr('次')}
                          </p>
                        </div>
                        {onEditMission && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onEditMission(m.id);
                            }}
                            className="h-8 shrink-0 rounded-lg border border-hairline bg-canvas/55 px-3 text-[12.5px] font-medium text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                          >
                            {tr('配置')}
                          </button>
                        )}
                      </div>
                    ))}
                    {missions.length === 0 && (
                      <div className="px-5 py-8 text-center text-[13px] text-muted">
                        {tr('暂无 Mission。')}
                      </div>
                    )}
                  </div>
                </SettingsCard>
              </>
            )}

            {/* AGENT -> GLOSSARY */}
            {section === 'glossary' && (
              <>
                <SettingsPageHeader
                  title={tr('术语解释')}
                  description={tr('可选功能：在终端划词收集术语并批量解释。')}
                />

                {/* Standalone instant feature toggle */}
                <SettingsCard>
                  <SettingsRow
                    title={tr('启用术语功能')}
                    description={tr('开启后顶部栏显示「术语」入口，支持终端划词收集与词库查阅。')}
                    control={
                      <ToggleSwitch
                        checked={glEnabled}
                        disabled={savingGlossaryDefaults}
                        label={tr('启用术语功能')}
                        onChange={(next) => {
                          setGlEnabled(next);
                          void persistGlossaryDefaults(
                            { enabled: next },
                            { silentSuccessToast: true },
                          );
                        }}
                      />
                    }
                  />
                </SettingsCard>

                {glEnabled && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void persistGlossaryDefaults();
                    }}
                  >
                    <SettingsCard
                      bodyClassName="space-y-5"
                      footer={
                        <div className="flex w-full justify-end">
                          <button
                            type="submit"
                            disabled={savingGlossaryDefaults}
                            className="inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                          >
                            <Save className="h-3.5 w-3.5" />
                            <span>{savingGlossaryDefaults ? tr('保存中…') : tr('保存')}</span>
                          </button>
                        </div>
                      }
                    >
                      {/* Trigger modifier & default scope */}
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <label className="block text-[12.5px] font-medium text-secondary">
                            {tr('划词快捷键')}
                          </label>
                          <SegmentedControl<GlossaryTriggerModifier>
                            ariaLabel={tr('划词快捷键')}
                            fullWidth
                            wrap
                            size="sm"
                            value={glTrigger}
                            onChange={setGlTrigger}
                            options={[
                              { value: 'meta', label: tr('⌘ 拖选') },
                              { value: 'alt', label: tr('⌥ 拖选') },
                              { value: 'shift', label: tr('⇧ 拖选') },
                              { value: 'meta+alt', label: tr('⌘⌥ 拖选') },
                            ]}
                          />
                          <p className="text-[11.5px] text-muted">
                            {tr('选中文字后也可按')}{' '}
                            <kbd className="rounded border border-hairline bg-canvas px-1 font-mono-code text-[10px]">
                              ⌘E
                            </kbd>{' '}
                            {tr('入篮或')}{' '}
                            <kbd className="rounded border border-hairline bg-canvas px-1 font-mono-code text-[10px]">
                              ⌘⇧E
                            </kbd>{' '}
                            {tr('立即解释。')}
                          </p>
                        </div>

                        <div className="space-y-2">
                          <label className="block text-[12.5px] font-medium text-secondary">
                            {tr('默认词库')}
                          </label>
                          <SegmentedControl<GlossaryScope>
                            ariaLabel={tr('默认词库')}
                            fullWidth
                            size="sm"
                            value={glScope}
                            onChange={setGlScope}
                            options={[
                              { value: 'mission', label: tr('当前 Mission') },
                              { value: 'global', label: tr('全局词库') },
                            ]}
                          />
                        </div>
                      </div>

                      {/* Harness / Model / Effort (all direct components, no dropdown) */}
                      <div className="space-y-4 border-t border-hairline pt-4">
                        <div className="space-y-2">
                          <div className="text-[12.5px] font-medium text-secondary">
                            {tr('解释工具')}
                          </div>
                          <HarnessSelector
                            ariaLabel={tr('解释工具')}
                            compact
                            value={glClient}
                            onChange={(next) => {
                              setGlClient(next);
                              setGlModel('');
                              setGlEffort('');
                            }}
                          />
                        </div>

                        <ModelEffortFields
                          client={glClient}
                          model={glModel}
                          effort={glEffort}
                          liveMode={daemonConnected}
                          layout="inline"
                          onChangeModel={setGlModel}
                          onChangeEffort={setGlEffort}
                        />
                      </div>

                      {/* Collapsible advanced options */}
                      <div className="border-t border-hairline pt-3">
                        <button
                          type="button"
                          aria-expanded={glShowAdvanced}
                          onClick={() => setGlShowAdvanced((v) => !v)}
                          className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-secondary hover:text-primary transition-colors cursor-pointer"
                        >
                          {glShowAdvanced ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                          <span>{tr('高级选项')}</span>
                        </button>

                        {glShowAdvanced && (
                          <div className="mt-3.5 space-y-4 rounded-xl border border-hairline bg-canvas/55 p-4">
                            <div>
                              <div className="flex items-center justify-between text-[12px] mb-1.5">
                                <span className="font-medium text-secondary">
                                  {tr('上下文行数')}
                                </span>
                                <span className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-primary">
                                  ±{glContextLines} {tr('行')}
                                </span>
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={24}
                                step={1}
                                value={glContextLines}
                                onChange={(e) => setGlContextLines(Number(e.target.value))}
                                className="w-full accent-[var(--accent)]"
                              />
                            </div>

                            <div>
                              <label className="block text-[12px] font-medium text-secondary mb-1.5">
                                {tr('自定义解释提示词（可选）')}
                              </label>
                              <textarea
                                rows={2}
                                value={glCustomPrompt}
                                onChange={(e) => setGlCustomPrompt(e.target.value)}
                                placeholder={tr('例如：优先用系统工程类比解释，每条控制在 100 字以内')}
                                className="w-full rounded-lg border border-hairline bg-surface px-3 py-2 text-[12.5px] text-primary placeholder:text-muted focus:border-accent focus:outline-none resize-y"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </SettingsCard>
                  </form>
                )}
              </>
            )}

            {/* AGENT -> SKILLS & RULES */}
            {section === 'skills' && (
              <>
                <SettingsPageHeader
                  title={tr('规则与 Skill')}
                  description={tr('全局行为准则与内置 Skill，自动同步至各节点。')}
                  actions={
                    <button
                      type="button"
                      disabled={savingGlobalDocs}
                      onClick={() => void handleSaveGlobalDocs()}
                      className="inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" />
                      <span>{savingGlobalDocs ? tr('保存中…') : tr('保存')}</span>
                    </button>
                  }
                />

                {onOpenMachinesSkills && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-hairline bg-surface px-4 py-3 sm:px-5">
                    <span className="text-[12.5px] text-secondary">
                      {tr('第三方与精选 Skill 同步在「设备」中管理')}
                    </span>
                    <button
                      type="button"
                      onClick={onOpenMachinesSkills}
                      className="h-8 shrink-0 rounded-lg border border-hairline bg-canvas/60 px-3 text-[12px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
                    >
                      {tr('前往设备')}
                    </button>
                  </div>
                )}

                <SettingsCard
                  icon={<FileCode2 className="h-4 w-4" />}
                  title={tr('行为准则')}
                  headerAction={
                    <span className="font-mono-code text-[11.5px] text-muted">
                      .muho/AGENTS.md
                    </span>
                  }
                >
                  <textarea
                    rows={6}
                    value={globalAgentsMd}
                    onChange={(e) => setGlobalAgentsMd(e.target.value)}
                    className="w-full rounded-xl border border-hairline bg-canvas/55 p-3 font-mono-code text-[12px] leading-relaxed text-primary focus:border-accent focus:outline-none"
                  />
                </SettingsCard>

                <SettingsCard
                  icon={<FileCode2 className="h-4 w-4" />}
                  title="Muho Skill"
                  headerAction={
                    <span className="font-mono-code text-[11.5px] text-muted">
                      .muho/skills/muho/SKILL.md
                    </span>
                  }
                >
                  <textarea
                    rows={14}
                    value={globalSkillMd}
                    onChange={(e) => setGlobalSkillMd(e.target.value)}
                    className="w-full rounded-xl border border-hairline bg-canvas/55 p-3 font-mono-code text-[12px] leading-relaxed text-primary focus:border-accent focus:outline-none"
                  />
                </SettingsCard>
              </>
            )}

            {/* AGENT -> ARCHIVED SESSIONS */}
            {section === 'archives' && (
              <>
                <SettingsPageHeader
                  title={tr('会话归档')}
                  description={tr('检索已归档会话，支持查看轨迹与恢复。')}
                  actions={
                    <button
                      type="button"
                      onClick={() => void loadArchives()}
                      className="inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingArchives ? 'animate-spin' : ''}`} />
                      <span>{tr('刷新')}</span>
                    </button>
                  }
                />

                {/* Search + Direct Harness Filter Chips (no dropdown) */}
                <SettingsCard bodyClassName="space-y-3">
                  <div className="flex h-9.5 items-center gap-2 rounded-xl border border-hairline bg-canvas/60 px-3 focus-within:border-strong">
                    <Search className="h-3.5 w-3.5 text-muted shrink-0" />
                    <input
                      value={archiveQuery}
                      onChange={(e) => setArchiveQuery(e.target.value)}
                      placeholder={tr('搜索标题、摘要、标签或工作区…')}
                      className="w-full min-w-0 bg-transparent text-[13px] text-primary placeholder:text-muted focus:outline-none"
                    />
                    {archiveQuery && (
                      <button
                        type="button"
                        onClick={() => setArchiveQuery('')}
                        aria-label={tr('清空搜索')}
                        className="text-muted hover:text-primary cursor-pointer shrink-0"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <SelectableChipGroup
                    ariaLabel={tr('筛选 Harness')}
                    value={archiveClientFilter}
                    options={archiveFilterOptions}
                    onChange={setArchiveClientFilter}
                    size="xs"
                    searchThreshold={20}
                  />
                </SettingsCard>

                <SettingsCard noPadding>
                  <div className="divide-y divide-hairline">
                    {archives.map((arc) => {
                      const isPreviewOpen = previewArchiveId === arc.archive_id;
                      return (
                        <div key={arc.archive_id} className="px-4 py-4 sm:px-5 space-y-2.5">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="space-y-1 min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[14px] font-semibold text-primary">
                                  {arc.title}
                                </span>
                                <span className="inline-flex items-center gap-1 rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[11px] text-secondary">
                                  <NodeAppIcon
                                    node={{
                                      agent: { client: arc.client, sessionId: '', role: '' },
                                      runningApp: arc.client,
                                    }}
                                    className="h-3 w-3"
                                  />
                                  {arc.client}
                                </span>
                                <span className="rounded bg-subtle px-1.5 py-0.5 font-mono-code text-[11px] text-muted">
                                  {arc.mission_id}
                                  {arc.origin_mission_deleted ? tr(' (已删)') : ''}
                                </span>
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                                    arc.resume_mode === 'native'
                                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                      : 'bg-sky-500/12 text-sky-700 dark:text-sky-300'
                                  }`}
                                >
                                  {arc.resume_mode === 'native'
                                    ? tr('原生 Resume')
                                    : tr('摘要降级')}
                                </span>
                              </div>
                              <div className="font-mono-code text-[11.5px] text-muted break-all">
                                {arc.machine} · {arc.workspace_path}
                                {(arc.tags ?? []).length > 0
                                  ? ` · #${(arc.tags ?? []).join(' #')}`
                                  : ''}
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
                                className="h-8 rounded-lg border border-hairline bg-canvas/55 px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                              >
                                {isPreviewOpen ? tr('收起轨迹') : tr('查看轨迹')}
                              </button>
                              {onRestoreArchive && (
                                <button
                                  type="button"
                                  onClick={() => onRestoreArchive(arc)}
                                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                  <span>{tr('恢复')}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={async () => {
                                  if (daemonConnected) {
                                    await daemonApi.deleteArchive(arc.archive_id).catch(() => {});
                                    await loadArchives();
                                    onNotify?.(tr('已清除归档记录'), arc.archive_id, 'info');
                                  }
                                }}
                                title={tr('永久删除')}
                                className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-rose-500/12 hover:text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          {isPreviewOpen && (
                            <div className="rounded-xl border border-hairline bg-canvas/60 p-3 font-mono-code text-[11.5px] space-y-1.5 max-h-56 overflow-y-auto">
                              {previewTurns.length === 0 ? (
                                <div className="text-muted">{tr('暂无可读镜像轨迹')}</div>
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
                      <div className="px-5 py-10 text-center text-[13px] text-muted">
                        {loadingArchives
                          ? tr('加载中…')
                          : tr('暂无已归档会话。在节点菜单点击「归档」后将显示在此处。')}
                      </div>
                    )}
                  </div>
                </SettingsCard>
              </>
            )}

            {/* GENERAL -> APPEARANCE */}
            {section === 'appearance' && (
              <>
                <SettingsPageHeader
                  title={tr('外观')}
                  description={tr('自定义界面语言与工作台主题，切换后立即生效。')}
                />

                <SettingsCard>
                  <LanguagePicker />
                </SettingsCard>

                <SettingsCard
                  icon={<Palette className="h-4 w-4" />}
                  title={tr('工作台主题')}
                  subtitle={tr('选择工作台主题，切换后立即生效。')}
                >
                  <div className="theme-gallery grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {THEMES.map((item) => {
                      const active = item.id === theme;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => onChangeTheme(item.id)}
                          className={`group flex flex-col rounded-xl border p-3.5 text-left transition-all cursor-pointer ${
                            active
                              ? 'border-[var(--accent)] bg-accent-soft/55 ring-1 ring-[var(--accent)]'
                              : 'border-hairline bg-canvas/55 hover:border-strong hover:bg-elevated/45'
                          }`}
                        >
                          {/* Mini theme preview */}
                          <div
                            data-preview={item.id}
                            style={{ backgroundColor: item.swatches[0] }}
                            className="mb-3 h-16 w-full rounded-lg border border-black/10 dark:border-white/10 p-2 flex flex-col justify-between overflow-hidden"
                          >
                            <div className="flex items-center justify-between">
                              <span
                                style={{ backgroundColor: item.swatches[1] }}
                                className="h-2.5 w-14 rounded-sm opacity-90"
                              />
                              <span
                                style={{ backgroundColor: item.swatches[2] }}
                                className="h-2.5 w-6 rounded-full"
                              />
                            </div>
                            <div
                              style={{ backgroundColor: item.swatches[1] }}
                              className="h-6 w-full rounded-md border border-black/5 dark:border-white/5"
                            />
                          </div>

                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 text-[13.5px] font-semibold text-primary">
                                <span>{item.name}</span>
                                {item.isDark ? (
                                  <Moon className="h-3 w-3 text-muted" />
                                ) : (
                                  <Sun className="h-3 w-3 text-muted" />
                                )}
                              </div>
                              <div className="mt-0.5 text-[11.5px] text-muted truncate">
                                {item.tag}
                              </div>
                            </div>
                            {active && (
                              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent">
                                <Check className="h-3 w-3" />
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </SettingsCard>
              </>
            )}

            {/* GENERAL -> SYSTEM NOTIFICATIONS */}
            {section === 'notifications' && (
              <>
                <SettingsPageHeader
                  title={tr('系统通知')}
                  description={
                    windowsSoundOnly
                      ? tr('声音由 Server 所在的 Windows 设备播放。')
                      : tr('节点完成、受阻或异常时推送系统通知。')
                  }
                  actions={
                    <button
                      type="button"
                      disabled={!daemonConnected || testingNotif}
                      onClick={() => void handleSendTestNotif()}
                      className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                    >
                      <Bell className="h-3.5 w-3.5" />
                      <span>{testingNotif ? tr('发送中…') : tr('测试通知')}</span>
                    </button>
                  }
                />

                {!daemonConnected ? (
                  <SettingsCard>
                    <p className="text-[13px] text-muted">
                      {tr('连接 Muho Server 后可配置系统通知。')}
                    </p>
                  </SettingsCard>
                ) : notifStatus ? (
                  <div className="space-y-4">
                    {/* Master switch + direct Sound chips (no dropdown) */}
                    <SettingsCard bodyClassName="space-y-4">
                      <SettingsRow
                        title={tr('启用系统通知')}
                        badge={
                          <span className="rounded-md border border-hairline bg-elevated px-1.5 py-0.5 font-mono-code text-[10.5px] text-secondary truncate">
                            {notifStatus.provider === 'desktop_native'
                              ? tr('桌面原生')
                              : notifStatus.provider === 'macos_osascript'
                                ? tr('macOS 通知')
                                : windowsSoundOnly
                                  ? tr('Windows 提示音')
                                  : tr('{0} 暂不支持', notifStatus.platform)}
                          </span>
                        }
                        control={
                          <ToggleSwitch
                            checked={notifStatus.config.enabled}
                            label={tr('启用系统通知')}
                            onChange={(next) => void handlePatchNotif({ enabled: next })}
                          />
                        }
                      />

                      {!notifStatus.supported && (
                        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-[12px] text-amber-700 dark:text-amber-300">
                          {tr('当前平台')} {notifStatus.platform} {tr('暂不支持系统通知。')}
                        </div>
                      )}

                      {notifStatus.config.enabled && (
                        <div className="space-y-2.5 border-t border-hairline pt-4">
                          <div className="text-[12.5px] font-medium text-secondary">
                            {tr('提示音')}
                          </div>
                          <SelectableChipGroup
                            ariaLabel={tr('提示音')}
                            value={selectedSound}
                            options={soundOptions}
                            onChange={(nextSound) => void handlePatchNotif({ sound: nextSound })}
                            size="sm"
                            searchThreshold={20}
                          />
                        </div>
                      )}
                    </SettingsCard>

                    {/* Granular event toggles */}
                    {notifStatus.config.enabled && (
                      <SettingsCard noPadding>
                        <div className="divide-y divide-hairline">
                          {(
                            [
                              {
                                key: 'nodeCompleted',
                                title: tr('节点完成任务'),
                                desc: tr('Agent 完成回合或终端命令结束'),
                              },
                              {
                                key: 'nodeBlocked',
                                title: tr('节点等待确认'),
                                desc: tr('需要权限确认、提问或登录'),
                              },
                              {
                                key: 'nodeError',
                                title: tr('节点执行异常'),
                                desc: tr('节点进入 error 状态'),
                              },
                              {
                                key: 'inboxCreated',
                                title: tr('Inbox 人工请求'),
                                desc: tr('收到新的 Priority Inbox 事项'),
                              },
                              {
                                key: 'operatorCompleted',
                                title: tr('Muho Bot 回合完成'),
                                desc: tr('Muho Bot 完成当前回合'),
                              },
                            ] as const
                          ).map((item) => (
                            <SettingsRow
                              key={item.key}
                              className="px-4 py-3.5 sm:px-5"
                              title={item.title}
                              description={item.desc}
                              control={
                                <ToggleSwitch
                                  checked={Boolean(notifStatus.config?.events?.[item.key])}
                                  label={item.title}
                                  onChange={(next) =>
                                    void handlePatchNotif({
                                      events: { [item.key]: next },
                                    })
                                  }
                                />
                              }
                            />
                          ))}
                        </div>
                      </SettingsCard>
                    )}

                    {/* Collapsible recent delivered notifications */}
                    <SettingsCard noPadding>
                      <div className="flex items-center justify-between px-4 py-3.5 sm:px-5">
                        <button
                          type="button"
                          aria-expanded={showNotifHistory}
                          onClick={() => setShowNotifHistory((v) => !v)}
                          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-secondary hover:text-primary cursor-pointer"
                        >
                          {showNotifHistory ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {tr('最近通知记录')}
                            {(notifStatus.recent ?? []).length > 0
                              ? ` (${(notifStatus.recent ?? []).length})`
                              : ''}
                          </span>
                        </button>
                        {showNotifHistory && (
                          <button
                            type="button"
                            onClick={() => void loadNotifStatus()}
                            disabled={loadingNotif}
                            className="inline-flex items-center gap-1 text-[12px] text-secondary hover:text-primary cursor-pointer"
                          >
                            <RefreshCw
                              className={`h-3 w-3 ${loadingNotif ? 'animate-spin' : ''}`}
                            />
                            <span>{tr('刷新')}</span>
                          </button>
                        )}
                      </div>
                      {showNotifHistory && (
                        <div className="border-t border-hairline px-4 py-3.5 sm:px-5">
                          {(notifStatus.recent ?? []).length === 0 ? (
                            <div className="text-[12px] text-muted">{tr('暂无记录。')}</div>
                          ) : (
                            <div className="divide-y divide-hairline rounded-xl border border-hairline bg-canvas/45">
                              {(notifStatus.recent ?? []).map((entry) => (
                                <div
                                  key={entry.id}
                                  className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-[12px]"
                                >
                                  <div className="min-w-0 space-y-0.5">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-medium text-primary">
                                        {entry.title}
                                      </span>
                                      {entry.subtitle && (
                                        <span className="font-mono-code text-[11px] text-secondary truncate">
                                          {entry.subtitle}
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-muted break-words">{entry.body}</div>
                                    {entry.error && (
                                      <div className="text-rose-600 dark:text-rose-400">
                                        {tr('发送失败:')} {entry.error}
                                      </div>
                                    )}
                                  </div>
                                  <div className="shrink-0 text-right font-mono-code text-[11px] text-muted">
                                    <div>{new Date(entry.ts).toLocaleTimeString(getLocale())}</div>
                                    <div
                                      className={
                                        entry.delivered
                                          ? 'text-emerald-600 dark:text-emerald-400'
                                          : 'text-rose-500'
                                      }
                                    >
                                      {entry.delivered ? tr('已送达') : tr('失败')}
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </SettingsCard>
                  </div>
                ) : (
                  <SettingsCard>
                    <p className="text-[12.5px] text-muted">{tr('正在加载通知配置…')}</p>
                  </SettingsCard>
                )}
              </>
            )}

            {/* GENERAL -> SYSTEM & UPDATES */}
            {section === 'system' && (
              <SystemSettingsPanel
                daemonConnected={daemonConnected}
                systemInfo={systemInfo}
                loadingSystemInfo={loadingSystemInfo}
                onRefreshSystemInfo={loadSystemInfo}
                restartingDaemon={restartingDaemon}
                onRestartDaemon={onRestartDaemon}
                onNotify={onNotify}
              />
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
