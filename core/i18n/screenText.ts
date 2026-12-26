/**
 * screenText.ts - rozpoznawanie angielskich napisów wyprodukowanych dla modelu
 * i odtwarzanie ich w języku interfejsu użytkownika na ekranie (kafelki, powiadomienia).
 *
 * Indeks wzorców z `en.ts` buduje się raz, leniwie przy pierwszym użyciu dla języka
 * innego niż angielski, i nie wymaga odbudowy po przełączeniu locale. Dopasowanie
 * używa stałych kotwic i liniowego `indexOf` (zero dynamicznych wyrażeń regularnych
 * i zero ryzyka katastrofalnego cofania).
 */

import { en } from './en.js';
import { getLocale, t } from './index.js';

/** Rodziny kluczy i18n brane pod uwagę przy rozpoznawaniu napisów na ekranie. */
export const SCREEN_TEXT_KEY_PREFIXES: readonly string[] = [
  'mcp.',
  'security.',
  'perm.',
  'komunikator.',
  'communicator.',
  'websearch.',
  'agentLoop.',
  'subagent.',
  'chat.subagent_notification.',
  'chat.subagent_question.',
  'chat.subdraft.',
  'chat.substrip.',
  'chat.streaming.',
  'artifact.',
  'chat.artifact.',
];

const TOOL_DESCRIPTION_KEY_RE = /^mcp\.[^.]+\.(?:desc|param\..+)$/;
const PLACEHOLDER_RE = /\{\{([a-zA-Z0-9_]+)\}\}/g;
const MIN_STATIC_LENGTH = 6;
const MAX_INPUT_LENGTH = 4000;
const MAX_NESTING_DEPTH = 2;

interface TemplateEntry {
  readonly key: string;
  readonly template: string;
  readonly literals: readonly string[];
  readonly params: readonly string[];
  readonly staticLen: number;
  readonly prefix: string;
  readonly suffix: string;
}

interface ScreenTextIndex {
  readonly exact: Map<string, TemplateEntry[]>;
  readonly byFirstChar: Map<string, TemplateEntry[]>;
  readonly byLastChar: Map<string, TemplateEntry[]>;
  readonly unanchored: TemplateEntry[];
}

interface TemplateMatch {
  readonly entry: TemplateEntry;
  readonly params: Map<string, string>;
}

let cachedIndex: ScreenTextIndex | null = null;

/** Czy klucz należy do rozpoznawanych rodzin (z wyłączeniem opisów narzędzi). */
export function isScreenTextKey(key: string): boolean {
  if (TOOL_DESCRIPTION_KEY_RE.test(key)) return false;
  for (const prefix of SCREEN_TEXT_KEY_PREFIXES) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

function parseTemplate(key: string, template: string): TemplateEntry | null {
  const literals: string[] = [];
  const params: string[] = [];
  let lastIndex = 0;
  let staticLen = 0;

  PLACEHOLDER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PLACEHOLDER_RE.exec(template)) !== null) {
    const literal = template.slice(lastIndex, match.index);
    literals.push(literal);
    staticLen += literal.length;
    params.push(match[1]);
    lastIndex = match.index + match[0].length;
  }
  const tail = template.slice(lastIndex);
  literals.push(tail);
  staticLen += tail.length;

  if (staticLen < MIN_STATIC_LENGTH) return null;

  return {
    key,
    template,
    literals,
    params,
    staticLen,
    prefix: literals[0],
    suffix: literals[literals.length - 1],
  };
}

function pushBucket(map: Map<string, TemplateEntry[]>, bucketKey: string, entry: TemplateEntry): void {
  const list = map.get(bucketKey);
  if (list) {
    list.push(entry);
  } else {
    map.set(bucketKey, [entry]);
  }
}

function sortByStaticDesc(list: TemplateEntry[]): void {
  list.sort((a, b) => b.staticLen - a.staticLen);
}

