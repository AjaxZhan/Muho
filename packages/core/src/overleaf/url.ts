import { isIP } from 'node:net';
import { OverleafAdapterError } from './errors.ts';
import type { NormalizedOverleafProjectUrl } from './types.ts';

const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (isIP(host) === 4) return host.split('.')[0] === '127';
  if (isIP(host) === 6) {
    if (host === '::1' || /^(0{1,4}:){7}0{0,3}1$/.test(host) || host === '0:0:0:0:0:0:0:1') {
      return true;
    }
    const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped?.[1]) return mapped[1].split('.')[0] === '127';
    const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/);
    if (mappedHex?.[1]) return Number.parseInt(mappedHex[1], 16) >> 8 === 127;
  }
  return false;
}

export function isOverleafCloudHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'overleaf.com' || host.endsWith('.overleaf.com');
}

export interface NormalizeUrlOptions {
  /**
   * Allow plain `http://` for non-loopback self-hosted instances.
   * Loopback (`127.0.0.1`, `localhost`, `::1`) is always allowed for tests and local CE instances.
   */
  allowInsecureHttp?: boolean;
}

export function normalizeOverleafInstanceUrl(
  rawUrl: string,
  options: NormalizeUrlOptions = {},
): { instanceUrl: string; host: string; isLoopback: boolean; isOverleafCloud: boolean } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new OverleafAdapterError('invalid_url', 'Overleaf instance URL must not be empty.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OverleafAdapterError('invalid_url', 'Invalid Overleaf instance URL.');
  }
  if (parsed.username || parsed.password) {
    throw new OverleafAdapterError(
      'invalid_url',
      'Overleaf URL must not contain embedded username or password credentials.',
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new OverleafAdapterError(
      'invalid_url',
      `Unsupported URL protocol "${parsed.protocol}". Use https:// (or http:// on loopback).`,
    );
  }
  const loopback = isLoopbackHostname(parsed.hostname);
  if (parsed.protocol === 'http:' && !loopback && !options.allowInsecureHttp) {
    throw new OverleafAdapterError(
      'invalid_url',
      'Non-loopback Overleaf instances must use https:// unless insecure HTTP is explicitly enabled for self-hosted deployments.',
    );
  }
  if (parsed.search || parsed.hash) {
    throw new OverleafAdapterError(
      'invalid_url',
      'Overleaf instance URL must not include query parameters or fragments.',
    );
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath && cleanPath !== '') {
    throw new OverleafAdapterError(
      'invalid_url',
      'Overleaf instance URL must be an origin (for example https://www.overleaf.com).',
    );
  }
  const instanceUrl = `${parsed.protocol}//${parsed.host.toLowerCase()}`;
  return {
    instanceUrl,
    host: parsed.hostname.toLowerCase(),
    isLoopback: loopback,
    isOverleafCloud: isOverleafCloudHost(parsed.hostname),
  };
}

/**
 * Validates and normalizes a standard Overleaf project URL of the form
 * `<origin>/project/<24-hex-id>`.
 *
 * Rejects share/invite links (`/read/<token>`, `/edit/<token>`, `/join/...`),
 * arbitrary paths, query strings, fragments, and embedded credentials.
 */
export function normalizeOverleafProjectUrl(
  rawUrl: string,
  options: NormalizeUrlOptions = {},
): NormalizedOverleafProjectUrl {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new OverleafAdapterError('invalid_url', 'Overleaf project URL must not be empty.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OverleafAdapterError('invalid_url', 'Invalid Overleaf project URL.');
  }
  if (parsed.username || parsed.password) {
    throw new OverleafAdapterError(
      'invalid_url',
      'Overleaf project URL must not contain embedded credentials.',
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new OverleafAdapterError(
      'invalid_url',
      `Unsupported URL protocol "${parsed.protocol}". Use a standard Overleaf project URL.`,
    );
  }
  const loopback = isLoopbackHostname(parsed.hostname);
  if (parsed.protocol === 'http:' && !loopback && !options.allowInsecureHttp) {
    throw new OverleafAdapterError(
      'invalid_url',
      'Remote Overleaf project URLs must use https://.',
    );
  }
  if (parsed.search || parsed.hash) {
    throw new OverleafAdapterError(
      'invalid_url',
      'Standard Overleaf project URLs must not contain query tokens or fragments.',
    );
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length !== 2 || segments[0] !== 'project') {
    throw new OverleafAdapterError(
      'invalid_url',
      'Only standard /project/<24-hex-id> URLs are accepted; share or invite links are rejected.',
    );
  }
  const projectId = segments[1] ?? '';
  if (!OBJECT_ID_RE.test(projectId)) {
    throw new OverleafAdapterError(
      'invalid_url',
      'Invalid Overleaf project ID; expected a 24-character hexadecimal project ID.',
    );
  }

  const instanceUrl = `${parsed.protocol}//${parsed.host.toLowerCase()}`;
  const normalizedId = projectId.toLowerCase();
  return {
    instanceUrl,
    projectId: normalizedId,
    projectUrl: `${instanceUrl}/project/${normalizedId}`,
    host: parsed.hostname.toLowerCase(),
    isLoopback: loopback,
    isOverleafCloud: isOverleafCloudHost(parsed.hostname),
  };
}

export function isValidOverleafProjectId(projectId: string): boolean {
  return OBJECT_ID_RE.test(projectId.trim());
}
