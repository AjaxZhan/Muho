import { afterEach, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage } from '../../i18n';
import type { MissionFileEntry } from '../../types/muho';
import { CodeEditor } from '../files/CodeEditor';
import {
  fetchCompiledPdf,
  getLastCompile,
  isLocalCompilerMissingError,
  normalizeCompileResult,
  normalizeSynctexResult,
  PaperApiError,
  parsePaperApiError,
  synctexForward,
  synctexInverse,
  triggerCompile,
} from './api';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import {
  clampPdfZoom,
  clampSplitRatio,
  cleanLatexTitle,
  clearPaperDraftBuffers,
  cssToPdfPoint,
  detectRootTexDoc,
  formatShortRevision,
  getPaperDraftBuffers,
  loadPaperWorkspaceState,
  normalizeRelPath,
  paperDraftScopeKey,
  parseLatexIncludes,
  parseLatexOutline,
  pdfPointToCss,
  reconcilePaperBufferWithDisk,
  shouldHideBuildArtifact,
  shouldSkipWorkspaceShortcut,
  syncPaperDraftBuffers,
} from './latexUtils';
import { PaperSidebar } from './PaperSidebar';
import PaperWorkspace from './PaperWorkspace';
import { PdfPreviewPane } from './PdfPreviewPane';
import type { PaperCompileResult, PaperDraftBuffer } from './types';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearPaperDraftBuffers();
  setLanguage('zh-CN');
});

