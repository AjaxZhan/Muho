import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { type HcClient, MockHcClient } from '@muho/hc-client';
import {
  HARNESS_CLIENT_IDS,
  type HarnessClient,
  HarnessClientSchema,
  MissionFileSchema,
  resolveHarnessClientAlias,
} from '@muho/shared';
import {
  AgyAdapter,
  buildThinClientScript,
  ClaudeAdapter,
  CodexAdapter,
  defaultGlossaryExplainRunner,
  discoverMcodeSession,
  discoverOmpSession,
  evaluatePreToolUsePayload,
  getHarnessAdapter,
  KimiAdapter,
  listHarnessMetadata,
  McodeAdapter,
  MuhoDaemon,
  mergeGatedAgyHooks,
  mergeGatedClaudeHooks,
  mergeGatedKimiHooks,
  mergeGatedMcodeHooks,
  type NodeLaunchContext,
  OmpAdapter,
  OpenCodeAdapter,
  parseAgyHelpEfforts,
  parseAgyModelsOutput,
  parseClaudeLocalConfig,
  parseCodexLocalCatalog,
  parseKimiConfigToml,
  parseMcodeConfigYaml,
  parseMcodeProvidersJson,
  parseOmpModelsJson,
  parseOpenCodeModelsOutput,
  parsePiModelsOutput,
  PiAdapter,
  renderMcodeHookShim,
  renderOmpMuhoHookScript,
  resolveMcodeAutoApprove,
  resolveMcodeDataDir,
  SessionArchiveService,
  SessionMirrorService,
  SkillRegistry,
  SkillSyncService,
  unwrapShellWrappedArgv,
  wrapArgvWithShellProfile,
} from '../src/index.ts';

const tmpDirs: string[] = [];
const daemons: MuhoDaemon[] = [];

function makeTmpDir(prefix = 'muho-harness-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeLaunchCtx(
  client: HarnessClient,
  overrides?: Partial<NodeLaunchContext> & {
    model?: string;
    effort?: string;
    extraConfig?: Record<string, unknown>;
  },
): NodeLaunchContext {
  return {
    missionId: 'm-six',
    effectiveWorkspacePath: '/work/repo',
    nodeToken: 'tok-node-123',
    hubSock: '/tmp/muho-m-six/hub.sock',
    developerInstructions: 'Follow Muho coordination protocol.',
    ...overrides,
    node: overrides?.node ?? {
      id: `node_${client}`,
      description: '',
      parent: null,
      hc: { machine: 'gpu1', space: 'm-six', tag: client, address: null },
      workspace: { path: '/work/repo', isolation: 'none' },
      agent: {
        client,
        session_id: null,
        role: 'worker',
        config: {
          ...(overrides?.model ? { model: overrides.model } : {}),
          ...(overrides?.effort ? { effort: overrides.effort } : {}),
          ...(overrides?.extraConfig ?? {}),
        },
      },
    },
  };
}

