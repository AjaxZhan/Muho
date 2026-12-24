import { tr } from '../i18n';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  Check,
  CheckCircle2,
  Clock,
  Cpu,
  Eye,
  FileCode2,
  FolderOpen,
  GitBranch,
  Laptop,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Save,
  Search,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { daemonApi } from '../api/daemonClient';
import {
  GitInspectResponse,
  HarnessSkillLinkState,
  LocalSkillCandidate,
  MachineOverview,
  MachineSkillStatus,
  ManagedSkill,
  SkillDetailResponse,
  SshHostSuggestion,
} from '../types/muho';
import { DeviceDetailView } from './DeviceDetailView';

export type MachinesTabId = 'overview' | 'skills';

interface MachinesViewProps {
  daemonConnected: boolean;
  initialTab?: MachinesTabId;
  onMachinesLoaded?: (stats: { online: number; total: number }) => void;
  onMachinesChanged?: () => void;
  onNotify?: (title: string, description?: string, tone?: 'info' | 'success' | 'warning') => void;
}

const DEMO_MACHINES: MachineOverview[] = [
  {
    name: 'local',
    is_hub: true,
    state: 'connected',
    target: 'localhost (Hub)',
    platform: 'darwin',
    home_dir: '~/.muho',
    installed_harnesses: ['codex', 'claude', 'agy', 'kimi'],
    active_node_count: 2,
    total_node_count: 2,
    skills_summary: { enabled: 1, synced: 1, pending: 0, conflict: 0, error: 0 },
    skill_states: [
      {
        machine: 'local',
        skill_id: 'muho',
        status: 'synced',
        remote_tree_hash: 'demo',
        expected_tree_hash: 'demo',
        harnesses: [
          { harness: 'agents', target_path: '~/.agents/skills/muho', status: 'synced' },
          { harness: 'agy', target_path: '~/.gemini/config/skills/muho', status: 'synced' },
        ],
        synced_at: new Date().toISOString(),
      },
    ],
    last_probed_at: new Date().toISOString(),
  },
];

