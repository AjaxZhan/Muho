import { describe, expect, test } from 'bun:test';
import {
  ACTIVITY_LIVE_DEBOUNCE_MS,
  ACTIVITY_REFRESH_INTERVAL_MS,
  buildEmptyActivity24h,
  createActivity24hRefreshController,
} from './Activity24hWidget';

function createManualClock() {
  let nextId = 1;
  const timeouts = new Map<number, { cb: () => void; ms: number }>();
  const intervals = new Map<number, { cb: () => void; ms: number }>();

  return {
    timeouts,
    intervals,
    setTimeoutFn: (cb: () => void, ms: number) => {
      const id = nextId++;
      timeouts.set(id, { cb, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (id: ReturnType<typeof setTimeout>) => {
      timeouts.delete(id as unknown as number);
    },
    setIntervalFn: (cb: () => void, ms: number) => {
      const id = nextId++;
      intervals.set(id, { cb, ms });
      return id as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalFn: (id: ReturnType<typeof setInterval>) => {
      intervals.delete(id as unknown as number);
    },
    fireAllTimeouts() {
      const pending = [...timeouts.entries()];
      timeouts.clear();
      for (const [, entry] of pending) entry.cb();
    },
    fireAllIntervals() {
      for (const [, entry] of [...intervals.entries()]) entry.cb();
    },
  };
}

describe('OPT-4 Activity24hWidget refresh controller', () => {
  test('pauses 30s polling while document is hidden and catches up immediately on visibility resume', async () => {
    const clock = createManualClock();
    let hidden = true;
    let fetchCount = 0;
    let successCount = 0;

    const controller = createActivity24hRefreshController({
      fetchActivity: async () => {
        fetchCount += 1;
        return buildEmptyActivity24h(1_700_000_000_000);
      },
      onSuccess: () => {
        successCount += 1;
      },
      isHidden: () => hidden,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
      setIntervalFn: clock.setIntervalFn,
      clearIntervalFn: clock.clearIntervalFn,
    });

    controller.start();
    // Mounted while hidden: initial fetch skipped, interval registered at 30s
    expect(fetchCount).toBe(0);
    expect(clock.intervals.size).toBe(1);
    expect([...clock.intervals.values()][0]?.ms).toBe(ACTIVITY_REFRESH_INTERVAL_MS);

    // 30s ticks while hidden do NOT fetch
    clock.fireAllIntervals();
    clock.fireAllIntervals();
    await Promise.resolve();
    expect(fetchCount).toBe(0);

    // Schedule a debounced liveSignature refresh while hidden, then become visible before it fires
    controller.scheduleDebouncedRefresh();
    expect(clock.timeouts.size).toBe(1);
    hidden = false;
    controller.handleVisibilityChange();
    // Visibility catch-up cancels the pending debounce timer and fetches immediately once
    expect(clock.timeouts.size).toBe(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchCount).toBe(1);
    expect(successCount).toBe(1);

    // 30s tick while visible fetches normally
    clock.fireAllIntervals();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchCount).toBe(2);
    expect(successCount).toBe(2);

    controller.dispose();
    expect(clock.intervals.size).toBe(0);
  });

  test('coalesces bursty liveSignature updates with trailing debounce and deduplicates in-flight requests', async () => {
    const clock = createManualClock();
    const resolvers: Array<(v: unknown) => void> = [];
    let fetchCount = 0;
    let successCount = 0;

    const controller = createActivity24hRefreshController({
      fetchActivity: () => {
        fetchCount += 1;
        return new Promise((resolve) => {
          resolvers.push(resolve);
        });
      },
      onSuccess: () => {
        successCount += 1;
      },
      isHidden: () => false,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
      setIntervalFn: clock.setIntervalFn,
      clearIntervalFn: clock.clearIntervalFn,
    });

    controller.start();
    expect(fetchCount).toBe(1);

    // Finish initial request
    resolvers.shift()?.(buildEmptyActivity24h(1_700_000_000_000));
    await new Promise((r) => setTimeout(r, 0));
    expect(successCount).toBe(1);

    // Burst of 5 rapid liveSignature changes coalesces into 1 trailing 1500ms timer
    for (let i = 0; i < 5; i += 1) {
      controller.scheduleDebouncedRefresh();
    }
    expect(clock.timeouts.size).toBe(1);
    expect([...clock.timeouts.values()][0]?.ms).toBe(ACTIVITY_LIVE_DEBOUNCE_MS);
    expect(fetchCount).toBe(1);

    // Fire trailing debounce -> launches request #2
    clock.fireAllTimeouts();
    expect(fetchCount).toBe(2);

    // While request #2 is still in flight:
    // - 30s periodic tick is skipped without queueing an extra run
    clock.fireAllIntervals();
    expect(fetchCount).toBe(2);

    // - Another liveSignature debounce firing while in flight does NOT launch concurrently,
    //   but schedules exactly ONE follow-up after #2 finishes
    controller.scheduleDebouncedRefresh();
    clock.fireAllTimeouts();
    controller.scheduleDebouncedRefresh();
    clock.fireAllTimeouts();
    expect(fetchCount).toBe(2);

    // Resolve request #2 -> triggers single follow-up request #3
    resolvers.shift()?.(buildEmptyActivity24h(1_700_000_000_000));
    await new Promise((r) => setTimeout(r, 0));
    expect(successCount).toBe(2);
    expect(fetchCount).toBe(3);

    // Disposing while request #3 is in flight suppresses stale onSuccess callback
    controller.dispose();
    resolvers.shift()?.(buildEmptyActivity24h(1_700_000_000_000));
    await new Promise((r) => setTimeout(r, 0));
    expect(successCount).toBe(2);
  });
});
