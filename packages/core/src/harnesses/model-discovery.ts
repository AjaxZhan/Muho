import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { HarnessClient } from '@muho/shared';
import { windowsHarnessArgv } from '../system/windows.ts';
import { resolveMcodeDataDir } from './harness-assets.ts';

export interface DiscoveredModelEntry {
  id: string;
  label?: string;
  supportedEfforts: string[];
  defaultEffort?: string;
  effortEmbedded?: boolean;
}

export interface HarnessModelDiscoveryResult {
  client: HarnessClient;
  available: boolean;
  source: string;
  defaultModel?: string;
  defaultEfforts: string[];
  models: DiscoveredModelEntry[];
  probedAt: number;
}

const CACHE_TTL_MS = 60_000;
const discoveryCache = new Map<string, HarnessModelDiscoveryResult>();

const AGY_EMBEDDED_EFFORT_RE = /-(none|low|medium|high|xhigh|max)$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI escape codes from CLI stdout
const ANSI_ESCAPE_RE = /\x1B\[[0-9;?]*[ -/]*[@-~]/g;

function stripAnsiAndSpinner(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => {
      const lastCr = line.includes('\r') ? (line.split('\r').pop() ?? '') : line;
      return lastCr.replace(ANSI_ESCAPE_RE, '').trim();
    })
    .filter(Boolean);
}

function parseTomlStringArray(raw: string): string[] {
  const results: string[] = [];
  const re = /"([^"]+)"|'([^']+)'/g;
  let m: RegExpExecArray | null = re.exec(raw);
  while (m) {
    const val = (m[1] ?? m[2] ?? '').trim();
    if (val) results.push(val);
    m = re.exec(raw);
  }
  return results;
}

function unquoteTomlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

async function execCliText(
  argv: string[],
  options?: { timeoutMs?: number; extraPathDirs?: string[] },
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const timeoutMs = options?.timeoutMs ?? 8_000;
  const basePath = process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin';
  const extra = (options?.extraPathDirs ?? []).filter((d) => d && !basePath.includes(d));
  const fullPath = extra.length > 0 ? [...extra, basePath].join(delimiter) : basePath;

  try {
    const command = process.platform === 'win32' ? windowsHarnessArgv(argv, fullPath) : argv;
    const proc = Bun.spawn(command, {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, PATH: fullPath, NO_COLOR: '1' },
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore kill race
      }
    }, timeoutMs);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    return { ok: exitCode === 0, stdout, stderr };
  } catch {
    return { ok: false, stdout: '', stderr: '' };
  }
}

export function parseAgyModelsOutput(raw: string): DiscoveredModelEntry[] {
  const lines = stripAnsiAndSpinner(raw);
  const models: DiscoveredModelEntry[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    if (
      line.startsWith('Fetching ') ||
      line.startsWith('Usage:') ||
      line.startsWith('Available ') ||
      line.startsWith('error:')
    ) {
      continue;
    }
    const match = /^([a-zA-Z0-9._:/-]+)(?:(?:\t+|\s{2,})(.+))?$/.exec(line);
    if (!match) continue;
    const id = match[1];
    const label = match[2]?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const embedded = AGY_EMBEDDED_EFFORT_RE.test(id);
    models.push({
      id,
      label: label && label !== id ? label : undefined,
      supportedEfforts: [],
      effortEmbedded: embedded || undefined,
    });
  }
  return models;
}

export function parseAgyHelpEfforts(helpRaw: string | null): string[] {
  if (helpRaw) {
    const m = /--effort[^\n]*\(([^)]+)\)/.exec(helpRaw);
    if (m?.[1]) {
      const vals = m[1]
        .split(/[|,\s]+/)
        .map((s) => s.trim())
        .filter((s) => /^[a-zA-Z0-9_-]+$/.test(s));
      if (vals.length > 0) return vals;
    }
  }
  return ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
}

