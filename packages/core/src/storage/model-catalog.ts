import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type DispatcherDefaults,
  DispatcherDefaultsSchema,
  type GlobalModelProfile,
  GlobalModelProfileSchema,
  type GlobalModelsFile,
  GlobalModelsFileSchema,
  type GlossaryDefaults,
  GlossaryDefaultsSchema,
  type OperatorDefaults,
  OperatorDefaultsSchema,
  type SuperAgentConfig,
  SuperAgentConfigSchema,
} from '@muho/shared';
import { parse, stringify } from 'yaml';
import { writeAtomicFile } from './mission-store.ts';

export const DEFAULT_GLOBAL_MODELS: GlobalModelProfile[] = [
  {
    id: 'codex-light',
    client: 'codex',
    model_name: 'gpt-5-mini',
    effort: 'low',
    description: '适合文档小修、补单测、局部脚本修改等改动面小且明确的轻量任务',
  },
  {
    id: 'codex-standard',
    client: 'codex',
    model_name: 'gpt-5-codex',
    effort: 'medium',
    description: '适合常规功能实现、多文件重构与常规 Bug 修复',
  },
  {
    id: 'codex-deep',
    client: 'codex',
    model_name: 'gpt-5-codex',
    effort: 'high',
    description: '适合大型新功能设计、跨模块架构改动、疑难排障与核心实验',
  },
];

/**
 * Manages the global model catalog (`$MUHO_HOME/models.yaml`, ADR-0007 D2).
 * Inherits user's native Harness provider/credentials—only stores client, model_name,
 * effort, and a user-authored natural-language description for dispatcher selection.
 */
export class ModelCatalogService {
  readonly modelsPath: string;

  constructor(muhoHome: string) {
    this.modelsPath = join(muhoHome, 'models.yaml');
  }

  ensureCatalog(): GlobalModelsFile {
    if (!existsSync(this.modelsPath)) {
      const initial: GlobalModelsFile = {
        version: 1,
        models: DEFAULT_GLOBAL_MODELS,
      };
      writeAtomicFile(this.modelsPath, stringify(initial));
      return initial;
    }
    return this.readCatalog();
  }

  readCatalog(): GlobalModelsFile {
    if (!existsSync(this.modelsPath)) {
      return this.ensureCatalog();
    }
    const raw = readFileSync(this.modelsPath, 'utf8');
    return GlobalModelsFileSchema.parse(parse(raw) ?? {});
  }

  listModels(): GlobalModelProfile[] {
    return this.readCatalog().models;
  }

  getDispatcherDefaults(): DispatcherDefaults {
    const current = this.readCatalog();
    return DispatcherDefaultsSchema.parse(current.dispatcher_defaults ?? { client: 'codex' });
  }

  setDispatcherDefaults(defaults: Partial<DispatcherDefaults>): GlobalModelsFile {
    const current = this.readCatalog();
    const cleanedModel =
      typeof defaults.model === 'string' && defaults.model.trim()
        ? defaults.model.trim()
        : undefined;
    const nextDefaults = DispatcherDefaultsSchema.parse({
      client: defaults.client ?? current.dispatcher_defaults?.client ?? 'codex',
      ...(cleanedModel ? { model: cleanedModel } : {}),
      ...(defaults.effort ? { effort: defaults.effort } : {}),
    });
    const validated = GlobalModelsFileSchema.parse({
      version: 1,
      dispatcher_defaults: nextDefaults,
      ...(current.operator_defaults ? { operator_defaults: current.operator_defaults } : {}),
      ...(current.superagent_defaults ? { superagent_defaults: current.superagent_defaults } : {}),
      ...(current.glossary_defaults ? { glossary_defaults: current.glossary_defaults } : {}),
      models: current.models,
    });
    writeAtomicFile(this.modelsPath, stringify(validated));
    return validated;
  }

  getOperatorDefaults(): OperatorDefaults {
    const current = this.readCatalog();
    if (current.operator_defaults) {
      return OperatorDefaultsSchema.parse(current.operator_defaults);
    }
    return OperatorDefaultsSchema.parse({
      client: current.dispatcher_defaults?.client ?? 'codex',
      ...(current.dispatcher_defaults?.model ? { model: current.dispatcher_defaults.model } : {}),
      ...(current.dispatcher_defaults?.effort
        ? { effort: current.dispatcher_defaults.effort }
        : {}),
    });
  }

