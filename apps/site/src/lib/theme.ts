import type { Locale, Theme } from '../types';

const THEME_STORAGE_KEY = 'muho-site-theme';
const LOCALE_STORAGE_KEY = 'muho-site-locale';

export function getInitialTheme(): Theme {
  if (typeof window === 'undefined') return 'dark';
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // Ignore storage access errors in private browsing modes.
  }
  return 'dark';
}

export function applyTheme(theme: Theme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', theme === 'dark' ? '#090a0d' : '#ffffff');
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors.
  }
}

export function getInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored === 'en' || stored === 'zh-CN') return stored;
  } catch {
    // Ignore storage errors.
  }
  const browserLang = (typeof navigator !== 'undefined' ? navigator.language : '').toLowerCase();
  return browserLang.startsWith('zh') ? 'zh-CN' : 'en';
}

export function applyLocale(locale: Locale): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
  }
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage errors.
  }
}

export function workbenchAssetName(theme: Theme, locale: Locale): string {
  if (locale === 'zh-CN') {
    return theme === 'dark' ? 'workbench-zh-CN-dark.png' : 'workbench-zh-CN-light.png';
  }
  return theme === 'dark' ? 'workbench-dark.png' : 'workbench-light.png';
}

export function architectureAssetName(theme: Theme, locale: Locale): string {
  if (locale === 'zh-CN') {
    return theme === 'dark' ? 'architecture-zh-CN-dark.svg' : 'architecture-zh-CN-light.svg';
  }
  return theme === 'dark' ? 'architecture-dark.svg' : 'architecture-light.svg';
}
