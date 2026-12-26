import test from 'ava';
import { screenText as barrelScreenText, screenLines as barrelScreenLines } from '../index.js';
import { en } from './en.js';
import { pl } from './pl.js';
import { getLocale, setLocale } from './index.js';
import {
  SCREEN_TEXT_KEY_PREFIXES,
  isScreenTextKey,
  screenText,
  screenLines,
} from './screenText.js';

const PLACEHOLDER_RE = /\{\{([a-zA-Z0-9_]+)\}\}/g;

function renderLiteral(template: string, params: Record<string, string>): string {
  return template.replace(PLACEHOLDER_RE, (full, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? params[name]! : full,
  );
}

function extractParamNames(template: string): string[] {
  const names = new Set<string>();
  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    names.add(match[1]!);
  }
  return [...names];
}

/**
 * Jawna lista kluczy z 15 rodzin (poza `mcp.*.desc` i `mcp.*.param.*`),
 * których `screenText` świadomie nie potrafi jednoznacznie rozpoznać w PL, wraz z powodem.
 */
const UNRECOGNIZABLE_KEYS: Record<string, string> = {
  // Stała część krótsza niż 6 znaków (< 6):
  'chat.substrip.count_total_one': 'stała część krótsza niż 6 znaków (" task", 5)',
  'chat.substrip.status_error': 'stała część krótsza niż 6 znaków ("Error", 5)',
  'chat.substrip.tree_asks_parent': 'stała część krótsza niż 6 znaków ("asks ", 5)',
  'chat.substrip.tree_hidden': 'stała część krótsza niż 6 znaków ("+", 1)',
  'chat.substrip.stop': 'stała część krótsza niż 6 znaków ("Stop", 4)',
  'chat.substrip.details_error': 'stała część krótsza niż 6 znaków ("Error", 5)',
  'chat.subagent_notification.status_error': 'stała część krótsza niż 6 znaków ("error", 5)',
  'communicator.read': 'stała część krótsza niż 6 znaków ("READ", 4)',
  'communicator.cleanup.field_from': 'stała część krótsza niż 6 znaków ("From:", 5)',
  'communicator.cleanup.field_to': 'stała część krótsza niż 6 znaków ("To:", 3)',
  'communicator.cleanup.field_date': 'stała część krótsza niż 6 znaków ("Date:", 5)',
  'communicator.cleanup.keep': 'stała część krótsza niż 6 znaków ("Keep", 4)',
  'communicator.status_new': 'stała część krótsza niż 6 znaków ("New", 3)',
  'communicator.send': 'stała część krótsza niż 6 znaków ("Send", 4)',
  'subagent.editor.scope_header': 'stała część krótsza niż 6 znaków ("Scope", 5)',
  'artifact.status.gotowy': 'stała część krótsza niż 6 znaków ("Done", 4)',
  'artifact.status.szkic': 'stała część krótsza niż 6 znaków ("Draft", 5)',
  'artifact.chip.unpin': 'stała część krótsza niż 6 znaków ("Unpin", 5)',
  'chat.subagent_notification.plan_heading': 'stała część krótsza niż 6 znaków ("Plan ", 5)',
  'chat.substrip.heading_task': 'stała część krótsza niż 6 znaków ("TASK", 4)',
  'chat.substrip.heading_steps': 'stała część krótsza niż 6 znaków ("STEPS", 5)',

  // Remis długości stałej części z różnymi tłumaczeniami PL:
  'agentLoop.partial_header': 'remis EN "Partial work" z chat.subagent_notification.partial_heading (różne PL)',
  'chat.subagent_notification.partial_heading': 'remis EN "Partial work" z agentLoop.partial_header (różne PL)',
  'agentLoop.reason_natural': 'remis EN "completed" z agentLoop.synthesis_completed (różne PL)',
  'agentLoop.synthesis_completed': 'remis EN "completed" z agentLoop.reason_natural (różne PL)',
  'agentLoop.synthesis_failed': 'remis EN "failed" z chat.substrip.state_partial_error (różne PL)',
  'chat.substrip.state_partial_error': 'remis EN "failed" z agentLoop.synthesis_failed (różne PL)',
  'chat.substrip.tree_done': 'remis EN "finished" z chat.subagent_notification.status_done (różne PL)',
  'chat.subagent_notification.status_done': 'remis EN "finished" z chat.substrip.tree_done (różne PL)',
  'subagent.editor.pinned_notes_name': 'remis EN "Pinned notes" z subagent.frame.scope_pinned_label ("Przypięte" vs "Przypiete")',
  'subagent.frame.scope_pinned_label': 'remis EN "Pinned notes" z subagent.editor.pinned_notes_name ("Przypiete" vs "Przypięte")',
  'chat.substrip.count_running_one': 'remis EN "{{count}} working" między formami liczby mnogiej PL (pracuje/pracują)',
  'chat.substrip.count_running_few': 'remis EN "{{count}} working" między formami liczby mnogiej PL (pracuje/pracują)',
  'chat.substrip.count_running_many': 'remis EN "{{count}} working" między formami liczby mnogiej PL (pracuje/pracują)',
  'chat.substrip.count_running_other': 'remis EN "{{count}} working" między formami liczby mnogiej PL (pracuje/pracują)',
  'chat.substrip.count_queued_one': 'remis EN "{{count}} waiting" między formami liczby mnogiej PL (czeka/czekają)',
  'chat.substrip.count_queued_few': 'remis EN "{{count}} waiting" między formami liczby mnogiej PL (czeka/czekają)',
  'chat.substrip.count_queued_many': 'remis EN "{{count}} waiting" między formami liczby mnogiej PL (czeka/czekają)',
  'chat.substrip.count_queued_other': 'remis EN "{{count}} waiting" między formami liczby mnogiej PL (czeka/czekają)',
  'chat.substrip.count_total_few': 'remis EN "{{count}} tasks" między formami liczby mnogiej PL (zadania/zadań)',
  'chat.substrip.count_total_many': 'remis EN "{{count}} tasks" między formami liczby mnogiej PL (zadania/zadań)',
  'chat.substrip.count_total_other': 'remis EN "{{count}} tasks" między formami liczby mnogiej PL (zadania/zadań)',
  'chat.substrip.tree_stop_hint_few': 'remis EN "also stops {{count}} subs below it" między formami liczby mnogiej PL (subagentów/subagenta)',
  'chat.substrip.tree_stop_hint_many': 'remis EN "also stops {{count}} subs below it" między formami liczby mnogiej PL (subagentów/subagenta)',
  'chat.substrip.tree_stop_hint_other': 'remis EN "also stops {{count}} subs below it" między formami liczby mnogiej PL (subagentów/subagenta)',
};