const DEMO_SKILLS: ManagedSkill[] = [
  {
    id: 'muho',
    name: 'muho',
    description: 'Cross-machine multi-agent coordination protocol using the unified muho CLI.',
    builtin: true,
    enabled: true,
    source: { type: 'builtin' },
    file_count: 1,
    total_bytes: 4200,
    tree_hash: 'demo',
    target_machines: 'all',
    updated_at: new Date().toISOString(),
  },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatRelTime(iso: string | null | undefined): string {
  if (!iso) return tr('未同步');
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return tr('刚刚');
  if (diffSec < 3600) return tr('{0} 分钟前', Math.floor(diffSec / 60));
  if (diffSec < 86400) return tr('{0} 小时前', Math.floor(diffSec / 3600));
  return tr('{0} 天前', Math.floor(diffSec / 86400));
}

function skillStatusLabel(status: MachineSkillStatus): { label: string; className: string } {
  switch (status) {
    case 'synced':
      return {
        label: tr('已同步'),
        className: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
      };
    case 'outdated':
      return {
        label: tr('待更新'),
        className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      };
    case 'missing':
      return {
        label: tr('未同步'),
        className: 'bg-sky-500/12 text-sky-700 dark:text-sky-300',
      };
    case 'conflict':
      return {
        label: tr('本机已有'),
        className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      };
    case 'offline':
      return {
        label: tr('离线'),
        className: 'bg-subtle text-muted',
      };
    case 'disabled':
      return {
        label: tr('已停用'),
        className: 'bg-subtle text-muted',
      };
    case 'error':
    default:
      return {
        label: tr('同步异常'),
        className: 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
      };
  }
}

function harnessLinkLabel(h: HarnessSkillLinkState): { label: string; className: string } {
  switch (h.status) {
    case 'synced':
      return {
        label: tr('已同步'),
        className: 'text-emerald-700 dark:text-emerald-300',
      };
    case 'local_unmanaged':
      return {
        label: tr('保留原目录'),
        className: 'text-amber-700 dark:text-amber-300',
      };
    case 'outdated':
      return {
        label: tr('需更新'),
        className: 'text-amber-700 dark:text-amber-300',
      };
    case 'missing':
      return {
        label: tr('未映射'),
        className: 'text-muted',
      };
    default:
      return {
        label: h.status,
        className: 'text-rose-600 dark:text-rose-400',
      };
  }
}

export const MachinesView: React.FC<MachinesViewProps> = ({
  daemonConnected,
  initialTab = 'overview',
  onMachinesLoaded,
  onMachinesChanged,
  onNotify,
}) => {
  const [tab, setTab] = useState<MachinesTabId>(initialTab);
  const [machines, setMachines] = useState<MachineOverview[]>(DEMO_MACHINES);
  const [skills, setSkills] = useState<ManagedSkill[]>(DEMO_SKILLS);
  const [loading, setLoading] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncingMachine, setSyncingMachine] = useState<string | null>(null);
  const [updatingSkillId, setUpdatingSkillId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Skill list filters
  const [skillQuery, setSkillQuery] = useState('');
  const [skillFilter, setSkillFilter] = useState<'all' | 'enabled' | 'git' | 'attention'>('all');

  // Detail drawers
  const [selectedMachineName, setSelectedMachineName] = useState<string | null>(null);
  const [selectedSkillDetail, setSelectedSkillDetail] = useState<SkillDetailResponse | null>(null);
  const [loadingSkillDetail, setLoadingSkillDetail] = useState(false);
  const [skillMdDraft, setSkillMdDraft] = useState('');
  const [savingSkillMd, setSavingSkillMd] = useState(false);
  const [showFilesList, setShowFilesList] = useState(false);

  // Machine management modals & action states
  const [addMachineOpen, setAddMachineOpen] = useState(false);
  const [addMachineMode, setAddMachineMode] = useState<'ssh' | 'via'>('ssh');
  const [sshHosts, setSshHosts] = useState<SshHostSuggestion[]>([]);
  const [loadingSshHosts, setLoadingSshHosts] = useState(false);
  const [newMachineTarget, setNewMachineTarget] = useState('');
  const [newMachineVia, setNewMachineVia] = useState('');
  const [newMachineName, setNewMachineName] = useState('');
  const [newMachineSession, setNewMachineSession] = useState('');
  const [newMachineInstall, setNewMachineInstall] = useState(true);
  const [newMachineTemp, setNewMachineTemp] = useState(false);
  const [newMachineSyncSkills, setNewMachineSyncSkills] = useState(true);
  const [addingMachine, setAddingMachine] = useState(false);
  const [addMachineError, setAddMachineError] = useState<string | null>(null);

  const [connectingMachine, setConnectingMachine] = useState<string | null>(null);
  const [updatingHcMachine, setUpdatingHcMachine] = useState<string | null>(null);

  const [renameTargetMachine, setRenameTargetMachine] = useState<MachineOverview | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameUpdateRefs, setRenameUpdateRefs] = useState(true);
  const [renamingMachine, setRenamingMachine] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  const [deleteTargetMachine, setDeleteTargetMachine] = useState<MachineOverview | null>(null);
  const [deleteForce, setDeleteForce] = useState(false);
  const [deletingMachine, setDeletingMachine] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Add Skill modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addTab, setAddTab] = useState<'git' | 'local' | 'manual'>('git');
  // Git tab
  const [gitUrl, setGitUrl] = useState('');
  const [gitRef, setGitRef] = useState('');
  const [inspectingGit, setInspectingGit] = useState(false);
  const [gitInspect, setGitInspect] = useState<GitInspectResponse | null>(null);
  const [gitInspectError, setGitInspectError] = useState<string | null>(null);
  const [selectedSubpaths, setSelectedSubpaths] = useState<string[]>([]);
  const [gitCustomId, setGitCustomId] = useState('');
  const [gitOverwrite, setGitOverwrite] = useState(false);
  // Local tab
  const [localCandidates, setLocalCandidates] = useState<LocalSkillCandidate[]>([]);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [localSearch, setLocalSearch] = useState('');
  const [selectedLocalPaths, setSelectedLocalPaths] = useState<string[]>([]);
  const [manualLocalPath, setManualLocalPath] = useState('');
  // Manual tab
  const [manualId, setManualId] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualDesc, setManualDesc] = useState('');
  const [manualContent, setManualContent] = useState('# Skill Instructions\n\nDescribe when and how agents should use this skill.\n');
  const [importing, setImporting] = useState(false);

  const onMachinesLoadedRef = useRef(onMachinesLoaded);
  const onNotifyRef = useRef(onNotify);
  onMachinesLoadedRef.current = onMachinesLoaded;
  onNotifyRef.current = onNotify;

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const loadData = useCallback(
    async (refresh = false) => {
      if (!daemonConnected) {
        onMachinesLoadedRef.current?.({
          online: DEMO_MACHINES.filter((m) => m.state === 'connected').length,
          total: DEMO_MACHINES.length,
        });
        return;
      }
      setLoading(true);
      try {
        const res = await daemonApi.listSkills(refresh);
        setSkills(res.skills);
        setMachines(res.machines);
        onMachinesLoadedRef.current?.({
          online: res.machines.filter((m) => m.state === 'connected').length,
          total: res.machines.length,
        });
      } catch (err) {
        onNotifyRef.current?.(
          tr('拉取设备与 Skill 状态失败'),
          err instanceof Error ? err.message : String(err),
          'warning',
        );
      } finally {
        setLoading(false);
      }
    },
    [daemonConnected],
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const loadLocalCandidates = useCallback(async () => {
    if (!daemonConnected) return;
    setLoadingCandidates(true);
    try {
      const res = await daemonApi.listLocalSkillCandidates();
      setLocalCandidates(res.candidates);
    } catch {
      setLocalCandidates([]);
    } finally {
      setLoadingCandidates(false);
    }
  }, [daemonConnected]);

  useEffect(() => {
    if (addModalOpen && addTab === 'local') {
      void loadLocalCandidates();
    }
  }, [addModalOpen, addTab, loadLocalCandidates]);

  const loadSshHostSuggestions = useCallback(async () => {
    if (!daemonConnected) {
      setSshHosts([]);
      return;
    }
    setLoadingSshHosts(true);
    try {
      const res = await daemonApi.listSshHostSuggestions();
      setSshHosts(res.hosts);
    } catch {
      setSshHosts([]);
    } finally {
      setLoadingSshHosts(false);
    }
  }, [daemonConnected]);

  useEffect(() => {
    if (addMachineOpen) {
      void loadSshHostSuggestions();
    }
  }, [addMachineOpen, loadSshHostSuggestions]);

  const resetAddMachineModal = () => {
    setAddMachineOpen(false);
    setAddMachineMode('ssh');
    setNewMachineTarget('');
    setNewMachineVia('');
    setNewMachineName('');
    setNewMachineSession('');
    setNewMachineInstall(true);
    setNewMachineTemp(false);
    setNewMachineSyncSkills(true);
    setAddMachineError(null);
  };

  const handleAddMachine = async () => {
    if (!daemonConnected) {
      onNotify?.(tr('演示模式'), tr('连接真实 Muho Server 后可添加远端执行机'), 'info');
      return;
    }
    setAddingMachine(true);
    setAddMachineError(null);
    try {
      const res = await daemonApi.addMachine({
        ...(addMachineMode === 'ssh'
          ? { target: newMachineTarget.trim() }
          : { via: newMachineVia.trim() }),
        ...(newMachineName.trim() ? { name: newMachineName.trim() } : {}),
        ...(newMachineSession.trim() ? { session: newMachineSession.trim() } : {}),
        temporary: newMachineTemp,
        install: newMachineInstall,
        sync_skills: newMachineSyncSkills,
      });
      const addedName = res.machine.name;
      resetAddMachineModal();
      await loadData(true);
      onMachinesChanged?.();
      onNotify?.(
        tr('已添加设备 {0}', addedName),
        res.synced_skills ? tr('已建立 hc 连接并同步全局 Skill') : tr('已加入 hc 设备清单'),
        'success',
      );
    } catch (err) {
      setAddMachineError(err instanceof Error ? err.message : String(err));
    } finally {
      setAddingMachine(false);
    }
  };

  const handleConnectMachine = async (name: string) => {
    if (!daemonConnected) {
      onNotify?.(tr('演示模式'), tr('连接真实 Muho Server 后可重连执行机'), 'info');
      return;
    }
    setConnectingMachine(name);
    try {
      const res = await daemonApi.connectMachine(name);
      await loadData(true);
      onMachinesChanged?.();
      onNotify?.(
        tr('设备 {0} 状态已更新', name),
        res.machine.state === 'connected'
          ? tr('已恢复在线连接')
          : res.machine.why || tr('当前状态：{0}', res.machine.state),
        res.machine.state === 'connected' ? 'success' : 'warning',
      );
    } catch (err) {
      onNotify?.(tr('重连失败'), err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setConnectingMachine(null);
    }
  };

  const openRenameModal = (machine: MachineOverview) => {
    setRenameTargetMachine(machine);
    setRenameDraft(machine.name);
    setRenameUpdateRefs(true);
    setRenameError(null);
  };

  const handleConfirmRename = async () => {
    if (!renameTargetMachine || !daemonConnected) return;
    const nextName = renameDraft.trim();
    if (!nextName || nextName === renameTargetMachine.name) return;
    setRenamingMachine(true);
    setRenameError(null);
    try {
      const oldName = renameTargetMachine.name;
      const res = await daemonApi.renameMachine(oldName, nextName, renameUpdateRefs);
      setRenameTargetMachine(null);
      if (selectedMachineName === oldName) {
        setSelectedMachineName(nextName);
      }
      await loadData(true);
      onMachinesChanged?.();
      onNotify?.(
        tr('已将设备重命名为 {0}', nextName),
        res.updated_nodes > 0 || res.updated_skills > 0
          ? tr('已同步更新 {0} 个 Mission 节点与 {1} 个 Skill 目标', res.updated_nodes, res.updated_skills)
          : tr('设备名称已更新'),
        'success',
      );
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : String(err));
    } finally {
      setRenamingMachine(false);
    }
  };

  const handleUpdateMachineHc = async (name: string) => {
    if (!daemonConnected) {
      onNotify?.(tr('演示模式'), tr('连接真实 Muho Server 后可更新远端 hc-core'), 'info');
      return;
    }
    setUpdatingHcMachine(name);
    try {
      await daemonApi.updateMachineHc(name);
      await loadData(true);
      onMachinesChanged?.();
      onNotify?.(tr('已更新远端设备 {0} 的 hc', name), tr('远端 hc 已重启，已有终端保持运行'), 'success');
    } catch (err) {
      onNotify?.(tr('更新远端 hc 失败'), err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setUpdatingHcMachine(null);
    }
  };

  const openDeleteModal = (machine: MachineOverview) => {
    setDeleteTargetMachine(machine);
    setDeleteForce(false);
    setDeleteError(null);
  };

  const handleConfirmDeleteMachine = async () => {
    if (!deleteTargetMachine || !daemonConnected) return;
    setDeletingMachine(true);
    setDeleteError(null);
    try {
      const name = deleteTargetMachine.name;
      await daemonApi.removeMachine(name, deleteForce);
      setDeleteTargetMachine(null);
      if (selectedMachineName === name) {
        setSelectedMachineName(null);
      }
      await loadData(true);
      onMachinesChanged?.();
      onNotify?.(tr('已移除设备 {0}', name), tr('已从本机 hc 清单移除，远端终端进程不受影响'), 'info');
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingMachine(false);
    }
  };

  const openSkillDetail = async (id: string) => {
    setSelectedMachineName(null);
    setShowFilesList(false);
    if (!daemonConnected) {
      const sk = skills.find((s) => s.id === id);
      if (!sk) return;
      setSelectedSkillDetail({
        skill: sk,
        content: '# Demo SKILL.md',
        files: [{ relPath: 'SKILL.md', size: sk.total_bytes }],
        machine_states: machines.map((m) => ({
          machine: m.name,
          is_hub: m.is_hub,
          machine_state: m.state,
          state:
            m.skill_states.find((st) => st.skill_id === id) ?? {
              machine: m.name,
              skill_id: id,
              status: 'synced',
              remote_tree_hash: sk.tree_hash,
              expected_tree_hash: sk.tree_hash,
              harnesses: [],
              synced_at: sk.updated_at,
            },
        })),
      });
      setSkillMdDraft('# Demo SKILL.md');
      return;
    }
    setLoadingSkillDetail(true);
    try {
      const detail = await daemonApi.getSkillDetail(id);
      setSelectedSkillDetail(detail);
      setSkillMdDraft(detail.content);
    } catch (err) {
      onNotify?.(tr('读取 Skill 详情失败'), err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setLoadingSkillDetail(false);
    }
  };

  const handleSyncAll = async (options?: { machine?: string; skill_id?: string; force?: boolean }) => {
    if (!daemonConnected) {
      onNotify?.(tr('演示模式'), tr('连接真实 Muho Server 后可执行跨执行机同步'), 'info');
      return;
    }
    if (options?.machine) setSyncingMachine(options.machine);
    else setSyncingAll(true);

    try {
      if (options?.machine && !options?.skill_id) {
        await daemonApi.syncMachineSkills(options.machine, { force: options.force });
      } else {
        await daemonApi.syncSkills(options);
      }
      await loadData(true);
      if (selectedSkillDetail) {
        await openSkillDetail(selectedSkillDetail.skill.id);
      }
      onNotify?.(
        options?.machine ? tr('已完成设备 {0} 同步', options.machine) : tr('已完成全部在线设备同步'),
        options?.force ? tr('已按覆盖模式接管冲突目录') : tr('所有启用 Skill 已差量同步至设备与 Harness 目录'),
        'success',
      );
    } catch (err) {
      onNotify?.(tr('同步失败'), err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setSyncingAll(false);
      setSyncingMachine(null);
    }
  };

  const handleToggleSkillEnabled = async (skill: ManagedSkill) => {
    if (skill.builtin) return;
    if (!daemonConnected) return;
    try {
      await daemonApi.updateSkill(skill.id, { enabled: !skill.enabled, sync: true });
      await loadData(true);
      onNotify?.(
        !skill.enabled ? tr('已启用 {0}', skill.id) : tr('已停用 {0}', skill.id),
        !skill.enabled ? tr('已同步至所有在线设备') : tr('已安全移除各设备上的托管软链接'),
        'success',
      );
    } catch (err) {
      onNotify?.(tr('更新状态失败'), err instanceof Error ? err.message : String(err), 'warning');
    }
  };

  const handleUpdateGitSkill = async (skill: ManagedSkill) => {
    if (!daemonConnected) return;
    setUpdatingSkillId(skill.id);
    try {
      const res = await daemonApi.updateGitSkill(skill.id, true);
      await loadData(true);
      if (selectedSkillDetail?.skill.id === skill.id) {
        await openSkillDetail(skill.id);
      }
      onNotify?.(
        tr('已更新 {0}', skill.id),
        res.skill.source.commit
          ? tr('最新提交 {0}，已增量同步至在线设备', res.skill.source.commit.slice(0, 7))
          : tr('已重新拉取并同步'),
        'success',
      );
    } catch (err) {
      onNotify?.(tr('拉取更新失败'), err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setUpdatingSkillId(null);
    }
  };

  const handleDeleteSkill = async (skill: ManagedSkill) => {
    if (skill.builtin) return;
    if (!daemonConnected) return;
    try {
      await daemonApi.deleteSkill(skill.id, true);
      if (selectedSkillDetail?.skill.id === skill.id) {
        setSelectedSkillDetail(null);
      }
      await loadData(true);
      onNotify?.(tr('已移除托管 Skill：{0}', skill.id), tr('已安全清理托管副本与软链接，原本地目录未受影响'), 'info');
    } catch (err) {
      onNotify?.(tr('删除失败'), err instanceof Error ? err.message : String(err), 'warning');
    }
  };

  const handleSaveSkillMd = async () => {
    if (!selectedSkillDetail || !daemonConnected) return;
    setSavingSkillMd(true);
    try {
      await daemonApi.updateSkill(selectedSkillDetail.skill.id, {
        content: skillMdDraft,
        sync: true,
      });
      await loadData(true);
      await openSkillDetail(selectedSkillDetail.skill.id);
      onNotify?.(tr('已保存并同步 SKILL.md'), selectedSkillDetail.skill.id, 'success');
    } catch (err) {
      onNotify?.(tr('保存失败'), err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setSavingSkillMd(false);
    }
  };

  const handleInspectGit = async () => {
    if (!gitUrl.trim()) return;
    if (!daemonConnected) {
      onNotify?.(tr('演示模式'), tr('连接真实 Muho Server 后可扫描 Git 仓库'), 'info');
      return;
    }
    setInspectingGit(true);
    setGitInspectError(null);
    setGitInspect(null);
    setSelectedSubpaths([]);
    try {
      const res = await daemonApi.inspectGitSkills(gitUrl.trim(), gitRef.trim() || undefined);
      setGitInspect(res);
      if (res.skills.length === 1 && res.skills[0]) {
        setSelectedSubpaths([res.skills[0].subpath]);
        setGitCustomId(res.skills[0].id);
        setGitOverwrite(res.skills[0].already_managed);
      } else {
        setSelectedSubpaths(res.skills.filter((s) => !s.already_managed).map((s) => s.subpath));
        setGitCustomId('');
      }
    } catch (err) {
      setGitInspectError(err instanceof Error ? err.message : String(err));
    } finally {
      setInspectingGit(false);
    }
  };

  const resetAddModal = () => {
    setAddModalOpen(false);
    setGitUrl('');
    setGitRef('');
    setGitInspect(null);
    setGitInspectError(null);
    setSelectedSubpaths([]);
    setGitCustomId('');
    setGitOverwrite(false);
    setSelectedLocalPaths([]);
    setManualLocalPath('');
    setLocalSearch('');
    setManualId('');
    setManualName('');
    setManualDesc('');
    setManualContent('# Skill Instructions\n\nDescribe when and how agents should use this skill.\n');
  };

  const handleConfirmImport = async () => {
    if (!daemonConnected) {
      onNotify?.(tr('演示模式'), tr('连接真实 Muho Server 后可导入 Skill'), 'info');
      return;
    }
    setImporting(true);
    try {
      if (addTab === 'git') {
        if (!gitUrl.trim()) return;
        const subpaths = selectedSubpaths.length > 0 ? selectedSubpaths : undefined;
        const res = await daemonApi.importSkill({
          source_type: 'git',
          repo_url: gitUrl.trim(),
          ...(subpaths ? { subpaths } : {}),
          ...(gitRef.trim() ? { ref: gitRef.trim() } : {}),
          ...(subpaths?.length === 1 && gitCustomId.trim() ? { id: gitCustomId.trim() } : {}),
          overwrite: gitOverwrite,
          sync: true,
        });
        const names = res.skills.map((s) => s.id).join(', ');
        onNotify?.(tr('已导入并同步 Git Skill'), names || tr('完成'), 'success');
      } else if (addTab === 'local') {
        const paths = [
          ...selectedLocalPaths,
          ...(manualLocalPath.trim() ? [manualLocalPath.trim()] : []),
        ];
        if (paths.length === 0) return;
        const res = await daemonApi.importSkill({
          source_type: 'local_copy',
          source_paths: paths,
          overwrite: false,
          sync: true,
        });
        const names = res.skills.map((s) => s.id).join(', ');
        onNotify?.(
          tr('已纯复制导入并同步本机 Skill'),
          tr('{0}（原本地目录保持不变）', names),
          'success',
        );
      } else {
        if (!manualId.trim() || !manualContent.trim()) return;
        const res = await daemonApi.importSkill({
          source_type: 'manual',
          id: manualId.trim(),
          name: manualName.trim() || manualId.trim(),
          description: manualDesc.trim(),
          content: manualContent,
          sync: true,
        });
        onNotify?.(tr('已创建并同步空白 Skill'), res.skill?.id ?? manualId.trim(), 'success');
      }
      resetAddModal();
      setTab('skills');
      await loadData(true);
    } catch (err) {
      onNotify?.(tr('导入失败'), err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setImporting(false);
    }
  };

  const onlineMachines = useMemo(
    () => machines.filter((m) => m.state === 'connected'),
    [machines],
  );

  const filteredSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    return skills.filter((sk) => {
      if (q && !sk.id.toLowerCase().includes(q) && !sk.name.toLowerCase().includes(q) && !sk.description.toLowerCase().includes(q)) {
        return false;
      }
      if (skillFilter === 'enabled' && !sk.enabled) return false;
      if (skillFilter === 'git' && sk.source.type !== 'git') return false;
      if (skillFilter === 'attention') {
        const needsAttention = onlineMachines.some((m) => {
          const st = m.skill_states.find((s) => s.skill_id === sk.id)?.status;
          return st === 'missing' || st === 'outdated' || st === 'conflict' || st === 'error';
        });
        if (!needsAttention) return false;
      }
      return true;
    });
  }, [skills, skillQuery, skillFilter, onlineMachines]);

  const filteredCandidates = useMemo(() => {
    const q = localSearch.trim().toLowerCase();
    if (!q) return localCandidates;
    return localCandidates.filter(
      (c) =>
        c.id.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q),
    );
  }, [localCandidates, localSearch]);

  const selectedMachine = selectedMachineName
    ? machines.find((m) => m.name === selectedMachineName) ?? null
    : null;

  return (
    <div className="flex h-full w-full flex-col bg-canvas text-primary overflow-hidden">
      {/* 48px Header aligned with ConsoleHeader */}
      <header
        data-tauri-drag-region
        className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-hairline bg-surface px-5 select-none"
      >
        <div className="flex items-center gap-4 min-w-0 h-full">
          <div className="flex items-center gap-2 min-w-0">
            <Server className="h-4 w-4 text-accent shrink-0" />
            <span className="truncate text-[15px] font-semibold text-primary">{tr('设备')}</span>
          </div>

          <span className="h-4 w-px bg-[var(--border-hairline)] shrink-0" />

          <nav className="flex items-center h-full gap-1">
            <button
              type="button"
              onClick={() => {
                setTab('overview');
                setSelectedMachineName(null);
              }}
              className={`relative inline-flex h-full items-center gap-1.5 px-3 text-[13.5px] font-medium transition-colors cursor-pointer ${
                tab === 'overview' ? 'text-primary' : 'text-secondary hover:text-primary'
              }`}
            >
              <Laptop className={`h-4 w-4 ${tab === 'overview' ? 'text-primary' : 'text-muted'}`} />
              <span>{tr('设备概览')}</span>
              <span className="text-[12px] text-muted">{machines.length}</span>
              {tab === 'overview' && (
                <span
                  style={{ backgroundColor: 'var(--accent)' }}
                  className="absolute inset-x-2.5 bottom-0 h-[2px] rounded-full"
                />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setTab('skills');
                setSelectedMachineName(null);
              }}
              className={`relative inline-flex h-full items-center gap-1.5 px-3 text-[13.5px] font-medium transition-colors cursor-pointer ${
                tab === 'skills' ? 'text-primary' : 'text-secondary hover:text-primary'
              }`}
            >
              <FileCode2 className={`h-4 w-4 ${tab === 'skills' ? 'text-primary' : 'text-muted'}`} />
              <span>{tr('Skill 同步')}</span>
              <span className="text-[12px] text-muted">{skills.length}</span>
              {tab === 'skills' && (
                <span
                  style={{ backgroundColor: 'var(--accent)' }}
                  className="absolute inset-x-2.5 bottom-0 h-[2px] rounded-full"
                />
              )}
            </button>
          </nav>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadData(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-2.5 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{tr('刷新')}</span>
          </button>

          <button
            type="button"
            disabled={syncingAll || onlineMachines.length === 0}
            onClick={() => void handleSyncAll()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-2.5 text-[12.5px] font-medium text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncingAll ? 'animate-spin' : ''}`} />
            <span>{syncingAll ? tr('同步中…') : tr('同步全部')}</span>
          </button>

          {tab === 'overview' ? (
            <button
              type="button"
              onClick={() => setAddMachineOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('添加设备')}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setAddTab('git');
                setAddModalOpen(true);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('添加 Skill')}</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Scrollable Content */}
      <div className="flex-1 overflow-y-auto px-6 py-6">
        {selectedMachine ? (
          <DeviceDetailView
            machine={selectedMachine}
            daemonConnected={daemonConnected}
            syncing={syncingMachine === selectedMachine.name}
            connecting={connectingMachine === selectedMachine.name}
            updatingHc={updatingHcMachine === selectedMachine.name}
            onBack={() => setSelectedMachineName(null)}
            onSyncSkills={(opts) =>
              handleSyncAll({
                machine: selectedMachine.name,
                ...(opts?.skill_id ? { skill_id: opts.skill_id } : {}),
                ...(opts?.force ? { force: true } : {}),
              })
            }
            onConnect={() => handleConnectMachine(selectedMachine.name)}
            onRename={() => openRenameModal(selectedMachine)}
            onUpdateHc={() => handleUpdateMachineHc(selectedMachine.name)}
            onDelete={() => openDeleteModal(selectedMachine)}
            onNotify={onNotify}
          />
        ) : (
        <div className="mx-auto max-w-5xl space-y-5">
          {/* TAB 1: DEVICES OVERVIEW */}
          {tab === 'overview' && (
            <>
              <div className="flex items-end justify-between gap-4">
                <div>
                  <h1 className="text-[19px] font-semibold text-primary">{tr('设备概览')}</h1>
                  <p className="mt-0.5 text-[13px] text-secondary">
                    {tr('管理主节点与远端 `hc` 设备，查看实时硬件/进程监控、已安装 Harness 与全局 Skill 同步健康度。')}
                  </p>
                </div>
                <div className="text-[12px] text-muted shrink-0">
                  {tr('在线')} {onlineMachines.length} {tr('/ 共')} {machines.length} {tr('台设备')}
                </div>
              </div>

              <div className="space-y-3">
                {machines.map((m) => {
                  const isOnline = m.state === 'connected';
                  const sk = m.skills_summary;
                  const isSyncingThis = syncingMachine === m.name;
                  return (
                    <div
                      key={m.name}
                      className="rounded-xl border border-hairline bg-surface p-5 transition-colors hover:border-strong"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="space-y-2 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                                isOnline
                                  ? 'bg-emerald-500'
                                  : m.state === 'connecting' || m.state === 'needs_login'
                                    ? 'bg-amber-500'
                                    : 'bg-zinc-400 dark:bg-zinc-600'
                              }`}
                            />
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedSkillDetail(null);
                                setSelectedMachineName(m.name);
                              }}
                              className="text-[15px] font-semibold text-primary font-mono-code hover:underline cursor-pointer"
                            >
                              {m.name}
                            </button>
                            {m.is_hub && (
                              <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">
                                {tr('主节点 · Hub')}
                              </span>
                            )}
                            {m.temporary && (
                              <span className="rounded-full bg-sky-500/12 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                                {tr('临时沙箱')}
                              </span>
                            )}
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                isOnline
                                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                  : m.state === 'needs_login'
                                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                  : 'bg-subtle text-muted'
                              }`}
                            >
                              {isOnline
                                ? tr('在线')
                                : m.state === 'needs_login'
                                  ? tr('需登录')
                                  : m.state === 'connecting'
                                    ? tr('连接中')
                                    : tr('离线')}
                            </span>
                            {m.platform && (
                              <span className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[11px] text-muted">
                                {m.platform}
                              </span>
                            )}
                            {m.hc_version && (
                              <span className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[11px] text-muted">
                                hc {m.hc_version}
                              </span>
                            )}
                            <span className="text-[12px] text-muted">
                              {tr('活跃节点')} {m.active_node_count}
                              {m.total_node_count > m.active_node_count
                                ? tr(' / 共 {0}', m.total_node_count)
                                : ''}
                            </span>
                          </div>

                          {!m.is_hub && m.target && (
                            <div className="text-[11.5px] font-mono-code text-muted truncate max-w-xl">
                              {m.via ? `via ${m.target}` : m.target}
                            </div>
                          )}

                          {/* Detected Harnesses */}
                          <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                            <span className="text-muted mr-1">{tr('已安装 Harness:')}</span>
                            {m.installed_harnesses.length > 0 ? (
                              m.installed_harnesses.map((h) => (
                                <span
                                  key={h}
                                  className="rounded-md bg-elevated px-2 py-0.5 font-mono-code text-[11.5px] text-secondary"
                                >
                                  {h}
                                </span>
                              ))
                            ) : (
                              <span className="text-muted">
                                {isOnline ? tr('仅默认 ~/.agents/skills') : tr('离线未探测')}
                              </span>
                            )}
                          </div>

                          {/* Skill Sync Health Summary */}
                          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                            <span className="text-muted">{tr('Skill 同步:')}</span>
                            {isOnline ? (
                              <>
                                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-medium">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  {sk.synced} / {sk.enabled} {tr('已就绪')}
                                </span>
                                {sk.pending > 0 && (
                                  <span className="rounded-full bg-sky-500/12 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                                    {sk.pending} {tr('待同步')}
                                  </span>
                                )}
                                {sk.conflict > 0 && (
                                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                                    {sk.conflict} {tr('项保留原目录')}
                                  </span>
                                )}
                                {sk.error > 0 && (
                                  <span className="rounded-full bg-rose-500/12 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                                    {sk.error} {tr('异常')}
                                  </span>
                                )}
                              </>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-muted">
                                <WifiOff className="h-3.5 w-3.5" />
                                {tr('离线（上线或启动节点时自动补齐）')}
                              </span>
                            )}
                            {m.last_probed_at && (
                              <span className="inline-flex items-center gap-1 text-[11.5px] text-muted">
                                <Clock className="h-3 w-3" />
                                {formatRelTime(m.last_probed_at)}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedSkillDetail(null);
                              setSelectedMachineName(m.name);
                            }}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-3 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>{tr('详情')}</span>
                          </button>
                          {!m.is_hub && !isOnline && (
                            <button
                              type="button"
                              disabled={connectingMachine === m.name}
                              onClick={() => void handleConnectMachine(m.name)}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-40"
                            >
                              <PlugZap className="h-3.5 w-3.5" />
                              <span>{connectingMachine === m.name ? tr('重连中…') : tr('重连')}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={!isOnline || isSyncingThis || syncingAll}
                            onClick={() => void handleSyncAll({ machine: m.name })}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-elevated px-3 text-[12.5px] font-medium text-primary hover:bg-subtle transition-colors cursor-pointer disabled:opacity-40"
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${isSyncingThis ? 'animate-spin' : ''}`}
                            />
                            <span>{isSyncingThis ? tr('同步中…') : tr('立即同步')}</span>
                          </button>
                          {!m.is_hub && (
                            <>
                              <button
                                type="button"
                                onClick={() => openRenameModal(m)}
                                title={tr('重命名设备')}
                                className="flex h-8 w-8 items-center justify-center rounded-lg border border-hairline text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              {isOnline && (
                                <button
                                  type="button"
                                  disabled={updatingHcMachine === m.name}
                                  onClick={() => void handleUpdateMachineHc(m.name)}
                                  title={tr('同步并重启远端 hc')}
                                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-hairline text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer disabled:opacity-40"
                                >
                                  <ArrowUpCircle
                                    className={`h-3.5 w-3.5 ${updatingHcMachine === m.name ? 'animate-spin' : ''}`}
                                  />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openDeleteModal(m)}
                                title={tr('删除设备（远端终端继续运行）')}
                                className="flex h-8 w-8 items-center justify-center rounded-lg border border-hairline text-muted hover:bg-rose-500/12 hover:text-rose-600 transition-colors cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="rounded-xl border border-dashed border-hairline bg-surface/50 px-4 py-3 text-[12px] text-muted flex items-center gap-2">
                <Cpu className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {tr('点击任意设备名称或「详情」即可查看实时 CPU、内存、GPU 显卡/显存、磁盘与运行进程监控。')}
                </span>
              </div>
            </>
          )}

          {/* TAB 2: GLOBAL SKILL SYNC */}
          {tab === 'skills' && (
            <>
              <div>
                <h1 className="text-[19px] font-semibold text-primary">{tr('全局 Skill 同步库')}</h1>
                <p className="mt-0.5 text-[13px] text-secondary">
                  {tr('主节点精选托管（$MUHO_HOME/skills/），两段式差量推送至各设备 ~/.muho/skills/ 并软链至已安装 Harness 目录。')}
                </p>
              </div>

              {/* Machine Sync Strip */}
              <div className="flex flex-wrap items-center gap-2">
                {machines.map((m) => {
                  const online = m.state === 'connected';
                  const sk = m.skills_summary;
                  const allGood = online && sk.pending === 0 && sk.conflict === 0 && sk.error === 0;
                  return (
                    <button
                      key={m.name}
                      type="button"
                      onClick={() => {
                        setSelectedSkillDetail(null);
                        setSelectedMachineName(m.name);
                      }}
                      className="inline-flex items-center gap-2 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12.5px] hover:border-strong hover:bg-elevated/50 transition-colors cursor-pointer"
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          online ? (allGood ? 'bg-emerald-500' : 'bg-amber-500') : 'bg-zinc-400'
                        }`}
                      />
                      <span className="font-mono-code font-medium text-primary">{m.name}</span>
                      {m.is_hub && <span className="text-[11px] text-muted">Hub</span>}
                      <span className="text-[11.5px] text-secondary">
                        {online ? `${sk.synced}/${sk.enabled}` : tr('离线')}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Search & Filter */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex h-9 flex-1 min-w-[200px] items-center gap-2 rounded-lg border border-hairline bg-surface px-3 focus-within:border-strong">
                  <Search className="h-3.5 w-3.5 text-muted shrink-0" />
                  <input
                    value={skillQuery}
                    onChange={(e) => setSkillQuery(e.target.value)}
                    placeholder={tr('搜索已纳管的 Skill 名称或描述…')}
                    className="w-full bg-transparent text-[13px] text-primary placeholder:text-muted focus:outline-none"
                  />
                  {skillQuery && (
                    <button
                      type="button"
                      onClick={() => setSkillQuery('')}
                      className="text-muted hover:text-primary cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <select
                  value={skillFilter}
                  onChange={(e) => setSkillFilter(e.target.value as typeof skillFilter)}
                  className="h-9 rounded-lg border border-hairline bg-surface px-2.5 text-[13px] text-primary focus:border-strong focus:outline-none"
                >
                  <option value="all">{tr('全部 Skill (')}{skills.length})</option>
                  <option value="enabled">{tr('仅已启用')}</option>
                  <option value="git">{tr('Git 仓库来源')}</option>
                  <option value="attention">{tr('待同步 / 保留原目录')}</option>
                </select>
              </div>

              {/* Curated Skill List */}
              <div className="rounded-xl border border-hairline bg-surface divide-y divide-[var(--border-hairline)]">
                {filteredSkills.map((sk) => {
                  const syncedOnline = onlineMachines.filter(
                    (m) => m.skill_states.find((s) => s.skill_id === sk.id)?.status === 'synced',
                  ).length;
                  const conflictCount = onlineMachines.filter(
                    (m) => m.skill_states.find((s) => s.skill_id === sk.id)?.status === 'conflict',
                  ).length;
                  const pendingCount = onlineMachines.filter((m) => {
                    const st = m.skill_states.find((s) => s.skill_id === sk.id)?.status;
                    return st === 'missing' || st === 'outdated';
                  }).length;
                  const isUpdatingThis = updatingSkillId === sk.id;

                  return (
                    <div
                      key={sk.id}
                      className="flex items-start justify-between gap-4 px-5 py-4 hover:bg-elevated/30 transition-colors"
                    >
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void openSkillDetail(sk.id)}
                            className="text-[14.5px] font-semibold text-primary hover:underline cursor-pointer"
                          >
                            {sk.id}
                          </button>
                          {sk.builtin ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">
                              <ShieldCheck className="h-3 w-3" />
                              {tr('内置')}
                            </span>
                          ) : sk.source.type === 'git' ? (
                            <span className="inline-flex items-center gap-1 rounded-md bg-elevated px-2 py-0.5 font-mono-code text-[11px] text-secondary">
                              <GitBranch className="h-3 w-3" />
                              Git{sk.source.commit ? ` · ${sk.source.commit.slice(0, 7)}` : ''}
                            </span>
                          ) : sk.source.type === 'local_copy' ? (
                            <span className="inline-flex items-center gap-1 rounded-md bg-elevated px-2 py-0.5 text-[11px] text-secondary">
                              <FolderOpen className="h-3 w-3" />
                              {tr('本机复制')}
                            </span>
                          ) : (
                            <span className="rounded-md bg-elevated px-2 py-0.5 text-[11px] text-secondary">
                              {tr('手动创建')}
                            </span>
                          )}
                          <span className="font-mono-code text-[11.5px] text-muted">
                            {sk.file_count} {tr('文件 ·')} {formatBytes(sk.total_bytes)}
                          </span>
                          {!sk.enabled && (
                            <span className="rounded-full bg-subtle px-2 py-0.5 text-[11px] text-muted">
                              {tr('已停用')}
                            </span>
                          )}
                        </div>

                        {sk.description && (
                          <p className="text-[13px] text-secondary line-clamp-2">{sk.description}</p>
                        )}

                        <div className="flex flex-wrap items-center gap-3 text-[12px] text-muted">
                          {sk.enabled ? (
                            <span className="text-emerald-700 dark:text-emerald-300 font-medium">
                              {tr('已同步')} {syncedOnline}/{onlineMachines.length} {tr('台在线设备')}
                            </span>
                          ) : (
                            <span>{tr('当前未分发至设备')}</span>
                          )}
                          {sk.enabled && pendingCount > 0 && (
                            <span className="text-sky-700 dark:text-sky-300">
                              {pendingCount} {tr('台待同步')}
                            </span>
                          )}
                          {sk.enabled && conflictCount > 0 && (
                            <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300">
                              <AlertTriangle className="h-3 w-3" />
                              {conflictCount} {tr('台保留原目录')}
                            </span>
                          )}
                          {sk.source.type === 'git' && sk.source.subpath && (
                            <span className="font-mono-code text-[11.5px] truncate max-w-[320px]">
                              {sk.source.subpath}
                            </span>
                          )}
                          <span>{tr('更新于')} {formatRelTime(sk.updated_at)}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {!sk.builtin && (
                          <button
                            type="button"
                            onClick={() => void handleToggleSkillEnabled(sk)}
                            title={sk.enabled ? tr('点击停用并移除托管软链接') : tr('点击启用并同步到在线设备')}
                            className={`h-7 rounded-full px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer ${
                              sk.enabled
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25'
                                : 'bg-subtle text-muted hover:bg-elevated hover:text-primary'
                            }`}
                          >
                            {sk.enabled ? tr('已启用') : tr('已停用')}
                          </button>
                        )}

                        {sk.source.type === 'git' && (
                          <button
                            type="button"
                            disabled={isUpdatingThis}
                            onClick={() => void handleUpdateGitSkill(sk)}
                            title={tr('从上游 Git 拉取更新并增量同步')}
                            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer disabled:opacity-40"
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${isUpdatingThis ? 'animate-spin' : ''}`}
                            />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => void openSkillDetail(sk.id)}
                          title={tr('查看同步明细与 SKILL.md')}
                          className="h-8 rounded-lg border border-hairline px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                        >
                          {tr('详情')}
                        </button>

                        {!sk.builtin &&
                          (confirmDeleteId === sk.id ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  void handleDeleteSkill(sk);
                                }}
                                className="h-7 rounded-md bg-rose-600 px-2 text-[11.5px] font-medium text-white hover:bg-rose-700 cursor-pointer"
                              >
                                {tr('确认移除')}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="h-7 rounded-md border border-hairline px-2 text-[11.5px] text-muted hover:text-primary cursor-pointer"
                              >
                                {tr('取消')}
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(sk.id)}
                              title={tr('移除托管 Skill（仅清理托管副本与软链接）')}
                              className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-rose-500/12 hover:text-rose-600 transition-colors cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          ))}
                      </div>
                    </div>
                  );
                })}

                {filteredSkills.length === 0 && (
                  <div className="px-5 py-10 text-center text-[13px] text-muted">
                    {tr('没有匹配的 Skill，点击右上角「添加 Skill」从 GitHub 或本机精选导入。')}
                  </div>
                )}
              </div>

              <p className="text-[12px] text-muted">
                {tr('提示：同步后文件立即落盘到各设备；已在运行中的 Agent 会话通常在下次新建或 Resume 时加载新增 Skill。')}
              </p>
            </>
          )}
        </div>
        )}
      </div>

      {/* RIGHT SLIDE-OVER DETAIL DRAWER: SKILL */}
      {(selectedSkillDetail || loadingSkillDetail) && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]">
          <div className="flex h-full w-full max-w-2xl flex-col border-l border-strong bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-[15.5px] font-semibold text-primary truncate">
                    {selectedSkillDetail?.skill.id ?? tr('加载中…')}
                  </h2>
                  {selectedSkillDetail?.skill.builtin && (
                    <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">
                      {tr('内置')}
                    </span>
                  )}
                </div>
                {selectedSkillDetail && (
                  <p className="text-[12px] text-muted mt-0.5 truncate font-mono-code">
                    {selectedSkillDetail.skill.file_count} {tr('文件 ·')}{' '}
                    {formatBytes(selectedSkillDetail.skill.total_bytes)} · hash{' '}
                    {selectedSkillDetail.skill.tree_hash.slice(0, 12)}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {selectedSkillDetail?.skill.source.type === 'git' && (
                  <button
                    type="button"
                    disabled={updatingSkillId === selectedSkillDetail.skill.id}
                    onClick={() => void handleUpdateGitSkill(selectedSkillDetail.skill)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-2.5 text-[12px] text-secondary hover:bg-elevated cursor-pointer"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${updatingSkillId === selectedSkillDetail.skill.id ? 'animate-spin' : ''}`}
                    />
                    <span>{tr('拉取更新')}</span>
                  </button>
                )}
                {selectedSkillDetail && (
                  <button
                    type="button"
                    onClick={() => void handleSyncAll({ skill_id: selectedSkillDetail.skill.id })}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-elevated px-2.5 text-[12px] font-medium text-primary hover:bg-subtle cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>{tr('同步此 Skill')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedSkillDetail(null)}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {loadingSkillDetail && !selectedSkillDetail ? (
              <div className="flex-1 flex items-center justify-center text-[13px] text-muted">
                {tr('加载 Skill 详情中…')}
              </div>
            ) : (
              selectedSkillDetail && (
                <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
                  {/* Source Metadata */}
                  <div className="rounded-xl border border-hairline bg-canvas/50 p-3.5 text-[12.5px] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted">{tr('来源类型')}</span>
                      <span className="font-mono-code text-primary">
                        {selectedSkillDetail.skill.source.type}
                      </span>
                    </div>
                    {selectedSkillDetail.skill.source.repo_url && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-muted">{tr('Git 仓库')}</span>
                        <span className="font-mono-code text-secondary truncate max-w-[360px]">
                          {selectedSkillDetail.skill.source.repo_url}
                        </span>
                      </div>
                    )}
                    {selectedSkillDetail.skill.source.subpath && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-muted">{tr('仓库子路径')}</span>
                        <span className="font-mono-code text-secondary">
                          {selectedSkillDetail.skill.source.subpath}
                        </span>
                      </div>
                    )}
                    {selectedSkillDetail.skill.source.local_origin && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-muted">{tr('原始本机路径（已保留）')}</span>
                        <span className="font-mono-code text-secondary truncate max-w-[360px]">
                          {selectedSkillDetail.skill.source.local_origin}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Per-Machine & Per-Harness Sync Status */}
                  <div className="space-y-2.5">
                    <div className="text-[13px] font-semibold text-primary">
                      {tr('各设备 × Harness 同步状态')}
                    </div>
                    <div className="rounded-xl border border-hairline divide-y divide-[var(--border-hairline)]">
                      {selectedSkillDetail.machine_states.map((ms) => {
                        const badge = skillStatusLabel(ms.state.status);
                        return (
                          <div key={ms.machine} className="p-3.5 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="font-mono-code text-[13px] font-semibold text-primary">
                                  {ms.machine}
                                </span>
                                {ms.is_hub && (
                                  <span className="text-[11px] text-muted">(Hub)</span>
                                )}
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${badge.className}`}
                                >
                                  {badge.label}
                                </span>
                              </div>
                              {ms.state.status === 'conflict' && ms.machine_state === 'connected' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleSyncAll({
                                      machine: ms.machine,
                                      skill_id: selectedSkillDetail.skill.id,
                                      force: true,
                                    })
                                  }
                                  className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11.5px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                                >
                                  {tr('覆盖接管')}
                                </button>
                              )}
                            </div>
                            {ms.state.harnesses.length > 0 && (
                              <div className="space-y-1 pl-2">
                                {ms.state.harnesses.map((h) => {
                                  const hl = harnessLinkLabel(h);
                                  return (
                                    <div
                                      key={`${ms.machine}-${h.harness}`}
                                      className="flex items-center justify-between gap-2 text-[12px]"
                                    >
                                      <span className="font-mono-code text-secondary truncate">
                                        {h.harness}: {h.target_path}
                                      </span>
                                      <span className={`shrink-0 font-medium ${hl.className}`}>
                                        {hl.label}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* SKILL.md Editor */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] font-semibold text-primary">SKILL.md</span>
                      <button
                        type="button"
                        disabled={savingSkillMd || skillMdDraft === selectedSkillDetail.content}
                        onClick={() => void handleSaveSkillMd()}
                        className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer"
                      >
                        <Save className="h-3 w-3" />
                        <span>{savingSkillMd ? tr('保存中…') : tr('保存并同步')}</span>
                      </button>
                    </div>
                    <textarea
                      rows={12}
                      value={skillMdDraft}
                      onChange={(e) => setSkillMdDraft(e.target.value)}
                      className="w-full rounded-xl border border-hairline bg-canvas/60 p-3 font-mono-code text-[12px] text-primary focus:border-strong focus:outline-none"
                    />
                  </div>

                  {/* File Manifest */}
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => setShowFilesList((v) => !v)}
                      className="text-[12.5px] font-medium text-secondary hover:text-primary cursor-pointer"
                    >
                      {showFilesList ? '▾' : '▸'} {tr('文件清单（共')} {selectedSkillDetail.files.length} {tr('个文件）')}
                    </button>
                    {showFilesList && (
                      <div className="max-h-56 overflow-y-auto rounded-xl border border-hairline bg-canvas/50 p-2.5 font-mono-code text-[11.5px] space-y-1">
                        {selectedSkillDetail.files.slice(0, 200).map((f) => (
                          <div
                            key={f.relPath}
                            className="flex items-center justify-between gap-2 text-secondary"
                          >
                            <span className="truncate">{f.relPath}</span>
                            <span className="text-muted shrink-0">{formatBytes(f.size)}</span>
                          </div>
                        ))}
                        {selectedSkillDetail.files.length > 200 && (
                          <div className="text-muted pt-1">
                            {tr('…其余')} {selectedSkillDetail.files.length - 200} {tr('个文件已省略')}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )
            )}
          </div>
        </div>
      )}

      {/* RIGHT SLIDE-OVER DETAIL DRAWER: MACHINE */}
      {/* ADD MACHINE MODAL */}
      {addMachineOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]">
          <div className="flex w-full max-w-xl flex-col rounded-xl border border-strong bg-surface shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
              <div>
                <h2 className="text-[15.5px] font-semibold text-primary">{tr('添加远端设备')}</h2>
                <p className="text-[12px] text-muted mt-0.5">
                  {tr('通过 SSH 或自定义命令将远端开发机 / GPU 服务器接入本机 `hc` 集群')}
                </p>
              </div>
              <button
                type="button"
                onClick={resetAddMachineModal}
                className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-1 border-b border-hairline bg-rail/50 px-5 pt-2">
              {(
                [
                  { id: 'ssh', label: tr('SSH 主机 / 地址'), icon: <Server className="h-3.5 w-3.5" /> },
                  { id: 'via', label: tr('自定义命令 (--via)'), icon: <Terminal className="h-3.5 w-3.5" /> },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setAddMachineMode(t.id);
                    setAddMachineError(null);
                  }}
                  className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[13px] font-medium transition-colors cursor-pointer ${
                    addMachineMode === t.id
                      ? 'border-primary text-primary'
                      : 'border-transparent text-muted hover:text-primary'
                  }`}
                >
                  {t.icon}
                  <span>{t.label}</span>
                </button>
              ))}
            </div>

            <div className="max-h-[70vh] overflow-y-auto px-5 py-4 space-y-4">
              {addMachineMode === 'ssh' ? (
                <>
                  <div>
                    <label className="block text-[12px] font-medium text-secondary mb-1">
                      {tr('SSH 目标 *')}
                    </label>
                    <input
                      value={newMachineTarget}
                      onChange={(e) => setNewMachineTarget(e.target.value)}
                      placeholder={tr('gpu-box 或 user@10.0.0.7 或 user@host:2222')}
                      className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 font-mono-code text-[12.5px] text-primary placeholder:text-muted focus:border-strong focus:outline-none"
                    />
                    <p className="mt-1 text-[11.5px] text-muted">
                      {tr('直接支持')} <code className="font-mono-code">~/.ssh/config</code> {tr('中的 Host 别名，或标准 SSH 目标。')}
                    </p>
                  </div>

                  {sshHosts.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11.5px] text-muted">
                        <span>{tr('从 ~/.ssh/config 快速填入')}</span>
                        {loadingSshHosts && <span>{tr('扫描中…')}</span>}
                      </div>
                      <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                        {sshHosts.map((host) => (
                          <button
                            key={host.alias}
                            type="button"
                            disabled={host.already_added}
                            onClick={() => {
                              setNewMachineTarget(host.alias);
                              if (!newMachineName.trim()) setNewMachineName(host.alias);
                            }}
                            title={
                              host.hostname
                                ? `${host.user ? `${host.user}@` : ''}${host.hostname}${host.port ? `:${host.port}` : ''}`
                                : host.alias
                            }
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono-code text-[11.5px] transition-colors ${
                              host.already_added
                                ? 'border-hairline bg-subtle/60 text-muted opacity-55 cursor-not-allowed'
                                : newMachineTarget === host.alias
                                  ? 'border-accent bg-accent/10 text-primary cursor-pointer'
                                  : 'border-hairline bg-canvas/50 text-secondary hover:border-strong hover:text-primary cursor-pointer'
                            }`}
                          >
                            <span>{host.alias}</span>
                            {host.already_added && <span className="text-[10px]">{tr('已添加')}</span>}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div>
                  <label className="block text-[12px] font-medium text-secondary mb-1">
                    {tr('传输命令 (--via) *')}
                  </label>
                  <input
                    value={newMachineVia}
                    onChange={(e) => setNewMachineVia(e.target.value)}
                    placeholder={tr('如 ssh -p 2222 -i ~/.ssh/id_ed25519 user@ip 或 fly ssh console -a app --pty=false -C')}
                    className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 font-mono-code text-[12.5px] text-primary placeholder:text-muted focus:border-strong focus:outline-none"
                  />
                  <p className="mt-1 text-[11.5px] text-muted">
                    {tr('命令需以远端 Shell 指令作为最后一个参数并保持双向原样透传；使用 --via 时必须填写设备名称。')}
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] font-medium text-secondary mb-1">
                    {tr('设备名称')} {addMachineMode === 'via' ? '*' : tr('(可选)')}
                  </label>
                  <input
                    value={newMachineName}
                    onChange={(e) => setNewMachineName(e.target.value)}
                    placeholder={addMachineMode === 'ssh' ? tr('留空默认使用主机名') : tr('如 sandbox-gpu')}
                    className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 font-mono-code text-[12.5px] text-primary placeholder:text-muted focus:border-strong focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-secondary mb-1">
                    {tr('hc Session (可选)')}
                  </label>
                  <input
                    value={newMachineSession}
                    onChange={(e) => setNewMachineSession(e.target.value)}
                    placeholder={tr('留空使用远端默认 session')}
                    className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 font-mono-code text-[12.5px] text-primary placeholder:text-muted focus:border-strong focus:outline-none"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-hairline bg-canvas/40 p-3.5 space-y-2.5 text-[12.5px]">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newMachineInstall}
                    onChange={(e) => setNewMachineInstall(e.target.checked)}
                    className="mt-0.5 accent-[var(--accent)]"
                  />
                  <span>
                    <span className="font-medium text-primary">{tr('自动安装 / 升级远端 hc (--install)')}</span>
                    <span className="block text-[11.5px] text-muted">
                      {tr('当远端尚未安装 hc 或版本过旧时，自动将本机 hc 推送到远端。')}
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newMachineSyncSkills}
                    onChange={(e) => setNewMachineSyncSkills(e.target.checked)}
                    className="mt-0.5 accent-[var(--accent)]"
                  />
                  <span>
                    <span className="font-medium text-primary">{tr('连接后自动同步全局 Skill')}</span>
                    <span className="block text-[11.5px] text-muted">
                      {tr('将已启用的全局 Skill 差量同步至新设备的 Harness 目录。')}
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newMachineTemp}
                    onChange={(e) => setNewMachineTemp(e.target.checked)}
                    className="mt-0.5 accent-[var(--accent)]"
                  />
                  <span>
                    <span className="font-medium text-primary">{tr('标记为临时沙箱设备 (--temp)')}</span>
                    <span className="block text-[11.5px] text-muted">
                      {tr('用于短期实验/容器节点，界面将以「临时沙箱」徽章区分。')}
                    </span>
                  </span>
                </label>
              </div>

              {addMachineError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-[12.5px] text-rose-700 dark:text-rose-300">
                  {addMachineError}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-hairline px-5 py-3">
              <button
                type="button"
                onClick={resetAddMachineModal}
                className="h-8.5 rounded-lg border border-hairline px-3.5 text-[12.5px] text-secondary hover:bg-elevated cursor-pointer"
              >
                {tr('取消')}
              </button>
              <button
                type="button"
                disabled={
                  addingMachine ||
                  (addMachineMode === 'ssh' && !newMachineTarget.trim()) ||
                  (addMachineMode === 'via' && (!newMachineVia.trim() || !newMachineName.trim()))
                }
                onClick={() => void handleAddMachine()}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${addingMachine ? 'animate-spin' : ''}`} />
                <span>{addingMachine ? tr('连接中…') : tr('添加并连接')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RENAME MACHINE MODAL */}
      {renameTargetMachine && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]">
          <div className="flex w-full max-w-md flex-col rounded-xl border border-strong bg-surface shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
              <h2 className="text-[15px] font-semibold text-primary">{tr('重命名设备')}</h2>
              <button
                type="button"
                onClick={() => setRenameTargetMachine(null)}
                className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="px-5 py-4 space-y-3.5">
              <div className="text-[12.5px] text-secondary">
                {tr('当前名称：')}
                <code className="ml-1 font-mono-code font-semibold text-primary">
                  {renameTargetMachine.name}
                </code>
              </div>
              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1">
                  {tr('新设备名称 *')}
                </label>
                <input
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleConfirmRename();
                  }}
                  placeholder={tr('仅支持字母、数字、.、_、-')}
                  className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 font-mono-code text-[12.5px] text-primary focus:border-strong focus:outline-none"
                />
              </div>
              <label className="flex items-start gap-2 text-[12px] text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={renameUpdateRefs}
                  onChange={(e) => setRenameUpdateRefs(e.target.checked)}
                  className="mt-0.5 accent-[var(--accent)]"
                />
                <span>{tr('同步更新 Mission 节点配置与全局 Skill 目标设备中的旧名称引用')}</span>
              </label>
              {renameError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-700 dark:text-rose-300">
                  {renameError}
                </div>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-hairline px-5 py-3">
              <button
                type="button"
                onClick={() => setRenameTargetMachine(null)}
                className="h-8.5 rounded-lg border border-hairline px-3.5 text-[12.5px] text-secondary hover:bg-elevated cursor-pointer"
              >
                {tr('取消')}
              </button>
              <button
                type="button"
                disabled={
                  renamingMachine ||
                  !renameDraft.trim() ||
                  renameDraft.trim() === renameTargetMachine.name
                }
                onClick={() => void handleConfirmRename()}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer"
              >
                <span>{renamingMachine ? tr('重命名中…') : tr('确认重命名')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DELETE MACHINE MODAL */}
      {deleteTargetMachine && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]">
          <div className="flex w-full max-w-md flex-col rounded-xl border border-strong bg-surface shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
              <h2 className="text-[15px] font-semibold text-primary">{tr('移除远端设备')}</h2>
              <button
                type="button"
                onClick={() => setDeleteTargetMachine(null)}
                className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="px-5 py-4 space-y-3">
              <p className="text-[13px] text-secondary">
                {tr('确定从本机')} <code className="font-mono-code">hc</code> {tr('清单中移除设备')}{' '}
                <code className="font-mono-code font-semibold text-primary">
                  {deleteTargetMachine.name}
                </code>{' '}
                {tr('吗？')}
              </p>
              <p className="text-[12px] text-muted">
                {tr('该操作仅解除连接记录，')}<strong>{tr('不会终止')}</strong>{tr('远端设备上正在运行的终端或进程，之后随时可以重新添加。')}
              </p>

              {deleteTargetMachine.total_node_count > 0 && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 space-y-2 text-[12px]">
                  <div className="font-medium text-amber-800 dark:text-amber-300">
                    {tr('注意：当前仍有')} {deleteTargetMachine.total_node_count} {tr('个 Mission 节点引用了该设备。')}
                  </div>
                  <label className="flex items-center gap-2 text-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={deleteForce}
                      onChange={(e) => setDeleteForce(e.target.checked)}
                      className="accent-rose-600"
                    />
                    <span>{tr('我已了解，仍然强制移除此设备')}</span>
                  </label>
                </div>
              )}

              {deleteError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-700 dark:text-rose-300">
                  {deleteError}
                </div>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-hairline px-5 py-3">
              <button
                type="button"
                onClick={() => setDeleteTargetMachine(null)}
                className="h-8.5 rounded-lg border border-hairline px-3.5 text-[12.5px] text-secondary hover:bg-elevated cursor-pointer"
              >
                {tr('取消')}
              </button>
              <button
                type="button"
                disabled={
                  deletingMachine ||
                  (deleteTargetMachine.total_node_count > 0 && !deleteForce)
                }
                onClick={() => void handleConfirmDeleteMachine()}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-rose-600 px-4 text-[12.5px] font-medium text-white hover:bg-rose-700 disabled:opacity-40 cursor-pointer"
              >
                <span>{deletingMachine ? tr('移除中…') : tr('确认移除')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADD SKILL MODAL (3 TABS: GIT / LOCAL COPY / MANUAL) */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]">
          <div className="flex w-full max-w-2xl flex-col rounded-xl border border-strong bg-surface shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
              <div>
                <h2 className="text-[15.5px] font-semibold text-primary">{tr('添加全局 Skill')}</h2>
                <p className="text-[12px] text-muted mt-0.5">
                  {tr('仅纳管你主动选择的 Skill，由主节点统一差量同步至所有在线设备')}
                </p>
              </div>
              <button
                type="button"
                onClick={resetAddModal}
                className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* 3 Tabs */}
            <div className="flex items-center gap-1 border-b border-hairline bg-rail/50 px-5 pt-2">
              {(
                [
                  { id: 'git', label: tr('Git 仓库'), icon: <GitBranch className="h-3.5 w-3.5" /> },
                  { id: 'local', label: tr('从本机复制导入'), icon: <FolderOpen className="h-3.5 w-3.5" /> },
                  { id: 'manual', label: tr('新建空白'), icon: <FileCode2 className="h-3.5 w-3.5" /> },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setAddTab(t.id)}
                  className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[13px] font-medium transition-colors cursor-pointer ${
                    addTab === t.id
                      ? 'border-primary text-primary'
                      : 'border-transparent text-muted hover:text-primary'
                  }`}
                >
                  {t.icon}
                  <span>{t.label}</span>
                </button>
              ))}
            </div>

            <div className="max-h-[68vh] overflow-y-auto px-5 py-4 space-y-4">
              {/* TAB 1: GIT */}
              {addTab === 'git' && (
                <>
                  <div className="space-y-2">
                    <label className="block text-[12px] font-medium text-secondary">
                      {tr('仓库地址（SSH / HTTPS / owner/repo）')}
                    </label>
                    <div className="flex gap-2">
                      <input
                        value={gitUrl}
                        onChange={(e) => setGitUrl(e.target.value)}
                        placeholder="git@github.com:cathrynlavery/diagram-design.git"
                        className="h-9 flex-1 rounded-lg border border-hairline bg-canvas/50 px-3 font-mono-code text-[12.5px] text-primary placeholder:text-muted focus:border-strong focus:outline-none"
                      />
                      <input
                        value={gitRef}
                        onChange={(e) => setGitRef(e.target.value)}
                        placeholder={tr('分支(可选)')}
                        className="h-9 w-28 rounded-lg border border-hairline bg-canvas/50 px-2.5 font-mono-code text-[12px] text-primary placeholder:text-muted focus:border-strong focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={!gitUrl.trim() || inspectingGit}
                        onClick={() => void handleInspectGit()}
                        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-elevated px-3.5 text-[12.5px] font-medium text-primary hover:bg-subtle disabled:opacity-40 cursor-pointer"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${inspectingGit ? 'animate-spin' : ''}`} />
                        <span>{inspectingGit ? tr('扫描中…') : tr('扫描')}</span>
                      </button>
                    </div>
                    <p className="text-[11.5px] text-muted">
                      {tr('由主节点使用本机 SSH Key / 代理拉取并提取 SKILL 目录，远端设备无需访问 GitHub。')}
                    </p>
                  </div>

                  {gitInspectError && (
                    <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-[12.5px] text-rose-700 dark:text-rose-300">
                      {gitInspectError}
                    </div>
                  )}

                  {gitInspect && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between text-[12.5px]">
                        <span className="font-medium text-primary">
                          {tr('发现')} {gitInspect.skills.length} {tr('个 Skill')}
                        </span>
                        <span className="font-mono-code text-[11.5px] text-muted">
                          {gitInspect.ref} @ {gitInspect.commit.slice(0, 7)}
                        </span>
                      </div>

                      {gitInspect.skills.length === 0 ? (
                        <div className="rounded-lg border border-hairline p-4 text-center text-[12.5px] text-muted">
                          {tr('该仓库内未找到 SKILL.md 文件。')}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-hairline divide-y divide-[var(--border-hairline)]">
                          {gitInspect.skills.map((sk) => {
                            const checked = selectedSubpaths.includes(sk.subpath);
                            return (
                              <label
                                key={sk.subpath}
                                className="flex items-start gap-3 p-3.5 hover:bg-elevated/40 cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => {
                                    setSelectedSubpaths((prev) =>
                                      prev.includes(sk.subpath)
                                        ? prev.filter((p) => p !== sk.subpath)
                                        : [...prev, sk.subpath],
                                    );
                                  }}
                                  className="mt-1 accent-[var(--accent)]"
                                />
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono-code text-[13px] font-semibold text-primary">
                                      {sk.id}
                                    </span>
                                    <span className="font-mono-code text-[11.5px] text-muted">
                                      {sk.subpath} · {sk.file_count} {tr('文件 ·')} {formatBytes(sk.total_bytes)}
                                    </span>
                                    {sk.already_managed && (
                                      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] text-amber-700 dark:text-amber-300">
                                        {tr('已纳管')}
                                      </span>
                                    )}
                                  </div>
                                  {sk.description && (
                                    <p className="text-[12px] text-secondary line-clamp-2">
                                      {sk.description}
                                    </p>
                                  )}
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      )}

                      {selectedSubpaths.length === 1 && (
                        <div className="flex flex-wrap items-center gap-3 pt-1">
                          <div className="flex items-center gap-2">
                            <span className="text-[12px] text-muted">{tr('自定义 ID:')}</span>
                            <input
                              value={gitCustomId}
                              onChange={(e) => setGitCustomId(e.target.value)}
                              className="h-8 w-44 rounded-lg border border-hairline bg-canvas/50 px-2.5 font-mono-code text-[12px] text-primary focus:border-strong focus:outline-none"
                            />
                          </div>
                          <label className="inline-flex items-center gap-1.5 text-[12px] text-secondary cursor-pointer">
                            <input
                              type="checkbox"
                              checked={gitOverwrite}
                              onChange={(e) => setGitOverwrite(e.target.checked)}
                            />
                            <span>{tr('若同名已存在则覆盖更新')}</span>
                          </label>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* TAB 2: LOCAL PURE COPY */}
              {addTab === 'local' && (
                <>
                  <div className="rounded-lg border border-hairline bg-canvas/60 px-3.5 py-2.5 text-[12px] text-secondary flex items-start gap-2">
                    <Check className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                    <span>
                      {tr('纯复制导入：所选 Skill 会整目录复制到')}{' '}
                      <code className="font-mono-code">$MUHO_HOME/skills/</code>
                      ，<strong>{tr('绝不修改或替换你的本机原始目录')}</strong>。
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="flex h-8.5 flex-1 items-center gap-2 rounded-lg border border-hairline bg-canvas/50 px-2.5">
                      <Search className="h-3.5 w-3.5 text-muted" />
                      <input
                        value={localSearch}
                        onChange={(e) => setLocalSearch(e.target.value)}
                        placeholder={tr('筛选本机发现的 Skill…')}
                        className="w-full bg-transparent text-[12.5px] text-primary placeholder:text-muted focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadLocalCandidates()}
                      className="inline-flex h-8.5 items-center gap-1 rounded-lg border border-hairline px-2.5 text-[12px] text-secondary hover:bg-elevated cursor-pointer"
                    >
                      <RefreshCw className={`h-3 w-3 ${loadingCandidates ? 'animate-spin' : ''}`} />
                      <span>{tr('重扫')}</span>
                    </button>
                  </div>

                  <div className="max-h-56 overflow-y-auto rounded-xl border border-hairline divide-y divide-[var(--border-hairline)]">
                    {loadingCandidates ? (
                      <div className="p-6 text-center text-[12.5px] text-muted">{tr('扫描本机 Skill 目录中…')}</div>
                    ) : filteredCandidates.length === 0 ? (
                      <div className="p-6 text-center text-[12.5px] text-muted">
                        {tr('未发现未纳管的本机 Skill，也可在下方直接输入目录路径。')}
                      </div>
                    ) : (
                      filteredCandidates.map((c) => {
                        const checked = selectedLocalPaths.includes(c.path);
                        return (
                          <label
                            key={c.path}
                            className={`flex items-start gap-3 p-3 ${
                              c.already_managed
                                ? 'opacity-55 cursor-not-allowed'
                                : 'hover:bg-elevated/40 cursor-pointer'
                            }`}
                          >
                            <input
                              type="checkbox"
                              disabled={c.already_managed}
                              checked={checked}
                              onChange={() => {
                                setSelectedLocalPaths((prev) =>
                                  prev.includes(c.path)
                                    ? prev.filter((p) => p !== c.path)
                                    : [...prev, c.path],
                                );
                              }}
                              className="mt-1 accent-[var(--accent)]"
                            />
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono-code text-[13px] font-semibold text-primary">
                                  {c.id}
                                </span>
                                <span className="text-[11px] text-muted">
                                  {c.source_dir} · {c.file_count} {tr('文件 ·')} {formatBytes(c.total_bytes)}
                                </span>
                                {c.already_managed && (
                                  <span className="rounded-full bg-subtle px-2 py-0.5 text-[10.5px] text-muted">
                                    {tr('已在同步库')}
                                  </span>
                                )}
                              </div>
                              {c.description && (
                                <p className="text-[12px] text-secondary line-clamp-1">{c.description}</p>
                              )}
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>

                  <div>
                    <label className="block text-[12px] text-muted mb-1">
                      {tr('或手动指定包含 SKILL.md 的本机目录路径')}
                    </label>
                    <input
                      value={manualLocalPath}
                      onChange={(e) => setManualLocalPath(e.target.value)}
                      placeholder="/path/to/my-skill"
                      className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 font-mono-code text-[12.5px] text-primary placeholder:text-muted focus:border-strong focus:outline-none"
                    />
                  </div>
                </>
              )}

              {/* TAB 3: MANUAL */}
              {addTab === 'manual' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[12px] text-muted mb-1">Skill ID *</label>
                      <input
                        value={manualId}
                        onChange={(e) => setManualId(e.target.value)}
                        placeholder={tr('如 latex-review')}
                        className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 font-mono-code text-[12.5px] text-primary focus:border-strong focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[12px] text-muted mb-1">{tr('显示名称')}</label>
                      <input
                        value={manualName}
                        onChange={(e) => setManualName(e.target.value)}
                        placeholder={tr('留空默认与 ID 相同')}
                        className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 text-[13px] text-primary focus:border-strong focus:outline-none"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[12px] text-muted mb-1">{tr('简介（触发条件说明）')}</label>
                    <input
                      value={manualDesc}
                      onChange={(e) => setManualDesc(e.target.value)}
                      placeholder={tr('一句话说明 Agent 何时应该调用此 Skill')}
                      className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 text-[13px] text-primary focus:border-strong focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-muted mb-1">{tr('SKILL.md 内容 *')}</label>
                    <textarea
                      rows={8}
                      value={manualContent}
                      onChange={(e) => setManualContent(e.target.value)}
                      className="w-full rounded-lg border border-hairline bg-canvas/50 p-3 font-mono-code text-[12px] text-primary focus:border-strong focus:outline-none"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-hairline px-5 py-3">
              <button
                type="button"
                onClick={resetAddModal}
                className="h-8.5 rounded-lg border border-hairline px-3.5 text-[12.5px] text-secondary hover:bg-elevated cursor-pointer"
              >
                {tr('取消')}
              </button>
              <button
                type="button"
                disabled={
                  importing ||
                  (addTab === 'git' && !gitUrl.trim()) ||
                  (addTab === 'local' && selectedLocalPaths.length === 0 && !manualLocalPath.trim()) ||
                  (addTab === 'manual' && (!manualId.trim() || !manualContent.trim()))
                }
                onClick={() => void handleConfirmImport()}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${importing ? 'animate-spin' : ''}`} />
                <span>
                  {importing
                    ? tr('导入并同步中…')
                    : addTab === 'git'
                      ? tr('导入并同步到在线设备')
                      : addTab === 'local'
                        ? tr('复制导入并同步')
                        : tr('创建并同步')}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
