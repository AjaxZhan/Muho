import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MuhoDaemon } from '@muho/core';
import { MockHcClient } from '@muho/hc-client';
import { type CliIo, runCli } from '../src/runner.ts';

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

function createTestIo(options: {
  cwd: string;
  env: Record<string, string | undefined>;
  isTty?: boolean;
}) {
  let out = '';
  let err = '';
  const io: CliIo = {
    cwd: options.cwd,
    env: options.env,
    isTty: options.isTty ?? false,
    readStdin: async () => '',
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  };
  return { io, getStdout: () => out, getStderr: () => err };
}

describe('@muho/cli glossary commands', () => {
  it('supports Operator add/explain/ls and Managed Node read-only search/get while blocking node writes', async () => {
    const muhoHome = makeTmp('muho-cli-glossary-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
      glossaryRunner: async (input) => {
        const idMatches = [...input.prompt.matchAll(/id: "([^"]+)"\nterm: "([^"]+)"/g)];
        return {
          rawOutput: JSON.stringify({
            items: idMatches.map((m) => ({
              id: m[1],
              term: m[2],
              summary: `${m[2]} summary`,
              context_meaning: `${m[2]} context meaning`,
              example: `${m[2]} example`,
              tags: ['cli'],
              aliases: [],
            })),
          }),
        };
      },
    });

    const runtime = await daemon.start(0);
    try {
      const opEnv = { MUHO_HOME: muhoHome };

      // Create mission
      const mIo = createTestIo({ cwd: muhoHome, env: opEnv });
      expect(await runCli(['mission', 'create', 'm-gl', '--name', 'Glossary Test'], mIo.io)).toBe(
        0,
      );

      // Operator adds a queued term and explains it
      const addIo = createTestIo({ cwd: muhoHome, env: opEnv });
      expect(
        await runCli(
          ['glossary', 'add', 'Worktree', '-m', 'm-gl', '--context', 'git worktree isolation'],
          addIo.io,
        ),
      ).toBe(0);

      const expIo = createTestIo({ cwd: muhoHome, env: opEnv });
      expect(await runCli(['glossary', 'explain', '-m', 'm-gl', '--json'], expIo.io)).toBe(0);
      const expParsed = JSON.parse(expIo.getStdout()) as { explained: Array<{ term: string }> };
      expect(expParsed.explained.map((e) => e.term)).toEqual(['Worktree']);

      // Managed Node searches and gets the explained term
      daemon.store.addNodeToMission('m-gl', {
        id: 'dev',
        description: 'Dev node',
        parent: null,
        hc: { machine: 'local', space: 'm-gl', tag: 'dev', address: null },
        workspace: { path: muhoHome, isolation: 'none' },
        agent: { client: 'codex', session_id: null, role: 'dev' },
      });
      const nodeToken = daemon.auth.issueNodeToken('m-gl', 'dev');
      const nodeEnv = {
        MUHO_HUB_URL: runtime.url,
        MUHO_NODE_TOKEN: nodeToken,
        MUHO_MISSION: 'm-gl',
        MUHO_NODE: 'dev',
      };

      const searchIo = createTestIo({ cwd: muhoHome, env: nodeEnv });
      expect(await runCli(['glossary', 'search', 'Worktree', '--json'], searchIo.io)).toBe(0);
      const searchParsed = JSON.parse(searchIo.getStdout()) as {
        items: Array<{ term: string; summary: string }>;
      };
      expect(searchParsed.items).toHaveLength(1);
      expect(searchParsed.items[0].term).toBe('Worktree');

      const getIo = createTestIo({ cwd: muhoHome, env: nodeEnv });
      expect(await runCli(['glossary', 'get', 'Worktree', '--json'], getIo.io)).toBe(0);
      const getParsed = JSON.parse(getIo.getStdout()) as { item: { term: string } | null };
      expect(getParsed.item?.term).toBe('Worktree');

      // Managed Node cannot mutate/add glossary items (exit code 4)
      const forbiddenIo = createTestIo({ cwd: muhoHome, env: nodeEnv });
      expect(await runCli(['glossary', 'add', 'ShouldFail'], forbiddenIo.io)).toBe(4);
    } finally {
      await daemon.stop();
    }
  });
});