const savedLocale = getLocale();
test.afterEach.always(() => {
  setLocale(savedLocale);
});

test.serial('barrel core/index.js eksportuje screenText i screenLines', t => {
  t.is(barrelScreenText, screenText);
  t.is(barrelScreenLines, screenLines);
});

test.serial('pełna runda dla każdego klucza ze wszystkich 15 rodzin i jawna lista wyjątków', t => {
  setLocale('pl');
  const familyKeys = Object.keys(en).filter(key => isScreenTextKey(key));
  t.true(familyKeys.length > 500, `oczekiwano > 500 kluczy w rodzinach, znaleziono ${familyKeys.length}`);
  t.is(SCREEN_TEXT_KEY_PREFIXES.length, 15);

  const familySet = new Set(familyKeys);
  for (const key of Object.keys(UNRECOGNIZABLE_KEYS)) {
    t.true(familySet.has(key), `klucz na liście UNRECOGNIZABLE_KEYS nie należy do aktywnych rodzin: ${key}`);
  }

  const unexpectedFailures: string[] = [];
  const staleUnrecognizable: string[] = [];

  for (const key of familyKeys) {
    const enTemplate = en[key]!;
    const plTemplate = pl[key]!;
    const params: Record<string, string> = {};
    for (const name of extractParamNames(enTemplate)) {
      params[name] = `v_${name}_$&_"{{raw}}"_[.*+?]`;
    }

    const enRendered = renderLiteral(enTemplate, params);
    const plExpected = renderLiteral(plTemplate, params);
    const actual = screenText(enRendered);

    if (Object.prototype.hasOwnProperty.call(UNRECOGNIZABLE_KEYS, key)) {
      if (actual !== enRendered) {
        staleUnrecognizable.push(`${key}: oczekiwano braku zmiany (${UNRECOGNIZABLE_KEYS[key]}), dostano ${JSON.stringify(actual)}`);
      }
    } else if (actual !== plExpected) {
      unexpectedFailures.push(`${key}: oczekiwano ${JSON.stringify(plExpected)}, dostano ${JSON.stringify(actual)}`);
    }
  }

  t.deepEqual(staleUnrecognizable, [], 'nieaktualne wpisy w UNRECOGNIZABLE_KEYS');
  t.deepEqual(unexpectedFailures, [], 'klucze, które nie przeszły pełnej rundy EN -> PL');
});