function buildIndex(): ScreenTextIndex {
  const exact = new Map<string, TemplateEntry[]>();
  const byFirstChar = new Map<string, TemplateEntry[]>();
  const byLastChar = new Map<string, TemplateEntry[]>();
  const unanchored: TemplateEntry[] = [];

  for (const [key, template] of Object.entries(en)) {
    if (!isScreenTextKey(key)) continue;
    const entry = parseTemplate(key, template);
    if (!entry) continue;

    if (entry.params.length === 0) {
      pushBucket(exact, entry.template, entry);
    } else if (entry.prefix.length > 0) {
      pushBucket(byFirstChar, entry.prefix[0], entry);
    } else if (entry.suffix.length > 0) {
      pushBucket(byLastChar, entry.suffix[entry.suffix.length - 1], entry);
    } else {
      unanchored.push(entry);
    }
  }

  for (const list of byFirstChar.values()) sortByStaticDesc(list);
  for (const list of byLastChar.values()) sortByStaticDesc(list);
  sortByStaticDesc(unanchored);

  return { exact, byFirstChar, byLastChar, unanchored };
}

function getIndex(): ScreenTextIndex {
  if (!cachedIndex) {
    cachedIndex = buildIndex();
  }
  return cachedIndex;
}

function matchTemplate(entry: TemplateEntry, text: string): Map<string, string> | null {
  const { literals, params, staticLen, prefix, suffix } = entry;
  if (text.length < staticLen) return null;
  if (params.length === 0) {
    return text === entry.template ? new Map() : null;
  }
  if (prefix.length > 0 && !text.startsWith(prefix)) return null;
  if (suffix.length > 0 && !text.endsWith(suffix)) return null;

  let pos = prefix.length;
  const end = text.length - suffix.length;
  if (pos > end) return null;

  const values = new Map<string, string>();
  if (params.length === 1) {
    values.set(params[0], text.slice(pos, end));
    return values;
  }

  for (let i = 0; i < params.length - 1; i++) {
    const sep = literals[i + 1];
    let idx: number;
    if (sep.length === 0) {
      // Sąsiadujące placeholdery bez separatora (np. {{message}}{{artifacts}}):
      // dla ostatniej pary cała reszta trafia do pierwszego parametru, co zachowuje
      // konkatenację i pozwala rozpoznać zagnieżdżony napis w pierwszym parametrze.
      idx = i === params.length - 2 ? end : pos;
    } else {
      idx = text.indexOf(sep, pos);
      if (idx === -1 || idx + sep.length > end) return null;
    }

    const value = text.slice(pos, idx);
    const name = params[i];
    const existing = values.get(name);
    if (existing !== undefined && existing !== value) return null;
    values.set(name, value);
    pos = idx + sep.length;
  }

  const lastValue = text.slice(pos, end);
  const lastName = params[params.length - 1];
  const existingLast = values.get(lastName);
  if (existingLast !== undefined && existingLast !== lastValue) return null;
  values.set(lastName, lastValue);
  return values;
}

function findBestMatches(text: string, index: ScreenTextIndex): TemplateMatch[] {
  let bestLen = -1;
  let best: TemplateMatch[] = [];

  const exactEntries = index.exact.get(text);
  if (exactEntries) {
    bestLen = text.length;
    const emptyParams = new Map<string, string>();
    for (const entry of exactEntries) {
      best.push({ entry, params: emptyParams });
    }
  }

  const consider = (candidates: readonly TemplateEntry[] | undefined): void => {
    if (!candidates) return;
    for (const entry of candidates) {
      if (entry.staticLen < bestLen) break;
      const params = matchTemplate(entry, text);
      if (!params) continue;
      if (entry.staticLen > bestLen) {
        bestLen = entry.staticLen;
        best = [{ entry, params }];
      } else {
        best.push({ entry, params });
      }
    }
  };

  consider(index.byFirstChar.get(text[0]));
  consider(index.byLastChar.get(text[text.length - 1]));
  consider(index.unanchored);

  return best;
}

/**
 * Jednoprzebiegowa interpolacja z funkcją zamieniającą: wartość parametru trafia
 * dosłownie (sekwencje `$&`, `$1`, `$$` i znaki `{{...}}` w wartości nie są
 * interpretowane ani podmieniane powtórnie).
 */
function interpolateLiteral(template: string, params: ReadonlyMap<string, string>): string {
  if (params.size === 0) return template;
  return template.replace(PLACEHOLDER_RE, (full, name: string) => {
    const value = params.get(name);
    return value !== undefined ? value : full;
  });
}

