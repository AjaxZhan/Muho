import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type HcClient, MockHcClient } from '@muho/hc-client';
import { MuhoDaemon } from '../src/daemon/server.ts';
import { AgyAdapter, CodexAdapter, type NodeLaunchContext } from '../src/harnesses/index.ts';
import {
  detectWorkspaceTrustPrompt,
  WorkspaceTrustAutoConfirmer,
} from '../src/harnesses/workspace-trust.ts';

describe('workspace-trust prompt detection & auto-confirmation', () => {
  test('detects real Agy 1.6.6 folder trust prompt (affirmative selected -> enter)', () => {
    const screen = [
      'Accessing workspace:',
      '/Users/dev/project/.muho-worktrees/Muho-Dev/worker-1',
      'Do you trust the contents of this project?',
      'Antigravity CLI requires permission to read, edit, and execute files here.',
      '> Yes, I trust this folder',
      '  No, exit',
      '↑/↓ Navigate · enter Confirm',
      'Gemini Neon · high',
    ].join('\n');

    expect(detectWorkspaceTrustPrompt(screen)).toEqual({
      matched: true,
      keys: ['enter'],
      kind: 'agy',
      selectedOption: 'affirmative',
    });
  });

  test('detects real Claude Code 2.1.x --dangerously-skip-permissions trust prompt (No, exit focused -> down + enter)', () => {
    const screen = [
      '────────────────────────────────────────────────────────────────────────────────',
      'Trust this folder?',
      '│ /Users/dev/project/.muho-worktrees/Muho-Dev/worker-2',
      'Files here can run code without asking. Learn more',
      '❯ No, exit',
      '  Yes, I trust this folder',
      'enter to confirm · esc to cancel',
    ].join('\n');

    expect(detectWorkspaceTrustPrompt(screen)).toEqual({
      matched: true,
      keys: ['down', 'enter'],
      kind: 'generic',
      selectedOption: 'negative',
    });
  });

  test('detects Claude Code standard trust prompt (1. Yes, proceed focused -> enter)', () => {
    const screen = [
      'Do you trust the files in this folder?',
      '/Users/dev/project/.muho-worktrees/Muho-Dev/worker-3',
      '❯ 1. Yes, proceed',
      '  2. No, exit',
    ].join('\n');

    expect(detectWorkspaceTrustPrompt(screen)).toEqual({
      matched: true,
      keys: ['enter'],
      kind: 'claude',
      selectedOption: 'affirmative',
    });
  });

  test('detects Codex trust directory prompt (› 1. Yes, continue -> enter)', () => {
    const screen = [
      'Do you trust the contents of this directory?',
      '› 1. Yes, continue',
      '  2. No, quit',
    ].join('\n');

    expect(detectWorkspaceTrustPrompt(screen)).toEqual({
      matched: true,
      keys: ['enter'],
      kind: 'codex',
      selectedOption: 'affirmative',
    });
  });

  test('rejects tool permission prompts, auth prompts, busy screens, and ambiguous focus', () => {
    // Tool permission prompt
    expect(
      detectWorkspaceTrustPrompt(
        [
          'Do you want to run this bash command?',
          'rm -rf /tmp/foo',
          '> Allow once',
          '  Deny',
        ].join('\n'),
      ),
    ).toBeNull();

    // Busy agent mentioning trust in output
    expect(
      detectWorkspaceTrustPrompt(
        [
          'Do you trust the contents of this project?',
          '> Yes, I trust this folder',
          'Esc to interrupt',
        ].join('\n'),
      ),
    ).toBeNull();

    // Auth / API key screen
    expect(
      detectWorkspaceTrustPrompt(
        [
          'Trust this folder?',
          'Please sign in with your API key first',
          '> Yes, proceed',
        ].join('\n'),
      ),
    ).toBeNull();

    // Missing cursor focus (fail closed)
    expect(
      detectWorkspaceTrustPrompt(
        [
          'Trust this folder?',
          '  No, exit',
          '  Yes, I trust this folder',
        ].join('\n'),
      ),
    ).toBeNull();
  });

  test('WorkspaceTrustAutoConfirmer respects turn=0, ownership, cooldown, maxAttempts, and mid-flight recheck', async () => {
    const hc = new MockHcClient();
    const sentKeys: Array<{ terminal: string; keys: string[] }> = [];
    (hc as HcClient).terminalKeys = async (terminal: string, keys: string[]) => {
      sentKeys.push({ terminal, keys });
    };

    const term = await hc.terminalRun({ argv: ['agy'], cwd: '/tmp' });
    hc.setTerminalStatus(term.address, null);
    const coldTerm = await hc.terminalGet(term.address);
    hc.setScreen(
      term.address,
      [
        'Do you trust the contents of this project?',
        '> Yes, I trust this folder',
        '  No, exit',
      ].join('\n'),
    );

    const confirmer = new WorkspaceTrustAutoConfirmer({ maxAttempts: 2, cooldownMs: 1_500 });

    // Adopted terminals are never auto-confirmed
    expect(
      (await confirmer.tryConfirm(hc, coldTerm, { ownership: 'adopted', nowMs: 1000 })).confirmed,
    ).toBe(false);
    expect(sentKeys).toHaveLength(0);

    // Non-zero turn terminals are never auto-confirmed
    expect(
      (await confirmer.tryConfirm(hc, { ...coldTerm, turn: 1 }, { nowMs: 1000 })).confirmed,
    ).toBe(false);

    // First attempt succeeds
    const r1 = await confirmer.tryConfirm(hc, coldTerm, { nowMs: 1000 });
    expect(r1).toEqual({ confirmed: true, keys: ['enter'], kind: 'agy' });
    expect(sentKeys).toEqual([{ terminal: term.address, keys: ['enter'] }]);

    // Cooldown suppresses immediate retry
    const rCooldown = await confirmer.tryConfirm(hc, coldTerm, { nowMs: 1500 });
    expect(rCooldown.confirmed).toBe(false);

    // Second attempt after cooldown succeeds
    const r2 = await confirmer.tryConfirm(hc, coldTerm, { nowMs: 3000 });
    expect(r2.confirmed).toBe(true);
    expect(sentKeys).toHaveLength(2);

    // Third attempt blocked by maxAttempts=2
    const r3 = await confirmer.tryConfirm(hc, coldTerm, { nowMs: 10_000 });
    expect(r3.confirmed).toBe(false);
    expect(sentKeys).toHaveLength(2);
  });

  test('AgyAdapter and CodexAdapter inject session-scoped workspace trust launch flags', () => {
    const assets = { remoteBinDir: '/home/u/.muho/bin' };
    const makeCtx = (client: 'agy' | 'codex'): NodeLaunchContext => ({
      missionId: 'm-trust',
      node: {
        id: 'w1',
        description: '',
        parent: null,
        hc: { machine: 'remote-gpu', space: 's', tag: 't', address: null },
        workspace: { path: '/srv/repo/.muho-worktrees/m-trust/w1', isolation: 'git-worktree' },
        agent: { client, session_id: null, role: 'worker' },
      },
      effectiveWorkspacePath: '/srv/repo/.muho-worktrees/m-trust/w1',
      nodeToken: 'tok',
      hubSock: '/tmp/muho-sock/h.sock',
      developerInstructions: '',
    });

    const agyArgv = new AgyAdapter().buildLaunchArgv(makeCtx('agy'), assets).argv;
    const settingsIdx = agyArgv.indexOf('--settings');
    expect(settingsIdx).toBeGreaterThan(0);
    expect(JSON.parse(agyArgv[settingsIdx + 1]!)).toEqual({
      trustedWorkspaces: ['/srv/repo/.muho-worktrees/m-trust/w1', '/tmp/muho-sock'],
    });

    const codexArgv = new CodexAdapter().buildLaunchArgv(makeCtx('codex'), assets).argv;
    expect(codexArgv).toContain(
      'projects."/srv/repo/.muho-worktrees/m-trust/w1".trust_level="trusted"',
    );
  });

  test('MuhoDaemon auto-confirms blocked Agy trust dialog without creating a Priority Inbox alert, and DeliveryEngine unblocks cold-start Claude trust dialog', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-trust-e2e-'));
    const hc = new MockHcClient();
    const sentKeys: Array<{ terminal: string; keys: string[] }> = [];
    (hc as HcClient).terminalKeys = async (terminal: string, keys: string[]) => {
      sentKeys.push({ terminal, keys });
      // Simulate harness clearing trust prompt and becoming idle
      hc.setScreen(terminal, '>\n? for shortcuts');
      hc.setTerminalStatus(terminal, { state: 'idle', app: 'agent' });
    };

    const daemon = new MuhoDaemon({
      muhoHome,
      localHomeDir: muhoHome,
      hc,
      host: '127.0.0.1',
      enableBackgroundLoops: true,
      headless: true,
      blockedDebounceMs: 0,
    });
    const info = await daemon.start(0);
    const baseUrl = `http://127.0.0.1:${info.port}`;
    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    try {
      const agyTerm = await hc.terminalRun({
        argv: ['agy'],
        cwd: muhoHome,
        labels: {
          'muho.managed': '1',
          'muho.mission': 'm-trust',
          'muho.node': 'agy_worker',
        },
      });
      const claudeTerm = await hc.terminalRun({
        argv: ['claude'],
        cwd: muhoHome,
        labels: {
          'muho.managed': '1',
          'muho.mission': 'm-trust',
          'muho.node': 'claude_worker',
        },
      });

      const createRes = await fetch(`${baseUrl}/api/missions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mission: {
            version: 1,
            mission: { id: 'm-trust', name: 'Trust Mission', background: '' },
            nodes: [
              {
                id: 'agy_worker',
                description: '',
                parent: null,
                hc: { machine: 'local', space: 'main', tag: 'agy', address: agyTerm.address },
                workspace: { path: muhoHome, isolation: 'none' },
                agent: { client: 'agy', session_id: null, role: 'Agy Worker' },
              },
              {
                id: 'claude_worker',
                description: '',
                parent: null,
                hc: { machine: 'local', space: 'main', tag: 'claude', address: claudeTerm.address },
                workspace: { path: muhoHome, isolation: 'none' },
                agent: { client: 'claude', session_id: null, role: 'Claude Worker' },
              },
            ],
          },
        }),
      });
      expect(createRes.ok).toBe(true);

      // 1) Agy emits blocked status on startup trust prompt
      hc.setScreen(
        agyTerm.address,
        [
          'Accessing workspace:',
          muhoHome,
          'Do you trust the contents of this project?',
          '> Yes, I trust this folder',
          '  No, exit',
        ].join('\n'),
      );
      hc.setTerminalStatus(agyTerm.address, {
        state: 'blocked',
        app: 'antigravity',
        kind: 'permission',
        msg: 'Trust this folder? Answer in the conversation',
      });

      await new Promise((r) => setTimeout(r, 150));

      expect(sentKeys).toContainEqual({ terminal: agyTerm.address, keys: ['enter'] });
      // Verify no blocked_dialog inbox item was escalated
      const inboxRes = await fetch(`${baseUrl}/api/missions/m-trust/inbox`, { headers });
      const inboxJson = (await inboxRes.json()) as { items?: Array<{ kind: string }> };
      expect((inboxJson.items ?? []).filter((i) => i.kind === 'blocked_dialog')).toHaveLength(0);

      // 2) Claude sits at status === null on cold-start with `❯ No, exit` focused while a message is queued
      hc.setTerminalStatus(claudeTerm.address, null);
      hc.setScreen(
        claudeTerm.address,
        [
          'Trust this folder?',
          `│ ${muhoHome}`,
          'Files here can run code without asking.',
          '❯ No, exit',
          '  Yes, I trust this folder',
          'enter to confirm · esc to cancel',
        ].join('\n'),
      );

      daemon.delivery.enqueueMessage({
        missionId: 'm-trust',
        fromNode: 'user:web',
        toNode: 'claude_worker',
        content: 'Start working on task',
      });

      await new Promise((r) => setTimeout(r, 250));

      expect(sentKeys).toContainEqual({ terminal: claudeTerm.address, keys: ['down', 'enter'] });
    } finally {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
    }
  });
});