export function parseCodexLocalCatalog(
  configToml: string | null,
  catalogJsonRaw: string | null,
): {
  defaultModel?: string;
  defaultEffort?: string;
  catalogPath?: string;
  defaultEfforts: string[];
  models: DiscoveredModelEntry[];
} {
  let defaultModel: string | undefined;
  let defaultEffort: string | undefined;
  let catalogPath: string | undefined;
  let desktopEfforts: string[] = [];

  if (configToml) {
    let section = '';
    for (const rawLine of configToml.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('[')) {
        section = line.replace(/^\[+|\]+$/g, '').trim();
        continue;
      }
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim();
      if (!section) {
        if (key === 'model') defaultModel = unquoteTomlValue(val);
        else if (key === 'model_reasoning_effort') defaultEffort = unquoteTomlValue(val);
        else if (key === 'model_catalog_json') catalogPath = unquoteTomlValue(val);
      } else if (section === 'desktop' && key === 'enabled-reasoning-efforts') {
        desktopEfforts = parseTomlStringArray(val);
      }
    }
  }

  const defaultEfforts =
    desktopEfforts.length > 0 ? desktopEfforts : ['low', 'medium', 'high', 'xhigh', 'max'];
  const models: DiscoveredModelEntry[] = [];
  const seen = new Set<string>();

  if (catalogJsonRaw) {
    try {
      const parsed = JSON.parse(catalogJsonRaw) as {
        models?: Array<{
          slug?: string;
          id?: string;
          display_name?: string;
          default_reasoning_level?: string | null;
          supported_reasoning_levels?: Array<string | { effort?: string }>;
        }>;
      };
      for (const item of parsed.models ?? []) {
        const id = (item.slug ?? item.id ?? '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const supportedEfforts = (item.supported_reasoning_levels ?? [])
          .map((lv) => (typeof lv === 'string' ? lv : (lv?.effort ?? '')))
          .map((s) => s.trim())
          .filter(Boolean);
        models.push({
          id,
          label: item.display_name?.trim() || undefined,
          supportedEfforts: supportedEfforts.length > 0 ? supportedEfforts : defaultEfforts,
          defaultEffort: item.default_reasoning_level?.trim() || undefined,
        });
      }
    } catch {
      // ignore malformed catalog json
    }
  }

  if (defaultModel && !seen.has(defaultModel)) {
    models.unshift({
      id: defaultModel,
      label: '当前默认',
      supportedEfforts: defaultEfforts,
      defaultEffort,
    });
  } else if (defaultModel) {
    const idx = models.findIndex((m) => m.id === defaultModel);
    if (idx > 0) {
      const [found] = models.splice(idx, 1);
      models.unshift(found);
    }
  }

  return { defaultModel, defaultEffort, catalogPath, defaultEfforts, models };
}

export function parseKimiConfigToml(configToml: string | null): {
  defaultModel?: string;
  defaultEfforts: string[];
  models: DiscoveredModelEntry[];
} {
  let defaultModel: string | undefined;
  let globalThinkingEffort: string | undefined;
  const modelsMap = new Map<
    string,
    { id: string; label?: string; supportedEfforts: string[]; defaultEffort?: string }
  >();
  const allSeenEfforts = new Set<string>();

  if (configToml) {
    let section = '';
    let activeModelId: string | null = null;
    for (const rawLine of configToml.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('[')) {
        activeModelId = null;
        const modelMatch = /^\[models\.(?:"([^"]+)"|'([^']+)'|([^\]]+))\]$/.exec(line);
        if (modelMatch) {
          activeModelId = (modelMatch[1] ?? modelMatch[2] ?? modelMatch[3] ?? '').trim();
          section = 'models';
          if (activeModelId && !modelsMap.has(activeModelId)) {
            modelsMap.set(activeModelId, { id: activeModelId, supportedEfforts: [] });
          }
        } else {
          section = line.replace(/^\[+|\]+$/g, '').trim();
        }
        continue;
      }
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim();

      if (!section && key === 'default_model') {
        defaultModel = unquoteTomlValue(val);
      } else if (section === 'thinking' && key === 'effort') {
        globalThinkingEffort = unquoteTomlValue(val);
      } else if (activeModelId) {
        const entry = modelsMap.get(activeModelId);
        if (!entry) continue;
        if (key === 'display_name') {
          entry.label = unquoteTomlValue(val);
        } else if (key === 'support_efforts') {
          entry.supportedEfforts = parseTomlStringArray(val);
          for (const e of entry.supportedEfforts) allSeenEfforts.add(e);
        } else if (key === 'default_effort') {
          entry.defaultEffort = unquoteTomlValue(val);
        }
      }
    }
  }

  const defaultEfforts =
    allSeenEfforts.size > 0 ? Array.from(allSeenEfforts) : ['low', 'high', 'max'];

  const models = Array.from(modelsMap.values()).map((entry) => ({
    ...entry,
    defaultEffort: entry.defaultEffort ?? (entry.supportedEfforts.length > 0 ? globalThinkingEffort : undefined),
  }));

  if (defaultModel && !modelsMap.has(defaultModel)) {
    models.unshift({
      id: defaultModel,
      label: '当前默认',
      supportedEfforts: defaultEfforts,
      defaultEffort: globalThinkingEffort,
    });
  } else if (defaultModel) {
    const idx = models.findIndex((m) => m.id === defaultModel);
    if (idx > 0) {
      const [found] = models.splice(idx, 1);
      models.unshift(found);
    }
  }

  return { defaultModel, defaultEfforts, models };
}

