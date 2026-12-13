import { describe, expect, test } from 'bun:test';
import {
  isAuthRejectionError,
  nextReconnectDelayMs,
  resolveConnectionFailureState,
} from './daemonConnection';

describe('daemonConnection state transitions', () => {
  test('browser without prior connection falls back to demo mode on failure', () => {
    expect(
      resolveConnectionFailureState({
        everConnected: false,
        isDesktop: false,
        isAuthRejected: false,
      }),
    ).toBe('demo');
    expect(
      resolveConnectionFailureState({
        everConnected: false,
        isDesktop: false,
        isAuthRejected: true,
      }),
    ).toBe('demo');
  });

  test('previously connected live session enters reconnecting on transient outage instead of demo', () => {
    expect(
      resolveConnectionFailureState({
        everConnected: true,
        isDesktop: false,
        isAuthRejected: false,
      }),
    ).toBe('reconnecting');
    expect(
      resolveConnectionFailureState({
        everConnected: true,
        isDesktop: true,
        isAuthRejected: false,
      }),
    ).toBe('reconnecting');
  });

  test('Tauri Desktop enters reconnecting even if initial health check hits a restarting server', () => {
    expect(
      resolveConnectionFailureState({
        everConnected: false,
        isDesktop: true,
        isAuthRejected: false,
      }),
    ).toBe('reconnecting');
  });

  test('auth rejection transitions live/desktop sessions to revoked so auto-reconnect halts', () => {
    expect(
      resolveConnectionFailureState({
        everConnected: true,
        isDesktop: false,
        isAuthRejected: true,
      }),
    ).toBe('revoked');
    expect(
      resolveConnectionFailureState({
        everConnected: false,
        isDesktop: true,
        isAuthRejected: true,
      }),
    ).toBe('revoked');
  });

  test('isAuthRejectionError recognizes HTTP 401 and 403 only', () => {
    expect(isAuthRejectionError(Object.assign(new Error('Unauthorized'), { status: 401 }))).toBe(true);
    expect(isAuthRejectionError(Object.assign(new Error('Forbidden'), { status: 403 }))).toBe(true);
    expect(isAuthRejectionError(Object.assign(new Error('Bad Gateway'), { status: 502 }))).toBe(false);
    expect(isAuthRejectionError(new Error('Failed to fetch'))).toBe(false);
    expect(isAuthRejectionError(null)).toBe(false);
  });

  test('nextReconnectDelayMs ramps up and caps at 5000ms', () => {
    expect(nextReconnectDelayMs(-1)).toBe(2000);
    expect(nextReconnectDelayMs(0)).toBe(2000);
    expect(nextReconnectDelayMs(1)).toBe(4000);
    expect(nextReconnectDelayMs(2)).toBe(5000);
    expect(nextReconnectDelayMs(10)).toBe(5000);
  });
});
