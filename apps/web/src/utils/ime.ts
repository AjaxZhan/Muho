/**
 * Guard window (ms) after `compositionend` during which macOS Safari/WKWebView
 * may emit a synthetic `keydown(Enter)` with `isComposing === false` and `keyCode === 13`
 * for the keystroke that actually committed the CJK IME candidate.
 */
export const IME_COMPOSITION_END_GUARD_MS = 100;

export interface ImeKeyEventLike {
  keyCode?: number;
  which?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
    which?: number;
  };
  isComposing?: boolean;
}

export function isImeComposingKeyEvent(
  event: ImeKeyEventLike,
  state?: {
    isComposing?: boolean;
    lastCompositionEndAt?: number;
    nowMs?: number;
  },
): boolean {
  if (event.isComposing || event.nativeEvent?.isComposing) return true;
  if (state?.isComposing) return true;
  const code = event.nativeEvent?.keyCode ?? event.keyCode ?? event.nativeEvent?.which ?? event.which;
  if (code === 229) return true;
  const lastEnd = state?.lastCompositionEndAt ?? 0;
  if (lastEnd > 0) {
    const now = state?.nowMs ?? Date.now();
    if (now - lastEnd >= 0 && now - lastEnd < IME_COMPOSITION_END_GUARD_MS) {
      return true;
    }
  }
  return false;
}
