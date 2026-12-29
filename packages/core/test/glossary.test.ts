import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import {
  extractExplainedEntries,
  type GlossaryExplainRunnerInput,
  MuhoDaemon,
} from '../src/index.ts';

const cleanupDirs: string[] = [];

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('GlossaryService & Daemon Glossary API', () => {
  it('parses raw, fenced, and wrapped JSON explanation payloads', () => {
    const fenced = [
      'Here is the explanation:',
      '```json',
      JSON.stringify({
        items: [
          {
            id: 'gl_1',
            term: 'CSWSH',
            summary: '跨站 WebSocket 劫持',
            context_meaning: '防止恶意网页直连本地 PTY WS',
            example: '校验 Origin + HttpOnly Cookie',
            tags: ['security', 'websocket'],
            aliases: ['Cross-Site WebSocket Hijacking'],
          },
        ],
      }),
      '```',
    ].join('\n');

    const entries = extractExplainedEntries(fenced);
    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe('gl_1');
    expect(entries[0].summary).toContain('跨站');
    expect(entries[0].aliases).toEqual(['Cross-Site WebSocket Hijacking']);
  });

  it('persists glossary defaults, batch-explains terms in read-only mode, allows revision, syncs shared/glossary.md, and scopes Agent retrieval per Mission', async () => {
    const muhoHome = makeTmp('muho-glossary-test-');
    const hc = new MockHcClient();
    const runnerCalls: GlossaryExplainRunnerInput[] = [];

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
      glossaryRunner: async (input) => {
        runnerCalls.push(input);
        const idMatches = [...input.prompt.matchAll(/id: "([^"]+)"\nterm: "([^"]+)"/g)];
        const items = idMatches.map((m) => ({
          id: m[1],
          term: m[2],
          summary: `${m[2]} 的一句话白话解释`,
          context_meaning: `在当前终端语境下，${m[2]} 用于解决核心协作问题`,
          example: `例如使用 ${m[2]} 进行验证`,
          tags: ['architecture'],
          aliases: m[2] === 'WAL' ? ['Write-Ahead Logging'] : [],
        }));
        return { rawOutput: JSON.stringify({ items }) };
      },
    });

    const runtime = await daemon.start(0);
    try {
      const authHeaders = {
        Authorization: `Bearer ${runtime.token}`,
        'Content-Type': 'application/json',
      };

      // 1. Create two missions (m1 and m2) to test per-mission Agent isolation
      const m1Res = await fetch(`${runtime.url}/api/ui/missions`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          mission: {
            version: 1,
            mission: {
              id: 'mission-a',
              name: 'Mission A',
              background: 'Working on SQLite WAL & PTY streaming.',
            },
            nodes: [],
          },
        }),
      });
      expect(m1Res.status).toBe(201);
      const m2Res = await fetch(`${runtime.url}/api/ui/missions`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          mission: {
            version: 1,
            mission: {
              id: 'mission-b',
              name: 'Mission B',
              background: 'Separate project.',
            },
            nodes: [],
          },
        }),
      });
      expect(m2Res.status).toBe(201);

      // 2. Configure Glossary defaults in models.yaml
      const putDefRes = await fetch(`${runtime.url}/api/ui/glossary/defaults`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          enabled: true,
          client: 'codex',
          model: 'gpt-5-mini',
          effort: 'low',
          trigger_modifier: 'alt',
          context_lines: 10,
          default_scope: 'mission',
        }),
      });
      expect(putDefRes.status).toBe(200);
      const putDefBody = (await putDefRes.json()) as {
        defaults: {
          client: string;
          model: string;
          trigger_modifier: string;
          context_lines: number;
        };
      };
      expect(putDefBody.defaults.client).toBe('codex');
      expect(putDefBody.defaults.model).toBe('gpt-5-mini');
      expect(putDefBody.defaults.trigger_modifier).toBe('alt');
      expect(putDefBody.defaults.context_lines).toBe(10);

      // 3. Enqueue two terms in mission-a and one global term
      const addWal = await fetch(`${runtime.url}/api/ui/glossary`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          term: 'WAL',
          mission_id: 'mission-a',
          context_snippet: 'PRAGMA journal_mode = WAL;\nSQLite concurrent reads',
          source_node_id: 'writer',
          source_client: 'codex',
        }),
      });
      expect(addWal.status).toBe(201);

      const addReconcile = await fetch(`${runtime.url}/api/ui/glossary`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          term: 'Reconcile',
          mission_id: 'mission-a',
          context_snippet: 'Compare desired mission.yaml against live hc-core state',
        }),
      });
      expect(addReconcile.status).toBe(201);

      const addGlobal = await fetch(`${runtime.url}/api/ui/glossary`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          term: 'PTY',
          mission_id: null,
          status: 'done',
          summary: '伪终端设备，用于承载交互式 CLI 会话',
          tags: ['unix'],
        }),
      });
      expect(addGlobal.status).toBe(201);

      // 4. Batch explain queued terms in mission-a
      const explainRes = await fetch(`${runtime.url}/api/ui/glossary/explain`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ mission_id: 'mission-a' }),
      });
      expect(explainRes.status).toBe(200);
      const explainBody = (await explainRes.json()) as {
        explained: Array<{ id: string; term: string; status: string; summary: string }>;
        failed: unknown[];
        client: string;
        model: string;
      };
      expect(explainBody.explained).toHaveLength(2);
      expect(explainBody.failed).toHaveLength(0);
      expect(explainBody.client).toBe('codex');
      expect(explainBody.model).toBe('gpt-5-mini');
      expect(runnerCalls).toHaveLength(1);
      expect(runnerCalls[0].prompt).toContain('PRAGMA journal_mode = WAL');

      // 5. Verify shared/glossary.md auto-sync
      const sharedGlossaryPath = join(muhoHome, 'missions', 'mission-a', 'shared', 'glossary.md');
      expect(existsSync(sharedGlossaryPath)).toBe(true);
      const mdBefore = readFileSync(sharedGlossaryPath, 'utf8');
      expect(mdBefore).toContain('### WAL');
      expect(mdBefore).toContain('### Reconcile');
      expect(mdBefore).toContain('### PTY');

      // 6. User revises WAL definition and verifies persistence + shared/glossary.md update
      const walItem = explainBody.explained.find((i) => i.term === 'WAL');
      expect(walItem).toBeDefined();
      if (!walItem) throw new Error('WAL item missing');
      const patchRes = await fetch(`${runtime.url}/api/ui/glossary/${walItem.id}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          summary: '预写日志模式：写操作先顺序追加到 .db-wal 文件，实现读写并发',
          tags: ['sqlite', 'storage'],
        }),
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as {
        item: { summary: string; user_edited: boolean };
      };
      expect(patched.item.user_edited).toBe(true);
      expect(patched.item.summary).toContain('预写日志模式');
      expect(readFileSync(sharedGlossaryPath, 'utf8')).toContain('预写日志模式');

      // 7. Managed Node token retrieval: mission-a Agent sees WAL + global PTY; mission-b Agent sees only global PTY
      daemon.store.addNodeToMission('mission-a', {
        id: 'writer',
        description: 'Writer node',
        parent: null,
        hc: { machine: 'local', space: 'mission-a', tag: 'writer', address: null },
        workspace: { path: '/tmp', isolation: 'none' },
        agent: { client: 'codex', session_id: null, role: 'writer' },
      });
      daemon.store.addNodeToMission('mission-b', {
        id: 'worker',
        description: 'Worker node',
        parent: null,
        hc: { machine: 'local', space: 'mission-b', tag: 'worker', address: null },
        workspace: { path: '/tmp', isolation: 'none' },
        agent: { client: 'codex', session_id: null, role: 'worker' },
      });
      const tokenA = daemon.auth.issueNodeToken('mission-a', 'writer');
      const tokenB = daemon.auth.issueNodeToken('mission-b', 'worker');

      const agentARes = await fetch(`${runtime.url}/api/agent/glossary/search`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query: 'Write-Ahead Logging' }),
      });
      expect(agentARes.status).toBe(200);
      const agentABody = (await agentARes.json()) as { items: Array<{ term: string }> };
      expect(agentABody.items.map((i) => i.term)).toEqual(['WAL']);

      const agentBRes = await fetch(`${runtime.url}/api/agent/glossary/search`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenB}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query: 'WAL' }),
      });
      expect(agentBRes.status).toBe(200);
      const agentBBody = (await agentBRes.json()) as { items: Array<{ term: string }> };
      expect(agentBBody.items).toHaveLength(0);

      const agentBGlobalRes = await fetch(`${runtime.url}/api/agent/glossary/get`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenB}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ term: 'PTY' }),
      });
      expect(agentBGlobalRes.status).toBe(200);
      const agentBGlobalBody = (await agentBGlobalRes.json()) as {
        item: { term: string; summary: string } | null;
      };
      expect(agentBGlobalBody.item?.term).toBe('PTY');
    } finally {
      await daemon.stop();
    }
  });
});
