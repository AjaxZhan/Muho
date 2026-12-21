import { describe, expect, test } from 'bun:test';
import {
  buildImageCandidatePaths,
  convertObsidianImageEmbeds,
  parseMarkdownImageWidthTitle,
} from './markdownImageUtils';

describe('markdownImageUtils', () => {
  test('converts Obsidian raster image embeds with spaces, alt text, and width', () => {
    expect(convertObsidianImageEmbeds('![[02-deepseek-vs-ovsa.png]] 图 2：对照')).toBe(
      '![02-deepseek-vs-ovsa.png](02-deepseek-vs-ovsa.png) 图 2：对照',
    );
    expect(convertObsidianImageEmbeds('![[Pasted image (1).webp|600]]')).toBe(
      '![Pasted image (1).webp](Pasted%20image%20%281%29.webp "muho-w:600")',
    );
    expect(convertObsidianImageEmbeds('![[dir/arch.jpg|架构图|480]]')).toBe(
      '![架构图](dir/arch.jpg "muho-w:480")',
    );
    expect(convertObsidianImageEmbeds('![[dir/arch.jpeg|架构图]]')).toBe(
      '![架构图](dir/arch.jpeg)',
    );
  });

  test('skips fenced code blocks, inline code spans, and non-image wikilinks', () => {
    const md = [
      'Inline `![[skip.png]]` stays raw.',
      '```markdown',
      '![[inside-fence.png]]',
      '```',
      'Note link ![[My Note]] stays raw.',
      'Real ![[ok.png]] converts.',
    ].join('\n');
    const out = convertObsidianImageEmbeds(md);
    expect(out).toContain('`![[skip.png]]`');
    expect(out).toContain('![[inside-fence.png]]');
    expect(out).toContain('![[My Note]]');
    expect(out).toContain('![ok.png](ok.png)');
  });

  test('builds sandbox-safe fallback candidates for bare image filenames', () => {
    const sandbox = buildImageCandidatePaths('02-deepseek-vs-ovsa.png', 'notes/report.md', false);
    expect(sandbox[0]).toBe('notes/02-deepseek-vs-ovsa.png');
    expect(sandbox[1]).toBe('notes/assets/report/02-deepseek-vs-ovsa.png');
    expect(sandbox).toContain('notes/report.assets/02-deepseek-vs-ovsa.png');
    expect(sandbox).toContain('notes/assets/02-deepseek-vs-ovsa.png');
    expect(sandbox).toContain('assets/02-deepseek-vs-ovsa.png');

    // Matches Obsidian per-note subfolder layout with Unicode names
    const ov = buildImageCandidatePaths(
      '05-prompt-layers-prefix-cache.png',
      '专题/OpenViking/OpenViking-SuperAgent-架构解读.md',
      false,
    );
    expect(ov[1]).toBe(
      '专题/OpenViking/assets/OpenViking-SuperAgent-架构解读/05-prompt-layers-prefix-cache.png',
    );

    // Root-level file must not escape sandbox via `../assets`
    const atRoot = buildImageCandidatePaths('img.png', 'report.md', false);
    expect(atRoot[0]).toBe('img.png');
    expect(atRoot).toContain('assets/report/img.png');
    expect(atRoot).toContain('assets/img.png');
    expect(atRoot.some((p) => p.includes('..'))).toBe(false);

    // Explicit relative path keeps exact candidate only
    const explicit = buildImageCandidatePaths('./sub/img.png', 'notes/report.md', false);
    expect(explicit).toEqual(['notes/sub/img.png']);
  });

  test('parses muho-w title safely', () => {
    expect(parseMarkdownImageWidthTitle('muho-w:600')).toBe(600);
    expect(parseMarkdownImageWidthTitle('muho-w:10')).toBeUndefined();
    expect(parseMarkdownImageWidthTitle('plain title')).toBeUndefined();
  });
});
