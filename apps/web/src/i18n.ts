import { useSyncExternalStore } from 'react';
import { english, singular } from './i18n/en';

export type Locale = 'en' | 'zh-CN';
export type LanguagePreference = Locale | 'system';
export type MessageKey = keyof typeof english;

const storageKey = 'muho_language_v1';
const listeners = new Set<() => void>();

export function parsePreference(value: string | null): LanguagePreference {
  return value === 'en' || value === 'zh-CN' ? value : 'system';
}

export function resolveLocale(choice: LanguagePreference, language: string): Locale {
  if (choice !== 'system') return choice;
  return /^zh(?:-|$)/i.test(language) ? 'zh-CN' : 'en';
}

function readPreference(): LanguagePreference {
  try {
    return parsePreference(window.localStorage.getItem(storageKey));
  } catch {
    return 'system';
  }
}

function currentLanguage(preference: LanguagePreference) {
  // Use the source language for server-side renders with no browser preference.
  const system = typeof window === 'undefined' ? 'zh-CN' : window.navigator.language;
  return { preference, locale: resolveLocale(preference, system) };
}

let language = currentLanguage(readPreference());

export function getLocale(): Locale {
  return language.locale;
}

function update(preference: LanguagePreference) {
  const next = currentLanguage(preference);
  if (language.preference === next.preference && language.locale === next.locale) return;
  language = next;
  for (const notify of listeners) notify();
}

export function setLanguage(preference: LanguagePreference) {
  try {
    if (preference === 'system') window.localStorage.removeItem(storageKey);
    else window.localStorage.setItem(storageKey, preference);
  } catch {
    // Storage can be unavailable in private browsing. Keep this session usable.
  }
  update(preference);
}

function onStorage(event: StorageEvent) {
  if (event.key === storageKey || event.key === null) update(readPreference());
}

function onSystemLanguageChange() {
  update(language.preference);
}

function subscribe(notify: () => void) {
  if (!listeners.size) {
    window.addEventListener('storage', onStorage);
    window.addEventListener('languagechange', onSystemLanguageChange);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('languagechange', onSystemLanguageChange);
    }
  };
}

const snapshot = () => language;

export function useLanguage() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

// Only UI literals are keys. Substitute values once, so user text containing
// placeholders, dollar signs or Chinese words is never interpreted or translated.
export function tr(source: MessageKey, ...values: unknown[]): string {
  let text: string = source;
  if (language.locale === 'en') {
    text = values[0] === 1 ? singular[source] ?? english[source] : english[source];
  }
  if (!values.length) return text;
  return text.replace(/\{(\d+)\}/g, (_, index: string) => String(values[Number(index)]));
}