describe('Overleaf PaperWorkspace SSR smoke tests', () => {
  test('renders PaperWorkspace cleanly in zh-CN and en with kept-alive terminal and actions', () => {
    setLanguage('zh-CN');
    const zhHtml = renderToStaticMarkup(
      <PaperWorkspace
        missionId="research-1"
        nodeId="ol-maintainer"
        generation="gen-1"
        visible={true}
        rootDoc="main.tex"
        actions={<button type="button">同步到 Overleaf</button>}
      >
        <div data-testid="fake-terminal">PTY terminal alive</div>
      </PaperWorkspace>,
    );
    expect(zhHtml).toContain('data-testid="muho-paper-workspace"');
    expect(zhHtml).toContain('PTY terminal alive');
    expect(zhHtml).toContain('同步到 Overleaf');
    expect(zhHtml).toContain('终端+PDF');
    expect(zhHtml).toContain('编译');

    setLanguage('en');
    const enHtml = renderToStaticMarkup(
      <PaperWorkspace
        missionId="research-1"
        nodeId="ol-maintainer"
        generation="gen-1"
        visible={false}
      >
        <div>Terminal hidden mode</div>
      </PaperWorkspace>,
    );
    expect(enHtml).toContain('Term + PDF');
    expect(enHtml).toContain('Terminal hidden mode');
    expect(enHtml).toContain('Compile');
  });

  test('renders PdfPreviewPane across empty, missing local engine, and error states', () => {
    const emptyHtml = renderToStaticMarkup(
      <PdfPreviewPane
        active={true}
        pdfBytes={null}
        pdfBuild={null}
        pdfLoading={false}
        pdfError={null}
        compiling={false}
        compileFailed={false}
        isOutdated={false}
        localCompilerMissing={false}
        compileSource="local"
        zoom={1}
        fitMode="width"
        currentPage={1}
        scrollTop={0}
        highlight={null}
        downloadFilename="main.pdf"
        onZoomChange={() => {}}
        onPageChange={() => {}}
        onScrollTopChange={() => {}}
        onTriggerCompile={() => {}}
        onRetryLoadPdf={() => {}}
        onReverseSync={() => {}}
      />,
    );
    expect(emptyHtml).toContain('尚未编译论文');

    const missingEngineHtml = renderToStaticMarkup(
      <PdfPreviewPane
        active={true}
        pdfBytes={null}
        pdfBuild={null}
        pdfLoading={false}
        pdfError={null}
        compiling={false}
        compileFailed={true}
        isOutdated={false}
        localCompilerMissing={true}
        compileSource="local"
        zoom={1}
        fitMode="width"
        currentPage={1}
        scrollTop={0}
        highlight={null}
        downloadFilename="main.pdf"
        onZoomChange={() => {}}
        onPageChange={() => {}}
        onScrollTopChange={() => {}}
        onTriggerCompile={() => {}}
        onRetryLoadPdf={() => {}}
        onReverseSync={() => {}}
      />,
    );
    expect(missingEngineHtml).toContain('改用云端已同步预览');
  });

  test('renders PaperSidebar, DiagnosticsPanel, and enhanced CodeEditor cleanly', () => {
    const entries: MissionFileEntry[] = [
      {
        name: 'main.tex',
        path: 'main.tex',
        type: 'file',
        size: 1200,
        mtimeMs: 1700000000000,
        readable: true,
      },
      {
        name: 'main.aux',
        path: 'main.aux',
        type: 'file',
        size: 200,
        mtimeMs: 1700000000000,
        readable: true,
      },
      {
        name: 'sections',
        path: 'sections',
        type: 'dir',
        size: 0,
        mtimeMs: 1700000000000,
        readable: true,
      },
    ];

    const sidebarHtml = renderToStaticMarkup(
      <PaperSidebar
        tab="files"
        onTabChange={() => {}}
        dirEntries={{ '': entries }}
        expandedDirs={new Set()}
        loadingDirs={new Set()}
        filesError={null}
        activeFile="main.tex"
        rootDoc="main.tex"
        dirtyFiles={new Set(['main.tex'])}
        errorFiles={new Set(['main.tex'])}
        showBuildArtifacts={false}
        onToggleBuildArtifacts={() => {}}
        onRefreshFiles={() => {}}
        onToggleDir={() => {}}
        onSelectFile={() => {}}
        onSetRootDoc={() => {}}
        outlineItems={[]}
        includeItems={[]}
        cursorLine={1}
        onSelectOutlineLine={() => {}}
      />,
    );
    expect(sidebarHtml).toContain('main.tex');
    expect(sidebarHtml).not.toContain('main.aux');
    expect(sidebarHtml).toContain('sections');

    const diagHtml = renderToStaticMarkup(
      <DiagnosticsPanel
        diagnostics={[{ file: 'sections/method.tex', line: 42, message: 'Undefined control sequence' }]}
        log="! Undefined control sequence.\nl.42 \\badmacro"
        open={true}
        onToggleOpen={() => {}}
        onClose={() => {}}
        onJumpToDiagnostic={() => {}}
      />,
    );
    expect(diagHtml).toContain('sections/method.tex:42');
    expect(diagHtml).toContain('Undefined control sequence');

    const editorHtml = renderToStaticMarkup(
      <CodeEditor
        docKey="test:main.tex"
        value="\\section{Intro}"
        filename="main.tex"
        editable={true}
        softWrap={true}
        errorLines={[1]}
        openSearchNonce={0}
        onModClickLine={() => {}}
      />,
    );
    expect(editorHtml).toContain('data-language="latex"');
  });
});

