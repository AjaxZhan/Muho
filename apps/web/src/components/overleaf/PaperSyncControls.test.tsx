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
import { formatSyncTimestamp, syncTrForLocale } from './syncI18n';
import {
  canScheduleSync,
  isDefaultSelectedKind,
  isDirectSyncEligible,
  normalizeHistoryEntries,
  normalizePublishResponse,
  normalizeSyncPreview,
  normalizeSyncStatus,
  OverleafApiError,
  requiresExplicitConfirm,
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

describe('syncTypes & policy helpers', () => {
  test('normalizers defend against null, malformed payloads, and unknown enums', () => {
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
        connection: 'future_state',
        scheduled: true,
        lastCheck: 12345,
        autoSync: true,
        intervalMinutes: 30,
      }),
    ).toEqual({
      pending: true,
      changed: 0,
      connection: 'unknown',
      scheduled: true,
      lastCheck: 12345,
      autoSync: true,
      intervalMinutes: 30,
    });

    expect(normalizeSyncPreview(null)).toEqual({ revision: '', files: [] });
    expect(
      normalizeSyncPreview({
        revision: 'r1',
        files: [null, { path: '' }, { path: 'a.tex', kind: 'future_kind', local: 'x' }],
      }),
    ).toEqual({
      revision: 'r1',
      files: [{ path: 'a.tex', kind: 'local', local: 'x' }],
    });

    expect(normalizePublishResponse(null)).toEqual({ results: [] });
    expect(normalizeHistoryEntries(null)).toEqual([]);
  });

  test('policy helpers enforce schedule gating, confirmation gating, and direct sync eligibility', () => {
    expect(canScheduleSync({ autoSync: true, intervalMinutes: 15 })).toBe(true);
    expect(canScheduleSync({ autoSync: false, intervalMinutes: 15 })).toBe(false);
    expect(canScheduleSync({ autoSync: true, intervalMinutes: 0 })).toBe(false);

    expect(requiresExplicitConfirm('binary')).toBe(true);
    expect(requiresExplicitConfirm('deleted')).toBe(true);
    expect(requiresExplicitConfirm('local')).toBe(false);
    expect(requiresExplicitConfirm('conflict')).toBe(false);

    expect(isDefaultSelectedKind('local')).toBe(true);
    expect(isDefaultSelectedKind('new')).toBe(true);
    expect(isDefaultSelectedKind('merged')).toBe(true);
    expect(isDefaultSelectedKind('conflict')).toBe(true);
    expect(isDefaultSelectedKind('binary')).toBe(false);
    expect(isDefaultSelectedKind('deleted')).toBe(false);
    expect(isDefaultSelectedKind('remote')).toBe(false);

    expect(isDirectSyncEligible([{ path: 'main.tex', kind: 'local', local: 'a' }])).toBe(true);
    expect(isDirectSyncEligible([{ path: 'main.tex', kind: 'conflict' }])).toBe(false);
    expect(isDirectSyncEligible([{ path: 'fig.png', kind: 'binary' }])).toBe(false);
    expect(isDirectSyncEligible([{ path: 'old.tex', kind: 'deleted' }])).toBe(false);
    expect(isDirectSyncEligible([{ path: 'refs.bib', kind: 'remote' }])).toBe(false);
    expect(isDirectSyncEligible([])).toBe(false);
  });
});

