import { describe, expect, test } from 'bun:test';
import React from 'react';
import {
  extractSafeSrcFromSrcSet,
  isBadgeOrIconImage,
  isSvgImageSrc,
  matchesGithubThemeFragment,
  parseGithubAlertFromBlockquote,
  parseSafeHtmlDimension,
  sanitizeAlignAttr,
  sanitizeSvgForImageBlob,
  selectPictureSourceSrc,
} from './markdownHtmlUtils';

describe('markdownHtmlUtils', () => {
  test('parses safe HTML dimensions and rejects invalid values', () => {
    expect(parseSafeHtmlDimension('88')).toEqual({ css: '88px', px: 88 });
    expect(parseSafeHtmlDimension(120)).toEqual({ css: '120px', px: 120 });
    expect(parseSafeHtmlDimension('100%')).toEqual({ css: '100%' });
    expect(parseSafeHtmlDimension('250%')).toEqual({ css: '100%' });
    expect(parseSafeHtmlDimension('640px')).toEqual({ css: '640px', px: 640 });
    expect(parseSafeHtmlDimension('calc(100vw)')).toBeNull();
    expect(parseSafeHtmlDimension('-20')).toBeNull();
    expect(parseSafeHtmlDimension('0')).toBeNull();
  });

  test('detects SVG and badge/icon images cleanly', () => {
    expect(isSvgImageSrc('./apps/desktop/icon.svg')).toBe(true);
    expect(isSvgImageSrc('./logo.SVG?v=2#gh-dark-mode-only')).toBe(true);
    expect(isSvgImageSrc('./docs/assets/workbench-light.png')).toBe(false);
    expect(isBadgeOrIconImage('./apps/desktop/icon.svg', 88, 88)).toBe(true);
    expect(isBadgeOrIconImage('https://img.shields.io/badge/build-passing-green')).toBe(true);
    expect(isBadgeOrIconImage('./docs/assets/workbench-light.png', undefined, undefined)).toBe(
      false,
    );
  });

  test('filters GitHub theme image fragments', () => {
    expect(matchesGithubThemeFragment('./a.png#gh-dark-mode-only', true)).toBe(true);
    expect(matchesGithubThemeFragment('./a.png#gh-dark-mode-only', false)).toBe(false);
    expect(matchesGithubThemeFragment('./a.png#gh-light-mode-only', false)).toBe(true);
    expect(matchesGithubThemeFragment('./a.png#gh-light-mode-only', true)).toBe(false);
    expect(matchesGithubThemeFragment('./a.png', true)).toBe(true);
  });

  test('extracts safe srcset URLs and blocks unsafe schemes', () => {
    expect(extractSafeSrcFromSrcSet('./docs/assets/workbench-dark.png')).toBe(
      './docs/assets/workbench-dark.png',
    );
    expect(extractSafeSrcFromSrcSet('./dark.png 2x, ./dark-1x.png 1x')).toBe('./dark.png');
    expect(extractSafeSrcFromSrcSet('https://example.com/a.png 1x')).toBe(
      'https://example.com/a.png',
    );
    expect(extractSafeSrcFromSrcSet('javascript:alert(1)')).toBeNull();
    expect(extractSafeSrcFromSrcSet('data:image/svg+xml,<svg/>')).toBeNull();
    expect(extractSafeSrcFromSrcSet('data:image/png;base64,iVBORw0KGgo=')).toBeNull();
    expect(extractSafeSrcFromSrcSet('//evil.example/x.png')).toBeNull();
  });

  test('selects <picture> source matching active Muho theme', () => {
    const sources = [
      { media: '(prefers-color-scheme: dark)', srcSet: './docs/assets/workbench-dark.png' },
    ];
    expect(selectPictureSourceSrc(sources, './docs/assets/workbench-light.png', false)).toBe(
      './docs/assets/workbench-light.png',
    );
    expect(selectPictureSourceSrc(sources, './docs/assets/workbench-light.png', true)).toBe(
      './docs/assets/workbench-dark.png',
    );

    const bothSources = [
      { media: '(prefers-color-scheme: light)', srcSet: './light.png' },
      { media: '(prefers-color-scheme: dark)', srcSet: './dark.png' },
    ];
    expect(selectPictureSourceSrc(bothSources, './fallback.png', false)).toBe('./light.png');
    expect(selectPictureSourceSrc(bothSources, './fallback.png', true)).toBe('./dark.png');
  });

  test('sanitizes local SVG markup and ensures xmlns', () => {
    const raw =
      '<svg viewBox="0 0 10 10" onload="alert(1)"><script>evil()</script><a href="javascript:alert(2)"><rect onclick="bad()" width="10" height="10" /></a></svg>';
    const cleaned = sanitizeSvgForImageBlob(raw);
    expect(cleaned).not.toBeNull();
    expect(cleaned).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(cleaned).not.toContain('<script');
    expect(cleaned).not.toContain('onload');
    expect(cleaned).not.toContain('onclick');
    expect(cleaned).not.toContain('javascript:');
    expect(sanitizeSvgForImageBlob('<div>not svg</div>')).toBeNull();
  });

  test('parses GitHub Alerts from blockquote children and leaves normal quotes untouched', () => {
    const alertNode = React.createElement(
      'p',
      null,
      '[!IMPORTANT]\n请选择可信的项目目录。',
      React.createElement('a', { href: './docs.md' }, '查看文档'),
    );
    const parsed = parseGithubAlertFromBlockquote([alertNode]);
    expect(parsed).not.toBeNull();
    expect(parsed?.kind).toBe('important');
    expect(parsed?.children.length).toBe(1);

    const normalQuote = React.createElement('p', null, '哪些实验在等我做决定？');
    expect(parseGithubAlertFromBlockquote([normalQuote])).toBeNull();

    const sameLineNotAlert = React.createElement('p', null, '[!NOTE] inline text');
    expect(parseGithubAlertFromBlockquote([sameLineNotAlert])).toBeNull();
  });

  test('sanitizes align attributes', () => {
    expect(sanitizeAlignAttr('CENTER')).toBe('center');
    expect(sanitizeAlignAttr('right')).toBe('right');
    expect(sanitizeAlignAttr('invalid')).toBeUndefined();
  });
});
