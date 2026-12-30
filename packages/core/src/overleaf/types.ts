export type OverleafRuntimeMode = 'auto' | 'embedded-sdk' | 'isolated-node';

export type ResolvedOverleafRuntimeMode = 'embedded-sdk' | 'isolated-node';

export interface OverleafRuntimeProbe {
  selectedMode: ResolvedOverleafRuntimeMode | null;
  bunVersion: string | null;
  nodeCompatVersion: string;
  isCompiledBinary: boolean;
  embeddedSdkAvailable: boolean;
  embeddedSdkBlocker: string | null;
  nodeBinaryAvailable: boolean;
  nodeBinaryVersion: string | null;
  nodeMeetsFloor: boolean;
  workerScriptAvailable: boolean;
  olcliVersion: string;
  desktopCompatibilityNote: string;
}

export type OverleafCredentialSource =
  | 'muho_store'
  | 'existing_olcli_config'
  | 'existing_olauth'
  | 'env'
  | 'ephemeral_cookie';

export type OverleafAuthMethod = 'reuse_existing' | 'browser_login' | 'cookie_import';

export interface OverleafCredentialScope {
  machine: string;
  instanceUrl: string;
  accountKey?: string;
}

export interface OverleafCredentialInput {
  cookie: string;
  cookieName?: string;
  source: OverleafCredentialSource;
  configPath?: string | null;
}

export interface OverleafAccountIdentity {
  accountEmail: string | null;
  accountUserId: string | null;
}

export interface SanitizedOverleafAccount {
  instanceUrl: string;
  accountEmail: string | null;
  accountUserId: string | null;
  accountFingerprint: string;
  maskedCookie: string;
  cookieName: string;
  credentialSource: OverleafCredentialSource;
  configPath: string | null;
  configModeOctal: string | null;
  plaintextRiskNote: string | null;
}

export type OverleafErrorCode =
  | 'not_signed_in'
  | 'session_expired'
  | 'permission_denied'
  | 'interstitial_blocked'
  | 'empty_list_unverified'
  | 'project_not_found'
  | 'account_mismatch'
  | 'rate_limited'
  | 'network_error'
  | 'server_error'
  | 'timeout'
  | 'ot_conflict'
  | 'ot_unsupported_format'
  | 'browser_unavailable'
  | 'login_cancelled'
  | 'runtime_incompatible'
  | 'invalid_url'
  | 'unknown';

export type OverleafRecoveryAction =
  | 'ok'
  | 'reauth_bound_node'
  | 'reverify_permission'
  | 'wait_network_retry'
  | 'cooldown_rate_limit'
  | 'preserve_and_warn'
  | 'pause_account_switch'
  | 'rebind_required';

export interface OverleafErrorInfo {
  code: OverleafErrorCode;
  message: string;
  httpStatus?: number;
  retryable: boolean;
  recoveryAction: OverleafRecoveryAction;
  preserveBinding: boolean;
  preserveForm: boolean;
  requiresReauth: boolean;
  requiresReadback: boolean;
  cooldownUntilMs?: number;
  detail?: string;
}

export type OverleafProjectPermission =
  | 'owner'
  | 'readAndWrite'
  | 'readAndReview'
  | 'readOnly'
  | 'unknown';

export interface NormalizedOverleafProjectUrl {
  instanceUrl: string;
  projectId: string;
  projectUrl: string;
  host: string;
  isLoopback: boolean;
  isOverleafCloud: boolean;
}

export interface OverleafSessionStatus {
  ok: boolean;
  signedIn: boolean;
  instanceUrl: string;
  runtimeMode: ResolvedOverleafRuntimeMode | null;
  account: SanitizedOverleafAccount | null;
  projectCount: number | null;
  emptyListSuspicious: boolean;
  requiresUserAccountChoice: boolean;
  expectedAccount?: OverleafAccountIdentity | null;
  error?: OverleafErrorInfo;
}

export interface OverleafProjectVerification {
  ok: boolean;
  instanceUrl: string;
  projectId: string;
  projectUrl: string;
  runtimeMode: ResolvedOverleafRuntimeMode | null;
  projectName: string | null;
  rootDocId: string | null;
  docCount: number;
  fileCount: number;
  permission: OverleafProjectPermission;
  canEdit: boolean;
  account: SanitizedOverleafAccount | null;
  preserveBinding: boolean;
  requiresReauth: boolean;
  requiresReadback: boolean;
  requiresUserAccountChoice: boolean;
  expectedAccount?: OverleafAccountIdentity | null;
  error?: OverleafErrorInfo;
}

