import { tr, type Locale } from '../i18n';
export interface DesktopBridgeInfo {
  apiVersion: number;
  clientMachineId: string;
  clientDisplayName: string;
  activeServerId: string;
  activeServerName: string;
  activeServerMode: 'local' | 'ssh-tunnel' | 'direct' | string;
  isRemoteServer: boolean;
  windowLabel: string;
  windowId: string;
  capabilities: string[];
}

export type ServerTransportConfig =
  | { mode: 'ssh-tunnel'; ssh_host: string; remote_port?: number }
  | { mode: 'direct'; url: string; tls_sha256?: string | null };

export interface ServerProfileConfig {
  id: string;
  name: string;
  kind: 'local' | 'remote';
  transport?: ServerTransportConfig;
  credential_ref?: string;
  server_id?: string;
  machine_id?: string;
  display_name?: string;
}

export interface ServersConfigPayload {
  version: number;
  active_server: string;
  servers: ServerProfileConfig[];
}

type TauriInvokeFn = <T = unknown>(cmd: string, args?: Record<string, unknown> | ArrayBuffer) => Promise<T>;

function getTauriInvoke(): TauriInvokeFn | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & {
    __TAURI_INTERNALS__?: { invoke?: TauriInvokeFn };
  };
  return typeof w.__TAURI_INTERNALS__?.invoke === 'function' ? w.__TAURI_INTERNALS__.invoke : null;
}

let runtimeServerDisplayName: string | null = null;
let bridgeFetchPromise: Promise<DesktopBridgeInfo | null> | null = null;

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower === '0.0.0.0' ||
    lower === '::' ||
    lower === '[::]'
  );
}

export function setRuntimeServerDisplayName(name: string | null): void {
  runtimeServerDisplayName = name && name.trim() ? name.trim() : null;
}

export function getRuntimeServerDisplayName(): string | null {
  return runtimeServerDisplayName;
}

export function isTauriDesktop(): boolean {
  return getTauriInvoke() !== null;
}

export async function syncDesktopLocale(locale: Locale): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  // Older desktop clients can still display a localized remote Web UI.
  await invoke('set_ui_locale', { locale }).catch(() => {});
}

export function getCachedDesktopBridge(): DesktopBridgeInfo | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { __MUHO_DESKTOP_BRIDGE__?: DesktopBridgeInfo };
  return w.__MUHO_DESKTOP_BRIDGE__ ?? null;
}

export function isRemoteServerContext(): boolean {
  const bridge = getCachedDesktopBridge();
  if (bridge) {
    return Boolean(bridge.isRemoteServer);
  }
  if (!isTauriDesktop() && typeof window !== 'undefined' && window.location?.hostname) {
    return !isLoopbackHostname(window.location.hostname);
  }
  return false;
}

export function hasDesktopCapability(cap: string): boolean {
  return Boolean(getCachedDesktopBridge()?.capabilities?.includes(cap));
}

export interface ProxyTraffic {
  sent: number;
  received: number;
}

export async function getProxyTraffic(): Promise<ProxyTraffic | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  const totals = await invoke<ProxyTraffic>('get_proxy_traffic');
  return Number.isSafeInteger(totals?.sent) && Number.isSafeInteger(totals?.received)
    ? totals
    : null;
}

export async function fetchDesktopBridgeInfo(): Promise<DesktopBridgeInfo | null> {
  const cached = getCachedDesktopBridge();
  const invoke = getTauriInvoke();
  if (!invoke) return cached;
  try {
    const fresh = await invoke<DesktopBridgeInfo>('get_window_bridge_info');
    if (fresh && typeof window !== 'undefined') {
      (window as Window & { __MUHO_DESKTOP_BRIDGE__?: DesktopBridgeInfo }).__MUHO_DESKTOP_BRIDGE__ =
        fresh;
    }
    return fresh;
  } catch {
    return cached;
  }
}

/**
 * Resolves once the initial Desktop bridge info (including authoritative `windowId` and
 * `capabilities`) has been fetched from Rust IPC, or immediately outside Tauri.
 */
