import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomicFile } from '../storage/mission-store.ts';

export type NotificationEventType =
  | 'node_completed'
  | 'node_blocked'
  | 'node_error'
  | 'inbox_created'
  | 'operator_completed'
  | 'test';

export interface NotificationConfig {
  enabled: boolean;
  /** Shared sound preset, mapped to a system sound on Windows. Empty means silent. */
  sound: string;
  events: {
    nodeCompleted: boolean;
    nodeBlocked: boolean;
    nodeError: boolean;
    inboxCreated: boolean;
    operatorCompleted: boolean;
  };
}

export interface SystemNotificationPayload {
  type: NotificationEventType;
  title: string;
  subtitle?: string;
  body: string;
  missionId?: string;
  missionName?: string;
  nodeId?: string;
  dedupeKey?: string;
  bypassCooldown?: boolean;
}

export interface NotificationHistoryEntry {
  id: string;
  ts: number;
  type: NotificationEventType;
  title: string;
  subtitle: string | null;
  body: string;
  missionId: string | null;
  nodeId: string | null;
  delivered: boolean;
  error: string | null;
}

export interface NotificationStatusResponse {
  supported: boolean;
  platform: string;
  provider: 'desktop_native' | 'macos_osascript' | 'windows_sound' | 'unsupported';
  config: NotificationConfig;
  recent: NotificationHistoryEntry[];
}

export interface DesktopNotificationWirePayload {
  id: string;
  ts: number;
  type: NotificationEventType;
  title: string;
  subtitle: string;
  body: string;
  sound: string;
  missionId: string | null;
  nodeId: string | null;
}

export interface DesktopNotificationDispatcher {
  hasClients: () => boolean;
  dispatch: (payload: DesktopNotificationWirePayload) => boolean;
}

export type NotificationSenderFn = (input: {
  title: string;
  subtitle: string;
  body: string;
  sound: string;
}) => Promise<void>;

export interface SystemNotificationServiceOptions {
  muhoHome: string;
  platform?: NodeJS.Platform;
  cooldownMs?: number;
  sender?: NotificationSenderFn;
  desktopDispatcher?: DesktopNotificationDispatcher;
  /** Disables local OS fallback (e.g. macOS osascript) when running in `--headless` Server mode. */
  disableOsFallback?: boolean;
}

export const DEFAULT_NOTIFICATION_CONFIG: NotificationConfig = {
  enabled: true,
  sound: 'Glass',
  events: {
    nodeCompleted: true,
    nodeBlocked: true,
    nodeError: true,
    inboxCreated: true,
    operatorCompleted: true,
  },
};

export const MACOS_NOTIFICATION_SOUNDS = [
  'Glass',
  'Ping',
  'Pop',
  'Hero',
  'Submarine',
  'Basso',
  'Funk',
  'Purr',
  '',
] as const;

const MACOS_OSASCRIPT = [
  'on run argv',
  '  set bodyText to item 1 of argv',
  '  set titleText to item 2 of argv',
  '  set subtitleText to item 3 of argv',
  '  set soundName to item 4 of argv',
  '  if subtitleText is not "" and soundName is not "" then',
  '    display notification bodyText with title titleText subtitle subtitleText sound name soundName',
  '  else if subtitleText is not "" then',
  '    display notification bodyText with title titleText subtitle subtitleText',
  '  else if soundName is not "" then',
  '    display notification bodyText with title titleText sound name soundName',
  '  else',
  '    display notification bodyText with title titleText',
  '  end if',
  'end run',
].join('\n');