export function parseClaudeLocalConfig(
  settingsJsonRaw: string | null,
  helpRaw: string | null,
): {
  defaultModel?: string;
  defaultEfforts: string[];
  models: DiscoveredModelEntry[];
} {
  let defaultEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
  if (helpRaw) {
    const m = /--effort[^\n]*\n?\s*\(([^)]+)\)/.exec(helpRaw);
    if (m?.[1]) {
      const vals = m[1]
        .split(/[|,\s]+/)
        .map((s) => s.trim())
        .filter((s) => /^[a-zA-Z0-9_-]+$/.test(s));
      if (vals.length > 0) defaultEfforts = vals;
    }
  }

  let defaultModel: string | undefined;
  let defaultEffort: string | undefined;
  const models: DiscoveredModelEntry[] = [];
  const seen = new Set<string>();
  const add = (id: string | undefined, label?: string) => {
    const clean = id?.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    models.push({ id: clean, label, supportedEfforts: defaultEfforts, defaultEffort });
  };

  if (settingsJsonRaw) {
    try {
      const settings = JSON.parse(settingsJsonRaw) as {
        model?: string;
        effortLevel?: string;
        availableModels?: string[];
        env?: Record<string, string>;
      };
      if (typeof settings.effortLevel === 'string' && settings.effortLevel.trim()) {
        defaultEffort = settings.effortLevel.trim();
      }
      if (typeof settings.model === 'string' && settings.model.trim()) {
        defaultModel = settings.model.trim();
        add(defaultModel, '当前默认');
      }
      for (const m of settings.availableModels ?? []) {
        add(m);
      }
      const env = settings.env ?? {};
      add(env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'Opus 默认');
      add(env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'Sonnet 默认');
      add(env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'Haiku 默认');
      add(env.ANTHROPIC_SMALL_FAST_MODEL, 'Small/Fast');
    } catch {
      // ignore malformed settings.json
    }
  }

  add('opus', 'Claude Opus（别名）');
  add('sonnet', 'Claude Sonnet（别名）');
  add('haiku', 'Claude Haiku（别名）');

  return { defaultModel, defaultEfforts, models };
}

export function parsePiModelsOutput(raw: string): DiscoveredModelEntry[] {
  const defaultEfforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  const lines = stripAnsiAndSpinner(raw);
  const models: DiscoveredModelEntry[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    if (/^[-─=]+$/.test(line) || /^provider\b/i.test(line) || /^model\b/i.test(line)) {
      continue;
    }
    const cols = line.split(/\s+/).filter(Boolean);
    if (cols.length === 0) continue;
    const candidate =
      cols[0].includes('/') ? cols[0] : cols.length >= 2 ? `${cols[0]}/${cols[1]}` : cols[0];
    if (!/^[a-zA-Z0-9._:/-]+$/.test(candidate) || seen.has(candidate)) continue;
    seen.add(candidate);
    models.push({ id: candidate, supportedEfforts: defaultEfforts });
  }
  return models;
}

