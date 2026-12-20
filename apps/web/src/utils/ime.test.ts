import { describe, expect, test } from 'bun:test';
import { IME_COMPOSITION_END_GUARD_MS, isImeComposingKeyEvent } from './ime';

describe('isImeComposingKeyEvent', () => {
  test('blocks Enter when native isComposing or React composing ref is active', () => {
    expect(isImeComposingKeyEvent({ nativeEvent: { isComposing: true, keyCode: 13 } })).toBe(true);
    expect(isImeComposingKeyEvent({ isComposing: true, keyCode: 13 })).toBe(true);
    expect(
      isImeComposingKeyEvent(
        { nativeEvent: { isComposing: false, keyCode: 13 } },
        { isComposing: true },
      ),
    ).toBe(true);
  });

  test('blocks Enter when keyCode/which is 229 (IME processing key)', () => {
    expect(isImeComposingKeyEvent({ nativeEvent: { isComposing: false, keyCode: 229 } })).toBe(true);
    expect(isImeComposingKeyEvent({ keyCode: 229 })).toBe(true);
    expect(isImeComposingKeyEvent({ which: 229 })).toBe(true);
  });

  test('blocks synthetic WKWebView/Safari keydown immediately after compositionend', () => {
    const endAt = 1_000_000;
    expect(
      isImeComposingKeyEvent(
        { nativeEvent: { isComposing: false, keyCode: 13 } },
        { isComposing: false, lastCompositionEndAt: endAt, nowMs: endAt + 15 },
      ),
    ).toBe(true);
    expect(
      isImeComposingKeyEvent(
        { nativeEvent: { isComposing: false, keyCode: 13 } },
        {
          isComposing: false,
          lastCompositionEndAt: endAt,
          nowMs: endAt + IME_COMPOSITION_END_GUARD_MS + 10,
        },
      ),
    ).toBe(false);
  });

  test('allows normal Enter outside IME composition', () => {
    expect(
      isImeComposingKeyEvent(
        { nativeEvent: { isComposing: false, keyCode: 13 } },
        { isComposing: false, lastCompositionEndAt: 0, nowMs: 1_000_000 },
      ),
    ).toBe(false);
  });
});