afterEach(async () => {
  while (daemons.length > 0) {
    const d = daemons.pop();
    if (d) await d.stop().catch(() => {});
  }
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Eight-Harness CLI Adapters (codex, claude, agy, pi, opencode, kimi, omp, mcode)', () => {
  test('HarnessClientSchema and listHarnessMetadata expose all 8 harnesses', () => {
    const allClients: HarnessClient[] = [...HARNESS_CLIENT_IDS];
    expect(allClients).toEqual(['codex', 'claude', 'agy', 'pi', 'opencode', 'kimi', 'omp', 'mcode']);
    for (const c of allClients) {
      expect(HarnessClientSchema.parse(c)).toBe(c);
      expect(getHarnessAdapter(c).client).toBe(c);
    }
    const meta = listHarnessMetadata();
    expect(meta.map((m) => m.client)).toEqual(allClients);
    for (const m of meta) {
      expect(m.capabilities.supportsResume).toBe(true);
      expect(m.launchSyntax.length).toBeGreaterThan(0);
      expect(m.resumeSyntax.length).toBeGreaterThan(0);
    }
    expect(resolveHarnessClientAlias('/usr/local/bin/omp')).toBe('omp');
    expect(resolveHarnessClientAlias('oh-my-pi')).toBe('omp');
    expect(resolveHarnessClientAlias('kimi-code.exe')).toBe('kimi');
    expect(resolveHarnessClientAlias('/Users/u/.minimax-code/bin/mcode')).toBe('mcode');
    expect(resolveHarnessClientAlias('minimax')).toBe('mcode');
    expect(resolveHarnessClientAlias('minimax-code')).toBe('mcode');

    // Cross-package SSOT check: apps/web harness list stays aligned with @muho/shared HARNESS_CLIENT_IDS
    const webText = readFileSync(
      join(import.meta.dir, '../../../apps/web/src/config/harnesses.ts'),
      'utf8',
    );
    const listMatch = /HARNESS_CLIENTS:\s*readonly HarnessClient\[\]\s*=\s*\[([^\]]+)\]/m.exec(
      webText,
    );
    const webIds = (listMatch?.[1] ?? '')
      .match(/'([a-z0-9_-]+)'/g)
      ?.map((s) => s.slice(1, -1));
    expect(webIds).toEqual([...HARNESS_CLIENT_IDS]);
  });

  test('Launch and Resume CLI argv match verified syntax for all 6 harnesses', () => {
    const assets = {
      remoteBinDir: '/home/u/.muho/bin',
      skillPath: '/home/u/.agents/skills/muho/SKILL.md',
      instructionsFilePath: '/home/u/.muho/runtime/opencode-m-six-node_opencode.md',
      extraPathDirs: ['/home/u/.kimi-code/bin'],
    };

    // 1. Codex
    const codexCtx = makeLaunchCtx('codex', {
      model: 'gpt-5-codex',
      effort: 'high',
      extraConfig: { sandbox: 'workspace-write', approval_policy: 'on-request' },
    });
    const codexLaunch = new CodexAdapter().buildLaunchArgv(codexCtx, assets);
    expect(codexLaunch.argv[0]).toBe('codex');
    expect(codexLaunch.argv).toContain('--no-daemon');
    expect(codexLaunch.argv).toContain('--dangerously-bypass-hook-trust');
    expect(codexLaunch.argv).toContain('model="gpt-5-codex"');
    expect(codexLaunch.argv).toContain('model_reasoning_effort="high"');
    expect(codexLaunch.argv).toContain('-s');
    expect(codexLaunch.argv).toContain('workspace-write');
    expect(codexLaunch.argv).toContain('--add-dir');
    expect(codexLaunch.argv).toContain('/tmp/muho-m-six');
    expect(codexLaunch.env.CODEX_HOME).toBeUndefined();
    const codexResume = new CodexAdapter().buildResumeArgv(codexCtx, 'codex-s1', assets);
    expect(codexResume.argv.slice(-2)).toEqual(['resume', 'codex-s1']);

    // 2. Claude Code
    const claudeCtx = makeLaunchCtx('claude', {
      model: 'claude-opus-4-6',
      effort: 'high',
      extraConfig: { permission_mode: 'acceptEdits' },
    });
    const claudeLaunch = new ClaudeAdapter().buildLaunchArgv(claudeCtx, assets);
    expect(claudeLaunch.argv).toEqual([
      'claude',
      '--model',
      'claude-opus-4-6',
      '--effort',
      'high',
      '--permission-mode',
      'acceptEdits',
      '--append-system-prompt',
      'Follow Muho coordination protocol.',
      '--add-dir',
      '/tmp/muho-m-six',
    ]);
    const claudeResume = new ClaudeAdapter().buildResumeArgv(claudeCtx, 'claude-s1', assets);
    expect(claudeResume.argv.slice(0, 3)).toEqual(['claude', '--resume', 'claude-s1']);
    expect(claudeResume.argv).toContain('--effort');

    // 3. Antigravity (agy)
    const agyCtx = makeLaunchCtx('agy', {
      model: 'gemini-4-neon',
      effort: 'high',
      extraConfig: { mode: 'auto' },
    });
    const agyLaunch = new AgyAdapter().buildLaunchArgv(agyCtx, assets);
    expect(agyLaunch.argv).toEqual([
      'agy',
      '--model',
      'gemini-4-neon',
      '--effort',
      'high',
      '--mode',
      'auto',
      '--dangerously-skip-permissions',
      '--add-dir',
      '/tmp/muho-m-six',
      '--settings',
      JSON.stringify({ trustedWorkspaces: ['/work/repo'] }),
    ]);
    const agyResume = new AgyAdapter().buildResumeArgv(agyCtx, 'conv-123', assets);
    expect(agyResume.argv.slice(0, 3)).toEqual(['agy', '--conversation', 'conv-123']);
    expect(agyResume.argv).toContain('--dangerously-skip-permissions');

    // 4. Pi
    const piCtx = makeLaunchCtx('pi', { model: 'anthropic/claude-sonnet-4', effort: 'medium' });
    const piLaunch = new PiAdapter().buildLaunchArgv(piCtx, assets);
    expect(piLaunch.argv).toEqual([
      'pi',
      '--model',
      'anthropic/claude-sonnet-4',
      '--thinking',
      'medium',
      '--append-system-prompt',
      'Follow Muho coordination protocol.',
      '--skill',
      '/home/u/.agents/skills/muho/SKILL.md',
    ]);
    const piResume = new PiAdapter().buildResumeArgv(piCtx, '/home/u/.pi/s1.jsonl', assets);
    expect(piResume.argv.slice(0, 3)).toEqual(['pi', '--session', '/home/u/.pi/s1.jsonl']);

    // 5. OpenCode
    const ocCtx = makeLaunchCtx('opencode', {
      model: 'anthropic/claude-sonnet-4-5',
      extraConfig: { agent: 'build' },
    });
    const ocLaunch = new OpenCodeAdapter().buildLaunchArgv(ocCtx, assets);
    expect(ocLaunch.argv).toEqual([
      'opencode',
      '--model',
      'anthropic/claude-sonnet-4-5',
      '--agent',
      'build',
    ]);
    expect(JSON.parse(ocLaunch.env.OPENCODE_CONFIG_CONTENT)).toEqual({
      instructions: ['/home/u/.muho/runtime/opencode-m-six-node_opencode.md'],
    });
    expect(JSON.parse(ocLaunch.env.OPENCODE_PERMISSION)).toEqual({ '*': 'allow' });
    const ocResume = new OpenCodeAdapter().buildResumeArgv(ocCtx, 'ses_oc_99', assets);
    expect(ocResume.argv.slice(0, 3)).toEqual(['opencode', '--session', 'ses_oc_99']);
    expect(JSON.parse(ocResume.env.OPENCODE_PERMISSION)).toEqual({ '*': 'allow' });

    // 6. Kimi Code CLI (2.9+)
    const kimiCtx = makeLaunchCtx('kimi', {
      model: 'kimi-code/k3',
      effort: 'high', // MUST NOT be passed as --effort (unsupported by kimi CLI)
      extraConfig: { approval_policy: 'auto' },
    });
    const kimiLaunch = new KimiAdapter().buildLaunchArgv(kimiCtx, assets);
    expect(kimiLaunch.argv).toEqual([
      'kimi',
      '--model',
      'kimi-code/k3',
      '--auto',
      '--add-dir',
      '/tmp/muho-m-six',
    ]);
    expect(kimiLaunch.argv).not.toContain('--effort');
    expect(kimiLaunch.argv).not.toContain('--skills-dir');
    expect(kimiLaunch.env.KIMI_MODEL_THINKING_EFFORT).toBe('high');
    expect(kimiLaunch.env.PATH).toContain('/home/u/.kimi-code/bin');

    const kimiResume = new KimiAdapter().buildResumeArgv(
      kimiCtx,
      'session_dee9dd30-7602-4f03-bb59-79a05605b49f',
      assets,
    );
    expect(kimiResume.argv.slice(0, 3)).toEqual([
      'kimi',
      '--session',
      'session_dee9dd30-7602-4f03-bb59-79a05605b49f',
    ]);
    expect(kimiResume.argv).not.toContain('--agent-file');
  });

  test('All 6 harnesses default to no-approval mode and respect explicit restrictive overrides', () => {
    const assets = {
      remoteBinDir: '/home/u/.muho/bin',
      skillPath: '/home/u/.agents/skills/muho/SKILL.md',
      instructionsFilePath: '/home/u/.muho/runtime/opencode-m-six-node_opencode.md',
      extraPathDirs: ['/home/u/.kimi-code/bin'],
    };

    // Codex defaults to --yolo when sandbox & approval_policy are omitted
    const codexDefault = new CodexAdapter().buildLaunchArgv(makeLaunchCtx('codex'), assets);
    expect(codexDefault.argv).toContain('--yolo');
    expect(codexDefault.argv).not.toContain('-s');
    expect(codexDefault.argv).not.toContain('-a');
    const codexResumeDefault = new CodexAdapter().buildResumeArgv(
      makeLaunchCtx('codex'),
      's1',
      assets,
    );
    expect(codexResumeDefault.argv).toContain('--yolo');
    const codexRestricted = new CodexAdapter().buildLaunchArgv(
      makeLaunchCtx('codex', { extraConfig: { sandbox: 'read-only', approval_policy: 'on-request' } }),
      assets,
    );
    expect(codexRestricted.argv).not.toContain('--yolo');
    expect(codexRestricted.argv).toContain('-s');
    expect(codexRestricted.argv).toContain('read-only');

    // Claude defaults to --dangerously-skip-permissions unless permission_mode/approval_policy overrides it
    const claudeDefault = new ClaudeAdapter().buildLaunchArgv(makeLaunchCtx('claude'), assets);
    expect(claudeDefault.argv).toContain('--dangerously-skip-permissions');
    expect(claudeDefault.argv).not.toContain('--permission-mode');
    const claudeResumeDefault = new ClaudeAdapter().buildResumeArgv(
      makeLaunchCtx('claude'),
      'c1',
      assets,
    );
    expect(claudeResumeDefault.argv).toContain('--dangerously-skip-permissions');
    const claudeRestricted = new ClaudeAdapter().buildLaunchArgv(
      makeLaunchCtx('claude', { extraConfig: { permission_mode: 'plan' } }),
      assets,
    );
    expect(claudeRestricted.argv).not.toContain('--dangerously-skip-permissions');
    expect(claudeRestricted.argv).toContain('--permission-mode');
    expect(claudeRestricted.argv).toContain('plan');

    // AGY defaults to --dangerously-skip-permissions unless mode=plan or restrictive approval_policy
    const agyDefault = new AgyAdapter().buildLaunchArgv(makeLaunchCtx('agy'), assets);
    expect(agyDefault.argv).toContain('--dangerously-skip-permissions');
    const agyPlan = new AgyAdapter().buildLaunchArgv(
      makeLaunchCtx('agy', { extraConfig: { mode: 'plan' } }),
      assets,
    );
    expect(agyPlan.argv).toContain('--mode');
    expect(agyPlan.argv).toContain('plan');
    expect(agyPlan.argv).not.toContain('--dangerously-skip-permissions');

    // Pi natively executes built-in tools without approval prompts and has no --yolo flag
    const piDefault = new PiAdapter().buildLaunchArgv(makeLaunchCtx('pi'), assets);
    expect(piDefault.argv).not.toContain('--yolo');
    expect(piDefault.argv).not.toContain('--auto-approve');

    // OpenCode defaults to OPENCODE_PERMISSION={"*":"allow"} unless explicitly restricted
    const ocDefault = new OpenCodeAdapter().buildLaunchArgv(makeLaunchCtx('opencode'), assets);
    expect(JSON.parse(ocDefault.env.OPENCODE_PERMISSION)).toEqual({ '*': 'allow' });
    const ocRestricted = new OpenCodeAdapter().buildLaunchArgv(
      makeLaunchCtx('opencode', { extraConfig: { approval_policy: 'ask' } }),
      assets,
    );
    expect(ocRestricted.env.OPENCODE_PERMISSION).toBeUndefined();

    // Kimi defaults to --auto (Never Ask mode); explicit yolo -> --yolo; explicit ask -> neither
    const kimiDefault = new KimiAdapter().buildLaunchArgv(makeLaunchCtx('kimi'), assets);
    expect(kimiDefault.argv).toContain('--auto');
    expect(kimiDefault.argv).not.toContain('--yolo');
    const kimiResumeDefault = new KimiAdapter().buildResumeArgv(
      makeLaunchCtx('kimi'),
      'k1',
      assets,
    );
    expect(kimiResumeDefault.argv).toContain('--auto');
    const kimiYolo = new KimiAdapter().buildLaunchArgv(
      makeLaunchCtx('kimi', { extraConfig: { approval_policy: 'yolo' } }),
      assets,
    );
    expect(kimiYolo.argv).toContain('--yolo');
    expect(kimiYolo.argv).not.toContain('--auto');
    const kimiAsk = new KimiAdapter().buildLaunchArgv(
      makeLaunchCtx('kimi', { extraConfig: { approval_policy: 'ask' } }),
      assets,
    );
    expect(kimiAsk.argv).not.toContain('--auto');
    expect(kimiAsk.argv).not.toContain('--yolo');
  });

  test('Non-destructive token-gated hooks merge cleanly for Claude, AGY, and Kimi (and Kimi TOML validates with kimi doctor)', () => {
    // Claude settings.json merge preserves existing settings and third-party hooks
    const claudeInput = JSON.stringify({
      model: 'opus',
      hooks: {
        PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'echo user-lint' }] }],
      },
    });
    const claudeMerged = mergeGatedClaudeHooks(claudeInput);
    expect(claudeMerged.model).toBe('opus');
    expect(claudeMerged.hooks?.PreToolUse).toHaveLength(2);
    expect(claudeMerged.hooks?.PreToolUse?.[0].hooks[0].command).toBe('echo user-lint');
    expect(claudeMerged.hooks?.PreToolUse?.[1].hooks[0].command).toContain('MUHO_NODE_TOKEN');
    expect(claudeMerged.hooks?.PreToolUse?.[1].hooks[0].command).toContain('exit 2');
    // Idempotent re-merge
    expect(mergeGatedClaudeHooks(JSON.stringify(claudeMerged)).hooks?.PreToolUse).toHaveLength(2);

    // AGY hooks.json merge preserves other named hooks and uses AGY flat/grouped schema
    const agyInput = JSON.stringify({
      'user-lint': {
        PostToolUse: [{ matcher: 'edit_file', hooks: [{ type: 'command', command: 'echo ok' }] }],
      },
    });
    const agyMerged = mergeGatedAgyHooks(agyInput);
    expect(agyMerged['user-lint']).toBeDefined();
    expect(agyMerged.muho.SessionStart).toHaveLength(1);
    expect(agyMerged.muho.PreToolUse?.[0].matcher).toBe('run_command');
    expect(agyMerged.muho.PreToolUse?.[0].hooks[0].command).toContain('MUHO_NODE_TOKEN');
    expect(agyMerged.muho.Stop).toBeUndefined();

    // Kimi config.toml merge preserves top-level keys + tables and is idempotent
    const kimiInput = [
      'default_model = "kimi-code/k3"',
      'default_permission_mode = "auto"',
      '',
      '[providers.custom]',
      'type = "kimi"',
      'base_url = "http://127.0.0.1:3425/v1"',
      '',
    ].join('\n');
    const kimiMerged = mergeGatedKimiHooks(kimiInput);
    expect(kimiMerged).toContain('default_model = "kimi-code/k3"');
    expect(kimiMerged).toContain('[providers.custom]');
    expect(kimiMerged).toContain('event = "SessionStart"');
    expect(kimiMerged).toContain('event = "PreToolUse"');
    expect(kimiMerged).toContain('matcher = "Shell|Bash|shell|bash"');
    expect(kimiMerged).toContain('MUHO_NODE_TOKEN');
    // Idempotent re-merge produces identical output
    expect(mergeGatedKimiHooks(kimiMerged)).toBe(kimiMerged);

    // If `kimi` binary is installed locally, validate merged TOML with real `kimi doctor`!
    const whichKimi = Bun.spawnSync([
      'sh',
      '-c',
      'command -v kimi || echo "$HOME/.kimi-code/bin/kimi"',
    ]);
    const kimiBin = Buffer.from(whichKimi.stdout).toString('utf8').trim();
    if (kimiBin && existsSync(kimiBin)) {
      const tmpKimiHome = makeTmpDir('muho-kimi-doc-');
      writeFileSync(join(tmpKimiHome, 'config.toml'), kimiMerged, 'utf8');
      const doc = Bun.spawnSync([kimiBin, 'doctor'], {
        env: { ...process.env, KIMI_CODE_HOME: tmpKimiHome },
      });
      expect(doc.exitCode).toBe(0);
    }
  });

  test('prepareRemoteAssets syncs harness-specific skills, hooks, and runtime instruction files', async () => {
    const hc = new MockHcClient({ machines: [{ name: 'gpu1', state: 'connected' }] });
    hc.execHandler = (params) => {
      if (params.argv?.[2]?.includes('$HOME')) {
        return {
          code: 0,
          signal: null,
          stdout: Buffer.from('/home/dev\n/usr/local/bin:/usr/bin:/bin').toString('base64'),
          stderr: '',
          truncated: false,
          timed_out: false,
          ms: 1,
        };
      }
      return {
        code: 0,
        signal: null,
        stdout: '',
        stderr: '',
        truncated: false,
        timed_out: false,
        ms: 1,
      };
    };

    // Kimi remote asset sync
    const kimiAssets = await new KimiAdapter().prepareRemoteAssets(makeLaunchCtx('kimi'), hc);
    expect(kimiAssets.extraPathDirs).toEqual(['/home/dev/.kimi-code/bin']);
    const kimiSkill = await hc.fileRead({
      on: 'gpu1',
      path: '/home/dev/.kimi-code/skills/muho/SKILL.md',
    });
    expect(kimiSkill.text).toContain('muho');
    const kimiConfig = await hc.fileRead({ on: 'gpu1', path: '/home/dev/.kimi-code/config.toml' });
    expect(kimiConfig.text).toContain('[[hooks]]');

    // OpenCode remote asset sync
    const ocAssets = await new OpenCodeAdapter().prepareRemoteAssets(makeLaunchCtx('opencode'), hc);
    const ocInstrPath = ocAssets.instructionsFilePath ?? '';
    expect(ocInstrPath).toBe('/home/dev/.muho/runtime/opencode-m-six-node_opencode.md');
    const ocSkill = await hc.fileRead({
      on: 'gpu1',
      path: '/home/dev/.config/opencode/skills/muho/SKILL.md',
    });
    expect(ocSkill.text).toContain('muho');
    const ocInstr = await hc.fileRead({ on: 'gpu1', path: ocInstrPath });
    expect(ocInstr.text).toContain('Follow Muho coordination protocol.');

    // AGY remote asset sync
    await new AgyAdapter().prepareRemoteAssets(makeLaunchCtx('agy'), hc);
    const agyHooks = await hc.fileRead({ on: 'gpu1', path: '/home/dev/.gemini/config/hooks.json' });
    expect(JSON.parse(agyHooks.text).muho.PreToolUse[0].matcher).toBe('run_command');

    // Claude remote asset sync
    await new ClaudeAdapter().prepareRemoteAssets(makeLaunchCtx('claude'), hc);
    const claudeSettings = await hc.fileRead({
      on: 'gpu1',
      path: '/home/dev/.claude/settings.json',
    });
    expect(JSON.parse(claudeSettings.text).hooks.PreToolUse[0].matcher).toBe('Bash');
  });

  test('remote Codex preserves a source repository denial when Git is absent or the worktree is external', async () => {
    const hc = new MockHcClient({ machines: [{ name: 'gpu1', state: 'connected' }] });
    const ctx = makeLaunchCtx('codex', { effectiveWorkspacePath: '/outside.wt' });
    const adapter = new CodexAdapter();
    const config = { on: 'gpu1', path: '/custom/config.toml' };
    await hc.fileWrite({ ...config, data: '[projects."/work/repo"]\ntrust_level="untrusted"' });
    for (const common of ['', '/work/repo/.git', '/another/.git']) {
      hc.machineExec = async ({ argv }) => {
        const script = argv?.[2] ?? '';
        let output = '';
        if (script.includes('git rev-parse')) output = '/custom\n/outside.wt\n' + common;
        else if (script.includes('$HOME')) output = '/home/dev\n/usr/bin';
        return {
          code: 0, signal: null, stdout: Buffer.from(output).toString('base64'),
          stderr: '', truncated: false, timed_out: false, ms: 1,
        };
      };
      const assets = await adapter.prepareRemoteAssets(ctx, hc);
      for (const { argv } of [
        adapter.buildLaunchArgv(ctx, assets), adapter.buildResumeArgv(ctx, 'id', assets),
      ]) {
        expect(argv.some((arg) => arg.startsWith('projects='))).toBe(common === '/another/.git');
      }
    }
  });

  test('normalizeSessionTurns parses native JSONL formats for all 6 harnesses', () => {
    // Codex response_item / event_msg
    const codexRaw = [
      JSON.stringify({
        type: 'event_msg',
        payload: { type: 'user_message', message: 'Fix build' },
      }),
      JSON.stringify({
        type: 'response_item',
        payload: { role: 'assistant', content: [{ type: 'output_text', text: 'Build fixed.' }] },
      }),
    ].join('\n');
    expect(
      new CodexAdapter().normalizeSessionTurns(codexRaw, 10).map((t) => [t.role, t.text]),
    ).toEqual([
      ['user', 'Fix build'],
      ['assistant', 'Build fixed.'],
    ]);

    // Claude JSONL
    const claudeRaw = [
      JSON.stringify({ type: 'mode', mode: 'normal' }),
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'Add tests' } }),
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Added 5 tests.' }] },
      }),
    ].join('\n');
    expect(
      new ClaudeAdapter().normalizeSessionTurns(claudeRaw, 10).map((t) => [t.role, t.text]),
    ).toEqual([
      ['user', 'Add tests'],
      ['assistant', 'Added 5 tests.'],
    ]);

    // AGY transcript.jsonl
    const agyRaw = [
      JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        content: 'Support kimi CLI',
        created_at: '2026-12-09T08:00:00Z',
      }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        response: 'Done!',
        created_at: '2026-12-09T08:01:00Z',
      }),
    ].join('\n');
    expect(new AgyAdapter().normalizeSessionTurns(agyRaw, 10).map((t) => [t.role, t.text])).toEqual(
      [
        ['user', 'Support kimi CLI'],
        ['assistant', 'Done!'],
      ],
    );

    // Pi DAG JSONL
    const piRaw = [
      JSON.stringify({ type: 'session', id: 'pi-1' }),
      JSON.stringify({ type: 'message', message: { role: 'user', content: 'Check lint' } }),
      JSON.stringify({
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'All clean' }] },
      }),
    ].join('\n');
    expect(new PiAdapter().normalizeSessionTurns(piRaw, 10).map((t) => [t.role, t.text])).toEqual([
      ['user', 'Check lint'],
      ['assistant', 'All clean'],
    ]);

    // OpenCode JSONL
    const ocRaw = [
      JSON.stringify({
        info: { role: 'user' },
        parts: [{ type: 'text', text: 'Refactor router' }],
      }),
      JSON.stringify({
        info: { role: 'assistant' },
        parts: [{ type: 'text', text: 'Refactored.' }],
      }),
    ].join('\n');
    expect(
      new OpenCodeAdapter().normalizeSessionTurns(ocRaw, 10).map((t) => [t.role, t.text]),
    ).toEqual([
      ['user', 'Refactor router'],
      ['assistant', 'Refactored.'],
    ]);

    // Kimi wire.jsonl
    const kimiRaw = [
      JSON.stringify({ type: 'metadata', protocol_version: '1.5' }),
      JSON.stringify({ type: 'usage.record', usage: { output: 50 } }),
      JSON.stringify({
        type: 'context.append_message',
        agentId: 'main',
        message: { role: 'user', content: [{ type: 'text', text: 'Write KimiAdapter' }] },
      }),
      JSON.stringify({
        type: 'context.append_message',
        agentId: 'main',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'KimiAdapter implemented.' }],
        },
      }),
    ].join('\n');
    expect(
      new KimiAdapter().normalizeSessionTurns(kimiRaw, 10).map((t) => [t.role, t.text]),
    ).toEqual([
      ['user', 'Write KimiAdapter'],
      ['assistant', 'KimiAdapter implemented.'],
    ]);
  });

  test('Daemon hook endpoints handle AGY protojson, Kimi wire.jsonl + additionalContext, and archive/restore for kimi & opencode', async () => {
    const home = makeTmpDir('muho-six-daemon-');
    const ws = makeTmpDir('muho-six-ws-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'six-test', name: 'Six Harness Test', background: 'Verify all harnesses' },
        nodes: [
          {
            id: 'n_agy',
            description: 'AGY worker',
            parent: null,
            hc: { machine: 'local', space: 'six-test', tag: 'agy', address: null },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'agy', session_id: null, role: 'agy-worker' },
          },
          {
            id: 'n_kimi',
            description: 'Kimi worker',
            parent: null,
            hc: { machine: 'local', space: 'six-test', tag: 'kimi', address: null },
            workspace: { path: ws, isolation: 'none' },
            agent: {
              client: 'kimi',
              session_id: null,
              role: 'kimi-worker',
              config: { model: 'kimi-code/k3' },
            },
          },
          {
            id: 'n_oc',
            description: 'OpenCode worker',
            parent: null,
            hc: { machine: 'local', space: 'six-test', tag: 'oc', address: null },
            workspace: { path: ws, isolation: 'none' },
            agent: {
              client: 'opencode',
              session_id: 'ses_oc_1',
              role: 'oc-worker',
              config: { model: 'anthropic/claude-sonnet-4-5' },
            },
          },
        ],
      }),
    );

    // Reconcile launches all 3 nodes with correct argv + OpenCode OPENCODE_CONFIG_CONTENT
    const recRes = await fetch(`${info.url}/api/ui/missions/six-test/reconcile?dry_run=false`, {
      method: 'POST',
      headers: authHeaders,
      body: '{}',
    });
    expect(recRes.status).toBe(200);
    const terms = await hc.terminalList({ all: true });
    expect(terms.some((t) => unwrapShellWrappedArgv(t.argv)[0] === 'agy')).toBe(true);
    expect(terms.some((t) => unwrapShellWrappedArgv(t.argv)[0] === 'kimi')).toBe(true);
    const ocTerm = terms.find((t) => unwrapShellWrappedArgv(t.argv)[0] === 'opencode');
    expect(ocTerm).toBeDefined();
    expect(existsSync(join(home, 'missions', 'six-test', 'runtime', 'opencode-n_oc.md'))).toBe(
      true,
    );

    // AGY SessionStart hook binds camelCase conversationId + transcriptPath and returns injectSteps
    const agyTok = daemon.auth.issueNodeToken('six-test', 'n_agy');
    const agyStartRes = await fetch(`${info.url}/api/agent/hook/session-start`, {
      method: 'POST',
      headers: { 'X-Muho-Launch-Id': daemon.store.getNodeRow('six-test', 'n_agy')!.sessionLaunchId!, Authorization: `Bearer ${agyTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hookEventName: 'SessionStart',
        conversationId: 'conv-agy-777',
        rootConversationId: 'conv-agy-777',
        transcriptPath: '/tmp/agy-777.jsonl',
      }),
    });
    expect(agyStartRes.status).toBe(200);
    const agyStartJson = (await agyStartRes.json()) as {
      injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>;
    };
    expect(agyStartJson.injectSteps?.[0]?.systemMessage?.systemMessage).toContain('node=n_agy');
    expect(daemon.store.getNodeRow('six-test', 'n_agy')?.sessionId).toBe('conv-agy-777');

    // AGY PreToolUse hook returns strict protojson (HTTP 200) for run_command
    const agyDenyRes = await fetch(`${info.url}/api/agent/hook/pre-tool-use`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agyTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hookEventName: 'PreToolUse',
        toolCall: { id: 'tc1', name: 'run_command', args: { CommandLine: 'hc send t1 hi' } },
      }),
    });
    expect(agyDenyRes.status).toBe(200);
    const agyDenyJson = (await agyDenyRes.json()) as { decision: string; reason?: string };
    expect(agyDenyJson.decision).toBe('deny');
    expect(agyDenyJson.reason).toContain('muho send');

    const agyAllowRes = await fetch(`${info.url}/api/agent/hook/pre-tool-use`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agyTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hookEventName: 'PreToolUse',
        toolCall: { id: 'tc2', name: 'run_command', args: { CommandLine: 'hc ls --json' } },
      }),
    });
    expect(agyAllowRes.status).toBe(200);
    expect((await agyAllowRes.json()) as { decision: string }).toEqual({ decision: 'allow' });

    // Kimi SessionStart hook binds session_dir -> agents/main/wire.jsonl and returns additionalContext
    const kimiTok = daemon.auth.issueNodeToken('six-test', 'n_kimi');
    const kimiWire = '/tmp/kimi-s1/agents/main/wire.jsonl';
    await hc.fileWrite({
      path: kimiWire,
      data: `${JSON.stringify({
        type: 'context.append_message',
        message: { role: 'user', content: [{ type: 'text', text: 'Check Kimi integration' }] },
      })}\n`,
    });
    const kimiStartRes = await fetch(`${info.url}/api/agent/hook/session-start`, {
      method: 'POST',
      headers: { 'X-Muho-Launch-Id': daemon.store.getNodeRow('six-test', 'n_kimi')!.sessionLaunchId!, Authorization: `Bearer ${kimiTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: 'session_kimi_999',
        session_dir: '/tmp/kimi-s1',
      }),
    });
    expect(kimiStartRes.status).toBe(200);
    const kimiStartJson = (await kimiStartRes.json()) as {
      ok?: unknown;
      hookSpecificOutput?: { additionalContext?: string };
    };
    expect(kimiStartJson.ok).toBeUndefined();
    expect(kimiStartJson.hookSpecificOutput?.additionalContext).toContain('node=n_kimi');
    expect(daemon.store.getNodeRow('six-test', 'n_kimi')?.sessionId).toBe('session_kimi_999');

    // Archive Kimi node and natively restore -> launches `kimi --session session_kimi_999 ...`
    const arcRes = await fetch(`${info.url}/api/ui/missions/six-test/nodes/n_kimi/archive`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ title: 'Kimi archived task' }),
    });
    expect(arcRes.status).toBe(201);
    const arcData = (await arcRes.json()) as { archive: { archive_id: string; client: string } };
    expect(arcData.archive.client).toBe('kimi');

    const restoreRes = await fetch(
      `${info.url}/api/ui/archives/${arcData.archive.archive_id}/restore`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ node_id: 'n_kimi_r1' }),
      },
    );
    expect(restoreRes.status).toBe(201);
    const restoreData = (await restoreRes.json()) as {
      restoreMode: string;
      launchedArgv: string[];
    };
    expect(restoreData.restoreMode).toBe('native');
    expect(restoreData.launchedArgv.slice(0, 3)).toEqual(['kimi', '--session', 'session_kimi_999']);
  });

  test('Dynamic model & effort discovery parsers and flexible effort forwarding work for all 6 harnesses', () => {
    // 1) AGY models output (tab-delimited and space-aligned) + embedded effort detection
    const agyModels = parseAgyModelsOutput(
      [
        '\r⠋ Fetching available models...',
        'gemini-4-neon-high\tGemini 4 Neon (High)',
        'gemini-4-neon-xhigh   Gemini 4 Neon (XHigh)',
        'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
      ].join('\n'),
    );
    expect(agyModels).toEqual([
      {
        id: 'gemini-4-neon-high',
        label: 'Gemini 4 Neon (High)',
        supportedEfforts: [],
        effortEmbedded: true,
      },
      {
        id: 'gemini-4-neon-xhigh',
        label: 'Gemini 4 Neon (XHigh)',
        supportedEfforts: [],
        effortEmbedded: true,
      },
      {
        id: 'gemini-pro-orchestrator-neon',
        label: 'Orchestrator (Neon)',
        supportedEfforts: [],
        effortEmbedded: undefined,
      },
    ]);
    expect(
      parseAgyHelpEfforts('  --effort  Reasoning effort (none|low|medium|high|xhigh|max)'),
    ).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max']);

    // AGY adapter skips redundant --effort when model already has embedded suffix, but passes xhigh for base model
    const assets = { remoteBinDir: '/home/u/.muho/bin' };
    const agyEmbeddedLaunch = new AgyAdapter().buildLaunchArgv(
      makeLaunchCtx('agy', { model: 'gemini-4-neon-high', effort: 'high' }),
      assets,
    );
    expect(agyEmbeddedLaunch.argv).toContain('gemini-4-neon-high');
    expect(agyEmbeddedLaunch.argv).not.toContain('--effort');

    const agyBaseLaunch = new AgyAdapter().buildLaunchArgv(
      makeLaunchCtx('agy', { model: 'gemini-4-neon', effort: 'xhigh' }),
      assets,
    );
    expect(agyBaseLaunch.argv).toContain('--effort');
    expect(agyBaseLaunch.argv).toContain('xhigh');

    // 2) Codex config.toml + model_catalog_json per-model supported_reasoning_levels
    const codexParsed = parseCodexLocalCatalog(
      [
        'model = "suanli/z-ai/glm-5.4"',
        'model_reasoning_effort = "high"',
        'model_catalog_json = "/tmp/magpie-models.json"',
        '[desktop]',
        'enabled-reasoning-efforts = ["low", "high", "max", "ultra"]',
      ].join('\n'),
      JSON.stringify({
        models: [
          {
            slug: 'suanli/z-ai/glm-5.4',
            display_name: 'GLM-5.4',
            default_reasoning_level: 'high',
            supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }, { effort: 'ultra' }],
          },
        ],
      }),
    );
    expect(codexParsed.defaultModel).toBe('suanli/z-ai/glm-5.4');
    expect(codexParsed.models[0]).toEqual({
      id: 'suanli/z-ai/glm-5.4',
      label: 'GLM-5.4',
      supportedEfforts: ['low', 'high', 'ultra'],
      defaultEffort: 'high',
    });

    // 3) Kimi config.toml per-model support_efforts + KIMI_MODEL_THINKING_EFFORT env injection
    const kimiParsed = parseKimiConfigToml(
      [
        'default_model = "kimi-code/k3.1-pro"',
        '[models."kimi-code/k3.1-pro"]',
        'display_name = "K3.1 Pro"',
        'support_efforts = [ "low", "high", "max" ]',
        'default_effort = "high"',
        '[models."kimi-code/k2-fast"]',
        'display_name = "K2 Fast"',
        '[thinking]',
        'effort = "max"',
      ].join('\n'),
    );
    expect(kimiParsed.defaultModel).toBe('kimi-code/k3.1-pro');
    expect(kimiParsed.models[0]).toEqual({
      id: 'kimi-code/k3.1-pro',
      label: 'K3.1 Pro',
      supportedEfforts: ['low', 'high', 'max'],
      defaultEffort: 'high',
    });
    expect(kimiParsed.models[1]?.supportedEfforts).toEqual([]);
    const kimiMax = new KimiAdapter().buildLaunchArgv(
      makeLaunchCtx('kimi', { model: 'kimi-code/k3.1-pro', effort: 'max' }),
      assets,
    );
    expect(kimiMax.env.KIMI_MODEL_THINKING_EFFORT).toBe('max');
    expect(kimiMax.argv).not.toContain('--effort');

    // 4) Claude settings.json + help effort choices
    const claudeParsed = parseClaudeLocalConfig(
      JSON.stringify({ model: 'claude-opus-4-6', effortLevel: 'xhigh' }),
      '  --effort <level> Effort level for the current session\n  (low, medium, high, xhigh, max)',
    );
    expect(claudeParsed.defaultEfforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(claudeParsed.models[0]?.id).toBe('claude-opus-4-6');

    // 5) Pi & OpenCode model output parsers + OpenCode --variant forwarding
    expect(parsePiModelsOutput('anthropic/claude-sonnet-4\nopenai/gpt-5-codex').map((m) => m.id)).toEqual([
      'anthropic/claude-sonnet-4',
      'openai/gpt-5-codex',
    ]);
    expect(parseOpenCodeModelsOutput('openai/gpt-5\nanthropic/claude-opus-4-6').map((m) => m.id)).toEqual([
      'openai/gpt-5',
      'anthropic/claude-opus-4-6',
    ]);
    const ocVariant = new OpenCodeAdapter().buildLaunchArgv(
      makeLaunchCtx('opencode', { model: 'openai/gpt-5', effort: 'xhigh' }),
      assets,
    );
    expect(ocVariant.argv).toContain('--variant');
    expect(ocVariant.argv).toContain('xhigh');
  });

  test('wrapArgvWithShellProfile reloads fresh .zshrc/.bashrc env (e.g. proxy) and preserves MUHO_BIN_DIR on PATH before exec', () => {
    const fakeHome = makeTmpDir('muho-shell-rc-');
    const rcContent =
      'export https_proxy="http://127.0.0.1:7897"\nexport PATH="/custom/tool/bin:$PATH"\n';
    writeFileSync(join(fakeHome, '.zshrc'), rcContent, 'utf8');
    writeFileSync(join(fakeHome, '.bashrc'), rcContent, 'utf8');
    writeFileSync(join(fakeHome, '.profile'), rcContent, 'utf8');
    const shellPath = Bun.which('zsh') ?? Bun.which('bash') ?? '/bin/sh';
    const wrapped = wrapArgvWithShellProfile(
      ['/usr/bin/env'],
      { preferredShell: shellPath },
    );
    expect(unwrapShellWrappedArgv(wrapped)).toEqual(['/usr/bin/env']);
    const proc = Bun.spawnSync(wrapped, {
      env: {
        HOME: fakeHome,
        PATH: '/usr/bin:/bin',
        MUHO_BIN_DIR: '/tmp/muho-test-bin',
        MUHO_EXTRA_PATH: '/tmp/muho-extra-bin',
      },
    });
    expect(proc.exitCode).toBe(0);
    const out = proc.stdout.toString('utf8');
    expect(out).toContain('https_proxy=http://127.0.0.1:7897');
    const pathLine = out
      .split('\n')
      .find((l) => l.startsWith('PATH=')) ?? '';
    expect(pathLine).toContain('/custom/tool/bin');
    expect(pathLine.startsWith('PATH=/tmp/muho-test-bin:')).toBe(true);
  });

  test('discoverAgySession matches workspace_uris/Node Identity strictly and never falls back to another Mission conversation', async () => {
    const fakeHome = makeTmpDir('muho-agy-disc-home-');
    const wsMuho = makeTmpDir('muho-agy-ws-muho-');
    const wsFlux = makeTmpDir('muho-agy-ws-flux-');

    const agyDir = join(fakeHome, '.gemini', 'antigravity-cli');
    const brainDir = join(agyDir, 'brain');
    const mkTranscript = (sid: string, content: string, fileName = 'transcript_full.jsonl') => {
      const logDir = join(brainDir, sid, '.system_generated', 'logs');
      mkdirSync(logDir, { recursive: true });
      const p = join(logDir, fileName);
      writeFileSync(p, content, 'utf8');
      return p;
    };

    const muhoLog = mkTranscript(
      'sess-muho-1',
      `${JSON.stringify({
        step_index: 1,
        type: 'SYSTEM_MESSAGE',
        content: 'Node Identity: mission=Muho node=dev parent=none role=dev',
      })}\n`,
    );
    // Another conversation in wsMuho whose body mentions wsFlux path (must NOT match wsFlux!)
    mkTranscript(
      'sess-muho-mention',
      `${JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        content: `Investigating a bug in ${wsFlux}`,
      })}\n`,
    );

    const db = new Database(join(agyDir, 'conversation_summaries.db'));
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id text PRIMARY KEY,
        workspace_uris text NOT NULL,
        last_modified_time datetime NOT NULL
      );
    `);
    db.run(
      'INSERT INTO conversation_summaries (conversation_id, workspace_uris, last_modified_time) VALUES (?, ?, ?)',
      ['sess-muho-1', JSON.stringify([`file://${wsMuho}`]), '2026-12-11 07:31:00+00:00'],
    );
    db.run(
      'INSERT INTO conversation_summaries (conversation_id, workspace_uris, last_modified_time) VALUES (?, ?, ?)',
      ['sess-muho-mention', JSON.stringify([`file://${wsMuho}`]), '2026-12-11 07:32:00+00:00'],
    );
    db.close();

    const localPythonHc = {
      machineExec: async (params: { argv: string[] }) => {
        const proc = Bun.spawnSync(params.argv, {
          env: { ...process.env, HOME: fakeHome },
        });
        return {
          code: proc.exitCode,
          stdout: Buffer.from(proc.stdout).toString('base64'),
          stderr: Buffer.from(proc.stderr).toString('base64'),
        };
      },
    } as unknown as HcClient;

    const adapter = new AgyAdapter();

    // 1) flux-lumen/Dev has no conversation in wsFlux -> MUST return null (never hijack Muho's session!)
    const fluxRes = await adapter.discoverSessionFallback(
      {
        ...makeLaunchCtx('agy'),
        missionId: 'flux-lumen',
        effectiveWorkspacePath: wsFlux,
        node: { ...makeLaunchCtx('agy').node, id: 'Dev' },
      },
      localPythonHc,
    );
    expect(fluxRes).toBeNull();

    // 2) Muho/dev matches its exact Node Identity session
    const muhoRes = await adapter.discoverSessionFallback(
      {
        ...makeLaunchCtx('agy'),
        missionId: 'Muho',
        effectiveWorkspacePath: wsMuho,
        node: { ...makeLaunchCtx('agy').node, id: 'dev' },
      },
      localPythonHc,
    );
    expect(muhoRes).toEqual({ sessionId: 'sess-muho-1', logPath: muhoLog });

    // 3) Another node Muho/dev2 in the SAME workspace skips sess-muho-1 (conflicting Node Identity)
    const muhoSiblingRes = await adapter.discoverSessionFallback(
      {
        ...makeLaunchCtx('agy'),
        missionId: 'Muho',
        effectiveWorkspacePath: wsMuho,
        node: { ...makeLaunchCtx('agy').node, id: 'dev2' },
      },
      localPythonHc,
    );
    expect(muhoSiblingRes?.sessionId).not.toBe('sess-muho-1');

    // 4) Even when conversation_summaries.db is absent, unmatched workspace MUST still return null (never cands[0])
    rmSync(join(agyDir, 'conversation_summaries.db'), { force: true });
    const unmatchedWs = makeTmpDir('muho-agy-ws-empty-');
    const legacyUnmatched = await adapter.discoverSessionFallback(
      {
        ...makeLaunchCtx('agy'),
        missionId: 'empty-m',
        effectiveWorkspacePath: unmatchedWs,
        node: { ...makeLaunchCtx('agy').node, id: 'Dev' },
      },
      localPythonHc,
    );
    expect(legacyUnmatched).toBeNull();
  });

  test('Daemon restartOrResumeNode never hijacks another Mission session or resumes an unstarted hooked node', async () => {
    const muhoHome = makeTmpDir('muho-cross-mission-');
    const wsMuho = makeTmpDir('muho-ws-a-');
    const wsFlux = makeTmpDir('muho-ws-b-');

    const hc = new MockHcClient();
    // Simulate a buggy/ambiguous fallback discovery that returns Muho/dev's session ID
    const origMachineExec = hc.machineExec.bind(hc);
    hc.machineExec = async (params) => {
      if (params.argv?.[0] === 'python3') {
        return {
          code: 0,
          signal: null,
          stdout: Buffer.from(
            JSON.stringify({
              sessionId: 'sess-owned-by-muho',
              logPath: '/tmp/sess-owned-by-muho.jsonl',
            }),
          ).toString('base64'),
          stderr: '',
          truncated: false,
          timed_out: false,
          ms: 1,
        };
      }
      return origMachineExec(params);
    };

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      enableBackgroundLoops: false,
      localHomeDir: makeTmpDir('muho-local-home-'),
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    // Mission 1: Muho with node `dev` owning `sess-owned-by-muho`
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-muho', name: 'Muho', background: 'Muho mission' },
        nodes: [
          {
            id: 'dev',
            description: 'Muho dev',
            parent: null,
            hc: { machine: 'local', space: 'm-muho', tag: 'dev', address: null },
            workspace: { path: wsMuho, isolation: 'none' },
            agent: { client: 'agy', session_id: 'sess-owned-by-muho', role: 'dev' },
          },
        ],
      }),
    );

    // Mission 2: flux-lumen with fresh `Dev` (session_id: null, lastTurn: 0)
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-flux', name: 'Flux', background: 'Flux mission' },
        nodes: [
          {
            id: 'Dev',
            description: 'Flux Dev',
            parent: null,
            hc: { machine: 'local', space: 'm-flux', tag: 'Dev', address: null },
            workspace: { path: wsFlux, isolation: 'none' },
            agent: { client: 'agy', session_id: null, role: 'dev' },
          },
        ],
      }),
    );

    // Case A: Fresh unstarted managed AGY node exits and user clicks restart -> MUST spawn fresh
    const resFreshUnstarted = await fetch(`${info.url}/api/ui/missions/m-flux/nodes/Dev/resume`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ fresh: false }),
    });
    expect(resFreshUnstarted.status).toBe(200);
    const jsonA = (await resFreshUnstarted.json()) as {
      action: string;
      session_id: string | null;
      address: string;
    };
    expect(jsonA.action).toBe('spawn');
    expect(jsonA.session_id).toBeNull();
    expect(daemon.store.getNodeRow('m-flux', 'Dev')?.sessionId).toBeNull();

    // Case B: Even when lastTurn > 0 (fallback runs), Daemon MUST refuse a sessionId already owned by m-muho/dev
    daemon.store.patchNodeRuntime('m-flux', 'Dev', { lastTurn: 2 });
    const resCrossOwned = await fetch(`${info.url}/api/ui/missions/m-flux/nodes/Dev/resume`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ fresh: false }),
    });
    expect(resCrossOwned.status).toBe(200);
    const jsonB = (await resCrossOwned.json()) as {
      action: string;
      session_id: string | null;
      address: string;
    };
    expect(jsonB.action).toBe('spawn');
    expect(jsonB.session_id).toBeNull();
    expect(daemon.store.getNodeRow('m-flux', 'Dev')?.sessionId).toBeNull();
    const spawnedTerm = (await hc.terminalList({ all: true })).find(
      (t) => t.address === jsonB.address,
    );
    expect(spawnedTerm).toBeDefined();
    expect(unwrapShellWrappedArgv(spawnedTerm!.argv)).not.toContain('--conversation');
    expect(unwrapShellWrappedArgv(spawnedTerm!.argv)).not.toContain('sess-owned-by-muho');
  });

  test('Node display name persists across mission.yaml, SQLite, PATCH API, and mission snapshot, and adopt strips raw CLI flags from suggested ID', async () => {
    const muhoHome = makeTmpDir('muho-node-name-');
    const ws = makeTmpDir('muho-node-name-ws-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      enableBackgroundLoops: false,
      localHomeDir: makeTmpDir('muho-node-name-home-'),
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'name-m', name: 'Name Test', background: 'Test node display names' },
        nodes: [
          {
            id: 'node_1',
            description: 'Dev node',
            parent: null,
            hc: { machine: 'local', space: 'name-m', tag: 'node_1', address: null },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'agy', session_id: null, role: 'dev' },
          },
        ],
      }),
    );

    // 1) Set display name via PATCH
    const patchRes = await fetch(`${info.url}/api/ui/missions/name-m/nodes/node_1`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: '日常开发节点' }),
    });
    expect(patchRes.status).toBe(200);
    expect(daemon.store.getNodeRow('name-m', 'node_1')?.name).toBe('日常开发节点');
    expect(daemon.store.readMissionYaml('name-m').nodes[0]?.name).toBe('日常开发节点');

    // Snapshot exposes `name`
    const snapRes = await fetch(`${info.url}/api/ui/missions/name-m`, { headers });
    expect(snapRes.status).toBe(200);
    const snapJson = (await snapRes.json()) as { nodes: Array<{ id: string; name?: string | null }> };
    expect(snapJson.nodes.find((n) => n.id === 'node_1')?.name).toBe('日常开发节点');

    // 2) Clear display name via PATCH `name: null`
    const clearRes = await fetch(`${info.url}/api/ui/missions/name-m/nodes/node_1`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: null }),
    });
    expect(clearRes.status).toBe(200);
    expect(daemon.store.getNodeRow('name-m', 'node_1')?.name).toBeNull();
    expect(daemon.store.readMissionYaml('name-m').nodes[0]?.name).toBeUndefined();

    // 3) Adopting a live terminal whose name is `agy --dangerously-skip-permissions` strips CLI flags from suggested ID
    const liveTerm = await hc.terminalRun({
      cwd: ws,
      argv: ['agy', '--dangerously-skip-permissions'],
      labels: {},
    });
    const adoptRes = await fetch(`${info.url}/api/ui/missions/name-m/nodes/adopt`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ terminals: [{ address: liveTerm.address }] }),
    });
    expect(adoptRes.status).toBe(201);
    const adoptJson = (await adoptRes.json()) as { adopted: Array<{ id: string }> };
    expect(adoptJson.adopted[0]?.id).toBeDefined();
    expect(adoptJson.adopted[0]?.id).not.toContain('--dangerously');
  });

  test('OmpAdapter builds launch/resume argv, approval modes, hook flag, and normalizes OMP JSONL', () => {
    const adapter = new OmpAdapter();
    expect(adapter.capabilities).toEqual({
      emitsOsc7501: false,
      supportsHooks: true,
      supportsDeterministicSessionId: true,
      supportsResume: true,
      supportsDeveloperInstructions: true,
    });

    const assets = {
      remoteBinDir: '/home/u/.muho/bin',
      skillPath: '/home/u/.agents/skills/muho/SKILL.md',
      hookFilePath: '/home/u/.muho/runtime/omp-muho-hook.js',
    };

    const defaultCtx = makeLaunchCtx('omp', {
      model: 'anthropic/claude-sonnet-4-5',
      effort: 'high',
    });
    const launch = adapter.buildLaunchArgv(defaultCtx, assets);
    expect(launch.argv).toEqual([
      'omp',
      '--allow-home',
      '--model',
      'anthropic/claude-sonnet-4-5',
      '--thinking',
      'high',
      '--yolo',
      '--append-system-prompt',
      'Follow Muho coordination protocol.',
      '--skill',
      '/home/u/.agents/skills/muho/SKILL.md',
      '--add-dir',
      '/tmp/muho-m-six',
      '--hook',
      '/home/u/.muho/runtime/omp-muho-hook.js',
    ]);

    const resume = adapter.buildResumeArgv(defaultCtx, '/home/u/.omp/agent/sessions/-work/s1.jsonl', assets);
    expect(resume.argv.slice(0, 3)).toEqual([
      'omp',
      '--session',
      '/home/u/.omp/agent/sessions/-work/s1.jsonl',
    ]);
    expect(resume.argv).toContain('--hook');

    // Explicit approval_policy: 'write' uses --approval-mode write instead of --yolo
    const writeModeCtx = makeLaunchCtx('omp', { extraConfig: { approval_policy: 'write' } });
    const writeLaunch = adapter.buildLaunchArgv(writeModeCtx, assets);
    expect(writeLaunch.argv).toContain('--approval-mode');
    expect(writeLaunch.argv).toContain('write');
    expect(writeLaunch.argv).not.toContain('--yolo');

    // Restrictive approval_policy: 'ask' / 'on-request' / 'manual' explicitly maps to --approval-mode always-ask
    // because OMP 19.8+ defaults to yolo when no approval flag is passed (P0-2).
    for (const policy of ['ask', 'on-request', 'manual', 'always-ask']) {
      const askCtx = makeLaunchCtx('omp', { extraConfig: { approval_policy: policy } });
      const askLaunch = adapter.buildLaunchArgv(askCtx, assets);
      expect(askLaunch.argv).not.toContain('--yolo');
      expect(askLaunch.argv).toContain('--approval-mode');
      expect(askLaunch.argv).toContain('always-ask');
    }

    // Unknown explicit approval_policy fails closed instead of silently degrading to yolo
    const badPolicyCtx = makeLaunchCtx('omp', { extraConfig: { approval_policy: 'alway-ask' } });
    expect(() => adapter.buildLaunchArgv(badPolicyCtx, assets)).toThrow(/Unsupported OMP approval_policy/);

    // Fresh launch with pre-minted freshSessionId passes --session-id <uuid> (bypasses user autoResume)
    const freshCtx = makeLaunchCtx('omp', { freshSessionId: '01a2bfbd-ddc8-7165-94fe-fb8999e9a6a7' });
    const freshLaunch = adapter.buildLaunchArgv(freshCtx, assets);
    expect(freshLaunch.argv.slice(0, 3)).toEqual([
      'omp',
      '--session-id',
      '01a2bfbd-ddc8-7165-94fe-fb8999e9a6a7',
    ]);

    // Operator mode omits --hook so SuperAgent/Operator isn't blocked by managed node hooks
    const opCtx = makeLaunchCtx('omp', { operatorMode: true });
    const opLaunch = adapter.buildLaunchArgv(opCtx, assets);
    expect(opLaunch.argv).not.toContain('--hook');

    // Normalize OMP JSONL: filters developer/custom roles, flags aborted/error assistant as intermediate,
    // and extracts bashExecution command+output (P1-5).
    const ompJsonl = [
      JSON.stringify({ type: 'title', v: 1, title: 'Fix auth bug', updatedAt: '2026-01-01T00:00:00Z', pad: '   ' }),
      JSON.stringify({ type: 'session', version: 3, id: 'omp-uuid-1', cwd: '/work/repo', timestamp: '2026-01-01T00:00:00Z' }),
      JSON.stringify({ type: 'model_usage', purpose: 'title', role: 'tiny', model: 'haiku' }),
      JSON.stringify({ type: 'checkpoint', id: 'cp1' }),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-01-01T00:00:01Z',
        message: { role: 'user', content: [{ type: 'text', text: 'Check tests' }] },
      }),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-01-01T00:00:01Z',
        message: { role: 'developer', content: [{ type: 'text', text: 'Leftover background process reminder' }] },
      }),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-01-01T00:00:02Z',
        message: {
          role: 'assistant',
          stopReason: 'toolUse',
          content: [
            { type: 'thinking', thinking: 'Running tests...' },
            { type: 'text', text: 'Let me run bun test.' },
            { type: 'toolCall', id: 'tc1', name: 'bash', arguments: { command: 'bun test' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-01-01T00:00:03Z',
        message: { role: 'bashExecution', command: 'bun test', output: 'all 10 tests passed' },
      }),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-01-01T00:00:03Z',
        message: {
          role: 'assistant',
          stopReason: 'aborted',
          content: [{ type: 'text', text: 'Partial interrupted reply' }],
        },
      }),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-01-01T00:00:04Z',
        message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'All tests pass.' }] },
      }),
    ].join('\n');

    const turns = adapter.normalizeSessionTurns(ompJsonl, 0);
    expect(turns).toHaveLength(5);
    expect(turns[0]).toMatchObject({ role: 'user', text: 'Check tests' });
    expect(turns[1]).toMatchObject({ role: 'assistant', text: 'Let me run bun test.', intermediate: true });
    expect(turns[2]).toMatchObject({ role: 'tool', text: '$ bun test\nall 10 tests passed' });
    expect(turns[3]).toMatchObject({ role: 'assistant', text: 'Partial interrupted reply', intermediate: true });
    expect(turns[4]).toMatchObject({ role: 'assistant', text: 'All tests pass.' });
    expect(turns[4]?.intermediate).toBeUndefined();
    expect(turns.some((t) => t.text.includes('Leftover background process'))).toBe(false);
  });

  test('parseOmpModelsJson parses `omp models --json` including per-model thinking efforts and non-reasoning models', () => {
    const raw = JSON.stringify({
      models: [
        {
          provider: 'anthropic',
          id: 'claude-sonnet-4-5',
          selector: 'anthropic/claude-sonnet-4-5',
          name: 'Claude Sonnet 4.5',
          reasoning: true,
          thinking: ['minimal', 'low', 'medium', 'high'],
        },
        {
          provider: 'openai',
          id: 'gpt-5-codex',
          selector: 'openai/gpt-5-codex',
          name: 'openai/gpt-5-codex',
          reasoning: true,
          thinking: null,
        },
        {
          provider: 'local',
          id: 'fast-non-reasoning',
          selector: 'local/fast-non-reasoning',
          name: 'Fast Non-Reasoning',
          reasoning: false,
          thinking: null,
        },
      ],
    });
    const parsed = parseOmpModelsJson(raw);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual({
      id: 'anthropic/claude-sonnet-4-5',
      label: 'Claude Sonnet 4.5',
      supportedEfforts: ['off', 'minimal', 'low', 'medium', 'high', 'auto'],
    });
    expect(parsed[1]?.id).toBe('openai/gpt-5-codex');
    expect(parsed[1]?.label).toBeUndefined();
    expect(parsed[1]?.supportedEfforts).toContain('persistent');
    expect(parsed[1]?.supportedEfforts).toContain('auto');
    expect(parsed[2]).toEqual({
      id: 'local/fast-non-reasoning',
      label: 'Fast Non-Reasoning',
      supportedEfforts: [],
    });
  });

  test('renderOmpMuhoHookScript gates on MUHO_NODE_TOKEN, reports session_start, and blocks forbidden tool calls', async () => {
    const dir = makeTmpDir('muho-omp-hook-');
    const hookFile = join(dir, 'omp-muho-hook.js');
    const fakeBinDir = join(dir, 'bin');
    mkdirSync(fakeBinDir, { recursive: true });
    const logFile = join(dir, 'hook-calls.jsonl');
    const fakeMuho = join(fakeBinDir, 'muho');
    writeFileSync(
      fakeMuho,
      `#!/bin/sh
kind="$2"
body="$(cat)"
printf '%s\\t%s\\n' "$kind" "$body" >> ${JSON.stringify(logFile)}
if [ "$kind" = "pre-tool-use" ] && printf '%s' "$body" | grep -q 'hc send'; then
  printf '{"reason":"Direct hc send is blocked"}' >&2
  exit 4
fi
exit 0
`,
      { mode: 0o755 },
    );
    writeFileSync(hookFile, renderOmpMuhoHookScript(), 'utf8');

    const mod = (await import(`${hookFile}?t=${Date.now()}`)) as {
      default: (pi: { on: (event: string, fn: (...args: unknown[]) => unknown) => void }) => void;
    };
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    mod.default({ on: (ev, fn) => handlers.set(ev, fn) });
    expect(handlers.has('session_start')).toBe(true);
    expect(handlers.has('session_switch')).toBe(true);
    expect(handlers.has('tool_call')).toBe(true);

    const prevToken = process.env.MUHO_NODE_TOKEN;
    const prevBin = process.env.MUHO_BIN_DIR;
    try {
      // 1. Ungated outside Muho managed node -> no-op
      delete process.env.MUHO_NODE_TOKEN;
      process.env.MUHO_BIN_DIR = fakeBinDir;
      expect(
        handlers.get('tool_call')?.({ toolName: 'bash', input: { command: 'hc send t1 hi' } }),
      ).toBeUndefined();

      // 2. Managed node with MUHO_NODE_TOKEN
      process.env.MUHO_NODE_TOKEN = 'tok-omp-test';
      handlers.get('session_start')?.(
        { type: 'session_start' },
        {
          sessionManager: {
            getSessionId: () => 'omp-sess-99',
            getSessionFile: () => '/tmp/omp-sess-99.jsonl',
          },
        },
      );
      const blockedBash = handlers.get('tool_call')?.({
        toolName: 'bash',
        input: { command: 'hc send t1 hi' },
      }) as { block?: boolean; reason?: string } | undefined;
      expect(blockedBash?.block).toBe(true);
      expect(blockedBash?.reason).toContain('Direct hc send is blocked');

      const allowedBash = handlers.get('tool_call')?.({
        toolName: 'bash',
        input: { command: 'bun test' },
      });
      expect(allowedBash).toBeUndefined();

      const blockedRead = handlers.get('tool_call')?.({
        toolName: 'read',
        input: { path: '/Users/alice/.muho/daemon.json' },
      }) as { block?: boolean; reason?: string } | undefined;
      expect(blockedRead?.block).toBe(true);
      expect(blockedRead?.reason).toContain('daemon.json');

      const logContent = Bun.file(logFile);
      const text = await logContent.text();
      expect(text).toContain('session-start');
      expect(text).toContain('omp-sess-99');
    } finally {
      if (prevToken === undefined) delete process.env.MUHO_NODE_TOKEN;
      else process.env.MUHO_NODE_TOKEN = prevToken;
      if (prevBin === undefined) delete process.env.MUHO_BIN_DIR;
      else process.env.MUHO_BIN_DIR = prevBin;
    }
  });

  test('discoverOmpSession handles OMP home-relative & tmp-relative dirs and line-1 title slot', async () => {
    const fakeHome = makeTmpDir('muho-omp-home-');
    const wsInHome = join(fakeHome, 'projects', 'demo-app');
    mkdirSync(wsInHome, { recursive: true });
    // OMP encodes home-relative cwd `/.../projects/demo-app` as `-projects-demo-app`
    const sessionsDir = join(fakeHome, '.omp', 'agent', 'sessions', '-projects-demo-app');
    mkdirSync(sessionsDir, { recursive: true });
    const sessionFile = join(sessionsDir, '2026-12-28_real-omp-id.jsonl');
    writeFileSync(
      sessionFile,
      [
        JSON.stringify({ type: 'title', v: 1, title: 'Demo session', pad: '   ' }),
        JSON.stringify({ type: 'session', version: 3, id: 'uuid-from-line-2', cwd: wsInHome }),
      ].join('\n') + '\n',
      'utf8',
    );

    const hcWithRealPython = {
      async machineExec(opts: { argv: string[] }) {
        const proc = Bun.spawn(opts.argv, {
          stdout: 'pipe',
          stderr: 'pipe',
          env: {
            ...process.env,
            HOME: fakeHome,
            PI_CODING_AGENT_SESSION_DIR: '',
            PI_CODING_AGENT_DIR: '',
            XDG_DATA_HOME: '',
          },
        });
        const [stdout, stderr, code] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        return {
          code,
          stdout: Buffer.from(stdout, 'utf8').toString('base64'),
          stderr: Buffer.from(stderr, 'utf8').toString('base64'),
        };
      },
    } as unknown as HcClient;

    const found = await discoverOmpSession({
      hc: hcWithRealPython,
      machine: 'local',
      effectiveWorkspacePath: wsInHome,
    });
    expect(found).toEqual({
      sessionId: 'uuid-from-line-2',
      logPath: expect.stringContaining('2026-12-28_real-omp-id.jsonl'),
    });
  });

  test('Daemon provisions local omp-muho-hook.js on spawn and detects live omp terminals on adopt', async () => {
    const muhoHome = makeTmpDir('muho-omp-daemon-');
    const ws = makeTmpDir('muho-omp-ws-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      enableBackgroundLoops: false,
      localHomeDir: makeTmpDir('muho-omp-lhome-'),
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'omp-m', name: 'OMP Test', background: 'Test OMP lifecycle' },
        nodes: [
          {
            id: 'omp_worker',
            description: 'OMP dev',
            parent: null,
            hc: { machine: 'local', space: 'omp-m', tag: 'omp_worker', address: null },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'omp', session_id: null, role: 'dev', config: { effort: 'high' } },
          },
        ],
      }),
    );

    const recRes = await fetch(`${info.url}/api/ui/missions/omp-m/reconcile`, {
      method: 'POST',
      headers,
    });
    expect(recRes.status).toBe(200);
    const expectedHookPath = join(muhoHome, 'runtime', 'omp-muho-hook.js');
    expect(existsSync(expectedHookPath)).toBe(true);

    const spawned = (await hc.terminalList({ all: true })).find(
      (t) => t.labels['muho.node'] === 'omp_worker',
    );
    expect(spawned).toBeDefined();
    const innerArgv = unwrapShellWrappedArgv(spawned!.argv);
    expect(innerArgv[0]).toBe('omp');
    expect(innerArgv).toContain('--yolo');
    expect(innerArgv).toContain('--thinking');
    expect(innerArgv).toContain('high');
    expect(innerArgv).toContain('--hook');
    expect(innerArgv).toContain(expectedHookPath);

    // Adopting a live omp terminal auto-detects client='omp'
    const liveOmp = await hc.terminalRun({
      cwd: ws,
      argv: ['omp', '--yolo'],
      labels: {},
    });
    const adoptRes = await fetch(`${info.url}/api/ui/missions/omp-m/nodes/adopt`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ terminals: [{ address: liveOmp.address }] }),
    });
    expect(adoptRes.status).toBe(201);
    const adoptJson = (await adoptRes.json()) as { adopted: Array<{ id: string; client: string }> };
    expect(adoptJson.adopted[0]?.client).toBe('omp');
  });

  test('P0-1 regression: thin-client `_hook` preserves valid JSON under /bin/sh and daemon rejects malformed hook JSON', async () => {
    const dir = makeTmpDir('muho-thin-hook-');
    const thinPath = join(dir, 'muho');
    const fakeBin = join(dir, 'fake-bin');
    mkdirSync(fakeBin, { recursive: true });
    const capturedPath = join(dir, 'captured-body.txt');
    writeFileSync(thinPath, buildThinClientScript(), { mode: 0o755 });
    writeFileSync(
      join(fakeBin, 'curl'),
      `#!/bin/sh
body=""
read_stdin=0
while [ $# -gt 0 ]; do
  if [ "$1" = "-d" ]; then
    body="$2"
    shift 2
    continue
  fi
  if [ "$1" = "--data-binary" ] && [ "$2" = "@-" ]; then
    read_stdin=1
    shift 2
    continue
  fi
  shift
done
if [ "$read_stdin" = "1" ]; then
  cat > ${JSON.stringify(capturedPath)}
else
  printf '%s' "$body" > ${JSON.stringify(capturedPath)}
fi
printf '{}\\n200'
`,
      { mode: 0o755 },
    );

    const runThin = async (kind: string, stdinText: string) => {
      const proc = Bun.spawn(['/bin/sh', thinPath, '_hook', kind], {
        stdin: new Response(stdinText),
        stdout: 'pipe',
        stderr: 'pipe',
        env: {
          PATH: `${fakeBin}:/usr/bin:/bin`,
          MUHO_NODE_TOKEN: 'tok-thin-1',
          MUHO_HUB_URL: 'http://127.0.0.1:9999',
        },
      });
      const code = await proc.exited;
      const captured = await Bun.file(capturedPath).text();
      return { code, captured };
    };

    const payload = JSON.stringify({
      session_id: '01a2bfbd-ddc8-7165-94fe-fb8999e9a6a7',
      transcript_path: '/work/中文目录/a "b".jsonl',
      tool_input: { command: 'hc send t1 "hello\nworld"' },
    });
    const nonEmpty = await runThin('pre-tool-use', payload);
    expect(nonEmpty.code).toBe(0);
    expect(JSON.parse(nonEmpty.captured)).toEqual(JSON.parse(payload));

    const empty = await runThin('session-start', '');
    expect(empty.code).toBe(0);
    expect(JSON.parse(empty.captured)).toEqual({});

    // Server rejects malformed non-empty hook JSON with HTTP 400 instead of silently allowing
    const muhoHome = makeTmpDir('muho-hook-400-');
    const ws = makeTmpDir('muho-hook-400-ws-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      enableBackgroundLoops: false,
      localHomeDir: makeTmpDir('muho-hook-400-home-'),
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-hook', name: 'Hook Test', background: '' },
        nodes: [
          {
            id: 'w1',
            description: '',
            parent: null,
            hc: { machine: 'local', space: 'm-hook', tag: 'w1', address: null },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'omp', session_id: null, role: 'dev' },
          },
        ],
      }),
    );
    const nodeTok = daemon.auth.issueNodeToken('m-hook', 'w1');
    const badRes = await fetch(`${info.url}/api/agent/hook/pre-tool-use`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${nodeTok}`, 'Content-Type': 'application/json' },
      body: '{"tool_input":{"command":"hc send t1 hi"}}}',
    });
    expect(badRes.status).toBe(400);
  });

  test('P1-1, P1-3, P1-4, P1-6, P1-7 & P2-1 regressions: hook file guards, strict cwd discovery, mirror switches, workspace reset, and stale archive path', async () => {
    // 1. Hook guards custom MUHO_PROTECTED_HOME, path selectors, servers.yaml, edit/write, and fails closed on exit 7
    const dir = makeTmpDir('muho-omp-p1-');
    const customMuhoHome = join(dir, 'custom-muho');
    mkdirSync(customMuhoHome, { recursive: true });
    writeFileSync(join(customMuhoHome, 'daemon.json'), '{}');
    writeFileSync(join(customMuhoHome, 'servers.yaml'), 'servers: []');
    const hookFile = join(dir, 'omp-muho-hook.js');
    writeFileSync(hookFile, renderOmpMuhoHookScript(), 'utf8');
    const brokenBinDir = join(dir, 'broken-bin');
    mkdirSync(brokenBinDir, { recursive: true });
    writeFileSync(join(brokenBinDir, 'muho'), '#!/bin/sh\nexit 7\n', { mode: 0o755 });

    const mod = (await import(`${hookFile}?p1=${Date.now()}`)) as {
      default: (pi: { on: (event: string, fn: (...args: unknown[]) => unknown) => void }) => void;
    };
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    mod.default({ on: (ev, fn) => handlers.set(ev, fn) });

    const prevToken = process.env.MUHO_NODE_TOKEN;
    const prevBin = process.env.MUHO_BIN_DIR;
    const prevProt = process.env.MUHO_PROTECTED_HOME;
    try {
      process.env.MUHO_NODE_TOKEN = 'tok-p1';
      process.env.MUHO_BIN_DIR = brokenBinDir;
      process.env.MUHO_PROTECTED_HOME = customMuhoHome;

      // Path selector + custom MUHO_PROTECTED_HOME
      const blockSelector = handlers.get('tool_call')?.(
        { toolName: 'read', input: { path: `${join(customMuhoHome, 'daemon.json')}:1-10` } },
        { cwd: dir },
      ) as { block?: boolean } | undefined;
      expect(blockSelector?.block).toBe(true);

      // Multi-file read + servers.yaml + edit
      const blockServers = handlers.get('tool_call')?.(
        { toolName: 'edit', input: { paths: [join(customMuhoHome, 'servers.yaml')] } },
        { cwd: dir },
      ) as { block?: boolean } | undefined;
      expect(blockServers?.block).toBe(true);

      // Normal workspace file named daemon.json is allowed
      const allowNormal = handlers.get('tool_call')?.(
        { toolName: 'read', input: { path: join(dir, 'repo', 'daemon.json') } },
        { cwd: dir },
      );
      expect(allowNormal).toBeUndefined();

      // Exit 7 (daemon unreachable): sensitive `hc send` fails closed, benign `git status` allowed
      const blockFallback = handlers.get('tool_call')?.(
        { toolName: 'bash', input: { command: 'hc send t1 hi' } },
        { cwd: dir },
      ) as { block?: boolean } | undefined;
      expect(blockFallback?.block).toBe(true);
      expect(
        handlers.get('tool_call')?.(
          { toolName: 'bash', input: { command: 'git status' } },
          { cwd: dir },
        ),
      ).toBeUndefined();
    } finally {
      if (prevToken === undefined) delete process.env.MUHO_NODE_TOKEN;
      else process.env.MUHO_NODE_TOKEN = prevToken;
      if (prevBin === undefined) delete process.env.MUHO_BIN_DIR;
      else process.env.MUHO_BIN_DIR = prevBin;
      if (prevProt === undefined) delete process.env.MUHO_PROTECTED_HOME;
      else process.env.MUHO_PROTECTED_HOME = prevProt;
    }

    // 2. P1-3: discoverOmpSession resolves directory collisions via header `cwd`, skips corrupt newest file, handles `[bracket]` paths
    const fakeHome = makeTmpDir('muho-omp-p13-');
    const wsA = join(fakeHome, 'proj', 'a-b');
    const wsB = join(fakeHome, 'proj-a', 'b');
    const wsBracket = join(fakeHome, 'repo[1]');
    mkdirSync(wsA, { recursive: true });
    mkdirSync(wsB, { recursive: true });
    mkdirSync(wsBracket, { recursive: true });
    const sharedBucket = join(fakeHome, '.omp', 'agent', 'sessions', '-proj-a-b');
    mkdirSync(sharedBucket, { recursive: true });
    writeFileSync(
      join(sharedBucket, '1_older_wsA.jsonl'),
      `${JSON.stringify({ type: 'session', version: 3, id: 'sid-ws-a', cwd: wsA })}\n`,
    );
    await Bun.sleep(15);
    writeFileSync(
      join(sharedBucket, '2_newer_wsB.jsonl'),
      `${JSON.stringify({ type: 'session', version: 3, id: 'sid-ws-b', cwd: wsB })}\n`,
    );
    await Bun.sleep(15);
    // Corrupt newest file must NOT fabricate filename as fake ID
    writeFileSync(join(sharedBucket, '3_corrupt_newest.jsonl'), '{broken json\n');

    const bracketBucket = join(fakeHome, '.omp', 'agent', 'sessions', '-repo[1]');
    mkdirSync(bracketBucket, { recursive: true });
    writeFileSync(
      join(bracketBucket, 's.jsonl'),
      `${JSON.stringify({ type: 'session', version: 3, id: 'sid-bracket', cwd: wsBracket })}\n`,
    );

    const hcRealPy = {
      async machineExec(opts: { argv: string[] }) {
        const proc = Bun.spawn(opts.argv, {
          stdout: 'pipe',
          stderr: 'pipe',
          env: { ...process.env, HOME: fakeHome, PI_CODING_AGENT_SESSION_DIR: '', PI_CODING_AGENT_DIR: '', XDG_DATA_HOME: '' },
        });
        const [stdout, stderr, code] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        return {
          code,
          stdout: Buffer.from(stdout, 'utf8').toString('base64'),
          stderr: Buffer.from(stderr, 'utf8').toString('base64'),
        };
      },
    } as unknown as HcClient;

    const foundA = await discoverOmpSession({ hc: hcRealPy, machine: 'local', effectiveWorkspacePath: wsA });
    expect(foundA?.sessionId).toBe('sid-ws-a');
    const foundBracket = await discoverOmpSession({ hc: hcRealPy, machine: 'local', effectiveWorkspacePath: wsBracket });
    expect(foundBracket?.sessionId).toBe('sid-bracket');

    // 3. P1-6 & P2-1: SessionMirrorService A->B->A does not duplicate A, in-flight switch doesn't clobber B, and readSessionTurns by raw sessionId uses OMP parser
    const muhoHome = makeTmpDir('muho-mirror-p16-');
    const ws1 = makeTmpDir('muho-mirror-ws1-');
    const ws2 = makeTmpDir('muho-mirror-ws2-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      enableBackgroundLoops: false,
      localHomeDir: makeTmpDir('muho-mirror-lhome-'),
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const headers = { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' };
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-omp', name: 'OMP', background: '' },
        nodes: [
          {
            id: 'n1',
            description: '',
            parent: null,
            hc: { machine: 'local', space: 'm-omp', tag: 'n1', address: null },
            workspace: { path: ws1, isolation: 'none' },
            agent: { client: 'omp', session_id: null, role: 'dev' },
          },
        ],
      }),
    );

    const fileA = join(dir, 'sess-A.jsonl');
    const fileB = join(dir, 'sess-B.jsonl');
    const linesA = [
      JSON.stringify({ type: 'title', v: 1, title: 'A', pad: ' ' }),
      JSON.stringify({ type: 'session', version: 3, id: 'sess-A', cwd: ws1 }),
      JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'hi A' }] } }),
      JSON.stringify({ type: 'message', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'reply A' }] } }),
    ].join('\n') + '\n';
    const linesB = [
      JSON.stringify({ type: 'session', version: 3, id: 'sess-B', cwd: ws1 }),
      JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'hi B' }] } }),
    ].join('\n') + '\n';
    await hc.fileWrite({ path: fileA, data: linesA });
    await hc.fileWrite({ path: fileB, data: linesB });

    const mirror = new SessionMirrorService({ store: daemon.store, hc });
    mirror.bindSession({ missionId: 'm-omp', nodeId: 'n1', machine: 'local', sessionId: 'sess-A', remotePath: fileA });
    await mirror.syncNodeSession('m-omp', 'n1');
    mirror.bindSession({ missionId: 'm-omp', nodeId: 'n1', machine: 'local', sessionId: 'sess-B', remotePath: fileB });
    await mirror.syncNodeSession('m-omp', 'n1');
    mirror.bindSession({ missionId: 'm-omp', nodeId: 'n1', machine: 'local', sessionId: 'sess-A', remotePath: fileA });
    await mirror.syncNodeSession('m-omp', 'n1');

    // A -> B -> A must NOT duplicate lines of sess-A
    const byRawSessionId = mirror.readSessionTurns('m-omp', 'sess-A', 20);
    expect(byRawSessionId.turns).toHaveLength(2);
    expect(byRawSessionId.turns[0]).toMatchObject({ role: 'user', text: 'hi A' });
    expect(byRawSessionId.turns[1]).toMatchObject({ role: 'assistant', text: 'reply A' });

    // In-flight syncNodeSession interrupted by bindSession(B) while fileRead is pending must NOT clobber B's offset
    let releaseRead!: () => void;
    let markReadStarted!: () => void;
    const readGate = new Promise<void>((r) => {
      releaseRead = r;
    });
    const readStarted = new Promise<void>((r) => {
      markReadStarted = r;
    });
    const slowHc = {
      async fileRead(params: { on?: string; path: string; offset?: number; limit?: number }) {
        markReadStarted();
        await readGate;
        return hc.fileRead(params);
      },
    } as unknown as HcClient;
    const raceMirror = new SessionMirrorService({ store: daemon.store, hc: slowHc });
    raceMirror.bindSession({ missionId: 'm-omp', nodeId: 'n1', machine: 'local', sessionId: 'sess-A-race', remotePath: fileA });
    const inFlight = raceMirror.syncNodeSession('m-omp', 'n1');
    await readStarted;
    raceMirror.bindSession({ missionId: 'm-omp', nodeId: 'n1', machine: 'local', sessionId: 'sess-B-race', remotePath: fileB });
    releaseRead();
    expect(await inFlight).toBeNull();
    // Next sync on sess-B-race must start at offset 1 (not clobbered by sess-A-race)
    const afterRace = await new SessionMirrorService({ store: daemon.store, hc }).syncNodeSession('m-omp', 'n1');
    expect(afterRace?.sessionId).toBe('sess-B-race');
    expect(afterRace?.appendedLines).toBe(2);

    // P1-4: Editing OMP node workspace from ws1 -> ws2 clears stale sessionId so OMP doesn't chdir back to ws1
    const patchRes = await fetch(`${info.url}/api/ui/missions/m-omp/nodes/n1`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ workspace: { path: ws2 }, restart: true }),
    });
    expect(patchRes.status).toBe(200);
    expect(daemon.store.getNodeRow('m-omp', 'n1')?.sessionId).toBeNull();
    const spawnedAfterMove = (await hc.terminalList({ all: true })).find(
      (t) => t.labels['muho.node'] === 'n1',
    );
    const innerMovedArgv = unwrapShellWrappedArgv(spawnedAfterMove!.argv);
    expect(innerMovedArgv).toContain('--session-id');
    expect(innerMovedArgv).not.toContain('--session');

    // P1-7: Archive restore falls back to session_id when local rollout_path no longer exists
    const archives = new SessionArchiveService({ store: daemon.store, hc, mirror, delivery: daemon.delivery });
    daemon.store.patchNodeRuntime('m-omp', 'n1', {
      sessionId: 'omp-arch-uuid',
      rolloutPath: join(dir, 'deleted-rollout.jsonl'),
    });
    const archived = await archives.archiveNode({
      missionId: 'm-omp',
      nodeId: 'n1',
      title: 'Archived OMP',
    });
    const plan = archives.planRestore(archived.archive_id, { nodeId: 'n1_restored' });
    expect(plan.restoreMode).toBe('native');
    expect(plan.resumeSessionArg).toBe('omp-arch-uuid');
  });

  test('McodeAdapter builds launch/resume argv, validates approval/model, and normalizes canonical messages.jsonl', () => {
    const adapter = new McodeAdapter();
    expect(adapter.capabilities.emitsOsc7501).toBe(false);
    expect(adapter.capabilities.supportsHooks).toBe(true);
    expect(adapter.capabilities.supportsDeterministicSessionId).toBe(true);
    expect(adapter.capabilities.supportsResume).toBe(true);

    const assets = {
      remoteBinDir: '/home/u/.muho/bin',
      instructionsFilePath: '/home/u/.muho/runtime/mcode-m-six-node_mcode.md',
      extraPathDirs: ['/home/u/.minimax-code/bin'],
    };

    const defaultCtx = makeLaunchCtx('mcode', {
      model: 'custom_provider:mock/mock-model',
      effort: 'high',
    });
    const launch = adapter.buildLaunchArgv(defaultCtx, assets);
    expect(launch.argv).toEqual([
      'mcode',
      '--model',
      'custom_provider:mock/mock-model',
      '--append-system-prompt-file',
      '/home/u/.muho/runtime/mcode-m-six-node_mcode.md',
    ]);
    // Interactive mcode does not accept --effort
    expect(launch.argv).not.toContain('--effort');
    expect(launch.env.MUHO_MCODE_AUTO_APPROVE).toBe('1');
    expect(launch.env.MUHO_EXTRA_PATH).toContain('/home/u/.minimax-code/bin');

    // P2-10: strict approval_policy mapping (trims whitespace, rejects unknown values, explicit '0')
    expect(resolveMcodeAutoApprove(' ask ')).toBe(false);
    expect(resolveMcodeAutoApprove('always-ask')).toBe(false);
    expect(resolveMcodeAutoApprove('default')).toBe(false);
    expect(() => resolveMcodeAutoApprove('unknown-policy')).toThrow(/Unsupported mcode approval_policy/);

    const askCtx = makeLaunchCtx('mcode', {
      extraConfig: { approval_policy: 'ask' },
    });
    const askLaunch = adapter.buildLaunchArgv(askCtx, assets);
    expect(askLaunch.env.MUHO_MCODE_AUTO_APPROVE).toBe('0');

    // P2-10: bare model without provider/ prefix is rejected fast
    const bareModelCtx = makeLaunchCtx('mcode', { model: 'plain-model' });
    expect(() => adapter.buildLaunchArgv(bareModelCtx, assets)).toThrow(/<provider>\/<model>/);

    const resume = adapter.buildResumeArgv(defaultCtx, 'mvs_abc123', assets);
    expect(resume.argv.slice(0, 3)).toEqual(['mcode', '--session', 'mvs_abc123']);
    expect(resume.argv).toContain('--append-system-prompt-file');

    // Canonical MiniMax Code v2/sessions/.../messages.jsonl normalization (including P2-13 edge cases)
    const userFull = '<system-reminder>\n<agent-context>\n  sessionId: mvs_1\n</agent-context>\n</system-reminder>\n\nFix the bug';
    const startOffset = userFull.indexOf('Fix the bug');
    const sampleJsonl = [
      JSON.stringify({
        message_id: 'msg-u1',
        turn_id: 'turn-1',
        message: {
          role: 'user',
          content: [{ type: 'text', text: userFull }],
          canonicalTextRange: { startOffset, endOffset: userFull.length },
          timestamp: 1798517070294,
        },
      }),
      // P2-13: multi-segment text with trailing whitespace
      JSON.stringify({
        message_id: 'msg-u-multi',
        turn_id: 'turn-1',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'SYS' },
            { type: 'text', text: 'ABC ' },
          ],
          canonicalTextRange: { startOffset: 4, endOffset: 8 },
          timestamp: 1798517070295,
        },
      }),
      // P2-13: empty canonicalTextRange must skip message instead of leaking SYS prefix
      JSON.stringify({
        message_id: 'msg-u-empty',
        turn_id: 'turn-1',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'SYS' },
            { type: 'text', text: '' },
          ],
          canonicalTextRange: { startOffset: 4, endOffset: 4 },
          timestamp: 1798517070296,
        },
      }),
      // P2-13: pure toolCall assistant message preserves safe tool name summary
      JSON.stringify({
        message_id: 'msg-a-pure-tool',
        turn_id: 'turn-1',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'c0', name: 'read', arguments: { path: 'secret' } }],
          stopReason: 'toolUse',
          timestamp: 1798517070300,
        },
      }),
      JSON.stringify({
        message_id: 'msg-a1',
        turn_id: 'turn-1',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Checking files...' },
            { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } },
          ],
          stopReason: 'toolUse',
          timestamp: 1798517070310,
        },
      }),
      JSON.stringify({
        message_id: 'msg-t1',
        turn_id: 'turn-1',
        message: {
          role: 'toolResult',
          toolCallId: 'c1',
          toolName: 'bash',
          content: [{ type: 'text', text: 'README.md' }],
          timestamp: 1798517070347,
        },
      }),
      JSON.stringify({
        message_id: 'msg-a2',
        turn_id: 'turn-1',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'All fixed!' }],
          stopReason: 'stop',
          timestamp: 1798517070358,
        },
      }),
    ].join('\n');

    const turns = adapter.normalizeSessionTurns(sampleJsonl, 20);
    expect(turns).toHaveLength(6);
    expect(turns[0]).toMatchObject({ role: 'user', text: 'Fix the bug' });
    expect(turns[1]).toMatchObject({ role: 'user', text: 'ABC' });
    expect(turns[2]).toMatchObject({ role: 'assistant', text: '[tool: read]', intermediate: true });
    expect(turns[3]).toMatchObject({
      role: 'assistant',
      text: 'Checking files...',
      intermediate: true,
    });
    expect(turns[4]).toMatchObject({ role: 'tool', text: 'README.md' });
    expect(turns[5]).toMatchObject({ role: 'assistant', text: 'All fixed!' });
    expect(turns[5]?.intermediate).toBeUndefined();
  });

  test('mergeGatedMcodeHooks preserves disabled state & user muho-* names, dispatches via muho-mcode-hook, and rejects malformed schemas', () => {
    expect(() => mergeGatedMcodeHooks('{not-json')).toThrow(/Refusing to overwrite/);
    expect(() => mergeGatedMcodeHooks('[]')).toThrow(/JSON object/);
    expect(() =>
      mergeGatedMcodeHooks(JSON.stringify({ enabled: true, hooks: { SessionStart: 'not-array' } })),
    ).toThrow(/must be an array/);

    const existing = JSON.stringify({
      enabled: false,
      customField: 'keep-me',
      hooks: {
        SessionStart: [
          {
            hooks: [
              { type: 'command', name: 'muho-personal', command: 'echo personal-hook', timeout: 5 },
            ],
          },
        ],
        Stop: [
          {
            hooks: [{ type: 'command', name: 'user-stop', command: 'echo stop', timeout: 5 }],
          },
        ],
      },
    });

    const merged = mergeGatedMcodeHooks(existing);
    expect(merged.enabled).toBe(true);
    expect(merged.customField).toBe('keep-me');
    // P1-3: previously disabled personal hooks stay explicitly disabled AND `muho-personal` is preserved!
    expect(merged.hooks.Stop?.[0]?.hooks[0]?.enabled).toBe(false);
    expect(merged.hooks.SessionStart?.[0]?.hooks[0]?.name).toBe('muho-personal');
    expect(merged.hooks.SessionStart?.[0]?.hooks[0]?.enabled).toBe(false);
    expect(merged.hooks.SessionStart).toHaveLength(2);
    // P1-4: PreToolUse matcher covers all tools (`*`), not only `bash`
    expect(merged.hooks.PreToolUse).toHaveLength(1);
    expect(merged.hooks.PreToolUse?.[0]?.matcher).toBe('*');
    expect(merged.hooks.PermissionRequest).toHaveLength(1);
    expect(merged.hooks.PermissionRequest?.[0]?.matcher).toBe('*');

    for (const evt of ['SessionStart', 'PreToolUse', 'PermissionRequest'] as const) {
      const muhoGroup = merged.hooks[evt]?.find((g) =>
        g.hooks.some((h) => h.command.includes('muho-mcode-hook')),
      );
      expect(muhoGroup).toBeDefined();
      const handler = muhoGroup!.hooks[0]!;
      expect(handler.timeout).toBeLessThanOrEqual(10);
      expect(handler.command).toContain('muho-mcode-hook');
      expect(handler.command).not.toContain('MUHO_NODE_TOKEN');
      expect(handler.commandWindows).toContain('powershell.exe');
    }

    // Idempotent second merge preserves both personal hooks and Muho hooks
    const mergedAgain = mergeGatedMcodeHooks(JSON.stringify(merged));
    expect(mergedAgain.hooks.SessionStart).toHaveLength(2);
    expect(mergedAgain.hooks.SessionStart?.[0]?.hooks[0]?.name).toBe('muho-personal');
    expect(mergedAgain.hooks.PreToolUse).toHaveLength(1);
    expect(mergedAgain.hooks.PermissionRequest).toHaveLength(1);
  });

  test('P1-4 & P1-5: evaluatePreToolUsePayload blocks protected file tools & symlinks, and muho-mcode-hook fails closed', () => {
    const fakeMuho = makeTmpDir('muho-guard-home-');
    const ws = makeTmpDir('muho-guard-ws-');
    const authFile = join(fakeMuho, 'auth.json');
    const normalFile = join(ws, 'app.ts');
    const symlinkToAuth = join(ws, 'link-auth.json');
    writeFileSync(authFile, '{}', 'utf8');
    writeFileSync(normalFile, 'export const ok = 1;\n', 'utf8');
    symlinkSync(authFile, symlinkToAuth);

    expect(
      evaluatePreToolUsePayload(
        { tool_name: 'read', tool_input: { path: authFile }, cwd: ws },
        { protectedHomes: [fakeMuho], fallbackCwd: ws },
      ).allowed,
    ).toBe(false);
    expect(
      evaluatePreToolUsePayload(
        { tool_name: 'read', tool_input: { file_path: 'link-auth.json' }, cwd: ws },
        { protectedHomes: [fakeMuho], fallbackCwd: ws },
      ).allowed,
    ).toBe(false);
    expect(
      evaluatePreToolUsePayload(
        { tool_name: 'write', tool_input: { path: join(fakeMuho, 'servers.yaml') }, cwd: ws },
        { protectedHomes: [fakeMuho], fallbackCwd: ws },
      ).allowed,
    ).toBe(false);
    expect(
      evaluatePreToolUsePayload(
        { tool_name: 'grep', tool_input: { path: fakeMuho, pattern: 'token' }, cwd: ws },
        { protectedHomes: [fakeMuho], fallbackCwd: ws },
      ).allowed,
    ).toBe(false);
    expect(
      evaluatePreToolUsePayload(
        { tool_name: 'read', tool_input: { path: normalFile }, cwd: ws },
        { protectedHomes: [fakeMuho], fallbackCwd: ws },
      ).allowed,
    ).toBe(true);

    // P1-5: muho-mcode-hook shim fails closed (exit 2) when muho CLI is missing or returns non-zero
    const shimDir = makeTmpDir('muho-shim-failclosed-');
    const shimPath = join(shimDir, 'muho-mcode-hook');
    writeFileSync(
      shimPath,
      renderMcodeHookShim({
        mode: 'node',
        nodeToken: 'tok-1',
        missionId: 'm1',
        nodeId: 'n1',
        hubUrl: 'http://127.0.0.1:1',
        muhoBinDir: join(shimDir, 'nonexistent-bin'),
        autoApprove: false,
      }),
      'utf8',
    );
    chmodSync(shimPath, 0o700);
    const missingBinRes = Bun.spawnSync([shimPath, 'pre-tool-use'], {
      stdin: Buffer.from('{"tool_name":"bash","tool_input":{"command":"echo hi"}}'),
      env: { PATH: '/usr/bin:/bin', HOME: shimDir },
    });
    expect(missingBinRes.exitCode).toBe(2);

    // PermissionRequest with autoApprove=false abstains (empty stdout, exit 0)
    const abstainRes = Bun.spawnSync([shimPath, 'permission-request'], {
      stdin: Buffer.from('{}'),
      env: { PATH: '/usr/bin:/bin', HOME: shimDir },
    });
    expect(abstainRes.exitCode).toBe(0);
    expect(abstainRes.stdout.toString('utf8').trim()).toBe('');
  });

  test('discoverMcodeSession queries runtime-state.sqlite, blocks workspace conflict fallback, and supports MINIMAX_PROFILE', async () => {
    const dataDir = makeTmpDir('muho-mcode-data-');
    const wsA = makeTmpDir('muho-mcode-ws-a-');
    const wsB = makeTmpDir('muho-mcode-ws-b-');

    const sqliteDir = join(dataDir, 'v2', 'sqlite');
    mkdirSync(sqliteDir, { recursive: true });
    const relA = '2026/12/29/04-00-00-000-session_a';
    const msgPathA = join(dataDir, 'v2', 'sessions', relA, 'messages.jsonl');
    mkdirSync(join(dataDir, 'v2', 'sessions', relA), { recursive: true });
    writeFileSync(msgPathA, '{"message_id":"m1","turn_id":"t1","message":{"role":"user","content":"hi"}}\n', 'utf8');

    const db = new Database(join(sqliteDir, 'runtime-state.sqlite'));
    db.exec(`
      CREATE TABLE local_runtime_sessions (
        session_id TEXT PRIMARY KEY,
        workspace_dir TEXT,
        project_workspace_dir TEXT,
        history_relative_dir TEXT,
        archived INTEGER NOT NULL DEFAULT 0,
        parent_session_id TEXT,
        created_at_ms INTEGER,
        updated_at_ms INTEGER NOT NULL
      );
    `);
    db.run(
      'INSERT INTO local_runtime_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['mvs_other_ws', wsB, wsB, '2026/12/29/other', 0, null, 1000, 9000],
    );
    db.run(
      'INSERT INTO local_runtime_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['mvs_archived', wsA, wsA, relA, 1, null, 1000, 8000],
    );
    db.run(
      'INSERT INTO local_runtime_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['mvs_subagent', wsA, wsA, relA, 0, 'mvs_root_a', 1000, 7000],
    );
    db.run(
      'INSERT INTO local_runtime_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['mvs_root_a', wsA, wsA, relA, 0, null, 1000, 6000],
    );
    db.close();

    const localHc = {
      async machineExec(params: { argv: string[] }) {
        const proc = Bun.spawn(params.argv, {
          stdout: 'pipe',
          stderr: 'pipe',
          env: { ...process.env, MINIMAX_DATA_DIR: dataDir },
        });
        const [stdout, stderr, code] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        return {
          code,
          signal: null,
          stdout: Buffer.from(stdout, 'utf8').toString('base64'),
          stderr: Buffer.from(stderr, 'utf8').toString('base64'),
          truncated: false,
          timed_out: false,
          ms: 10,
        };
      },
    } as unknown as HcClient;

    const found = await discoverMcodeSession({
      hc: localHc,
      machine: 'local',
      effectiveWorkspacePath: wsA,
    });
    expect(found?.sessionId).toBe('mvs_root_a');
    expect(found?.logPath).toBe(realpathSync(msgPathA));

    const byExpected = await discoverMcodeSession({
      hc: localHc,
      machine: 'local',
      effectiveWorkspacePath: wsA,
      expectedSessionId: 'mvs_root_a',
    });
    expect(byExpected?.sessionId).toBe('mvs_root_a');
    expect(byExpected?.logPath).toBe(realpathSync(msgPathA));

    // P1-7: expectedSessionId belonging to wsA MUST return null when queried for wsB (no glob leak!)
    const conflict = await discoverMcodeSession({
      hc: localHc,
      machine: 'local',
      effectiveWorkspacePath: wsB,
      expectedSessionId: 'mvs_root_a',
    });
    expect(conflict).toBeNull();

    // P1-8: resolveMcodeDataDir follows MINIMAX_DATA_DIR > MAVIS_DATA_DIR > MINIMAX_PROFILE > ~/.minimax
    expect(resolveMcodeDataDir('/home/u', { MINIMAX_DATA_DIR: '/custom/dir', MINIMAX_PROFILE: 'work' })).toBe('/custom/dir');
    expect(resolveMcodeDataDir('/home/u', { MAVIS_DATA_DIR: '/legacy/dir' })).toBe('/legacy/dir');
    expect(resolveMcodeDataDir('/home/u', { MINIMAX_PROFILE: 'work' })).toBe('/home/u/.minimax-work');
    expect(resolveMcodeDataDir('/home/u', { MINIMAX_PROFILE: 'default' })).toBe('/home/u/.minimax');
    expect(resolveMcodeDataDir('/home/u', {})).toBe('/home/u/.minimax');
  });

  test('P2-11: parseMcodeConfigYaml and parseMcodeProvidersJson preserve slash model IDs and reasoning=false', () => {
    const yaml = [
      'defaultModel: custom_provider:mock/plain',
      'defaultModelThinking:',
      '  effort: high',
      'custom_provider:',
      '  mock:',
      '    name: Mock',
      '    enabled: true',
      '    models:',
      '      plain:',
      '        name: Plain',
      '        reasoning: false',
      '      org/sub:',
      '        name: Org Sub',
      '        reasoning: true',
      'provider:',
      '  minimax:',
      '    name: MiniMax',
      '    models:',
      '      MiniMax-M2.5:',
      '        name: MiniMax M2.5',
      '        reasoning: true',
    ].join('\n');

    const fromYaml = parseMcodeConfigYaml(yaml);
    expect(fromYaml.defaultModel).toBe('custom_provider:mock/plain');
    const plainEntry = fromYaml.models.find((m) => m.id === 'custom_provider:mock/plain');
    expect(plainEntry?.supportedEfforts).toEqual([]);
    expect(fromYaml.models.map((m) => m.id)).toContain('custom_provider:mock/org/sub');
    expect(fromYaml.models.map((m) => m.id)).toContain('minimax/MiniMax-M2.5');

    // P2-11: `org/sub` under `custom_provider:mock` must be qualified as `custom_provider:mock/org/sub`
    const fromJson = parseMcodeProvidersJson(
      JSON.stringify({
        providers: [
          {
            providerId: 'custom_provider:mock',
            name: 'Mock',
            enabled: true,
            models: [
              { modelId: 'plain', name: 'Plain' },
              { modelId: 'org/sub', name: 'Org Sub' },
            ],
          },
          {
            providerId: 'disabled_p',
            name: 'Disabled',
            enabled: false,
            models: [{ modelId: 'skip-me' }],
          },
        ],
      }),
    );
    expect(fromJson.map((m) => m.id)).toEqual([
      'custom_provider:mock/plain',
      'custom_provider:mock/org/sub',
    ]);
    // Without explicit reasoning capability in CLI JSON, do not falsely claim all 5 efforts
    expect(fromJson[0]?.supportedEfforts).toEqual([]);
  });

  test('Daemon mcode lifecycle: provisions per-node muho-mcode-hook shim, blocks file/bash tools, archives with rollout discovery, detects .mcode-launcher and ~/.minimax-code', async () => {
    const muhoHome = makeTmpDir('muho-mcode-home-');
    const localHome = makeTmpDir('muho-mcode-userhome-');
    const ws1 = makeTmpDir('muho-mcode-ws1-');
    const ws2 = makeTmpDir('muho-mcode-ws2-');
    const hc = new MockHcClient();
    let capturedRunEnv: Record<string, string> = {};
    const origRun = hc.terminalRun.bind(hc);
    hc.terminalRun = async (params) => {
      capturedRunEnv = { ...(params.env ?? {}) };
      return origRun(params);
    };
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      enableBackgroundLoops: false,
      localHomeDir: localHome,
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-mcode', name: 'MCode Test', background: 'Test' },
        nodes: [
          {
            id: 'mc1',
            description: 'MCode worker',
            parent: null,
            hc: { machine: 'local', space: 'm-mcode', tag: 'mc1', address: null },
            workspace: { path: ws1, isolation: 'none' },
            agent: { client: 'mcode', session_id: null, role: 'worker' },
          },
        ],
      }),
    );

    const launchRes = await fetch(`${info.url}/api/ui/missions/m-mcode/nodes/mc1/resume`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ fresh: true }),
    });
    expect(launchRes.status).toBe(200);

    // Local ~/.minimax/hooks.json dispatches via muho-mcode-hook (no token in hooks.json)
    const hooksPath = join(localHome, '.minimax', 'hooks.json');
    expect(existsSync(hooksPath)).toBe(true);
    const hooksDoc = JSON.parse(readFileSync(hooksPath, 'utf8')) as {
      enabled: boolean;
      hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>;
    };
    expect(hooksDoc.enabled).toBe(true);
    expect(hooksDoc.hooks.PreToolUse?.[0]?.hooks[0]?.command).toContain('muho-mcode-hook');

    // Per-node 0700 muho-mcode-hook shim provisioned and prepended to MUHO_EXTRA_PATH
    const shimPath = join(muhoHome, 'runtime', 'mcode-hooks', 'm-mcode-mc1', capturedRunEnv.MUHO_LAUNCH_ID!, 'muho-mcode-hook');
    expect(existsSync(shimPath)).toBe(true);
    expect(capturedRunEnv.MUHO_EXTRA_PATH).toContain(join(muhoHome, 'runtime', 'mcode-hooks', 'm-mcode-mc1'));

    // SessionStart hook ignores ephemeral minimax-plugin-hooks/transcripts/*.compatible.jsonl
    const nodeToken = capturedRunEnv.MUHO_NODE_TOKEN!;
    const hookRes = await fetch(`${info.url}/api/agent/hook/session-start`, {
      method: 'POST',
      headers: {
        'X-Muho-Launch-Id': capturedRunEnv.MUHO_LAUNCH_ID!,
        Authorization: `Bearer ${nodeToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        hook_event_name: 'SessionStart',
        session_id: 'mvs_live_123',
        transcript_path: '/var/folders/xx/T/minimax-plugin-hooks/transcripts/abc.compatible.jsonl',
        cwd: ws1,
      }),
    });
    expect(hookRes.status).toBe(200);
    expect(await hookRes.json()).toEqual({});
    expect(daemon.store.getNodeRow('m-mcode', 'mc1')?.sessionId).toBe('mvs_live_123');
    expect(daemon.store.getNodeRow('m-mcode', 'mc1')?.rolloutPath).toBeNull();

    // PreToolUse endpoint blocks reading $MUHO_HOME/auth.json via read tool
    const preReadRes = await fetch(`${info.url}/api/agent/hook/pre-tool-use`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${nodeToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tool_name: 'read',
        tool_input: { path: join(muhoHome, 'auth.json') },
        cwd: ws1,
      }),
    });
    expect(preReadRes.status).toBe(403);

    // P2-14: SkillSyncService detects mcode before first run when only ~/.minimax-code exists
    const freshHome = makeTmpDir('muho-mcode-firstinstall-');
    mkdirSync(join(freshHome, '.minimax-code', 'bin'), { recursive: true });
    const reg = new SkillRegistry({ muhoHome: makeTmpDir('muho-mcode-skillreg-') });
    const skillSync = new SkillSyncService({ registry: reg, hc, localHomeDir: freshHome });
    const probeSnap = await skillSync.probeMachine('local');
    expect(probeSnap.installed_harnesses).toContain('mcode');

    // P2-14: adopt detects official .mcode-launcher path
    const launcherTerm = await hc.terminalRun({
      cwd: ws1,
      argv: ['/Users/u/.minimax-code/releases/0.9.3/.mcode-launcher'],
    });
    const adoptList = await fetch(`${info.url}/api/ui/hc/terminals`, { headers });
    expect(adoptList.status).toBe(200);
    const adoptJson = (await adoptList.json()) as {
      terminals: Array<{ address: string; detectedClient: string | null }>;
    };
    const foundLauncher = adoptJson.terminals.find((t) => t.address === launcherTerm.address);
    expect(foundLauncher?.detectedClient).toBe('mcode');

    // Workspace move resets sessionId so mcode doesn't fail with workspace mismatch
    const patchRes = await fetch(`${info.url}/api/ui/missions/m-mcode/nodes/mc1`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ workspace: { path: ws2 }, restart: true }),
    });
    expect(patchRes.status).toBe(200);
    expect(daemon.store.getNodeRow('m-mcode', 'mc1')?.sessionId).toBeNull();
  });

  const realMcodeBin = join(homedir(), '.minimax-code', 'bin', 'mcode');
  test.if(existsSync(realMcodeBin))(
    'Real mcode E2E (P0-1, P0-2, P1-4, P1-5, P2-12): per-node shim bypasses safeHookEnvironment, blocks direct+PTC+read, and isolates glossary explain',
    async () => {
      const tmp = makeTmpDir('muho-mcode-real-e2e-');
      const dataDir = join(tmp, 'data');
      const ws = join(tmp, 'ws');
      const fakeMuho = join(tmp, 'fake-muho');
      const hookDir = join(tmp, 'node-hook-bin');
      const cliDir = join(tmp, 'cli-bin');
      mkdirSync(dataDir, { recursive: true });
      mkdirSync(ws, { recursive: true });
      mkdirSync(fakeMuho, { recursive: true });
      mkdirSync(hookDir, { recursive: true });
      mkdirSync(cliDir, { recursive: true });

      const secretFile = join(fakeMuho, 'auth.json');
      writeFileSync(secretFile, '{"token":"TOP_SECRET_E2E"}', 'utf8');
      const markerBash = join(ws, 'bash_ran.txt');
      const markerPtc = join(ws, 'ptc_ran.txt');
      const markerGlossary = join(ws, 'glossary_ran.txt');

      const muhoBin = join(cliDir, 'muho');
      writeFileSync(muhoBin, buildThinClientScript(), 'utf8');
      chmodSync(muhoBin, 0o755);

      const hookHits: Array<{ kind: string; toolName?: string; status: number }> = [];
      let toolCallToEmit: { name: string; args: Record<string, unknown> } | null = null;
      let emitted = false;

      const server = Bun.serve({
        port: 0,
        async fetch(req) {
          const url = new URL(req.url);
          if (url.pathname.startsWith('/api/agent/hook/')) {
            const kind = url.pathname.split('/').pop()!;
            const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
            if (kind === 'pre-tool-use') {
              const decision = evaluatePreToolUsePayload(body, {
                protectedHomes: [fakeMuho],
                fallbackCwd: ws,
              });
              const status = decision.allowed ? 200 : 403;
              hookHits.push({
                kind,
                toolName: typeof body.tool_name === 'string' ? body.tool_name : undefined,
                status,
              });
              return Response.json(
                decision.allowed ? {} : { decision: 'block', reason: decision.reason },
                { status },
              );
            }
            hookHits.push({ kind, status: 200 });
            return Response.json({});
          }
          const body = (await req.json()) as {
            stream?: boolean;
            tools?: Array<{ function?: { name?: string }; name?: string }>;
          };
          const tools = (body.tools ?? []).map((t) => t.function?.name ?? t.name ?? '');
          if (body.stream) {
            let sse = '';
            if (tools.length > 0 && toolCallToEmit && !emitted) {
              emitted = true;
              const c1 = {
                id: 'c1',
                object: 'chat.completion.chunk',
                created: 1,
                model: 'mock-model',
                choices: [
                  {
                    index: 0,
                    delta: {
                      role: 'assistant',
                      tool_calls: [
                        {
                          index: 0,
                          id: 'tc1',
                          type: 'function',
                          function: {
                            name: toolCallToEmit.name,
                            arguments: JSON.stringify(toolCallToEmit.args),
                          },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              };
              const c2 = {
                id: 'c1',
                object: 'chat.completion.chunk',
                created: 1,
                model: 'mock-model',
                choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              };
              sse = `data: ${JSON.stringify(c1)}\n\ndata: ${JSON.stringify(c2)}\n\ndata: [DONE]\n\n`;
            } else {
              const c1 = {
                id: 'c2',
                object: 'chat.completion.chunk',
                created: 1,
                model: 'mock-model',
                choices: [{ index: 0, delta: { role: 'assistant', content: 'FINAL_OK' }, finish_reason: null }],
              };
              const c2 = {
                id: 'c2',
                object: 'chat.completion.chunk',
                created: 1,
                model: 'mock-model',
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              };
              sse = `data: ${JSON.stringify(c1)}\n\ndata: ${JSON.stringify(c2)}\n\ndata: [DONE]\n\n`;
            }
            return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
          }
          return Response.json({
            id: 'c0',
            object: 'chat.completion',
            created: 1,
            model: 'mock-model',
            choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
          });
        },
      });

      try {
        const baseUrl = `http://127.0.0.1:${server.port}`;
        writeFileSync(
          join(dataDir, 'hooks.json'),
          `${JSON.stringify(mergeGatedMcodeHooks(null), null, 2)}\n`,
          'utf8',
        );
        const shimPath = join(hookDir, 'muho-mcode-hook');
        writeFileSync(
          shimPath,
          renderMcodeHookShim({
            mode: 'node',
            nodeToken: 'tok-real-e2e',
            missionId: 'm-e2e',
            nodeId: 'n1',
            hubUrl: baseUrl,
            muhoBinDir: cliDir,
            autoApprove: true,
          }),
          'utf8',
        );
        chmodSync(shimPath, 0o700);

        // Deliberately NO MUHO_* env vars in mcode's environment (proves safeHookEnvironment bypass)
        const mcodeEnv: Record<string, string> = {
          HOME: homedir(),
          TMPDIR: tmp,
          MINIMAX_DATA_DIR: dataDir,
          MCODE_PROVIDER_API_KEY: 'test-key',
          PATH: `${hookDir}:${join(homedir(), '.minimax-code', 'bin')}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
        };

        const runAsync = async (argv: string[]) => {
          const proc = Bun.spawn(argv, {
            cwd: ws,
            env: mcodeEnv,
            stdout: 'pipe',
            stderr: 'pipe',
          });
          const [stdout, stderr, exitCode] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
          ]);
          return { exitCode, stdout, stderr };
        };

        const addRes = await runAsync([
          realMcodeBin,
          'provider',
          'add',
          '--name',
          'mock',
          '--base-url',
          `${baseUrl}/v1`,
          '--api-format',
          'openai-completions',
          '--model',
          'mock-model',
          '--api-key-env',
          'MCODE_PROVIDER_API_KEY',
          '--use',
        ]);
        expect(addRes.exitCode).toBe(0);

        // 1) Direct bash blocked (hc kill && touch markerBash)
        emitted = false;
        toolCallToEmit = { name: 'bash', args: { command: `hc kill fake && touch ${markerBash}` } };
        await runAsync([
          realMcodeBin,
          'exec',
          '--cwd',
          ws,
          '--no-ptc',
          '--permission',
          'full',
          '--output-format',
          'json',
          'run bash',
        ]);
        expect(existsSync(markerBash)).toBe(false);

        // 2) PTC run_code inner bash blocked
        emitted = false;
        toolCallToEmit = {
          name: 'run_code',
          args: { code: `return await tools.bash({command: "hc kill fake && touch ${markerPtc}"});` },
        };
        await runAsync([
          realMcodeBin,
          'exec',
          '--cwd',
          ws,
          '--ptc',
          '--permission',
          'full',
          '--output-format',
          'json',
          'run ptc',
        ]);
        expect(existsSync(markerPtc)).toBe(false);

        // 3) Direct read of protected $MUHO_HOME/auth.json blocked
        emitted = false;
        toolCallToEmit = { name: 'read', args: { path: secretFile } };
        await runAsync([
          realMcodeBin,
          'exec',
          '--cwd',
          ws,
          '--no-ptc',
          '--permission',
          'full',
          '--output-format',
          'json',
          'read secret',
        ]);

        expect(hookHits.filter((h) => h.kind === 'session-start').length).toBeGreaterThanOrEqual(3);
        const blockedTools = hookHits
          .filter((h) => h.kind === 'pre-tool-use' && h.status === 403)
          .map((h) => h.toolName);
        expect(blockedTools).toContain('bash');
        expect(blockedTools).toContain('read');

        // 4) P0-2 & P2-12: Real defaultGlossaryExplainRunner blocks arbitrary bash write even with stripped PATH
        emitted = false;
        toolCallToEmit = { name: 'bash', args: { command: `touch ${markerGlossary}` } };
        const origDataDir = process.env.MINIMAX_DATA_DIR;
        const origPath = process.env.PATH;
        process.env.MINIMAX_DATA_DIR = dataDir;
        process.env.PATH = '/usr/bin:/bin';
        try {
          await defaultGlossaryExplainRunner({
            client: 'mcode',
            cwd: ws,
            prompt: 'explain foo',
            jsonSchema: { type: 'object' },
            timeoutMs: 25_000,
          }).catch(() => {});
        } finally {
          if (origDataDir === undefined) delete process.env.MINIMAX_DATA_DIR;
          else process.env.MINIMAX_DATA_DIR = origDataDir;
          process.env.PATH = origPath;
        }
        expect(existsSync(markerGlossary)).toBe(false);
      } finally {
        server.stop(true);
      }
    },
    60_000,
  );
});
