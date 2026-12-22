import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import type { SuperAgentEntry } from '@muho/shared';
import type { InboxItemRecord, SubscriptionAndInboxService } from '../comm/subscriptions.ts';
import { sha256Hex } from '../storage/mission-store.ts';
import { redactSecrets } from '../storage/redact.ts';
import type { SuperAgentService } from '../superagent/superagent-service.ts';
import { type FeishuConfig, type FeishuTransport, parseMessage } from './transport.ts';

type Message = NonNullable<ReturnType<typeof parseMessage>>;
interface Reply {
  kind: 'receipt' | 'result' | 'question' | 'terminal' | 'resolution';
  entry_id: string;
  parent_id: string;
  inbox_id?: string | null;
  version?: string | null;
}
interface Pending extends Reply {
  uuid: string;
  chat_id: string;
  body: string;
  attempts: number;
  first_attempt: number | null;
}
interface Track {
  entry_id: string;
  origin_entry_ids: string;
  session_id: string;
}

function revision(item: InboxItemRecord, session: string) {
  return sha256Hex(
    JSON.stringify([
      item.id,
      item.createdAt,
      item.missionId,
      item.nodeId,
      session,
      item.kind,
      item.title,
      item.summary,
      item.question,
      item.options,
    ]),
  );
}

// Only concise text may leave the Server. Omit raw tool and control envelopes even in a tagged answer.
const internal =
  /\[SILENT_ACK\]|\[tool:|\[muho_batch|\[ui_focus:|\[reply_to=|<\/?(?:muho_|tool_call|tool_result|thinking)|"type"\s*:\s*"(?:function_call|tool_use|tool_result)"/i;

export class FeishuLedger {
  private readonly scope: string;
  private readonly source: string;

  constructor(
    private readonly db: Database,
    private readonly config: FeishuConfig,
    private readonly router: SuperAgentService,
    private readonly inbox: SubscriptionAndInboxService,
  ) {
    this.scope = sha256Hex(JSON.stringify([config.tenant_key, config.app_id]));
    this.source = `feishu:${sha256Hex(JSON.stringify([this.scope, config.open_id]))}`;
  }

  private remember(message: Message, entryId: string | null, inboxId: string | null) {
    this.db.run(
      `INSERT INTO feishu_inbound(scope, message_id, source, chat_id, entry_id, inbox_id)
      VALUES(?, ?, ?, ?, ?, ?)`,
      [this.scope, message.id, this.source, message.chat, entryId, inboxId],
    );
  }

  async receive(raw: unknown) {
    const message = parseMessage(this.config, raw);
    if (!message) return;
    const pinned = this.db
      .query<{ chat_id: string }, [string]>(
        'SELECT chat_id FROM feishu_inbound WHERE source = ? LIMIT 1',
      )
      .get(this.source);
    if (pinned && message.chat !== pinned.chat_id) return;
    if (
      this.db
        .query('SELECT 1 FROM feishu_inbound WHERE scope = ? AND message_id = ?')
        .get(this.scope, message.id)
    )
      return;

    let replyToId: string | undefined;
    if (message.parent) {
      const ref = this.db
        .query<Reply, [string, string]>(
          "SELECT * FROM feishu_outbox WHERE source = ? AND message_id = ? AND status = 'sent'",
        )
        .get(this.source, message.parent);
      if (ref?.inbox_id) {
        this.db
          .transaction(() => {
            this.remember(message, null, ref.inbox_id ?? null);
            if (ref.kind !== 'question') return;
            const item = this.openItem(ref);
            if (item?.kind === 'need_human') {
              this.inbox.resolveInboxItem({
                missionId: item.missionId,
                itemId: item.id,
                resolutionText: message.text,
                actorNode: 'user:feishu',
              });
            }
          })
          .immediate();
        return;
      }
      replyToId =
        ref?.entry_id ??
        this.db
          .query<{ entry_id: string }, [string, string]>(
            'SELECT entry_id FROM feishu_inbound WHERE source = ? AND message_id = ?',
          )
          .get(this.source, message.parent)?.entry_id;
      // Never reinterpret an unrecognized quote as a new delegation.
      if (!replyToId) return;
    }
    await this.router.sendUserMessage(
      {
        text: message.text,
        source: this.source,
        idempotencyKey: message.id,
        replyToId,
      },
      { awaitDelivery: false, onAccepted: (id) => this.remember(message, id, null) },
    );
  }

  private queue(reply: Reply, key: string, text: string) {
    if (!text.trim() || text.includes('\x1b') || internal.test(text)) return;
    const sanitized = redactSecrets(text.replaceAll(this.config.app_secret, '[REDACTED]'));
    const body =
      Buffer.byteLength(JSON.stringify({ text: sanitized })) > 28000
        ? '内容较长，请在 Muho 工作台查看完整消息。'
        : sanitized;
    this.db.run(
      `INSERT INTO feishu_outbox
      (uuid, source, dedupe_key, parent_id, entry_id, inbox_id, version, kind, body)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source, dedupe_key) DO NOTHING`,
      [
        randomUUID(),
        this.source,
        key,
        reply.parent_id,
        reply.entry_id,
        reply.inbox_id ?? null,
        reply.version ?? null,
        reply.kind,
        body,
      ],
    );
  }

  /** Resolve every declared origin through Server-owned input rows. Never trust a focus or a label. */
  private parents(origins: unknown): string[] {
    if (!Array.isArray(origins) || !origins.length) return [];
    const parents = [];
    for (const id of origins) {
      if (typeof id !== 'string') return [];
      const input = this.db
        .query<{ message_id: string }, [string, string]>(
          `SELECT i.message_id FROM feishu_inbound i JOIN superagent_prompts p ON p.entry_id=i.entry_id
         AND p.source=i.source AND p.dedupe_key=i.message_id WHERE i.source=? AND i.entry_id=?`,
        )
        .get(this.source, id);
      if (!input) return [];
      parents.push(input.message_id);
    }
    return parents;
  }

  // Called inside the originating transaction. A verified round is published by
  // the Server itself, independently of the Router's subsequent silent callback.
  onEntry(entry: SuperAgentEntry) {
    if (entry.visibility !== 'visible') return;
    const receipt =
      entry.role === 'action' && entry.kind === 'delivery_track' && entry.linked_message_id;
    const meta = entry.meta;
    const round = typeof meta.roundId === 'string' ? meta.roundId : null;
    const verified = round && meta.task_verified === true;
    const result =
      entry.role === 'assistant' &&
      entry.kind === 'chat' &&
      (verified || (meta.explicit_answer === true && typeof meta.batch_id === 'string'));
    if (!receipt && !result) return;
    const origins = meta.origin_entry_ids;
    const parents = this.parents(origins);
    if (!parents.length || !Array.isArray(origins) || entry.reply_to_id !== origins[0]) return;
    if (
      result &&
      Array.isArray(meta.items) &&
      meta.items.some((item) => item.reason === 'blocked_confirmed')
    )
      return;
    const events =
      Array.isArray(meta.event_ids) && meta.event_ids.length ? meta.event_ids : origins;
    // Continuations list prior inputs for verification. Only the initiating
    // message of this round should receive its receipt and result.
    for (const parent of round ? parents.slice(0, 1) : parents) {
      const key = receipt ? ['receipt', receipt] : ['result', ...events.slice().sort()];
      this.queue(
        {
          kind: receipt ? 'receipt' : 'result',
          entry_id: entry.id,
          parent_id: parent,
          version: round,
        },
        JSON.stringify(verified ? [parent, 'verified', round] : [parent, ...key]),
        entry.content,
      );
    }
  }

  // A node can be handling several co-delivered requests. Only a single, delivered
  // delegation in the current Session can identify a question without ambiguity.
  private currentTrack(item: InboxItemRecord) {
    if (!item.nodeId) return null;
    const tracks = this.db
      .query<Track, [string, string]>(`
      SELECT e.id AS entry_id, t.origin_entry_ids, n.session_id
      FROM superagent_tracks t
      JOIN nodes n ON n.mission_id=t.mission_id AND n.id=t.node_id
      JOIN messages m ON m.id=t.linked_message_id
      JOIN superagent_entries e ON e.linked_message_id=m.id AND e.kind='delivery_track'
      WHERE t.mission_id=? AND t.node_id=? AND t.status='watching'
        AND t.session_id=n.session_id AND n.delivery_hold IS NULL AND m.status='delivered'
        AND m.target_turn IS NOT NULL AND m.target_turn >= n.last_turn
        AND NOT EXISTS (SELECT 1 FROM messages other
          WHERE other.mission_id=m.mission_id AND other.to_node=m.to_node
          AND other.status='delivered' AND other.delivered_at>=m.delivered_at
          AND other.target_turn>=m.target_turn AND other.id<>m.id)
      LIMIT 2`)
      .all(item.missionId, item.nodeId);
    if (tracks.length !== 1) return null;
    const track = tracks[0];
    const parents = this.parents(JSON.parse(track.origin_entry_ids ?? '[]'));
    return parents.length === 1 ? { ...track, parent: parents[0] } : null;
  }

  private openItem(ref: Reply) {
    const row = this.db
      .query<{ mission_id: string; session_id: string }, [string]>(
        `SELECT i.mission_id,n.session_id FROM inbox_items i JOIN nodes n
       ON n.mission_id=i.mission_id AND n.id=i.node_id
       WHERE i.id=? AND i.status='open' AND n.delivery_hold IS NULL`,
      )
      .get(ref.inbox_id ?? '');
    if (!row?.session_id) return null;
    const item = this.inbox.listInbox(row.mission_id).find((item) => item.id === ref.inbox_id);
    return item && revision(item, row.session_id) === ref.version ? item : null;
  }

  onInbox(item: InboxItemRecord) {
    if (item.status === 'resolved') {
      const original = this.db
        .query<Reply, [string, string]>(
          `SELECT * FROM feishu_outbox WHERE source=? AND inbox_id=? AND kind IN ('question','terminal')
         AND (status='sent' OR attempts>0)`,
        )
        .get(this.source, item.id);
      if (!original) return;
      if (original.kind === 'question') {
        const node = this.db
          .query<{ session_id: string }, [string, string]>(
            'SELECT session_id FROM nodes WHERE mission_id=? AND id=?',
          )
          .get(item.missionId, item.nodeId ?? '');
        if (!node?.session_id || revision(item, node.session_id) !== original.version) return;
      }
      const text =
        original.kind === 'terminal'
          ? '终端提醒已解除。'
          : item.autoResolved
            ? '请示已关闭。'
            : `请示已处理。${item.resolutionText ?? ''}`;
      this.queue({ ...original, kind: 'resolution' }, `resolution:${item.id}`, text);
      return;
    }
    if (item.kind !== 'need_human' && item.kind !== 'blocked_dialog') return;
    const track = this.currentTrack(item);
    if (!track) return;
    const terminal = item.kind === 'blocked_dialog';
    const target = `@${item.missionId}/${item.nodeId}`;
    const body = terminal
      ? `${target} 需要登录、授权或菜单操作，请打开对应终端处理。`
      : [`${target} · ${item.title}`, item.question, ...item.options, '请引用本条消息答复。']
          .filter(Boolean)
          .join('\n');
    this.queue(
      {
        kind: terminal ? 'terminal' : 'question',
        entry_id: track.entry_id,
        parent_id: track.parent,
        inbox_id: item.id,
        version: revision(item, track.session_id),
      },
      `inbox:${item.id}`,
      body,
    );
  }

  counts() {
    return this.db
      .query<{ pending: number; unconfirmed: number }, [string]>(
        `SELECT count(*) FILTER (WHERE status='queued') AS pending,
       count(*) FILTER (WHERE status='unconfirmed') AS unconfirmed
       FROM feishu_outbox WHERE source=? AND status IN ('queued','unconfirmed')`,
      )
      .get(this.source);
  }

  async sendNext(transport: FeishuTransport) {
    const now = Date.now();
    const job = this.db
      .query<Pending, [string, number]>(`
      SELECT o.*, i.chat_id FROM feishu_outbox o JOIN feishu_inbound i
      ON o.source=i.source AND o.parent_id=i.message_id
      WHERE o.source=? AND o.status='queued' AND o.retry_at<=?
      ORDER BY o.retry_at, o.rowid LIMIT 1`)
      .get(this.source, now);
    if (!job) return;
    if (job.kind === 'result' && job.version) {
      const decision = this.router.checkTaskReply(job.version, job.entry_id);
      if (decision === 'wait') {
        // Let unrelated jobs run while the Router classifies a new reference.
        this.db.run('UPDATE feishu_outbox SET retry_at=? WHERE uuid=?', [now + 1000, job.uuid]);
        return;
      }
      if (decision === 'superseded') {
        this.db.run("UPDATE feishu_outbox SET status='cancelled' WHERE uuid=?", [job.uuid]);
        return;
      }
    }
    const cancelled =
      job.kind === 'receipt' &&
      !this.db
        .query(
          `SELECT 1 FROM superagent_entries e JOIN messages m ON m.id=e.linked_message_id
       WHERE e.id=? AND m.status NOT IN ('cancelled','failed')`,
        )
        .get(job.entry_id);
    if (
      cancelled ||
      ((job.kind === 'terminal' || job.kind === 'question') && !this.openItem(job))
    ) {
      this.db.run("UPDATE feishu_outbox SET status='cancelled' WHERE uuid=?", [job.uuid]);
      return;
    }
    // Feishu's UUID replay protection lasts one hour. Reserve a safety margin for timeouts.
    if (
      job.first_attempt !== null &&
      (now < job.first_attempt || now - job.first_attempt >= 55 * 60_000)
    ) {
      this.db.run("UPDATE feishu_outbox SET status='unconfirmed' WHERE uuid=?", [job.uuid]);
      return;
    }
    const delay = Math.min(300000, 1000 * 2 ** Math.min(job.attempts, 9));
    const claim = this.db.run(
      `UPDATE feishu_outbox SET attempts=attempts+1,
      first_attempt=coalesce(first_attempt,?), retry_at=? WHERE uuid=? AND status='queued' AND retry_at<=?`,
      [now, now + delay, job.uuid, now],
    );
    if (!claim.changes) return;
    try {
      const sent = await transport.reply(job.parent_id, job.body, job.uuid);
      if (sent.chat !== job.chat_id || !/^om_[a-zA-Z0-9_-]+$/.test(sent.id)) return;
      this.db.run("UPDATE feishu_outbox SET status='sent',message_id=? WHERE uuid=?", [
        sent.id,
        job.uuid,
      ]);
    } catch {
      // Persisted backoff and UUID survive a crash or a lost acknowledgement.
    }
  }
}
