import type { HcClient } from '@muho/hc-client';
import type { OverleafBinding } from '@muho/shared';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  actions,
  type PaperAction,
  PaperError,
  type PaperTarget,
  paperError,
  type RemotePaperJob,
} from '../overleaf/paper-actions.ts';
import { PaperExecution } from '../overleaf/paper-execution.ts';
import type {
  PaperPublishInput,
  PaperPublishResult,
  PaperSyncPreview,
} from '../overleaf/paper-sync.ts';
import { PaperRemoteTransport } from '../overleaf/remote-transport.ts';
import { normalizeOverleafProjectUrl } from '../overleaf/url.ts';
import type { MissionStore } from '../storage/mission-store.ts';
import { withOverleafProjectLock } from './overleaf-binding.ts';
import { PaperSchedule } from './paper-schedule.ts';

type Runtime = { binding: OverleafBinding; schedule: PaperSchedule; controller: AbortController };
type Options = {
  store: MissionStore;
  hc: HcClient;
  serverId: string;
  headless: boolean;
  notify: (id: string) => void;
};
const authRequest = z.object({
  machine: z.string().trim().min(1),
  projectUrl: z.string().trim().max(2048),
  directory: z.string().max(4096).optional(),
});
const selector = z.object({ generation: z.string().min(1), revision: z.number().optional() });
const base = '/api/ui/missions/:id/overleaf';

function handleError(error: unknown) {
  const { kind, message, status } = paperError(error);
  return Response.json({ error: { kind, message } }, { status });
}

