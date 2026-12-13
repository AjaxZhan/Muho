import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Search,
  X,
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
  Download,
  Terminal,
  ExternalLink,
  Bell,
} from 'lucide-react';
import {
  ArchivedSessionItem,
  GlobalModelProfile,
  GlossaryDefaults,
  GlossaryScope,
  GlossaryTriggerModifier,
  HarnessClient,
  Mission,
  OperatorDefaults,
  ThemeId,
} from '../types/muho';
import {
  daemonApi,
  HcUpdateCheckResult,
  MuhoUpdateStatus,
  NotificationConfig,
  NotificationStatusResult,
  ServerClientTokenItem,
  SystemInfoResult,
} from '../api/daemonClient';
import {
  invokeLocalClipboardWrite,
  isRemoteServerContext,
  isTauriDesktop,
} from '../utils/desktopBridge';
import { THEMES } from './ThemePicker';
import { ModelEffortFields } from './ModelEffortPicker';
import { Select } from './Select';

export type SettingsSectionId =
  | 'operator'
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

const NAV_ITEMS: SettingsNavItem[] = [
  {
    id: 'operator',
    group: '总控',
    label: '默认配置',
    keywords: 'operator 总控 全局 默认 harness model effort cwd codex claude agy kimi',
    icon: <Sparkles className="h-4 w-4" />,
  },
  {
    id: 'models',
    group: 'Dispatch',
    label: '模型管理',
    keywords: 'dispatch model effort provider codex claude agy pi opencode kimi 模型 档位',
    icon: <Cpu className="h-4 w-4" />,
  },
  {
    id: 'scheduler',
    group: 'Dispatch',
    label: '调度策略',
    keywords: 'dispatch scheduler recovery auto resume 调度 自愈 断网 休眠 并发 返工',
    icon: <SlidersHorizontal className="h-4 w-4" />,
  },
  {
    id: 'glossary',
    group: 'Agent',
    label: '术语解释',
    keywords: 'glossary term 术语 词库 解释 划词 快捷键 harness model 便宜 模型',
    icon: <BookMarked className="h-4 w-4" />,
  },
  {
    id: 'skills',
    group: 'Agent',
    label: '规则与 Skill',
    keywords: 'agent skill agents.md kanban spec 规则 准则 规范',
    icon: <FileCode2 className="h-4 w-4" />,
  },
  {
    id: 'archives',
    group: 'Agent',
    label: '会话归档',
    keywords: 'agent archive session restore resume 归档 会话 恢复 搜索',
    icon: <Archive className="h-4 w-4" />,
  },
  {
    id: 'appearance',
    group: '通用',
    label: '外观',
    keywords: 'theme dark light appearance 主题 外观 明暗',
    icon: <Palette className="h-4 w-4" />,
  },
  {
    id: 'notifications',
    group: '通用',
    label: '系统通知',
    keywords: 'notification alert macos sound done complete blocked inbox 通知 提醒 声音 完成',
    icon: <Bell className="h-4 w-4" />,
  },
  {
    id: 'system',
    group: '通用',
    label: '系统与更新',
    keywords: 'system daemon restart update hc-core version github release 重启 更新 版本',
    icon: <Server className="h-4 w-4" />,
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
  onOperatorDefaultsSaved?: (defaults: OperatorDefaults) => void;
  glossaryDefaults?: GlossaryDefaults;
  onGlossaryDefaultsSaved?: (defaults: GlossaryDefaults) => void;
  onOpenMachinesSkills?: () => void;
  restartingDaemon?: boolean;
  onRestartDaemon?: () => Promise<void> | void;
  onNotify?: (title: string, description?: string, tone?: 'info' | 'success' | 'warning') => void;
}

function formatUptime(sec: number): string {
  if (sec < 60) return `${sec} 秒`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return `${hours} 小时 ${remMins} 分钟`;
  const days = Math.floor(hours / 24);
  return `${days} 天 ${hours % 24} 小时`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRuntimeModeLabel(mode: SystemInfoResult['runtimeMode']): string {
  switch (mode) {
    case 'desktop_sidecar':
      return 'Desktop App';
    case 'standalone_binary':
      return 'Standalone Binary';
    case 'supervised':
      return 'OS Service';
    case 'dev_source':
      return 'Dev Source';
  }
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  daemonConnected,
  theme,
  missions,
  initialSection = 'operator',
  onChangeTheme,
  onClose,
  onEditMission,
  onRestoreArchive,
  onOperatorDefaultsSaved,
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

  // Global Operator Defaults state
  const [opClient, setOpClient] = useState<HarnessClient | 'terminal'>('codex');
  const [opModel, setOpModel] = useState('');
  const [opEffort, setOpEffort] = useState('');
  const [opCwd, setOpCwd] = useState('');
  const [savingOpDefaults, setSavingOpDefaults] = useState(false);

  // Glossary Defaults state
  const [glEnabled, setGlEnabled] = useState<boolean>(glossaryDefaults?.enabled ?? true);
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
  const [savingGlossaryDefaults, setSavingGlossaryDefaults] = useState(false);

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

  // hc-core update & runtime state
  const [hcCheck, setHcCheck] = useState<HcUpdateCheckResult | null>(null);
  const [checkingHc, setCheckingHc] = useState(false);
  const [updatingHc, setUpdatingHc] = useState(false);
  const [restartingHc, setRestartingHc] = useState(false);
  const [updatingRemoteHc, setUpdatingRemoteHc] = useState<string | null>(null);

  // Muho GitHub Releases update state
  const [muhoUpdate, setMuhoUpdate] = useState<MuhoUpdateStatus | null>(null);
  const [checkingMuhoUpdate, setCheckingMuhoUpdate] = useState(false);
  const [deferredRestart, setDeferredRestart] = useState(false);
  const [showReleaseNotes, setShowReleaseNotes] = useState(false);

  // macOS System Notification state
  const [notifStatus, setNotifStatus] = useState<NotificationStatusResult | null>(null);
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
      const [mRes, hRes, agRes, skRes, opRes, glRes] = await Promise.all([
        daemonApi.listModels(),
        daemonApi.getHarnesses(),
        daemonApi.getGlobalAgentsMd(),
        daemonApi.getGlobalSkill(),
        daemonApi.getOperatorDefaults().catch(() => null),
        daemonApi.getGlossaryDefaults().catch(() => null),
      ]);
      setModels(mRes.models);
      if (mRes.dispatcher_defaults) {
        setDefaultDispClient(mRes.dispatcher_defaults.client);
        setDefaultDispModel(mRes.dispatcher_defaults.model ?? '');
        setDefaultDispEffort(mRes.dispatcher_defaults.effort ?? '');
      }
      if (opRes?.defaults) {
        setOpClient(opRes.defaults.client);
        setOpModel(opRes.defaults.model ?? '');
        setOpEffort(opRes.defaults.effort ?? '');
        setOpCwd(opRes.defaults.cwd ?? '');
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

  const [serverTokens, setServerTokens] = useState<ServerClientTokenItem[]>([]);
  const [pairingUri, setPairingUri] = useState<string | null>(null);
  const [pairingLoading, setPairingLoading] = useState(false);
  const [copiedPairUri, setCopiedPairUri] = useState(false);

  const loadServerTokens = async () => {
    if (!daemonConnected) return;
    try {
      const res = await daemonApi.listServerTokens();
      setServerTokens(res.tokens ?? []);
    } catch {
      // Ignore on older servers without /api/ui/server/tokens
    }
  };

  const handleGeneratePairing = async () => {
    if (!daemonConnected || pairingLoading) return;
    setPairingLoading(true);
    try {
      const res = await daemonApi.createServerPairing();
      setPairingUri(res.pairing_uri);
      onNotify?.('一次性配对串已生成', '有效期 5 分钟，最多允许 3 次错误尝试。', 'success');
    } catch (err) {
      onNotify?.('生成配对串失败', err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setPairingLoading(false);
    }
  };

  const handleRevokeServerToken = async (tokenId: string) => {
    try {
      await daemonApi.revokeServerToken(tokenId);
      await loadServerTokens();
      onNotify?.('已吊销客户端令牌', `令牌 ${tokenId} 已失效，活跃连接已立即断开。`, 'info');
    } catch (err) {
      onNotify?.('吊销失败', err instanceof Error ? err.message : String(err), 'warning');
    }
  };

  const loadSystemInfo = async () => {
    if (!daemonConnected) return;
    setLoadingSystemInfo(true);
    try {
      const info = await daemonApi.getSystemInfo();
      setSystemInfo(info);
      if (info.muhoHome) setMuhoHome(info.muhoHome);
      void loadServerTokens();
    } catch {
      // Keep previous system info on transient failure
    } finally {
      setLoadingSystemInfo(false);
    }
  };

  const loadHcUpdateCheck = async (force = false) => {
    if (!daemonConnected) return;
    setCheckingHc(true);
    try {
      const res = await daemonApi.checkHcUpdates(force);
      setHcCheck(res);
    } catch (err) {
      if (force) {
        onNotify?.(
          '检查 hc-core 更新失败',
          err instanceof Error ? err.message : String(err),
          'warning',
        );
      }
    } finally {
      setCheckingHc(false);
    }
  };

  const handleUpdateHcLocal = async (syncRemotes = false) => {
    if (!daemonConnected || updatingHc) return;
    setUpdatingHc(true);
    try {
      const res = await daemonApi.updateHcLocal({ syncRemotes });
      await loadHcUpdateCheck(true);
      const syncedCount = res.remoteResults.filter((r) => r.ok).length;
      onNotify?.(
        'hc-core 更新完成',
        `${res.previousVersion ?? '?'} → ${res.currentVersion ?? '?'}${
          syncedCount > 0 ? ` · 已同步 ${syncedCount} 台远端机器` : ''
        }（运行中的终端未中断）`,
        'success',
      );
    } catch (err) {
      onNotify?.(
        '更新 hc-core 失败',
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    } finally {
      setUpdatingHc(false);
    }
  };

  const handleRestartHcLocal = async () => {
    if (!daemonConnected || restartingHc) return;
    setRestartingHc(true);
    try {
      const res = await daemonApi.restartHcLocal();
      await loadHcUpdateCheck(false);
      onNotify?.(
        'hc-core 已重启',
        `当前版本 ${res.version ?? 'online'}（运行中的终端已保留）`,
        'success',
      );
    } catch (err) {
      onNotify?.(
        '重启 hc-core 失败',
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    } finally {
      setRestartingHc(false);
    }
  };

  const handleSyncRemoteHc = async (machineName: string) => {
    if (!daemonConnected || updatingRemoteHc) return;
    setUpdatingRemoteHc(machineName);
    try {
      await daemonApi.updateMachineHc(machineName);
      await loadHcUpdateCheck(true);
      onNotify?.('远端 hc-core 已同步更新', machineName, 'success');
    } catch (err) {
      onNotify?.(
        `同步远端 ${machineName} hc-core 失败`,
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    } finally {
      setUpdatingRemoteHc(null);
    }
  };

  const loadMuhoUpdateStatus = async () => {
    if (!daemonConnected) return;
    try {
      const status = await daemonApi.getMuhoUpdateStatus();
      setMuhoUpdate(status);
    } catch {
      // Ignore transient errors
    }
  };

  const handleCheckMuhoUpdate = async (force = true) => {
    if (!daemonConnected || checkingMuhoUpdate) return;
    setCheckingMuhoUpdate(true);
    try {
      const status = await daemonApi.checkMuhoUpdate(force);
      setMuhoUpdate(status);
      if (force) {
        if (status.error) {
          onNotify?.('检查 Muho 更新失败', status.error, 'warning');
        } else if (status.updateAvailable) {
          onNotify?.('发现 Muho 新版本', `v${status.currentVersion} → v${status.latestVersion}`, 'info');
        } else {
          onNotify?.('当前已是最新版本', `Muho v${status.currentVersion}`, 'success');
        }
      }
    } catch (err) {
      if (force) {
        onNotify?.(
          '检查 Muho 更新失败',
          err instanceof Error ? err.message : String(err),
          'warning',
        );
      }
    } finally {
      setCheckingMuhoUpdate(false);
    }
  };

  const handleStartMuhoUpdate = async () => {
    if (!daemonConnected) return;
    setDeferredRestart(false);
    try {
      const next = await daemonApi.applyMuhoUpdate(muhoUpdate?.latestVersion ?? undefined);
      setMuhoUpdate(next);
    } catch (err) {
      onNotify?.(
        '启动 Muho 更新失败',
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    }
  };

  useEffect(() => {
    if (!daemonConnected || !muhoUpdate) return;
    const activePhases = new Set(['downloading', 'verifying', 'installing']);
    if (!activePhases.has(muhoUpdate.phase)) return;
    const timer = window.setInterval(() => {
      void daemonApi
        .getMuhoUpdateStatus()
        .then((next) => setMuhoUpdate(next))
        .catch(() => {});
    }, 450);
    return () => window.clearInterval(timer);
  }, [daemonConnected, muhoUpdate?.phase]);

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
        '保存通知配置失败',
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
        onNotify?.('已发送 macOS 系统测试通知', '请查看屏幕右上角系统通知中心', 'success');
      } else {
        onNotify?.(
          '未能发送系统通知',
          res.error ?? res.skippedReason ?? '当前平台暂不支持',
          'warning',
        );
      }
    } catch (err) {
      onNotify?.(
        '发送测试通知失败',
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    } finally {
      setTestingNotif(false);
    }
  };

  useEffect(() => {
    if (section === 'system') {
      void loadSystemInfo();
      void loadHcUpdateCheck(false);
      void loadMuhoUpdateStatus();
    } else if (section === 'notifications') {
      void loadNotifStatus();
    }
  }, [section, daemonConnected]);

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
          editingModelId ? '已更新模型配置' : '已保存模型配置',
          `${profile.client}/${profile.model_name}${profile.effort ? ` [${profile.effort}]` : ''}`,
          'success',
        );
      } catch (err) {
        onNotify?.('保存失败', err instanceof Error ? err.message : String(err), 'warning');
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
        onNotify?.('已移除模型配置', id, 'info');
      } catch (err) {
        onNotify?.('删除失败', err instanceof Error ? err.message : String(err), 'warning');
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
      onNotify?.('演示模式', '连接真实 Muho Daemon 后可保存默认 Dispatcher 配置', 'info');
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
        '已保存 Dispatcher 默认配置',
        `${res.defaults.client}${res.defaults.model ? ` / ${res.defaults.model}` : '（原生默认模型）'}${res.defaults.effort ? ` · ${res.defaults.effort}` : ''}`,
        'success',
      );
    } catch (err) {
      onNotify?.('保存失败', err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setSavingDispDefaults(false);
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
      onNotify?.('已保存规则与 Skill', '后续 Reconcile / Sync 将自动同步至节点', 'success');
    } catch (err) {
      onNotify?.('保存失败', err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setSavingGlobalDocs(false);
    }
  };

  const handleCopyHome = () => {
    navigator.clipboard?.writeText(muhoHome);
    setCopiedHome(true);
    window.setTimeout(() => setCopiedHome(false), 1400);
  };

  return (
    <div className="flex h-full w-full bg-canvas text-primary select-none">
      {/* Left Settings Navigation */}
      <aside className="flex h-full w-[232px] shrink-0 flex-col border-r border-hairline bg-rail">
        <div data-tauri-drag-region className="flex h-12 items-center px-3">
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
          <div className="flex h-8.5 items-center gap-2 rounded-lg border border-hairline bg-surface px-2.5 focus-within:border-strong">
            <Search className="h-3.5 w-3.5 text-muted shrink-0" />
            <input
              ref={searchRef}
              type="text"
              value={navSearch}
              onChange={(e) => setNavSearch(e.target.value)}
              placeholder="搜索设置"
              className="w-full bg-transparent text-[13px] text-primary placeholder:text-muted focus:outline-none"
            />
            {navSearch ? (
              <button
                type="button"
                onClick={() => setNavSearch('')}
                className="text-muted hover:text-primary cursor-pointer shrink-0"
                title="清空搜索"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              <span className="font-mono-code text-[11px] text-muted shrink-0">⌘F</span>
            )}
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 pb-4 space-y-5">
          {GROUPS.map((grp) => {
            const items = filteredNav.filter((i) => i.group === grp);
            if (items.length === 0) return null;
            return (
              <div key={grp} className="space-y-0.5">
                <div className="px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted">
                  {grp}
                </div>
                {items.map((item) => {
                  const active = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSection(item.id)}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-elevated text-primary font-medium'
                          : 'text-secondary hover:bg-elevated/60 hover:text-primary'
                      }`}
                    >
                      <span className={active ? 'text-primary' : 'text-muted'}>{item.icon}</span>
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}

          {filteredNav.length === 0 && (
            <div className="px-3 py-6 text-center text-[12.5px] text-muted">
              未找到匹配设置
            </div>
          )}
        </nav>

        {/* Subtle MUHO_HOME footer */}
        <div className="border-t border-hairline px-3 py-2.5">
          <button
            type="button"
            onClick={handleCopyHome}
            title={`复制数据目录：${muhoHome}`}
            className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11px] text-muted hover:bg-elevated hover:text-secondary transition-colors cursor-pointer"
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
      <main className="flex flex-1 flex-col min-w-0 overflow-hidden bg-surface">
        {/* Top Breadcrumb Header */}
        <header
          data-tauri-drag-region
          className="flex h-12 shrink-0 items-center justify-between border-b border-hairline px-6"
        >
          <div className="flex items-center gap-2 text-[13px] text-muted">
            <span>设置</span>
            <span>/</span>
            <span>{activeNav.group}</span>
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
            {/* OPERATOR -> DEFAULTS */}
            {section === 'operator' && (
              <>
                <div>
                  <h1 className="text-[20px] font-semibold text-primary">总控默认配置</h1>
                  <p className="mt-1 text-[13px] text-secondary">
                    统一配置全局总控台新建会话时使用的 Harness、模型档位与默认工作目录。
                  </p>
                </div>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const nextDefaults: OperatorDefaults = {
                      client: opClient,
                      ...(opClient !== 'terminal' && opModel.trim()
                        ? { model: opModel.trim() }
                        : {}),
                      ...(opClient !== 'terminal' && opEffort.trim()
                        ? { effort: opEffort.trim() }
                        : {}),
                      ...(opCwd.trim() ? { cwd: opCwd.trim() } : {}),
                    };
                    if (!daemonConnected) {
                      onOperatorDefaultsSaved?.(nextDefaults);
                      onNotify?.('已保存总控默认配置（演示模式）', undefined, 'success');
                      return;
                    }
                    setSavingOpDefaults(true);
                    try {
                      const res = await daemonApi.saveOperatorDefaults(nextDefaults);
                      onOperatorDefaultsSaved?.(res.defaults);
                      onNotify?.(
                        '已保存总控默认配置',
                        `新建总控会话将默认使用 ${res.defaults.client}${res.defaults.model ? ` · ${res.defaults.model}` : ''}`,
                        'success',
                      );
                    } catch (err) {
                      onNotify?.(
                        '保存总控默认配置失败',
                        err instanceof Error ? err.message : String(err),
                        'warning',
                      );
                    } finally {
                      setSavingOpDefaults(false);
                    }
                  }}
                  className="max-w-xl rounded-xl border border-hairline bg-canvas/50 p-5 space-y-4"
                >
                  <div>
                    <label className="block text-[12px] font-medium text-secondary mb-1.5">
                      默认 Harness
                    </label>
                    <Select
                      size="sm"
                      value={opClient}
                      onChange={(val) => {
                        const next = val as HarnessClient | 'terminal';
                        setOpClient(next);
                        setOpModel('');
                        setOpEffort('');
                      }}
                      options={[
                        { value: 'codex', label: 'Codex CLI', meta: '--yolo' },
                        { value: 'claude', label: 'Claude Code', meta: '--dangerously-skip-permissions' },
                        { value: 'agy', label: 'Antigravity (AGY)', meta: '--dangerously-skip-permissions' },
                        { value: 'kimi', label: 'Kimi Code', meta: '--auto' },
                        { value: 'pi', label: 'Pi Agent', meta: '原生免审批' },
                        { value: 'opencode', label: 'OpenCode', meta: 'allow' },
                        { value: 'terminal', label: '纯终端 (Shell)', meta: '无 Agent' },
                      ]}
                    />
                  </div>

                  {opClient !== 'terminal' && (
                    <ModelEffortFields
                      client={opClient}
                      model={opModel}
                      effort={opEffort}
                      liveMode={daemonConnected}
                      size="sm"
                      onChangeModel={setOpModel}
                      onChangeEffort={setOpEffort}
                    />
                  )}

                  <div>
                    <label className="block text-[12px] font-medium text-secondary mb-1.5">
                      默认工作目录（留空则使用 MUHO_HOME）
                    </label>
                    <input
                      type="text"
                      value={opCwd}
                      onChange={(e) => setOpCwd(e.target.value)}
                      placeholder={muhoHome}
                      className="h-8 w-full rounded-lg border border-hairline bg-surface px-2.5 font-mono-code text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-hairline">
                    <span className="text-[11.5px] text-muted">
                      保存后在总控台点击「+」即可直接按此配置一键启动新会话
                    </span>
                    <button
                      type="submit"
                      disabled={savingOpDefaults}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" />
                      <span>{savingOpDefaults ? '保存中…' : '保存默认配置'}</span>
                    </button>
                  </div>
                </form>
              </>
            )}

            {/* DISPATCH -> MODELS */}
            {section === 'models' && (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h1 className="text-[20px] font-semibold text-primary">模型管理</h1>
                    <p className="mt-1 text-[13px] text-secondary">
                      维护供 Dispatcher 派发选型的模型档位，自动继承各 Harness 原生 Provider 与鉴权。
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
                      onClick={() => (showModelForm && !editingModelId ? resetModelForm() : openCreateModelForm())}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-medium hover:opacity-90 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>新增模型</span>
                    </button>
                  </div>
                </div>

                {showModelForm && (
                  <form
                    onSubmit={handleSaveModel}
                    className="rounded-xl border border-strong bg-canvas/50 p-4 space-y-3"
                  >
                    <div className="text-[13px] font-semibold text-primary">
                      {editingModelId ? `编辑档位：${editingModelId}` : '新增模型档位'}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-[12px] text-muted mb-1">档位 ID</label>
                        <input
                          required
                          value={modelIdDraft}
                          onChange={(e) => setModelIdDraft(e.target.value)}
                          placeholder="如 agy-deep"
                          className="h-9 w-full rounded-lg border border-hairline bg-surface px-3 text-[13px] text-primary focus:border-strong focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[12px] text-muted mb-1">Harness</label>
                        <select
                          value={modelClientDraft}
                          onChange={(e) => {
                            const next = e.target.value as HarnessClient;
                            if (next !== modelClientDraft) {
                              setModelClientDraft(next);
                              setModelNameDraft('');
                              setModelEffortDraft('');
                            }
                          }}
                          className="h-9 w-full rounded-lg border border-hairline bg-surface px-2.5 text-[13px] text-primary focus:border-strong focus:outline-none"
                        >
                          <option value="codex">codex</option>
                          <option value="claude">claude</option>
                          <option value="agy">agy</option>
                          <option value="pi">pi</option>
                          <option value="opencode">opencode</option>
                          <option value="kimi">kimi</option>
                        </select>
                      </div>
                      <ModelEffortFields
                        client={modelClientDraft}
                        model={modelNameDraft}
                        effort={modelEffortDraft}
                        liveMode={daemonConnected}
                        allowEmptyModel={false}
                        modelLabel="模型名"
                        effortLabel="Effort"
                        size="md"
                        onChangeModel={setModelNameDraft}
                        onChangeEffort={setModelEffortDraft}
                      />
                    </div>
                    <div>
                      <label className="block text-[12px] text-muted mb-1">适用场景</label>
                      <input
                        value={modelDescDraft}
                        onChange={(e) => setModelDescDraft(e.target.value)}
                        placeholder="一句话描述适合的任务类型，供 Dispatcher 选型参考"
                        className="h-9 w-full rounded-lg border border-hairline bg-surface px-3 text-[13px] text-primary focus:border-strong focus:outline-none"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={resetModelForm}
                        className="h-8 rounded-lg border border-hairline px-3 text-[12.5px] text-secondary hover:bg-elevated cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        className="h-8 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
                      >
                        {editingModelId ? '更新' : '保存'}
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
                          {m.effort && (
                            <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                              {m.effort}
                            </span>
                          )}
                        </div>
                        <p className="text-[13px] text-secondary">
                          {m.description || '未填写适用场景'}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditModelForm(m)}
                          title="编辑"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteModel(m.id)}
                          title="删除"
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

            {/* DISPATCH -> SCHEDULER */}
            {section === 'scheduler' && (
              <>
                <div>
                  <h1 className="text-[20px] font-semibold text-primary">调度策略</h1>
                  <p className="mt-1 text-[13px] text-secondary">
                    配置自动创建 Dispatcher 时的默认 Harness 与模型，并查看各 Mission 的调度状态。
                  </p>
                </div>

                {/* Global Dispatcher Defaults Card */}
                <form
                  onSubmit={handleSaveDispatcherDefaults}
                  className="rounded-xl border border-hairline bg-surface p-5 space-y-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[14px] font-semibold text-primary">
                        默认 Dispatcher 配置
                      </div>
                      <div className="mt-0.5 text-[12px] text-muted">
                        开启自动调度且尚未创建 dispatcher 节点时，将按此默认配置自动拉起。
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {models.length > 0 && (
                        <select
                          defaultValue=""
                          onChange={(e) => {
                            const picked = models.find((m) => m.id === e.target.value);
                            if (!picked) return;
                            setDefaultDispClient(picked.client);
                            setDefaultDispModel(picked.model_name);
                            setDefaultDispEffort(picked.effort ?? '');
                            e.target.value = '';
                          }}
                          className="h-8 rounded-lg border border-hairline bg-canvas px-2 text-[12px] text-secondary"
                        >
                          <option value="">套用模型档位…</option>
                          {models.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.id} ({m.client}/{m.model_name})
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="submit"
                        disabled={savingDispDefaults}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <Save className="h-3.5 w-3.5" />
                        <span>{savingDispDefaults ? '保存中…' : '保存'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[12px] text-muted mb-1">默认 Harness</label>
                      <select
                        value={defaultDispClient}
                        onChange={(e) => {
                          const next = e.target.value as HarnessClient;
                          if (next !== defaultDispClient) {
                            setDefaultDispClient(next);
                            setDefaultDispModel('');
                            setDefaultDispEffort('');
                          }
                        }}
                        className="h-9 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-[13px] text-primary focus:border-strong focus:outline-none"
                      >
                        <option value="codex">Codex</option>
                        <option value="claude">Claude</option>
                        <option value="agy">Antigravity</option>
                        <option value="pi">Pi</option>
                        <option value="opencode">OpenCode</option>
                        <option value="kimi">Kimi Code</option>
                      </select>
                    </div>
                    <ModelEffortFields
                      client={defaultDispClient}
                      model={defaultDispModel}
                      effort={defaultDispEffort}
                      liveMode={daemonConnected}
                      allowEmptyModel
                      modelLabel="默认模型"
                      effortLabel="默认 Effort"
                      size="md"
                      onChangeModel={setDefaultDispModel}
                      onChangeEffort={setDefaultDispEffort}
                    />
                  </div>
                </form>

                <div className="rounded-xl border border-hairline bg-surface divide-y divide-[var(--border-hairline)]">
                  {missions.map((m) => (
                    <div key={m.id} className="flex items-center justify-between gap-4 px-5 py-4">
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
                          并发 {m.scheduler?.max_concurrent_nodes ?? 3} · 返工{' '}
                          {m.scheduler?.max_rework_rounds ?? 2} 次 · 续跑{' '}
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
                          className="h-8 shrink-0 rounded-lg border border-hairline px-3 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                        >
                          配置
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

            {/* AGENT -> SKILLS & RULES */}
            {/* AGENT -> GLOSSARY */}
            {section === 'glossary' && (
              <>
                <div>
                  <h1 className="text-[20px] font-semibold text-primary">术语解释与词库</h1>
                  <p className="mt-1 text-[13px] text-secondary">
                    配置终端长按修饰键划词收集、上下文自动切片，以及单轮只读批量解释所使用的 Harness 与便宜模型组合。
                  </p>
                </div>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const nextDefaults: GlossaryDefaults = {
                      enabled: glEnabled,
                      client: glClient,
                      ...(glModel.trim() ? { model: glModel.trim() } : {}),
                      ...(glEffort.trim() ? { effort: glEffort.trim() } : {}),
                      trigger_modifier: glTrigger,
                      context_lines: Math.max(0, Math.min(30, Math.round(glContextLines))),
                      default_scope: glScope,
                      ...(glCustomPrompt.trim()
                        ? { custom_instructions: glCustomPrompt.trim() }
                        : {}),
                    };
                    if (!daemonConnected) {
                      onGlossaryDefaultsSaved?.(nextDefaults);
                      onNotify?.('已保存术语解释配置（演示模式）', undefined, 'success');
                      return;
                    }
                    setSavingGlossaryDefaults(true);
                    try {
                      const res = await daemonApi.updateGlossaryDefaults(nextDefaults);
                      onGlossaryDefaultsSaved?.(res.defaults);
                      onNotify?.(
                        '已保存术语解释配置',
                        `批量解释将使用 ${res.defaults.client}${res.defaults.model ? ` · ${res.defaults.model}` : ''}${res.defaults.effort ? ` (${res.defaults.effort})` : ''}`,
                        'success',
                      );
                    } catch (err) {
                      onNotify?.(
                        '保存术语解释配置失败',
                        err instanceof Error ? err.message : String(err),
                        'warning',
                      );
                    } finally {
                      setSavingGlossaryDefaults(false);
                    }
                  }}
                  className="max-w-2xl rounded-xl border border-hairline bg-canvas/50 p-5 space-y-5"
                >
                  {/* Enable switch */}
                  <div className="flex items-center justify-between gap-4 pb-3 border-b border-hairline">
                    <div>
                      <div className="text-[13px] font-semibold text-primary">启用内置终端划词收集</div>
                      <p className="text-[12px] text-secondary mt-0.5">
                        在终端中长按快捷键拖选文字自动加入待解释清单，并自动截取上下文，不打断当前 TUI 会话。
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={glEnabled}
                      onClick={() => setGlEnabled((v) => !v)}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                        glEnabled ? 'bg-accent' : 'bg-elevated border border-hairline'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                          glEnabled ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>

                  {/* Trigger modifier */}
                  <div className="space-y-2">
                    <label className="block text-[12px] font-medium text-secondary">
                      长按快捷键 + 鼠标拖选自动入篮
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {(
                        [
                          {
                            value: 'meta' as const,
                            title: '⌘ Cmd + 拖选',
                            desc: '常规终端按 ⌘ 拖选即入篮；TUI 鼠标模式可配合 ⌘+⌥ 拖选',
                          },
                          {
                            value: 'alt' as const,
                            title: '⌥ Option + 拖选（Herdr 风格）',
                            desc: '单键穿透 TUI 鼠标捕获，松手直接入篮，最顺手',
                          },
                          {
                            value: 'shift' as const,
                            title: '⇧ Shift + 拖选',
                            desc: '单键穿透 TUI 鼠标捕获，且不与 ⌥ 常规复制冲突',
                          },
                          {
                            value: 'meta+alt' as const,
                            title: '⌘ + ⌥ 组合拖选',
                            desc: '显式双键触发，完全隔离日常选词复制行为',
                          },
                        ] as const
                      ).map((opt) => {
                        const active = glTrigger === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setGlTrigger(opt.value)}
                            className={`rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                              active
                                ? 'border-accent bg-accent/10'
                                : 'border-hairline bg-surface hover:border-strong'
                            }`}
                          >
                            <div className="text-[12.5px] font-semibold text-primary">
                              {opt.title}
                            </div>
                            <div className="text-[11px] text-secondary mt-0.5 leading-snug">
                              {opt.desc}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-[11px] text-muted">
                      此外，任意普通选词后始终支持 <kbd className="rounded border border-hairline bg-surface px-1 font-mono-code text-[10px]">⌘E</kbd> 入篮、<kbd className="rounded border border-hairline bg-surface px-1 font-mono-code text-[10px]">⌘⇧E</kbd> 秒解，以及右下角不抢焦点悬浮按钮。
                    </p>
                  </div>

                  {/* Context lines & default scope */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[12px] font-medium text-secondary mb-1.5">
                        自动上下文切片行数（选区上下各 N 行）
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="range"
                          min={0}
                          max={24}
                          step={1}
                          value={glContextLines}
                          onChange={(e) => setGlContextLines(Number(e.target.value))}
                          className="flex-1 accent-[var(--accent)]"
                        />
                        <span className="w-14 text-right font-mono-code text-[12px] text-primary">
                          ±{glContextLines} 行
                        </span>
                      </div>
                    </div>
                    <div>
                      <label className="block text-[12px] font-medium text-secondary mb-1.5">
                        新收集词条默认归属词库
                      </label>
                      <Select
                        size="sm"
                        value={glScope}
                        onChange={(val) => setGlScope(val as GlossaryScope)}
                        options={[
                          {
                            value: 'mission',
                            label: '当前 Mission 词库',
                            meta: '同步至 shared/glossary.md，同 Mission Agent 可检索',
                          },
                          {
                            value: 'global',
                            label: '全局个人词库',
                            meta: '跨所有 Mission 共享',
                          },
                        ]}
                      />
                    </div>
                  </div>

                  {/* Independent Harness / Model / Effort Selection */}
                  <div className="space-y-3 pt-3 border-t border-hairline">
                    <div>
                      <label className="block text-[12px] font-medium text-secondary mb-1.5">
                        解释 Harness（只读单轮批处理）
                      </label>
                      <Select
                        size="sm"
                        value={glClient}
                        onChange={(val) => {
                          const next = val as HarnessClient;
                          setGlClient(next);
                          setGlModel('');
                          setGlEffort('');
                        }}
                        options={[
                          { value: 'codex', label: 'Codex CLI', meta: 'codex exec -s read-only' },
                          { value: 'claude', label: 'Claude Code', meta: 'claude -p --permission-mode plan' },
                          { value: 'agy', label: 'Antigravity (AGY)', meta: 'agy -p --mode plan' },
                          { value: 'kimi', label: 'Kimi Code', meta: 'kimi --print' },
                          { value: 'pi', label: 'Pi Agent', meta: 'pi -p --no-session' },
                          { value: 'opencode', label: 'OpenCode', meta: 'opencode run' },
                        ]}
                      />
                    </div>

                    <ModelEffortFields
                      client={glClient}
                      model={glModel}
                      effort={glEffort}
                      liveMode={daemonConnected}
                      size="sm"
                      onChangeModel={setGlModel}
                      onChangeEffort={setGlEffort}
                    />
                  </div>

                  {/* Optional custom instructions */}
                  <div>
                    <label className="block text-[12px] font-medium text-secondary mb-1.5">
                      附加解释风格提示词（可选）
                    </label>
                    <textarea
                      rows={2}
                      value={glCustomPrompt}
                      onChange={(e) => setGlCustomPrompt(e.target.value)}
                      placeholder="例如：优先用系统工程/分布式类比解释，每条控制在 100 字以内，不要泛泛而谈。"
                      className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-2 text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none resize-y"
                    />
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-hairline">
                    <span className="text-[11.5px] text-muted">
                      保存后立即同步到所有内置终端与术语抽屉
                    </span>
                    <button
                      type="submit"
                      disabled={savingGlossaryDefaults}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" />
                      <span>{savingGlossaryDefaults ? '保存中…' : '保存术语配置'}</span>
                    </button>
                  </div>
                </form>
              </>
            )}

            {/* AGENT -> SKILLS & RULES */}
            {section === 'skills' && (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h1 className="text-[20px] font-semibold text-primary">规则与 Skill</h1>
                    <p className="mt-1 text-[13px] text-secondary">
                      维护全局行为准则与内置 Muho Skill，自动同步至各 Agent 节点。
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={savingGlobalDocs}
                    onClick={() => void handleSaveGlobalDocs()}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{savingGlobalDocs ? '保存中…' : '保存'}</span>
                  </button>
                </div>

                <div className="space-y-4">
                  {onOpenMachinesSkills && (
                    <div className="flex items-center justify-between gap-4 rounded-xl border border-hairline bg-canvas/60 px-4 py-3">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-primary">
                          第三方与精选 Skill 同步已迁至「设备」模块
                        </div>
                        <div className="text-[12px] text-muted mt-0.5">
                          支持从 GitHub 或本机复制导入更多 Skill，并两段式同步到所有在线设备与 Harness。
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={onOpenMachinesSkills}
                        className="h-8 shrink-0 rounded-lg border border-hairline bg-surface px-3 text-[12.5px] font-medium text-primary hover:bg-elevated cursor-pointer"
                      >
                        前往 Skill 同步
                      </button>
                    </div>
                  )}
                  <div className="rounded-xl border border-hairline bg-surface p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13.5px] font-semibold text-primary">行为准则</span>
                      <span className="font-mono-code text-[11.5px] text-muted">.muho/AGENTS.md</span>
                    </div>
                    <textarea
                      rows={6}
                      value={globalAgentsMd}
                      onChange={(e) => setGlobalAgentsMd(e.target.value)}
                      className="w-full rounded-lg border border-hairline bg-canvas/50 p-3 font-mono-code text-[12px] text-primary focus:border-strong focus:outline-none"
                    />
                  </div>
                  <div className="rounded-xl border border-hairline bg-surface p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13.5px] font-semibold text-primary">Muho Skill</span>
                      <span className="font-mono-code text-[11.5px] text-muted">
                        .muho/skills/muho/SKILL.md
                      </span>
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

            {/* AGENT -> ARCHIVED SESSIONS */}
            {section === 'archives' && (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h1 className="text-[20px] font-semibold text-primary">会话归档</h1>
                    <p className="mt-1 text-[13px] text-secondary">
                      跨 Mission 检索已归档会话，支持查看轨迹与一键恢复为节点。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadArchives()}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-hairline px-3 text-[13px] text-secondary hover:bg-elevated cursor-pointer"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingArchives ? 'animate-spin' : ''}`} />
                    <span>刷新</span>
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 flex-1 items-center gap-2 rounded-lg border border-hairline bg-canvas/50 px-3 focus-within:border-strong">
                    <Search className="h-3.5 w-3.5 text-muted" />
                    <input
                      value={archiveQuery}
                      onChange={(e) => setArchiveQuery(e.target.value)}
                      placeholder="搜索标题、摘要、标签或工作区…"
                      className="w-full bg-transparent text-[13px] text-primary placeholder:text-muted focus:outline-none"
                    />
                  </div>
                  <select
                    value={archiveClientFilter}
                    onChange={(e) => setArchiveClientFilter(e.target.value)}
                    className="h-9 rounded-lg border border-hairline bg-surface px-2.5 text-[13px] text-primary focus:border-strong focus:outline-none"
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
                                <span>恢复</span>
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
                              title="永久删除"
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

            {/* GENERAL -> APPEARANCE */}
            {section === 'appearance' && (
              <>
                <div>
                  <h1 className="text-[20px] font-semibold text-primary">外观</h1>
                  <p className="mt-1 text-[13px] text-secondary">
                    选择工作台主题，切换后立即生效。
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {THEMES.map((item) => {
                    const active = item.id === theme;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onChangeTheme(item.id)}
                        className={`group flex flex-col rounded-xl border p-3.5 text-left transition-all cursor-pointer ${
                          active
                            ? 'border-[var(--accent)] bg-elevated/70 ring-1 ring-[var(--accent)]'
                            : 'border-hairline bg-surface hover:border-strong hover:bg-elevated/40'
                        }`}
                      >
                        {/* Mini theme preview */}
                        <div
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
              </>
            )}

            {/* GENERAL -> SYSTEM NOTIFICATIONS */}
            {section === 'notifications' && (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h1 className="text-[20px] font-semibold text-primary">系统通知</h1>
                    <p className="mt-1 text-[13px] text-secondary">
                      对接 macOS 原生通知中心，在任意 Mission 的节点完成任务、受阻等待确认或出现异常时即时提醒你。
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={!daemonConnected || testingNotif}
                    onClick={() => void handleSendTestNotif()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    <Bell className="h-3.5 w-3.5" />
                    <span>{testingNotif ? '发送中…' : '发送测试通知'}</span>
                  </button>
                </div>

                {!daemonConnected ? (
                  <div className="rounded-xl border border-hairline bg-surface p-5 text-[13px] text-muted">
                    连接本地 Muho Daemon 后可配置并启用系统通知。
                  </div>
                ) : notifStatus ? (
                  <div className="space-y-4">
                    {/* Master switch + sound */}
                    <div className="rounded-xl border border-hairline bg-surface p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <h2 className="text-[15px] font-semibold text-primary">
                              启用系统通知
                            </h2>
                            <span className="rounded-md border border-hairline bg-elevated px-2 py-0.5 font-mono-code text-[11px] text-secondary">
                              {notifStatus.provider === 'desktop_native'
                                ? 'Muho 桌面端原生通知（点击直达）'
                                : notifStatus.provider === 'macos_osascript'
                                  ? 'macOS 系统通知（后台兜底）'
                                  : `${notifStatus.platform} (暂不支持)`}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[12.5px] text-muted">
                            通知标题与副标题会自动标明所属 Mission 名称与 Node ID，无需切回窗口即可掌握进展。
                          </p>
                        </div>
                        <label className="inline-flex items-center gap-2 text-[13px] font-medium text-primary cursor-pointer">
                          <input
                            type="checkbox"
                            checked={notifStatus.config.enabled}
                            onChange={(e) => void handlePatchNotif({ enabled: e.target.checked })}
                            className="h-4 w-4 rounded border-hairline"
                          />
                          <span>{notifStatus.config.enabled ? '已开启' : '已关闭'}</span>
                        </label>
                      </div>

                      {!notifStatus.supported && (
                        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-[12px] text-amber-700 dark:text-amber-300">
                          当前宿主机平台为 {notifStatus.platform}，目前首期仅对接 macOS 系统通知。
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3">
                        <div>
                          <div className="text-[13px] font-medium text-primary">通知提示音</div>
                          <div className="text-[12px] text-muted">
                            选择 macOS 系统提示音或设为静音。
                          </div>
                        </div>
                        <select
                          value={notifStatus.config.sound}
                          onChange={(e) => void handlePatchNotif({ sound: e.target.value })}
                          className="h-8 rounded-lg border border-hairline bg-canvas px-2.5 text-[12.5px] text-primary"
                        >
                          <option value="Glass">Glass（默认）</option>
                          <option value="Ping">Ping</option>
                          <option value="Pop">Pop</option>
                          <option value="Hero">Hero</option>
                          <option value="Submarine">Submarine</option>
                          <option value="Basso">Basso</option>
                          <option value="Funk">Funk</option>
                          <option value="Purr">Purr</option>
                          <option value="">静音（无提示音）</option>
                        </select>
                      </div>
                    </div>

                    {/* Granular event toggles */}
                    <div className="rounded-xl border border-hairline bg-surface divide-y divide-hairline">
                      {(
                        [
                          {
                            key: 'nodeCompleted',
                            title: 'Mission 节点完成任务',
                            desc: '当 Agent 节点从 working 变为 done / idle，或纯终端命令执行结束时提醒',
                          },
                          {
                            key: 'nodeBlocked',
                            title: 'Mission 节点受阻等待确认',
                            desc: '当节点进入 blocked 状态（如权限确认、交互提问或登录验证）时提醒',
                          },
                          {
                            key: 'nodeError',
                            title: 'Mission 节点执行异常',
                            desc: '当节点进入 error 状态时立即提醒以便及时排查',
                          },
                          {
                            key: 'inboxCreated',
                            title: 'Priority Inbox 人工介入请求',
                            desc: '当节点调用 muho ask-human 或上报阻塞事件进入收件箱时提醒',
                          },
                          {
                            key: 'operatorCompleted',
                            title: '全局总控台回合完成',
                            desc: '当总控台 Agent 从 working 变为 done / idle 时提醒',
                          },
                        ] as const
                      ).map((item) => (
                        <label
                          key={item.key}
                          className="flex items-center justify-between gap-4 px-5 py-3.5 cursor-pointer hover:bg-elevated/30"
                        >
                          <div>
                            <div className="text-[13.5px] font-medium text-primary">
                              {item.title}
                            </div>
                            <div className="mt-0.5 text-[12px] text-muted">{item.desc}</div>
                          </div>
                          <input
                            type="checkbox"
                            disabled={!notifStatus.config.enabled}
                            checked={notifStatus.config.events[item.key]}
                            onChange={(e) =>
                              void handlePatchNotif({
                                events: { [item.key]: e.target.checked },
                              })
                            }
                            className="h-4 w-4 shrink-0 rounded border-hairline"
                          />
                        </label>
                      ))}
                    </div>

                    {/* Recent delivered notifications */}
                    <div className="rounded-xl border border-hairline bg-surface p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-[13.5px] font-semibold text-primary">
                          最近通知记录
                        </h3>
                        <button
                          type="button"
                          onClick={() => void loadNotifStatus()}
                          disabled={loadingNotif}
                          className="inline-flex items-center gap-1 text-[12px] text-secondary hover:text-primary cursor-pointer"
                        >
                          <RefreshCw className={`h-3 w-3 ${loadingNotif ? 'animate-spin' : ''}`} />
                          <span>刷新</span>
                        </button>
                      </div>
                      {notifStatus.recent.length === 0 ? (
                        <div className="text-[12.5px] text-muted py-2">
                          本次 Daemon 运行期间尚未触发系统通知。可点击右上角「发送测试通知」验证 macOS 通知权限。
                        </div>
                      ) : (
                        <div className="divide-y divide-hairline rounded-lg border border-hairline bg-canvas/40">
                          {notifStatus.recent.map((entry) => (
                            <div
                              key={entry.id}
                              className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-[12px]"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex items-center gap-2">
                                  <span className="font-medium text-primary">{entry.title}</span>
                                  {entry.subtitle && (
                                    <span className="font-mono-code text-[11px] text-secondary truncate">
                                      {entry.subtitle}
                                    </span>
                                  )}
                                </div>
                                <div className="text-muted break-words">{entry.body}</div>
                                {entry.error && (
                                  <div className="text-rose-600 dark:text-rose-400">
                                    发送失败: {entry.error}
                                  </div>
                                )}
                              </div>
                              <div className="shrink-0 text-right font-mono-code text-[11px] text-muted">
                                <div>{new Date(entry.ts).toLocaleTimeString()}</div>
                                <div
                                  className={
                                    entry.delivered
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-rose-500'
                                  }
                                >
                                  {entry.delivered ? '已送达' : '失败'}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="text-[12.5px] text-muted">正在加载通知配置…</div>
                )}
              </>
            )}

            {/* GENERAL -> SYSTEM & UPDATES */}
            {section === 'system' && (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h1 className="text-[20px] font-semibold text-primary">系统与更新</h1>
                    <p className="mt-1 text-[13px] text-secondary">
                      管理 Muho Central Daemon 生命周期、检查与更新 Muho 及 hc-core 运行时。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadSystemInfo()}
                    disabled={!daemonConnected || loadingSystemInfo}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingSystemInfo ? 'animate-spin' : ''}`} />
                    <span>刷新状态</span>
                  </button>
                </div>

                {/* Card 1: Muho Daemon Runtime */}
                <div className="rounded-xl border border-hairline bg-surface p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h2 className="text-[15px] font-semibold text-primary">Muho Central Daemon</h2>
                        {systemInfo && (
                          <span className="rounded-md border border-hairline bg-elevated px-2 py-0.5 font-mono-code text-[11px] text-secondary">
                            {formatRuntimeModeLabel(systemInfo.runtimeMode)}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[12.5px] text-muted">
                        所有 Agent 与纯终端均由 hc-core 托管，重启 Daemon 不会中断任何运行中的终端或会话。
                      </p>
                    </div>
                    {onRestartDaemon && (
                      <button
                        type="button"
                        disabled={!daemonConnected || restartingDaemon}
                        onClick={async () => {
                          await onRestartDaemon();
                          await loadSystemInfo();
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <RotateCcw className={`h-3.5 w-3.5 ${restartingDaemon ? 'animate-spin' : ''}`} />
                        <span>{restartingDaemon ? '正在重启…' : '重启 Daemon'}</span>
                      </button>
                    )}
                  </div>

                  {!daemonConnected ? (
                    <div className="rounded-lg border border-hairline bg-canvas/60 px-4 py-3 text-[12.5px] text-muted">
                      当前处于离线 Demo 模式，未连接到本地 Muho Daemon。
                    </div>
                  ) : systemInfo ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono-code text-[12px]">
                      <div className="rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2.5">
                        <div className="text-[11px] text-muted font-sans">当前版本</div>
                        <div className="mt-0.5 text-primary font-semibold">
                          v{systemInfo.version}
                          {systemInfo.commitSha ? (
                            <span className="ml-1.5 font-normal text-muted">
                              ({systemInfo.commitSha.slice(0, 7)})
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2.5">
                        <div className="text-[11px] text-muted font-sans">进程与运行时长</div>
                        <div className="mt-0.5 text-primary">
                          PID {systemInfo.pid} · 已运行 {formatUptime(systemInfo.uptimeSec)}
                        </div>
                      </div>
                      <div className="rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2.5">
                        <div className="text-[11px] text-muted font-sans">监听地址与平台</div>
                        <div className="mt-0.5 text-primary truncate">
                          {systemInfo.url} · {systemInfo.platform}/{systemInfo.arch}
                        </div>
                      </div>
                      <div className="rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2.5">
                        <div className="text-[11px] text-muted font-sans">控制面目录 (MUHO_HOME)</div>
                        <div className="mt-0.5 text-primary truncate" title={systemInfo.muhoHome}>
                          {systemInfo.muhoHome}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="text-[12.5px] text-muted">正在加载运行时信息…</div>
                  )}
                </div>

                {/* Card 1.5: ADR-0010 Multi-Desktop Remote Pairing & Revocable Client Tokens */}
                <div className="rounded-xl border border-hairline bg-surface p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <Server className="h-4 w-4 text-secondary" />
                        <h2 className="text-[15px] font-semibold text-primary">
                          远端访问与客户端令牌
                        </h2>
                        {systemInfo?.serverDisplayName && (
                          <span className="rounded-full bg-elevated px-2 py-0.5 text-[11px] font-mono text-secondary">
                            {systemInfo.serverDisplayName}
                          </span>
                        )}
                        {systemInfo?.headless && (
                          <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-500">
                            Headless
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[12.5px] text-muted">
                        其他电脑可通过 SSH 隧道（推荐，零端口暴露）或一次性 Direct 配对串连接本 Muho Server。丢失设备时可随时吊销并立即断开其终端会话。
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={!daemonConnected || pairingLoading}
                      onClick={() => void handleGeneratePairing()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-canvas/50 px-3 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{pairingLoading ? '生成中…' : '生成一次性配对串'}</span>
                    </button>
                  </div>

                  {pairingUri && (
                    <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11.5px] text-secondary">
                        <span>一次性 Direct 配对串（5 分钟有效，单次使用）</span>
                        <button
                          type="button"
                          onClick={() => {
                            void (async () => {
                              let ok = false;
                              if (isTauriDesktop()) {
                                ok = await invokeLocalClipboardWrite(pairingUri);
                              }
                              if (!ok && navigator.clipboard?.writeText) {
                                try {
                                  await navigator.clipboard.writeText(pairingUri);
                                  ok = true;
                                } catch {
                                  ok = false;
                                }
                              }
                              if (ok) {
                                setCopiedPairUri(true);
                                setTimeout(() => setCopiedPairUri(false), 1800);
                              } else {
                                onNotify?.('复制失败', '请手动选中上方配对串复制', 'warning');
                              }
                            })();
                          }}
                          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11.5px] text-primary hover:bg-elevated cursor-pointer"
                        >
                          {copiedPairUri ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                          <span>{copiedPairUri ? '已复制' : '复制'}</span>
                        </button>
                      </div>
                      <div className="break-all rounded bg-canvas px-2.5 py-1.5 font-mono text-[11px] text-primary select-all">
                        {pairingUri}
                      </div>
                    </div>
                  )}

                  {serverTokens.length > 0 ? (
                    <div className="divide-y divide-hairline rounded-lg border border-hairline bg-canvas/40">
                      {serverTokens.map((tok) => (
                        <div
                          key={tok.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[12px]"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-primary">{tok.name}</span>
                              <span className="font-mono text-[11px] text-muted">{tok.id}</span>
                              <span
                                className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                                  tok.active
                                    ? 'bg-emerald-500/15 text-emerald-500'
                                    : 'bg-rose-500/15 text-rose-400'
                                }`}
                              >
                                {tok.active ? '生效中' : '已吊销'}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11px] text-muted">
                              设备 ID：{tok.client_machine_id || '未标注'} · 创建于{' '}
                              {new Date(tok.created_at).toLocaleString()}
                            </div>
                          </div>
                          {tok.active && (
                            <button
                              type="button"
                              onClick={() => void handleRevokeServerToken(tok.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11.5px] text-rose-400 hover:bg-rose-500/20 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>吊销</span>
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[12px] text-muted">
                      暂无已签发的远端客户端令牌。可使用 <code className="font-mono">muho server add &lt;id&gt; --ssh-host &lt;host&gt;</code> 或上方按钮配对新设备。
                    </div>
                  )}
                </div>

                {/* Card 2: Muho GitHub Releases Self-Update */}
                <div className="rounded-xl border border-hairline bg-surface p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <Download className="h-4 w-4 text-secondary" />
                        <h2 className="text-[15px] font-semibold text-primary">Muho 自动更新</h2>
                        {muhoUpdate?.updateAvailable && muhoUpdate.latestVersion && (
                          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                            新版本 v{muhoUpdate.latestVersion}
                          </span>
                        )}
                        {muhoUpdate?.phase === 'ready_to_restart' && (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            待重启生效
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[12.5px] text-muted">
                        基于 GitHub Releases（{muhoUpdate?.repo ?? 'AjaxZhan/muho'}）。仅提醒，更新完成后由你决定立即重启或稍后重启。
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={
                          !daemonConnected ||
                          checkingMuhoUpdate ||
                          muhoUpdate?.phase === 'downloading' ||
                          muhoUpdate?.phase === 'verifying' ||
                          muhoUpdate?.phase === 'installing'
                        }
                        onClick={() => void handleCheckMuhoUpdate(true)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-canvas/50 px-3 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${checkingMuhoUpdate ? 'animate-spin' : ''}`}
                        />
                        <span>检查更新</span>
                      </button>

                      {muhoUpdate?.updateAvailable &&
                        muhoUpdate.runtimeMode !== 'dev_source' &&
                        Boolean(muhoUpdate.release?.asset) &&
                        muhoUpdate.phase !== 'downloading' &&
                        muhoUpdate.phase !== 'verifying' &&
                        muhoUpdate.phase !== 'installing' &&
                        muhoUpdate.phase !== 'ready_to_restart' && (
                          <button
                            type="button"
                            onClick={() => void handleStartMuhoUpdate()}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>下载并安装 v{muhoUpdate.latestVersion}</span>
                          </button>
                        )}
                    </div>
                  </div>

                  {!daemonConnected ? (
                    <div className="rounded-lg border border-hairline bg-canvas/60 px-4 py-3 text-[12.5px] text-muted">
                      连接本地 Daemon 后可检查并下载 Muho 新版本。
                    </div>
                  ) : muhoUpdate ? (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 font-mono-code text-[12px]">
                        <div className="rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2.5">
                          <div className="text-[11px] text-muted font-sans">当前版本</div>
                          <div className="mt-0.5 text-primary font-semibold">
                            v{muhoUpdate.currentVersion}
                          </div>
                        </div>
                        <div className="rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2.5">
                          <div className="text-[11px] text-muted font-sans">GitHub 最新版本</div>
                          <div className="mt-0.5 text-primary font-semibold">
                            {muhoUpdate.latestVersion ? `v${muhoUpdate.latestVersion}` : '尚未检测'}
                          </div>
                        </div>
                        <div className="rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2.5">
                          <div className="text-[11px] text-muted font-sans">目标平台</div>
                          <div className="mt-0.5 text-primary">{muhoUpdate.target}</div>
                        </div>
                      </div>

                      {/* Progress Bar during downloading / verifying / installing / ready_to_restart */}
                      {(muhoUpdate.phase === 'downloading' ||
                        muhoUpdate.phase === 'verifying' ||
                        muhoUpdate.phase === 'installing' ||
                        muhoUpdate.phase === 'ready_to_restart') && (
                        <div className="rounded-lg border border-hairline bg-canvas/60 p-3.5 space-y-2.5">
                          <div className="flex items-center justify-between text-[12.5px]">
                            <span className="font-medium text-primary">
                              {muhoUpdate.message ??
                                (muhoUpdate.phase === 'downloading'
                                  ? '正在下载更新包…'
                                  : muhoUpdate.phase === 'verifying'
                                    ? '正在校验 SHA-256…'
                                    : muhoUpdate.phase === 'installing'
                                      ? '正在安装更新…'
                                      : '更新已就绪')}
                            </span>
                            <span className="font-mono-code text-[12px] text-secondary">
                              {muhoUpdate.progressPercent}%
                              {muhoUpdate.totalBytes > 0 && muhoUpdate.phase === 'downloading'
                                ? ` · ${formatBytes(muhoUpdate.bytesDownloaded)} / ${formatBytes(muhoUpdate.totalBytes)}`
                                : ''}
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-elevated">
                            <div
                              className={`h-full transition-all duration-300 ${
                                muhoUpdate.phase === 'ready_to_restart'
                                  ? 'bg-emerald-500'
                                  : 'bg-[var(--accent)]'
                              }`}
                              style={{ width: `${Math.min(100, Math.max(0, muhoUpdate.progressPercent))}%` }}
                            />
                          </div>

                          {/* 100% Ready -> Explicit User Choice: Restart Now vs Later */}
                          {muhoUpdate.phase === 'ready_to_restart' && !deferredRestart && (
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                              <span className="text-[12px] text-secondary">
                                v{muhoUpdate.installedVersion} 已完成校验并就位，运行中的终端不受重启影响。
                              </span>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setDeferredRestart(true)}
                                  className="h-8 rounded-lg border border-hairline bg-surface px-3 text-[12px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                                >
                                  稍后自行重启
                                </button>
                                {(muhoUpdate.runtimeMode === 'desktop_sidecar' || onRestartDaemon) && (
                                  <button
                                    type="button"
                                    disabled={restartingDaemon}
                                    onClick={async () => {
                                      // ADR-0010 P1-1: Never relaunch local Desktop app when managing a remote Muho Server!
                                      if (
                                        muhoUpdate.runtimeMode === 'desktop_sidecar' &&
                                        !isRemoteServerContext()
                                      ) {
                                        const tauriInvoke = (
                                          window as Window & {
                                            __TAURI_INTERNALS__?: {
                                              invoke?: (
                                                cmd: string,
                                                args?: Record<string, unknown>,
                                              ) => Promise<unknown>;
                                            };
                                          }
                                        ).__TAURI_INTERNALS__?.invoke;
                                        if (tauriInvoke) {
                                          try {
                                            await tauriInvoke('relaunch_desktop_app');
                                            return;
                                          } catch (err) {
                                            onNotify?.(
                                              '重启桌面端失败',
                                              err instanceof Error ? err.message : String(err),
                                              'warning',
                                            );
                                            return;
                                          }
                                        }
                                      }
                                      if (onRestartDaemon) {
                                        await onRestartDaemon();
                                        await loadSystemInfo();
                                        await loadMuhoUpdateStatus();
                                      }
                                    }}
                                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                                  >
                                    <RotateCcw
                                      className={`h-3.5 w-3.5 ${restartingDaemon ? 'animate-spin' : ''}`}
                                    />
                                    <span>
                                      {restartingDaemon
                                        ? '正在重启…'
                                        : isRemoteServerContext()
                                          ? '立即重启远端 Server'
                                          : muhoUpdate.runtimeMode === 'desktop_sidecar'
                                            ? '立即重启 Muho'
                                            : '立即重启'}
                                    </span>
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                          {muhoUpdate.phase === 'ready_to_restart' && deferredRestart && (
                            <div className="flex items-center justify-between text-[12px] text-muted pt-0.5">
                              <span>
                                {muhoUpdate.runtimeMode === 'desktop_sidecar'
                                  ? '已选择稍后重启，下次重新打开 Muho 或点击右侧即可立即切换至新版本。'
                                  : '已选择稍后重启，你可以随时点击上方「重启 Daemon」生效新版本。'}
                              </span>
                              <button
                                type="button"
                                onClick={() => setDeferredRestart(false)}
                                className="text-accent hover:underline cursor-pointer"
                              >
                                立即重启
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {muhoUpdate.runtimeMode === 'dev_source' && (
                        <div className="rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2 text-[12px] text-muted">
                          当前为源码开发模式（Dev Source），仅支持检测与提醒；请通过{' '}
                          <code className="font-mono-code text-secondary">git pull</code> 更新源码。
                        </div>
                      )}

                      {muhoUpdate.runtimeMode === 'desktop_sidecar' &&
                        muhoUpdate.updateAvailable &&
                        muhoUpdate.release &&
                        !muhoUpdate.release.asset && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2.5 text-[12px] text-secondary">
                            <span>
                              桌面端新版本已发布，当前 Release 未附带适配 {muhoUpdate.target} 的一键更新包，可前往 GitHub Release 手动下载。
                            </span>
                            <a
                              href={muhoUpdate.release.htmlUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                            >
                              <span>查看 Release</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </div>
                        )}

                      {muhoUpdate.error && (
                        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-[12px] text-rose-600 dark:text-rose-400">
                          {muhoUpdate.error}
                        </div>
                      )}

                      {/* Release notes & preferences */}
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-hairline text-[12.5px]">
                        <div className="flex flex-wrap items-center gap-4">
                          <label className="inline-flex items-center gap-2 text-secondary cursor-pointer">
                            <input
                              type="checkbox"
                              checked={muhoUpdate.config.autoCheck}
                              onChange={async (e) => {
                                const next = await daemonApi
                                  .updateMuhoUpdateConfig({ autoCheck: e.target.checked })
                                  .catch(() => null);
                                if (next) setMuhoUpdate(next);
                              }}
                              className="rounded border-hairline"
                            />
                            <span>后台自动检查更新（仅提醒）</span>
                          </label>
                          <div className="inline-flex items-center gap-1.5 text-secondary">
                            <span>通道:</span>
                            <select
                              value={muhoUpdate.config.channel}
                              onChange={async (e) => {
                                const ch = e.target.value === 'prerelease' ? 'prerelease' : 'stable';
                                const next = await daemonApi
                                  .updateMuhoUpdateConfig({ channel: ch })
                                  .catch(() => null);
                                if (next) setMuhoUpdate(next);
                              }}
                              className="rounded-md border border-hairline bg-canvas px-2 py-0.5 text-[12px] text-primary"
                            >
                              <option value="stable">Stable</option>
                              <option value="prerelease">Prerelease</option>
                            </select>
                          </div>
                        </div>

                        {muhoUpdate.release && (
                          <div className="flex items-center gap-3">
                            {muhoUpdate.release.body && (
                              <button
                                type="button"
                                onClick={() => setShowReleaseNotes((v) => !v)}
                                className="text-[12px] text-secondary hover:text-primary cursor-pointer"
                              >
                                {showReleaseNotes ? '收起更新日志' : '查看更新日志'}
                              </button>
                            )}
                            <a
                              href={muhoUpdate.release.htmlUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[12px] text-secondary hover:text-primary"
                            >
                              <span>GitHub Release</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </div>
                        )}
                      </div>

                      {showReleaseNotes && muhoUpdate.release?.body && (
                        <div className="rounded-lg border border-hairline bg-canvas/60 p-3 font-mono-code text-[11.5px] text-secondary whitespace-pre-wrap max-h-48 overflow-y-auto">
                          {muhoUpdate.release.body}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-[12.5px] text-muted">正在加载更新状态…</div>
                  )}
                </div>

                {/* Card 3: hc-core Runtime & Updates */}
                <div className="rounded-xl border border-hairline bg-surface p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <Terminal className="h-4 w-4 text-secondary" />
                        <h2 className="text-[15px] font-semibold text-primary">hc-core 终端运行时</h2>
                        {hcCheck?.updateAvailable && (
                          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                            可更新至 {hcCheck.latestVersion}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[12.5px] text-muted">
                        检测并更新本机与远端机器的 Herdr (hc-core) 运行时。更新与重启期间运行中的终端保持存活。
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!daemonConnected || checkingHc}
                        onClick={() => void loadHcUpdateCheck(true)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-canvas/50 px-3 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${checkingHc ? 'animate-spin' : ''}`} />
                        <span>检查更新</span>
                      </button>
                      <button
                        type="button"
                        disabled={!daemonConnected || restartingHc || updatingHc}
                        onClick={() => void handleRestartHcLocal()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-canvas/50 px-3 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
                      >
                        <RotateCcw className={`h-3.5 w-3.5 ${restartingHc ? 'animate-spin' : ''}`} />
                        <span>{restartingHc ? '重启中…' : '重启 hc-core'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!daemonConnected || updatingHc}
                        onClick={() => void handleUpdateHcLocal(false)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <Download className={`h-3.5 w-3.5 ${updatingHc ? 'animate-bounce' : ''}`} />
                        <span>
                          {updatingHc
                            ? '正在更新 hc-core…'
                            : hcCheck?.updateAvailable
                              ? `更新至 ${hcCheck.latestVersion}`
                              : '更新 hc-core'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {!daemonConnected ? (
                    <div className="rounded-lg border border-hairline bg-canvas/60 px-4 py-3 text-[12.5px] text-muted">
                      连接本地 Daemon 后可检测和更新 hc-core。
                    </div>
                  ) : hcCheck ? (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 font-mono-code text-[12px]">
                        <div className="rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2.5">
                          <div className="text-[11px] text-muted font-sans">本机 hc-core</div>
                          <div className="mt-0.5 text-primary font-semibold">
                            {hcCheck.currentVersion ?? '未检测到'}
                          </div>
                        </div>
                        <div className="rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2.5">
                          <div className="text-[11px] text-muted font-sans">最新可用版本</div>
                          <div className="mt-0.5 text-primary font-semibold">
                            {hcCheck.latestVersion ?? '检测失败'}
                          </div>
                        </div>
                        <div className="rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2.5">
                          <div className="text-[11px] text-muted font-sans">托管终端</div>
                          <div className="mt-0.5 text-primary">
                            {hcCheck.liveTerminals} 活跃 · {hcCheck.finishedTerminals} 已结束
                          </div>
                        </div>
                      </div>

                      {hcCheck.error && (
                        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-[12px] text-amber-700 dark:text-amber-300">
                          版本清单检测告警：{hcCheck.error}
                        </div>
                      )}

                      {hcCheck.remoteMachines.length > 0 && (
                        <div className="space-y-2 pt-1">
                          <div className="flex items-center justify-between">
                            <span className="text-[12px] font-medium text-secondary">
                              远端机器 hc-core 版本
                            </span>
                            {hcCheck.remoteMachines.some(
                              (m) => m.state === 'connected' && m.outdated,
                            ) && (
                              <button
                                type="button"
                                disabled={updatingHc}
                                onClick={() => void handleUpdateHcLocal(true)}
                                className="text-[12px] font-medium text-accent hover:underline disabled:opacity-50 cursor-pointer"
                              >
                                一键更新本机并同步所有落后远端
                              </button>
                            )}
                          </div>
                          <div className="divide-y divide-hairline rounded-lg border border-hairline bg-canvas/40">
                            {hcCheck.remoteMachines.map((rm) => (
                              <div
                                key={rm.name}
                                className="flex items-center justify-between gap-3 px-3.5 py-2 text-[12.5px]"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="font-mono-code text-primary truncate">
                                    {rm.name}
                                  </span>
                                  <span
                                    className={`text-[11px] ${
                                      rm.state === 'connected'
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-muted'
                                    }`}
                                  >
                                    {rm.state}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="font-mono-code text-[12px] text-secondary">
                                    {rm.hcVersion ?? '未知'}
                                  </span>
                                  {rm.outdated && (
                                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-700 dark:text-amber-300">
                                      落后
                                    </span>
                                  )}
                                  {rm.state === 'connected' && (
                                    <button
                                      type="button"
                                      disabled={updatingRemoteHc === rm.name}
                                      onClick={() => void handleSyncRemoteHc(rm.name)}
                                      className="rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
                                    >
                                      {updatingRemoteHc === rm.name ? '同步中…' : '同步更新'}
                                    </button>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-[12.5px] text-muted">正在检测 hc-core 版本…</div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
