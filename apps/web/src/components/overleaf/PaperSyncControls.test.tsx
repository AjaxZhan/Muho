import { afterEach, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage } from '../../i18n';
import PaperSyncControls from './PaperSyncControls';
import { DiffPatchView } from './DiffPatchView';
import { SyncDiffModalContent } from './SyncDiffModal';
import { SyncHistoryModalContent } from './SyncHistoryModal';
import { SyncPromptCard } from './SyncPromptBar';
import { computeLineDiff } from './lineDiff';
import {
  cancelOverleafSchedule,
  dismissOverleafPrompt,
  dispatchPaperChanged,
  fetchOverleafHistory,
  fetchOverleafSyncStatus,
  overleafBaseUrl,
  previewOverleafSync,
  publishOverleafSync,
  restoreOverleafHistory,
} from './syncApi';
import {
  clearAllConflictDrafts,
  computeConflictBaseline,
  deleteConflictDraftsForPath,
  getConflictDraft,
  setConflictDraft,
} from './syncDraftStore';
import { formatSyncTimestamp, syncTrForLocale } from './syncI18n';
import {
  canScheduleSync,
  getPromptKey,
  isDefaultSelectedFile,
  isDefaultSelectedKind,
  isDirectSyncEligible,
  isRenameNotice,
  isSchedulableSelection,
  normalizeHistoryEntries,
  normalizePublishResponse,
  normalizeSyncPreview,
  normalizeSyncStatus,
  OverleafApiError,
  reconcileFileResults,
  requiresExplicitConfirm,
  requiresMergedReview,
  type OverleafHistoryEntry,
  type OverleafSyncPreview,
  type OverleafSyncStatus,
} from './syncTypes';

const BASE_TEX = [
  '\\documentclass[11pt]{article}',
  '\\begin{document}',
  '\\section{Setup}',
  'Two sessions opened the same manuscript.',
  '\\section{Revision policy}',
  'Read the remote document again after each write.',
  '\\end{document}',
].join('\n');

const LOCAL_TEX = BASE_TEX.replace(
  'Read the remote document again after each write.',
  'After each write, compare the remote text with the local revision.',
);

const REMOTE_TEX = BASE_TEX.replace(
  'Read the remote document again after each write.',
  'Verify the remote text after every publish.',
);

const FIXTURE_STATUS_READY: OverleafSyncStatus = {
  pending: true,
  changed: 3,
  revision: 4,
  connection: 'ready',
  scheduled: false,
  lastCheck: 1767085925000,
  autoSync: true,
  intervalMinutes: 15,
};

const FIXTURE_PREVIEW_MULTI: OverleafSyncPreview = {
  revision: 'rev-8841a9c0ff12',
  files: [
    {
      path: 'main.tex',
      kind: 'conflict',
      base: BASE_TEX,
      local: LOCAL_TEX,
      remote: REMOTE_TEX,
      merged: `${LOCAL_TEX}\n% merged note`,
    },
    {
      path: 'sections/eval.tex',
      kind: 'local',
      remote: '\\section{Eval}\nOld metric.',
      local: '\\section{Eval}\nUpdated metric +3.2%.',
    },
    {
      path: 'sections/appendix.tex',
      kind: 'new',
      local: '\\section{Appendix}\nExtra ablations.',
    },
    {
      path: 'sections/intro.tex',
      kind: 'merged',
      base: 'Line A\nLine B\nLine C',
      local: 'Line A (local)\nLine B\nLine C',
      remote: 'Line A\nLine B\nLine C (remote)',
      merged: 'Line A (local)\nLine B\nLine C (remote)',
    },
    {
      path: 'figures/plot.png',
      kind: 'binary',
      reason: 'Binary PNG updated locally; remote version cannot be text-merged.',
    },
    {
      path: 'legacy/old.tex',
      kind: 'deleted',
      remote: 'Deprecated draft section.',
      reason: 'Deleted locally.',
    },
    {
      path: 'refs.bib',
      kind: 'remote',
      base: '@article{a}',
      remote: '@article{a}\n@article{b}',
    },
  ],
};

