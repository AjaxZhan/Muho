import { randomUUID } from 'node:crypto';
import {
  type HarnessClient,
  type MissionFile,
  NodeConfigSchema,
  type OverleafBinding,
  type OverleafConfig,
  OverleafConfigSchema,
  patchMissionMetaInYaml,
} from '@muho/shared';
import { normalizeOverleafProjectUrl } from '../overleaf/url.ts';
import type { MissionStore } from '../storage/mission-store.ts';
import {
  installPaperFiles,
  localOverleafConfig,
  pathsOverlap,
  prepareLocalOverleafProject,
} from '../storage/overleaf-project.ts';
import type { PaperController } from './paper-controller.ts';

const writes = new Map<string, Promise<void>>();

export async function withOverleafProjectLock<T>(
  projectUrl: string,
  run: () => Promise<T>,
): Promise<T> {
  const pending = (writes.get(projectUrl) ?? Promise.resolve()).then(run);
  const tail = pending.then(
    () => {},
    () => {},
  );
  writes.set(projectUrl, tail);
  try {
    return await pending;
  } finally {
    if (writes.get(projectUrl) === tail) writes.delete(projectUrl);
  }
}

export class BindingConflict extends Error {}

interface BindingOptions {
  papers: PaperController;
  store: MissionStore;
  maxNodes: number;
  defaultClient: () => HarnessClient;
  startNode: (missionId: string, binding: OverleafBinding, moved: boolean) => Promise<void>;
}

type Edit = Parameters<MissionStore['updateMissionMeta']>[1];

export class OverleafBindings {
  constructor(private readonly options: BindingOptions) {}

  async create(
    file: MissionFile,
    config: unknown,
    signal: AbortSignal,
    rawYaml?: string,
    agentsMd?: string,
  ) {
    const { store } = this.options;
    return this.bind(file, config, signal, true, (overleaf) => {
      store.createMission(
        { ...file, mission: { ...file.mission, overleaf } },
        {
          rawYaml: rawYaml ? patchMissionMetaInYaml(rawYaml, { overleaf }) : undefined,
          agentsMd,
        },
      );
    });
  }

  async edit(id: string, patch: Edit, config: unknown, signal: AbortSignal) {
    const { store } = this.options;
    const row = store.getMissionRow(id);
    if ((patch.status ?? row?.status) !== 'active') {
      throw new Error('Resume this Mission before binding Overleaf.');
    }
    const file = store.readMissionYaml(id);
    if (patch.template) file.mission.template = patch.template;
    return this.bind(file, config, signal, false, (overleaf) => {
      store.updateMissionMeta(id, { ...patch, overleaf }, 'user:web');
    });
  }

  private checkTarget(
    file: MissionFile,
    config: OverleafConfig & { nodeId: string },
    reuse: boolean,
  ) {
    const { store, maxNodes } = this.options;
    const { machine, nodeId, directory, projectUrl } = config;
    const node = file.nodes.find((n) => n.id === nodeId);
    if (!node && file.nodes.length >= maxNodes) throw new Error('Mission node limit reached.');
    if (nodeId === (file.scheduler?.dispatcher_node ?? 'dispatcher')) {
      throw new BindingConflict('Choose a non-dispatcher node ID.');
    }
    if (
      node &&
      (!reuse ||
        !node.agent ||
        (node.hc.machine !== machine && file.mission.overleaf?.nodeId !== nodeId) ||
        node.workspace.isolation !== 'none' ||
        node.workspace.inherit_from ||
        node.ownership === 'adopted' ||
        (node.node_role ?? 'normal') !== 'normal' ||
        (node.workspace.path !== directory && file.mission.overleaf?.nodeId !== nodeId))
    ) {
      throw new BindingConflict(
        'Node ID in use. Select a regular Agent in the paper directory explicitly or choose a new ID.',
      );
    }
    if (
      file.nodes.some(
        (n) =>
          n.id !== nodeId && n.hc.machine === machine && pathsOverlap(n.workspace.path, directory),
      )
    ) {
      throw new BindingConflict('The paper directory overlaps another node workspace.');
    }
    for (const row of store.listVisibleMissions()) {
      if (row.id === file.mission.id || row.template !== 'research') continue;
      const other = store.readMissionYaml(row.id).mission.overleaf;
      if (
        other &&
        other.state !== 'paused' &&
        (other.projectUrl === projectUrl ||
          (other.machine === machine && pathsOverlap(other.directory, directory)))
      ) {
        throw new BindingConflict('Another Mission already uses this project or paper directory.');
      }
    }
    return node;
  }

