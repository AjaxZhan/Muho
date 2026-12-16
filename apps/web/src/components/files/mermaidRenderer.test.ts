import { describe, expect, test } from 'bun:test';
import { isDarkTheme } from '../ThemePicker';
import type { ThemeId } from '../../types/muho';
import {
  extractSvgViewBoxWidth,
  isMermaidLanguage,
  MAX_MERMAID_SOURCE_BYTES,
  normalizeThemeId,
  renderMermaidDiagram,
  resolveMermaidThemeConfig,
  sanitizeMermaidSvg,
} from './mermaidRenderer';

describe('mermaidRenderer', () => {
  test('isMermaidLanguage matches mermaid fence identifiers case-insensitively', () => {
    expect(isMermaidLanguage('mermaid')).toBe(true);
    expect(isMermaidLanguage('Mermaid')).toBe(true);
    expect(isMermaidLanguage('  MERMAID  ')).toBe(true);
    expect(isMermaidLanguage('typescript')).toBe(false);
    expect(isMermaidLanguage('mermaid-extra')).toBe(false);
    expect(isMermaidLanguage('')).toBe(false);
    expect(isMermaidLanguage(undefined)).toBe(false);
    expect(isMermaidLanguage(null)).toBe(false);
  });

  test('normalizeThemeId tolerates unknown or missing values', () => {
    expect(normalizeThemeId('obsidian')).toBe('obsidian');
    expect(normalizeThemeId('paper')).toBe('paper');
    expect(normalizeThemeId('espresso')).toBe('espresso');
    expect(normalizeThemeId('nordic')).toBe('nordic');
    expect(normalizeThemeId('porcelain')).toBe('porcelain');
    expect(normalizeThemeId('unknown-future-theme')).toBe('porcelain');
    expect(normalizeThemeId(null)).toBe('porcelain');
    expect(normalizeThemeId(undefined)).toBe('porcelain');
  });

  test('resolveMermaidThemeConfig enforces strict security across all 5 Muho themes', () => {
    const themes: ThemeId[] = ['porcelain', 'paper', 'obsidian', 'espresso', 'nordic'];
    for (const theme of themes) {
      const config = resolveMermaidThemeConfig(theme);
      expect(config.startOnLoad).toBe(false);
      expect(config.securityLevel).toBe('strict');
      expect(config.suppressErrorRendering).toBe(true);
      expect(config.theme).toBe('base');
      expect(config.themeVariables?.darkMode).toBe(isDarkTheme(theme));
    }
  });

  test('sanitizeMermaidSvg preserves valid Mermaid SVG and strips XSS vectors', () => {
    const validSvg =
      '<svg id="m1" viewBox="0 0 420 180"><style>.node{fill:#fff;}</style><g><foreignObject width="80" height="24"><div>Node A</div></foreignObject></g></svg>';
    expect(sanitizeMermaidSvg(validSvg)).toBe(validSvg);

    const dirtySvg =
      '<svg viewBox="0 0 100 100" onload="alert(1)"><script>alert(2)</script><a xlink:href="javascript:alert(3)" href="vbscript:msgbox(1)"><rect onclick="evil()" width="10" height="10" /></a></svg>';
    const cleaned = sanitizeMermaidSvg(dirtySvg);
    expect(cleaned).not.toContain('<script');
    expect(cleaned).not.toContain('onload=');
    expect(cleaned).not.toContain('onclick=');
    expect(cleaned).not.toContain('javascript:');
    expect(cleaned).not.toContain('vbscript:');
    expect(cleaned).toContain('<rect');

    expect(() => sanitizeMermaidSvg('<div>not an svg</div>')).toThrow();
    expect(() => sanitizeMermaidSvg('')).toThrow();
  });

  test('extractSvgViewBoxWidth reads viewBox or width attribute safely', () => {
    expect(extractSvgViewBoxWidth('<svg viewBox="0 0 640.5 320"></svg>')).toBe(640.5);
    expect(extractSvgViewBoxWidth('<svg viewBox="-10 -5 480 200"></svg>')).toBe(480);
    expect(extractSvgViewBoxWidth('<svg width="312px" height="120"></svg>')).toBe(312);
    expect(extractSvgViewBoxWidth('<svg width="100%"></svg>')).toBeNull();
  });

  test('renderMermaidDiagram rejects empty or oversized sources immediately', async () => {
    await expect(renderMermaidDiagram('   \n  ', 'porcelain')).rejects.toThrow('为空');
    const oversized = `graph TD\n${'A --> B\n'.repeat(Math.ceil(MAX_MERMAID_SOURCE_BYTES / 6))}`;
    await expect(renderMermaidDiagram(oversized, 'obsidian')).rejects.toThrow('上限');
  });
});