const FIXTURE_HISTORY: OverleafHistoryEntry[] = [
  {
    id: 'hist-2',
    source: 'ol-maintainer 修订 main.tex',
    at: 1767085930000,
    files: [
      { path: 'main.tex', before: BASE_TEX, after: LOCAL_TEX },
      { path: 'sections/eval.tex', before: 'Old metric.', after: 'Updated metric +3.2%.' },
    ],
  },
  {
    id: 'hist-1',
    source: '首次拉取 main.tex',
    at: 1767085800000,
    files: [{ path: 'main.tex', before: '', after: BASE_TEX }],
  },
];

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  setLanguage('system');
  clearAllConflictDrafts();
});

describe('lineDiff', () => {
  test('computes identical, added, removed, and collapsed context hunks', () => {
    expect(computeLineDiff('same\nline', 'same\nline')).toEqual({
      rows: [],
      added: 0,
      removed: 0,
      identical: true,
    });

    const before = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n');
    const after = before.replace('line 6', 'line 6 edited');
    const diff = computeLineDiff(before, after, 2);

    expect(diff.identical).toBe(false);
    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(1);
    expect(diff.rows.some((r) => r.type === 'ellipsis')).toBe(true);
    expect(diff.rows.some((r) => r.type === 'del' && r.text === 'line 6')).toBe(true);
    expect(diff.rows.some((r) => r.type === 'add' && r.text === 'line 6 edited')).toBe(true);
  });

  test('handles empty to new file and large fallback safely without throwing', () => {
    const added = computeLineDiff('', 'a\nb\nc\n');
    expect(added.added).toBe(3);
    expect(added.removed).toBe(0);

    const hugeBefore = Array.from({ length: 800 }, (_, i) => `old-${i}`).join('\n');
    const hugeAfter = Array.from({ length: 800 }, (_, i) => `new-${i}`).join('\n');
    const huge = computeLineDiff(hugeBefore, hugeAfter);
    expect(huge.truncated).toBe(true);
    expect(huge.added).toBe(800);
    expect(huge.removed).toBe(800);
  });
});