export function waitForDesktopBridge(): Promise<DesktopBridgeInfo | null> {
  const cached = getCachedDesktopBridge();
  if (cached || !isTauriDesktop()) {
    return Promise.resolve(cached);
  }
  if (!bridgeFetchPromise) {
    bridgeFetchPromise = fetchDesktopBridgeInfo().then((info) => {
      if (!info) {
        bridgeFetchPromise = null;
      }
      return info;
    });
  }
  return bridgeFetchPromise;
}

const FALLBACK_WINDOW_ID_KEY = 'muho_window_id_v1';

/**
 * Returns a stable per-window identifier sent on PTY WebSocket attach/reconnect so
 * reconnecting after sleep/network hiccup seamlessly inherits interactive control (ADR-0010 D3 §4).
 */
export function getStableWindowId(): string {
  const bridge = getCachedDesktopBridge();
  if (bridge?.windowId) return bridge.windowId;
  if (typeof window === 'undefined') return 'win-ssr';
  try {
    const existing = window.sessionStorage.getItem(FALLBACK_WINDOW_ID_KEY);
    if (existing) return existing;
    const fresh = `web-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
    window.sessionStorage.setItem(FALLBACK_WINDOW_ID_KEY, fresh);
    return fresh;
  } catch {
    return 'web-default';
  }
}

export async function invokeListServers(): Promise<ServersConfigPayload | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  return invoke<ServersConfigPayload>('list_servers');
}

export async function invokeSwitchServer(serverId: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error(tr('仅 Muho Desktop 支持切换 Server'));
  await invoke('switch_server', { serverId });
}

export async function invokeOpenServerWindow(serverId: string): Promise<string> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error(tr('仅 Muho Desktop 支持多窗口打开 Server'));
  return invoke<string>('open_server_window', { serverId });
}

export async function invokeAddServerSsh(params: {
  id: string;
  name?: string;
  sshHost: string;
  remotePort?: number;
  switchNow?: boolean;
}): Promise<ServerProfileConfig> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error(tr('仅 Muho Desktop 支持添加远端 Server'));
  return invoke<ServerProfileConfig>('add_server_ssh', params);
}

export async function invokeAddServerPair(params: {
  id: string;
  name?: string;
  pairingUri: string;
  switchNow?: boolean;
}): Promise<ServerProfileConfig> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error(tr('仅 Muho Desktop 支持配对远端 Server'));
  return invoke<ServerProfileConfig>('add_server_pair', params);
}

export async function invokeRemoveServer(serverId: string): Promise<ServersConfigPayload> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error(tr('仅 Muho Desktop 支持删除 Server'));
  return invoke<ServersConfigPayload>('remove_server', { serverId });
}

export async function invokeLocalClipboardWrite(text: string): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  try {
    await invoke('write_local_clipboard', { text });
    return true;
  } catch (err) {
    console.warn('[muho] write_local_clipboard IPC failed:', err);
    return false;
  }
}

export interface LocalClipboardImagePayload {
  mime: string;
  dataBase64: string;
  bytes: number;
}

export type LocalClipboardImageReadResult =
  | { kind: 'image'; payload: LocalClipboardImagePayload }
  | { kind: 'empty' }
  | { kind: 'unsupported'; message: string }
  | { kind: 'error'; message: string };

export function isUnsupportedDesktopIpcError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('not found') ||
    lower.includes('unknown command') ||
    lower.includes('not allowed') ||
    lower.includes('acl')
  );
}

export async function invokeLocalClipboardReadImage(): Promise<LocalClipboardImageReadResult> {
  const invoke = getTauriInvoke();
  if (!invoke) return { kind: 'empty' };
  try {
    const res = await invoke<LocalClipboardImagePayload | null>('read_local_clipboard_image');
    if (!res || typeof res.dataBase64 !== 'string' || !res.dataBase64) {
      return { kind: 'empty' };
    }
    return { kind: 'image', payload: res };
  } catch (err) {
    console.warn('[muho] read_local_clipboard_image IPC failed:', err);
    const message = err instanceof Error ? err.message : String(err);
    if (isUnsupportedDesktopIpcError(message)) {
      return { kind: 'unsupported', message };
    }
    return { kind: 'error', message };
  }
}

export async function invokeLocalOpenUrl(url: string): Promise<string> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('Desktop IPC unavailable');
  return invoke<string>('open_local_url', { url });
}

export interface PortForwardItem {
  id: string;
  serverId: string;
  serverName: string;
  targetMachine: string;
  targetPort: number;
  localPort: number;
  autoStart?: boolean;
  ipv6Bound: boolean;
  label?: string | null;
  status: 'active' | 'waiting' | 'auth_error' | 'error' | string;
  lastError?: string | null;
  reassignedFrom?: number | null;
  conflictOwner?: string | null;
  conflictReason?: string | null;
  activeConnections: number;
  createdAt: number;
}

export interface ParsedLoopbackHttpUrl {
  protocol: 'http:' | 'https:';
  port: number;
  pathSuffix: string;
}

export function parseLoopbackHttpUrl(rawUrl: string): ParsedLoopbackHttpUrl | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!isLoopbackHostname(parsed.hostname)) return null;
    const portNum = parsed.port
      ? Number.parseInt(parsed.port, 10)
      : parsed.protocol === 'https:'
        ? 443
        : 80;
    if (!Number.isFinite(portNum) || portNum < 1 || portNum > 65535) return null;
    const pathSuffix = `${parsed.pathname || '/'}${parsed.search || ''}${parsed.hash || ''}`;
    return {
      protocol: parsed.protocol,
      port: portNum,
      pathSuffix,
    };
  } catch {
    return null;
  }
}

/**
 * Always formats forwarded URLs using `localhost` (never `127.0.0.1`) so external browsers
 * keep `127.0.0.1` local Muho session cookies strictly isolated from remote dev servers (ADR-0014 D4).
 */
export function buildLocalhostForwardUrl(
  localPort: number,
  protocol: 'http:' | 'https:' = 'http:',
  pathSuffix = '/',
): string {
  const normalizedSuffix =
    !pathSuffix || pathSuffix === '/' ? '' : pathSuffix.startsWith('/') ? pathSuffix : `/${pathSuffix}`;
  return `${protocol}//localhost:${localPort}${normalizedSuffix}`;
}

export async function invokeListPortForwards(): Promise<PortForwardItem[]> {
  const invoke = getTauriInvoke();
  if (!invoke) return [];
  const res = await invoke<PortForwardItem[]>('list_port_forwards');
  return Array.isArray(res) ? res : [];
}

export async function invokeStartPortForward(params: {
  serverId?: string;
  targetPort: number;
  localPort?: number;
  label?: string;
  targetMachine?: string;
  autoStart?: boolean;
}): Promise<PortForwardItem> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error(tr('仅 Muho Desktop 支持端口转发'));
  return invoke<PortForwardItem>('start_port_forward', {
    serverId: params.serverId,
    targetPort: params.targetPort,
    localPort: params.localPort,
    label: params.label,
    targetMachine: params.targetMachine,
    autoStart: params.autoStart,
  });
}

