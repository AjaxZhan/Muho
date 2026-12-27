import { describe, expect, test } from 'bun:test';
import {
  buildRemoteInspectCommand,
  extractHrefAnchor,
  formatByteSize,
  getAncestorDirPaths,
  isRemoteFileContext,
  isSafeExternalHref,
  isSensitiveFilename,
  MAX_LOCAL_SERVER_DOWNLOAD_BYTES,
  MAX_REMOTE_NODE_DOWNLOAD_BYTES,
  maxDownloadBytesForMachine,
  resolveRelativeExternalPath,
  resolveRelativeSandboxPath,
  resolveTerminalPathToMissionFile,
  splitPathAndLine,
} from './fileSandbox';
import {
  highlightCodeToSafeHtml,
  highlightLinesToSafeHtml,
} from '../components/files/highlightEngine';

describe('ADR-0012 fileSandbox & highlightEngine utilities', () => {
  test('splitPathAndLine parses plain paths, :line, :line:col, :line-end, and #L line/range fragments', () => {
    expect(splitPathAndLine('docs/adr/0012.md')).toEqual({ path: 'docs/adr/0012.md' });
    expect(splitPathAndLine('src/App.tsx:42')).toEqual({ path: 'src/App.tsx', line: 42 });
    expect(splitPathAndLine('src/App.tsx:42:12')).toEqual({ path: 'src/App.tsx', line: 42 });
    expect(splitPathAndLine('src/App.tsx:42-58')).toEqual({ path: 'src/App.tsx', line: 42 });
    expect(splitPathAndLine('`packages/core/src/index.ts:7`')).toEqual({
      path: 'packages/core/src/index.ts',
      line: 7,
    });
    expect(splitPathAndLine('专题/OpenViking/OpenViking-SuperAgent-架构解读.md#L285-L298')).toEqual({
      path: '专题/OpenViking/OpenViking-SuperAgent-架构解读.md',
      line: 285,
    });
    expect(splitPathAndLine('docs/guide.md#L12')).toEqual({ path: 'docs/guide.md', line: 12 });
    expect(splitPathAndLine('docs/guide.md#L12C4-L20C9')).toEqual({
      path: 'docs/guide.md',
      line: 12,
    });
  });

  test('resolveRelativeSandboxPath resolves nested links and rejects root escapes', () => {
    expect(resolveRelativeSandboxPath('docs/adr/0012.md', './0011.md')).toBe('docs/adr/0011.md');
    expect(resolveRelativeSandboxPath('docs/adr/0012.md', '../architecture/06.md#sec')).toBe(
      'docs/architecture/06.md',
    );
    expect(resolveRelativeSandboxPath('docs/adr/0012.md', '../../../etc/passwd')).toBeNull();
    expect(resolveRelativeSandboxPath('README.md', '/etc/passwd')).toBeNull();
    expect(resolveRelativeSandboxPath('README.md', 'javascript:alert(1)')).toBeNull();
  });

  test('isSafeExternalHref allows http/https/mailto and blocks javascript/data/vbscript', () => {
    expect(isSafeExternalHref('https://example.com/a')).toBe(true);
    expect(isSafeExternalHref('http://127.0.0.1:3721')).toBe(true);
    expect(isSafeExternalHref('mailto:test@example.com')).toBe(true);
    expect(isSafeExternalHref('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalHref('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeExternalHref('vbscript:msgbox(1)')).toBe(false);
  });

  test('resolveTerminalPathToMissionFile matches node workspace, shared/, and rejects outside paths', () => {
    const node = {
      id: 'developer',
      workspace: {
        path: '/Users/dev/tools/muho',
        effectivePath: '/Users/dev/tools/muho',
        description: 'main',
      },
    };

    expect(resolveTerminalPathToMissionFile({
      rawTarget: 'file://gpu/Users/dev/tools/muho/docs/plan%20C.md#L23',
      missionId: 'Muho-Dev',
      node,
    })).toEqual({ kind: 'sandbox', scope: 'node:developer', relPath: 'docs/plan C.md', line: 23 });
    expect(resolveTerminalPathToMissionFile({
      rawTarget: '~/.muho/missions/Muho-Dev/shared/',
      missionId: 'Muho-Dev',
      node,
    })).toMatchObject({ kind: 'sandbox', scope: 'shared', relPath: '' });

    // Relative path with line number
    expect(
      resolveTerminalPathToMissionFile({
        rawTarget: 'apps/web/src/App.tsx:128:4',
        missionId: 'Muho-Dev',
        node,
      }),
    ).toEqual({
      kind: 'sandbox',
      scope: 'node:developer',
      relPath: 'apps/web/src/App.tsx',
      line: 128,
    });

    // Absolute path inside node workspace
    expect(
      resolveTerminalPathToMissionFile({
        rawTarget: 'file:///Users/dev/tools/muho/docs/README.md:10',
        missionId: 'Muho-Dev',
        node,
      }),
    ).toEqual({
      kind: 'sandbox',
      scope: 'node:developer',
      relPath: 'docs/README.md',
      line: 10,
    });

    // Absolute path inside Mission shared/
    expect(
      resolveTerminalPathToMissionFile({
        rawTarget: '/Users/dev/.muho/missions/Muho-Dev/shared/reports/final.md:5',
        missionId: 'Muho-Dev',
        node,
      }),
    ).toEqual({
      kind: 'sandbox',
      scope: 'shared',
      relPath: 'reports/final.md',
      line: 5,
    });

    // Home-relative ~/.muho/missions/<id>/shared/... path
    expect(
      resolveTerminalPathToMissionFile({
        rawTarget: '~/.muho/missions/Muho-Dev/shared/kanban/KB-01.yaml:3',
        missionId: 'Muho-Dev',
        node,
      }),
    ).toEqual({
      kind: 'sandbox',
      scope: 'shared',
      relPath: 'kanban/KB-01.yaml',
      line: 3,
    });

    // Explicit external paths (/tmp/..., ~/...) resolve as single-file external previews
    expect(
      resolveTerminalPathToMissionFile({
        rawTarget: '/tmp/agent-report.md:22',
        missionId: 'Muho-Dev',
        node,
      }),
    ).toEqual({
      kind: 'external',
      scope: 'node:developer',
      externalPath: '/tmp/agent-report.md',
      line: 22,
    });
    expect(
      resolveTerminalPathToMissionFile({
        rawTarget: '~/.gemini/antigravity-cli/brain/123/plan.md',
        missionId: 'Muho-Dev',
        node,
      }),
    ).toEqual({
      kind: 'external',
      scope: 'node:developer',
      externalPath: '~/.gemini/antigravity-cli/brain/123/plan.md',
      line: undefined,
    });

    // Relative external links resolve against absolute and ~/ external file directories (P2-4)
    expect(resolveRelativeExternalPath('/tmp/notes/report.md', './chart.png')).toBe(
      '/tmp/notes/chart.png',
    );
    expect(resolveRelativeExternalPath('/tmp/notes/report.md', '../other.md#s1')).toBe(
      '/tmp/other.md',
    );
    expect(resolveRelativeExternalPath('~/.gemini/brain/123/plan.md', './fig.png')).toBe(
      '~/.gemini/brain/123/fig.png',
    );

    // Exact node workspace root or shared/ directory stays sandbox (P2-2)
    expect(
      resolveTerminalPathToMissionFile({
        rawTarget: '/Users/dev/tools/muho',
        missionId: 'Muho-Dev',
        node,
      }),
    ).toEqual({
      kind: 'sandbox',
      scope: 'node:developer',
      relPath: '',
      line: undefined,
    });
    expect(
      resolveTerminalPathToMissionFile({
        rawTarget: '/Users/dev/.muho/missions/Muho-Dev/shared',
        missionId: 'Muho-Dev',
        node,
      }),
    ).toEqual({
      kind: 'sandbox',
      scope: 'shared',
      relPath: '',
      line: undefined,
    });

    // Relative escapes & HTTP URLs still return null
    expect(
      resolveTerminalPathToMissionFile({
        rawTarget: '../../outside.txt',
        missionId: 'Muho-Dev',
        node,
      }),
    ).toBeNull();
    expect(
      resolveTerminalPathToMissionFile({
        rawTarget: 'https://github.com/AjaxZhan/muho',
        missionId: 'Muho-Dev',
        node,
      }),
    ).toBeNull();
  });

  test('getAncestorDirPaths, isSensitiveFilename, formatByteSize, buildRemoteInspectCommand work cleanly', () => {
    expect(getAncestorDirPaths('docs/adr/0012.md')).toEqual(['', 'docs', 'docs/adr']);
    expect(getAncestorDirPaths('README.md')).toEqual(['']);

    expect(isSensitiveFilename('.env')).toBe(true);
    expect(isSensitiveFilename('.env.local')).toBe(true);
    expect(isSensitiveFilename('.env.example')).toBe(false);
    expect(isSensitiveFilename('keys/id_ed25519')).toBe(true);
    expect(isSensitiveFilename('cert.pem')).toBe(true);
    expect(isSensitiveFilename('README.md')).toBe(false);

    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(512 * 1024)).toBe('512 KiB');
    expect(formatByteSize(2.5 * 1024 * 1024)).toBe('2.5 MiB');

    expect(buildRemoteInspectCommand('local', '/tmp/a.log')).toBe("less -- '/tmp/a.log'");
    expect(buildRemoteInspectCommand('gpu-box', '/data/run.log')).toBe(
      `ssh gpu-box 'less -- '"'"'/data/run.log'"'"''`,
    );
    // Paths with spaces & shell metacharacters are strictly single-quoted for remote shell safety (P1-5)
    const trickyCmd = buildRemoteInspectCommand('gpu-box', '/data/my dir; rm -rf /$(id).log');
    expect(trickyCmd).not.toContain('"less ');
    expect(trickyCmd).toContain('ssh gpu-box ');

    // URL-encoded CJK heading anchors decode cleanly (P2-2)
    expect(extractHrefAnchor('#1-%E8%83%8C%E6%99%AF')).toBe('1-背景');
    expect(extractHrefAnchor('./06-web-api.md#3-%E5%AE%89%E5%85%A8')).toBe('3-安全');
    expect(extractHrefAnchor('./plain.md')).toBeUndefined();

    // Remote file detection for SSH/Direct remote servers and remote execution machines
    expect(isRemoteFileContext('local', false)).toBe(false);
    expect(isRemoteFileContext(undefined, false)).toBe(false);
    expect(isRemoteFileContext('local', true)).toBe(true);
    expect(isRemoteFileContext('gpu-box', false)).toBe(true);
    expect(isRemoteFileContext('gpu-box', true)).toBe(true);

    expect(maxDownloadBytesForMachine('local')).toBe(MAX_LOCAL_SERVER_DOWNLOAD_BYTES);
    expect(maxDownloadBytesForMachine('gpu-box')).toBe(MAX_REMOTE_NODE_DOWNLOAD_BYTES);
  });

  test('highlightEngine escapes raw HTML/XSS payloads and preserves balanced multi-line spans', () => {
    const xssPayload = '<script>alert("xss")</script>';
    const highlightedPlain = highlightCodeToSafeHtml(xssPayload, 'plaintext');
    expect(highlightedPlain).not.toContain('<script>');
    expect(highlightedPlain).toContain('&lt;script&gt;');

    const highlightedTs = highlightCodeToSafeHtml(`const x = "${xssPayload}";`, 'typescript');
    expect(highlightedTs).not.toContain('<script>');
    expect(highlightedTs).toContain('&lt;script&gt;');

    const multiline = highlightLinesToSafeHtml('/* line1\nline2 */\nconst a = 1;', 'typescript');
    expect(multiline.length).toBe(3);
    expect(multiline[0]).toContain('hljs-comment');
    expect(multiline[1]).toContain('hljs-comment');
    expect(multiline[2]).toContain('hljs-keyword');
  });
});