test.serial('wykluczenia: opisy narzędzi (mcp.*.desc, mcp.*.param.*) oraz klucze spoza rodzin zostają bez zmian', t => {
  setLocale('pl');
  t.false(isScreenTextKey('mcp.read.desc'));
  t.false(isScreenTextKey('mcp.write.param.path'));
  t.false(isScreenTextKey('mcp.search.param.where.path'));
  t.false(isScreenTextKey('settings.title'));

  t.is(screenText(en['mcp.read.desc']!), en['mcp.read.desc']!);
  t.is(screenText(en['mcp.write.param.path']!), en['mcp.write.param.path']!);
  t.is(screenText(en['mcp.search.param.where.path']!), en['mcp.search.param.where.path']!);
  t.is(screenText(en['tool.vault_read']!), en['tool.vault_read']!);
});

test.serial('interfejs angielski jest no-opem, a zmiana locale en <-> pl działa bez odbudowy indeksu', t => {
  setLocale('en');
  t.is(screenText('File not found: Notes/a.md'), 'File not found: Notes/a.md');
  t.is(screenLines('Invalid path\nFile not found: Notes/a.md'), 'Invalid path\nFile not found: Notes/a.md');

  setLocale('pl');
  t.is(screenText('File not found: Notes/a.md'), 'Nie znaleziono pliku: Notes/a.md');

  setLocale('en');
  t.is(screenText('File not found: Notes/a.md'), 'File not found: Notes/a.md');

  setLocale('pl');
  t.is(screenText('No access to system configuration files'), 'Brak dostępu do plików konfiguracji systemu');
});

test.serial('napis obcy i treść notatki udająca komunikat w środku dłuższego tekstu zostają bez zmian', t => {
  setLocale('pl');
  const foreign = 'The weather in Warsaw is sunny today.';
  t.is(screenText(foreign), foreign);

  const noteWithInlineMsg = 'In my daily note I wrote: File not found: secret.md and kept writing.';
  t.is(screenText(noteWithInlineMsg), noteWithInlineMsg);

  const noteWithStaticMsg = 'Quote from docs: "No access to system configuration files" (see chapter 2).';
  t.is(screenText(noteWithStaticMsg), noteWithStaticMsg);

  const multiLineNote = 'Meeting notes\nNo access to system configuration files\nEnd of meeting';
  t.is(screenText(multiLineNote), multiLineNote);
});

test.serial('wartości parametrów z {{, $, nową linią, cudzysłowem i znakami regex wchodzą dosłownie', t => {
  setLocale('pl');

  const nastyPath = 'Notes/{{other}}/$&/$1/$$/$\'/$`/(a+)+[0-9].*?\n"quoted"';
  t.is(
    screenText(`File not found: ${nastyPath}`),
    `Nie znaleziono pliku: ${nastyPath}`,
  );

  // Wartość pierwszego parametru jest dosłowną nazwą drugiego placeholdera ({{new}}):
  // jednoprzebiegowa podmiana nie może jej nadpisać wartością drugiego parametru.
  t.is(
    screenText('Tool "{{new}}" was renamed to "read" - use "read" (auto-remapped).'),
    'Narzędzie "{{new}}" zostało przemianowane na "read" - używaj "read" (przemapowano automatycznie).',
  );

  // Wieloliniowa wartość wewnątrz wieloparametrowego wzorca z cudzysłowem i $&.
  t.is(
    screenText('Sub-agent "Alpha" error: line 1 $&\nline 2 "{{err}}"'),
    'Błąd subagenta "Alpha": line 1 $&\nline 2 "{{err}}"',
  );
});

test.serial('rozstrzyganie wielu dopasowań: wygrywa najdłuższa stała część, remis sprzeczny wraca bez zmian', t => {
  setLocale('pl');

  // websearch.tavily_needs_key (staticLen 27) wygrywa nad websearch.needs_api_key (staticLen 21).
  t.is(screenText('Tavily requires an API key.'), 'Tavily wymaga klucza API.');
  t.is(screenText('CustomSearch requires an API key.'), 'CustomSearch wymaga klucza API.');

  // chat.subagent_notification.meta_with_time (staticLen 26) wygrywa nad meta (staticLen 8).
  t.is(screenText('State: idle. Working time: 12 s.'), 'Stan: idle. Czas pracy: 12 s.');

  // Remis ze zgodnym tłumaczeniem PL -> zamienia.
  t.is(screenText('Invalid path'), 'Nieprawidłowa ścieżka');
  t.is(screenText('File not found: a.md'), 'Nie znaleziono pliku: a.md');

  // Remis z różnymi tłumaczeniami PL -> wraca wejście bez zmian.
  t.is(screenText('Partial work'), 'Partial work');
  t.is(screenText('completed'), 'completed');
  t.is(screenText('failed'), 'failed');
  t.is(screenText('finished'), 'finished');
  t.is(screenText('3 working'), '3 working');
  t.is(screenText('Pinned notes'), 'Pinned notes');

  // Powtórzony placeholder z niezgodnymi wartościami nie pasuje.
  const mismatch = 'Tool "a" was renamed to "b" - use "c" (auto-remapped).';
  t.is(screenText(mismatch), mismatch);
});