  private async bind(
    file: MissionFile,
    raw: unknown,
    signal: AbortSignal,
    creating: boolean,
    save: (binding: OverleafBinding) => void,
  ) {
    const { store } = this.options;
    const {
      mission: { id, template, overleaf: previous },
    } = file;
    if (template !== 'research') throw new Error('Overleaf requires a research Mission.');
    const parsed = OverleafConfigSchema.parse(raw);
    const remote = parsed.machine !== 'local';
    const input = remote
      ? {
          ...parsed,
          projectUrl: normalizeOverleafProjectUrl(parsed.projectUrl).projectUrl,
          directory: await this.options.papers.request<string>(
            parsed.machine,
            {
              type: 'directory',
              directory: parsed.directory,
            },
            signal,
          ),
        }
      : localOverleafConfig(store.muhoHome, parsed);
    const { directory, projectUrl } = input;
    const formerId = creating || previous ? undefined : store.lastOverleafMaintainer(id);
    const nodeId = input.nodeId ?? previous?.nodeId ?? formerId ?? 'ol-maintainer';
    const config = { ...input, nodeId };
    const sameTarget = (binding?: OverleafBinding | null) =>
      binding?.projectUrl === projectUrl &&
      binding.directory === directory &&
      binding.nodeId === nodeId &&
      binding.machine === config.machine;
    const rowBefore = store.getMissionRow(id);
    return withOverleafProjectLock(projectUrl, async () => {
      // Re-read after each asynchronous boundary. Archive, unlink, workspace edits
      // and other requests can invalidate a prepared generation while waiting.
      const current = () => {
        signal.throwIfAborted();
        const row = store.getMissionRow(id);
        if (creating) {
          if (row) throw new BindingConflict('Mission already exists.');
          return file;
        }
        if (
          !row ||
          row.archivedAt !== null ||
          row.createdAt !== rowBefore?.createdAt ||
          row.status !== rowBefore.status ||
          row.template !== rowBefore.template
        ) {
          throw new BindingConflict('Mission changed. Refresh the Mission.');
        }
        const latest = store.readMissionYaml(id);
        const binding = latest.mission.overleaf;
        if (
          (binding?.generation !== previous?.generation || row.updatedAt !== rowBefore.updatedAt) &&
          !(binding?.state === 'ready' && sameTarget(binding))
        ) {
          throw new BindingConflict('Overleaf binding changed. Refresh the Mission.');
        }
        return latest;
      };
      const before = current();
      const activeBinding = before.mission.overleaf;
      const reuse = activeBinding?.nodeId === nodeId || formerId === nodeId || !!input.nodeId;
      const existing = this.checkTarget(before, config, reuse);
      if (
        sameTarget(activeBinding) &&
        activeBinding?.state === 'ready' &&
        existing?.workspace.path === directory
      ) {
        save({ ...activeBinding, ...config });
        return;
      }
      const project = remote
        ? null
        : await prepareLocalOverleafProject(store.muhoHome, config, signal);
      const verified = remote
        ? await this.options.papers.request<{ name: string }>(
            config.machine,
            { type: 'verify', projectUrl },
            signal,
          )
        : null;
      const latest = current();
      this.checkTarget(latest, config, reuse);
      const retry =
        sameTarget(previous) && (previous?.state === 'pending' || previous?.state === 'error');
      const binding: OverleafBinding = {
        ...config,
        generation: retry ? previous.generation : randomUUID(),
        state: 'pending',
        projectName: project?.projectName ?? verified?.name,
      };
      save(binding);
      this.options.papers.invalidate(id);
      const record = (kind: string) =>
        store.appendEvent({
          missionId: id,
          actorNode: 'operator:web',
          targetNode: nodeId,
          kind: `overleaf.${kind}`,
          payload: { generation: binding.generation },
        });
      const pending = () => {
        if (!store.isMissionActive(id)) return;
        const live = store.readMissionYaml(id);
        if (
          live.mission.template === 'research' &&
          live.mission.overleaf?.state === 'pending' &&
          live.mission.overleaf.generation === binding.generation
        )
          return live;
      };
      let step = 'download';
      try {
        record('pulling');
        const download = await project?.pull();
        const active = pending();
        if (!active) return;
        signal.throwIfAborted();
        step = 'install';
        const node = this.checkTarget(active, config, reuse);
        if (!existing && node) throw new BindingConflict('Node created during download.');
        let different: string[];
        if (project && download) {
          binding.rootDoc = download.rootDoc;
          different = installPaperFiles(
            store.muhoHome,
            id,
            binding,
            download.files,
            project.accountFingerprint,
          );
        } else {
          const installed = await this.options.papers.install({ id, binding }, signal);
          const live = pending();
          if (!live) return;
          signal.throwIfAborted();
          if (this.checkTarget(live, config, reuse)?.id !== node?.id)
            throw new BindingConflict('Node changed during installation.');
          binding.rootDoc = installed.rootDoc;
          different = installed.different;
        }
        step = 'start maintainer';
        record('starting');
        const moved =
          !!node && (node.workspace.path !== directory || node.hc.machine !== config.machine);
        if (!node) {
          store.addNodeToMission(
            id,
            NodeConfigSchema.parse({
              id: nodeId,
              description: 'Overleaf paper maintainer',
              hc: { machine: config.machine, space: active.nodes[0]?.hc.space ?? id, tag: nodeId },
              workspace: { path: directory },
              agent: {
                client: this.options.defaultClient(),
                role: 'Maintain the local LaTeX paper. Ask the user to review changes before synchronization.',
              },
            }),
          );
        } else if (moved) {
          store.updateNodeInMission(id, nodeId, {
            workspace: { path: directory },
            hc: { machine: config.machine },
          });
        }
        const workspaceChanged =
          moved || (previous?.nodeId === nodeId && previous.directory !== directory);
        await this.options.startNode(id, binding, workspaceChanged || retry);
        if (!pending()) return;
        record('ready');
        store.updateMissionMeta(id, { overleaf: { ...binding, state: 'ready' } });
        return different;
      } catch {
        if (pending()) {
          store.updateMissionMeta(id, {
            overleaf: {
              ...binding,
              state: 'error',
              error: `Failed to ${step}. Retry the binding.`,
            },
          });
        }
      }
    });
  }
}
