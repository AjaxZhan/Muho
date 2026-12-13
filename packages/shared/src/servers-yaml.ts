import { parse, stringify } from 'yaml';
import { type ServerProfile, type ServersConfig, ServersConfigSchema } from './schemas.ts';

export const BUILTIN_LOCAL_SERVER: ServerProfile = {
  id: 'local',
  name: '本机 (Local)',
  kind: 'local',
};

export function normalizeServersConfig(input?: Partial<ServersConfig> | null): ServersConfig {
  const parsed = ServersConfigSchema.parse({
    version: 1,
    active_server: input?.active_server ?? 'local',
    servers: input?.servers ?? [],
  });
  const hasLocal = parsed.servers.some((s) => s.id === 'local');
  const servers = hasLocal ? parsed.servers : [BUILTIN_LOCAL_SERVER, ...parsed.servers];
  const activeExists = servers.some((s) => s.id === parsed.active_server);
  return {
    version: 1,
    active_server: activeExists ? parsed.active_server : 'local',
    servers,
  };
}

export function parseServersYaml(raw: string): ServersConfig {
  const doc = parse(raw);
  if (!doc || typeof doc !== 'object') {
    return normalizeServersConfig();
  }
  return normalizeServersConfig(doc as Partial<ServersConfig>);
}

export function stringifyServersYaml(config: ServersConfig): string {
  const normalized = normalizeServersConfig(config);
  return stringify(normalized, { lineWidth: 120 });
}