describe('syncTypes, policy helpers & receipt reconciliation', () => {
  test('normalizers defend against null, malformed payloads, revision, and unknown kinds', () => {
    expect(normalizeSyncStatus(null)).toEqual({
      pending: false,
      changed: 0,
      connection: 'unknown',
      scheduled: false,
      autoSync: false,
      intervalMinutes: 0,
    });

    expect(
      normalizeSyncStatus({
        pending: 1,
        changed: -5,
        revision: 12,
        connection: 'future_state',
        scheduled: true,
        lastCheck: 12345,
        autoSync: true,
        intervalMinutes: 30,
      }),
    ).toEqual({
      pending: true,
      changed: 0,
      revision: 12,
      connection: 'unknown',
      scheduled: true,
      lastCheck: 12345,
      autoSync: true,
      intervalMinutes: 30,
    });

    expect(normalizeSyncPreview(null)).toEqual({ revision: '', files: [] });
    // Unknown file kind must stay 'unknown', never silently coerced into 'local'.
    expect(
      normalizeSyncPreview({
        revision: 'r1',
        files: [null, { path: '' }, { path: 'a.tex', kind: 'future_kind', local: 'x' }],
      }),
    ).toEqual({
      revision: 'r1',
      files: [{ path: 'a.tex', kind: 'unknown', local: 'x' }],
    });

    expect(normalizePublishResponse(null)).toEqual({ results: [] });
    expect(normalizeHistoryEntries(null)).toEqual([]);
  });

  test('policy helpers enforce explicit review, safe auto-selection, and schedule scope', () => {
    expect(canScheduleSync({ autoSync: true, intervalMinutes: 15 })).toBe(true);
    expect(canScheduleSync({ autoSync: false, intervalMinutes: 15 })).toBe(false);
    expect(canScheduleSync({ autoSync: true, intervalMinutes: 0 })).toBe(false);

    expect(requiresExplicitConfirm('binary')).toBe(true);
    expect(requiresExplicitConfirm('deleted')).toBe(true);
    expect(requiresExplicitConfirm('unknown')).toBe(true);
    expect(requiresExplicitConfirm('local')).toBe(false);
    expect(requiresExplicitConfirm('conflict')).toBe(false);
    expect(
      requiresExplicitConfirm({
        kind: 'local',
        reason: 'Remote document renamed from old.tex. Review both paths.',
      }),
    ).toBe(true);
    expect(isRenameNotice({ reason: 'Remote document renamed to new.tex.' })).toBe(true);
    expect(isRenameNotice({ reason: '本地改名文件' })).toBe(true);
    expect(isRenameNotice({ reason: 'Normal text change' })).toBe(false);

    expect(requiresMergedReview('merged')).toBe(true);
    expect(requiresMergedReview('local')).toBe(false);

    // Only safe text local/new without rename notices are default-selected
    expect(isDefaultSelectedKind('local')).toBe(true);
    expect(isDefaultSelectedKind('new')).toBe(true);
    expect(isDefaultSelectedKind('merged')).toBe(false);
    expect(isDefaultSelectedKind('conflict')).toBe(false);
    expect(isDefaultSelectedKind('binary')).toBe(false);
    expect(isDefaultSelectedKind('deleted')).toBe(false);
    expect(isDefaultSelectedKind('remote')).toBe(false);
    expect(isDefaultSelectedKind('unknown')).toBe(false);

    expect(isDefaultSelectedFile({ kind: 'local' })).toBe(true);
    expect(
      isDefaultSelectedFile({ kind: 'local', reason: 'Remote document renamed from a.tex' }),
    ).toBe(false);

    // Direct push without diff review is disabled
    expect(isDirectSyncEligible([{ path: 'main.tex', kind: 'local', local: 'a' }])).toBe(false);
    expect(isDirectSyncEligible([{ path: 'main.tex', kind: 'unknown' }])).toBe(false);
    expect(isDirectSyncEligible([])).toBe(false);

    // Scheduled sync only permits local/new/merged without renames
    expect(isSchedulableSelection([{ kind: 'local' }, { kind: 'new' }, { kind: 'merged' }])).toBe(
      true,
    );
    expect(isSchedulableSelection([{ kind: 'local' }, { kind: 'conflict' }])).toBe(false);
    expect(isSchedulableSelection([{ kind: 'local' }, { kind: 'binary' }])).toBe(false);
    expect(isSchedulableSelection([{ kind: 'local' }, { kind: 'deleted' }])).toBe(false);
    expect(isSchedulableSelection([{ kind: 'local' }, { kind: 'remote' }])).toBe(false);
    expect(isSchedulableSelection([{ kind: 'local' }, { kind: 'unknown' }])).toBe(false);
    expect(
      isSchedulableSelection([{ kind: 'local', reason: 'Remote document renamed from x.tex' }]),
    ).toBe(false);
    expect(isSchedulableSelection([])).toBe(false);
  });

  test('getPromptKey deduplicates by revision and falls back to changed count', () => {
    expect(getPromptKey({ revision: 1, changed: 1 })).toBe('rev:1');
    expect(getPromptKey({ revision: 2, changed: 1 })).toBe('rev:2');
    expect(getPromptKey({ changed: 1 })).toBe('changed:1');
    expect(getPromptKey({ changed: 3 })).toBe('changed:3');
  });

  test('reconcileFileResults verifies every requested path and flags empty/missing receipts as unverified', () => {
    const emptyRes = reconcileFileResults(
      ['main.tex', 'extra.tex'],
      { results: [] },
      'Receipt missing',
    );
    expect(emptyRes.allVerifiedOk).toBe(false);
    expect(emptyRes.okCount).toBe(0);
    expect(emptyRes.unverifiedCount).toBe(2);
    expect(emptyRes.results).toEqual([
      { path: 'main.tex', ok: false, unverified: true, error: 'Receipt missing' },
      { path: 'extra.tex', ok: false, unverified: true, error: 'Receipt missing' },
    ]);

    const partialMissing = reconcileFileResults(
      ['main.tex', 'extra.tex'],
      { results: [{ path: 'main.tex', ok: true }] },
      'Receipt missing',
    );
    expect(partialMissing.allVerifiedOk).toBe(false);
    expect(partialMissing.okCount).toBe(1);
    expect(partialMissing.unverifiedCount).toBe(1);
    expect(partialMissing.results[1]).toEqual({
      path: 'extra.tex',
      ok: false,
      unverified: true,
      error: 'Receipt missing',
    });

    const partialFailed = reconcileFileResults(
      ['main.tex', 'extra.tex'],
      {
        results: [
          { path: 'main.tex', ok: true },
          { path: 'extra.tex', ok: false, error: 'Remote changed' },
        ],
      },
      'Receipt missing',
    );
    expect(partialFailed.allVerifiedOk).toBe(false);
    expect(partialFailed.okCount).toBe(1);
    expect(partialFailed.failedCount).toBe(1);
    expect(partialFailed.unverifiedCount).toBe(0);

    const allOk = reconcileFileResults(
      ['main.tex', 'extra.tex'],
      {
        results: [
          { path: 'main.tex', ok: true },
          { path: 'extra.tex', ok: true },
        ],
      },
      'Receipt missing',
    );
    expect(allOk.allVerifiedOk).toBe(true);
    expect(allOk.okCount).toBe(2);

    // Empty requested paths + empty response must not falsely report ok
    const noPathsEmpty = reconcileFileResults([], { results: [] }, 'Receipt missing');
    expect(noPathsEmpty.allVerifiedOk).toBe(false);
    expect(noPathsEmpty.unverifiedCount).toBe(1);
  });
});