  setOperatorDefaults(defaults: Partial<OperatorDefaults>): GlobalModelsFile {
    const current = this.readCatalog();
    const cleanedModel =
      typeof defaults.model === 'string' && defaults.model.trim()
        ? defaults.model.trim()
        : undefined;
    const cleanedEffort =
      typeof defaults.effort === 'string' && defaults.effort.trim()
        ? defaults.effort.trim()
        : undefined;
    const cleanedCwd =
      typeof defaults.cwd === 'string' && defaults.cwd.trim() ? defaults.cwd.trim() : undefined;
    const nextClient = defaults.client ?? current.operator_defaults?.client ?? 'codex';
    const nextDefaults = OperatorDefaultsSchema.parse({
      client: nextClient,
      ...(nextClient !== 'terminal' && cleanedModel ? { model: cleanedModel } : {}),
      ...(nextClient !== 'terminal' && cleanedEffort ? { effort: cleanedEffort } : {}),
      ...(cleanedCwd ? { cwd: cleanedCwd } : {}),
    });
    const validated = GlobalModelsFileSchema.parse({
      version: 1,
      ...(current.dispatcher_defaults ? { dispatcher_defaults: current.dispatcher_defaults } : {}),
      operator_defaults: nextDefaults,
      ...(current.superagent_defaults ? { superagent_defaults: current.superagent_defaults } : {}),
      ...(current.glossary_defaults ? { glossary_defaults: current.glossary_defaults } : {}),
      models: current.models,
    });
    writeAtomicFile(this.modelsPath, stringify(validated));
    return validated;
  }

  getSuperAgentDefaults(): SuperAgentConfig {
    const current = this.readCatalog();
    if (current.superagent_defaults) {
      return SuperAgentConfigSchema.parse(current.superagent_defaults);
    }
    const op = current.operator_defaults;
    const fallbackClient =
      op?.client && op.client !== 'terminal'
        ? op.client
        : (current.dispatcher_defaults?.client ?? 'codex');
    const fallbackModel =
      op?.client !== 'terminal' && op?.model
        ? op.model
        : current.dispatcher_defaults?.model;
    const fallbackEffort =
      op?.client !== 'terminal' && op?.effort
        ? op.effort
        : current.dispatcher_defaults?.effort;
    return SuperAgentConfigSchema.parse({
      client: fallbackClient,
      ...(fallbackModel ? { model: fallbackModel } : {}),
      ...(fallbackEffort ? { effort: fallbackEffort } : {}),
    });
  }

  setSuperAgentDefaults(defaults: Partial<SuperAgentConfig>): GlobalModelsFile {
    const current = this.readCatalog();
    const prev = this.getSuperAgentDefaults();
    const cleanedModel =
      defaults.model === undefined
        ? prev.model
        : typeof defaults.model === 'string' && defaults.model.trim()
          ? defaults.model.trim()
          : undefined;
    const cleanedEffort =
      defaults.effort === undefined
        ? prev.effort
        : typeof defaults.effort === 'string' && defaults.effort.trim()
          ? defaults.effort.trim()
          : undefined;
    const nextDefaults = SuperAgentConfigSchema.parse({
      client: defaults.client ?? prev.client,
      ...(cleanedModel ? { model: cleanedModel } : {}),
      ...(cleanedEffort ? { effort: cleanedEffort } : {}),
      auto_rotate_turns: defaults.auto_rotate_turns ?? prev.auto_rotate_turns,
      proactive_callbacks: defaults.proactive_callbacks ?? prev.proactive_callbacks,
    });
    const validated = GlobalModelsFileSchema.parse({
      version: 1,
      ...(current.dispatcher_defaults ? { dispatcher_defaults: current.dispatcher_defaults } : {}),
      ...(current.operator_defaults ? { operator_defaults: current.operator_defaults } : {}),
      superagent_defaults: nextDefaults,
      ...(current.glossary_defaults ? { glossary_defaults: current.glossary_defaults } : {}),
      models: current.models,
    });
    writeAtomicFile(this.modelsPath, stringify(validated));
    return validated;
  }

