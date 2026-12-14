import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import latex from 'highlight.js/lib/languages/latex';
import makefile from 'highlight.js/lib/languages/makefile';
import markdown from 'highlight.js/lib/languages/markdown';
import plaintext from 'highlight.js/lib/languages/plaintext';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

let registered = false;

function ensureLanguagesRegistered(): void {
  if (registered) return;
  registered = true;
  hljs.registerLanguage('typescript', typescript);
  hljs.registerLanguage('javascript', javascript);
  hljs.registerLanguage('python', python);
  hljs.registerLanguage('rust', rust);
  hljs.registerLanguage('go', go);
  hljs.registerLanguage('c', c);
  hljs.registerLanguage('cpp', cpp);
  hljs.registerLanguage('java', java);
  hljs.registerLanguage('bash', bash);
  hljs.registerLanguage('json', json);
  hljs.registerLanguage('yaml', yaml);
  hljs.registerLanguage('ini', ini);
  hljs.registerLanguage('xml', xml);
  hljs.registerLanguage('css', css);
  hljs.registerLanguage('sql', sql);
  hljs.registerLanguage('markdown', markdown);
  hljs.registerLanguage('diff', diff);
  hljs.registerLanguage('dockerfile', dockerfile);
  hljs.registerLanguage('makefile', makefile);
  hljs.registerLanguage('latex', latex);
  hljs.registerLanguage('plaintext', plaintext);
}

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  rs: 'rust',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  toml: 'ini',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  md: 'markdown',
  mdx: 'markdown',
  tex: 'latex',
  text: 'plaintext',
  txt: 'plaintext',
};

function resolveRegisteredLanguage(lang?: string): string | null {
  if (!lang) return null;
  const cleaned = lang.trim().toLowerCase();
  if (!cleaned) return null;
  const canonical = LANGUAGE_ALIASES[cleaned] ?? cleaned;
  ensureLanguagesRegistered();
  return hljs.getLanguage(canonical) ? canonical : null;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Highlights code using only our curated highlight.js core language subset.
 * Always escapes raw input (safe HTML spans only) and gracefully falls back
 * to plain escaped text for unknown languages or very long lines.
 */
export function highlightCodeToSafeHtml(code: string, language?: string): string {
  const resolved = resolveRegisteredLanguage(language);
  if (!resolved || resolved === 'plaintext') {
    return escapeHtml(code);
  }
  try {
    return hljs.highlight(code, { language: resolved, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(code);
  }
}

/**
 * Splits highlighted HTML produced by highlight.js into balanced per-line HTML strings
 * so multi-line comments or strings retain proper `<span class="hljs-...">` tags on each line.
 */
export function highlightLinesToSafeHtml(code: string, language?: string): string[] {
  const rawLines = code.split(/\r?\n/);
  const resolved = resolveRegisteredLanguage(language);
  // Skip syntax parser for minified/extreme-width files to keep rendering instantaneous
  if (!resolved || resolved === 'plaintext' || code.length > 260_000) {
    return rawLines.map(escapeHtml);
  }

  let html: string;
  try {
    html = hljs.highlight(code, { language: resolved, ignoreIllegals: true }).value;
  } catch {
    return rawLines.map(escapeHtml);
  }

  const lines: string[] = [];
  const openTags: string[] = [];
  const rawHtmlLines = html.split(/\r?\n/);
  const tagRegex = /<\/?span(?:\s+[^>]*)?>/g;

  for (const segment of rawHtmlLines) {
    const prefix = openTags.join('');
    let match: RegExpExecArray | null;
    tagRegex.lastIndex = 0;
    while ((match = tagRegex.exec(segment)) !== null) {
      const token = match[0];
      if (token.startsWith('</')) {
        openTags.pop();
      } else {
        openTags.push(token);
      }
    }
    const suffix = '</span>'.repeat(openTags.length);
    lines.push(`${prefix}${segment}${suffix}`);
  }

  return lines;
}