test.serial('zagnieżdżone wartości parametrów są zamieniane najwyżej do 2 poziomów w głąb', t => {
  setLocale('pl');

  // Poziom 1 zagnieżdżenia:
  t.is(
    screenText('Save folder "Out/" is not allowed: No access to system configuration files'),
    'Niedozwolony folder zapisu "Out/": Brak dostępu do plików konfiguracji systemu',
  );
  t.is(
    screenText('Reason: task deadline. Final summary: skipped.'),
    'Powód: limit czasu zadania. Podsumowanie końcowe: pominięte.',
  );

  // Poziom 2 zagnieżdżenia (zewnętrzny -> poziom 1 -> poziom 2):
  t.is(
    screenText('Sub-agent Mira error: Tool read error: File not found: Notes/a.md'),
    'Błąd subagenta Mira: Błąd narzędzia read: Nie znaleziono pliku: Notes/a.md',
  );

  // Poziom 3 zagnieżdżenia zatrzymuje rekurencję po 2 poziomach:
  t.is(
    screenText('Sub-agent Mira error: Tool fetch error: Error reading https://example.com: File not found: deep.md'),
    'Błąd subagenta Mira: Błąd narzędzia fetch: Błąd odczytu https://example.com: File not found: deep.md',
  );
});

test.serial('screenLines tłumaczy linia po linii, zostawia nierozpoznane i zachowuje CRLF', t => {
  setLocale('pl');

  const mixedLf = [
    'Meeting notes header',
    'Invalid path',
    'In a sentence: File not found: a.md (keep as-is)',
    'File not found: Notes/plan.md',
  ].join('\n');
  const expectedLf = [
    'Meeting notes header',
    'Nieprawidłowa ścieżka',
    'In a sentence: File not found: a.md (keep as-is)',
    'Nie znaleziono pliku: Notes/plan.md',
  ].join('\n');
  t.is(screenLines(mixedLf), expectedLf);

  const mixedCrlf = 'Invalid path\r\nPlain note line\r\nNo access to system configuration files';
  const expectedCrlf = 'Nieprawidłowa ścieżka\r\nPlain note line\r\nBrak dostępu do plików konfiguracji systemu';
  t.is(screenLines(mixedCrlf), expectedCrlf);

  // Całość > 4000 znaków, ale pierwsza linia krótka: tłumaczy krótką linię, długą zostawia.
  const longLine = 'File not found: ' + 'x'.repeat(4050);
  const longDoc = `Invalid path\n${longLine}`;
  t.is(screenLines(longDoc), `Nieprawidłowa ścieżka\n${longLine}`);
});

test.serial('granica 4000 znaków, odporność na złośliwe wejście i brak wyjątków', t => {
  setLocale('pl');

  const prefix = 'File not found: ';
  const exactly4000 = prefix + 'a'.repeat(4000 - prefix.length);
  t.is(exactly4000.length, 4000);
  t.is(screenText(exactly4000), 'Nie znaleziono pliku: ' + 'a'.repeat(4000 - prefix.length));

  const over4000 = prefix + 'a'.repeat(4001 - prefix.length);
  t.is(over4000.length, 4001);
  t.is(screenText(over4000), over4000);

  // Złośliwy napis 4000 znaków z powtarzanymi separatorami: bez cofania.
  const adversarial = ' | '.repeat(1330) + ' bytes';
  t.true(adversarial.length <= 4000);
  const start = performance.now();
  const out = screenText(adversarial);
  const elapsedMs = performance.now() - start;
  t.is(out, adversarial);
  t.true(elapsedMs < 50, `dopasowanie złośliwego napisu trwało zbyt długo: ${elapsedMs.toFixed(2)} ms`);

  // Defensywnie nigdy nie rzuca nawet dla pustego ciągu lub błędnego typu w runtime.
  t.is(screenText(''), '');
  t.is(screenLines(''), '');
  t.is(Reflect.apply(screenText, undefined, [null]), null);
  t.is(Reflect.apply(screenLines, undefined, [undefined]), undefined);
});