  getGlossaryDefaults(): GlossaryDefaults {
    const current = this.readCatalog();
    if (current.glossary_defaults) {
      return GlossaryDefaultsSchema.parse(current.glossary_defaults);
    }
    return GlossaryDefaultsSchema.parse({
      client: 'codex',
    });
  }

  setGlossaryDefaults(defaults: Partial<GlossaryDefaults>): GlobalModelsFile {
    const current = this.readCatalog();
    const prev = this.getGlossaryDefaults();
    const cleanedModel =
      typeof defaults.model === 'string' && defaults.model.trim()
        ? defaults.model.trim()
        : undefined;
    const cleanedEffort =
      typeof defaults.effort === 'string' && defaults.effort.trim()
        ? defaults.effort.trim()
        : undefined;
    const cleanedCustom =
      typeof defaults.custom_instructions === 'string' && defaults.custom_instructions.trim()
        ? defaults.custom_instructions.trim()
        : undefined;

    const nextDefaults = GlossaryDefaultsSchema.parse({
      enabled: defaults.enabled ?? prev.enabled,
      client: defaults.client ?? prev.client,
      ...(cleanedModel ? { model: cleanedModel } : {}),
      ...(cleanedEffort ? { effort: cleanedEffort } : {}),
      trigger_modifier: defaults.trigger_modifier ?? prev.trigger_modifier,
      context_lines: defaults.context_lines ?? prev.context_lines,
      default_scope: defaults.default_scope ?? prev.default_scope,
      ...(cleanedCustom ? { custom_instructions: cleanedCustom } : {}),
    });
    const validated = GlobalModelsFileSchema.parse({
      version: 1,
      ...(current.dispatcher_defaults ? { dispatcher_defaults: current.dispatcher_defaults } : {}),
      ...(current.operator_defaults ? { operator_defaults: current.operator_defaults } : {}),
      ...(current.superagent_defaults ? { superagent_defaults: current.superagent_defaults } : {}),
      glossary_defaults: nextDefaults,
      models: current.models,
    });
    writeAtomicFile(this.modelsPath, stringify(validated));
    return validated;
  }

  replaceModels(models: GlobalModelProfile[]): GlobalModelsFile {
    const current = existsSync(this.modelsPath) ? this.readCatalog() : undefined;
    const validated = GlobalModelsFileSchema.parse({
      version: 1,
      ...(current?.dispatcher_defaults ? { dispatcher_defaults: current.dispatcher_defaults } : {}),
      ...(current?.operator_defaults ? { operator_defaults: current.operator_defaults } : {}),
      ...(current?.superagent_defaults ? { superagent_defaults: current.superagent_defaults } : {}),
      ...(current?.glossary_defaults ? { glossary_defaults: current.glossary_defaults } : {}),
      models,
    });
    const ids = new Set<string>();
    for (const m of validated.models) {
      if (ids.has(m.id)) {
        throw new Error(`Duplicate model profile id: "${m.id}"`);
      }
      ids.add(m.id);
    }
    writeAtomicFile(this.modelsPath, stringify(validated));
    return validated;
  }

  upsertModel(profile: GlobalModelProfile): GlobalModelsFile {
    const parsed = GlobalModelProfileSchema.parse(profile);
    const current = this.readCatalog();
    const idx = current.models.findIndex((m) => m.id === parsed.id);
    const nextModels =
      idx === -1
        ? [...current.models, parsed]
        : current.models.map((m, i) => (i === idx ? parsed : m));
    return this.replaceModels(nextModels);
  }

  deleteModel(id: string): { deleted: boolean; catalog: GlobalModelsFile } {
    const current = this.readCatalog();
    const nextModels = current.models.filter((m) => m.id !== id);
    if (nextModels.length === current.models.length) {
      return { deleted: false, catalog: current };
    }
    const catalog = this.replaceModels(nextModels);
    return { deleted: true, catalog };
  }
}