describe('syncDraftStore conflict draft persistence', () => {
  test('persists and restores drafts keyed by mission, generation, path, and baseline', () => {
    const baselineA = computeConflictBaseline({
      base: 'base',
      local: 'local',
      remote: 'remote',
    });
    const baselineB = computeConflictBaseline({
      base: 'base',
      local: 'local-updated',
      remote: 'remote',
    });
    expect(baselineA).not.toBe(baselineB);

    setConflictDraft(
      { missionId: 'm1', generation: 'g1', path: 'paper.tex', baseline: baselineA },
      { text: 'DRAFT merged text', resolved: true },
    );

    expect(
      getConflictDraft({
        missionId: 'm1',
        generation: 'g1',
        path: 'paper.tex',
        baseline: baselineA,
      }),
    ).toMatchObject({ text: 'DRAFT merged text', resolved: true });

    // Isolated by mission, generation, path, and baseline
    expect(
      getConflictDraft({
        missionId: 'm2',
        generation: 'g1',
        path: 'paper.tex',
        baseline: baselineA,
      }),
    ).toBeUndefined();
    expect(
      getConflictDraft({
        missionId: 'm1',
        generation: 'g2',
        path: 'paper.tex',
        baseline: baselineA,
      }),
    ).toBeUndefined();
    expect(
      getConflictDraft({
        missionId: 'm1',
        generation: 'g1',
        path: 'paper.tex',
        baseline: baselineB,
      }),
    ).toBeUndefined();

    deleteConflictDraftsForPath('m1', 'g1', 'paper.tex');
    expect(
      getConflictDraft({
        missionId: 'm1',
        generation: 'g1',
        path: 'paper.tex',
        baseline: baselineA,
      }),
    ).toBeUndefined();
  });
});

