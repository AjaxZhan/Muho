import { z } from 'zod';
import { redactSecrets } from '../storage/redact.ts';

export const connection = z.object({
  endpoint: z
    .string()
    .trim()
    .max(2048)
    .transform((value, ctx) => {
      const url = URL.canParse(value) ? new URL(value) : null;
      const local = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (
        !url ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
      ) {
        ctx.addIssue({ code: 'custom', message: '请使用本机 HTTP 或远端 HTTPS 地址' });
        return z.NEVER;
      }
      return url.href.replace(/\/+$/, '');
    }),
  apiKey: z
    .string()
    .trim()
    .max(4096)
    .regex(/^[\x21-\x7e]*$/),
});

export class MemoryError extends Error {}
class MissingRecord extends MemoryError {}

type Message = {
  source_message_ids: string[];
  peer_id: string;
  role: string;
  turn_id: string;
  created_at: string;
  content: string;
};

const archive = z.object({
  status: z.string().optional(),
  messages_sha256: z.string().optional(),
  messages: z.array(
    z.object({
      peer_id: z.string(),
      role: z.string(),
      source_message_ids: z.array(z.string()),
      parts: z.array(z.object({ text: z.string().optional() })),
    }),
  ),
});

export class OpenVikingClient {
  constructor(
    private config: z.output<typeof connection>,
    private signal: AbortSignal,
  ) {}

  private async request(path: string, peer: string, body?: unknown, timeout = 5000) {
    const headers = new Headers({
      'Content-Type': 'application/json',
      'X-OpenViking-Actor-Peer': peer,
    });
    if (this.config.apiKey) headers.set('X-API-Key', this.config.apiKey);
    const response = await fetch(this.config.endpoint + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      redirect: 'error',
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(timeout)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404) throw new MissingRecord('未找到 OpenViking 记录');
      if (response.status === 401 || response.status === 403)
        throw new MemoryError('请核对密钥和访问权限');
      throw new MemoryError(`OpenViking 请求失败 (HTTP ${response.status})`);
    }
    const payload = (await response.json()) as Record<string, unknown>;
    if (payload?.status === 'error') throw new MemoryError('OpenViking 返回错误');
    return payload.result ?? payload;
  }

  private async lookup(path: string, peer: string) {
    try {
      return await this.request(path, peer);
    } catch (error) {
      if (error instanceof MissingRecord) return null;
      throw error;
    }
  }

  async probe() {
    const health = z.object({ status: z.literal('ok'), version: z.string() });
    const { version } = health.parse(await this.request('/health', 'muho-probe'));
    z.object({ status: z.literal('ready') }).parse(await this.request('/ready', 'muho-probe'));
    try {
      await this.find('muho-probe', 'Muho', 5000);
    } catch (error) {
      if (error instanceof MemoryError) throw error;
      throw new MemoryError('服务可达，请检查向量检索配置');
    }
    return version;
  }

  async find(peer: string, query: string, timeout = 300) {
    const prefix = `/peers/${peer}/memories/`;
    const result = await this.request(
      '/api/v1/search/find',
      peer,
      {
        query: redactSecrets(query).slice(0, 1500),
        target_uri: `viking://~${prefix}`,
        level: 2,
        limit: 3,
        read_content: true,
      },
      timeout,
    );
    const hits = z
      .object({
        memories: z.array(
          z.object({
            uri: z.string(),
            content: z.string().nullish(),
            abstract: z.string().nullish(),
          }),
        ),
      })
      .parse(result);
    const records: string[] = [];
    for (const hit of hits.memories.slice(0, 3)) {
      const path = hit.uri.replace(/^viking:\/\/(?:user\/[^/]+|~)\//, '/');
      if (path === hit.uri || !path.startsWith(prefix) || path.includes('..')) continue;
      const text = (hit.content || hit.abstract)?.trim();
      if (text) records.push(redactSecrets(text).slice(0, 600));
    }
    return [...new Set(records)];
  }

  // One immutable batch per session. A lost acknowledgement must be reconciled
  // against the active context or its single archive before appending again.
  async sync(
    peer: string,
    session: string,
    messages: Message[],
    resume: boolean,
    task: string | null,
  ) {
    const root = `/api/v1/sessions/${session}`;
    if (task) {
      const result = await this.lookup(`/api/v1/tasks/${encodeURIComponent(task)}`, peer);
      if (result) {
        const state = z.object({ status: z.string() }).parse(result);
        if (state.status === 'completed') return null;
        if (state.status === 'cancelled') throw new MemoryError('提取已取消，请核对归档');
        if (state.status !== 'failed') return task;
      }
    }

    const existing = resume ? await this.lookup(root, peer) : null;
    let pending = messages;
    if (!existing) {
      if (task) throw new MemoryError('回执待核实');
      const created = await this.request('/api/v1/sessions', peer, {
        session_id: session,
        auto_commit_policy: null,
        memory_policy: {
          self: { enabled: false },
          peer: { enabled: true },
          memory_types: ['events', 'entities', 'preferences'],
        },
      });
      z.object({ session_id: z.literal(session), auto_commit_policy: z.null() }).parse(created);
    } else {
      const meta = z
        .object({
          session_id: z.literal(session),
          commit_count: z.number(),
          auto_commit_policy: z.null(),
          message_count: z.number(),
        })
        .parse(existing);
      const archived = meta.commit_count > 0;
      if (task && !archived) throw new MemoryError('归档待核实');
      const snapshot = archive.parse(
        await this.request(root + (archived ? '/archives/archive_001' : '/context'), peer),
      );
      if (!archived && snapshot.messages.length !== meta.message_count)
        throw new MemoryError('上下文不完整，待核实');
      for (const [index, item] of snapshot.messages.entries()) {
        const sent = messages[index];
        if (
          !sent ||
          item.role !== sent.role ||
          item.peer_id !== peer ||
          item.source_message_ids.length !== 1 ||
          item.source_message_ids[0] !== sent.source_message_ids[0] ||
          item.parts.map((p) => p.text).join('') !== sent.content
        )
          throw new MemoryError('远端消息与本地记录不一致，待核实');
      }
      pending = messages.slice(snapshot.messages.length);
      if (archived) {
        if (!pending.length && snapshot.status === 'failed' && snapshot.messages_sha256) {
          const result = await this.request(`${root}/archives/archive_001/retry`, peer, {
            expected_messages_sha256: snapshot.messages_sha256,
          });
          return z.object({ task_id: z.string().min(1) }).parse(result).task_id;
        }
        if (pending.length || snapshot.status !== 'completed') throw new MemoryError('归档待核实');
        return null;
      }
    }
    if (pending.length) {
      const response = await this.request(`${root}/messages/batch`, peer, { messages: pending });
      z.object({ added: z.literal(pending.length) }).parse(response);
    }
    const receipt = await this.request(`${root}/commit`, peer, { keep_recent_count: 0 });
    return z.object({ task_id: z.string().min(1), archived: z.literal(true) }).parse(receipt)
      .task_id;
  }
}