export class PaperController {
  private readonly local: PaperExecution;
  private readonly remote: PaperRemoteTransport;
  private readonly runtimes = new Map<string, Runtime>();
  private readonly installing = new Map<
    string,
    { generation: string; controller: AbortController }
  >();
  private readonly checkingApprovals = new Map<string, AbortController>();
  private readonly shutdown = new AbortController();
  private readonly checking = new Set<string>();
  private readonly jobs = new Set<Promise<void>>();
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly options: Options) {
    this.local = new PaperExecution(options.store.muhoHome);
    this.remote = new PaperRemoteTransport(options.hc);
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 30_000);
    this.timer.unref();
    this.tick();
  }

  async dispose() {
    if (this.timer) clearInterval(this.timer);
    this.shutdown.abort();
    for (const state of this.runtimes.values()) state.controller.abort();
    await Promise.allSettled([this.remote.dispose(), this.local.dispose(), ...this.jobs]);
    this.runtimes.clear();
  }

  private runJob(work: Promise<void>) {
    const job = work.catch(() => {}).finally(() => this.jobs.delete(job));
    this.jobs.add(job);
  }

  private current(id: string): OverleafBinding | null {
    const { store } = this.options;
    const row = store.getMissionRow(id);
    if (row?.template !== 'research' || row.archivedAt !== null || row.status !== 'active')
      return null;
    const file = store.readMissionYaml(id);
    const binding = file.mission.overleaf;
    if (file.mission.template !== 'research' || binding?.state !== 'ready') return null;
    const node = store.getNodeRow(id, binding.nodeId);
    if (
      !node?.client ||
      node.hcMachine !== binding.machine ||
      (node.effectiveWorkspacePath ?? node.workspacePath) !== binding.directory
    )
      return null;
    return binding;
  }

  invalidate(id: string) {
    const installation = this.installing.get(id);
    if (installation) {
      const row = this.options.store.getMissionRow(id);
      let valid = false;
      try {
        const binding =
          row?.status === 'active' && row.archivedAt === null
            ? this.options.store.readMissionYaml(id).mission.overleaf
            : null;
        valid = binding?.state === 'pending' && binding.generation === installation.generation;
      } finally {
        if (!valid) installation.controller.abort();
      }
    }
    const state = this.runtimes.get(id);
    if (!state) return;
    let current: OverleafBinding | null = null;
    try {
      current = this.current(id);
    } catch {
      /* Invalid configuration pauses the binding. */
    }
    if (JSON.stringify(current) === JSON.stringify(state.binding)) return;
    state.controller.abort();
    this.runtimes.delete(id);
    try {
      state.schedule.cancel();
    } catch {
      /* Old approvals are scoped to the retired generation. */
    }
  }

  private runtime(id: string, generation?: string) {
    if (this.shutdown.signal.aborted) throw new PaperError('stopped', 'Server stopping.', 503);
    const binding = this.current(id);
    if (!binding || (generation !== undefined && generation !== binding.generation)) {
      throw new PaperError('stale', 'Paper binding changed. Refresh the Mission.');
    }
    const cached = this.runtimes.get(id);
    if (cached && JSON.stringify(cached.binding) === JSON.stringify(binding)) return cached;
    if (cached) this.invalidate(id);
    const runtime = {
      binding,
      controller: new AbortController(),
      schedule: new PaperSchedule(this.options.store.muhoHome, id, binding),
    };
    this.runtimes.set(id, runtime);
    return runtime;
  }

  private async call<T>(target: PaperTarget, action: PaperAction, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    const { binding, id } = target;
    if (this.runtime(id, binding.generation).binding !== binding)
      throw new PaperError('stale', 'Binding changed.');
    const job: RemotePaperJob = { type: 'action', target, action };
    let result: unknown;
    if (binding.machine === 'local') result = await this.local.run(job, signal);
    else {
      result = await this.request(binding.machine, job, signal);
      if (action.op === 'pdf' && typeof result === 'string') result = Buffer.from(result, 'base64');
    }
    signal.throwIfAborted();
    return result as T;
  }

  request<T>(machine: string, job: RemotePaperJob, signal: AbortSignal) {
    return this.remote.request<T>(machine, { serverId: this.options.serverId, job }, signal);
  }

  async install(target: PaperTarget, signal: AbortSignal) {
    const { id, binding } = target;
    const controller = new AbortController();
    this.installing.get(id)?.controller.abort();
    this.installing.set(id, { generation: binding.generation, controller });
    const active = AbortSignal.any([signal, controller.signal, this.shutdown.signal]);
    try {
      this.invalidate(id);
      active.throwIfAborted();
      return await this.request<{ rootDoc?: string; different: string[] }>(
        binding.machine,
        { type: 'install', target },
        active,
      );
    } finally {
      if (this.installing.get(id)?.controller === controller) this.installing.delete(id);
    }
  }

  private async locked<T>(
    id: string,
    generation: string | undefined,
    signal: AbortSignal,
    work: (state: Runtime, target: PaperTarget, active: AbortSignal) => Promise<T>,
  ) {
    const state = this.runtime(id, generation);
    const active = AbortSignal.any([state.controller.signal, signal, this.shutdown.signal]);
    return withOverleafProjectLock(state.binding.projectUrl, async () => {
      active.throwIfAborted();
      if (this.runtime(id, state.binding.generation) !== state)
        throw new PaperError('stale', 'Binding changed.');
      try {
        return await work(state, { id, binding: state.binding }, active);
      } catch (error) {
        const reason = paperError(error);
        if (!state.controller.signal.aborted && !['stale', 'invalid_params'].includes(reason.kind))
          state.schedule.failure(reason);
        throw reason;
      }
    });
  }

  private tick() {
    const { store } = this.options;
    for (const row of store.listVisibleMissions()) {
      const id = row.id;
      if (row.template !== 'research' || row.status !== 'active' || this.checking.has(id)) continue;
      try {
        const { schedule, binding } = this.runtime(id);
        if (!schedule.due) continue;
        this.checking.add(id);
        this.runJob(
          this.locked(
            id,
            binding.generation,
            this.shutdown.signal,
            async (state, target, signal) => {
              const wasScheduled = state.schedule.status.scheduled;
              const controller = new AbortController();
              this.checkingApprovals.set(id, controller);
              const active = AbortSignal.any([signal, controller.signal]);
              try {
                await state.schedule.tick(
                  () => this.call<PaperSyncPreview>(target, { op: 'preview' }, active),
                  (input) =>
                    this.call<PaperPublishResult>(target, { op: 'publish', ...input }, active),
                );
              } finally {
                this.checkingApprovals.delete(id);
              }
              if (wasScheduled) this.options.notify(id);
            },
          ).finally(() => this.checking.delete(id)),
        );
      } catch {
        /* Missing or paused research bindings are inert. */
      }
    }
  }

  noteChange(id: string, nodeId: string, completion?: string) {
    if (this.shutdown.signal.aborted) return;
    const { store } = this.options;
    if (store.getMissionRow(id)?.template !== 'research') return;
    const node = store.getNodeRow(id, nodeId);
    if (
      !node ||
      (completion && (!node.client || node.completionId !== completion || node.hcStatus !== 'done'))
    )
      return;
    const key = completion ? JSON.stringify([node.id, node.sessionId, completion]) : undefined;
    const source = completion ? 'Agent · ' + nodeId : 'local';
    this.runJob(
      this.locked(id, undefined, this.shutdown.signal, async ({ schedule }, target, signal) => {
        if (key && schedule.seen(key)) return;
        if (!key && target.binding.nodeId !== nodeId) return;
        const event = await this.call<{ changed: number } | null>(
          target,
          { op: 'checkpoint', source },
          signal,
        );
        schedule.checkpoint(event?.changed ?? 0, key);
        if (event) this.options.notify(id);
      }),
    );
  }

  private async sync(c: Context, id: string, path: string, body: Record<string, unknown>) {
    const { generation } = selector.pick({ generation: true }).parse(body);
    const { schedule } = this.runtime(id, generation);
    if (path === 'status') return schedule.status;
    if (path === 'cancel') {
      this.checkingApprovals.get(id)?.abort();
      schedule.cancel();
      if (schedule.status.uncertain)
        throw new PaperError('unknown', 'Check the remote before retrying.');
      return { ok: true };
    }
    return this.locked(id, generation, c.req.raw.signal, async (state, target, signal) => {
      if (path === 'dismiss') {
        state.schedule.dismiss(selector.parse(body).revision);
        return { ok: true };
      }
      const action = actions.parse({ ...body, op: path });
      switch (action.op) {
        case 'preview': {
          const preview = await this.call<PaperSyncPreview>(target, action, signal);
          state.schedule.review(preview);
          return preview;
        }
        case 'publish': {
          if (action.schedule) {
            const preview = await this.call<PaperSyncPreview>(target, { op: 'preview' }, signal);
            if (
              preview.files.some((file) => file.kind === 'conflict') ||
              preview.revision !== action.revision ||
              !action.files.every((path) =>
                preview.files.some(
                  (file) => file.path === path && ['new', 'local', 'merged'].includes(file.kind),
                ),
              )
            ) {
              throw new PaperError('stale', 'Review the latest text changes.');
            }
            state.schedule.approve(action);
            return { results: [], scheduled: true };
          }
          return state.schedule.publish(action, (input: PaperPublishInput) =>
            this.call<PaperPublishResult>(target, { ...input, op: 'publish' }, signal),
          );
        }
        case 'history':
          return this.call(target, action, signal);
        case 'restore': {
          const report = await this.call<PaperPublishResult>(target, action, signal);
          state.schedule.checkpoint(report.results.length);
          if (report.results.some((file) => !file.ok))
            throw new PaperError('partial', 'Some files could not be restored. Check history.');
          return report;
        }
        default:
          throw new PaperError('invalid_params', 'Unknown sync command.', 400);
      }
    });
  }

  register(app: Hono) {
    const guard = async (c: Context, run: () => Promise<unknown>) => {
      const auth = c.get('operatorAuth' as never) as { role: string } | undefined;
      if (auth?.role !== 'operator')
        return c.json({ error: { kind: 'forbidden', message: 'Operator access required' } }, 403);
      try {
        const result = await run();
        if (Buffer.isBuffer(result))
          return new Response(new Uint8Array(result), {
            headers: {
              'Content-Type': 'application/pdf',
              'Cache-Control': 'private, no-store',
              'Content-Disposition': 'inline; filename="paper.pdf"',
              'X-Content-Type-Options': 'nosniff',
            },
          });
        if (result == null)
          return c.json({ error: { kind: 'not_found', message: 'Compile a preview first.' } }, 404);
        return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
      } catch (error) {
        return handleError(error);
      }
    };
    for (const action of ['login', 'verify']) {
      app.post('/api/ui/overleaf/' + action, (c) =>
        guard(c, async () => {
          const { machine, projectUrl, directory } = authRequest.parse(await c.req.json());
          const signal = AbortSignal.any([c.req.raw.signal, this.shutdown.signal]);
          if (action === 'login' && (machine !== 'local' || this.options.headless)) {
            throw new PaperError('headless', 'Use olcli auth on the execution machine.', 400);
          }
          const normalized = normalizeOverleafProjectUrl(projectUrl).projectUrl;
          const matching = [...this.options.store.listVisibleMissions()]
            .filter((row) => row.template === 'research' && row.status === 'active')
            .flatMap((row) => {
              try {
                const binding = this.current(row.id);
                return binding?.machine === machine && binding.projectUrl === normalized
                  ? [row.id]
                  : [];
              } catch {
                return [];
              }
            });
          try {
            const checked =
              machine === 'local'
                ? await this.local.verify(normalized, action === 'login', signal, directory)
                : await this.request(
                    machine,
                    { type: 'verify', projectUrl: normalized, directory },
                    signal,
                  );
            for (const id of matching) this.runtime(id).schedule.reconnect();
            return checked;
          } catch (error) {
            const reason = paperError(error);
            for (const id of matching) {
              this.checkingApprovals.get(id)?.abort();
              this.runtime(id).schedule.failure(reason);
            }
            throw reason;
          }
        }),
      );
    }
    for (const route of [
      'preview',
      'publish',
      'restore',
      'dismiss',
      'cancel',
      'history',
      'status',
    ]) {
      const method = route === 'history' || route === 'status' ? 'get' : 'post';
      app[method](base + '/sync/' + route, (c) =>
        guard(c, async () => {
          const params = method === 'get' ? c.req.query() : await c.req.json();
          return this.sync(c, c.req.param('id')!, route, params);
        }),
      );
    }
    for (const route of ['pdf', 'synctex', 'compile', 'last']) {
      const method = route === 'pdf' || route === 'last' ? 'get' : 'post';
      app[method](base + '/' + (route === 'last' ? 'compile' : route), (c) =>
        guard(c, async () => {
          const params = method === 'get' ? c.req.query() : await c.req.json();
          const { generation } = selector.pick({ generation: true }).parse(params);
          const action = actions.parse({ ...params, op: route });
          const id = c.req.param('id')!;
          const { binding, controller } = this.runtime(id, generation);
          return this.call(
            { id, binding },
            action,
            AbortSignal.any([c.req.raw.signal, controller.signal]),
          );
        }),
      );
    }
  }
}