export async function invokeSetPortForwardAutoStart(id: string, enabled: boolean): Promise<PortForwardItem> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error(tr('仅 Muho Desktop 支持端口转发'));
  return invoke<PortForwardItem>('set_port_forward_auto_start', { id, enabled });
}

export async function invokeStopPortForward(id: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke('stop_port_forward', { id });
}

export async function invokeStopServerPortForwards(serverId: string): Promise<number> {
  const invoke = getTauriInvoke();
  if (!invoke) return 0;
  return invoke<number>('stop_server_port_forwards', { serverId });
}

export function subscribePortForwardsChanged(
  listener: (items: PortForwardItem[]) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (ev: Event) => {
    const detail = (ev as CustomEvent<unknown>).detail;
    if (Array.isArray(detail)) {
      listener(detail as PortForwardItem[]);
    }
  };
  window.addEventListener('muho:port-forwards-changed', handler);
  return () => window.removeEventListener('muho:port-forwards-changed', handler);
}

export async function invokeLocalOpenPath(params: {
  target: string;
  fallbackTarget?: string;
  cwd?: string;
}): Promise<{ ok: boolean; opened: string; line?: number | null; column?: number | null }> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('Desktop IPC unavailable');
  return invoke('open_local_path', params);
}

export async function invokeOpenTempImage(image: Blob): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error(tr('桌面端不可用'));
  const bytes = await image.arrayBuffer();
  try {
    await invoke('open_temp_image', bytes);
  } catch (err) {
    if (isUnsupportedDesktopIpcError(String(err))) {
      throw new Error(tr('请更新 Muho Desktop 后再打开图片'));
    }
    throw err;
  }
}