describe('syncApi contract & error parsing', () => {
  test('sends dismiss revision, omits resolutions on schedule:true, and parses restore results', async () => {
    const calls: Array<{
      url: string;
      method: string;
      credentials?: RequestCredentials;
      body?: string;
    }> = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        credentials: init?.credentials,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });

      if (url.includes('/sync/status')) {
        return new Response(JSON.stringify(FIXTURE_STATUS_READY), { status: 200 });
      }
      if (url.includes('/sync/dismiss')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes('/sync/preview')) {
        return new Response(JSON.stringify(FIXTURE_PREVIEW_MULTI), { status: 200 });
      }
      if (url.includes('/sync/publish')) {
        return new Response(
          JSON.stringify({ results: [{ path: 'main.tex', ok: true }], scheduled: false }),
          { status: 200 },
        );
      }
      if (url.includes('/sync/cancel')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes('/sync/history')) {
        return new Response(JSON.stringify(FIXTURE_HISTORY), { status: 200 });
      }
      if (url.includes('/sync/restore')) {
        return new Response(
          JSON.stringify({
            results: [
              { path: 'main.tex', ok: true },
              { path: 'sections/eval.tex', ok: false, error: 'Cannot restore over a changed draft' },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ error: { kind: 'expired', message: 'Cookie expired' } }),
        { status: 401 },
      );
    }) as unknown as typeof fetch;

    expect(overleafBaseUrl('m/1')).toBe('/api/ui/missions/m%2F1/overleaf');

    const status = await fetchOverleafSyncStatus('mission-1', 'gen-7');
    expect(status.changed).toBe(3);
    expect(status.revision).toBe(4);
    expect(status.autoSync).toBe(true);

    await dismissOverleafPrompt('mission-1', 'gen-7', 4);
    const preview = await previewOverleafSync('mission-1', 'gen-7');
    expect(preview.revision).toBe('rev-8841a9c0ff12');
    expect(preview.files).toHaveLength(7);

    // Immediate publish includes resolutions
    const pub = await publishOverleafSync('mission-1', {
      generation: 'gen-7',
      revision: 'rev-8841a9c0ff12',
      files: ['main.tex'],
      resolutions: { 'main.tex': LOCAL_TEX },
      schedule: false,
    });
    expect(pub.results[0]?.ok).toBe(true);

    // Scheduled publish MUST NOT include resolutions even if passed
    await publishOverleafSync('mission-1', {
      generation: 'gen-7',
      revision: 'rev-8841a9c0ff12',
      files: ['sections/eval.tex'],
      resolutions: { 'sections/eval.tex': 'should-not-be-sent' },
      schedule: true,
    });

    await cancelOverleafSchedule('mission-1', 'gen-7');
    const hist = await fetchOverleafHistory('mission-1', 'gen-7');
    expect(hist).toHaveLength(2);
    const restoreRes = await restoreOverleafHistory('mission-1', 'gen-7', 'hist-2');
    expect(restoreRes).toEqual({
      results: [
        { path: 'main.tex', ok: true },
        { path: 'sections/eval.tex', ok: false, error: 'Cannot restore over a changed draft' },
      ],
    });

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/ui/missions/mission-1/overleaf/sync/status?generation=gen-7',
      'POST /api/ui/missions/mission-1/overleaf/sync/dismiss',
      'POST /api/ui/missions/mission-1/overleaf/sync/preview',
      'POST /api/ui/missions/mission-1/overleaf/sync/publish',
      'POST /api/ui/missions/mission-1/overleaf/sync/publish',
      'POST /api/ui/missions/mission-1/overleaf/sync/cancel',
      'GET /api/ui/missions/mission-1/overleaf/sync/history?generation=gen-7',
      'POST /api/ui/missions/mission-1/overleaf/sync/restore',
    ]);
    for (const c of calls) {
      expect(c.credentials).toBe('include');
    }
    expect(JSON.parse(calls[1]!.body!)).toEqual({
      generation: 'gen-7',
      revision: 4,
    });
    expect(JSON.parse(calls[3]!.body!)).toEqual({
      generation: 'gen-7',
      revision: 'rev-8841a9c0ff12',
      files: ['main.tex'],
      resolutions: { 'main.tex': LOCAL_TEX },
    });
    expect(JSON.parse(calls[4]!.body!)).toEqual({
      generation: 'gen-7',
      revision: 'rev-8841a9c0ff12',
      files: ['sections/eval.tex'],
      schedule: true,
    });

    // Structured {error: {kind, message}} rejection
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { kind: 'expired', message: 'Login expired' } }), {
        status: 401,
      })) as unknown as typeof fetch;

    let caught: unknown = null;
    try {
      await fetchOverleafSyncStatus('mission-1', 'gen-7');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(OverleafApiError);
    expect((caught as OverleafApiError).kind).toBe('expired');
    expect((caught as OverleafApiError).message).toBe('Login expired');
    expect((caught as OverleafApiError).status).toBe(401);
  });

  test('dispatchPaperChanged emits muho:paper-changed with {missionId, nodeId}', () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    (globalThis as { window?: unknown }).window = {
      dispatchEvent: (ev: CustomEvent) => {
        dispatched.push({ type: ev.type, detail: ev.detail });
        return true;
      },
    };
    try {
      dispatchPaperChanged('m-paper', 'ol-maintainer');
      expect(dispatched).toEqual([
        {
          type: 'muho:paper-changed',
          detail: { missionId: 'm-paper', nodeId: 'ol-maintainer' },
        },
      ]);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});