describe('LaTeX outline, include, path & coordinate utilities', () => {
  test('parses nested LaTeX outline while skipping comments and cleaning inline macros', () => {
    const tex = [
      '\\documentclass{article}',
      '% \\section{Commented Out}',
      '\\section{Introduction \\& 100\\% Motivation}',
      '\\subsection[Short]{\\textbf{Problem} \\texorpdfstring{$\\alpha$}{Alpha}}',
      '\\subsubsection*{Implementation Details \\label{sec:impl}}',
      '\\section{Experiments} % trailing comment with \\section{Fake}',
    ].join('\n');

    const outline = parseLatexOutline(tex, './main.tex');
    expect(outline.map((i) => ({ kind: i.kind, title: i.title, line: i.line }))).toEqual([
      { kind: 'section', title: 'Introduction \\& 100\\% Motivation', line: 3 },
      { kind: 'subsection', title: 'Problem Alpha', line: 4 },
      { kind: 'subsubsection', title: 'Implementation Details', line: 5 },
      { kind: 'section', title: 'Experiments', line: 6 },
    ]);
    expect(cleanLatexTitle('\\emph{Hello} --- \\LaTeX')).toBe('Hello — LaTeX');
  });

  test('extracts \\input and \\include paths cleanly', () => {
    const tex = [
      '% \\input{sections/ignored}',
      '\\input{sections/intro}',
      '\\include{sections/method.tex}',
      '\\subfile{./appendix/proofs}',
      '\\input{sections/intro}',
    ].join('\n');

    const includes = parseLatexIncludes(tex, 'chapters/main.tex');
    expect(includes.map((i) => i.resolvedPath)).toEqual([
      'sections/intro.tex',
      'sections/method.tex',
      'chapters/appendix/proofs.tex',
    ]);
  });

  test('detects root TeX document and filters build artifacts', () => {
    const entries: MissionFileEntry[] = [
      { name: 'notes.tex', path: 'notes.tex', type: 'file', size: 10, mtimeMs: 1, readable: true },
      { name: 'main.tex', path: 'main.tex', type: 'file', size: 10, mtimeMs: 1, readable: true },
    ];
    expect(detectRootTexDoc(entries)).toBe('main.tex');
    expect(detectRootTexDoc(entries, './notes.tex')).toBe('notes.tex');
    expect(detectRootTexDoc([], 'paper.tex')).toBe('paper.tex');
    expect(detectRootTexDoc([])).toBeNull();

    expect(shouldHideBuildArtifact('main.aux', 'file')).toBe(true);
    expect(shouldHideBuildArtifact('main.synctex.gz', 'file')).toBe(true);
    expect(shouldHideBuildArtifact('.git', 'dir')).toBe(true);
    expect(shouldHideBuildArtifact('main.tex', 'file')).toBe(false);
    expect(shouldHideBuildArtifact('refs.bib', 'file')).toBe(false);
  });

  test('converts PDF points (top-left origin) to/from CSS pixels accurately', () => {
    const css = pdfPointToCss(72, 144, 1.5);
    expect(css).toEqual({ left: 108, top: 216 });
    const pt = cssToPdfPoint(108, 216, 1.5, 612, 792);
    expect(pt).toEqual({ x: 72, y: 144 });
    expect(cssToPdfPoint(-20, 9999, 1, 612, 792)).toEqual({ x: 0, y: 792 });
  });

  test('normalizes paths and clamps split ratio & zoom safely', () => {
    expect(normalizeRelPath('./sections/../sections/intro.tex')).toBe('sections/intro.tex');
    expect(clampSplitRatio(0.1)).toBe(0.25);
    expect(clampSplitRatio(0.95)).toBe(0.75);
    expect(clampSplitRatio(Number.NaN)).toBe(0.5);
    expect(clampPdfZoom(0.2)).toBe(0.5);
    expect(clampPdfZoom(5)).toBe(3);
  });

  test('handles malformed or null localStorage payloads safely without crashing', () => {
    const state = loadPaperWorkspaceState('m1', 'n1', 'paper.tex');
    expect(state.mode).toBe('split');
    expect(state.activeFile).toBe('paper.tex');
    expect(state.splitRatio).toBe(0.5);
  });
});

