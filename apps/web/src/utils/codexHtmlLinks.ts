import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString } from 'mdast-util-to-string';
import type { SessionMirrorEvent } from '../types/muho';
import { terminalHtmlPath } from './openHtml';

type MarkdownNode = ReturnType<typeof fromMarkdown>['children'][number];

// Codex can draw an underlined document title without emitting an OSC 8 destination.
// Only use unambiguous Markdown links from assistant messages in the current session.
export function codexHtmlLinks(turns: SessionMirrorEvent[]): Map<string, string> {
  const targets = new Map<string, string>();
  const conflicts = new Set<string>();
  function visit(node: MarkdownNode) {
    if (node.type === 'link') {
      const label = toString(node).trim().replace(/\s+/g, ' ');
      if (!label) return;
      if (!terminalHtmlPath(node.url) || (targets.has(label) && targets.get(label) !== node.url)) {
        conflicts.add(label);
      } else {
        targets.set(label, node.url);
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