export interface OverleafProjectEntry {
  id: string;
  path: string;
  type: 'doc' | 'file';
}

export interface OverleafProjectSnapshot {
  projectId: string;
  name: string;
  rootDocId: string | null;
  entries: OverleafProjectEntry[];
  permissionsLevel: OverleafProjectPermission;
}

export interface OverleafDocSnapshot {
  docId: string;
  path: string;
  content: string;
  version: number;
  type: 'sharejs-text-ot' | 'history-ot';
  permissionsLevel: OverleafProjectPermission;
}

export interface OverleafEditPlan {
  docId: string | null;
  path: string;
  willCreate: boolean;
  version: number | null;
  type: 'sharejs-text-ot' | 'history-ot';
  permissionsLevel: OverleafProjectPermission;
  changed: boolean;
  opCount: number;
  batchCount: number;
  before: string;
  after: string;
  diff: string;
  mergedRemoteChanges: boolean;
}

export interface OverleafBrowserCookie {
  name: string;
  value: string;
  domain: string;
}

export interface OverleafCdpTransport {
  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>;
  close(): void;
}

export interface OverleafRunningBrowser {
  cdp: OverleafCdpTransport;
  exited: Promise<void>;
  stop(): Promise<void>;
}

export type OverleafStartBrowser = (
  profileDir: string,
  loginUrl: string,
  signal: AbortSignal,
) => Promise<OverleafRunningBrowser>;

export interface OverleafBrowserLoginOptions {
  instanceUrl: string;
  cookieName?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  pollMs?: number;
  recheckMs?: number;
  tmpRoot?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  startBrowser?: OverleafStartBrowser;
  onProfileCreated?: (profileDir: string) => void;
  expectedAccount?: OverleafAccountIdentity;
  /**
   * Optional persistence target in Muho's isolated credential store.
   * Raw cookies are never returned to UI callers when persisted here.
   */
  persistScope?: OverleafCredentialScope;
}

export interface OverleafBrowserLoginResult {
  ok: boolean;
  cancelled: boolean;
  instanceUrl: string;
  account: SanitizedOverleafAccount | null;
  /**
   * Only populated when `persistScope` is omitted so server-side callers can
   * pass the validated cookie into their own secret backend. Never forward to
   * Web UI, Mission files, Agent env, or logs.
   */
  ephemeralCredential?: OverleafCredentialInput;
  preserveForm: boolean;
  preserveBinding: boolean;
  requiresUserAccountChoice: boolean;
  error?: OverleafErrorInfo;
}

export type OverleafWriteReconcileDecision =
  | 'verified'
  | 'verified-new-draft'
  | 'rebind-required'
  | 'verify-later'
  | 'offer-retry'
  | 'new-approval'
  | 'manual-review'
  | 'preview-merge'
  | 'conflict';

export interface OverleafWriteReconcileInput {
  accountMatches?: boolean;
  targetMatches?: boolean;
  remote: string | undefined;
  base: string;
  approved: string;
  current: string;
  binary?: boolean;
  docVersionMoved?: boolean;
}

export interface OverleafMergeConflict {
  baseStartLine: number;
  baseEndLine: number;
  baseText: string;
  localText: string;
  remoteText: string;
}

export interface OverleafWriteReconcileResult {
  decision: OverleafWriteReconcileDecision;
  mergedText?: string;
  hadRemoteChanges?: boolean;
  conflicts?: OverleafMergeConflict[];
}

export interface OverleafRequestBase {
  instanceUrl: string;
  credential: OverleafCredentialInput;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface OverleafVerifySessionRequest extends OverleafRequestBase {
  expectedAccount?: OverleafAccountIdentity;
}

export interface OverleafVerifyProjectRequest extends OverleafRequestBase {
  projectUrlOrId: string;
  requireEditPermission?: boolean;
  expectedAccount?: OverleafAccountIdentity;
}

export interface OverleafProjectOpRequest extends OverleafRequestBase {
  projectId: string;
}

export interface OverleafReadDocRequest extends OverleafProjectOpRequest {
  filePath: string;
}

export interface OverleafPlanDocEditRequest extends OverleafProjectOpRequest {
  filePath: string;
  content: string;
  baseContent?: string;
  createIfMissing?: boolean;
}

export interface OverleafDownloadPdfRequest extends OverleafProjectOpRequest {
  resourcePath?: string;
}
