export type ThemeId = 'obsidian' | 'espresso' | 'nordic' | 'porcelain' | 'paper';

export type NodeStatus =
  | 'working'
  | 'need_human'
  | 'blocked'
  | 'idle'
  | 'done'
  | 'disconnected';

export type ReconcileState =
  | 'synced'
  | 'stopped'
  | 'missing'
  | 'drifted'
  | 'machine_offline'
  | 'orphaned';

export type HarnessClient = 'codex' | 'claude' | 'agy' | 'pi';

export type ConsoleTab = 'topology' | 'kanban' | 'diff' | 'audit';

export interface TerminalLine {
  id: string;
  time: string;
  kind:
    | 'prompt'
    | 'cmd'
    | 'stdout'
    | 'stderr'
    | 'agent'
    | 'muho'
    | 'tool'
    | 'human'
    | 'warning'
    | 'success';
  text: string;
}

export interface QueuedMessage {
  id: string;
  from: string;
  text: string;
  timestamp: string;
  expectsReply: boolean;
  source: 'terminal' | 'diff_comment' | 'agent';
  meta?: string;
}

export interface SessionMirrorEvent {
  lineOffset: number;
  timestamp: string;
  type: 'session_meta' | 'tool_call' | 'tool_result' | 'assistant' | 'mcp_comm' | 'user';
  summary: string;
  rawJson: string;
}

export interface DiffLine {
  lineNumOld: number | null;
  lineNumNew: number | null;
  type: 'context' | 'add' | 'del' | 'hunk';
  content: string;
}

export interface DiffFile {
  path: string;
  language: string;
  fileStatus: 'modified' | 'untracked' | 'added';
  additions: number;
  deletions: number;
  summary: string;
  lines: DiffLine[];
}

export interface DiffComment {
  id: string;
  missionId: string;
  nodeId: string;
  filePath: string;
  side: 'old' | 'new';
  lineNumber: number;
  content: string;
  timestamp: string;
  deliveryStatus: 'delivered' | 'queued' | 'steer';
}

export interface MuhoNode {
  id: string;
  description: string;
  parent: string | null;
  hc: {
    machine: string;
    space: string;
    tag: string;
    paneId: string | null;
  };
  workspace: {
    path: string;
    effectivePath?: string;
    inheritFrom?: string;
    isolation?: 'none' | 'git-worktree';
    description: string;
  };
  agent: {
    client: HarnessClient;
    sessionId: string;
    role: string;
    config?: {
      model?: string;
      effort?: string;
    };
  } | null;
  status: NodeStatus;
  statusReason?: string;
  reconcileState: ReconcileState;
  reconcileNote?: string;
  queuedMessages: QueuedMessage[];
  terminalLines: TerminalLine[];
  sessionMirror: SessionMirrorEvent[];
  diffs?: {
    lastTurn: DiffFile[];
    taskAll: DiffFile[];
  };
}

export type KanbanStatus = 'todo' | 'running' | 'review' | 'done';

export interface KanbanField {
  key: string;
  label: string;
  options?: string[];
  builtIn?: boolean;
}

export interface KanbanCard {
  id: string;
  title: string;
  status: KanbanStatus;
  priority: 'P0' | 'P1' | 'P2';
  assigneeNodeId: string | null;
  summary: string;
  updatedAt: string;
  version: number;
  customValues: Record<string, string>;
}

export type DeliveryType =
  | 'delegate'
  | 'queued'
  | 'delivered'
  | 'steer'
  | 'kanban'
  | 'reconcile';

export interface AuditEvent {
  id: string;
  timestamp: string;
  from: string;
  to: string;
  deliveryType: DeliveryType;
  summary: string;
  payload: Record<string, unknown>;
  hcTrace: {
    machine: string;
    pane: string;
    statusAtSend: string;
    action: string;
  };
  relatedNodeId?: string;
}

export interface InboxQuickAction {
  id: string;
  label: string;
  primary?: boolean;
  replyText: string;
  appendAgentsMd?: string;
  openDiffNodeId?: string;
  machineLoginTarget?: string;
}

export interface InboxItem {
  id: string;
  nodeId: string;
  escalatedFrom?: string;
  kind?: 'need_human' | 'machine_offline' | 'drift';
  title: string;
  summary: string;
  detail: string;
  severity: 'urgent' | 'confirm';
  timestamp: string;
  resolved: boolean;
  resolvedNote?: string;
  quickActions: InboxQuickAction[];
}

export interface KnowledgeLink {
  name: string;
  location: string;
}

export interface MetaAgentSession {
  client: HarnessClient;
  sessionId: string;
  model: string;
  effort: string;
  status: 'idle' | 'working';
  terminalLines: TerminalLine[];
}

export interface Mission {
  id: string;
  name: string;
  background: string;
  agentsMd: string;
  knowledge: KnowledgeLink[];
  metaAgent?: MetaAgentSession;
  nodes: MuhoNode[];
  kanbanFields: KanbanField[];
  kanbanCards: KanbanCard[];
  auditEvents: AuditEvent[];
  inboxItems: InboxItem[];
  createdAt: string;
}

export interface ToastNotice {
  id: string;
  title: string;
  description?: string;
  tone: 'info' | 'success' | 'warning';
  actionLabel?: string;
  onAction?: () => void;
}
