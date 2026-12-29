import { tr } from '../../i18n';
import { rememberHint, useFirstHint } from '../../utils/workbenchTips';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  FileCode2,
  FileDiff,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  FolderKanban as FolderIconAlt,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  HardDrive,
  Link2,
  Loader2,
  Lock,
  Maximize2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  Terminal,
  WrapText,
  X,
} from 'lucide-react';
import { daemonApi } from '../../api/daemonClient';
import {
  CompanionFilesSnapshot,
  DiffComment,
  GitChangedFileItem,
  GitCommitDetail,
  GitFileDiffResponse,
  GitWorkspaceOverview,
  Mission,
  MissionFileEntry,
  MissionFileJumpTarget,
  MissionFileListResponse,
  MissionFileReadResponse,
  MissionFileScope,
  MuhoNode,
  getNodeDisplayStatus,
  nodeDisplayName,
} from '../../types/muho';
import {
  buildRemoteInspectCommand,
  formatByteSize,
  formatMtimeShort,
  getAncestorDirPaths,
  isRemoteFileContext,
  isSensitiveFilename,
  maxDownloadBytesForMachine,
} from '../../utils/fileSandbox';
import { formatCompactRelativeTime } from '../../utils/relativeTime';
import { shortHost, StatusDot } from '../StatusBadge';
import { CodeEditor, type CodeEditorCursor } from './CodeEditor';
import { resolveEditorLanguage } from './codeEditorLanguages';
import { GitDiffViewer, gitStatusBadgeMeta } from './GitDiffViewer';
import { HTML_EXT_RE, openHtmlInBrowser } from '../../utils/openHtml';
import { HtmlPreviewViewer } from './HtmlPreviewViewer';
import { MarkdownFileViewer, MarkdownImageCache } from './MarkdownFileViewer';
import { buildMarkdownScrollKey } from './markdownScrollStore';
import {
  hasDesktopCapability,
  invokeLocalOpenPath,
  invokeOpenTempImage,
  invokePickDownloadDestination,
  invokeSaveDownloadedFile,
  invokeSaveExcalidrawCopy,
  invokeWriteDownloadChunk,
  isRemoteServerContext,
  isTauriDesktop,
} from '../../utils/desktopBridge';

interface FilesTabProps {
  mission: Mission;
  active?: boolean;
  compact?: boolean;
  selectedNodeId: string;
  followNode?: MuhoNode | null;
  liveMode?: boolean;
  isRemoteServer?: boolean;
  jumpTarget?: MissionFileJumpTarget | null;
  onConsumeJumpTarget?: (nonce: number) => void;
  onStateChange?: (snapshot: CompanionFilesSnapshot) => void;
  onPromoteToFullTab?: () => void;
  onCloseSplit?: () => void;
  onJumpToNode: (nodeId: string) => void;
  diffComments?: DiffComment[];
  onAddDiffComment?: (
    nodeId: string,
    filePath: string,
    side: 'old' | 'new',
    lineNumber: number,
    content: string,
    forceSteer: boolean,
  ) => void;
}

type FilesViewMode = 'browse' | 'git';
type GitSubView = 'working' | 'commits' | 'branch';

interface GitSelectedDiffTarget {
  mode: 'working' | 'commit' | 'branch';
  path: string;
  sha?: string;
  baseBranch?: string;
}

interface WorkspaceRepoGroup {
  key: string;
  machine: string;
  workspacePath: string;
  representativeNode: MuhoNode;
  nodes: MuhoNode[];
}

function buildDemoGitOverview(node: MuhoNode | null): GitWorkspaceOverview {
  if (!node) {
    return {
      isGit: false,
      machine: 'local',
      workspacePath: '',
      repoRoot: null,
      branch: null,
      headSha: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      workingFiles: [],
      commits: [],
      branchComparison: null,
      fetchedAt: Date.now(),
    };
  }
  const wsPath = node.workspace.effectivePath ?? node.workspace.path;
  const demoFiles: GitChangedFileItem[] = (node.diffs?.lastTurn ?? []).map((f) => ({
    path: f.path,
    status: f.fileStatus === 'untracked' ? 'untracked' : f.fileStatus === 'added' ? 'added' : 'modified',
    unstaged: true,
    additions: f.additions,
    deletions: f.deletions,
  }));
  return {
    isGit: true,
    machine: node.hc.machine,
    workspacePath: wsPath,
    repoRoot: wsPath,
    branch: 'main',
    headSha: 'a1b2c3d',
    upstream: 'origin/main',
    ahead: 1,
    behind: 0,
    workingFiles: demoFiles,
    commits: [
      {
        sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
        shortSha: 'a1b2c3d',
        subject: 'chore: demo workspace snapshot',
        author: nodeDisplayName(node),
        timestampMs: Date.now() - 12 * 60_000,
        filesChanged: Math.max(1, demoFiles.length),
        additions: demoFiles.reduce((s, f) => s + f.additions, 0) || 12,
        deletions: demoFiles.reduce((s, f) => s + f.deletions, 0) || 2,
      },
    ],
    branchComparison: null,
    fetchedAt: Date.now(),
  };
}

function buildDemoGitDiff(node: MuhoNode | null, target: GitSelectedDiffTarget): GitFileDiffResponse {
  const hit = node?.diffs?.lastTurn.find((f) => f.path === target.path) ?? node?.diffs?.taskAll.find((f) => f.path === target.path);
  if (hit) {
    const rawLines = hit.lines.map((l) => {
      if (l.type === 'hunk') return l.content;
      if (l.type === 'add') return `+${l.content}`;
      if (l.type === 'del') return `-${l.content}`;
      return ` ${l.content}`;
    });
    return {
      mode: target.mode,
      path: target.path,
      sha: target.sha,
      baseBranch: target.baseBranch,
      status: hit.fileStatus === 'untracked' ? 'untracked' : hit.fileStatus === 'added' ? 'added' : 'modified',
      binary: false,
      truncated: false,
      diff: `diff --git a/${target.path} b/${target.path}\n--- a/${target.path}\n+++ b/${target.path}\n${rawLines.join('\n')}`,
      additions: hit.additions,
      deletions: hit.deletions,
    };
  }
  return {
    mode: target.mode,
    path: target.path,
    sha: target.sha,
    baseBranch: target.baseBranch,
    status: 'modified',
    binary: false,
    truncated: false,
    diff: `diff --git a/${target.path} b/${target.path}\n--- a/${target.path}\n+++ b/${target.path}\n@@ -1,2 +1,3 @@\n // Demo Git diff preview\n-export const mode = 'old';\n+export const mode = 'git';\n+export const live = true;`,
    additions: 2,
    deletions: 1,
  };
}

interface DirCacheRecord {
  loading: boolean;
  fetchedAt?: number;
  error?: { kind: string; message: string };
  data?: MissionFileListResponse;
}

interface FileCacheEntry {
  data: MissionFileReadResponse;
  etag?: string;
  fetchedAt: number;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp)$/i;
const MARKDOWN_EXT_RE = /\.(md|markdown|mdx)$/i;
const EXCALIDRAW_EXT_RE = /\.excalidraw(?:\.json)?$/i;
const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;
const MAX_DIR_CACHE_ENTRIES = 200;
const DIR_STALE_MS = 10_000;
const MAX_FILE_CACHE_ENTRIES = 32;
const FILE_REVALIDATE_MS = 2_000;
const AUTO_SAVE_STORAGE_KEY = 'muho_files_autosave_v1';
const AUTO_SAVE_DELAY_MS = 900;

