export type DaemonConnectionState = 'demo' | 'connected' | 'reconnecting' | 'revoked';

export const DAEMON_RECONNECTED_EVENT = 'muho:daemon-reconnected';

const RECONNECT_BACKOFF_MS = [2000, 4000, 5000] as const;

export function isAuthRejectionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as { status?: unknown }).status;
  return status === 401 || status === 403;
}

export function resolveConnectionFailureState(params: {
  everConnected: boolean;
  isDesktop: boolean;
  isAuthRejected: boolean;
}): DaemonConnectionState {
  const { everConnected, isDesktop, isAuthRejected } = params;
  if (!everConnected && !isDesktop) {
    return 'demo';
  }
  return isAuthRejected ? 'revoked' : 'reconnecting';
}

export function nextReconnectDelayMs(attempt: number): number {
  const idx = Math.max(0, Math.min(attempt, RECONNECT_BACKOFF_MS.length - 1));
  return RECONNECT_BACKOFF_MS[idx] ?? 5000;
}

export function dispatchDaemonReconnectedEvent(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(DAEMON_RECONNECTED_EVENT));
}
