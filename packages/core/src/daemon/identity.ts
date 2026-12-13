import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { ServerIdentity } from '@muho/shared';
import { writeAtomicFile } from '../storage/mission-store.ts';

function defaultDisplayName(): string {
  const raw = hostname().trim();
  if (!raw) return 'muho-server';
  return raw.replace(/\.local$/i, '') || raw;
}

/**
 * Loads or generates the persistent canonical identity for this Muho machine/Server
 * at `$MUHO_HOME/identity.json` (ADR-0010 D1).
 */
export function loadOrCreateServerIdentity(
  muhoHome: string,
  options?: { displayName?: string },
): ServerIdentity {
  const identityPath = join(muhoHome, 'identity.json');
  if (existsSync(identityPath)) {
    try {
      const parsed = JSON.parse(readFileSync(identityPath, 'utf8')) as Partial<ServerIdentity>;
      if (
        typeof parsed.server_id === 'string' &&
        parsed.server_id.trim() &&
        typeof parsed.machine_id === 'string' &&
        parsed.machine_id.trim()
      ) {
        const displayName =
          options?.displayName?.trim() ||
          (typeof parsed.display_name === 'string' && parsed.display_name.trim()) ||
          defaultDisplayName();
        return {
          server_id: parsed.server_id.trim(),
          machine_id: parsed.machine_id.trim(),
          display_name: displayName,
        };
      }
    } catch {
      // Regenerate corrupted identity.json
    }
  }

  const fresh: ServerIdentity = {
    server_id: `srv_${randomBytes(12).toString('hex')}`,
    machine_id: `m_${randomBytes(12).toString('hex')}`,
    display_name: options?.displayName?.trim() || defaultDisplayName(),
  };

  writeAtomicFile(identityPath, `${JSON.stringify(fresh, null, 2)}\n`, { mode: 0o600 });
  return fresh;
}