function readAutoSavePreference(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(AUTO_SAVE_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

function defaultScopeForMission(mission: Mission, selectedNodeId: string): MissionFileScope {
  if (selectedNodeId && mission.nodes.some((n) => n.id === selectedNodeId)) {
    return `node:${selectedNodeId}`;
  }
  const firstNode = mission.nodes[0];
  if (firstNode) {
    return `node:${firstNode.id}`;
  }
  return 'shared';
}

function extractErrorKind(err: unknown): string {
  if (err && typeof err === 'object' && 'kind' in err) {
    const kind = (err as { kind?: unknown }).kind;
    if (typeof kind === 'string' && kind) return kind;
  }
  return 'io';
}

function isDirLikeEntry(entry: MissionFileEntry): boolean {
  return entry.type === 'dir' || (entry.type === 'symlink' && entry.symlinkTargetKind === 'dir');
}

function buildDemoListing(mission: Mission, scope: MissionFileScope, relPath: string): MissionFileListResponse {
  if (scope === 'shared') {
    if (relPath) {
      return {
        scope,
        machine: 'local',
        rootPath: `~/.muho/missions/${mission.id}/shared`,
        path: relPath,
        entries: [],
        truncated: false,
        totalCount: 0,
      };
    }
    return {
      scope,
      machine: 'local',
      rootPath: `~/.muho/missions/${mission.id}/shared`,
      path: '',
      entries: [
        {
          name: 'README.md',
          path: 'README.md',
          type: 'file',
          size: 420,
          mtimeMs: Date.now(),
          readable: true,
        },
        {
          name: 'AGENTS.md',
          path: 'AGENTS.md',
          type: 'file',
          size: mission.agentsMd.length,
          mtimeMs: Date.now(),
          readable: true,
        },
      ],
      truncated: false,
      totalCount: 2,
    };
  }

  const nodeId = scope.slice(5);
  const node = mission.nodes.find((n) => n.id === nodeId);
  const rootPath = node?.workspace.effectivePath ?? node?.workspace.path ?? '/workspace';
  const machine = node?.hc.machine ?? 'local';
  if (relPath) {
    return {
      scope,
      machine,
      rootPath,
      path: relPath,
      entries: [],
      truncated: false,
      totalCount: 0,
    };
  }
  return {
    scope,
    machine,
    rootPath,
    path: '',
    entries: [
      {
        name: 'README.md',
        path: 'README.md',
        type: 'file',
        size: 512,
        mtimeMs: Date.now(),
        readable: true,
      },
      {
        name: 'AGENTS.md',
        path: 'AGENTS.md',
        type: 'file',
        size: Math.max(128, mission.agentsMd.length),
        mtimeMs: Date.now(),
        readable: true,
      },
    ],
    truncated: false,
    totalCount: 2,
  };
}

function buildDemoFileRead(mission: Mission, scope: MissionFileScope, relPath: string): MissionFileReadResponse {
  const name = relPath.split('/').pop() ?? relPath;
  const node = scope.startsWith('node:')
    ? mission.nodes.find((n) => n.id === scope.slice(5))
    : undefined;
  const rootPath =
    scope === 'shared'
      ? `~/.muho/missions/${mission.id}/shared`
      : node?.workspace.effectivePath ?? node?.workspace.path ?? '/workspace';
  const machine = scope === 'shared' ? 'local' : node?.hc.machine ?? 'local';
  const content =
    name === 'AGENTS.md'
      ? mission.agentsMd || `# ${mission.name}\n\nDemo AGENTS.md preview.`
      : tr('# {0}\n\n> 当前处于离线演示模式（Demo Mode）。连接至真实 `Muho Server` 后，可实时浏览本机与远端执行机上的真实目录与文件内容。\n\n- Scope: `{1}`\n- Root: `{2}`\n', mission.name, scope, rootPath);
  return {
    scope,
    machine,
    path: relPath,
    absPath: `${rootPath.replace(/\/+$/, '')}/${relPath}`,
    name,
    size: content.length,
    mtimeMs: Date.now(),
    maxPreviewBytes: 512 * 1024,
    status: 'ok',
    isMarkdown: MARKDOWN_EXT_RE.test(name),
    language: MARKDOWN_EXT_RE.test(name) ? 'markdown' : 'plaintext',
    lineCount: content.split('\n').length,
    content,
  };
}

interface DownloadTarget {
  scope: MissionFileScope;
  path: string;
  externalPath?: string;
  name: string;
  size?: number;
  machine?: string;
}

interface FileContextMenuState {
  x: number;
  y: number;
  openImage?: () => Promise<Blob | null>;
  download?: DownloadTarget;
}

interface BrowserNoticeState {
  message: string;
  savedPath?: string;
}

interface DownloadProgressState {
  key: string;
  name: string;
  destPath?: string;
  phase: 'picking' | 'downloading';
  loaded: number;
  total: number;
  percent: number | null;
  speedBps: number;
}

interface FileSystemWritableLike {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

interface SaveFilePickerHandleLike {
  name?: string;
  createWritable(): Promise<FileSystemWritableLike>;
}

type ShowSaveFilePickerFn = (options?: {
  suggestedName?: string;
}) => Promise<SaveFilePickerHandleLike>;

async function openOriginalImage(load: () => Promise<Blob | null>) {
  // Reserve the browser tab before an SSH transfer uses up the user activation.
  const desktop = isTauriDesktop();
  const tab = desktop ? null : window.open('about:blank', '_blank');
  if (!desktop && !tab) throw new Error(tr('请允许 Muho 打开新标签页'));
  try {
    if (tab) {
      tab.opener = null;
      tab.document.title = tr('正在加载原图…');
    }
    const image = await load();
    if (!image || !/^image\/(png|jpeg|gif|webp)$/i.test(image.type)) {
      throw new Error(tr('无法读取原图，请检查图片格式、大小和机器连接'));
    }
    if (image.size > MAX_DOCUMENT_BYTES) throw new Error(tr('图片超过 16 MiB 限制'));
    if (!tab) {
      await invokeOpenTempImage(image);
      return;
    }
    if (tab.closed) return;
    const url = URL.createObjectURL(image);
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    tab.location.replace(url);
  } catch (err) {
    tab?.close();
    throw err;
  }
}

const SandboxedStandaloneImage: React.FC<{
  missionId: string;
  scope: MissionFileScope;
  file: MissionFileReadResponse;
  liveMode: boolean;
  onImageMenu: (event: React.MouseEvent, load: () => Promise<Blob | null>) => void;
}> = ({ missionId, scope, file, liveMode, onImageMenu }) => {
  const [preview, setPreview] = useState<{ url: string; blob: Blob } | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!liveMode) {
      setLoading(false);
      setFailed(true);
      return;
    }
    const controller = new AbortController();
    let activeUrl: string | null = null;
    setPreview(null);
    setLoading(true);
    setFailed(false);

    daemonApi
      .fetchMissionFileImageBlob(
        missionId,
        scope,
        file.isExternal ? '' : file.path,
        controller.signal,
        file.isExternal ? file.absPath : undefined,
      )
      .then((blob) => {
        if (controller.signal.aborted) return;
        if (!blob) {
          setFailed(true);
          setLoading(false);
          return;
        }
        activeUrl = URL.createObjectURL(blob);
        setPreview({ url: activeUrl, blob });
        setLoading(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setFailed(true);
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [missionId, scope, file, liveMode]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-[13px] text-muted">
        {tr('正在加载图片…')}
      </div>
    );
  }

  if (failed || !preview) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-[13px] text-muted">
        {tr('无法加载图片预览（可能超过传输上限或格式不受支持）')}
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col items-center justify-center overflow-auto bg-canvas p-6">
      <div
        className="muho-image-checkerboard rounded-xl border border-hairline p-3 shadow-2xs max-w-full"
        onContextMenu={(event) => onImageMenu(event, async () => preview.blob)}
      >
        <img
          src={preview.url}
          alt={file.name}
          title={tr('右键在本机打开原图')}
          className="max-h-[70vh] max-w-full object-contain rounded"
        />
      </div>
      <div className="mt-3 font-mono-code text-[11.5px] text-muted">
        {file.name} · {formatByteSize(file.size)}
      </div>
    </div>
  );
};

export const FilesTab: React.FC<FilesTabProps> = ({
  mission,
  active = true,
  compact = false,
  selectedNodeId,
  followNode = null,
  liveMode = false,
  isRemoteServer,
  jumpTarget = null,
  onConsumeJumpTarget,
  onStateChange,
  onPromoteToFullTab,
  onCloseSplit,
  onJumpToNode,
  diffComments = [],
  onAddDiffComment,
}) => {
  const effectiveRemoteServer = isRemoteServer ?? isRemoteServerContext();
  const [scope, setScope] = useState<MissionFileScope>(() =>
    defaultScopeForMission(mission, selectedNodeId),
  );
  const [lastNodeScope, setLastNodeScope] = useState<MissionFileScope | null>(() => {
    const initial = defaultScopeForMission(mission, selectedNodeId);
    return initial.startsWith('node:') ? initial : null;
  });
  const [viewMode, setViewMode] = useState<FilesViewMode>('browse');
  const [gitSubView, setGitSubView] = useState<GitSubView>('working');
  const [gitOverview, setGitOverview] = useState<GitWorkspaceOverview | null>(null);
  const [gitOverviewLoading, setGitOverviewLoading] = useState(false);
  const [gitOverviewError, setGitOverviewError] = useState<string | null>(null);
  const [selectedCommitSha, setSelectedCommitSha] = useState<string | null>(null);
  const [commitDetail, setCommitDetail] = useState<GitCommitDetail | null>(null);
  const [commitDetailLoading, setCommitDetailLoading] = useState(false);
  const [commitDetailError, setCommitDetailError] = useState<string | null>(null);
  const [selectedDiffTarget, setSelectedDiffTarget] = useState<GitSelectedDiffTarget | null>(null);
  const [diffData, setDiffData] = useState<GitFileDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [treeFilter, setTreeFilter] = useState('');
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const directoryToReveal = useRef<string | null>(null);
  const [treeWidth, setTreeWidth] = useState(() => (compact ? 210 : 268));
  const [resizingTree, setResizingTree] = useState(false);
  const filesRootRef = useRef<HTMLDivElement>(null);
  const [filesContainerWidth, setFilesContainerWidth] = useState(0);
  const filesContainerWidthRef = useRef(0);
  filesContainerWidthRef.current = filesContainerWidth;
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set(['']));
  const [dirCache, setDirCache] = useState<Record<string, DirCacheRecord>>({});

  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [selectedFileIsExternal, setSelectedFileIsExternal] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<{ kind: string; message: string } | null>(null);
  const [fileData, setFileData] = useState<MissionFileReadResponse | null>(null);
  const [draftContent, setDraftContent] = useState<string | null>(null);
  const [autoSave, setAutoSave] = useState<boolean>(readAutoSavePreference);
  const [isComposing, setIsComposing] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [saveError, setSaveError] = useState<{
    kind: string;
    message: string;
    diskMtimeMs?: number;
    diskSize?: number;
  } | null>(null);
  const [pendingDirtyAction, setPendingDirtyAction] = useState<(() => void) | null>(null);
  const [editorCursor, setEditorCursor] = useState<CodeEditorCursor>({
    line: 1,
    col: 1,
    selectionLength: 0,
  });
  const savedTimerRef = useRef<number | null>(null);
  const autoSaveTimerRef = useRef<number | null>(null);
  const saveControllerRef = useRef<AbortController | null>(null);
  const isDirtyRef = useRef(false);
  const autoSaveRef = useRef(autoSave);
  autoSaveRef.current = autoSave;
  const saveErrorRef = useRef(saveError);
  saveErrorRef.current = saveError;
  const runWithDirtyGuardRef = useRef<(action: () => void) => void>((action) => action());
  const flushSaveOnBlurRef = useRef<() => void>(() => {});
  // The Markdown text and its dependencies can change independently. A new
  // read owns fresh images even when the text and file metadata are identical.
  const markdownImages = useMemo(
    () => fileData?.isMarkdown ? new MarkdownImageCache() : undefined,
    [fileData, mission.id, scope],
  );
  const [mdViewMode, setMdViewMode] = useState<'preview' | 'source'>('preview');
  const [softWrap, setSoftWrap] = useState(false);
  const [highlightLine, setHighlightLine] = useState<number | null>(null);
  const [highlightNonce, setHighlightNonce] = useState(0);
  const [targetAnchor, setTargetAnchor] = useState<string | null>(null);
  const [anchorNonce, setAnchorNonce] = useState(0);
  const [revealedSensitivePath, setRevealedSensitivePath] = useState<string | null>(null);
  const [copiedFlag, setCopiedFlag] = useState<'path' | 'content' | 'cmd' | null>(null);

  const scopeMenuRef = useRef<HTMLDivElement>(null);
  const missionRef = useRef(mission);
  missionRef.current = mission;
  const dirCacheRef = useRef<Record<string, DirCacheRecord>>({});
  const dirCacheLruRef = useRef<Map<string, DirCacheRecord>>(new Map());
  const fileCacheRef = useRef<Map<string, FileCacheEntry>>(new Map());
  const expandedDirsRef = useRef<Set<string>>(expandedDirs);
  expandedDirsRef.current = expandedDirs;
  const showHiddenRef = useRef(showHidden);
  showHiddenRef.current = showHidden;
  const dirControllersRef = useRef<Map<string, AbortController>>(new Map());
  const fileControllerRef = useRef<AbortController | null>(null);
  const htmlControllerRef = useRef<AbortController | null>(null);
  const gitOverviewCtrlRef = useRef<AbortController | null>(null);
  const gitCommitCtrlRef = useRef<AbortController | null>(null);
  const gitDiffCtrlRef = useRef<AbortController | null>(null);
  const gitCommitCacheRef = useRef<Map<string, GitCommitDetail>>(new Map());
  const gitOverviewCacheRef = useRef<Map<string, { data: GitWorkspaceOverview; fetchedAt: number }>>(
    new Map(),
  );
  const jumpDirTimerRef = useRef<number | null>(null);
  const fileReqSeqRef = useRef(0);
  const lastJumpNonceRef = useRef<number>(0);
  const copiedTimerRef = useRef<number | null>(null);
  const browserNoticeTimerRef = useRef<number | null>(null);

  const [htmlViewMode, setHtmlViewMode] = useState<'preview' | 'source'>('preview');
  const [rawHtmlState, setRawHtmlState] = useState<{
    file: MissionFileReadResponse;
    loading: boolean;
    html: string | null;
    error: string | null;
  } | null>(null);
  const [openingInBrowser, setOpeningInBrowser] = useState(false);
  const [openingDrawing, setOpeningDrawing] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgressState | null>(null);
  const [browserNotice, setBrowserNotice] = useState<BrowserNoticeState | null>(null);
  const [fileContextMenu, setFileContextMenu] = useState<FileContextMenuState | null>(null);
  const fileContextMenuRef = useRef<HTMLDivElement>(null);
  const downloadControllerRef = useRef<AbortController | null>(null);
  const downloadTokenRef = useRef<string | null>(null);
  const downloadingKey = downloadProgress?.key ?? null;

  const showFileContextMenu = (
    event: React.MouseEvent,
    actions: { openImage?: () => Promise<Blob | null>; download?: DownloadTarget },
  ) => {
    if (!actions.openImage && !actions.download) return;
    event.preventDefault();
    setFileContextMenu({ x: event.clientX, y: event.clientY, ...actions });
  };

  useEffect(() => {
    if (!fileContextMenu) return;
    const dismiss = () => setFileContextMenu(null);
    const onMouseDown = (event: MouseEvent) => {
      if (fileContextMenuRef.current?.contains(event.target as Node)) return;
      setFileContextMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setFileContextMenu(null);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
    };
  }, [fileContextMenu]);

  useEffect(() => {
    setFileContextMenu(null);
  }, [mission.id, scope, viewMode, selectedFilePath, fileData]);

  const syncDirCacheSnapshot = useCallback(() => {
    const next: Record<string, DirCacheRecord> = {};
    for (const [k, v] of dirCacheLruRef.current.entries()) {
      next[k] = v;
    }
    dirCacheRef.current = next;
    setDirCache(next);
  }, []);

  const updateDirCacheEntry = useCallback(
    (key: string, record: DirCacheRecord) => {
      const map = dirCacheLruRef.current;
      if (map.has(key)) map.delete(key);
      map.set(key, record);
      while (map.size > MAX_DIR_CACHE_ENTRIES) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
      syncDirCacheSnapshot();
    },
    [syncDirCacheSnapshot],
  );

  const clearPendingDirLoading = useCallback(
    (keys: Iterable<string>) => {
      const map = dirCacheLruRef.current;
      let mutated = false;
      for (const key of keys) {
        const cur = map.get(key);
        if (!cur || !cur.loading) continue;
        mutated = true;
        if (cur.data) {
          map.set(key, { ...cur, loading: false });
        } else {
          map.delete(key);
        }
      }
      if (mutated) {
        syncDirCacheSnapshot();
      }
    },
    [syncDirCacheSnapshot],
  );

  const getCachedFileEntry = useCallback((key: string): FileCacheEntry | null => {
    const map = fileCacheRef.current;
    const hit = map.get(key);
    if (!hit) return null;
    map.delete(key);
    map.set(key, hit);
    return hit;
  }, []);

  const setCachedFileEntry = useCallback((key: string, entry: FileCacheEntry) => {
    const map = fileCacheRef.current;
    if (map.has(key)) map.delete(key);
    map.set(key, entry);
    while (map.size > MAX_FILE_CACHE_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }, []);

  // Close scope dropdown on outside click
  useEffect(() => {
    if (!scopeMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (scopeMenuRef.current && !scopeMenuRef.current.contains(e.target as Node)) {
        setScopeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [scopeMenuOpen]);

  // Abort all in-flight requests and timers on unmount
  useEffect(() => {
    return () => {
      if (jumpDirTimerRef.current !== null) {
        window.clearTimeout(jumpDirTimerRef.current);
        jumpDirTimerRef.current = null;
      }
      for (const ctrl of dirControllersRef.current.values()) ctrl.abort();
      dirControllersRef.current.clear();
      fileControllerRef.current?.abort();
      htmlControllerRef.current?.abort();
      downloadControllerRef.current?.abort();
      if (downloadTokenRef.current) {
        const orphanToken = downloadTokenRef.current;
        downloadTokenRef.current = null;
        void invokeWriteDownloadChunk(orphanToken, new Uint8Array(0), 2).catch(() => {});
      }
      gitOverviewCtrlRef.current?.abort();
      gitCommitCtrlRef.current?.abort();
      gitDiffCtrlRef.current?.abort();
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
      if (browserNoticeTimerRef.current !== null) {
        window.clearTimeout(browserNoticeTimerRef.current);
        browserNoticeTimerRef.current = null;
      }
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      saveControllerRef.current?.abort();
    };
  }, []);

  const cancelAllInFlight = useCallback(() => {
    directoryToReveal.current = null;
    if (jumpDirTimerRef.current !== null) {
      window.clearTimeout(jumpDirTimerRef.current);
      jumpDirTimerRef.current = null;
    }
    const abortedKeys = Array.from(dirControllersRef.current.keys());
    for (const ctrl of dirControllersRef.current.values()) ctrl.abort();
    dirControllersRef.current.clear();
    if (abortedKeys.length > 0) {
      clearPendingDirLoading(abortedKeys);
    }
    fileControllerRef.current?.abort();
    fileControllerRef.current = null;
    saveControllerRef.current?.abort();
    saveControllerRef.current = null;
    htmlControllerRef.current?.abort();
    htmlControllerRef.current = null;
    gitOverviewCtrlRef.current?.abort();
    gitOverviewCtrlRef.current = null;
    gitCommitCtrlRef.current?.abort();
    gitCommitCtrlRef.current = null;
    gitDiffCtrlRef.current?.abort();
    gitDiffCtrlRef.current = null;
  }, [clearPendingDirLoading]);

  const resetGitSelection = useCallback(() => {
    setSelectedCommitSha(null);
    setCommitDetail(null);
    setCommitDetailError(null);
    setCommitDetailLoading(false);
    setSelectedDiffTarget(null);
    setDiffData(null);
    setDiffError(null);
    setDiffLoading(false);
  }, []);

  const resetScopeSelection = useCallback(
    (nextScope: MissionFileScope, nextMode?: FilesViewMode) => {
      cancelAllInFlight();
      setScope(nextScope);
      if (nextScope.startsWith('node:')) {
        setLastNodeScope(nextScope);
      }
      if (nextScope === 'shared') {
        setViewMode('browse');
      } else if (nextMode) {
        setViewMode(nextMode);
      }
      setExpandedDirs(new Set(['']));
      setSelectedFilePath(null);
      setSelectedFileIsExternal(false);
      setFileData(null);
      setDraftContent(null);
      setSaveState('idle');
      setSaveError(null);
      setPendingDirtyAction(null);
      setFileError(null);
      setFileLoading(false);
      setHighlightLine(null);
      setTargetAnchor(null);
      setRevealedSensitivePath(null);
      setTreeFilter('');
      setGitOverview(null);
      setGitOverviewError(null);
      setGitOverviewLoading(false);
      resetGitSelection();
    },
    [cancelAllInFlight, resetGitSelection],
  );

  // Reset selection state whenever Mission changes while retaining mission-keyed LRU caches (LESSONS_LEARNED.md §1.1)
  useEffect(() => {
    cancelAllInFlight();
    const nextScope = defaultScopeForMission(missionRef.current, selectedNodeId);
    setScope(nextScope);
    setLastNodeScope(nextScope.startsWith('node:') ? nextScope : null);
    setViewMode('browse');
    setGitSubView('working');
    setGitOverview(null);
    setGitOverviewError(null);
    setGitOverviewLoading(false);
    resetGitSelection();
    setScopeMenuOpen(false);
    setTreeFilter('');
    setExpandedDirs(new Set(['']));
    setSelectedFilePath(null);
    setSelectedFileIsExternal(false);
    setFileData(null);
    setFileError(null);
    setFileLoading(false);
    setHighlightLine(null);
    setTargetAnchor(null);
    setRevealedSensitivePath(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mission.id]);

  // If current scope points to a deleted node, fall back safely and clear stale preview (P1-3)
  useEffect(() => {
    if (scope.startsWith('node:')) {
      const nid = scope.slice(5);
      if (!mission.nodes.some((n) => n.id === nid)) {
        resetScopeSelection(defaultScopeForMission(mission, selectedNodeId));
      }
    }
  }, [mission, scope, selectedNodeId, resetScopeSelection]);

  const activeScopeNode = useMemo(() => {
    if (!scope.startsWith('node:')) return null;
    const nid = scope.slice(5);
    return mission.nodes.find((n) => n.id === nid) ?? null;
  }, [mission.nodes, scope]);

  const cacheKeyFor = useCallback(
    (targetScope: MissionFileScope, dirPath: string, hidden: boolean) =>
      `${mission.id}::${targetScope}::${hidden ? '1' : '0'}::${dirPath}`,
    [mission.id],
  );

  const fetchDirectory = useCallback(
    async (
      targetScope: MissionFileScope,
      dirPath: string,
      hidden: boolean,
      force = false,
    ) => {
      const key = cacheKeyFor(targetScope, dirPath, hidden);
      if (!liveMode) {
        updateDirCacheEntry(key, {
          loading: false,
          fetchedAt: Date.now(),
          data: buildDemoListing(missionRef.current, targetScope, dirPath),
        });
        return;
      }

      const cur = dirCacheRef.current[key];
      const now = Date.now();
      if (!force && cur) {
        if (cur.loading) return;
        if (cur.data && cur.fetchedAt && now - cur.fetchedAt < DIR_STALE_MS) {
          return;
        }
      }

      // Preserve existing cached entries while refreshing / revalidating (Stale-While-Revalidate)
      updateDirCacheEntry(key, {
        loading: true,
        fetchedAt: cur?.fetchedAt,
        data: cur?.data,
      });

      const existingCtrl = dirControllersRef.current.get(key);
      if (existingCtrl) existingCtrl.abort();
      const ctrl = new AbortController();
      dirControllersRef.current.set(key, ctrl);

      try {
        const res = await daemonApi.listMissionFiles(mission.id, targetScope, dirPath, {
          showHidden: hidden,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        updateDirCacheEntry(key, { loading: false, fetchedAt: Date.now(), data: res });
      } catch (err) {
        if (ctrl.signal.aborted) return;
        const kind = extractErrorKind(err);
        const message = err instanceof Error ? err.message : String(err);
        // Keep stale listing on background SWR failure if we already had data and user didn't force-refresh
        if (!force && cur?.data) {
          updateDirCacheEntry(key, {
            loading: false,
            fetchedAt: cur.fetchedAt,
            data: cur.data,
          });
        } else {
          updateDirCacheEntry(key, { loading: false, error: { kind, message } });
        }
      } finally {
        if (dirControllersRef.current.get(key) === ctrl) {
          dirControllersRef.current.delete(key);
          if (ctrl.signal.aborted) {
            clearPendingDirLoading([key]);
          }
        }
      }
    },
    [cacheKeyFor, clearPendingDirLoading, liveMode, mission.id, updateDirCacheEntry],
  );

  const openFile = useCallback(
    async (
      targetScope: MissionFileScope,
      relPath: string,
      options?: {
        line?: number;
        anchor?: string;
        forceSource?: boolean;
        externalPath?: string;
        fallbackSharedPath?: string;
        force?: boolean;
      },
    ) => {
      fileControllerRef.current?.abort();
      const ctrl = new AbortController();
      fileControllerRef.current = ctrl;
      const reqSeq = ++fileReqSeqRef.current;

      const isExt = Boolean(options?.externalPath);
      directoryToReveal.current = null;
      const displayTarget = options?.externalPath ?? relPath;
      const fileCacheKey = `${mission.id}::${targetScope}::${isExt ? 'ext' : 'rel'}::${displayTarget}`;
      const cached = liveMode ? getCachedFileEntry(fileCacheKey) : null;

      setSelectedFilePath(displayTarget);
      setSelectedFileIsExternal(isExt);
      setDraftContent(null);
      setSaveState('idle');
      setSaveError(null);
      setPendingDirtyAction(null);
      setFileError(null);
      setRevealedSensitivePath(null);
      if (options?.line && options.line > 0) {
        setHighlightLine(options.line);
        setHighlightNonce((n) => n + 1);
      } else {
        setHighlightLine(null);
      }
      if (options?.anchor) {
        setTargetAnchor(options.anchor);
        setAnchorNonce((n) => n + 1);
      } else {
        setTargetAnchor(null);
      }

      if (!liveMode) {
        const demo = buildDemoFileRead(missionRef.current, targetScope, displayTarget);
        setFileData(
          isExt
            ? { ...demo, path: displayTarget, absPath: displayTarget, isExternal: true }
            : demo,
        );
        setFileLoading(false);
        setMdViewMode(options?.forceSource || options?.line ? 'source' : 'preview');
        return;
      }

      // Instant render from LRU cache (Stale-While-Revalidate) with background ETag check
      const now = Date.now();
      if (cached) {
        setFileData(cached.data);
        setFileLoading(false);
        if (cached.data.isMarkdown) {
          setMdViewMode(options?.forceSource || options?.line ? 'source' : 'preview');
        }
        if (!options?.force && now - cached.fetchedAt < FILE_REVALIDATE_MS) {
          return;
        }
      } else {
        setFileData(null);
        setFileLoading(true);
      }

      try {
        const res = await daemonApi.readMissionFileWithEtag(
          mission.id,
          targetScope,
          isExt ? '' : relPath,
          {
            signal: ctrl.signal,
            externalPath: options?.externalPath,
            ifNoneMatch: options?.force ? undefined : cached?.etag,
          },
        );
        if (ctrl.signal.aborted || reqSeq !== fileReqSeqRef.current) return;
        if (res.notModified && cached) {
          setCachedFileEntry(fileCacheKey, {
            data: cached.data,
            etag: res.etag ?? cached.etag,
            fetchedAt: Date.now(),
          });
          setFileLoading(false);
          return;
        }
        if (!res.notModified) {
          setCachedFileEntry(fileCacheKey, {
            data: res.data,
            etag: res.etag,
            fetchedAt: Date.now(),
          });
          setFileData(res.data);
          setFileLoading(false);
          if (res.data.isMarkdown) {
            setMdViewMode(options?.forceSource || options?.line ? 'source' : 'preview');
          }
        }
      } catch (err) {
        if (ctrl.signal.aborted || reqSeq !== fileReqSeqRef.current) return;
        const kind = extractErrorKind(err);
        // P2-3: If terminal Cmd+Click targeted a sandbox directory, expand it in the tree cleanly
        if (kind === 'is_a_directory' && !isExt) {
          fileCacheRef.current.delete(fileCacheKey);
          directoryToReveal.current = relPath;
          setTreeCollapsed(false);
          setTreeFilter('');
          const ancestors = getAncestorDirPaths(relPath);
          const dirsToOpen = [...ancestors, relPath];
          setExpandedDirs((prev) => {
            const next = new Set(prev);
            for (const d of dirsToOpen) next.add(d);
            return next;
          });
          for (const d of dirsToOpen) {
            void fetchDirectory(targetScope, d, showHiddenRef.current, false);
          }
          setSelectedFilePath(null);
          setSelectedFileIsExternal(false);
          setFileData(null);
          setFileError(null);
          setFileLoading(false);
          return;
        }
        if (
          kind === 'not_found' &&
          !isExt &&
          targetScope.startsWith('node:') &&
          options?.fallbackSharedPath
        ) {
          // Terminal printed a relative `shared/...` path that does not exist inside the node workspace:
          // transparently fall back to the Mission's `shared/` root!
          fileCacheRef.current.delete(fileCacheKey);
          const sharedRel = options.fallbackSharedPath;
          const sharedAncestors = getAncestorDirPaths(sharedRel);
          setScope('shared');
          setViewMode('browse');
          setExpandedDirs(new Set(sharedAncestors));
          void openFile('shared', sharedRel, {
            line: options.line,
            anchor: options.anchor,
            forceSource: options.forceSource,
          });
          for (const a of sharedAncestors) {
            void fetchDirectory('shared', a, showHiddenRef.current, false);
          }
          return;
        }
        if (
          options?.force ||
          kind === 'not_found' ||
          kind === 'permission_denied' ||
          kind === 'symlink_outside_root' ||
          kind === 'broken_symlink'
        ) {
          fileCacheRef.current.delete(fileCacheKey);
        } else if (cached) {
          // Transient error during silent SWR revalidation: keep cached preview intact
          setFileLoading(false);
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        setFileData(null);
        setFileError({ kind, message });
        setFileLoading(false);
      }
    },
    [fetchDirectory, getCachedFileEntry, liveMode, mission.id, setCachedFileEntry],
  );

  // Deduplicated Git repository groups across Mission nodes (nodes sharing the same machine + workspacePath)
  const workspaceRepoGroups = useMemo<WorkspaceRepoGroup[]>(() => {
    const map = new Map<string, WorkspaceRepoGroup>();
    for (const node of mission.nodes) {
      const wsPath = (node.workspace.effectivePath ?? node.workspace.path ?? '').replace(/\/+$/, '');
      const key = `${node.hc.machine}\0${wsPath}`;
      const existing = map.get(key);
      if (existing) {
        existing.nodes.push(node);
      } else {
        map.set(key, {
          key,
          machine: node.hc.machine,
          workspacePath: wsPath || node.workspace.path,
          representativeNode: node,
          nodes: [node],
        });
      }
    }
    return Array.from(map.values());
  }, [mission.nodes]);

  const activeRepoGroup = useMemo<WorkspaceRepoGroup | null>(() => {
    if (!activeScopeNode) return null;
    const wsPath = (activeScopeNode.workspace.effectivePath ?? activeScopeNode.workspace.path ?? '').replace(/\/+$/, '');
    const key = `${activeScopeNode.hc.machine}\0${wsPath}`;
    return workspaceRepoGroups.find((g) => g.key === key) ?? null;
  }, [activeScopeNode, workspaceRepoGroups]);

  const workingStatusByPath = useMemo(() => {
    const map = new Map<string, GitChangedFileItem>();
    for (const f of gitOverview?.workingFiles ?? []) {
      map.set(f.path, f);
    }
    return map;
  }, [gitOverview?.workingFiles]);

  const fetchGitOverview = useCallback(
    async (targetScope: MissionFileScope, force = false) => {
      if (!targetScope.startsWith('node:')) {
        setGitOverview(null);
        setGitOverviewError(null);
        setGitOverviewLoading(false);
        return;
      }
      if (!liveMode) {
        const nid = targetScope.slice(5);
        const node = missionRef.current.nodes.find((n) => n.id === nid) ?? null;
        setGitOverview(buildDemoGitOverview(node));
        setGitOverviewError(null);
        setGitOverviewLoading(false);
        return;
      }

      const nid = targetScope.slice(5);
      const node = missionRef.current.nodes.find((n) => n.id === nid);
      const wsKey = `${mission.id}::${node?.hc.machine ?? 'local'}::${(node?.workspace.effectivePath ?? node?.workspace.path ?? '').replace(/\/+$/, '')}`;
      const cached = gitOverviewCacheRef.current.get(wsKey);
      const now = Date.now();
      if (cached) {
        setGitOverview(cached.data);
        setGitOverviewError(null);
        if (!force && now - cached.fetchedAt < 5_000) {
          setGitOverviewLoading(false);
          return;
        }
      }

      gitOverviewCtrlRef.current?.abort();
      const ctrl = new AbortController();
      gitOverviewCtrlRef.current = ctrl;
      setGitOverviewLoading(true);
      setGitOverviewError(null);
      try {
        const res = await daemonApi.fetchMissionGitOverview(mission.id, targetScope, {
          commits: 20,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        gitOverviewCacheRef.current.set(wsKey, { data: res, fetchedAt: Date.now() });
        setGitOverview(res);
        setGitOverviewLoading(false);
      } catch (err) {
        if (ctrl.signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (!cached || force) {
          setGitOverviewError(msg);
        }
        setGitOverviewLoading(false);
      }
    },
    [liveMode, mission.id],
  );

  const openGitFileDiff = useCallback(
    async (targetScope: MissionFileScope, target: GitSelectedDiffTarget) => {
      if (!targetScope.startsWith('node:')) return;
      setSelectedDiffTarget(target);
      setDiffError(null);

      if (!liveMode) {
        const nid = targetScope.slice(5);
        const node = missionRef.current.nodes.find((n) => n.id === nid) ?? null;
        setDiffData(buildDemoGitDiff(node, target));
        setDiffLoading(false);
        return;
      }

      gitDiffCtrlRef.current?.abort();
      const ctrl = new AbortController();
      gitDiffCtrlRef.current = ctrl;
      setDiffLoading(true);
      try {
        const res = await daemonApi.fetchMissionGitDiff(mission.id, targetScope, {
          mode: target.mode,
          path: target.path,
          sha: target.sha,
          baseBranch: target.baseBranch,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        setDiffData(res);
        setDiffLoading(false);
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setDiffData(null);
        setDiffError(err instanceof Error ? err.message : String(err));
        setDiffLoading(false);
      }
    },
    [liveMode, mission.id],
  );

  const openGitCommit = useCallback(
    async (targetScope: MissionFileScope, sha: string) => {
      if (!targetScope.startsWith('node:')) return;
      setSelectedCommitSha(sha);
      setCommitDetailError(null);

      if (!liveMode) {
        const nid = targetScope.slice(5);
        const node = missionRef.current.nodes.find((n) => n.id === nid) ?? null;
        const demoOverview = buildDemoGitOverview(node);
        const c = demoOverview.commits.find((item) => item.sha === sha) ?? demoOverview.commits[0];
        const detail: GitCommitDetail = {
          sha: c?.sha ?? sha,
          shortSha: c?.shortSha ?? sha.slice(0, 7),
          subject: c?.subject ?? 'chore: demo commit',
          body: '',
          author: c?.author ?? 'demo',
          timestampMs: c?.timestampMs ?? Date.now(),
          files:
            demoOverview.workingFiles.length > 0
              ? demoOverview.workingFiles
              : [{ path: 'README.md', status: 'modified', additions: 4, deletions: 1 }],
        };
        setCommitDetail(detail);
        setCommitDetailLoading(false);
        const first = detail.files[0];
        if (first) {
          void openGitFileDiff(targetScope, { mode: 'commit', path: first.path, sha: detail.sha });
        }
        return;
      }

      const cacheKey = `${mission.id}::${targetScope}::${sha}`;
      const hit = gitCommitCacheRef.current.get(cacheKey);
      if (hit) {
        setCommitDetail(hit);
        setCommitDetailLoading(false);
        const first = hit.files[0];
        if (first) {
          void openGitFileDiff(targetScope, { mode: 'commit', path: first.path, sha: hit.sha });
        }
        return;
      }

      gitCommitCtrlRef.current?.abort();
      const ctrl = new AbortController();
      gitCommitCtrlRef.current = ctrl;
      setCommitDetail(null);
      setCommitDetailLoading(true);
      try {
        const detail = await daemonApi.fetchMissionGitCommit(mission.id, targetScope, sha, {
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        gitCommitCacheRef.current.set(cacheKey, detail);
        setCommitDetail(detail);
        setCommitDetailLoading(false);
        const first = detail.files[0];
        if (first) {
          void openGitFileDiff(targetScope, { mode: 'commit', path: first.path, sha: detail.sha });
        } else {
          setSelectedDiffTarget(null);
          setDiffData(null);
        }
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setCommitDetail(null);
        setCommitDetailError(err instanceof Error ? err.message : String(err));
        setCommitDetailLoading(false);
      }
    },
    [liveMode, mission.id, openGitFileDiff],
  );

  // Load root + all currently expanded directories whenever scope or showHidden changes (P1-3)
  useEffect(() => {
    const dirs = Array.from(expandedDirsRef.current);
    if (!dirs.includes('')) dirs.unshift('');
    for (const d of dirs) {
      void fetchDirectory(scope, d, showHidden, false);
    }
  }, [scope, showHidden, fetchDirectory]);

  // Keep lightweight Git overview synced for node scopes (powers both Git mode & passive tree badges)
  useEffect(() => {
    if (!scope.startsWith('node:')) {
      setGitOverview(null);
      setGitOverviewError(null);
      setGitOverviewLoading(false);
      return;
    }
    void fetchGitOverview(scope, viewMode === 'git');
  }, [scope, viewMode, fetchGitOverview]);

  // Auto-select the first uncommitted file (or first commit) when entering Git mode with nothing selected
  useEffect(() => {
    if (viewMode !== 'git' || !scope.startsWith('node:') || !gitOverview?.isGit) return;
    if (selectedDiffTarget) return;
    if (gitSubView === 'working') {
      const firstFile = gitOverview.workingFiles[0];
      if (firstFile) {
        void openGitFileDiff(scope, { mode: 'working', path: firstFile.path });
      }
    } else if (gitSubView === 'branch' && gitOverview.branchComparison) {
      const firstFile = gitOverview.branchComparison.files[0];
      if (firstFile) {
        void openGitFileDiff(scope, {
          mode: 'branch',
          path: firstFile.path,
          baseBranch: gitOverview.branchComparison.baseBranch,
        });
      }
    }
  }, [viewMode, scope, gitOverview, gitSubView, selectedDiffTarget, openGitFileDiff]);

  // Handle external jumps (Node header "Files" button, shared/ button, Git jump, or terminal Cmd+Click path) (P1-2)
  useEffect(() => {
    if (!jumpTarget || jumpTarget.nonce === lastJumpNonceRef.current) return;
    if (jumpTarget.missionId !== mission.id) return;
    lastJumpNonceRef.current = jumpTarget.nonce;
    onConsumeJumpTarget?.(jumpTarget.nonce);

    const targetScope = jumpTarget.scope;
    const isScopeValid =
      targetScope === 'shared' ||
      (targetScope.startsWith('node:') &&
        missionRef.current.nodes.some((n) => n.id === targetScope.slice(5)));
    if (!isScopeValid) return;

    const targetMode: FilesViewMode =
      targetScope === 'shared' ? 'browse' : jumpTarget.mode ?? 'browse';

    const scopeChanged = targetScope !== scope;
    const rootLink = targetMode === 'browse' && jumpTarget.path === '' && !jumpTarget.externalPath;
    if (scopeChanged || rootLink) {
      cancelAllInFlight();
      setScope(targetScope);
      if (targetScope.startsWith('node:')) {
        setLastNodeScope(targetScope);
      }
      setSelectedFilePath(null);
      setSelectedFileIsExternal(false);
      setFileData(null);
      setDraftContent(null);
      setSaveState('idle');
      setSaveError(null);
      setPendingDirtyAction(null);
      setFileError(null);
      setFileLoading(false);
      setGitOverview(null);
      setGitOverviewError(null);
      resetGitSelection();
    }

    setViewMode(targetMode);
    if (targetMode === 'git') {
      setGitSubView('working');
      resetGitSelection();
      void fetchGitOverview(targetScope, true);
      if (jumpTarget.path) {
        void openGitFileDiff(targetScope, { mode: 'working', path: jumpTarget.path });
      }
      return;
    }

    if (jumpTarget.externalPath) {
      if (compact && filesContainerWidthRef.current > 0 && filesContainerWidthRef.current < 620) {
        setTreeCollapsed(true);
      }
      // Prioritize file content fetch ahead of tree directory listing
      void openFile(targetScope, '', {
        externalPath: jumpTarget.externalPath,
        line: jumpTarget.line,
        anchor: jumpTarget.anchor,
        forceSource: Boolean(jumpTarget.line),
      });
      if (scopeChanged) {
        setExpandedDirs(new Set(['']));
        if (jumpDirTimerRef.current !== null) window.clearTimeout(jumpDirTimerRef.current);
        jumpDirTimerRef.current = window.setTimeout(() => {
          jumpDirTimerRef.current = null;
          void fetchDirectory(targetScope, '', showHidden, false);
        }, 15);
      }
    } else if (jumpTarget.path) {
      if (compact && filesContainerWidthRef.current > 0 && filesContainerWidthRef.current < 620) {
        setTreeCollapsed(true);
      }
      const ancestors = getAncestorDirPaths(jumpTarget.path);
      const needsHidden = jumpTarget.path
        .split('/')
        .some((seg) => seg.startsWith('.') && seg.length > 1);
      const effectiveHidden = needsHidden ? true : showHidden;
      if (needsHidden && !showHidden) {
        setShowHidden(true);
      }
      // Dispatch target file read first so it claims the first socket before ancestor listings
      void openFile(targetScope, jumpTarget.path, {
        line: jumpTarget.line,
        anchor: jumpTarget.anchor,
        forceSource: Boolean(jumpTarget.line),
        fallbackSharedPath: jumpTarget.fallbackSharedPath,
      });
      setExpandedDirs((prev) => {
        const next = scopeChanged ? new Set<string>() : new Set(prev);
        for (const a of ancestors) next.add(a);
        return next;
      });
      if (jumpDirTimerRef.current !== null) window.clearTimeout(jumpDirTimerRef.current);
      jumpDirTimerRef.current = window.setTimeout(() => {
        jumpDirTimerRef.current = null;
        for (const a of ancestors) {
          void fetchDirectory(targetScope, a, effectiveHidden, false);
        }
      }, 15);
    } else if (scopeChanged || rootLink) {
      setTreeCollapsed(false);
      setTreeFilter('');
      setExpandedDirs(new Set(['']));
      void fetchDirectory(targetScope, '', showHidden, false);
    }
  }, [
    jumpTarget,
    mission.id,
    scope,
    showHidden,
    cancelAllInFlight,
    fetchDirectory,
    fetchGitOverview,
    openFile,
    openGitFileDiff,
    onConsumeJumpTarget,
    resetGitSelection,
  ]);

  const handleSwitchScope = (nextScope: MissionFileScope, nextMode?: FilesViewMode) => {
    setScopeMenuOpen(false);
    if (nextScope === scope && (!nextMode || nextMode === viewMode)) return;
    if (nextScope === scope && nextMode) {
      setViewMode(nextMode);
      return;
    }
    if (isDirtyRef.current) {
      runWithDirtyGuardRef.current(() => resetScopeSelection(nextScope, nextMode));
      return;
    }
    resetScopeSelection(nextScope, nextMode);
  };

  const handleOpenFileFromGit = useCallback(
    (relPath: string) => {
      if (!scope.startsWith('node:')) return;
      setViewMode('browse');
      const ancestors = getAncestorDirPaths(relPath);
      const needsHidden = relPath.split('/').some((seg) => seg.startsWith('.') && seg.length > 1);
      const effectiveHidden = needsHidden ? true : showHidden;
      if (needsHidden && !showHidden) setShowHidden(true);
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        for (const a of ancestors) next.add(a);
        return next;
      });
      void openFile(scope, relPath);
      for (const a of ancestors) {
        void fetchDirectory(scope, a, effectiveHidden, false);
      }
    },
    [fetchDirectory, openFile, scope, showHidden],
  );

  const handleToggleDir = (dirPath: string) => {
    const isOpen = expandedDirs.has(dirPath);
    if (isOpen) {
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        next.delete(dirPath);
        return next;
      });
    } else {
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        next.add(dirPath);
        return next;
      });
      void fetchDirectory(scope, dirPath, showHidden, false);
    }
  };

  const handleRefreshAll = (options?: { skipActiveIfDirty?: boolean }) => {
    if (viewMode === 'git' && scope.startsWith('node:')) {
      void fetchGitOverview(scope, true);
      if (selectedDiffTarget) {
        void openGitFileDiff(scope, selectedDiffTarget);
      }
      return;
    }
    const doRefresh = () => {
      const dirsToRefresh = Array.from(expandedDirs);
      if (!dirsToRefresh.includes('')) dirsToRefresh.unshift('');
      for (const d of dirsToRefresh) {
        void fetchDirectory(scope, d, showHidden, true);
      }
      if (scope.startsWith('node:')) {
        void fetchGitOverview(scope, true);
      }
      if (selectedFilePath && !(options?.skipActiveIfDirty && isDirtyRef.current)) {
        void openFile(scope, selectedFileIsExternal ? '' : selectedFilePath, {
          externalPath: selectedFileIsExternal ? selectedFilePath : undefined,
          line: highlightLine ?? undefined,
          anchor: targetAnchor ?? undefined,
          forceSource: mdViewMode === 'source',
          force: true,
        });
      }
    };
    if (!options?.skipActiveIfDirty && isDirtyRef.current) {
      runWithDirtyGuardRef.current(doRefresh);
      return;
    }
    doRefresh();
  };

  // App keeps Files mounted while another tab is visible. Flush pending auto-save on leave,
  // and refresh on return without polling the remote machine or wiping unsaved edits.
  const hiddenTab = useRef<{ missionId: string; since: number } | null>(null);
  useEffect(() => {
    const previous = hiddenTab.current;
    hiddenTab.current = active ? null : { missionId: mission.id, since: Date.now() };
    if (!active && previous === null) {
      flushSaveOnBlurRef.current();
    }
    if (
      active && liveMode && !jumpTarget &&
      previous?.missionId === mission.id &&
      Date.now() - previous.since >= FILE_REVALIDATE_MS
    ) {
      handleRefreshAll({ skipActiveIfDirty: true });
    }
    // Read the current selection only on a visibility transition.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, mission.id]);

  const handleCopyText = (flag: 'path' | 'content' | 'cmd', text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedFlag(flag);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopiedFlag((cur) => (cur === flag ? null : cur));
    }, 1500);
  };

  const handleNavigateRelativeFile = useCallback(
    (relPath: string, anchor?: string) => {
      const go = () => {
        const ancestors = getAncestorDirPaths(relPath);
        const needsHidden = relPath.split('/').some((seg) => seg.startsWith('.') && seg.length > 1);
        const effectiveHidden = needsHidden ? true : showHidden;
        if (needsHidden && !showHidden) setShowHidden(true);
        void openFile(scope, relPath, { anchor });
        setExpandedDirs((prev) => {
          const next = new Set(prev);
          for (const a of ancestors) next.add(a);
          return next;
        });
        for (const a of ancestors) {
          void fetchDirectory(scope, a, effectiveHidden, false);
        }
      };
      if (isDirtyRef.current) {
        runWithDirtyGuardRef.current(go);
        return;
      }
      go();
    },
    [fetchDirectory, openFile, scope, showHidden],
  );

  const handleNavigateExternalFile = useCallback(
    (absPath: string, anchor?: string) => {
      const go = () => void openFile(scope, '', { externalPath: absPath, anchor });
      if (isDirtyRef.current) {
        runWithDirtyGuardRef.current(go);
        return;
      }
      go();
    },
    [openFile, scope],
  );

  // Track root width in compact split mode so the directory tree never cramps the viewer.
  useEffect(() => {
    if (!compact) return;
    const el = filesRootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    setFilesContainerWidth(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setFilesContainerWidth(entry.contentRect.width);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [compact]);

  useEffect(() => {
    if (!onStateChange) return;
    onStateChange({
      scope,
      mode: viewMode,
      ...(selectedFilePath
        ? selectedFileIsExternal
          ? { externalPath: selectedFilePath }
          : { path: selectedFilePath }
        : {}),
    });
  }, [onStateChange, scope, viewMode, selectedFilePath, selectedFileIsExternal]);

  // Auto-follow the active left-pane node when browsing a node root with no file pinned yet.
  useEffect(() => {
    if (!compact || !active || !followNode || jumpTarget) return;
    const targetScope: MissionFileScope = `node:${followNode.id}`;
    if (scope === targetScope) return;
    if (scope.startsWith('node:') && !selectedFilePath && !selectedDiffTarget) {
      resetScopeSelection(targetScope);
    }
    // Only react when the active left-pane node changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact, active, followNode?.id]);

  // Drag handle to resize tree width (with full-screen shield so iframes never steal pointer events)
  const startTreeResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = treeWidth;
    const minW = compact ? 150 : 200;
    const maxW = compact ? 340 : 440;
    setResizingTree(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(minW, Math.min(maxW, startW + (ev.clientX - startX)));
      setTreeWidth(next);
    };
    const onUp = () => {
      setResizingTree(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const rootKey = cacheKeyFor(scope, '', showHidden);
  const rootRecord = dirCache[rootKey];
  const rootEntries = rootRecord?.data?.entries ?? [];
  const rootDisplayPath =
    rootRecord?.data?.rootPath ||
    (scope === 'shared'
      ? `shared/`
      : activeScopeNode?.workspace.effectivePath ?? activeScopeNode?.workspace.path ?? '');
  const activeMachine =
    rootRecord?.data?.machine ||
    (scope === 'shared' ? 'local' : activeScopeNode?.hc.machine ?? 'local');

  const normalizedFilter = treeFilter.trim().toLowerCase();

  // Recursive tree node renderer with explicit depth & visited guard (LESSONS_LEARNED.md §1.2)
  const renderDirectoryEntries = (
    dirPath: string,
    depth: number,
    visitedDirs: Set<string>,
  ): React.ReactNode => {
    if (depth > 24) return null;
    const key = cacheKeyFor(scope, dirPath, showHidden);
    const rec = dirCache[key];

    if (rec?.loading && !rec.data) {
      return (
        <div
          style={{ paddingLeft: `${depth * 14 + 22}px` }}
          className="py-1.5 text-[11.5px] text-muted"
        >
          {tr('加载中…')}
        </div>
      );
    }

    if (rec?.error) {
      return (
        <div
          style={{ paddingLeft: `${depth * 14 + 14}px` }}
          className="my-1 mr-2 rounded-lg border border-rose-500/25 bg-rose-500/8 px-2.5 py-2 text-[11.5px] text-rose-700 dark:text-rose-300"
        >
          <div className="font-medium">
            {rec.error.kind === 'machine_offline'
              ? tr('远端执行机离线')
              : rec.error.kind === 'permission_denied'
                ? tr('无权限访问目录')
                : tr('读取目录失败')}
          </div>
          <div className="mt-0.5 text-[11px] opacity-85 break-words">{rec.error.message}</div>
          <button
            type="button"
            onClick={() => void fetchDirectory(scope, dirPath, showHidden, true)}
            className="mt-1.5 inline-flex items-center gap-1 rounded bg-surface px-2 py-0.5 text-[11px] text-primary border border-hairline hover:bg-elevated cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" />
            {tr('重试')}
          </button>
        </div>
      );
    }

    const entries = rec?.data?.entries ?? [];
    if (entries.length === 0 && dirPath === '') {
      return (
        <div className="px-3 py-6 text-center text-[12px] text-muted">
          {tr('该目录为空')}{!showHidden ? tr('（可开启隐藏文件查看点文件）') : ''}
        </div>
      );
    }

    const filteredEntries = normalizedFilter
      ? entries.filter((ent) => {
          if (ent.name.toLowerCase().includes(normalizedFilter)) return true;
          if (ent.path.toLowerCase().includes(normalizedFilter)) return true;
          // Keep expanded parent directories visible while filtering
          if (isDirLikeEntry(ent) && expandedDirs.has(ent.path)) return true;
          return false;
        })
      : entries;

    return (
      <>
        {filteredEntries.map((entry) => {
          const isDir = isDirLikeEntry(entry);
          const isExpanded = isDir && expandedDirs.has(entry.path);
          const isSelected = !isDir && selectedFilePath === entry.path;
          const isBlockedSymlink =
            entry.type === 'symlink' &&
            (entry.symlinkTargetKind === 'outside_root' || entry.symlinkTargetKind === 'broken');
          const nextVisited = new Set(visitedDirs);
          const cycleDetected = isDir && nextVisited.has(entry.path);
          if (isDir) nextVisited.add(entry.path);

          const isScopeRemoteForTree = isRemoteFileContext(activeMachine, effectiveRemoteServer);
          const treeDownloadTarget: DownloadTarget | undefined =
            liveMode &&
            isScopeRemoteForTree &&
            !isDir &&
            !isBlockedSymlink &&
            entry.readable &&
            !isSensitiveFilename(entry.path)
              ? {
                  scope,
                  path: entry.path,
                  name: entry.name,
                  size: entry.size,
                  machine: activeMachine,
                }
              : undefined;

          return (
            <React.Fragment key={entry.path}>
              <button
                ref={isDir && directoryToReveal.current === entry.path ? (button) => {
                  if (!button) return;
                  button.scrollIntoView({ block: 'nearest' });
                  directoryToReveal.current = null;
                } : undefined}
                type="button"
                onContextMenu={(event) => {
                  if (!liveMode || isDir || isBlockedSymlink || !entry.readable) return;
                  const openImage = IMAGE_EXT_RE.test(entry.name)
                    ? () => daemonApi.fetchMissionFileImageBlob(mission.id, scope, entry.path)
                    : undefined;
                  if (!openImage && !treeDownloadTarget) return;
                  showFileContextMenu(event, { openImage, download: treeDownloadTarget });
                }}
                onClick={() => {
                  if (isBlockedSymlink) {
                    setSelectedFilePath(entry.path);
                    setSelectedFileIsExternal(false);
                    setFileData(null);
                    setFileLoading(false);
                    setFileError({
                      kind:
                        entry.symlinkTargetKind === 'outside_root'
                          ? 'symlink_outside_root'
                          : 'broken_symlink',
                      message:
                        entry.symlinkTargetKind === 'outside_root'
                          ? tr('软链 "{0}" 指向当前根目录之外，出于只读沙箱安全限制已拒绝访问。', entry.path)
                          : tr('软链 "{0}" 指向的目标已不存在。', entry.path),
                    });
                    return;
                  }
                  if (isDir) {
                    handleToggleDir(entry.path);
                  } else {
                    const openTarget = () => {
                      if (compact && filesContainerWidthRef.current > 0 && filesContainerWidthRef.current < 620) {
                        setTreeCollapsed(true);
                      }
                      void openFile(scope, entry.path, { force: isSelected });
                    };
                    if (isSelected && isDirtyRef.current) {
                      return;
                    }
                    if (isDirtyRef.current) {
                      runWithDirtyGuardRef.current(openTarget);
                      return;
                    }
                    openTarget();
                  }
                }}
                style={{ paddingLeft: `${depth * 14 + 8}px` }}
                title={entry.path}
                className={`group flex w-full items-center gap-1.5 rounded-md pr-2 py-1 text-left text-[12.5px] transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-accent-soft text-primary font-medium'
                    : isBlockedSymlink || !entry.readable
                      ? 'text-muted hover:bg-elevated/50'
                      : 'text-secondary hover:bg-elevated/70 hover:text-primary'
                }`}
              >
                <span className="flex h-4 w-4 shrink-0 items-center justify-center text-muted">
                  {isDir ? (
                    isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )
                  ) : null}
                </span>

                <span className="shrink-0">
                  {isBlockedSymlink ? (
                    <Lock className="h-3.5 w-3.5 text-muted" />
                  ) : isDir ? (
                    isExpanded ? (
                      <FolderOpen className="h-3.5 w-3.5 text-amber-500/90" />
                    ) : (
                      <Folder className="h-3.5 w-3.5 text-amber-500/80" />
                    )
                  ) : MARKDOWN_EXT_RE.test(entry.name) ? (
                    <FileText className="h-3.5 w-3.5 text-sky-500" />
                  ) : IMAGE_EXT_RE.test(entry.name) ? (
                    <FileImage className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <FileCode2 className="h-3.5 w-3.5 text-muted" />
                  )}
                </span>

                <span className="min-w-0 flex-1 truncate">{entry.name}</span>

                {isSelected && isDirty && (
                  <span
                    title={tr('有未保存修改')}
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                  />
                )}

                {entry.type === 'symlink' && (
                  <span
                    title={
                      entry.symlinkTargetKind === 'outside_root'
                        ? tr('外部软链（禁止越界访问）')
                        : entry.symlinkTargetKind === 'broken'
                          ? tr('失效软链')
                          : tr('软链')
                    }
                    className="inline-flex items-center gap-0.5 rounded bg-elevated px-1 py-0.2 text-[10px] text-muted shrink-0"
                  >
                    <Link2 className="h-2.5 w-2.5" />
                    {entry.symlinkTargetKind === 'outside_root'
                      ? tr('外部')
                      : entry.symlinkTargetKind === 'broken'
                        ? tr('失效')
                        : ''}
                  </span>
                )}

                {!isDir && !isBlockedSymlink && (() => {
                  const gitSt = scope.startsWith('node:')
                    ? workingStatusByPath.get(entry.path)
                    : undefined;
                  if (gitSt) {
                    const meta = gitStatusBadgeMeta(gitSt.status);
                    return (
                      <span
                        title={`Git ${meta.label} (+${gitSt.additions} -${gitSt.deletions})`}
                        className={`rounded px-1 py-0.2 font-mono-code text-[9.5px] font-semibold leading-tight shrink-0 ${meta.cls}`}
                      >
                        {meta.short}
                      </span>
                    );
                  }
                  if (entry.size > 0) {
                    return (
                      <span className="hidden group-hover:inline font-mono-code text-[10px] text-muted shrink-0">
                        {formatByteSize(entry.size)}
                      </span>
                    );
                  }
                  return null;
                })()}
              </button>

              {isDir && isExpanded && !cycleDetected &&
                renderDirectoryEntries(entry.path, depth + 1, nextVisited)}
            </React.Fragment>
          );
        })}

        {rec?.data?.truncated && (
          <div
            style={{ paddingLeft: `${depth * 14 + 26}px` }}
            className="py-1 pr-2 text-[11px] text-amber-700 dark:text-amber-300"
          >
            {tr('仅显示前')} {entries.length} / {rec.data.totalCount} {tr('项')}
          </div>
        )}
      </>
    );
  };

  const quickStartFiles = useMemo(() => {
    const preferred = ['README.md', 'readme.md', 'AGENTS.md', 'GLOSSARY.md'];
    const found: MissionFileEntry[] = [];
    for (const p of preferred) {
      const hit = rootEntries.find((e) => !isDirLikeEntry(e) && e.name === p);
      if (hit) found.push(hit);
    }
    return found.slice(0, 3);
  }, [rootEntries]);

  const isSensitiveLocked =
    Boolean(fileData && fileData.status === 'ok') &&
    Boolean(
      (selectedFilePath && isSensitiveFilename(selectedFilePath)) ||
        (fileData?.absPath && isSensitiveFilename(fileData.absPath)),
    ) &&
    revealedSensitivePath !== selectedFilePath;

  const isHtmlFile = Boolean(fileData && HTML_EXT_RE.test(fileData.name));
  const canEditActiveFile = Boolean(
    liveMode &&
      fileData &&
      fileData.status === 'ok' &&
      !fileData.isExternal &&
      !selectedFileIsExternal &&
      !isSensitiveLocked,
  );
  const effectiveContent = draftContent ?? fileData?.content ?? '';
  const isDirty = Boolean(
    canEditActiveFile &&
      draftContent !== null &&
      fileData &&
      draftContent !== (fileData.content ?? ''),
  );
  isDirtyRef.current = isDirty;

  const editorLanguage = useMemo(
    () => resolveEditorLanguage(fileData?.name, fileData?.language),
    [fileData?.name, fileData?.language],
  );

  const editorDocKey = fileData
    ? `${mission.id}::${scope}::${fileData.isExternal ? 'ext' : 'rel'}::${fileData.isExternal ? fileData.absPath : fileData.path}`
    : '';

  const isCodeEditorVisible = Boolean(
    fileData &&
      fileData.status === 'ok' &&
      !isSensitiveLocked &&
      (!fileData.isMarkdown || mdViewMode === 'source') &&
      (!isHtmlFile || htmlViewMode === 'source'),
  );

  const handleDraftChange = useCallback(
    (nextValue: string) => {
      setDraftContent(nextValue);
      setSaveError(null);
      setPendingDirtyAction(null);
      if (saveState === 'saved') {
        setSaveState('idle');
      }
    },
    [saveState],
  );

  const handleDiscardDraft = useCallback(() => {
    setDraftContent(null);
    setSaveError(null);
    setSaveState('idle');
    setPendingDirtyAction(null);
  }, []);

  const handleSaveFile = useCallback(
    async (options?: { force?: boolean }): Promise<boolean> => {
      if (!canEditActiveFile || !fileData || !selectedFilePath) return false;
      const contentToSave = draftContent ?? fileData.content ?? '';
      if (!options?.force && contentToSave === (fileData.content ?? '')) {
        return true;
      }

      saveControllerRef.current?.abort();
      const ctrl = new AbortController();
      saveControllerRef.current = ctrl;
      setSaveState('saving');
      setSaveError(null);

      try {
        const saved = await daemonApi.writeMissionFile(
          mission.id,
          scope,
          fileData.path,
          contentToSave,
          {
            expectedMtimeMs: fileData.mtimeMs > 0 ? fileData.mtimeMs : undefined,
            force: options?.force,
            signal: ctrl.signal,
          },
        );
        if (ctrl.signal.aborted) return false;

        const updatedFile: MissionFileReadResponse = {
          ...fileData,
          content: contentToSave,
          size: saved.size,
          mtimeMs: saved.mtimeMs,
          lineCount: saved.lineCount,
        };
        const fileCacheKey = `${mission.id}::${scope}::rel::${fileData.path}`;
        setCachedFileEntry(fileCacheKey, {
          data: updatedFile,
          etag: saved.etag,
          fetchedAt: Date.now(),
        });
        setFileData(updatedFile);
        setDraftContent((cur) => (cur === contentToSave ? null : cur));
        setSaveError(null);
        setSaveState('saved');

        if (savedTimerRef.current !== null) {
          window.clearTimeout(savedTimerRef.current);
        }
        savedTimerRef.current = window.setTimeout(() => {
          savedTimerRef.current = null;
          setSaveState((cur) => (cur === 'saved' ? 'idle' : cur));
        }, 1800);

        if (scope.startsWith('node:')) {
          void fetchGitOverview(scope, true);
        }
        return true;
      } catch (err) {
        if (ctrl.signal.aborted) return false;
        const kind = extractErrorKind(err);
        const message = err instanceof Error ? err.message : String(err);
        const typedErr = err as { mtimeMs?: number; size?: number };
        setSaveState('idle');
        setSaveError({
          kind,
          message,
          diskMtimeMs: typeof typedErr.mtimeMs === 'number' ? typedErr.mtimeMs : undefined,
          diskSize: typeof typedErr.size === 'number' ? typedErr.size : undefined,
        });
        return false;
      }
    },
    [
      canEditActiveFile,
      draftContent,
      fetchGitOverview,
      fileData,
      mission.id,
      scope,
      selectedFilePath,
      setCachedFileEntry,
    ],
  );

  const handleToggleAutoSave = useCallback(() => {
    setAutoSave((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(AUTO_SAVE_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage errors in private browsing
      }
      return next;
    });
  }, []);

  runWithDirtyGuardRef.current = (action: () => void) => {
    if (!isDirtyRef.current) {
      action();
      return;
    }
    if (autoSaveRef.current && !saveErrorRef.current) {
      void handleSaveFile().then((ok) => {
        if (ok) {
          action();
        } else {
          setPendingDirtyAction(() => action);
        }
      });
      return;
    }
    setPendingDirtyAction(() => action);
  };

  flushSaveOnBlurRef.current = () => {
    if (autoSaveRef.current && isDirtyRef.current && !saveErrorRef.current && !isComposing) {
      void handleSaveFile();
    }
  };

  // Debounced auto-save when enabled: waits for a brief typing pause, respects IME composition,
  // and pauses automatically on conflict or write error so external edits are never clobbered.
  useEffect(() => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (
      !autoSave ||
      !isDirty ||
      !canEditActiveFile ||
      isComposing ||
      saveState === 'saving' ||
      saveError !== null ||
      pendingDirtyAction !== null
    ) {
      return;
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      void handleSaveFile();
    }, AUTO_SAVE_DELAY_MS);
    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [
    autoSave,
    isDirty,
    draftContent,
    canEditActiveFile,
    isComposing,
    saveState,
    saveError,
    pendingDirtyAction,
    handleSaveFile,
  ]);

  // Intercept Cmd/Ctrl+S while FilesTab is active so saving works seamlessly even from Markdown preview or toolbar
  useEffect(() => {
    if (!active || viewMode === 'git' || !canEditActiveFile) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveFile();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [active, viewMode, canEditActiveFile, handleSaveFile]);

  // Warn before closing tab/window with unsaved edits
  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  const isDrawing = liveMode && fileData && EXCALIDRAW_EXT_RE.test(fileData.name);
  const canOpenDrawing = isDrawing && !isSensitiveLocked && fileData.size <= MAX_DOCUMENT_BYTES &&
    (fileData.status === 'ok' || fileData.status === 'too_large');
  const isFileRemote = isRemoteFileContext(fileData?.machine ?? activeMachine, effectiveRemoteServer);
  const selectedMaxDownloadBytes = maxDownloadBytesForMachine(fileData?.machine ?? activeMachine);
  const selectedDownloadTarget: DownloadTarget | null =
    liveMode && fileData && isFileRemote && !isSensitiveLocked
      ? {
          scope,
          path: fileData.isExternal ? '' : fileData.path,
          externalPath: fileData.isExternal ? fileData.absPath : undefined,
          name: fileData.name,
          size: fileData.size,
          machine: fileData.machine,
        }
      : null;
  const selectedDownloadKey = selectedDownloadTarget
    ? `${selectedDownloadTarget.scope}:${selectedDownloadTarget.externalPath ?? selectedDownloadTarget.path}`
    : null;
  const canDownloadSelectedFile = Boolean(
    selectedDownloadTarget && fileData && fileData.size <= selectedMaxDownloadBytes,
  );
  const isGitMode = viewMode === 'git' && scope.startsWith('node:');
  const [showDownloadTip, dismissDownloadTip] = useFirstHint(
    'download',
    active && !isGitMode && canDownloadSelectedFile && !canOpenDrawing && !downloadingKey && !downloadProgress,
  );
  const isDownloadingSelectedFile = Boolean(
    selectedDownloadKey && downloadingKey === selectedDownloadKey,
  );
  const htmlFileKey = fileData
    ? `${mission.id}:${scope}:${fileData.isExternal ? 'ext' : 'rel'}:${fileData.isExternal ? fileData.absPath : fileData.path}`
    : '';
  const activeRawHtml = rawHtmlState?.file === fileData ? rawHtmlState : null;
  const effectiveHtmlContent =
    isHtmlFile && fileData?.status === 'ok'
      ? effectiveContent
      : isHtmlFile && fileData?.status === 'too_large'
        ? (activeRawHtml?.html ?? null)
        : null;

  const flashBrowserNotice = useCallback((msg: string, options?: { savedPath?: string }) => {
    setBrowserNotice({ message: msg, savedPath: options?.savedPath });
    if (browserNoticeTimerRef.current !== null) {
      window.clearTimeout(browserNoticeTimerRef.current);
    }
    const ttlMs = options?.savedPath ? 8000 : 3200;
    browserNoticeTimerRef.current = window.setTimeout(() => {
      browserNoticeTimerRef.current = null;
      setBrowserNotice(null);
    }, ttlMs);
  }, []);

  const handleCancelDownload = useCallback(() => {
    downloadControllerRef.current?.abort();
    downloadControllerRef.current = null;
    if (downloadTokenRef.current) {
      const token = downloadTokenRef.current;
      downloadTokenRef.current = null;
      void invokeWriteDownloadChunk(token, new Uint8Array(0), 2).catch(() => {});
    }
    setDownloadProgress(null);
    flashBrowserNotice(tr('已取消下载'));
  }, [flashBrowserNotice]);

  const handleDownloadFile = useCallback(
    async (target: DownloadTarget) => {
      if (!liveMode || downloadProgress !== null) return;
      const maxBytes = maxDownloadBytesForMachine(target.machine ?? activeMachine);
      if (typeof target.size === 'number' && target.size > maxBytes) {
        flashBrowserNotice(
          tr('文件超过下载上限（{0}），请使用 scp 复制到本机', formatByteSize(maxBytes)),
        );
        return;
      }

      rememberHint('download');
      const key = `${target.scope}:${target.externalPath ?? target.path}`;
      const expectedTotal = typeof target.size === 'number' && target.size > 0 ? target.size : 0;
      const inDesktop = isTauriDesktop();

      let desktopStreamToken: string | null = null;
      let desktopDestPath: string | undefined;
      let desktopLegacySave = false;
      let webWritable: FileSystemWritableLike | null = null;
      let webPickedName: string | undefined;

      // 1) Let user choose save location FIRST before transferring megabytes over SSH
      if (inDesktop) {
        setDownloadProgress({
          key,
          name: target.name,
          phase: 'picking',
          loaded: 0,
          total: expectedTotal,
          percent: null,
          speedBps: 0,
        });
        try {
          const picked = await invokePickDownloadDestination(target.name);
          if (picked.kind === 'cancelled') {
            setDownloadProgress(null);
            return;
          }
          if (picked.kind === 'selected') {
            desktopStreamToken = picked.token;
            desktopDestPath = picked.path;
            downloadTokenRef.current = picked.token;
          } else if (hasDesktopCapability('save_downloaded_file')) {
            desktopLegacySave = true;
          } else {
            // Old Muho Desktop binary: WKWebView ignores <a download>, so inform user immediately
            setDownloadProgress(null);
            flashBrowserNotice(
              tr('当前本机 Muho Desktop 版本暂不支持本机保存文件，请更新并重启本机 Muho Desktop 后再试'),
            );
            return;
          }
        } catch (err) {
          setDownloadProgress(null);
          flashBrowserNotice(
            tr('下载失败：{0}', err instanceof Error ? err.message : String(err)),
          );
          return;
        }
      } else if (typeof window !== 'undefined') {
        const picker = (window as Window & { showSaveFilePicker?: ShowSaveFilePickerFn })
          .showSaveFilePicker;
        if (typeof picker === 'function') {
          setDownloadProgress({
            key,
            name: target.name,
            phase: 'picking',
            loaded: 0,
            total: expectedTotal,
            percent: null,
            speedBps: 0,
          });
          try {
            const handle = await picker({ suggestedName: target.name });
            webPickedName = handle.name || target.name;
            webWritable = await handle.createWritable();
          } catch (err) {
            setDownloadProgress(null);
            if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') {
              return;
            }
            // Fall back to standard browser blob download if picker fails
            webWritable = null;
          }
        }
      }

      // 2) Stream download in 1 MiB Range chunks with real-time progress bar & cancel support
      const ctrl = new AbortController();
      downloadControllerRef.current = ctrl;
      setDownloadProgress({
        key,
        name: target.name,
        destPath: desktopDestPath,
        phase: 'downloading',
        loaded: 0,
        total: expectedTotal,
        percent: expectedTotal > 0 ? 0 : null,
        speedBps: 0,
      });

      const finalizedDesktop: { path: string | null } = { path: null };
      try {
        const result = await daemonApi.downloadMissionFile(
          mission.id,
          target.scope,
          target.path,
          {
            externalPath: target.externalPath,
            fallbackName: target.name,
            expectedSize: expectedTotal,
            machine: target.machine ?? activeMachine,
            signal: ctrl.signal,
            onProgress: (p) => {
              if (ctrl.signal.aborted) return;
              setDownloadProgress((cur) =>
                cur && cur.key === key
                  ? {
                      ...cur,
                      phase: 'downloading',
                      loaded: p.loaded,
                      total: p.total || cur.total,
                      percent: p.percent,
                      speedBps: p.speedBps,
                    }
                  : cur,
              );
            },
            onChunk: desktopStreamToken
              ? async (chunk, meta) => {
                  const token = desktopStreamToken;
                  if (!token) return;
                  const saved = await invokeWriteDownloadChunk(token, chunk, meta.done ? 1 : 0);
                  if (meta.done) {
                    downloadTokenRef.current = null;
                    desktopStreamToken = null;
                    finalizedDesktop.path = saved ?? desktopDestPath ?? null;
                  }
                }
              : webWritable
                ? async (chunk, meta) => {
                    if (!webWritable) return;
                    if (chunk.byteLength > 0) {
                      await webWritable.write(chunk);
                    }
                    if (meta.done) {
                      await webWritable.close();
                      webWritable = null;
                    }
                  }
                : undefined,
          },
        );
        if (ctrl.signal.aborted) return;

        if (finalizedDesktop.path) {
          const savedPath = finalizedDesktop.path;
          const savedName = savedPath.split(/[\\/]/).pop() || result.filename;
          flashBrowserNotice(tr('已保存到：{0}', savedName), {
            savedPath,
          });
          return;
        }

        if (webPickedName && !webWritable && !result.blob) {
          flashBrowserNotice(tr('已保存到：{0}', webPickedName));
          return;
        }

        if (inDesktop && desktopLegacySave && result.blob) {
          const buffer = await result.blob.arrayBuffer();
          if (ctrl.signal.aborted) return;
          const savedPath = await invokeSaveDownloadedFile(result.filename, buffer);
          if (savedPath) {
            const savedName = savedPath.split(/[\\/]/).pop() || result.filename;
            flashBrowserNotice(tr('已下载到本机下载文件夹：{0}', savedName), { savedPath });
            return;
          }
          flashBrowserNotice(
            tr('当前本机 Muho Desktop 版本暂不支持本机保存文件，请更新并重启本机 Muho Desktop 后再试'),
          );
          return;
        }

        if (result.blob) {
          const url = URL.createObjectURL(result.blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = result.filename;
          document.body.appendChild(link);
          link.click();
          link.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
          flashBrowserNotice(tr('已开始下载：{0}', result.filename));
        }
      } catch (err) {
        if (desktopStreamToken) {
          const token = desktopStreamToken;
          desktopStreamToken = null;
          downloadTokenRef.current = null;
          void invokeWriteDownloadChunk(token, new Uint8Array(0), 2).catch(() => {});
        }
        if (webWritable) {
          void webWritable.abort?.().catch(() => {});
          webWritable = null;
        }
        if (!ctrl.signal.aborted) {
          flashBrowserNotice(
            tr('下载失败：{0}', err instanceof Error ? err.message : String(err)),
          );
        }
      } finally {
        if (downloadControllerRef.current === ctrl) {
          downloadControllerRef.current = null;
        }
        setDownloadProgress((cur) => (cur?.key === key ? null : cur));
      }
    },
    [activeMachine, downloadProgress, flashBrowserNotice, liveMode, mission.id],
  );

  const openDrawing = async () => {
    if (!fileData || !canOpenDrawing || openingDrawing) return;
    const signal = fileControllerRef.current?.signal;
    setOpeningDrawing(true);
    try {
      const content = fileData.content ??
        await daemonApi.readMissionExcalidraw(mission.id, fileData, signal);
      if (signal?.aborted) return;
      const name = fileData.name.replace(EXCALIDRAW_EXT_RE, '.excalidraw');
      const path = await invokeSaveExcalidrawCopy(name, content);
      if (path) {
        const savedName = path.split(/[\\/]/).pop();
        try {
          await invokeLocalOpenPath({ target: path });
        } catch {
          flashBrowserNotice(tr('图纸已保存。请从下载文件夹将「{0}」拖入 Excalidraw', savedName));
          return;
        }
        flashBrowserNotice(tr('已保存到下载文件夹。若未自动打开，请将「{0}」拖入 Excalidraw', savedName));
        return;
      }
      const url = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      flashBrowserNotice(tr('下载完成后，请将图纸拖入 Excalidraw 打开'));
    } catch (err) {
      if (!signal?.aborted) {
        flashBrowserNotice(tr('打开图纸失败：{0}', err instanceof Error ? err.message : String(err)));
      }
    } finally {
      setOpeningDrawing(false);
    }
  };

  // Automatically fetch full HTML (up to 16 MiB) when a `too_large` (> 512 KiB) HTML file is selected
  useEffect(() => {
    htmlControllerRef.current?.abort();
    htmlControllerRef.current = null;
    if (
      !liveMode ||
      !fileData ||
      !HTML_EXT_RE.test(fileData.name) ||
      fileData.status !== 'too_large' ||
      fileData.size > MAX_DOCUMENT_BYTES
    ) {
      return;
    }
    const ctrl = new AbortController();
    htmlControllerRef.current = ctrl;
    setRawHtmlState({ file: fileData, loading: true, html: null, error: null });
    void daemonApi
      .readMissionFileRawHtml(
        mission.id,
        scope,
        fileData.isExternal ? '' : fileData.path,
        {
          signal: ctrl.signal,
          externalPath: fileData.isExternal ? fileData.absPath : undefined,
        },
      )
      .then((res) => {
        if (ctrl.signal.aborted) return;
        setRawHtmlState({ file: fileData, loading: false, html: res.html, error: null });
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setRawHtmlState({
          file: fileData,
          loading: false,
          html: null,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return () => {
      ctrl.abort();
    };
  }, [liveMode, mission.id, scope, fileData]);

  // Reset HTML mode to preview whenever switching to another HTML file
  useEffect(() => {
    if (fileData && HTML_EXT_RE.test(fileData.name)) {
      setHtmlViewMode('preview');
    }
  }, [htmlFileKey]);

  const handleOpenHtmlInBrowser = useCallback(async () => {
    if (!fileData || !HTML_EXT_RE.test(fileData.name) || openingInBrowser) return;
    setOpeningInBrowser(true);
    try {
      const notice = await openHtmlInBrowser(async () => {
        if (effectiveHtmlContent !== null) return { ...fileData, html: effectiveHtmlContent };
        if (!liveMode) throw new Error(tr('离线模式无法读取 HTML 内容'));
        const fetched = await daemonApi.readMissionFileRawHtml(
          mission.id,
          scope,
          fileData.isExternal ? '' : fileData.path,
          { externalPath: fileData.isExternal ? fileData.absPath : undefined },
        );
        setRawHtmlState((current) => current?.file === fileData
          ? { file: fileData, loading: false, html: fetched.html, error: null }
          : current);
        return fetched;
      }, fileData);
      flashBrowserNotice(notice);
    } catch (err) {
      flashBrowserNotice(
        tr('打开 HTML 失败：{0}', err instanceof Error ? err.message : String(err)),
      );
    } finally {
      setOpeningInBrowser(false);
    }
  }, [
    effectiveHtmlContent,
    fileData,
    flashBrowserNotice,
    liveMode,
    mission.id,
    openingInBrowser,
    scope,
  ]);

  const breadcrumbs = selectedFilePath ? selectedFilePath.split('/').filter(Boolean) : [];
  const activeWorkingCount = gitOverview?.workingFiles.length ?? 0;
  const activeFileGitStatus =
    !selectedFileIsExternal && scope.startsWith('node:') && selectedFilePath
      ? workingStatusByPath.get(selectedFilePath) ?? null
      : null;

  const fallbackNodeScope = useMemo<MissionFileScope | null>(() => {
    if (lastNodeScope && mission.nodes.some((n) => `node:${n.id}` === lastNodeScope)) {
      return lastNodeScope;
    }
    const preferred = mission.nodes.find((n) => n.id === selectedNodeId) ?? mission.nodes[0];
    return preferred ? `node:${preferred.id}` : null;
  }, [lastNodeScope, mission.nodes, selectedNodeId]);

  const gitTargetNodes = activeRepoGroup?.nodes ?? (activeScopeNode ? [activeScopeNode] : []);
  const isOverlayTree = Boolean(compact && filesContainerWidth > 0 && filesContainerWidth < 620);
  const hasSelectedContent = Boolean(selectedFilePath || selectedDiffTarget);
  const effectiveTreeWidth =
    compact && filesContainerWidth > 0
      ? Math.min(treeWidth, Math.max(180, Math.floor(filesContainerWidth * 0.4)))
      : treeWidth;

  const followNodeWorkspace = followNode
    ? `${followNode.hc.machine}:${followNode.workspace.effectivePath ?? followNode.workspace.path}`
    : null;
  const currentScopeWorkspace = activeScopeNode
    ? `${activeScopeNode.hc.machine}:${activeScopeNode.workspace.effectivePath ?? activeScopeNode.workspace.path}`
    : null;
  const showFollowNodeChip = Boolean(
    compact &&
      followNode &&
      scope !== `node:${followNode.id}` &&
      (scope === 'shared' || followNodeWorkspace !== currentScopeWorkspace),
  );

  return (
    <div ref={filesRootRef} className="@container/files relative flex h-full min-h-0 bg-canvas">
      {resizingTree && <div className="fixed inset-0 z-50 cursor-col-resize select-none" />}
      {fileContextMenu && (
        <div
          ref={fileContextMenuRef}
          role="menu"
          aria-label={tr('文件操作')}
          style={{
            left: Math.max(8, Math.min(fileContextMenu.x, window.innerWidth - 180)),
            top: Math.max(8, Math.min(fileContextMenu.y, window.innerHeight - 96)),
          }}
          className="fixed z-50 w-44 rounded-xl border border-strong bg-surface p-1 shadow-xl space-y-0.5"
        >
          {fileContextMenu.openImage && (
            <button
              autoFocus
              type="button"
              role="menuitem"
              onClick={() => {
                const load = fileContextMenu.openImage;
                setFileContextMenu(null);
                if (!load) return;
                void openOriginalImage(load).catch((err) => {
                  flashBrowserNotice(err instanceof Error ? err.message : String(err));
                });
              }}
              className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-[12px] text-primary hover:bg-elevated focus-visible:bg-elevated cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {tr('在本机打开')}
            </button>
          )}
          {fileContextMenu.download && (
            <button
              autoFocus={!fileContextMenu.openImage}
              type="button"
              role="menuitem"
              disabled={downloadingKey !== null}
              onClick={() => {
                const target = fileContextMenu.download;
                setFileContextMenu(null);
                if (!target) return;
                void handleDownloadFile(target);
              }}
              className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-[12px] text-primary hover:bg-elevated focus-visible:bg-elevated disabled:opacity-50 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              {downloadingKey !== null ? tr('正在下载…') : tr('下载到本机')}
            </button>
          )}
        </div>
      )}
      {/* Left Pane: Top-level shared/ vs Node Switcher + Directory / Git Changes */}
      {!treeCollapsed && (
        <>
          {isOverlayTree && hasSelectedContent && (
            <button
              type="button"
              aria-label={tr('收起目录树')}
              onClick={() => setTreeCollapsed(true)}
              className="absolute inset-x-0 top-10 bottom-0 z-20 bg-black/20 backdrop-blur-[1px] cursor-default"
            />
          )}
          <aside
            style={
              isOverlayTree
                ? undefined
                : { width: effectiveTreeWidth }
            }
            className={
              isOverlayTree
                ? hasSelectedContent
                  ? 'absolute top-10 bottom-0 left-0 z-30 w-[min(276px,88%)] flex flex-col min-h-0 bg-surface border-r border-strong shadow-2xl'
                  : 'absolute top-10 bottom-0 inset-x-0 z-30 flex flex-col min-h-0 bg-surface'
                : 'shrink-0 flex flex-col min-h-0 bg-surface border-r border-hairline'
            }
          >
            {/* First-class Root Space Switch: shared/ is always 1 click away */}
            <div className="shrink-0 border-b border-hairline px-2 pt-2 pb-1.5 space-y-1.5">
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-elevated/70 p-0.5 text-[11.5px]">
                <button
                  type="button"
                  onClick={() => handleSwitchScope('shared', 'browse')}
                  className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 font-medium transition-colors cursor-pointer ${
                    scope === 'shared'
                      ? 'bg-surface text-primary shadow-2xs'
                      : 'text-secondary hover:text-primary'
                  }`}
                >
                  <FolderIconAlt className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                  <span className="truncate font-mono-code">shared/</span>
                </button>
                <button
                  type="button"
                  disabled={!fallbackNodeScope}
                  onClick={() => {
                    if (fallbackNodeScope) {
                      handleSwitchScope(fallbackNodeScope);
                    }
                  }}
                  className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    scope.startsWith('node:')
                      ? 'bg-surface text-primary shadow-2xs'
                      : 'text-secondary hover:text-primary'
                  }`}
                >
                  <HardDrive className="h-3.5 w-3.5 shrink-0 text-muted" />
                  <span className="truncate">{tr('工作区')}</span>
                </button>
              </div>

              {/* Node / Repo Selector when in Workspace scope */}
              {scope.startsWith('node:') && (
                <div ref={scopeMenuRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setScopeMenuOpen((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-hairline bg-elevated/45 px-2.5 py-1.5 text-left hover:bg-elevated transition-colors cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        {isGitMode ? (
                          <GitBranch className="h-3.5 w-3.5 shrink-0 text-accent" />
                        ) : activeScopeNode ? (
                          <StatusDot status={getNodeDisplayStatus(activeScopeNode)} size="sm" />
                        ) : (
                          <HardDrive className="h-3.5 w-3.5 shrink-0 text-muted" />
                        )}
                        <span className="truncate font-mono-code text-[12px] font-semibold text-primary">
                          {isGitMode && activeRepoGroup
                            ? activeRepoGroup.workspacePath.split('/').filter(Boolean).pop() ||
                              activeRepoGroup.workspacePath
                            : activeScopeNode
                              ? nodeDisplayName(activeScopeNode)
                              : scope}
                        </span>
                        {isGitMode && activeRepoGroup && activeRepoGroup.nodes.length > 1 && (
                          <span className="rounded bg-surface border border-hairline px-1 py-0.2 font-mono-code text-[9.5px] text-muted shrink-0">
                            {activeRepoGroup.nodes.length} {tr('节点共用')}
                          </span>
                        )}
                        {activeMachine !== 'local' && (
                          <span className="rounded bg-surface border border-hairline px-1 py-0.2 font-mono-code text-[10px] text-muted shrink-0">
                            {shortHost(activeMachine)}
                          </span>
                        )}
                      </div>
                      <div
                        title={rootDisplayPath}
                        className="mt-0.5 truncate font-mono-code text-[10.5px] text-muted"
                      >
                        {rootDisplayPath || tr('根目录')}
                      </div>
                    </div>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" />
                  </button>

                  {scopeMenuOpen && (
                    <div className="absolute left-0 right-0 top-full mt-1 z-40 max-h-72 overflow-y-auto rounded-xl border border-strong bg-surface p-1.5 shadow-xl text-[12px]">
                      <div className="px-2 py-1 text-[10.5px] font-medium uppercase tracking-wider text-muted">
                        {isGitMode
                          ? tr('工作区仓库（已去重 · {0}）', workspaceRepoGroups.length)
                          : tr('Mission 节点目录 ({0})', mission.nodes.length)}
                      </div>
                      {mission.nodes.length === 0 ? (
                        <div className="px-2 py-1.5 text-[11.5px] text-muted">
                          {tr('当前 Mission 暂无节点')}
                        </div>
                      ) : isGitMode ? (
                        workspaceRepoGroups.map((group) => {
                          const itemScope: MissionFileScope = `node:${group.representativeNode.id}`;
                          const active = activeRepoGroup?.key === group.key;
                          const repoName =
                            group.workspacePath.split('/').filter(Boolean).pop() ||
                            group.workspacePath;
                          return (
                            <button
                              key={group.key}
                              type="button"
                              onClick={() => handleSwitchScope(itemScope, 'git')}
                              className={`flex w-full flex-col rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer ${
                                active
                                  ? 'bg-accent-soft text-primary'
                                  : 'text-secondary hover:bg-elevated hover:text-primary'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1.5 w-full">
                                <span className="flex items-center gap-1.5 min-w-0 font-mono-code font-medium truncate">
                                  <GitBranch className="h-3 w-3 shrink-0 text-accent" />
                                  <span className="truncate">{repoName}</span>
                                </span>
                                <span className="font-mono-code text-[10px] text-muted shrink-0">
                                  {shortHost(group.machine)}
                                </span>
                              </div>
                              <span className="mt-0.5 truncate pl-4 font-mono-code text-[10px] text-muted w-full">
                                {group.nodes.map((n) => nodeDisplayName(n)).join(', ')}
                              </span>
                            </button>
                          );
                        })
                      ) : (
                        mission.nodes.map((node) => {
                          const itemScope: MissionFileScope = `node:${node.id}`;
                          const active = scope === itemScope;
                          const nodePath = node.workspace.effectivePath ?? node.workspace.path;
                          return (
                            <button
                              key={node.id}
                              type="button"
                              onClick={() => handleSwitchScope(itemScope)}
                              className={`flex w-full flex-col rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer ${
                                active
                                  ? 'bg-accent-soft text-primary'
                                  : 'text-secondary hover:bg-elevated hover:text-primary'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1.5 w-full">
                                <span className="flex items-center gap-1.5 min-w-0 font-mono-code font-medium truncate">
                                  <StatusDot status={getNodeDisplayStatus(node)} size="sm" />
                                  <span className="truncate">{nodeDisplayName(node)}</span>
                                </span>
                                <span className="font-mono-code text-[10px] text-muted shrink-0">
                                  {shortHost(node.hc.machine)}
                                </span>
                              </div>
                              <span className="mt-0.5 truncate pl-3 font-mono-code text-[10.5px] text-muted w-full">
                                {nodePath}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Directory vs Git Changes mode switch (Workspace scopes only) */}
              {scope.startsWith('node:') && (
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-hairline bg-canvas p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setViewMode('browse')}
                    className={`inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium transition-colors cursor-pointer ${
                      viewMode === 'browse'
                        ? 'bg-elevated text-primary shadow-2xs'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    <Folder className="h-3 w-3 shrink-0" />
                    <span className="truncate">{tr('目录')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('git')}
                    className={`inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium transition-colors cursor-pointer ${
                      viewMode === 'git'
                        ? 'bg-elevated text-primary shadow-2xs'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    <FileDiff className="h-3 w-3 shrink-0" />
                    <span className="truncate">{tr('Git 变更')}</span>
                    {activeWorkingCount > 0 && (
                      <span className="shrink-0 rounded-full bg-amber-500/20 px-1.5 py-0.2 font-mono-code text-[9.5px] leading-tight text-amber-700 dark:text-amber-300">
                        {activeWorkingCount}
                      </span>
                    )}
                  </button>
                </div>
              )}

              {/* Shared space subtitle */}
              {scope === 'shared' && (
                <div
                  title={rootDisplayPath}
                  className="px-1 truncate font-mono-code text-[10.5px] text-muted"
                >
                  {tr('跨节点共享产出、报告与看板 ·')} {rootDisplayPath || 'shared/'}
                </div>
              )}
            </div>

            {isGitMode ? (
              <>
                {/* Git Sub-Header: Branch + Sub-View Tabs + Refresh */}
                <div className="shrink-0 border-b border-hairline px-2 py-1.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-1.5 text-[11px]">
                    <div className="flex items-center gap-1.5 min-w-0 font-mono-code text-secondary">
                      <GitBranch className="h-3 w-3 shrink-0 text-muted" />
                      <span className="truncate font-medium text-primary">
                        {gitOverview?.branch ?? gitOverview?.headSha ?? '—'}
                      </span>
                      {gitOverview && (gitOverview.ahead > 0 || gitOverview.behind > 0) && (
                        <span className="text-[10px] text-muted shrink-0">
                          {gitOverview.ahead > 0 ? `↑${gitOverview.ahead}` : ''}
                          {gitOverview.behind > 0 ? `↓${gitOverview.behind}` : ''}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRefreshAll()}
                      title={tr('刷新 Git 状态与提交记录')}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-hairline bg-surface text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${gitOverviewLoading ? 'animate-spin' : ''}`}
                      />
                    </button>
                  </div>

                  <div className="flex items-center gap-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setGitSubView('working');
                        setSelectedCommitSha(null);
                        setCommitDetail(null);
                        setSelectedDiffTarget(null);
                        setDiffData(null);
                      }}
                      className={`flex-1 inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 font-medium transition-colors cursor-pointer ${
                        gitSubView === 'working'
                          ? 'bg-accent-soft text-primary'
                          : 'text-secondary hover:bg-elevated hover:text-primary'
                      }`}
                    >
                      <span>{tr('未提交')}</span>
                      <span className="font-mono-code text-[10px] opacity-75">
                        {gitOverview?.workingFiles.length ?? 0}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setGitSubView('commits');
                        setSelectedDiffTarget(null);
                        setDiffData(null);
                      }}
                      className={`flex-1 inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 font-medium transition-colors cursor-pointer ${
                        gitSubView === 'commits'
                          ? 'bg-accent-soft text-primary'
                          : 'text-secondary hover:bg-elevated hover:text-primary'
                      }`}
                    >
                      <span>{tr('提交')}</span>
                      <span className="font-mono-code text-[10px] opacity-75">
                        {gitOverview?.commits.length ?? 0}
                      </span>
                    </button>
                    {gitOverview?.branchComparison && (
                      <button
                        type="button"
                        onClick={() => {
                          setGitSubView('branch');
                          setSelectedCommitSha(null);
                          setCommitDetail(null);
                          setSelectedDiffTarget(null);
                          setDiffData(null);
                        }}
                        title={tr('相对 {0} 的分支差异 ({1} commits)', gitOverview.branchComparison.baseBranch, gitOverview.branchComparison.commitCount)}
                        className={`flex-1 inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 font-medium transition-colors cursor-pointer ${
                          gitSubView === 'branch'
                            ? 'bg-accent-soft text-primary'
                            : 'text-secondary hover:bg-elevated hover:text-primary'
                        }`}
                      >
                        <span>{tr('分支')}</span>
                        <span className="font-mono-code text-[10px] opacity-75">
                          {gitOverview.branchComparison.files.length}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Git Changes Left List Body */}
                <div className="flex-1 min-h-0 overflow-y-auto p-1.5 space-y-0.5 select-none">
                  {gitOverviewLoading && !gitOverview ? (
                    <div className="px-3 py-6 text-center text-[12px] text-muted">
                      {tr('正在读取 Git 状态…')}
                    </div>
                  ) : gitOverviewError ? (
                    <div className="m-1 rounded-lg border border-rose-500/25 bg-rose-500/8 p-2.5 text-[11.5px] text-rose-700 dark:text-rose-300">
                      <div className="font-medium">{tr('读取 Git 状态失败')}</div>
                      <div className="mt-0.5 text-[11px] opacity-85 break-words">
                        {gitOverviewError}
                      </div>
                      <button
                        type="button"
                        onClick={() => void fetchGitOverview(scope, true)}
                        className="mt-2 inline-flex items-center gap-1 rounded border border-hairline bg-surface px-2 py-0.5 text-[11px] text-primary hover:bg-elevated cursor-pointer"
                      >
                        <RefreshCw className="h-3 w-3" />
                        {tr('重试')}
                      </button>
                    </div>
                  ) : !gitOverview?.isGit ? (
                    <div className="px-3 py-8 text-center text-[12px] text-muted">
                      {tr('当前工作区不是 Git 仓库')}
                    </div>
                  ) : gitSubView === 'working' ? (
                    gitOverview.workingFiles.length === 0 ? (
                      <div className="px-3 py-8 text-center space-y-2">
                        <div className="text-[12.5px] font-medium text-primary">{tr('工作区干净')}</div>
                        <div className="text-[11.5px] text-muted">
                          {tr('暂无未提交变更；可切换「提交」查看近期 commit。')}
                        </div>
                        {gitOverview.commits.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setGitSubView('commits')}
                            className="inline-flex items-center gap-1 rounded-md border border-hairline bg-elevated px-2.5 py-1 text-[11.5px] text-primary hover:bg-subtle cursor-pointer"
                          >
                            <GitCommitHorizontal className="h-3.5 w-3.5" />
                            {tr('查看最近提交 (')}{gitOverview.commits.length})
                          </button>
                        )}
                      </div>
                    ) : (
                      gitOverview.workingFiles.map((file) => {
                        const meta = gitStatusBadgeMeta(file.status);
                        const active =
                          selectedDiffTarget?.mode === 'working' &&
                          selectedDiffTarget.path === file.path;
                        const fileName = file.path.split('/').pop() ?? file.path;
                        const dirPart = file.path.includes('/')
                          ? file.path.slice(0, file.path.lastIndexOf('/'))
                          : '';
                        return (
                          <button
                            key={file.path}
                            type="button"
                            title={file.path}
                            onClick={() => {
                              if (isOverlayTree) setTreeCollapsed(true);
                              void openGitFileDiff(scope, { mode: 'working', path: file.path });
                            }}
                            className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors cursor-pointer ${
                              active
                                ? 'bg-accent-soft text-primary font-medium'
                                : 'text-secondary hover:bg-elevated/70 hover:text-primary'
                            }`}
                          >
                            <span
                              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded font-mono-code text-[10px] font-semibold ${meta.cls}`}
                            >
                              {meta.short}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-mono-code text-[12px] text-primary">
                                {fileName}
                              </div>
                              {dirPart && (
                                <div className="truncate font-mono-code text-[10px] text-muted">
                                  {dirPart}
                                </div>
                              )}
                            </div>
                            {(file.additions > 0 || file.deletions > 0) && (
                              <span className="font-mono-code text-[10px] shrink-0">
                                {file.additions > 0 && (
                                  <span className="text-emerald-600 dark:text-emerald-400">
                                    +{file.additions}
                                  </span>
                                )}{' '}
                                {file.deletions > 0 && (
                                  <span className="text-rose-600 dark:text-rose-400">
                                    -{file.deletions}
                                  </span>
                                )}
                              </span>
                            )}
                          </button>
                        );
                      })
                    )
                  ) : gitSubView === 'commits' ? (
                    selectedCommitSha ? (
                      <div className="space-y-1">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCommitSha(null);
                            setCommitDetail(null);
                            setSelectedDiffTarget(null);
                            setDiffData(null);
                          }}
                          className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                        >
                          <ArrowLeft className="h-3.5 w-3.5" />
                          <span>{tr('返回提交列表')}</span>
                        </button>
                        {commitDetailLoading ? (
                          <div className="px-3 py-5 text-center text-[11.5px] text-muted">
                            {tr('正在加载提交文件…')}
                          </div>
                        ) : commitDetailError ? (
                          <div className="m-1 rounded-lg border border-rose-500/25 bg-rose-500/8 p-2 text-[11px] text-rose-700 dark:text-rose-300">
                            {commitDetailError}
                          </div>
                        ) : commitDetail ? (
                          <>
                            <div className="mx-1 rounded-lg border border-hairline bg-elevated/45 p-2 space-y-1">
                              <div className="flex items-center justify-between gap-1.5 text-[10.5px] font-mono-code text-muted">
                                <span className="text-accent font-semibold">
                                  {commitDetail.shortSha}
                                </span>
                                <span>{commitDetail.author}</span>
                              </div>
                              <div className="text-[12px] font-medium text-primary leading-snug break-words">
                                {commitDetail.subject}
                              </div>
                              {commitDetail.body && (
                                <div className="text-[11px] text-secondary whitespace-pre-wrap break-words max-h-24 overflow-y-auto pt-0.5">
                                  {commitDetail.body}
                                </div>
                              )}
                            </div>
                            <div className="pt-0.5 space-y-0.5">
                              {commitDetail.files.map((file) => {
                                const meta = gitStatusBadgeMeta(file.status);
                                const active =
                                  selectedDiffTarget?.mode === 'commit' &&
                                  selectedDiffTarget.sha === commitDetail.sha &&
                                  selectedDiffTarget.path === file.path;
                                const fileName = file.path.split('/').pop() ?? file.path;
                                const dirPart = file.path.includes('/')
                                  ? file.path.slice(0, file.path.lastIndexOf('/'))
                                  : '';
                                return (
                                  <button
                                    key={file.path}
                                    type="button"
                                    title={file.path}
                                    onClick={() => {
                                      if (isOverlayTree) setTreeCollapsed(true);
                                      void openGitFileDiff(scope, {
                                        mode: 'commit',
                                        path: file.path,
                                        sha: commitDetail.sha,
                                      });
                                    }}
                                    className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors cursor-pointer ${
                                      active
                                        ? 'bg-accent-soft text-primary font-medium'
                                        : 'text-secondary hover:bg-elevated/70 hover:text-primary'
                                    }`}
                                  >
                                    <span
                                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded font-mono-code text-[10px] font-semibold ${meta.cls}`}
                                    >
                                      {meta.short}
                                    </span>
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate font-mono-code text-[12px] text-primary">
                                        {fileName}
                                      </div>
                                      {dirPart && (
                                        <div className="truncate font-mono-code text-[10px] text-muted">
                                          {dirPart}
                                        </div>
                                      )}
                                    </div>
                                    <span className="font-mono-code text-[10px] shrink-0">
                                      <span className="text-emerald-600 dark:text-emerald-400">
                                        +{file.additions}
                                      </span>{' '}
                                      <span className="text-rose-600 dark:text-rose-400">
                                        -{file.deletions}
                                      </span>
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </>
                        ) : null}
                      </div>
                    ) : gitOverview.commits.length === 0 ? (
                      <div className="px-3 py-8 text-center text-[12px] text-muted">
                        {tr('暂无提交记录')}
                      </div>
                    ) : (
                      gitOverview.commits.map((c) => (
                        <button
                          key={c.sha}
                          type="button"
                          onClick={() => void openGitCommit(scope, c.sha)}
                          className="flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left text-secondary hover:bg-elevated/75 hover:text-primary transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-1.5 text-[10.5px] font-mono-code text-muted">
                            <span className="inline-flex items-center gap-1 text-accent font-medium">
                              <GitCommitHorizontal className="h-3 w-3 shrink-0" />
                              {c.shortSha}
                            </span>
                            <span>
                              {c.timestampMs > 0
                                ? formatCompactRelativeTime(c.timestampMs) ?? ''
                                : ''}
                            </span>
                          </div>
                          <div className="line-clamp-2 text-[12px] font-medium text-primary leading-snug">
                            {c.subject || tr('(无提交说明)')}
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[10px] font-mono-code text-muted">
                            <span className="truncate">{c.author}</span>
                            <span className="shrink-0">
                              {c.filesChanged}f{' '}
                              <span className="text-emerald-600 dark:text-emerald-400">
                                +{c.additions}
                              </span>{' '}
                              <span className="text-rose-600 dark:text-rose-400">
                                -{c.deletions}
                              </span>
                            </span>
                          </div>
                        </button>
                      ))
                    )
                  ) : gitOverview.branchComparison ? (
                    <div className="space-y-1">
                      <div className="mx-1 rounded-md bg-elevated/55 px-2 py-1 text-[10.5px] font-mono-code text-muted">
                        {gitOverview.branchComparison.baseBranch}...HEAD ·{' '}
                        {gitOverview.branchComparison.commitCount} commits
                      </div>
                      {gitOverview.branchComparison.files.map((file) => {
                        const meta = gitStatusBadgeMeta(file.status);
                        const active =
                          selectedDiffTarget?.mode === 'branch' &&
                          selectedDiffTarget.path === file.path;
                        const fileName = file.path.split('/').pop() ?? file.path;
                        const dirPart = file.path.includes('/')
                          ? file.path.slice(0, file.path.lastIndexOf('/'))
                          : '';
                        return (
                          <button
                            key={file.path}
                            type="button"
                            title={file.path}
                            onClick={() => {
                              if (isOverlayTree) setTreeCollapsed(true);
                              void openGitFileDiff(scope, {
                                mode: 'branch',
                                path: file.path,
                                baseBranch: gitOverview.branchComparison?.baseBranch,
                              });
                            }}
                            className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors cursor-pointer ${
                              active
                                ? 'bg-accent-soft text-primary font-medium'
                                : 'text-secondary hover:bg-elevated/70 hover:text-primary'
                            }`}
                          >
                            <span
                              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded font-mono-code text-[10px] font-semibold ${meta.cls}`}
                            >
                              {meta.short}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-mono-code text-[12px] text-primary">
                                {fileName}
                              </div>
                              {dirPart && (
                                <div className="truncate font-mono-code text-[10px] text-muted">
                                  {dirPart}
                                </div>
                              )}
                            </div>
                            <span className="font-mono-code text-[10px] shrink-0">
                              <span className="text-emerald-600 dark:text-emerald-400">
                                +{file.additions}
                              </span>{' '}
                              <span className="text-rose-600 dark:text-rose-400">
                                -{file.deletions}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                {/* Git Footer Hint */}
                <div className="shrink-0 flex items-center justify-between border-t border-hairline px-2.5 py-1.5 text-[10.5px] text-muted">
                  <span className="inline-flex items-center gap-1 truncate">
                    <GitBranch className="h-3 w-3 shrink-0" />
                    {tr('实时 Git · 点击代码行可批注')}
                  </span>
                </div>
              </>
            ) : (
              <>
                {/* Tree Filter + Hidden Toggle + Refresh */}
                <div className="flex shrink-0 items-center gap-1 border-b border-hairline px-2 py-1.5">
                  <div className="relative flex-1 min-w-0">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                    <input
                      type="text"
                      value={treeFilter}
                      onChange={(e) => setTreeFilter(e.target.value)}
                      placeholder={tr('过滤已展开文件…')}
                      className="h-7 w-full rounded-md border border-hairline bg-canvas pl-7 pr-6 text-[12px] text-primary placeholder:text-muted focus:border-strong focus:outline-none"
                    />
                    {treeFilter && (
                      <button
                        type="button"
                        onClick={() => setTreeFilter('')}
                        title={tr('清空过滤')}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted hover:text-primary cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowHidden((v) => !v)}
                    title={showHidden ? tr('当前显示隐藏文件（点击隐藏）') : tr('显示隐藏文件（.开头）')}
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition-colors cursor-pointer ${
                      showHidden
                        ? 'border-accent bg-accent-soft text-primary'
                        : 'border-hairline bg-surface text-muted hover:bg-elevated hover:text-primary'
                    }`}
                  >
                    {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleRefreshAll()}
                    title={tr('刷新目录与当前文件')}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-hairline bg-surface text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${rootRecord?.loading ? 'animate-spin' : ''}`}
                    />
                  </button>
                </div>

                {/* File Tree Body */}
                <div className="flex-1 min-h-0 overflow-y-auto p-1.5 select-none">
                  {renderDirectoryEntries('', 0, new Set(['']))}
                </div>

                {/* Footer Sandbox Hint */}
                <div className="shrink-0 flex items-center justify-between gap-2 border-t border-hairline px-2.5 py-1.5 text-[10.5px] text-muted">
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <Lock className="h-3 w-3 shrink-0" />
                    <span className="truncate">{tr('锁定在当前根目录')}</span>
                  </span>
                  {rootRecord?.data && (
                    <span className="shrink-0 whitespace-nowrap font-mono-code">{rootRecord.data.totalCount} {tr('项')}</span>
                  )}
                </div>
              </>
            )}
          </aside>

          {/* Resizer with generous hit area (only when docked side-by-side) */}
          {!isOverlayTree && (
            <div
              onMouseDown={startTreeResize}
              onDoubleClick={() => setTreeWidth(compact ? 210 : 268)}
              title={tr('拖拽调整目录树宽度（双击重置）')}
              className="group relative z-20 w-0 shrink-0 cursor-col-resize select-none"
            >
              <div className="absolute inset-y-0 -left-1 -right-1" />
              <div
                className={`pointer-events-none absolute inset-y-0 left-[-1px] w-[2px] transition-colors ${
                  resizingTree
                    ? 'bg-[var(--accent)]'
                    : 'bg-transparent group-hover:bg-[var(--accent)]/60'
                }`}
              />
            </div>
          )}
        </>
      )}

      {/* Right Pane: Read-Only Previewer or Git Diff Viewer */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        {/* Clean Toolbar (40px in compact split mode for exact horizontal alignment with terminal bar) */}
        <div
          className={`files-toolbar flex shrink-0 items-center justify-between gap-1.5 border-b border-hairline bg-surface ${
            compact ? 'h-10 px-2.5' : 'h-11 px-3 gap-2'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => setTreeCollapsed((v) => !v)}
              title={treeCollapsed ? tr('展开目录树') : tr('收起目录树')}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              {treeCollapsed ? (
                <PanelLeftOpen className="h-3.5 w-3.5" />
              ) : (
                <PanelLeftClose className="h-3.5 w-3.5" />
              )}
            </button>

            {compact && treeCollapsed && scope.startsWith('node:') && (
              <button
                type="button"
                onClick={() => {
                  const nextMode: FilesViewMode = viewMode === 'git' ? 'browse' : 'git';
                  setViewMode(nextMode);
                  setTreeCollapsed(false);
                }}
                title={isGitMode ? tr('切换到目录视图') : tr('查看 Git 变更')}
                className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors cursor-pointer ${
                  isGitMode
                    ? 'border-[var(--accent)]/40 bg-accent-soft text-primary'
                    : 'border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary'
                }`}
              >
                <FileDiff className="h-3 w-3 shrink-0" />
                {!isGitMode && activeWorkingCount > 0 && (
                  <span className="font-mono-code text-[10px] text-amber-600 dark:text-amber-400">
                    {activeWorkingCount}
                  </span>
                )}
              </button>
            )}

            {showFollowNodeChip && followNode && (
              <button
                type="button"
                onClick={() => handleSwitchScope(`node:${followNode.id}`)}
                title={tr('切换文件视图到左侧当前会话 {0} 的工作区', nodeDisplayName(followNode))}
                className="inline-flex h-6 max-w-[140px] shrink-0 items-center gap-1 rounded-md border border-[var(--accent)]/35 bg-accent-soft/60 px-1.5 text-[10.5px] font-medium text-accent hover:bg-accent-soft transition-colors cursor-pointer"
              >
                <StatusDot status={getNodeDisplayStatus(followNode)} size="sm" />
                <span className="truncate">{tr('跟随 {0}', nodeDisplayName(followNode))}</span>
              </button>
            )}

            {isGitMode ? (
              <div className="flex items-center gap-2 min-w-0 overflow-hidden font-mono-code text-[12px]">
                {selectedDiffTarget ? (
                  <>
                    {diffData && (
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${gitStatusBadgeMeta(diffData.status).cls}`}
                      >
                        {gitStatusBadgeMeta(diffData.status).label}
                      </span>
                    )}
                    <span
                      title={selectedDiffTarget.path}
                      className="truncate font-semibold text-primary"
                    >
                      {selectedDiffTarget.path}
                    </span>
                    {selectedDiffTarget.mode === 'commit' && selectedDiffTarget.sha && (
                      <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10.5px] text-accent">
                        {selectedDiffTarget.sha.slice(0, 7)}
                      </span>
                    )}
                    {selectedDiffTarget.mode === 'branch' && selectedDiffTarget.baseBranch && (
                      <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10.5px] text-secondary">
                        vs {selectedDiffTarget.baseBranch}
                      </span>
                    )}
                    {diffData && !diffData.binary && (
                      <span className="hidden @[620px]/files:inline-flex shrink-0 items-center gap-1 rounded-full bg-elevated px-2 py-0.5 text-[10.5px]">
                        <span className="text-emerald-600 dark:text-emerald-400">
                          +{diffData.additions}
                        </span>
                        <span className="text-rose-600 dark:text-rose-400">
                          -{diffData.deletions}
                        </span>
                      </span>
                    )}
                  </>
                ) : (
                  <span className="truncate text-muted">
                    {tr('Git 变更 · 请在左侧选择文件或提交记录')}
                  </span>
                )}
              </div>
            ) : (
              <>
                <div className="flex items-center gap-1 min-w-0 overflow-hidden font-mono-code text-[12px]">
                  {selectedFileIsExternal ? (
                    <>
                      <span
                        title={tr('通过终端链接打开的外部单文件（左侧目录树仍锁定在当前根目录）')}
                        className="shrink-0 rounded border border-sky-500/35 bg-sky-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-700 dark:text-sky-300"
                      >
                        {tr('外部文件')}
                      </span>
                      {activeMachine !== 'local' && (
                        <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10.5px] text-secondary">
                          {shortHost(activeMachine)}
                        </span>
                      )}
                      <span
                        title={fileData?.absPath ?? selectedFilePath ?? ''}
                        className="truncate font-semibold text-primary ml-0.5"
                      >
                        {fileData?.absPath ?? selectedFilePath}
                      </span>
                    </>
                  ) : (
                    <>
                      <span
                        className={`${
                          compact && breadcrumbs.length > 0 ? 'hidden @[480px]/files:inline' : 'inline'
                        } shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10.5px] text-secondary`}
                      >
                        {scope === 'shared'
                          ? 'shared'
                          : activeScopeNode
                            ? nodeDisplayName(activeScopeNode)
                            : scope}
                      </span>
                      {breadcrumbs.length > 0 ? (
                        breadcrumbs.map((seg, idx) => {
                          const isLast = idx === breadcrumbs.length - 1;
                          return (
                            <React.Fragment key={`${seg}-${idx}`}>
                              <span
                                className={`${
                                  compact && (idx === 0 || !isLast)
                                    ? 'hidden @[480px]/files:inline'
                                    : ''
                                } text-muted shrink-0`}
                              >
                                /
                              </span>
                              <span
                                title={selectedFilePath ?? seg}
                                className={
                                  isLast
                                    ? 'truncate font-semibold text-primary'
                                    : `${compact ? 'hidden @[520px]/files:inline' : ''} truncate text-muted`
                                }
                              >
                                {seg}
                              </span>
                              {isLast && isDirty && (
                                <span
                                  title={tr('有未保存修改')}
                                  className="ml-1 h-2 w-2 shrink-0 rounded-full bg-amber-500"
                                />
                              )}
                            </React.Fragment>
                          );
                        })
                      ) : (
                        <span className="truncate text-muted ml-1">{tr('请选择文件查看或编辑')}</span>
                      )}
                    </>
                  )}
                </div>

                {fileData && (
                  <span className="hidden @[640px]/files:inline-flex shrink-0 items-center gap-1 rounded-full bg-elevated px-2 py-0.5 font-mono-code text-[10.5px] text-muted">
                    <span>{formatByteSize(fileData.size)}</span>
                    {typeof fileData.lineCount === 'number' && fileData.status === 'ok' && (
                      <>
                        <span>·</span>
                        <span>{fileData.lineCount} {tr('行')}</span>
                      </>
                    )}
                  </span>
                )}
              </>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isGitMode ? (
              <>
                {selectedDiffTarget && diffData && !diffData.binary && (
                  <button
                    type="button"
                    onClick={() => setSoftWrap((v) => !v)}
                    title={softWrap ? tr('关闭自动换行') : tr('开启自动换行')}
                    className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] transition-colors cursor-pointer ${
                      softWrap
                        ? 'border-accent bg-accent-soft text-primary'
                        : 'border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary'
                    }`}
                  >
                    <WrapText className="h-3 w-3" />
                    <span className="hidden @[560px]/files:inline">{tr('换行')}</span>
                  </button>
                )}

                {selectedDiffTarget && diffData?.status !== 'deleted' && (
                  <button
                    type="button"
                    onClick={() => handleOpenFileFromGit(selectedDiffTarget.path)}
                    title={tr('在只读文件浏览器中打开完整文件（支持 HTML/Markdown 预览）')}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                  >
                    <FileText className="h-3 w-3" />
                    <span className="hidden @[560px]/files:inline">{tr('完整文件')}</span>
                  </button>
                )}

                {!compact && activeScopeNode && (
                  <button
                    type="button"
                    onClick={() => onJumpToNode(activeScopeNode.id)}
                    title={tr('回到 {0} 终端窗口', nodeDisplayName(activeScopeNode))}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span className="hidden @[520px]/files:inline">{tr('终端')}</span>
                  </button>
                )}
              </>
            ) : (
              <>
                {/* Contextual Save / Discard actions: calm in auto-save mode, explicit in manual mode or on error */}
                {isDirty && (!autoSave || saveError !== null) && (
                  <>
                    <button
                      type="button"
                      disabled={saveState === 'saving'}
                      onClick={handleDiscardDraft}
                      title={tr('撤销未保存修改')}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span className="hidden @[560px]/files:inline">{tr('撤销')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={saveState === 'saving'}
                      onClick={() => void handleSaveFile()}
                      title={tr('保存修改（⌘S / Ctrl+S）')}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11px] font-medium hover:opacity-90 disabled:opacity-60 transition-opacity cursor-pointer"
                    >
                      {saveState === 'saving' ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Save className="h-3 w-3" />
                      )}
                      <span>{saveState === 'saving' ? tr('保存中…') : tr('保存')}</span>
                    </button>
                  </>
                )}

                {isDirty && autoSave && saveError === null && saveState === 'saving' && (
                  <span className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-elevated/70 px-2 text-[11px] text-secondary">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span className="hidden @[480px]/files:inline">{tr('保存中…')}</span>
                  </span>
                )}

                {!isDirty && saveState === 'saved' && (
                  <span className="inline-flex h-7 items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                    <Check className="h-3 w-3" />
                    <span className="hidden @[480px]/files:inline">{tr('已保存')}</span>
                  </span>
                )}

                {/* 1-click Diff jump when viewing a modified file in browse mode */}
                {activeFileGitStatus && selectedFilePath && (
                  <button
                    type="button"
                    onClick={() => {
                      setViewMode('git');
                      setGitSubView('working');
                      void openGitFileDiff(scope, { mode: 'working', path: selectedFilePath });
                    }}
                    title={tr('查看 {0} 的 Git Diff', selectedFilePath)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2 text-[11px] font-medium text-amber-800 dark:text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                  >
                    <FileDiff className="h-3 w-3" />
                    <span className="hidden @[560px]/files:inline">{tr('查看 Diff')}</span>
                  </button>
                )}

                {liveMode && isTauriDesktop() && !isFileRemote && fileData &&
                  /\.(?:docx?|xlsx?|pptx?)$/i.test(fileData.name) && (
                  <button
                    type="button"
                    onClick={() => {
                      void invokeLocalOpenPath({ target: fileData.absPath }).catch((err) => {
                        flashBrowserNotice(tr('无法在本机打开：{0}', err instanceof Error ? err.message : String(err)));
                      });
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11px] text-primary hover:bg-elevated cursor-pointer"
                  >
                    <ExternalLink className="h-3 w-3" />
                    {tr('在本机打开')}
                  </button>
                )}

                {canOpenDrawing && (
                  <button
                    type="button"
                    disabled={openingDrawing}
                    onClick={() => void openDrawing()}
                    title={tr('将图纸副本保存到本机，编辑只影响本机副本')}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11px] text-primary hover:bg-elevated disabled:opacity-50 cursor-pointer"
                  >
                    <Download className="h-3 w-3" />
                    {openingDrawing ? tr('正在保存…') : isTauriDesktop() ? tr('在本机打开') : tr('下载到本机')}
                  </button>
                )}

                {selectedDownloadTarget && !canOpenDrawing && (
                  <button
                    type="button"
                    disabled={downloadingKey !== null || !canDownloadSelectedFile}
                    onClick={() => void handleDownloadFile(selectedDownloadTarget)}
                    title={
                      canDownloadSelectedFile
                        ? tr('将远端文件下载到本机')
                        : tr(
                            '文件超过下载上限（{0}），请使用 scp 复制到本机',
                            formatByteSize(selectedMaxDownloadBytes),
                          )
                    }
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/10 px-2 text-[11px] font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <Download className="h-3 w-3" />
                    <span className="hidden @[560px]/files:inline">
                      {isDownloadingSelectedFile
                        ? downloadProgress?.percent !== null && downloadProgress?.percent !== undefined
                          ? `${downloadProgress.percent}%`
                          : tr('正在下载…')
                        : tr('下载到本机')}
                    </span>
                  </button>
                )}

                {/* HTML Preview vs Source toggle + Open in System Browser */}
                {isHtmlFile && !isSensitiveLocked && (
              <>
                <div className="inline-flex rounded-lg border border-hairline bg-elevated p-0.5 text-[11px]">
                  <button
                    type="button"
                    title={tr('网页预览')}
                    onClick={() => setHtmlViewMode('preview')}
                    className={`inline-flex items-center gap-1 rounded-md px-1.5 @[480px]/files:px-2 py-0.5 font-medium cursor-pointer ${
                      htmlViewMode === 'preview'
                        ? 'bg-surface text-primary shadow-2xs'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    <Globe className="h-3 w-3" />
                    <span className="hidden @[480px]/files:inline">{tr('网页预览')}</span>
                  </button>
                  {fileData?.status === 'ok' && (
                    <button
                      type="button"
                      title={canEditActiveFile ? tr('编辑') : tr('源码')}
                      onClick={() => setHtmlViewMode('source')}
                      className={`inline-flex items-center gap-1 rounded-md px-1.5 @[480px]/files:px-2 py-0.5 font-medium cursor-pointer ${
                        htmlViewMode === 'source'
                          ? 'bg-surface text-primary shadow-2xs'
                          : 'text-secondary hover:text-primary'
                      }`}
                    >
                      {canEditActiveFile ? (
                        <Pencil className="h-3 w-3" />
                      ) : (
                        <Code2 className="h-3 w-3" />
                      )}
                      <span className="hidden @[480px]/files:inline">
                        {canEditActiveFile ? tr('编辑') : tr('源码')}
                      </span>
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  disabled={openingInBrowser || (fileData ? fileData.size > MAX_DOCUMENT_BYTES && !(isTauriDesktop() && !effectiveRemoteServer && fileData.machine === 'local') : false)}
                  onClick={() => void handleOpenHtmlInBrowser()}
                  title={tr('在系统默认浏览器中打开此 HTML（远端文件自动落盘至系统临时目录并定期清理）')}
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2 @[480px]/files:px-2.5 text-[11px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                >
                  <ExternalLink className="h-3 w-3" />
                  <span className="hidden @[480px]/files:inline">{openingInBrowser ? tr('打开中…') : tr('浏览器打开')}</span>
                </button>
              </>
            )}

            {/* Markdown Preview vs Source toggle */}
            {fileData?.status === 'ok' && fileData.isMarkdown && !isSensitiveLocked && (
              <div className="inline-flex rounded-lg border border-hairline bg-elevated p-0.5 text-[11px]">
                <button
                  type="button"
                  title={tr('预览')}
                  onClick={() => setMdViewMode('preview')}
                  className={`inline-flex items-center gap-1 rounded-md px-1.5 @[460px]/files:px-2 py-0.5 font-medium cursor-pointer ${
                    mdViewMode === 'preview'
                      ? 'bg-surface text-primary shadow-2xs'
                      : 'text-secondary hover:text-primary'
                  }`}
                >
                  <Eye className="h-3 w-3" />
                  <span className="hidden @[460px]/files:inline">{tr('预览')}</span>
                </button>
                <button
                  type="button"
                  title={canEditActiveFile ? tr('编辑') : tr('源码')}
                  onClick={() => setMdViewMode('source')}
                  className={`inline-flex items-center gap-1 rounded-md px-1.5 @[460px]/files:px-2 py-0.5 font-medium cursor-pointer ${
                    mdViewMode === 'source'
                      ? 'bg-surface text-primary shadow-2xs'
                      : 'text-secondary hover:text-primary'
                  }`}
                >
                  {canEditActiveFile ? (
                    <Pencil className="h-3 w-3" />
                  ) : (
                    <Code2 className="h-3 w-3" />
                  )}
                  <span className="hidden @[460px]/files:inline">
                    {canEditActiveFile ? tr('编辑') : tr('源码')}
                  </span>
                </button>
              </div>
            )}

            {/* Soft wrap toggle for text/code view */}
            {fileData?.status === 'ok' &&
              (!fileData.isMarkdown || mdViewMode === 'source') &&
              (!isHtmlFile || htmlViewMode === 'source') &&
              !isSensitiveLocked && (
                <button
                  type="button"
                  onClick={() => setSoftWrap((v) => !v)}
                  title={softWrap ? tr('关闭自动换行') : tr('开启自动换行')}
                  className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] transition-colors cursor-pointer ${
                    softWrap
                      ? 'border-accent bg-accent-soft text-primary'
                      : 'border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary'
                  }`}
                >
                  <WrapText className="h-3 w-3" />
                  <span className="hidden @[580px]/files:inline">{tr('换行')}</span>
                </button>
              )}

            {/* Copy content */}
            {fileData?.status === 'ok' &&
              typeof fileData.content === 'string' &&
              !isSensitiveLocked && (
                <button
                  type="button"
                  onClick={() => handleCopyText('content', effectiveContent)}
                  title={tr('复制文件全部文本内容')}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  {copiedFlag === 'content' ? (
                    <Check className="h-3 w-3 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span className="hidden @[620px]/files:inline">
                    {copiedFlag === 'content' ? tr('已复制') : tr('复制内容')}
                  </span>
                </button>
              )}

            {/* Copy absolute path */}
            {fileData?.absPath && (
              <button
                type="button"
                onClick={() => handleCopyText('path', fileData.absPath)}
                title={tr('复制绝对路径：{0}', fileData.absPath)}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                {copiedFlag === 'path' ? (
                  <Check className="h-3 w-3 text-emerald-500" />
                ) : (
                  <Link2 className="h-3 w-3" />
                )}
                <span className="hidden @[620px]/files:inline">
                  {copiedFlag === 'path' ? tr('已复制路径') : tr('路径')}
                </span>
              </button>
            )}

                {/* Jump back to Node terminal */}
                {!compact && activeScopeNode && (
                  <button
                    type="button"
                    onClick={() => onJumpToNode(activeScopeNode.id)}
                    title={tr('回到 {0} 终端窗口', nodeDisplayName(activeScopeNode))}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span className="hidden @[520px]/files:inline">{tr('终端')}</span>
                  </button>
                )}
              </>
            )}

            {(onPromoteToFullTab || onCloseSplit) && (
              <>
                <span className="mx-0.5 h-3.5 w-px bg-[var(--border-hairline)] shrink-0" />
                {onPromoteToFullTab && (
                  <button
                    type="button"
                    onClick={onPromoteToFullTab}
                    title={tr('在独立「文件」页签全屏打开')}
                    aria-label={tr('全屏打开文件')}
                    className="flex h-7 w-7 items-center justify-center rounded-lg text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                )}
                {onCloseSplit && (
                  <button
                    type="button"
                    onClick={onCloseSplit}
                    title={tr('关闭右侧分屏')}
                    aria-label={tr('关闭右侧分屏')}
                    className="flex h-7 w-7 items-center justify-center rounded-lg text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {showDownloadTip && selectedDownloadTarget && (
          <div className="relative z-10 h-0 shrink-0">
            <div className="muho-popover absolute right-3 top-2 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-lg border border-strong bg-surface px-3 py-1.5 text-xs text-secondary shadow-md">
              <button
                type="button"
                className="inline-flex items-center gap-1.5 hover:text-primary cursor-pointer"
                onClick={() => void handleDownloadFile(selectedDownloadTarget)}
              >
                <Download className="size-3.5" />{tr('在这里将远端文件保存到本机')}
              </button>
              <button type="button" aria-label={tr('关闭提示')} onClick={dismissDownloadTip} className="rounded p-1 hover:bg-elevated cursor-pointer">
                <X className="size-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Live remote file download progress bar */}
        {downloadProgress && !isGitMode && (
          <div className="shrink-0 border-b border-hairline bg-sky-500/8 px-3.5 py-2 text-[11.5px]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Download className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                <span
                  title={downloadProgress.destPath || downloadProgress.name}
                  className="truncate font-medium text-primary"
                >
                  {downloadProgress.phase === 'picking'
                    ? tr('正在选择保存位置…')
                    : downloadProgress.name}
                </span>
                {downloadProgress.phase === 'downloading' && (
                  <span className="shrink-0 font-mono-code text-[11px] text-secondary">
                    {formatByteSize(downloadProgress.loaded)}
                    {downloadProgress.total > 0 ? ` / ${formatByteSize(downloadProgress.total)}` : ''}
                    {downloadProgress.percent !== null ? ` (${downloadProgress.percent}%)` : ''}
                    {downloadProgress.speedBps > 0 ? ` · ${formatByteSize(downloadProgress.speedBps)}/s` : ''}
                  </span>
                )}
              </div>
              {downloadProgress.phase === 'downloading' && (
                <button
                  type="button"
                  onClick={handleCancelDownload}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <X className="h-3 w-3" />
                  {tr('取消下载')}
                </button>
              )}
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-hairline">
              <div
                className={`h-full rounded-full bg-sky-500 transition-[width] duration-150 ${
                  downloadProgress.phase === 'picking' || downloadProgress.percent === null
                    ? 'w-1/3 animate-pulse'
                    : ''
                }`}
                style={
                  downloadProgress.phase === 'downloading' && downloadProgress.percent !== null
                    ? { width: `${Math.max(2, downloadProgress.percent)}%` }
                    : undefined
                }
              />
            </div>
          </div>
        )}

        {/* Subtle browser-open / download feedback bar */}
        {browserNotice && !isGitMode && (
          <div className="shrink-0 flex items-center justify-between gap-2 border-b border-hairline bg-elevated/70 px-3.5 py-1.5 text-[11.5px] text-secondary">
            <span className="truncate">{browserNotice.message}</span>
            <div className="flex items-center gap-1.5 shrink-0">
              {browserNotice.savedPath && isTauriDesktop() && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const target = browserNotice.savedPath;
                      if (!target) return;
                      void invokeLocalOpenPath({ target }).catch((err) => {
                        flashBrowserNotice(
                          tr('无法在本机打开：{0}', err instanceof Error ? err.message : String(err)),
                        );
                      });
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-elevated cursor-pointer"
                  >
                    <ExternalLink className="h-3 w-3" />
                    {tr('打开文件')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const target = browserNotice.savedPath;
                      if (!target) return;
                      const sepIdx = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'));
                      const parentDir = sepIdx > 0 ? target.slice(0, sepIdx) : target;
                      void invokeLocalOpenPath({ target: parentDir }).catch((err) => {
                        flashBrowserNotice(
                          tr('无法在本机打开：{0}', err instanceof Error ? err.message : String(err)),
                        );
                      });
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                  >
                    <FolderOpen className="h-3 w-3" />
                    {tr('打开目录')}
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setBrowserNotice(null)}
                className="text-muted hover:text-primary cursor-pointer shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Inline Unsaved Changes Guard Banner */}
        {pendingDirtyAction && !isGitMode && (
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-[12px]">
            <div className="flex items-center gap-2 min-w-0 text-amber-800 dark:text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate font-medium">
                {tr('当前文件有未保存的修改，切换前是否保存？')}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={saveState === 'saving'}
                onClick={async () => {
                  const action = pendingDirtyAction;
                  const ok = await handleSaveFile();
                  if (ok) {
                    setPendingDirtyAction(null);
                    action();
                  }
                }}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-accent px-2.5 text-[11px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Save className="h-3 w-3" />
                {tr('保存并继续')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const action = pendingDirtyAction;
                  setDraftContent(null);
                  setSaveError(null);
                  setPendingDirtyAction(null);
                  action();
                }}
                className="inline-flex h-6 items-center rounded-md border border-rose-500/35 bg-rose-500/10 px-2 text-[11px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer"
              >
                {tr('放弃更改')}
              </button>
              <button
                type="button"
                onClick={() => setPendingDirtyAction(null)}
                className="inline-flex h-6 items-center rounded-md border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                {tr('取消')}
              </button>
            </div>
          </div>
        )}

        {/* Inline Save Conflict / Error Banner */}
        {saveError && !isGitMode && (
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-[12px]">
            <div className="flex items-center gap-2 min-w-0 text-rose-700 dark:text-rose-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate font-medium">
                {saveError.kind === 'conflict'
                  ? tr('此文件在磁盘上已被外部（如 Agent）修改，为避免覆盖已暂停保存')
                  : tr('保存失败：{0}', saveError.message)}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {saveError.kind === 'conflict' && (
                <>
                  <button
                    type="button"
                    disabled={saveState === 'saving'}
                    onClick={() => void handleSaveFile({ force: true })}
                    className="inline-flex h-6 items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 text-[11px] font-medium text-amber-900 dark:text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                  >
                    {tr('覆盖保存')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftContent(null);
                      setSaveError(null);
                      if (selectedFilePath) {
                        void openFile(scope, selectedFilePath, {
                          line: highlightLine ?? undefined,
                          forceSource: mdViewMode === 'source',
                          force: true,
                        });
                      }
                    }}
                    className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-surface px-2 text-[11px] text-primary hover:bg-elevated cursor-pointer"
                  >
                    <RefreshCw className="h-3 w-3" />
                    {tr('重新加载磁盘版本')}
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setSaveError(null)}
                aria-label={tr('关闭提示')}
                className="text-muted hover:text-primary cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Main Content Area */}
        <div className="flex-1 min-h-0 overflow-hidden bg-canvas">
          {isGitMode ? (
            <GitDiffViewer
              missionId={mission.id}
              diffData={diffData}
              loading={diffLoading}
              error={diffError}
              softWrap={softWrap}
              targetNodes={gitTargetNodes}
              defaultTargetNodeId={activeScopeNode?.id ?? gitTargetNodes[0]?.id ?? ''}
              comments={diffComments}
              onAddDiffComment={onAddDiffComment}
              onJumpToNode={onJumpToNode}
              onRetry={
                selectedDiffTarget
                  ? () => void openGitFileDiff(scope, selectedDiffTarget)
                  : undefined
              }
            />
          ) : !selectedFilePath ? (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-hairline bg-surface text-muted shadow-2xs">
                <FolderOpen className="h-5 w-5" />
              </div>
              <div className="mt-3 text-[14px] font-semibold text-primary">
                {tr('文件浏览与编辑')}
              </div>
              <div className="mt-1 max-w-md text-[12.5px] text-secondary">
                {tr('在左侧选择任意文本、代码或 Markdown 文件进行查看与编辑；当前视图锁定在')}{' '}
                <span className="font-mono-code text-primary">{rootDisplayPath || scope}</span>
                {activeMachine !== 'local' ? ` (${shortHost(activeMachine)})` : ''}。
              </div>
              {quickStartFiles.length > 0 && (
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  {quickStartFiles.map((qf) => (
                    <button
                      key={qf.path}
                      type="button"
                      onClick={() => void openFile(scope, qf.path)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-1.5 font-mono-code text-[12px] text-primary hover:bg-elevated transition-colors cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5 text-sky-500" />
                      {qf.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : fileLoading ? (
            <div className="flex h-full items-center justify-center text-[13px] text-muted">
              {tr('正在读取')} {selectedFilePath}…
            </div>
          ) : fileError ? (
            <div className="flex h-full items-center justify-center p-8">
              <div className="w-full max-w-md rounded-2xl border border-hairline bg-surface p-6 text-center shadow-2xs">
                <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-rose-500/10 text-rose-500">
                  {fileError.kind === 'symlink_outside_root' ||
                  fileError.kind === 'permission_denied' ? (
                    <Lock className="h-5 w-5" />
                  ) : (
                    <AlertTriangle className="h-5 w-5" />
                  )}
                </div>
                <div className="mt-3 text-[14px] font-semibold text-primary">
                  {fileError.kind === 'symlink_outside_root'
                    ? tr('软链超出当前根目录范围')
                    : fileError.kind === 'broken_symlink'
                      ? tr('软链已失效')
                      : fileError.kind === 'is_a_directory'
                        ? tr('外部路径是目录，暂不浏览')
                        : fileError.kind === 'permission_denied'
                        ? tr('无权限读取该文件')
                        : fileError.kind === 'machine_offline'
                          ? tr('远端执行机当前离线')
                          : tr('无法读取文件')}
                </div>
                <p className="mt-1.5 text-[12.5px] text-secondary break-words">
                  {fileError.message}
                </p>
                {fileError.kind !== 'symlink_outside_root' &&
                  fileError.kind !== 'broken_symlink' &&
                  fileError.kind !== 'is_a_directory' && (
                    <button
                      type="button"
                      onClick={() =>
                        void openFile(scope, selectedFileIsExternal ? '' : selectedFilePath, {
                          externalPath: selectedFileIsExternal ? selectedFilePath : undefined,
                          force: true,
                        })
                      }
                      className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-[12px] font-medium text-primary hover:bg-subtle cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {tr('重新加载')}
                    </button>
                  )}
              </div>
            </div>
          ) : !fileData ? null : isHtmlFile &&
            fileData.status === 'too_large' &&
            activeRawHtml?.loading ? (
            <div className="flex h-full items-center justify-center text-[13px] text-muted">
              {tr('正在加载 HTML 网页预览（')}{formatByteSize(fileData.size)}）…
            </div>
          ) : isHtmlFile &&
            fileData.status === 'too_large' &&
            effectiveHtmlContent !== null &&
            htmlViewMode === 'preview' ? (
            <HtmlPreviewViewer html={effectiveHtmlContent} title={fileData.name} />
          ) : fileData.status === 'too_large' ? (
            <div className="flex h-full items-center justify-center p-8">
              <div className="w-full max-w-lg rounded-2xl border border-hairline bg-surface p-6 shadow-2xs">
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/12 text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[14.5px] font-semibold text-primary">
                      {tr('文件过大，暂不在线渲染')}
                    </div>
                    <p className="mt-1 text-[12.5px] text-secondary">
                      {tr('当前文件体积为')}{' '}
                      <span className="font-mono-code font-semibold text-primary">
                        {formatByteSize(fileData.size)}
                      </span>
                      {tr('，超过在线只读预览上限（')}
                      {formatByteSize(isHtmlFile ? MAX_DOCUMENT_BYTES : fileData.maxPreviewBytes)}
                      ）。
                      {canOpenDrawing
                        ? tr('可使用上方工具栏将图纸保存到本机，用 Excalidraw 打开。')
                        : isDrawing ? tr('图纸超过 16 MiB 的传输上限，请使用 scp 复制到本机。')
                        : canDownloadSelectedFile
                          ? tr('可直接点击「下载到本机」保存到本地查看。')
                          : activeRawHtml?.error ? `（${activeRawHtml.error}）` : tr('请自行前往对应机器打开查看。')}
                    </p>
                  </div>
                </div>

                <div className="mt-4 space-y-1.5 rounded-xl border border-hairline bg-elevated/50 p-3 font-mono-code text-[11.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted">{tr('机器')}</span>
                    <span className="text-primary">{fileData.machine}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted">{tr('修改时间')}</span>
                    <span className="text-primary">{formatMtimeShort(fileData.mtimeMs)}</span>
                  </div>
                  <div className="pt-1 border-t border-hairline">
                    <div className="text-muted mb-0.5">{tr('路径')}</div>
                    <div className="break-all text-primary select-all">{fileData.absPath}</div>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  {selectedDownloadTarget && canDownloadSelectedFile && !canOpenDrawing && (
                    isDownloadingSelectedFile && downloadProgress?.phase === 'downloading' ? (
                      <button
                        type="button"
                        onClick={handleCancelDownload}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-[12px] font-medium text-rose-600 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                        {tr('取消下载')}
                        {downloadProgress.percent !== null ? ` (${downloadProgress.percent}%)` : ''}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={downloadingKey !== null}
                        onClick={() => void handleDownloadFile(selectedDownloadTarget)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {isDownloadingSelectedFile ? tr('正在选择保存位置…') : tr('下载到本机')}
                      </button>
                    )
                  )}
                  {isHtmlFile &&
                    (fileData.size <= MAX_DOCUMENT_BYTES ||
                      (isTauriDesktop() && !effectiveRemoteServer && fileData.machine === 'local')) && (
                      <button
                        type="button"
                        disabled={openingInBrowser}
                        onClick={() => void handleOpenHtmlInBrowser()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <Globe className="h-3.5 w-3.5" />
                        {openingInBrowser ? tr('打开中…') : tr('在浏览器中打开 HTML')}
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => handleCopyText('path', fileData.absPath)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-[12px] font-medium text-primary hover:bg-subtle cursor-pointer"
                  >
                    {copiedFlag === 'path' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedFlag === 'path' ? tr('已复制路径') : tr('复制完整路径')}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      handleCopyText(
                        'cmd',
                        buildRemoteInspectCommand(fileData.machine, fileData.absPath),
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                  >
                    {copiedFlag === 'cmd' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Terminal className="h-3.5 w-3.5" />
                    )}
                    {copiedFlag === 'cmd' ? tr('已复制命令') : tr('复制终端查看命令')}
                  </button>
                </div>
              </div>
            </div>
          ) : fileData.status === 'binary' ? (
            <div className="flex h-full items-center justify-center p-8">
              <div className="w-full max-w-md rounded-2xl border border-hairline bg-surface p-6 text-center shadow-2xs">
                <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-elevated text-muted">
                  <FileCode2 className="h-5 w-5" />
                </div>
                <div className="mt-3 text-[14px] font-semibold text-primary">
                  {tr('二进制文件暂不支持文本预览')}
                </div>
                <p className="mt-1 text-[12.5px] text-secondary">
                  {fileData.name} · {formatByteSize(fileData.size)} · {fileData.machine}
                </p>
                <div className="mt-3 rounded-lg border border-hairline bg-elevated/50 px-3 py-2 font-mono-code text-[11px] text-secondary break-all select-all">
                  {fileData.absPath}
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  {selectedDownloadTarget && (
                    isDownloadingSelectedFile && downloadProgress?.phase === 'downloading' ? (
                      <button
                        type="button"
                        onClick={handleCancelDownload}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-[12px] font-medium text-rose-600 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                        {tr('取消下载')}
                        {downloadProgress.percent !== null ? ` (${downloadProgress.percent}%)` : ''}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={downloadingKey !== null || !canDownloadSelectedFile}
                        onClick={() => void handleDownloadFile(selectedDownloadTarget)}
                        title={
                          canDownloadSelectedFile
                            ? tr('将远端文件下载到本机')
                            : tr(
                                '文件超过下载上限（{0}），请使用 scp 复制到本机',
                                formatByteSize(selectedMaxDownloadBytes),
                              )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {isDownloadingSelectedFile ? tr('正在选择保存位置…') : tr('下载到本机')}
                      </button>
                    )
                  )}
                  <button
                    type="button"
                    onClick={() => handleCopyText('path', fileData.absPath)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-[12px] font-medium text-primary hover:bg-subtle cursor-pointer"
                  >
                    {copiedFlag === 'path' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedFlag === 'path' ? tr('已复制路径') : tr('复制路径')}
                  </button>
                </div>
              </div>
            </div>
          ) : fileData.status === 'image' ? (
            <SandboxedStandaloneImage
              key={`${mission.id}:${scope}:${fileData.absPath}`}
              onImageMenu={(event, load) =>
                showFileContextMenu(event, {
                  openImage: load,
                  download: selectedDownloadTarget ?? undefined,
                })
              }
              missionId={mission.id}
              scope={scope}
              file={fileData}
              liveMode={liveMode}
            />
          ) : isSensitiveLocked ? (
            <div className="flex h-full items-center justify-center p-8">
              <div className="w-full max-w-md rounded-2xl border border-amber-500/30 bg-surface p-6 text-center shadow-2xs">
                <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/12 text-amber-600 dark:text-amber-400">
                  <ShieldAlert className="h-5 w-5" />
                </div>
                <div className="mt-3 text-[14px] font-semibold text-primary">
                  {tr('疑似包含敏感凭据或密钥')}
                </div>
                <p className="mt-1 text-[12.5px] text-secondary">
                  {tr('文件')} <span className="font-mono-code text-primary">{fileData.name}</span>{' '}
                  {tr('可能包含环境变量或密钥，默认已遮罩以防投屏/录屏误点泄露。')}
                </p>
                <button
                  type="button"
                  onClick={() => setRevealedSensitivePath(selectedFilePath)}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/12 px-3.5 py-1.5 text-[12px] font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/20 cursor-pointer"
                >
                  <Eye className="h-3.5 w-3.5" />
                  {tr('确认只读展开')}
                </button>
              </div>
            </div>
          ) : isHtmlFile && htmlViewMode === 'preview' ? (
            <HtmlPreviewViewer html={effectiveContent} title={fileData.name} />
          ) : fileData.isMarkdown && mdViewMode === 'preview' ? (
            <MarkdownFileViewer
              key={buildMarkdownScrollKey(
                mission.id,
                scope,
                fileData.isExternal ? fileData.absPath : fileData.path,
                Boolean(fileData.isExternal),
              )}
              content={effectiveContent}
              imageCache={markdownImages}
              missionId={mission.id}
              scope={scope}
              currentRelPath={fileData.isExternal ? fileData.absPath : fileData.path}
              isExternal={Boolean(fileData.isExternal)}
              liveMode={liveMode}
              active={active}
              anchor={targetAnchor}
              anchorNonce={anchorNonce}
              onNavigateRelativeFile={handleNavigateRelativeFile}
              onNavigateExternalFile={handleNavigateExternalFile}
            />
          ) : (
            <div className="flex h-full flex-col overflow-hidden">
              <div className="flex-1 min-h-0 overflow-hidden">
                <CodeEditor
                  docKey={editorDocKey}
                  value={effectiveContent}
                  filename={fileData.name}
                  language={fileData.language}
                  editable={canEditActiveFile}
                  softWrap={softWrap}
                  highlightLine={highlightLine}
                  highlightNonce={highlightNonce}
                  onChange={canEditActiveFile ? handleDraftChange : undefined}
                  onSave={canEditActiveFile ? () => void handleSaveFile() : undefined}
                  onCursorChange={setEditorCursor}
                  onComposingChange={setIsComposing}
                />
              </div>
              {isCodeEditorVisible && (
                <div className="flex h-6 shrink-0 items-center justify-between gap-3 border-t border-hairline bg-surface/70 px-3 font-mono-code text-[10.5px] text-muted select-none">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="font-medium text-secondary">{editorLanguage.label}</span>
                    <span>
                      Ln {editorCursor.line}, Col {editorCursor.col}
                      {editorCursor.selectionLength > 0
                        ? ` (${editorCursor.selectionLength})`
                        : ''}
                    </span>
                    <span className="hidden @[480px]/files:inline">UTF-8</span>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    {!canEditActiveFile ? (
                      <span className="text-muted">{tr('只读')}</span>
                    ) : (
                      <>
                        {saveState === 'saving' ? (
                          <span className="text-secondary">{tr('正在自动保存…')}</span>
                        ) : isDirty ? (
                          <span className="text-amber-600 dark:text-amber-400">
                            {autoSave ? tr('等待自动保存…') : tr('未保存 · ⌘S 保存')}
                          </span>
                        ) : saveState === 'saved' ? (
                          <span className="text-emerald-600 dark:text-emerald-400">
                            {tr('已保存到磁盘')}
                          </span>
                        ) : (
                          <span className="hidden @[540px]/files:inline text-muted/80">
                            {tr('⌘F 查找 · ⌘S 保存')}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={handleToggleAutoSave}
                          title={
                            autoSave
                              ? tr('自动保存已开启（停止输入片刻自动落盘，点击切换为手动保存）')
                              : tr('手动保存模式（按 ⌘S 保存，点击开启自动保存）')
                          }
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors cursor-pointer ${
                            autoSave
                              ? 'text-secondary hover:bg-elevated hover:text-primary'
                              : 'text-muted hover:bg-elevated hover:text-primary'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              autoSave ? 'bg-emerald-500' : 'bg-muted/50'
                            }`}
                          />
                          <span>{autoSave ? tr('自动保存') : tr('手动保存')}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default FilesTab;