describe('PaperSyncControls & subcomponents SSR smoke and regression tests', () => {
  test('PaperSyncControls renders compact <=150px toolbar in zh-CN and en without undefined', () => {
    setLanguage('zh-CN');
    const zhHtml = renderToStaticMarkup(
      <PaperSyncControls
        missionId="research-1"
        nodeId="ol-maintainer"
        generation="gen-1"
        visible
      />,
    );
    expect(zhHtml).toContain('data-testid="paper-sync-controls"');
    expect(zhHtml).toContain('max-w-[150px]');
    expect(zhHtml).toContain('hidden truncate sm:inline');
    expect(zhHtml).toContain('修改历史');
    expect(zhHtml).toContain('检查');
    expect(zhHtml).not.toContain('undefined');

    setLanguage('en');
    const enHtml = renderToStaticMarkup(
      <PaperSyncControls
        missionId="research-1"
        nodeId="ol-maintainer"
        generation="gen-1"
        visible={false}
      />,
    );
    expect(enHtml).toContain('History');
    expect(enHtml).toContain('Check');
    expect(enHtml).not.toContain('修改历史');
    expect(enHtml).not.toContain('undefined');
  });

  test('SyncPromptCard renders strictly 2 actions (Later + Review & sync / Reconnect) and dirty hint', () => {
    const noop = () => {};
    const readyZh = renderToStaticMarkup(
      <SyncPromptCard
        changed={2}
        connection="ready"
        locale="zh-CN"
        onDismiss={noop}
        onReview={noop}
      />,
    );
    expect(readyZh).toContain('论文有 2 处修改');
    expect(readyZh).toContain('稍后');
    expect(readyZh).toContain('查看并同步');
    expect((readyZh.match(/<button\b/g) ?? []).length).toBe(2);

    const dirtyZh = renderToStaticMarkup(
      <SyncPromptCard
        changed={1}
        connection="ready"
        locale="zh-CN"
        workspaceDirty
        onDismiss={noop}
        onReview={noop}
      />,
    );
    expect(dirtyZh).toContain('编辑器有未保存修改，同步前请先保存');

    const expiredEn = renderToStaticMarkup(
      <SyncPromptCard
        changed={0}
        connection="expired"
        locale="en"
        onDismiss={noop}
        onReview={noop}
        onReconnect={noop}
      />,
    );
    expect(expiredEn).toContain('Paper updated');
    expect(expiredEn).toContain('Session expired');
    expect(expiredEn).toContain('Sign in again');
    expect((expiredEn.match(/<button\b/g) ?? []).length).toBe(2);
  });

  test('SyncDiffModalContent renders conflict draft restoration, safety scope, stale freeze, dirty gate, and unverified receipts', () => {
    const noop = () => {};

    // Restore persisted conflict draft matching mission + generation + path + baseline
    const conflictFile = FIXTURE_PREVIEW_MULTI.files[0]!;
    const baseline = computeConflictBaseline(conflictFile);
    setConflictDraft(
      { missionId: 'm-draft', generation: 'g-1', path: 'main.tex', baseline },
      { text: 'PERSISTED_CONFLICT_DRAFT', resolved: true },
    );

    const withDraftHtml = renderToStaticMarkup(
      <SyncDiffModalContent
        missionId="m-draft"
        generation="g-1"
        locale="zh-CN"
        status={{ ...FIXTURE_STATUS_READY, scheduled: true }}
        preview={FIXTURE_PREVIEW_MULTI}
        loading={false}
        publishing={false}
        scheduling={false}
        cancellingSchedule={false}
        errorMessage={null}
        publishResults={[
          { path: 'sections/eval.tex', ok: true },
          { path: 'main.tex', ok: false, unverified: true, error: '回执缺失，待核对' },
        ]}
        onRefresh={noop}
        onPublish={noop}
        onCancelSchedule={noop}
        onReconnect={noop}
        onClose={noop}
      />,
    );
    expect(withDraftHtml).toContain('解决冲突并同步');
    expect(withDraftHtml).toContain('PERSISTED_CONFLICT_DRAFT');
    expect(withDraftHtml).toContain('安全范围');
    expect(withDraftHtml).toContain('全选安全项');
    expect(withDraftHtml).toContain('回执不完整，请重新比对核对（成功 1，待核对 1，失败 0）');
    expect(withDraftHtml).toContain('回执缺失，待核对');
    expect(withDraftHtml).not.toContain('undefined');

    // Stale preview freezes submission
    const staleHtml = renderToStaticMarkup(
      <SyncDiffModalContent
        locale="zh-CN"
        status={FIXTURE_STATUS_READY}
        preview={{
          revision: 'rev-local',
          files: [{ path: 'main.tex', kind: 'local', remote: 'a', local: 'b' }],
        }}
        loading={false}
        publishing={false}
        scheduling={false}
        cancellingSchedule={false}
        previewStale
        errorMessage="test error"
        publishResults={null}
        onRefresh={noop}
        onPublish={noop}
        onCancelSchedule={noop}
        onClose={noop}
      />,
    );
    expect(staleHtml).toContain('预览已过期或刷新失败，已冻结提交');
    expect(staleHtml).toMatch(/disabled=""[^>]*>.*确认同步/);

    // Unsaved workspace blocks submission
    const dirtyHtml = renderToStaticMarkup(
      <SyncDiffModalContent
        locale="zh-CN"
        status={FIXTURE_STATUS_READY}
        preview={{
          revision: 'rev-local',
          files: [{ path: 'main.tex', kind: 'local', remote: 'a', local: 'b' }],
        }}
        loading={false}
        publishing={false}
        scheduling={false}
        cancellingSchedule={false}
        workspaceDirty
        errorMessage={null}
        publishResults={null}
        onRefresh={noop}
        onPublish={noop}
        onCancelSchedule={noop}
        onClose={noop}
      />,
    );
    expect(dirtyHtml).toContain('编辑器有未保存修改，请先保存后再同步');
    expect(dirtyHtml).toMatch(/disabled=""[^>]*>.*确认同步/);

    // Merged, binary, deleted, renamed, and unknown kinds render explicit review gates
    const mergedHtml = renderToStaticMarkup(
      <SyncDiffModalContent
        locale="zh-CN"
        status={FIXTURE_STATUS_READY}
        preview={{
          revision: 'rev-merged',
          files: [
            {
              path: 'sections/intro.tex',
              kind: 'merged',
              base: 'a',
              local: 'a1',
              remote: 'a2',
              merged: 'a12',
            },
          ],
        }}
        loading={false}
        publishing={false}
        scheduling={false}
        cancellingSchedule={false}
        errorMessage={null}
        publishResults={null}
        onRefresh={noop}
        onPublish={noop}
        onCancelSchedule={noop}
        onClose={noop}
      />,
    );
    expect(mergedHtml).toContain('我已审阅自动合并结果，确认同步此文件');

    const unknownHtml = renderToStaticMarkup(
      <SyncDiffModalContent
        locale="zh-CN"
        status={FIXTURE_STATUS_READY}
        preview={{
          revision: 'rev-unk',
          files: [{ path: 'mystery.bin', kind: 'unknown' }],
        }}
        loading={false}
        publishing={false}
        scheduling={false}
        cancellingSchedule={false}
        errorMessage={null}
        publishResults={null}
        onRefresh={noop}
        onPublish={noop}
        onCancelSchedule={noop}
        onClose={noop}
      />,
    );
    expect(unknownHtml).toContain('暂不支持此变更类型，请手动核对');

    const renamedHtml = renderToStaticMarkup(
      <SyncDiffModalContent
        locale="zh-CN"
        status={FIXTURE_STATUS_READY}
        preview={{
          revision: 'rev-rename',
          files: [
            {
              path: 'new-name.tex',
              kind: 'local',
              local: 'hello',
              reason: 'Remote document renamed from old-name.tex. Review both paths.',
            },
          ],
        }}
        loading={false}
        publishing={false}
        scheduling={false}
        cancellingSchedule={false}
        errorMessage={null}
        publishResults={null}
        onRefresh={noop}
        onPublish={noop}
        onCancelSchedule={noop}
        onClose={noop}
      />,
    );
    expect(renamedHtml).toContain('检测到改名变更，无自动版本保护，不会自动勾选');
    expect(renamedHtml).toContain('我已核对改名路径并确认同步');

    // Empty preview
    const emptyHtml = renderToStaticMarkup(
      <SyncDiffModalContent
        locale="zh-CN"
        status={FIXTURE_STATUS_READY}
        preview={{ revision: 'rev-empty', files: [] }}
        loading={false}
        publishing={false}
        scheduling={false}
        cancellingSchedule={false}
        errorMessage={null}
        publishResults={null}
        onRefresh={noop}
        onPublish={noop}
        onCancelSchedule={noop}
        onClose={noop}
      />,
    );
    expect(emptyHtml).toContain('两端内容一致，无需同步');
  });

  test('SyncHistoryModalContent renders populated, dirty-blocked, partial restore results, and empty states', () => {
    const noop = () => {};
    const populated = renderToStaticMarkup(
      <SyncHistoryModalContent
        locale="zh-CN"
        entries={FIXTURE_HISTORY}
        loading={false}
        restoringId={null}
        workspaceDirty
        errorMessage="部分文件恢复失败（成功 1，失败 1）"
        restoreResults={[
          { path: 'main.tex', ok: true },
          { path: 'sections/eval.tex', ok: false, error: 'Cannot restore over a changed draft' },
        ]}
        onRefresh={noop}
        onRestore={noop}
        onClose={noop}
      />,
    );
    expect(populated).toContain('修改历史');
    expect(populated).toContain('编辑器有未保存修改，请先保存后再恢复历史');
    expect(populated).toContain('部分文件恢复失败（成功 1，失败 1）');
    expect(populated).toContain('Cannot restore over a changed draft');
    expect(populated).toMatch(/disabled=""[^>]*>.*恢复为本地草稿/);
    expect(populated).not.toContain('undefined');

    const emptyEn = renderToStaticMarkup(
      <SyncHistoryModalContent
        locale="en"
        entries={[]}
        loading={false}
        restoringId={null}
        errorMessage="Failed to fetch history"
        onRefresh={noop}
        onRestore={noop}
        onClose={noop}
      />,
    );
    expect(emptyEn).toContain('No sync history yet');
    expect(emptyEn).toContain('Failed to fetch history');

    const identicalDiff = renderToStaticMarkup(
      <DiffPatchView before="abc" after="abc" locale="en" label="main.tex" />,
    );
    expect(identicalDiff).toContain('Content is identical');

    expect(formatSyncTimestamp(undefined, 'en')).toBe('—');
    expect(syncTrForLocale('en', 'prompt.title', 4)).toBe('4 paper changes');
  });
});