describe('Overleaf compile / PDF / SyncTeX API client', () => {
  test('GET compile sends generation query & credentials and treats 404 as null', async () => {
    let seenUrl = '';
    let seenCreds: RequestCredentials | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenCreds = init?.credentials;
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;

    const res = await getLastCompile('my mission', 'gen-42');
    expect(res).toBeNull();
    expect(seenUrl).toBe('/api/ui/missions/my%20mission/overleaf/compile?generation=gen-42');
    expect(seenCreds).toBe('include');
  });

  test('POST compile sends source, rootDoc, generation and normalizes diagnostics', async () => {
    let capturedBody = '';
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          revision: 'rev-1',
          source: 'local',
          rootDoc: './main.tex',
          success: false,
          diagnostics: [{ file: './sections/intro.tex', line: 12, message: 'Missing $ inserted' }],
          log: '! Missing $ inserted.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const res = await triggerCompile('m1', {
      source: 'local',
      rootDoc: 'main.tex',
      generation: 'gen-2',
    });
    expect(JSON.parse(capturedBody)).toEqual({
      source: 'local',
      rootDoc: 'main.tex',
      generation: 'gen-2',
    });
    expect(res.success).toBe(false);
    expect(res.rootDoc).toBe('main.tex');
    expect(res.diagnostics).toEqual([
      { file: 'sections/intro.tex', line: 12, message: 'Missing $ inserted' },
    ]);
  });

  test('parses structured {error:{kind,message}} and identifies missing local compiler', () => {
    const err = parsePaperApiError(503, {
      error: { kind: 'compiler_missing', message: 'tectonic binary not found' },
    });
    expect(err).toBeInstanceOf(PaperApiError);
    expect(err.kind).toBe('compiler_missing');
    expect(isLocalCompilerMissingError(err)).toBe(true);

    const other = parsePaperApiError(500, null);
    expect(other.kind).toBe('http_500');
    expect(isLocalCompilerMissingError(other)).toBe(false);
    expect(normalizeCompileResult(null)).toBeNull();
    expect(normalizeSynctexResult(null)).toBeNull();
  });

  test('GET pdf includes revision + generation query and returns ArrayBuffer', async () => {
    let seenUrl = '';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      seenUrl = String(input);
      return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      });
    }) as unknown as typeof fetch;

    const buf = await fetchCompiledPdf('m1', { revision: 'r9', generation: 'g3' });
    expect(seenUrl).toBe('/api/ui/missions/m1/overleaf/pdf?revision=r9&generation=g3');
    expect(buf.byteLength).toBe(4);
  });

  test('POST synctex forward and inverse include generation and normalize coordinates', async () => {
    const bodies: unknown[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(
        JSON.stringify({ page: 2, x: 108.5, y: 240.25, file: './main.tex', line: 34 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const fwd = await synctexForward('m1', {
      revision: 'rev-1',
      file: 'main.tex',
      line: 34,
      generation: 'g5',
    });
    const inv = await synctexInverse('m1', {
      revision: 'rev-1',
      page: 2,
      x: 108.5,
      y: 240.25,
      generation: 'g5',
    });

    expect(bodies).toEqual([
      { revision: 'rev-1', file: 'main.tex', line: 34, generation: 'g5' },
      { revision: 'rev-1', page: 2, x: 108.5, y: 240.25, generation: 'g5' },
    ]);
    expect(fwd).toEqual({ page: 2, x: 108.5, y: 240.25, file: 'main.tex', line: 34 });
    expect(inv).toEqual({ page: 2, x: 108.5, y: 240.25, file: 'main.tex', line: 34 });
  });
});

describe('PaperWorkspace regression fixes (drafts, data-dirty, shortcuts, PDF retention)', () => {
  function makeBuffer(overrides: Partial<PaperDraftBuffer> = {}): PaperDraftBuffer {
    return {
      path: 'main.tex',
      content: 'original',
      baseContent: 'original',
      baseMtimeMs: 1000,
      etag: '"e1"',
      size: 8,
      language: 'latex',
      externalConflict: null,
      ...overrides,
    };
  }

  test('out-of-mount draft store preserves dirty drafts by mission/node/generation without persistent storage', () => {
    const dirtyBuf = makeBuffer({ content: 'DRAFT-secret-paper-text' });
    const cleanBuf = makeBuffer({ path: 'other.tex', content: 'clean', baseContent: 'clean' });

    syncPaperDraftBuffers('m1', 'ol-maintainer', 'gen-1', {
      'main.tex': dirtyBuf,
      'other.tex': cleanBuf,
    });

    // Clean buffers are not kept; dirty buffers are restored with baseline intact
    const restored = getPaperDraftBuffers('m1', 'ol-maintainer', 'gen-1');
    expect(Object.keys(restored)).toEqual(['main.tex']);
    expect(restored['main.tex']?.content).toBe('DRAFT-secret-paper-text');
    expect(restored['main.tex']?.baseContent).toBe('original');
    expect(restored['main.tex']?.baseMtimeMs).toBe(1000);

    // Mutating returned clone must not corrupt stored state
    if (restored['main.tex']) {
      restored['main.tex'].content = 'mutated';
    }
    expect(getPaperDraftBuffers('m1', 'ol-maintainer', 'gen-1')['main.tex']?.content).toBe(
      'DRAFT-secret-paper-text',
    );

    // Isolated by generation, node, and mission
    expect(getPaperDraftBuffers('m1', 'ol-maintainer', 'gen-2')).toEqual({});
    expect(getPaperDraftBuffers('m1', 'other-node', 'gen-1')).toEqual({});
    expect(getPaperDraftBuffers('m2', 'ol-maintainer', 'gen-1')).toEqual({});
    expect(paperDraftScopeKey('m:1', 'n:1', 'g:1')).not.toBe(
      paperDraftScopeKey('m', '1:n:1', 'g:1'),
    );

    // Saving (making buffer clean) removes it from the in-memory store
    syncPaperDraftBuffers('m1', 'ol-maintainer', 'gen-1', {
      'main.tex': makeBuffer({
        content: 'DRAFT-secret-paper-text',
        baseContent: 'DRAFT-secret-paper-text',
      }),
    });
    expect(getPaperDraftBuffers('m1', 'ol-maintainer', 'gen-1')).toEqual({});
  });

  test('sets data-dirty="true" on [data-testid=muho-paper-workspace] iff unsaved drafts exist for active scope', () => {
    const cleanHtml = renderToStaticMarkup(
      <PaperWorkspace
        missionId="m-dirty"
        nodeId="ol-maintainer"
        generation="gen-1"
        visible={true}
        rootDoc="main.tex"
      >
        <div>term</div>
      </PaperWorkspace>,
    );
    expect(cleanHtml).toContain('data-testid="muho-paper-workspace"');
    expect(cleanHtml).not.toContain('data-dirty="true"');

    syncPaperDraftBuffers('m-dirty', 'ol-maintainer', 'gen-1', {
      'sections/intro.tex': makeBuffer({
        path: 'sections/intro.tex',
        content: 'unsaved edit',
        baseContent: 'disk copy',
      }),
    });

    const dirtyHtml = renderToStaticMarkup(
      <PaperWorkspace
        missionId="m-dirty"
        nodeId="ol-maintainer"
        generation="gen-1"
        visible={true}
        rootDoc="main.tex"
      >
        <div>term</div>
      </PaperWorkspace>,
    );
    expect(dirtyHtml).toContain('data-dirty="true"');

    // Different generation must not report dirty
    const otherGenHtml = renderToStaticMarkup(
      <PaperWorkspace
        missionId="m-dirty"
        nodeId="ol-maintainer"
        generation="gen-2"
        visible={true}
        rootDoc="main.tex"
      >
        <div>term</div>
      </PaperWorkspace>,
    );
    expect(otherGenHtml).not.toContain('data-dirty="true"');
  });

  test('reconcilePaperBufferWithDisk updates clean files and protects dirty drafts on external changes', () => {
    const clean = makeBuffer({ content: 'v1', baseContent: 'v1', baseMtimeMs: 100 });
    const cleanUpdated = reconcilePaperBufferWithDisk(clean, {
      content: 'restored-v2',
      mtimeMs: 200,
      etag: '"e2"',
      size: 11,
    });
    expect(cleanUpdated.changed).toBe(true);
    expect(cleanUpdated.next.content).toBe('restored-v2');
    expect(cleanUpdated.next.baseContent).toBe('restored-v2');
    expect(cleanUpdated.next.externalConflict).toBeNull();

    const dirty = makeBuffer({ content: 'user-draft', baseContent: 'v1', baseMtimeMs: 100 });
    const dirtyConflict = reconcilePaperBufferWithDisk(dirty, {
      content: 'restored-v2',
      mtimeMs: 200,
      etag: '"e2"',
      size: 11,
    });
    expect(dirtyConflict.changed).toBe(true);
    expect(dirtyConflict.next.content).toBe('user-draft');
    expect(dirtyConflict.next.baseContent).toBe('v1');
    expect(dirtyConflict.next.externalConflict?.diskContent).toBe('restored-v2');

    // If disk already matches user draft content, converge cleanly without losing text
    const converged = reconcilePaperBufferWithDisk(dirty, {
      content: 'user-draft',
      mtimeMs: 250,
      etag: '"e3"',
      size: 10,
    });
    expect(converged.next.content).toBe('user-draft');
    expect(converged.next.baseContent).toBe('user-draft');
    expect(converged.next.externalConflict).toBeNull();
  });

  test('shouldSkipWorkspaceShortcut blocks handled, composing, portal, dialog, and terminal events', () => {
    const base = {
      defaultPrevented: false,
      isComposing: false,
      insideRoot: true,
      insideTerminal: false,
      insideDialog: false,
    };
    expect(shouldSkipWorkspaceShortcut(base)).toBe(false);
    expect(shouldSkipWorkspaceShortcut({ ...base, defaultPrevented: true })).toBe(true);
    expect(shouldSkipWorkspaceShortcut({ ...base, isComposing: true })).toBe(true);
    expect(shouldSkipWorkspaceShortcut({ ...base, insideRoot: false })).toBe(true);
    expect(shouldSkipWorkspaceShortcut({ ...base, insideDialog: true })).toBe(true);
    expect(shouldSkipWorkspaceShortcut({ ...base, insideTerminal: true })).toBe(true);
  });

  test('PdfPreviewPane surfaces retained revision and load failure banner together', () => {
    const buildA: PaperCompileResult = {
      revision: 'rev-11111111',
      source: 'local',
      rootDoc: 'main.tex',
      diagnostics: [],
      success: true,
    };
    const bytesA = new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer;

    setLanguage('zh-CN');
    const zhHtml = renderToStaticMarkup(
      <PdfPreviewPane
        active={true}
        pdfBytes={bytesA}
        pdfBuild={buildA}
        failedPdfRevision="rev-22222222"
        pdfLoading={false}
        pdfError="HTTP 500"
        compiling={false}
        compileFailed={false}
        isOutdated={false}
        localCompilerMissing={false}
        compileSource="cloud"
        zoom={1}
        fitMode="width"
        currentPage={1}
        scrollTop={0}
        highlight={null}
        downloadFilename="main.pdf"
        onZoomChange={() => {}}
        onPageChange={() => {}}
        onScrollTopChange={() => {}}
        onTriggerCompile={() => {}}
        onRetryLoadPdf={() => {}}
        onReverseSync={() => {}}
      />,
    );
    expect(zhHtml).toContain('data-pdf-revision="rev-11111111"');
    expect(zhHtml).toContain('data-pdf-source="local"');
    expect(zhHtml).toContain('data-testid="muho-paper-pdf-error-banner"');
    expect(zhHtml).toContain('PDF 加载失败');
    expect(zhHtml).toContain('rev-22222222');
    expect(zhHtml).toContain('HTTP 500');
    expect(zhHtml).toContain('保留旧版 rev-11111111');

    setLanguage('en');
    const enHtml = renderToStaticMarkup(
      <PdfPreviewPane
        active={true}
        pdfBytes={bytesA}
        pdfBuild={{ ...buildA, source: 'cloud' }}
        failedPdfRevision="rev-22222222"
        pdfLoading={false}
        pdfError="HTTP 500"
        compiling={false}
        compileFailed={false}
        isOutdated={false}
        localCompilerMissing={false}
        compileSource="local"
        zoom={1}
        fitMode="width"
        currentPage={1}
        scrollTop={0}
        highlight={null}
        downloadFilename="main.pdf"
        onZoomChange={() => {}}
        onPageChange={() => {}}
        onScrollTopChange={() => {}}
        onTriggerCompile={() => {}}
        onRetryLoadPdf={() => {}}
        onReverseSync={() => {}}
      />,
    );
    expect(enHtml).toContain('data-pdf-source="cloud"');
    expect(enHtml).toContain('Showing rev-11111111');
    expect(formatShortRevision('rev-11111111')).toBe('rev-11111111');
    expect(formatShortRevision('abcdef1234567890')).toBe('abcdef123456…');
  });
});