export function parseOpenCodeModelsOutput(raw: string): DiscoveredModelEntry[] {
  const defaultEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
  const lines = stripAnsiAndSpinner(raw);
  const models: DiscoveredModelEntry[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const token = line.split(/\s+/)[0] ?? '';
    if (!token.includes('/') || !/^[a-zA-Z0-9._:/-]+$/.test(token) || seen.has(token)) continue;
    seen.add(token);
    models.push({ id: token, supportedEfforts: defaultEfforts });
  }
  return models;
}

const OMP_DEFAULT_EFFORTS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'persistent',
  'auto',
];

function parseOmpModelsJsonInternal(raw: string): DiscoveredModelEntry[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      models?: Array<{
        provider?: string;
        id?: string;
        selector?: string;
        name?: string;
        reasoning?: boolean;
        thinking?: string[] | null;
      }>;
    };
    const items = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.models)
        ? parsed.models
        : null;
    if (!items) return null;
    const models: DiscoveredModelEntry[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const selector =
        (typeof item.selector === 'string' && item.selector.trim()) ||
        (item.provider && item.id ? `${item.provider}/${item.id}` : item.id?.trim() ?? '');
      if (!selector || seen.has(selector)) continue;
      seen.add(selector);
      const rawThinking = Array.isArray(item.thinking)
        ? item.thinking.map((e: unknown) => String(e).trim()).filter(Boolean)
        : [];
      const supportedEfforts =
        rawThinking.length > 0
          ? Array.from(new Set(['off', ...rawThinking, 'auto']))
          : item.reasoning === false
            ? []
            : OMP_DEFAULT_EFFORTS;
      models.push({
        id: selector,
        label:
          typeof item.name === 'string' && item.name.trim() && item.name.trim() !== selector
            ? item.name.trim()
            : undefined,
        supportedEfforts,
      });
    }
    return models;
  } catch {
    return null;
  }
}

export function parseOmpModelsJson(raw: string): DiscoveredModelEntry[] {
  return parseOmpModelsJsonInternal(raw) ?? [];
}