function sanitizeBannerText(raw: string | undefined | null, maxLen = 180): string {
  if (!raw) return '';
  const collapsed = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1)}…`;
}

async function sendMacOsNotification(input: {
  title: string;
  subtitle: string;
  body: string;
  sound: string;
}): Promise<void> {
  const proc = Bun.spawn(
    [
      'osascript',
      '-e',
      MACOS_OSASCRIPT,
      '--',
      input.body || input.title,
      input.title,
      input.subtitle,
      input.sound,
    ],
    {
      stdout: 'ignore',
      stderr: 'pipe',
    },
  );
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // Ignore already exited
    }
  }, 5_000);
  timer.unref?.();
  const [exitCode, errText] = await Promise.all([
    proc.exited,
    new Response(proc.stderr).text().catch(() => ''),
  ]).finally(() => {
    clearTimeout(timer);
  });
  if (timedOut) {
    throw new Error('osascript timed out after 5s');
  }
  if (exitCode !== 0) {
    throw new Error(
      `osascript exited with code ${exitCode}${errText.trim() ? `: ${errText.trim()}` : ''}`,
    );
  }
}

function isTestRuntime(): boolean {
  if (
    process.env.NODE_ENV === 'test' ||
    process.env.BUN_ENV === 'test' ||
    process.env.MUHO_DISABLE_OS_NOTIFICATIONS === '1'
  ) {
    return true;
  }
  return process.argv.some(
    (arg) => arg === 'test' || arg.endsWith('.test.ts') || arg.endsWith('.spec.ts'),
  );
}

async function sendNoopNotification(): Promise<void> {}

async function playWindowsSound(): Promise<void> {
  const { dlopen } = await import('bun:ffi');
  const user32 = dlopen('user32.dll', {
    MessageBeep: { args: ['u32'], returns: 'i32' },
  });
  try {
    // MB_ICONINFORMATION uses the user's Windows sound scheme.
    if (!user32.symbols.MessageBeep(0x40)) throw new Error('MessageBeep failed');
  } finally {
    user32.close();
  }
}

function localSender(platform: NodeJS.Platform): NotificationSenderFn | null {
  if (platform !== 'darwin' && platform !== 'win32') return null;
  if (isTestRuntime()) return sendNoopNotification;
  return platform === 'win32' ? playWindowsSound : sendMacOsNotification;
}

export class SystemNotificationService {
  private readonly configPath: string;
  private readonly platform: NodeJS.Platform;
  private readonly cooldownMs: number;
  private readonly sender: NotificationSenderFn | null;
  private readonly desktopDispatcher?: DesktopNotificationDispatcher;
  private config: NotificationConfig;
  private readonly lastSentByKey = new Map<string, number>();
  private readonly recent: NotificationHistoryEntry[] = [];
  private seq = 0;

  constructor(options: SystemNotificationServiceOptions) {
    this.configPath = join(options.muhoHome, 'notification-config.json');
    this.platform = options.platform ?? process.platform;
    this.cooldownMs = options.cooldownMs ?? 5_000;
    this.desktopDispatcher = options.desktopDispatcher;
    this.sender = options.sender ?? (options.disableOsFallback ? null : localSender(this.platform));
    this.config = this.loadConfig();
  }

  get supported(): boolean {
    return Boolean(this.desktopDispatcher?.hasClients()) || this.sender !== null;
  }

  get provider(): NotificationStatusResponse['provider'] {
    if (this.desktopDispatcher?.hasClients()) {
      return 'desktop_native';
    }
    if (!this.sender) return 'unsupported';
    if (this.platform === 'win32') return 'windows_sound';
    return this.platform === 'darwin' ? 'macos_osascript' : 'unsupported';
  }

  private loadConfig(): NotificationConfig {
    try {
      if (!existsSync(this.configPath)) {
        return {
          ...DEFAULT_NOTIFICATION_CONFIG,
          events: { ...DEFAULT_NOTIFICATION_CONFIG.events },
        };
      }
      const parsed = JSON.parse(readFileSync(this.configPath, 'utf8')) as Partial<NotificationConfig>;
      const ev = (parsed.events ?? {}) as Partial<NotificationConfig['events']>;
      return {
        enabled:
          typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_NOTIFICATION_CONFIG.enabled,
        sound: typeof parsed.sound === 'string' ? parsed.sound : DEFAULT_NOTIFICATION_CONFIG.sound,
        events: {
          nodeCompleted:
            typeof ev.nodeCompleted === 'boolean'
              ? ev.nodeCompleted
              : DEFAULT_NOTIFICATION_CONFIG.events.nodeCompleted,
          nodeBlocked:
            typeof ev.nodeBlocked === 'boolean'
              ? ev.nodeBlocked
              : DEFAULT_NOTIFICATION_CONFIG.events.nodeBlocked,
          nodeError:
            typeof ev.nodeError === 'boolean'
              ? ev.nodeError
              : DEFAULT_NOTIFICATION_CONFIG.events.nodeError,
          inboxCreated:
            typeof ev.inboxCreated === 'boolean'
              ? ev.inboxCreated
              : DEFAULT_NOTIFICATION_CONFIG.events.inboxCreated,
          operatorCompleted:
            typeof ev.operatorCompleted === 'boolean'
              ? ev.operatorCompleted
              : DEFAULT_NOTIFICATION_CONFIG.events.operatorCompleted,
        },
      };
    } catch {
      return {
        ...DEFAULT_NOTIFICATION_CONFIG,
        events: { ...DEFAULT_NOTIFICATION_CONFIG.events },
      };
    }
  }

  private saveConfig(): void {
    try {
      writeAtomicFile(this.configPath, `${JSON.stringify(this.config, null, 2)}\n`);
    } catch {
      // Best-effort persistence
    }
  }

  getStatus(): NotificationStatusResponse {
    return {
      supported: this.supported,
      platform: this.platform,
      provider: this.provider,
      config: {
        ...this.config,
        events: { ...this.config.events },
      },
      recent: this.recent.slice(0, 20),
    };
  }

  updateConfig(patch: {
    enabled?: boolean;
    sound?: string;
    events?: Partial<NotificationConfig['events']>;
  }): NotificationStatusResponse {
    this.config = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : this.config.enabled,
      sound: typeof patch.sound === 'string' ? patch.sound.trim() : this.config.sound,
      events: {
        nodeCompleted:
          typeof patch.events?.nodeCompleted === 'boolean'
            ? patch.events.nodeCompleted
            : this.config.events.nodeCompleted,
        nodeBlocked:
          typeof patch.events?.nodeBlocked === 'boolean'
            ? patch.events.nodeBlocked
            : this.config.events.nodeBlocked,
        nodeError:
          typeof patch.events?.nodeError === 'boolean'
            ? patch.events.nodeError
            : this.config.events.nodeError,
        inboxCreated:
          typeof patch.events?.inboxCreated === 'boolean'
            ? patch.events.inboxCreated
            : this.config.events.inboxCreated,
        operatorCompleted:
          typeof patch.events?.operatorCompleted === 'boolean'
            ? patch.events.operatorCompleted
            : this.config.events.operatorCompleted,
      },
    };
    this.saveConfig();
    return this.getStatus();
  }

  private isEventEnabled(type: NotificationEventType): boolean {
    if (type === 'test') return true;
    if (!this.config.enabled) return false;
    switch (type) {
      case 'node_completed':
        return this.config.events.nodeCompleted;
      case 'node_blocked':
        return this.config.events.nodeBlocked;
      case 'node_error':
        return this.config.events.nodeError;
      case 'inbox_created':
        return this.config.events.inboxCreated;
      case 'operator_completed':
        return this.config.events.operatorCompleted;
    }
  }

  private recordHistory(entry: NotificationHistoryEntry): void {
    this.recent.unshift(entry);
    if (this.recent.length > 30) {
      this.recent.length = 30;
    }
  }

  async notify(payload: SystemNotificationPayload): Promise<{
    delivered: boolean;
    skippedReason?: string;
    error?: string;
  }> {
    if (!this.isEventEnabled(payload.type)) {
      return { delivered: false, skippedReason: 'disabled' };
    }
    if (!this.supported) {
      return { delivered: false, skippedReason: 'unsupported_platform' };
    }
    if (this.provider === 'windows_sound' && !this.config.sound.trim()) {
      return { delivered: false, skippedReason: 'muted' };
    }

    const now = Date.now();
    const dedupeKey =
      payload.dedupeKey ??
      `${payload.type}:${payload.missionId ?? '-'}:${payload.nodeId ?? '-'}`;
    if (!payload.bypassCooldown && this.cooldownMs > 0) {
      // Prune expired cooldown entries to keep map bounded over long uptimes
      if (this.lastSentByKey.size > 256) {
        for (const [k, ts] of this.lastSentByKey) {
          if (now - ts >= this.cooldownMs) this.lastSentByKey.delete(k);
        }
      }
      const last = this.lastSentByKey.get(dedupeKey);
      if (last !== undefined && now - last < this.cooldownMs) {
        return { delivered: false, skippedReason: 'cooldown' };
      }
      this.lastSentByKey.set(dedupeKey, now);
    }

    const title = sanitizeBannerText(payload.title, 80) || 'Muho';
    const subtitle = sanitizeBannerText(payload.subtitle, 100);
    const body = sanitizeBannerText(payload.body, 180) || title;
    const sound = this.config.sound;

    this.seq += 1;
    const id = `ntf-${now.toString(36)}-${this.seq}`;
    try {
      const dispatchedToDesktop =
        this.desktopDispatcher?.hasClients() &&
        this.desktopDispatcher.dispatch({
          id,
          ts: now,
          type: payload.type,
          title,
          subtitle,
          body,
          sound,
          missionId: payload.missionId ?? null,
          nodeId: payload.nodeId ?? null,
        });
      if (!dispatchedToDesktop) {
        if (!this.sender) {
          return { delivered: false, skippedReason: 'unsupported_platform' };
        }
        if (this.platform === 'win32' && !sound.trim()) {
          return { delivered: false, skippedReason: 'muted' };
        }
        await this.sender({ title, subtitle, body, sound });
      }
      this.recordHistory({
        id,
        ts: now,
        type: payload.type,
        title,
        subtitle: subtitle || null,
        body,
        missionId: payload.missionId ?? null,
        nodeId: payload.nodeId ?? null,
        delivered: true,
        error: null,
      });
      return { delivered: true };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.recordHistory({
        id,
        ts: now,
        type: payload.type,
        title,
        subtitle: subtitle || null,
        body,
        missionId: payload.missionId ?? null,
        nodeId: payload.nodeId ?? null,
        delivered: false,
        error,
      });
      return { delivered: false, error };
    }
  }

  async sendTestNotification(): Promise<{
    delivered: boolean;
    skippedReason?: string;
    error?: string;
  }> {
    return this.notify({
      type: 'test',
      title: 'Muho · 测试通知',
      subtitle: '系统通知已就绪',
      body: '当任意 Mission 节点完成任务、受阻或需要人工介入时，你将在这里收到实时提醒。',
      bypassCooldown: true,
    });
  }
}
