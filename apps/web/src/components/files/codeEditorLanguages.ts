import { LanguageDescription, StreamLanguage } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { cpp } from '@codemirror/lang-cpp';
import { css } from '@codemirror/lang-css';
import { go } from '@codemirror/lang-go';
import { html } from '@codemirror/lang-html';
import { java } from '@codemirror/lang-java';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { sql } from '@codemirror/lang-sql';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import { csharp, dart, kotlin, objectiveC, scala } from '@codemirror/legacy-modes/mode/clike';
import { diff } from '@codemirror/legacy-modes/mode/diff';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { lua } from '@codemirror/legacy-modes/mode/lua';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { r } from '@codemirror/legacy-modes/mode/r';
import { ruby } from '@codemirror/legacy-modes/mode/ruby';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { swift } from '@codemirror/legacy-modes/mode/swift';
import { toml } from '@codemirror/legacy-modes/mode/toml';

export interface ResolvedEditorLanguage {
  id: string;
  label: string;
  extension: Extension;
}

const shellLang = StreamLanguage.define(shell);
const tomlLang = StreamLanguage.define(toml);
const propertiesLang = StreamLanguage.define(properties);
const dockerLang = StreamLanguage.define(dockerFile);
const diffLang = StreamLanguage.define(diff);
const latexLang = StreamLanguage.define(stex);
const rubyLang = StreamLanguage.define(ruby);
const luaLang = StreamLanguage.define(lua);
const swiftLang = StreamLanguage.define(swift);
const rLang = StreamLanguage.define(r);
const kotlinLang = StreamLanguage.define(kotlin);
const scalaLang = StreamLanguage.define(scala);
const csharpLang = StreamLanguage.define(csharp);
const dartLang = StreamLanguage.define(dart);
const objcLang = StreamLanguage.define(objectiveC);

/**
 * Nested fenced code block languages for Markdown editing so ```ts / ```py / ```rust
 * blocks highlight live inside Markdown documents.
 */
