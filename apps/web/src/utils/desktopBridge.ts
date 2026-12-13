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

type TauriInvokeFn = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

function getTauriInvoke(): TauriInvokeFn | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & {
    __TAURI_INTERNALS__?: { invoke?: TauriInvokeFn };
  };
  return typeof w.__TAURI_INTERNALS__?.invoke === 'function' ? w.__TAURI_INTERNALS__.invoke : null;
}

export function isTauriDesktop(): boolean {
  return getTauriInvoke() !== null;
}

export function getCachedDesktopBridge(): DesktopBridgeInfo | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { __MUHO_DESKTOP_BRIDGE__?: DesktopBridgeInfo };
  return w.__MUHO_DESKTOP_BRIDGE__ ?? null;
}

export function isRemoteServerContext(): boolean {
  return Boolean(getCachedDesktopBridge()?.isRemoteServer);
}

export function hasDesktopCapability(cap: string): boolean {
  return Boolean(getCachedDesktopBridge()?.capabilities?.includes(cap));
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
  if (!invoke) throw new Error('仅 Muho Desktop 支持切换 Server');
  await invoke('switch_server', { serverId });
}

export async function invokeOpenServerWindow(serverId: string): Promise<string> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('仅 Muho Desktop 支持多窗口打开 Server');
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
  if (!invoke) throw new Error('仅 Muho Desktop 支持添加远端 Server');
  return invoke<ServerProfileConfig>('add_server_ssh', params);
}

export async function invokeAddServerPair(params: {
  id: string;
  name?: string;
  pairingUri: string;
  switchNow?: boolean;
}): Promise<ServerProfileConfig> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('仅 Muho Desktop 支持配对远端 Server');
  return invoke<ServerProfileConfig>('add_server_pair', params);
}

export async function invokeRemoveServer(serverId: string): Promise<ServersConfigPayload> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('仅 Muho Desktop 支持删除 Server');
  return invoke<ServersConfigPayload>('remove_server', { serverId });
}

export async function invokeLocalClipboardWrite(text: string): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  try {
    await invoke('write_local_clipboard', { text });
    return true;
  } catch {
    return false;
  }
}

export async function invokeLocalOpenUrl(url: string): Promise<string> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('Desktop IPC unavailable');
  return invoke<string>('open_local_url', { url });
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