function readFileOrNull(path: string): string | null {
  try {
    if (!existsSync(path)) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

export function clearHarnessModelDiscoveryCache(client?: HarnessClient): void {
  if (client) {
    for (const key of discoveryCache.keys()) {
      if (key.startsWith(`${client}:`)) discoveryCache.delete(key);
    }
  } else {
    discoveryCache.clear();
  }
}

/**
 * Dynamically probes local CLI tools and native Harness configuration files
 * to discover available model IDs and supported reasoning/effort levels.
 */
const MCODE_DEFAULT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export function parseMcodeConfigYaml(configYaml: string | null): {
  defaultModel?: string;
  defaultEffort?: string;
  models: DiscoveredModelEntry[];
} {
  if (!configYaml) return { models: [] };
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(configYaml);
  } catch {
    return { models: [] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { models: [] };
  }
  const obj = parsed as Record<string, unknown>;
  const defaultModel =
    typeof obj.defaultModel === 'string' && obj.defaultModel.trim()
      ? obj.defaultModel.trim()
      : undefined;
  const thinkingObj =
    obj.defaultModelThinking && typeof obj.defaultModelThinking === 'object'
      ? (obj.defaultModelThinking as Record<string, unknown>)
      : undefined;
  const defaultEffort =
    typeof thinkingObj?.effort === 'string' && thinkingObj.effort.trim()
      ? thinkingObj.effort.trim()
      : undefined;

  const models: DiscoveredModelEntry[] = [];
  const seen = new Set<string>();
  const addModel = (id: string, label?: string, reasoning?: boolean) => {
    const clean = id.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    models.push({
      id: clean,
      ...(label && label !== clean ? { label } : {}),
      supportedEfforts: reasoning === false ? [] : MCODE_DEFAULT_EFFORTS,
      ...(defaultModel === clean && defaultEffort ? { defaultEffort } : {}),
    });
  };

  const collectProviders = (section: unknown, prefix: string) => {
    if (!section || typeof section !== 'object' || Array.isArray(section)) return;
    for (const [providerKey, rawProvider] of Object.entries(section as Record<string, unknown>)) {
      if (!rawProvider || typeof rawProvider !== 'object' || Array.isArray(rawProvider)) continue;
      const pObj = rawProvider as Record<string, unknown>;
      if (pObj.enabled === false) continue;
      const rawModels = pObj.models;
      if (!rawModels || typeof rawModels !== 'object' || Array.isArray(rawModels)) continue;
      const providerPrefix = prefix ? `${prefix}${providerKey}` : providerKey;
      const providerName = typeof pObj.name === 'string' ? pObj.name.trim() : '';
      for (const [modelKey, rawModel] of Object.entries(rawModels as Record<string, unknown>)) {
        const mObj =
          rawModel && typeof rawModel === 'object' && !Array.isArray(rawModel)
            ? (rawModel as Record<string, unknown>)
            : {};
        const modelName = typeof mObj.name === 'string' ? mObj.name.trim() : '';
        const reasoning = typeof mObj.reasoning === 'boolean' ? mObj.reasoning : undefined;
        const label =
          modelName && providerName
            ? `${modelName} (${providerName})`
            : modelName || undefined;
        addModel(`${providerPrefix}/${modelKey}`, label, reasoning);
      }
    }
  };

  collectProviders(obj.custom_provider, 'custom_provider:');
  collectProviders(obj.provider, '');
  if (defaultModel && !seen.has(defaultModel)) {
    addModel(defaultModel, undefined, false);
  }
  return { defaultModel, defaultEffort, models };
}

export function parseMcodeProvidersJson(raw: string): DiscoveredModelEntry[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const providers = (parsed as { providers?: unknown }).providers;
  if (!Array.isArray(providers)) return [];

  const models: DiscoveredModelEntry[] = [];
  const seen = new Set<string>();
  for (const item of providers) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const p = item as Record<string, unknown>;
    if (p.enabled === false) continue;
    const providerId = typeof p.providerId === 'string' ? p.providerId.trim() : '';
    const providerName = typeof p.name === 'string' ? p.name.trim() : '';
    const rawModels = Array.isArray(p.models) ? p.models : [];
    for (const m of rawModels) {
      let modelId = '';
      let modelName = '';
      let explicitEfforts: string[] | undefined;
      let explicitReasoning: boolean | undefined;
      if (typeof m === 'string') {
        modelId = m.trim();
      } else if (m && typeof m === 'object' && !Array.isArray(m)) {
        const rec = m as Record<string, unknown>;
        modelId =
          typeof rec.modelId === 'string'
            ? rec.modelId.trim()
            : typeof rec.id === 'string'
              ? rec.id.trim()
              : '';
        modelName = typeof rec.name === 'string' ? rec.name.trim() : '';
        if (typeof rec.reasoning === 'boolean') {
          explicitReasoning = rec.reasoning;
        }
        if (Array.isArray(rec.effortOptions)) {
          explicitEfforts = rec.effortOptions
            .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
            .map((e) => e.trim());
        }
      }
      if (!modelId) continue;
      // Preserve slashes inside model IDs (e.g. `org/sub` under `custom_provider:mock` ->
      // `custom_provider:mock/org/sub`); only treat as already qualified when prefixed by providerId.
      const fullId =
        providerId && !modelId.startsWith(`${providerId}/`) ? `${providerId}/${modelId}` : modelId;
      if (seen.has(fullId)) continue;
      seen.add(fullId);
      const supportedEfforts =
        explicitEfforts !== undefined
          ? explicitEfforts
          : explicitReasoning === true
            ? MCODE_DEFAULT_EFFORTS
            : [];
      models.push({
        id: fullId,
        label:
          modelName && providerName
            ? `${modelName} (${providerName})`
            : modelName || undefined,
        supportedEfforts,
      });
    }
  }
  return models;
}

export async function discoverHarnessModels(
  client: HarnessClient,
  options?: { refresh?: boolean; homeDir?: string },
): Promise<HarnessModelDiscoveryResult> {
  const home = options?.homeDir ?? homedir();
  const cacheKey = `${client}:${home}`;
  const cached = discoveryCache.get(cacheKey);
  if (!options?.refresh && cached && Date.now() - cached.probedAt < CACHE_TTL_MS) {
    return cached;
  }

  const probedAt = Date.now();
  let result: HarnessModelDiscoveryResult;

  switch (client) {
    case 'agy': {
      const [modelsRes, helpRes] = await Promise.all([
        execCliText(['agy', 'models'], { timeoutMs: 8_000 }),
        execCliText(['agy', '--help'], { timeoutMs: 4_000 }),
      ]);
      const defaultEfforts = parseAgyHelpEfforts(helpRes.ok ? helpRes.stdout : null);
      const models = modelsRes.ok ? parseAgyModelsOutput(modelsRes.stdout) : [];
      result = {
        client,
        available: modelsRes.ok || helpRes.ok,
        source: modelsRes.ok ? 'agy models' : 'agy (未探测到)',
        defaultEfforts,
        models,
        probedAt,
      };
      break;
    }

    case 'codex': {
      const codexHome = process.env.CODEX_HOME || join(home, '.codex');
      const configToml = readFileOrNull(join(codexHome, 'config.toml'));
      const prelim = parseCodexLocalCatalog(configToml, null);
      const catalogJsonRaw = prelim.catalogPath ? readFileOrNull(prelim.catalogPath) : null;
      const parsed = parseCodexLocalCatalog(configToml, catalogJsonRaw);
      const hasCodex = Boolean(configToml || catalogJsonRaw || (await execCliText(['codex', '--version'], { timeoutMs: 3_000 })).ok);
      result = {
        client,
        available: hasCodex,
        source: catalogJsonRaw
          ? `config.toml + ${prelim.catalogPath?.split('/').pop() ?? 'catalog'}`
          : configToml
            ? '~/.codex/config.toml'
            : 'codex',
        defaultModel: parsed.defaultModel,
        defaultEfforts: parsed.defaultEfforts,
        models: parsed.models,
        probedAt,
      };
      break;
    }

    case 'kimi': {
      const kimiHome = process.env.KIMI_CODE_HOME || join(home, '.kimi-code');
      const configToml = readFileOrNull(join(kimiHome, 'config.toml'));
      const parsed = parseKimiConfigToml(configToml);
      const hasKimi = Boolean(
        configToml ||
          (await execCliText(['kimi', '--version'], {
            timeoutMs: 3_000,
            extraPathDirs: [join(home, '.kimi-code', 'bin')],
          })).ok,
      );
      result = {
        client,
        available: hasKimi,
        source: configToml ? '~/.kimi-code/config.toml' : 'kimi',
        defaultModel: parsed.defaultModel,
        defaultEfforts: parsed.defaultEfforts,
        models: parsed.models,
        probedAt,
      };
      break;
    }

    case 'claude': {
      const settingsRaw = readFileOrNull(join(home, '.claude', 'settings.json'));
      const helpRes = await execCliText(['claude', '--help'], { timeoutMs: 4_000 });
      const parsed = parseClaudeLocalConfig(settingsRaw, helpRes.ok ? helpRes.stdout : null);
      result = {
        client,
        available: Boolean(settingsRaw || helpRes.ok),
        source: settingsRaw ? '~/.claude/settings.json + claude --help' : 'claude --help',
        defaultModel: parsed.defaultModel,
        defaultEfforts: parsed.defaultEfforts,
        models: parsed.models,
        probedAt,
      };
      break;
    }

    case 'pi': {
      const res = await execCliText(['pi', '--list-models'], { timeoutMs: 6_000 });
      const models = res.ok ? parsePiModelsOutput(res.stdout) : [];
      result = {
        client,
        available: res.ok,
        source: res.ok ? 'pi --list-models' : 'pi (未安装)',
        defaultEfforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
        models,
        probedAt,
      };
      break;
    }

    case 'opencode': {
      const res = await execCliText(['opencode', 'models'], { timeoutMs: 6_000 });
      const models = res.ok ? parseOpenCodeModelsOutput(res.stdout) : [];
      result = {
        client,
        available: res.ok,
        source: res.ok ? 'opencode models' : 'opencode (未安装)',
        defaultEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        models,
        probedAt,
      };
      break;
    }

    case 'omp': {
      const ompExtraPaths = [join(home, '.local', 'bin'), join(home, '.bun', 'bin')];
      const jsonRes = await execCliText(['omp', 'models', '--json'], {
        timeoutMs: 15_000,
        extraPathDirs: ompExtraPaths,
      });
      const parsedModels = jsonRes.ok ? parseOmpModelsJsonInternal(jsonRes.stdout) : null;
      if (parsedModels !== null) {
        result = {
          client,
          available: true,
          source: 'omp models --json',
          defaultEfforts: OMP_DEFAULT_EFFORTS,
          models: parsedModels,
          probedAt,
        };
        break;
      }
      const verRes = await execCliText(['omp', '--version'], {
        timeoutMs: 3_000,
        extraPathDirs: ompExtraPaths,
      });
      result = {
        client,
        available: verRes.ok,
        source: verRes.ok ? 'omp' : 'omp (未安装)',
        defaultEfforts: OMP_DEFAULT_EFFORTS,
        models: [],
        probedAt,
      };
      break;
    }

    case 'mcode': {
      const mcodeExtraPaths = [join(home, '.minimax-code', 'bin')];
      const mcodeDataDir = resolveMcodeDataDir(home, process.env, Boolean(options?.homeDir));
      const configYaml = readFileOrNull(join(mcodeDataDir, 'config.yaml'));
      const fromYaml = parseMcodeConfigYaml(configYaml);
      const provRes = await execCliText(['mcode', 'provider', 'list', '--json'], {
        timeoutMs: 8_000,
        extraPathDirs: mcodeExtraPaths,
      });
      const fromCli = provRes.ok ? parseMcodeProvidersJson(provRes.stdout) : [];
      // Merge by ID preserving YAML's explicit reasoning/effort capabilities (including reasoning=false)
      const yamlById = new Map(fromYaml.models.map((m) => [m.id, m] as const));
      const mergedMap = new Map<string, DiscoveredModelEntry>();
      for (const cliEntry of fromCli) {
        const y = yamlById.get(cliEntry.id);
        mergedMap.set(cliEntry.id, {
          id: cliEntry.id,
          label: y?.label ?? cliEntry.label,
          supportedEfforts: y ? y.supportedEfforts : cliEntry.supportedEfforts,
          ...(y?.defaultEffort ? { defaultEffort: y.defaultEffort } : {}),
        });
      }
      for (const y of fromYaml.models) {
        if (!mergedMap.has(y.id)) {
          mergedMap.set(y.id, y);
        }
      }
      const merged = Array.from(mergedMap.values());
      const hasMcode = Boolean(
        provRes.ok ||
          configYaml ||
          (await execCliText(['mcode', '--version'], {
            timeoutMs: 3_000,
            extraPathDirs: mcodeExtraPaths,
          })).ok,
      );
      result = {
        client,
        available: hasMcode,
        source: provRes.ok
          ? configYaml
            ? 'mcode provider list + ~/.minimax/config.yaml'
            : 'mcode provider list --json'
          : configYaml
            ? '~/.minimax/config.yaml'
            : hasMcode
              ? 'mcode'
              : 'mcode (未安装)',
        defaultModel: fromYaml.defaultModel,
        defaultEfforts: MCODE_DEFAULT_EFFORTS,
        models: merged,
        probedAt,
      };
      break;
    }
  }

  discoveryCache.set(cacheKey, result);
  return result;
}