function renderMatch(
  match: TemplateMatch,
  depth: number,
  index: ScreenTextIndex,
  recurseParams: boolean,
): string {
  const localizedTemplate = t(match.entry.key);
  if (match.params.size === 0) return localizedTemplate;

  if (!recurseParams || depth >= MAX_NESTING_DEPTH) {
    return interpolateLiteral(localizedTemplate, match.params);
  }

  const resolved = new Map<string, string>();
  for (const [name, rawValue] of match.params) {
    resolved.set(
      name,
      rawValue.length >= MIN_STATIC_LENGTH && rawValue.length <= MAX_INPUT_LENGTH
        ? translateInternal(rawValue, depth + 1, index)
        : rawValue,
    );
  }
  return interpolateLiteral(localizedTemplate, resolved);
}

function translateInternal(text: string, depth: number, index: ScreenTextIndex): string {
  if (text.length < MIN_STATIC_LENGTH || text.length > MAX_INPUT_LENGTH) {
    return text;
  }

  const matches = findBestMatches(text, index);
  if (matches.length === 0) return text;

  if (matches.length === 1) {
    return renderMatch(matches[0], depth, index, true);
  }

  const firstRaw = renderMatch(matches[0], depth, index, false);
  for (let i = 1; i < matches.length; i++) {
    if (renderMatch(matches[i], depth, index, false) !== firstRaw) {
      return text;
    }
  }

  const firstResolved = renderMatch(matches[0], depth, index, true);
  for (let i = 1; i < matches.length; i++) {
    if (renderMatch(matches[i], depth, index, true) !== firstResolved) {
      return text;
    }
  }
  return firstResolved;
}

/**
 * Zamienia cały angielski napis rozpoznany w słowniku `en.ts` na jego odpowiednik
 * w bieżącym języku interfejsu. Dla angielskiego interfejsu, napisu nierozpoznanego,
 * remisu ze sprzecznymi tłumaczeniami lub tekstu dłuższego niż 4000 znaków zwraca
 * wejście bez zmian. Nigdy nie rzuca.
 */
export function screenText(text: string): string {
  if (typeof text !== 'string') return text;
  if (text.length < MIN_STATIC_LENGTH || text.length > MAX_INPUT_LENGTH) return text;
  if (getLocale() === 'en') return text;
  try {
    return translateInternal(text, 0, getIndex());
  } catch {
    return text;
  }
}

/**
 * Tłumaczy wyłącznie dokładne dopasowanie całego napisu do wzorca bez parametrów.
 * Własne komunikaty wtyczki bez zmiennych wracają w języku interfejsu, natomiast
 * surowe błędy modelu (np. `Error: ...`) i treść raportu zostają co do znaku.
 */
export function screenExactText(text: string): string {
  if (typeof text !== 'string') return text;
  if (text.length < MIN_STATIC_LENGTH || text.length > MAX_INPUT_LENGTH) return text;
  if (getLocale() === 'en') return text;
  try {
    const entries = getIndex().exact.get(text);
    if (!entries || entries.length === 0) return text;
    const translated = t(entries[0].key);
    for (let i = 1; i < entries.length; i++) {
      if (t(entries[i].key) !== translated) return text;
    }
    return translated;
  } catch {
    return text;
  }
}

/**
 * To samo co `screenText`, stosowane osobno do każdej linii (z zachowaniem końców linii).
 * Linie nierozpoznane lub dłuższe niż 4000 znaków zostają bez zmian. Nigdy nie rzuca.
 */
export function screenLines(text: string): string {
  if (typeof text !== 'string') return text;
  if (text.length < MIN_STATIC_LENGTH) return text;
  if (getLocale() === 'en') return text;
  try {
    const index = getIndex();
    if (!text.includes('\n')) {
      return translateInternal(text, 0, index);
    }

    const lines = text.split('\n');
    let changed = false;
    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const hasCr = rawLine.endsWith('\r');
      const line = hasCr ? rawLine.slice(0, -1) : rawLine;
      const translated = translateInternal(line, 0, index);
      if (translated !== line) {
        lines[i] = hasCr ? `${translated}\r` : translated;
        changed = true;
      }
    }
    return changed ? lines.join('\n') : text;
  } catch {
    return text;
  }
}