const MARKDOWN_CODE_LANGUAGES: LanguageDescription[] = [
  LanguageDescription.of({
    name: 'TypeScript',
    alias: ['ts', 'typescript', 'mts', 'cts'],
    support: javascript({ typescript: true }),
  }),
  LanguageDescription.of({
    name: 'TSX',
    alias: ['tsx'],
    support: javascript({ typescript: true, jsx: true }),
  }),
  LanguageDescription.of({
    name: 'JavaScript',
    alias: ['js', 'javascript', 'mjs', 'cjs'],
    support: javascript(),
  }),
  LanguageDescription.of({
    name: 'JSX',
    alias: ['jsx'],
    support: javascript({ jsx: true }),
  }),
  LanguageDescription.of({
    name: 'Python',
    alias: ['py', 'python', 'py3'],
    support: python(),
  }),
  LanguageDescription.of({
    name: 'Rust',
    alias: ['rs', 'rust'],
    support: rust(),
  }),
  LanguageDescription.of({
    name: 'Go',
    alias: ['go', 'golang'],
    support: go(),
  }),
  LanguageDescription.of({
    name: 'C++',
    alias: ['c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'c++'],
    support: cpp(),
  }),
  LanguageDescription.of({
    name: 'Java',
    alias: ['java'],
    support: java(),
  }),
  LanguageDescription.of({
    name: 'JSON',
    alias: ['json', 'jsonc', 'jsonl'],
    support: json(),
  }),
  LanguageDescription.of({
    name: 'YAML',
    alias: ['yaml', 'yml'],
    support: yaml(),
  }),
  LanguageDescription.of({
    name: 'HTML',
    alias: ['html', 'htm'],
    support: html(),
  }),
  LanguageDescription.of({
    name: 'XML',
    alias: ['xml', 'svg'],
    support: xml(),
  }),
  LanguageDescription.of({
    name: 'CSS',
    alias: ['css', 'scss', 'less'],
    support: css(),
  }),
  LanguageDescription.of({
    name: 'SQL',
    alias: ['sql', 'postgres', 'sqlite', 'mysql'],
    support: sql(),
  }),
  LanguageDescription.of({
    name: 'Shell',
    alias: ['sh', 'bash', 'zsh', 'shell', 'console'],
    load: async () => ({ extension: shellLang } as never),
  }),
  LanguageDescription.of({
    name: 'TOML',
    alias: ['toml'],
    load: async () => ({ extension: tomlLang } as never),
  }),
  LanguageDescription.of({
    name: 'Diff',
    alias: ['diff', 'patch'],
    load: async () => ({ extension: diffLang } as never),
  }),
];

function resolveById(id: string): ResolvedEditorLanguage {
  switch (id) {
    case 'tsx':
      return { id: 'tsx', label: 'TSX', extension: javascript({ typescript: true, jsx: true }) };
    case 'typescript':
      return { id: 'typescript', label: 'TypeScript', extension: javascript({ typescript: true }) };
    case 'jsx':
      return { id: 'jsx', label: 'JSX', extension: javascript({ jsx: true }) };
    case 'javascript':
      return { id: 'javascript', label: 'JavaScript', extension: javascript() };
    case 'python':
      return { id: 'python', label: 'Python', extension: python() };
    case 'rust':
      return { id: 'rust', label: 'Rust', extension: rust() };
    case 'go':
      return { id: 'go', label: 'Go', extension: go() };
    case 'c':
      return { id: 'c', label: 'C', extension: cpp() };
    case 'cpp':
      return { id: 'cpp', label: 'C++', extension: cpp() };
    case 'java':
      return { id: 'java', label: 'Java', extension: java() };
    case 'json':
      return { id: 'json', label: 'JSON', extension: json() };
    case 'yaml':
      return { id: 'yaml', label: 'YAML', extension: yaml() };
    case 'toml':
      return { id: 'toml', label: 'TOML', extension: tomlLang };
    case 'html':
      return { id: 'html', label: 'HTML', extension: html() };
    case 'xml':
      return { id: 'xml', label: 'XML', extension: xml() };
    case 'svg':
      return { id: 'svg', label: 'SVG', extension: xml() };
    case 'css':
      return { id: 'css', label: 'CSS', extension: css() };
    case 'scss':
      return { id: 'scss', label: 'SCSS', extension: css() };
    case 'markdown':
      return {
        id: 'markdown',
        label: 'Markdown',
        extension: markdown({
          base: markdownLanguage,
          codeLanguages: MARKDOWN_CODE_LANGUAGES,
        }),
      };
    case 'sql':
      return { id: 'sql', label: 'SQL', extension: sql() };
    case 'bash':
    case 'shell':
      return { id: 'shell', label: 'Shell', extension: shellLang };
    case 'dockerfile':
      return { id: 'dockerfile', label: 'Dockerfile', extension: dockerLang };
    case 'makefile':
      return { id: 'makefile', label: 'Makefile', extension: shellLang };
    case 'ini':
    case 'properties':
      return { id: 'ini', label: 'Config', extension: propertiesLang };
    case 'diff':
      return { id: 'diff', label: 'Diff', extension: diffLang };
    case 'latex':
      return { id: 'latex', label: 'LaTeX', extension: latexLang };
    case 'ruby':
      return { id: 'ruby', label: 'Ruby', extension: rubyLang };
    case 'lua':
      return { id: 'lua', label: 'Lua', extension: luaLang };
    case 'swift':
      return { id: 'swift', label: 'Swift', extension: swiftLang };
    case 'r':
      return { id: 'r', label: 'R', extension: rLang };
    case 'kotlin':
      return { id: 'kotlin', label: 'Kotlin', extension: kotlinLang };
    case 'scala':
      return { id: 'scala', label: 'Scala', extension: scalaLang };
    case 'csharp':
      return { id: 'csharp', label: 'C#', extension: csharpLang };
    case 'dart':
      return { id: 'dart', label: 'Dart', extension: dartLang };
    case 'objc':
      return { id: 'objc', label: 'Objective-C', extension: objcLang };
    default:
      return { id: 'plaintext', label: 'Plain Text', extension: [] };
  }
}

/**
 * Resolves the best CodeMirror 6 language extension & human-readable label
 * from filename first (for exact TSX/JSX/TOML/HTML/SVG distinction) and falls
 * back to the backend-inferred language hint.
 */
export function resolveEditorLanguage(
  filename?: string,
  fallbackLang?: string,
): ResolvedEditorLanguage {
  const base = (filename ?? '').split('/').pop()?.toLowerCase() ?? '';
  if (base) {
    if (base === 'dockerfile' || base.startsWith('dockerfile.') || base.endsWith('.dockerfile')) {
      return resolveById('dockerfile');
    }
    if (base === 'makefile' || base === 'gnumakefile' || base.endsWith('.mk')) {
      return resolveById('makefile');
    }
    if (base === 'gemfile' || base === 'rakefile') {
      return resolveById('ruby');
    }
    if (
      base === '.env' ||
      base.startsWith('.env.') ||
      base === '.gitignore' ||
      base === '.dockerignore' ||
      base === '.npmrc' ||
      base === '.editorconfig'
    ) {
      return resolveById('ini');
    }
    if (base === '.bashrc' || base === '.zshrc' || base === '.profile' || base === '.bash_profile') {
      return resolveById('shell');
    }

    const dotIdx = base.lastIndexOf('.');
    if (dotIdx !== -1 && dotIdx < base.length - 1) {
      const ext = base.slice(dotIdx + 1);
      switch (ext) {
        case 'tsx':
          return resolveById('tsx');
        case 'ts':
        case 'mts':
        case 'cts':
          return resolveById('typescript');
        case 'jsx':
          return resolveById('jsx');
        case 'js':
        case 'mjs':
        case 'cjs':
          return resolveById('javascript');
        case 'py':
        case 'pyi':
        case 'pyw':
          return resolveById('python');
        case 'rs':
          return resolveById('rust');
        case 'go':
          return resolveById('go');
        case 'c':
        case 'h':
          return resolveById('c');
        case 'cc':
        case 'cpp':
        case 'cxx':
        case 'hpp':
        case 'hh':
        case 'cu':
        case 'cuh':
          return resolveById('cpp');
        case 'java':
          return resolveById('java');
        case 'json':
        case 'jsonc':
        case 'jsonl':
        case 'excalidraw':
          return resolveById('json');
        case 'yml':
        case 'yaml':
          return resolveById('yaml');
        case 'toml':
          return resolveById('toml');
        case 'html':
        case 'htm':
        case 'vue':
        case 'svelte':
          return resolveById('html');
        case 'svg':
          return resolveById('svg');
        case 'xml':
        case 'plist':
        case 'xhtml':
          return resolveById('xml');
        case 'css':
          return resolveById('css');
        case 'scss':
        case 'sass':
        case 'less':
          return resolveById('scss');
        case 'md':
        case 'markdown':
        case 'mdx':
          return resolveById('markdown');
        case 'sql':
          return resolveById('sql');
        case 'sh':
        case 'bash':
        case 'zsh':
        case 'fish':
          return resolveById('shell');
        case 'ini':
        case 'cfg':
        case 'conf':
        case 'properties':
        case 'env':
          return resolveById('ini');
        case 'diff':
        case 'patch':
          return resolveById('diff');
        case 'tex':
        case 'bib':
        case 'sty':
        case 'cls':
          return resolveById('latex');
        case 'rb':
          return resolveById('ruby');
        case 'lua':
          return resolveById('lua');
        case 'swift':
          return resolveById('swift');
        case 'r':
          return resolveById('r');
        case 'kt':
        case 'kts':
          return resolveById('kotlin');
        case 'scala':
        case 'sc':
          return resolveById('scala');
        case 'cs':
          return resolveById('csharp');
        case 'dart':
          return resolveById('dart');
        case 'm':
        case 'mm':
          return resolveById('objc');
        default:
          break;
      }
    }
  }

  if (fallbackLang) {
    return resolveById(fallbackLang.trim().toLowerCase());
  }
  return resolveById('plaintext');
}

/**
 * Infers the dominant indentation string (`\t`, 2 spaces, or 4 spaces)
 * from the leading whitespace of the first ~100 lines.
 */
export function detectIndentUnit(content: string): string {
  const lines = content.split(/\r?\n/, 100);
  let tabLines = 0;
  let twoSpaceLines = 0;
  let fourSpaceLines = 0;

  for (const line of lines) {
    if (!line || line.trim().length === 0) continue;
    if (line.startsWith('\t')) {
      tabLines += 1;
    } else if (line.startsWith('    ') && !line.startsWith('      ')) {
      fourSpaceLines += 1;
    } else if (line.startsWith('  ') && !line.startsWith('    ')) {
      twoSpaceLines += 1;
    }
  }

  if (tabLines > twoSpaceLines && tabLines > fourSpaceLines && tabLines >= 2) {
    return '\t';
  }
  if (fourSpaceLines > twoSpaceLines && fourSpaceLines >= 2) {
    return '    ';
  }
  return '  ';
}