describe('syncApi contract & error parsing', () => {
  test('uses exact URLs, credentials: include, camelCase payloads, and parses {error:{kind,message}}', async () => {
    const calls: Array<{ url: string; method: string; credentials?: RequestCredentials; body?: string }> = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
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
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ error: { kind: 'expired', message: 'Cookie expired' } }),
        { status: 401 },
      );
    }) as unknown as typeof fetch;

    expect(overleafBaseUrl('m/1')).toBe('/api/ui/missions/m%2F1/overleaf');

    const status = await fetchOverleafSyncStatus('mission-1', 'gen-7');
    expect(status.changed).toBe(3);
    expect(status.autoSync).toBe(true);

    await dismissOverleafPrompt('mission-1', 'gen-7');
    const preview = await previewOverleafSync('mission-1', 'gen-7');
    expect(preview.revision).toBe('rev-8841a9c0ff12');
    expect(preview.files).toHaveLength(7);

    const pub = await publishOverleafSync('mission-1', {
      generation: 'gen-7',
      revision: 'rev-8841a9c0ff12',
      files: ['main.tex'],
      resolutions: { 'main.tex': LOCAL_TEX },
      schedule: true,
    });
    expect(pub.results[0]?.ok).toBe(true);

    await cancelOverleafSchedule('mission-1', 'gen-7');
    const hist = await fetchOverleafHistory('mission-1', 'gen-7');
    expect(hist).toHaveLength(2);
    await restoreOverleafHistory('mission-1', 'gen-7', 'hist-2');

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/ui/missions/mission-1/overleaf/sync/status?generation=gen-7',
      'POST /api/ui/missions/mission-1/overleaf/sync/dismiss',
      'POST /api/ui/missions/mission-1/overleaf/sync/preview',
      'POST /api/ui/missions/mission-1/overleaf/sync/publish',
      'POST /api/ui/missions/mission-1/overleaf/sync/cancel',
      'GET /api/ui/missions/mission-1/overleaf/sync/history?generation=gen-7',
      'POST /api/ui/missions/mission-1/overleaf/sync/restore',
    ]);
    for (const c of calls) {
      expect(c.credentials).toBe('include');
    }
    expect(JSON.parse(calls[3]!.body!)).toEqual({
      generation: 'gen-7',
      revision: 'rev-8841a9c0ff12',
      files: ['main.tex'],
      resolutions: { 'main.tex': LOCAL_TEX },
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

describe('PaperSyncControls & subcomponents SSR smoke tests', () => {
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

  test('SyncPromptCard renders ready, offline, and expired states in both languages', () => {
    const noop = () => {};
    const readyZh = renderToStaticMarkup(
      <SyncPromptCard
        changed={2}
        connection="ready"
        locale="zh-CN"
        onDismiss={noop}
        onReview={noop}
        onSync={noop}
      />,
    );
    expect(readyZh).toContain('论文有 2 处修改');
    expect(readyZh).toContain('稍后');
    expect(readyZh).toContain('查看差异');
    expect(readyZh).toContain('同步');

    const expiredEn = renderToStaticMarkup(
      <SyncPromptCard
        changed={0}
        connection="expired"
        locale="en"
        onDismiss={noop}
        onReview={noop}
        onSync={noop}
        onReconnect={noop}
      />,
    );
    expect(expiredEn).toContain('Paper draft updated');
    expect(expiredEn).toContain('Session expired');
    expect(expiredEn).toContain('Sign in again');
    expect(expiredEn).toContain('Review diff');
  });

  test('SyncDiffModalContent renders multi-file conflict, binary, deleted, schedule gating, and partial errors', () => {
    const noop = () => {};

    // 1. Multi-file with conflict active + autoSync=true & intervalMinutes=15 + scheduled=true
    const withScheduleHtml = renderToStaticMarkup(
      <SyncDiffModalContent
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
          { path: 'main.tex', ok: false, error: 'Version mismatch' },
        ]}
        onRefresh={noop}
        onPublish={noop}
        onCancelSchedule={noop}
        onReconnect={noop}
        onClose={noop}
      />,
    );
    expect(withScheduleHtml).toContain('解决冲突并同步');
    expect(withScheduleHtml).toContain('main.tex');
    expect(withScheduleHtml).toContain('figures/plot.png');
    expect(withScheduleHtml).toContain('legacy/old.tex');
    expect(withScheduleHtml).toContain('采用本地');
    expect(withScheduleHtml).toContain('采用云端');
    expect(withScheduleHtml).toContain('采用合并稿');
    expect(withScheduleHtml).toContain('下次定时同步');
    expect(withScheduleHtml).toContain('取消定时');
    expect(withScheduleHtml).toContain('部分文件同步失败（成功 1，失败 1）');
    expect(withScheduleHtml).toContain('Version mismatch');
    expect(withScheduleHtml).not.toContain('undefined');

    // 2. Schedule button hidden when autoSync=false or intervalMinutes=0
    const noScheduleHtml = renderToStaticMarkup(
      <SyncDiffModalContent
        locale="en"
        status={{ ...FIXTURE_STATUS_READY, autoSync: false, intervalMinutes: 15 }}
        preview={{
          revision: 'rev-2',
          files: [{ path: 'figures/plot.png', kind: 'binary', reason: 'PNG changed' }],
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
    expect(noScheduleHtml).toContain('Binary file cannot be text-merged');
    expect(noScheduleHtml).toContain('Confirm syncing this binary file to Overleaf');
    expect(noScheduleHtml).not.toContain('Schedule Next Sync');

    const zeroIntervalHtml = renderToStaticMarkup(
      <SyncDiffModalContent
        locale="en"
        status={{ ...FIXTURE_STATUS_READY, autoSync: true, intervalMinutes: 0 }}
        preview={{
          revision: 'rev-3',
          files: [{ path: 'legacy/old.tex', kind: 'deleted', remote: 'old line' }],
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
    expect(zeroIntervalHtml).toContain('This file will be deleted on Overleaf');
    expect(zeroIntervalHtml).toContain('Confirm deleting this file on Overleaf');
    expect(zeroIntervalHtml).not.toContain('Schedule Next Sync');

    // 3. Empty preview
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

  test('SyncHistoryModalContent and DiffPatchView render populated, empty, and error states cleanly', () => {
    const noop = () => {};
    const populated = renderToStaticMarkup(
      <SyncHistoryModalContent
        locale="zh-CN"
        entries={FIXTURE_HISTORY}
        loading={false}
        restoringId={null}
        errorMessage={null}
        onRefresh={noop}
        onRestore={noop}
        onClose={noop}
      />,
    );
    expect(populated).toContain('修改历史');
    expect(populated).toContain('ol-maintainer 修订 main.tex');
    expect(populated).toContain('sections/eval.tex');
    expect(populated).toContain('恢复为本地草稿');
    expect(populated).toContain('仅覆盖本地草稿，不会自动写入 Overleaf');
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
    expect(syncTrForLocale('en', 'prompt.title', 4)).toBe('4 paper changes ready');
  });
});
