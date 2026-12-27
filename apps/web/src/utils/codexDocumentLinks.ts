import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString } from 'mdast-util-to-string';
import type { SessionMirrorEvent } from '../types/muho';
import { resolveRelativeSandboxPath, splitPathAndLine } from './fileSandbox';

type MarkdownNode = ReturnType<typeof fromMarkdown>['children'][number];

// Codex may render only the underlined Markdown title in the PTY. Directories
// and extensionless files are valid destinations too. Leave URLs to Codex.
function documentTarget(href: string): string | null {
  const { path, line } = splitPathAndLine(href);
  const target = path.split(/[?#]/, 1)[0] ?? '';
  if (!target || target.startsWith('//') || target.includes('\0')) return null;
  const suffix = line ? `#L${line}` : '';
  if (/^file:\/\//i.test(target)) return target + suffix;
  if (/^(?:\/|~\/|[a-z]:[\\/])/i.test(target)) {
    try {
      const decoded = decodeURIComponent(target);
      return decoded.includes('\0') ? null : decoded + suffix;
    } catch {
      return null;
    }
  }
  // Relative paths are decoded by the Files viewer.
  return resolveRelativeSandboxPath('', target) ? target + suffix : null;
}

export function codexDocumentLinks(turns: SessionMirrorEvent[]): Map<string, string> {
  const targets = new Map<string, string>();
  const conflicts = new Set<string>();
  function visit(node: MarkdownNode) {
    if (node.type === 'link') {
      const label = toString(node).trim().replace(/\s+/g, ' ');
      if (!label) return;
      const target = documentTarget(node.url);
      if (!target || (targets.has(label) && targets.get(label) !== target)) {
        conflicts.add(label);
      } else {
        targets.set(label, target);
      }
    } else if ('children' in node) {
      node.children.forEach(visit);
    }
  }
  for (const turn of turns) {
    if (turn.type !== 'assistant' || !turn.summary?.includes('](')) continue;
    fromMarkdown(turn.summary).children.forEach(visit);
  }
  for (const label of conflicts) targets.delete(label);
  return targets;
}
