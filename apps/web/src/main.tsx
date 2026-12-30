import { tr } from './i18n';
import React, { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { getCachedDesktopBridge, isTauriDesktop } from './utils/desktopBridge';
import { tryReloadOnceForStaleChunk } from './utils/chunkReload';

declare global {
  interface Window {
    __MUHO_APP_MOUNTED__?: boolean;
    __MUHO_BOOT_ERRORS__?: string[];
  }
}

function invokeTauriCommand<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & {
    __TAURI_INTERNALS__?: {
      invoke?: <R = unknown>(c: string, a?: Record<string, unknown>) => Promise<R>;
    };
  };
  if (typeof w.__TAURI_INTERNALS__?.invoke !== 'function') return null;
  return w.__TAURI_INTERNALS__.invoke<T>(cmd, args);
}

interface BoundaryState {
  error: Error | null;
  componentStack: string;
  copiedLabel: string | null;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  BoundaryState
> {
  state: BoundaryState = {
    error: null,
    componentStack: '',
    copiedLabel: null,
  };

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const compStack = info.componentStack ?? '';
    this.setState({ componentStack: compStack });
    const stackText = [error.stack, compStack].filter(Boolean).join('\n\nComponent Stack:\n');
    const p = invokeTauriCommand('report_frontend_error', {
      message: `[react_error_boundary] ${error.name}: ${error.message}`,
      stack: stackText || null,
      url: typeof window !== 'undefined' ? window.location.href : null,
    });
    if (p) {
      void p.catch(() => {});
    }
  }

  private buildDiagnosticText(): string {
    const { error, componentStack } = this.state;
    const bridge = getCachedDesktopBridge();
    const bootErrors = window.__MUHO_BOOT_ERRORS__ ?? [];
    return [
      '=== Muho Frontend Crash Report ===',
      `Time: ${new Date().toISOString()}`,
      `URL: ${window.location.href}`,
      `UserAgent: ${navigator.userAgent}`,
      bridge
        ? `DesktopBridge: server=${bridge.activeServerId} (${bridge.activeServerMode}) remote=${bridge.isRemoteServer} window=${bridge.windowLabel}`
        : `DesktopBridge: ${isTauriDesktop() ? 'pending/unavailable' : 'browser'}`,
      `Error: ${error?.name ?? 'Error'}: ${error?.message ?? 'Unknown render error'}`,
      '',
      '--- JS Stack ---',
      error?.stack ?? '(none)',
      componentStack ? `\n--- React Component Stack ---${componentStack}` : '',
      bootErrors.length > 0 ? `\n--- Prior Window Errors ---\n${bootErrors.join('\n\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private handleCopyDiagnostics = async (): Promise<void> => {
    const text = this.buildDiagnosticText();
    try {
      const fullRes = invokeTauriCommand<string>('copy_desktop_diagnostics', { extra: text });
      if (fullRes) {
        await fullRes;
        this.setState({ copiedLabel: tr('已复制完整诊断日志（含桌面与 Server 日志）') });
        return;
      }
    } catch {
      // Fallback below
    }
    try {
      const clipRes = invokeTauriCommand('write_local_clipboard', { text });
      if (clipRes) {
        await clipRes;
        this.setState({ copiedLabel: tr('已复制前端崩溃日志') });
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        this.setState({ copiedLabel: tr('已复制前端崩溃日志') });
        return;
      }
    } catch {
      // Fallback below
    }
    this.setState({ copiedLabel: tr('请手动全选下方日志框复制') });
  };

  private handleSwitchLocal = (): void => {
    const p = invokeTauriCommand('switch_server', { serverId: 'local' });
    if (p) {
      void p.catch(() => window.location.reload());
    } else {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    const { error, copiedLabel } = this.state;
    if (!error) {
      return this.props.children;
    }
    const diagText = this.buildDiagnosticText();
    const isRemote = Boolean(getCachedDesktopBridge()?.isRemoteServer);

    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          background: '#0f1115',
          color: '#f4f4f6',
          fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
        }}
      >
        <div
          style={{
            maxWidth: 620,
            width: '100%',
            background: '#181b22',
            border: '1px solid rgba(255,255,255,0.12)',
            borderRadius: 14,
            padding: '22px 24px',
            boxShadow: '0 16px 40px rgba(0,0,0,0.35)',
          }}
        >
          <div style={{ fontSize: 16, fontWeight: 600, color: '#fb7185', marginBottom: 8 }}>
            {tr('Muho 界面渲染发生异常')}
          </div>
          <div style={{ fontSize: 13, lineHeight: 1.55, color: '#d4d4d8', marginBottom: 14 }}>
            {tr('前端组件抛出未捕获错误，已阻止白屏。请点击「复制诊断日志」发给开发者排查，或尝试重新加载界面。')}
          </div>
          <pre
            style={{
              margin: '0 0 16px',
              padding: 12,
              borderRadius: 8,
              background: 'rgba(0,0,0,0.38)',
              border: '1px solid rgba(255,255,255,0.08)',
              fontSize: 11.5,
              lineHeight: 1.45,
              maxHeight: 240,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              userSelect: 'text',
              color: '#e4e4e7',
            }}
          >
            {diagText}
          </pre>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              onClick={() => void this.handleCopyDiagnostics()}
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                border: 'none',
                background: '#f4f4f6',
                color: '#111215',
                fontSize: 13,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              {copiedLabel ?? tr('复制诊断日志')}
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                border: '1px solid rgba(255,255,255,0.18)',
                background: '#262a36',
                color: '#fff',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              {tr('重新加载界面')}
            </button>
            {isRemote && (
              <button
                type="button"
                onClick={this.handleSwitchLocal}
                style={{
                  padding: '8px 14px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.18)',
                  background: '#262a36',
                  color: '#fff',
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                {tr('切回本机 Server')}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}

if (
  typeof window !== 'undefined' &&
  '__TAURI_INTERNALS__' in window &&
  typeof navigator !== 'undefined' &&
  /Mac/i.test(navigator.platform || navigator.userAgent)
) {
  document.documentElement.classList.add('muho-macos-overlay');
}

window.__MUHO_APP_MOUNTED__ = true;

// Auto-reload once if a Vite dynamic preload hits a stale hashed asset after a Server rebuild.
window.addEventListener('vite:preloadError', (event) => {
  if (tryReloadOnceForStaleChunk()) {
    event.preventDefault();
  }
});

// Capture focus before React handlers, including autoFocus and fields in portals.
// WebKit can also change case through autocorrection on a physical keyboard.
document.addEventListener('focus', ({ target }) => {
  if (!(target instanceof HTMLTextAreaElement) &&
      !(target instanceof HTMLInputElement && (target.type === 'text' || target.type === 'search'))) {
    return;
  }
  if (!target.hasAttribute('autocapitalize')) target.setAttribute('autocapitalize', 'none');
  if (!target.hasAttribute('autocorrect')) target.setAttribute('autocorrect', 'off');
}, true);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>
);
