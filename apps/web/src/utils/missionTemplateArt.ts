import missionTemplatesArtUrl from '../assets/mission-templates.webp';

export const MISSION_TEMPLATE_ART_URL: string = missionTemplatesArtUrl;
export const MISSION_TEMPLATE_ART_WIDTH = 1774;
export const MISSION_TEMPLATE_ART_HEIGHT = 887;
export const MISSION_TEMPLATE_ART_RETRY_DELAYS_MS = [300, 900, 2000] as const;

let artReady = false;
let resolvedArtUrl: string = MISSION_TEMPLATE_ART_URL;
let inFlightWarmup: Promise<boolean> | null = null;
// Retain a reference to the pre-decoded image so the browser keeps its decoded bitmap warm.
let warmImageRef: HTMLImageElement | null = null;

export function buildMissionTemplateArtSrc(
  attempt: number,
  baseUrl: string = MISSION_TEMPLATE_ART_URL,
): string {
  if (attempt <= 0) {
    return baseUrl === MISSION_TEMPLATE_ART_URL ? resolvedArtUrl : baseUrl;
  }
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}retry=${attempt}`;
}

export function isMissionTemplateArtReady(): boolean {
  return artReady && (warmImageRef === null || (warmImageRef.complete && warmImageRef.naturalWidth > 0));
}

export function markMissionTemplateArtReady(loadedUrl?: string): void {
  artReady = true;
  if (loadedUrl && loadedUrl.trim()) {
    resolvedArtUrl = loadedUrl;
  }
}

export function resetMissionTemplateArtReady(): void {
  artReady = false;
  resolvedArtUrl = MISSION_TEMPLATE_ART_URL;
  warmImageRef = null;
}

export function preloadMissionTemplateArt(): Promise<boolean> {
  if (artReady) return Promise.resolve(true);
  if (typeof window === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve(false);
  }
  if (inFlightWarmup) return inFlightWarmup;

  inFlightWarmup = new Promise<boolean>((resolve) => {
    const img = new Image();
    img.decoding = 'async';

    const finish = (ok: boolean) => {
      img.onload = null;
      img.onerror = null;
      inFlightWarmup = null;
      if (ok) {
        artReady = true;
        resolvedArtUrl = MISSION_TEMPLATE_ART_URL;
        warmImageRef = img;
      }
      resolve(ok);
    };

    img.onload = () => {
      if (img.naturalWidth <= 0) {
        finish(false);
        return;
      }
      if (typeof img.decode === 'function') {
        void img.decode().then(
          () => finish(true),
          () => finish(true),
        );
      } else {
        finish(true);
      }
    };

    img.onerror = () => {
      finish(false);
    };

    img.src = MISSION_TEMPLATE_ART_URL;
    if (img.complete && img.naturalWidth > 0) {
      if (typeof img.decode === 'function') {
        void img.decode().then(
          () => finish(true),
          () => finish(true),
        );
      } else {
        finish(true);
      }
    }
  });

  return inFlightWarmup;
}

export function scheduleMissionTemplateArtWarmup(): () => void {
  if (artReady || typeof window === 'undefined') {
    return () => {};
  }
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  let cancelled = false;
  const run = () => {
    if (cancelled || artReady) return;
    void preloadMissionTemplateArt();
  };
  if (typeof win.requestIdleCallback === 'function') {
    const idleId = win.requestIdleCallback(run, { timeout: 2000 });
    return () => {
      cancelled = true;
      win.cancelIdleCallback?.(idleId);
    };
  }
  const timerId = window.setTimeout(run, 400);
  return () => {
    cancelled = true;
    window.clearTimeout(timerId);
  };
}
