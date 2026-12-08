import { describe, expect, test } from 'bun:test';
import { CreditController, DEFAULT_CREDIT_WINDOW } from '../src/credit.ts';

describe('@muho/hc-client CreditController', () => {
  test('replenishes CREDIT automatically once 50% of 256 KiB window is consumed', () => {
    const replenished: number[] = [];
    const ctrl = new CreditController({
      onReplenish: (bytes) => replenished.push(bytes),
    });

    expect(ctrl.windowBytes).toBe(DEFAULT_CREDIT_WINDOW);
    expect(ctrl.thresholdBytes).toBe(128 * 1024);

    ctrl.consume(64 * 1024);
    expect(replenished).toEqual([]);

    ctrl.consume(64 * 1024 - 1);
    expect(replenished).toEqual([]);

    ctrl.consume(1);
    expect(replenished).toEqual([128 * 1024]);
    expect(ctrl.pendingBytes).toBe(0);
    expect(ctrl.stats).toEqual({
      consumed: 128 * 1024,
      replenished: 128 * 1024,
      pending: 0,
      paused: false,
    });
  });

  test('exerts backpressure when paused and flushes accumulated credit on resume', () => {
    const replenished: number[] = [];
    const ctrl = new CreditController({
      windowBytes: 1000,
      onReplenish: (bytes) => replenished.push(bytes),
    });

    ctrl.pause();
    expect(ctrl.isPaused).toBe(true);

    ctrl.consume(400);
    ctrl.consume(350);
    expect(replenished).toEqual([]);
    expect(ctrl.pendingBytes).toBe(750);

    ctrl.resume();
    expect(ctrl.isPaused).toBe(false);
    expect(replenished).toEqual([750]);
    expect(ctrl.pendingBytes).toBe(0);
  });
});