export async function invokeSaveExcalidrawCopy(name: string, content: string): Promise<string | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    return await invoke<string>('save_excalidraw_copy', { name, content });
  } catch (err) {
    if (isUnsupportedDesktopIpcError(String(err))) return null;
    throw err;
  }
}

export type PickDownloadDestinationResult =
  | { kind: 'selected'; token: string; path: string }
  | { kind: 'cancelled' }
  | { kind: 'unsupported' };

export async function invokePickDownloadDestination(
  suggestedName: string,
): Promise<PickDownloadDestinationResult> {
  const invoke = getTauriInvoke();
  if (!invoke) return { kind: 'unsupported' };
  try {
    const res = await invoke<{ token: string; path: string } | null>('pick_download_destination', {
      suggestedName: suggestedName || 'download',
    });
    if (!res || !res.token || !res.path) {
      return { kind: 'cancelled' };
    }
    return { kind: 'selected', token: res.token, path: res.path };
  } catch (err) {
    if (isUnsupportedDesktopIpcError(String(err))) {
      return { kind: 'unsupported' };
    }
    throw err;
  }
}

export async function invokeWriteDownloadChunk(
  token: string,
  chunk: Uint8Array,
  flags: 0 | 1 | 2,
): Promise<string | null> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('Desktop IPC unavailable');
  const tokenBytes = new TextEncoder().encode(token);
  const payload = new Uint8Array(7 + tokenBytes.byteLength + chunk.byteLength);
  // Magic header "MHD2" + flags (0=chunk, 1=finish, 2=abort) + big-endian uint16 token byte length
  payload[0] = 0x4d;
  payload[1] = 0x48;
  payload[2] = 0x44;
  payload[3] = 0x32;
  payload[4] = flags;
  const view = new DataView(payload.buffer);
  view.setUint16(5, tokenBytes.byteLength, false);
  payload.set(tokenBytes, 7);
  if (chunk.byteLength > 0) {
    payload.set(chunk, 7 + tokenBytes.byteLength);
  }
  return invoke<string | null>('write_download_chunk', payload.buffer);
}

export async function invokeSaveDownloadedFile(
  name: string,
  bytes: ArrayBuffer,
): Promise<string | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  const nameBytes = new TextEncoder().encode(name || 'download');
  const raw = new Uint8Array(bytes);
  const payload = new Uint8Array(8 + nameBytes.byteLength + raw.byteLength);
  // Magic header "MHD1" + big-endian uint32 filename byte length
  payload[0] = 0x4d;
  payload[1] = 0x48;
  payload[2] = 0x44;
  payload[3] = 0x31;
  const view = new DataView(payload.buffer);
  view.setUint32(4, nameBytes.byteLength, false);
  payload.set(nameBytes, 8);
  payload.set(raw, 8 + nameBytes.byteLength);
  try {
    return await invoke<string>('save_downloaded_file', payload.buffer);
  } catch (err) {
    if (isUnsupportedDesktopIpcError(String(err))) return null;
    throw err;
  }
}

export type OpenTempHtmlResult =
  | { kind: 'opened'; path: string }
  | { kind: 'unsupported'; message: string }
  | { kind: 'error'; message: string };

export async function invokeOpenTempHtmlInBrowser(params: {
  name: string;
  html: string;
  sourceKey?: string;
}): Promise<OpenTempHtmlResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return { kind: 'unsupported', message: 'Desktop IPC unavailable' };
  }
  try {
    const path = await invoke<string>('open_temp_html_in_browser', {
      name: params.name,
      html: params.html,
      sourceKey: params.sourceKey,
    });
    return { kind: 'opened', path };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isUnsupportedDesktopIpcError(message)) {
      return { kind: 'unsupported', message };
    }
    return { kind: 'error', message };
  }
}
