/**
 * Minimal i18n system for the PKM Assistant plugin.
 * Usage:
 *   import { t, tm, setLocale, setInstructionLanguage } from '../i18n/index.js';
 *   setLocale('en');             // UI language (call on plugin init)
 *   setInstructionLanguage('en'); // model-facing instruction language ('en' | 'interface')
 *   t('tool.vault_read');        // => UI text in currentLocale
 *   tm('mcp.read.desc');         // => model-facing text in getInstructionLocale()
 */

import { pl } from './pl.js';
import { en } from './en.js';

export type InstructionLanguage = 'en' | 'interface';

/**
 * Słowniki to płaskie mapy `klucz → tekst` (celowo BEZ unii ~1900 kluczy — `t()` bierze
 * zwykły `string`, a nieznany klucz wraca sam do siebie).
 * Indeks po `string`, bo kod języka przychodzi z ustawień usera, nie z literału.
 */
const locales: Record<string, Record<string, string>> = { pl, en };
let currentLocale = 'en';
let instructionLanguage: InstructionLanguage = 'en';

/**
 * Set the active locale. Call on plugin init + when user changes language setting.
 * Rozpoznawane kody: `'pl'` i `'en'`. Typ parametru to jednak `string`, bo realni wołacze
 * podają `settings.language` (dowolny tekst z dysku) — nieznany kod jest po cichu ignorowany,
 * i dokładnie po to jest tu `if`.
 * @param {string} lang
 */
export function setLocale(lang: string): void {
  if (locales[lang]) currentLocale = lang;
}

/** Get current locale code */
export function getLocale(): string {
  return currentLocale;
}

/**
 * Set language mode for model-facing texts (`tm()`).
 * Recognized values: `'en'` (default) and `'interface'`. Any unknown value falls back to `'en'`.
 */
export function setInstructionLanguage(mode: unknown): void {
  instructionLanguage = mode === 'interface' ? 'interface' : 'en';
}

/** Effective locale for model-facing texts (`tm()`), computed at call time. */
export function getInstructionLocale(): 'pl' | 'en' {
  if (instructionLanguage === 'interface') {
    return currentLocale === 'pl' ? 'pl' : 'en';
  }
  return 'en';
}

/** Get locale string for date/number formatting (e.g. 'pl-PL', 'en-US') */
export function getDateLocale(): string {
  return currentLocale === 'pl' ? 'pl-PL' : 'en-US';
}

/** Cardinal plural category shared by UI labels. */
export function pluralCategory(n: number, locale = getLocale()): 'one' | 'few' | 'many' | 'other' {
  const category = new Intl.PluralRules(locale === 'pl' ? 'pl' : 'en').select(n);
  return category === 'one' || category === 'few' || category === 'many' ? category : 'other';
}

/**
 * Translate a key. Supports simple {{param}} interpolation.
 * Falls back: (forced or current) locale → English → key itself.
 * @param {string} key - dot-separated key, e.g. 'tool.vault_read'
 * @param {Object} [params] - interpolation params, e.g. { count: 5 }
 * @param {string} [locale] - wymuś konkretny locale (`'pl'`/`'en'` — per-agent
 *   język odpowiedzi); pomiń → aktualny globalny locale (dotychczasowe zachowanie).
 *   Nierozpoznany kod = to samo co pominięcie.
 * @returns {string}
 */
export function t(key: string, params?: Record<string, unknown>, locale?: string): string {
  const loc = locale && locales[locale] ? locale : currentLocale;
  let str = locales[loc]?.[key] ?? locales.en?.[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      // split/join zamiast replace(RegExp, String(v)) - wartosc parametru trafia do napisu
      // DOSLOWNIE (tekstowy zamiennik replace interpretuje $&, $`, $', $$), a przy okazji
      // zero kompilacji regexa na kazde wywolanie.
      str = str.split(`{{${k}}}`).join(String(v));
    }
  }
  return str;
}

/**
 * Translate a model-facing key using `getInstructionLocale()`.
 * Evaluated at call time so changing UI or instruction language takes effect immediately.
 */
export function tm(key: string, params?: Record<string, unknown>): string {
  return t(key, params, getInstructionLocale());
}
