import test from 'ava';
import {
    escapeActiveText,
    unescapeActiveText,
    escapeEventFieldText,
    unescapeEventFieldLabels,
    formatSessionEvent,
    redactInlineImages,
    parseActiveSession,
    parseFrontmatter,
    parseSessionEpoch,
    resolveSessionEpoch,
    maxSeq,
} from './activeSessionFormat.js';
import { formatToMarkdown, parseSessionFile } from './sessionParser.js';
import { sanitizeToolTranscript } from '../agent-loop/index.js';
import { summaryRecord } from './contextSummary.js';
import { sessionMessageId } from './sessionMessageIdentity.js';
import { t as tr } from '../../core/i18n/index.js';
import { buildContextBlock, extractLastContextSnapshots, fenceContextPayload, isSameContextPayload } from '../../core/index.js';

const EPOCH_A = '0123456789abcdef0123456789abcdef';
const EPOCH_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const EPOCH_EVENT = '## 2026-11-07T12:00:00.000Z — session epoch\n\n**epoch:**\n\n0123456789abcdef0123456789abcdef\n\n**seq:**\n\n7\n\n';

test('session epoch format writes literal metadata fields', t => {
    t.is(formatSessionEvent('session_epoch', { epoch: EPOCH_A, seq: 7 }, '2026-11-07T12:00:00.000Z'),
        '## 2026-11-07T12:00:00.000Z — session epoch\n\n**epoch:**\n\n0123456789abcdef0123456789abcdef\n\n**seq:**\n\n7\n\n');
    t.is(maxSeq(EPOCH_EVENT), 7);
});

test('epoch precedence is frontmatter then first valid event', t => {
    const second = EPOCH_EVENT.replace(EPOCH_A, EPOCH_B).replace('12:00', '11:00').replace('\n7\n', '\n1\n');
    const cases: [string, string | null][] = [
        [`---\nepoch: ${EPOCH_B}\n---\n${EPOCH_EVENT}`, EPOCH_B],
        [`---\nepoch: invalid\n---\n${EPOCH_EVENT}`, EPOCH_A],
        [EPOCH_EVENT + second, EPOCH_A],
        [second + EPOCH_EVENT, EPOCH_B],
        [EPOCH_EVENT.replace(EPOCH_A, 'invalid') + second, EPOCH_B],
        ['## User\n\nPytanie\n', null],
        [`---\nepoch:\n  - ${EPOCH_B}\n---\n${EPOCH_EVENT}`, EPOCH_A],
    ];
    for (const [text, expected] of cases) {
        for (const source of [text, '\uFEFF' + text.replace(/\n/g, '\r\n')]) {
            t.is<string | null, string | null>(resolveSessionEpoch(source), expected);
            t.is(parseActiveSession(source).metadata.epoch, expected);
        }
    }
    t.is(parseFrontmatter(`---\nagent: Jaskier\n---\n${EPOCH_EVENT}`).epoch, null);
});

test('invalid epoch values never become identity', t => {
    t.is<string | null, string>(parseSessionEpoch(EPOCH_A), '0123456789abcdef0123456789abcdef');
    for (const value of [null, undefined, 123, true, [EPOCH_A], { epoch: EPOCH_A },
        EPOCH_A.toUpperCase(), EPOCH_A.slice(1), EPOCH_A + 'a', EPOCH_A + '\n', 'g'.repeat(32), EPOCH_A + ' extra']) {
        t.is(parseSessionEpoch(value), null);
    }
    const badEpochs = [EPOCH_A.toUpperCase(), EPOCH_A.slice(1), EPOCH_A + 'a', 'g'.repeat(32),
        `["${EPOCH_A}"]`, `{"epoch":"${EPOCH_A}"}`, EPOCH_A + '\nextra'];
    const invalid = badEpochs.map(value => EPOCH_EVENT.replace(EPOCH_A, value));
    for (const seq of ['', '0', '-1', '1.5', '1e2', '9007199254740992', '7 extra']) {
        invalid.push(EPOCH_EVENT.replace('\n7\n', `\n${seq}\n`));
    }
    invalid.push(EPOCH_EVENT.slice(0, EPOCH_EVENT.indexOf('**seq:**')),
        EPOCH_EVENT.replace('**epoch:**', '**content:**'),
        EPOCH_EVENT.replace('**epoch:**', '**content:**\n\nLiteral\n\n**epoch:**'),
        EPOCH_EVENT.replace('2026-11-07T12:00:00.000Z — ', ''));
    for (const text of invalid) {
        t.is(resolveSessionEpoch(text), null);
        t.is<string | null, string>(resolveSessionEpoch(text + EPOCH_EVENT), '0123456789abcdef0123456789abcdef');
    }
});

test('epoch metadata never changes message content or IDs', t => {
    const corrupt = EPOCH_EVENT.replace(EPOCH_A, 'invalid').replace('**seq:**\n\n7\n\n', '')
        + '**role:**\n\nassistant\n\n**content:**\n\nNot a message\n\n';
    const source = '## User\n\nPytanie\n\n' + corrupt + EPOCH_EVENT
        + '## 2026-11-07T12:01:00.000Z — agent message\n\n**content:**\n\nOdpowiedź\n\n**epoch:**\n\nliteral\n\n**seq:**\n\n8\n\n'
        + '## Assistant\n\nUsunięta\n\n'
        + '## 2026-11-07T12:02:00.000Z — messages removed\n\n**removed_messages:**\n\n["legacy:3"]\n\n'
        + '## 2026-11-07T12:03:00.000Z — subagent call\n\n**result:**\n\nWynik\n\n**question:**\n\n{"text":"Dalej?","resolution":{"kind":"no-answer"}}\n\n'
        + EPOCH_EVENT.replace(EPOCH_A, EPOCH_B)
        + '## 2026-11-07T12:04:00.000Z — sub task history\n\n**sub_task_history:**\n\n{"version":1}\n\n';
    const parsed = parseActiveSession(source);
    t.deepEqual(parsed.messages, [
        { role: 'user', content: 'Pytanie', seq: null },
        { role: 'assistant', content: 'Odpowiedź\n\n**epoch:**\n\nliteral', seq: 8 },
        { role: 'assistant', content: 'Wynik', seq: null, question: { text: 'Dalej?', resolution: { kind: 'no-answer' } } },
    ]);
    t.deepEqual(parsed.messages.map(sessionMessageId), ['legacy:1', 'legacy:2', 'legacy:4']);
    t.deepEqual(parsed.subTaskHistory, [{ version: 1 }]);
    t.is(parsed.metadata.epoch, '0123456789abcdef0123456789abcdef');
});

test('mcp call nie jest transkryptem nawet z jawną rolą', t => {
    const parsed = parseActiveSession(`## 2026-10-28T18:49:17.016Z — mcp call

**role:**

tool

**result:**

audyt

**seq:**

23

## 2026-10-28T18:49:17.018Z — agent message

**tool_calls:**

[{"id":"call_anon","type":"function","function":{"name":"test","arguments":"{}"}}]

**seq:**

24

## 2026-10-28T18:49:17.034Z — tool result

**result:**

wynik

**tool_call_id:**

call_anon

**seq:**

25
`);
    t.deepEqual(parsed.messages.map(m => [m.seq, m.role]), [[24, 'assistant'], [25, 'tool']]);
});

/**
 * TEST KONTRAKTOWY pliku `sessions/active/*.md`.
 *
 * To jest test, którego BRAK pozwolił przeżyć hotfiksowi trwałą utratę
 * rozmowy usera. Kontrakt: co pisarz A (`formatSessionEvent`) zapisze, czytnik
 * (`parseActiveSession`) musi odzyskać 1:1 - także wtedy, gdy treść wiadomości SAMA wygląda
 * jak nagłówek bloku (`## User`), i także w pliku MIESZANYM (transkrypt + ogon event-logu).
 *
 * Ma być bezlitosny: asercje na treści VERBATIM (`t.is`/`t.deepEqual`), nie na `includes`.
 */

const FRONTMATTER = [
    '---',
    'type: active_session',
    'agent: Jaskier',
    'created: 2026-07-30T10:00:00.000Z',
    '---',
    '',
    '# Jaskier session 2026-07-30T10:00:00.000Z',
    '',
].join('\n');

test('odtworzony partial przekazuje modelowi pytanie i rozstrzygnięcie', t => {
    const event = formatSessionEvent('agent_loop_partial', { role: 'system', content: 'DOROBEK', question: { text: 'Jaki zakres?', resolution: { kind: 'cancelled', by: 'lead', reason: 'stop' } } }, '2026-10-28T00:00:00Z');
    const message = parseActiveSession(FRONTMATTER + event).messages[0];
    t.true(message.content.includes('DOROBEK'));
    t.true(message.content.includes('Jaki zakres?'));
    t.true(message.content.includes('cancelled'));
    t.true(message.content.includes('lead'));
    t.true(message.content.includes('stop'));
});

/** Zdarzenie w zapisie testowym: pola eventu (`EVENT_FIELDS`) + typ + stempel. */
interface TestEvent {
    type: string;
    timestamp?: string;
    /** `null` (jawnie) = symulacja bloku LEGACY, pisanego jeszcze bez numeracji */
    seq?: number | null;
    [field: string]: unknown;
}

/**
 * Składa plik event-logu dokładnie tak, jak robi to `appendToActiveSession`:
 * frontmatter + kolejne bloki doklejane na koniec (z gwarancją `\n` między nimi),
 * każdy z rosnącym `**seq:**`. `seq: null` w evencie = symulacja bloku
 * LEGACY, pisanego jeszcze bez numeracji.
 */
function buildEventLog(
    events: TestEvent[],
    { head = FRONTMATTER, startSeq = 1 }: { head?: string; startSeq?: number } = {},
): string {
    let text = head;
    events.forEach((event, i) => {
        const stamp = event.timestamp || `2026-07-30T10:${String(10 + i).padStart(2, '0')}:00.000Z`;
        const seq = event.seq === null ? undefined : (event.seq ?? startSeq + i);
        const block = formatSessionEvent(event.type, { ...event, seq }, stamp);
        text = text.endsWith('\n') ? text + block : `${text}\n${block}`;
    });
    return text;
}

/** Doklejka ogona event-logu do gotowego pliku (np. do transkryptu z `formatToMarkdown`). */
function appendEvents(existing: string, events: TestEvent[]): string {
    return buildEventLog(events, { head: existing.endsWith('\n') ? existing : `${existing}\n` });
}

// ─── 1. Round-trip event-logu: mieszanka typów zdarzeń, treść udająca nagłówki ───

test('kontrakt: formatSessionEvent × N → parseActiveSession odzyskuje wiadomości 1:1', t => {
    // Treści, które BEZ escapowania po stronie pisarza A rozbijały wiadomość na dwie:
    const userText = 'Pokaż mi format sesji:\n## User\ntreść usera\n## Wyniki\nlista';
    const agentText = 'Zaraz tłumaczę.\n## Wyniki\n- punkt pierwszy\n## User\n(to tylko cytat)';
    const toolResultText = '# Raport\n## Sekcja A\nOK\n## Sekcja B\nteż OK';
    const subPrompt = 'Zbadaj temat';
    const subResult = 'Gotowe.\n## Wnioski\nnic ciekawego';

    const file = buildEventLog([
        { type: 'user_message', content: userText },
        { type: 'agent_message', content: agentText },
        // mcp call, którego narzędzie zwróciło pustkę - blok BEZ pola treści, pomijany
        { type: 'mcp_call', tool: 'write', args: { path: 'x.md' }, result: '' },
        { type: 'tool_result', tool: 'read', result: toolResultText, duration_ms: 12 },
        { type: 'subagent_call', prompt: subPrompt, result: subResult, model: 'deepseek-chat' },
    ]);

    const parsed = parseActiveSession(file);

    t.deepEqual(parsed.messages, [
        { role: 'user', content: userText, seq: 1 },
        { role: 'assistant', content: agentText, seq: 2 },
        // seq 3 to `mcp call` bez treści - numeruje ZDARZENIA, nie wiadomości, więc w
        // widocznych wiadomościach jest dziura. Tak ma być.
        { role: 'tool', content: toolResultText, seq: 4 },
        { role: 'assistant', content: subResult, seq: 5 },
    ], 'role, treści VERBATIM, kolejność i numeracja bez zmian');
    t.is(parsed.metadata.agent, 'Jaskier');
    t.is(parsed.metadata.type, 'active_session');
});

test('kontrakt: `## User` w treści eventu NIE tworzy fałszywej granicy bloku', t => {
    const file = buildEventLog([
        { type: 'agent_message', content: 'Format:\n## User\npytanie\n## Assistant\nodpowiedź' },
        { type: 'user_message', content: 'dzięki' },
    ]);

    // Escape musi być widoczny NA DYSKU - inaczej parser rozbije blok.
    t.true(file.includes('\\## User'), 'pisarz A escapuje `## ` w treści pola');
    t.false(/\n## User\n/.test(file), 'w pliku nie ma nieescapowanego `## User` jako linii');

    const parsed = parseActiveSession(file);
    t.is(parsed.messages.length, 2);
    t.is(parsed.messages[0].content, 'Format:\n## User\npytanie\n## Assistant\nodpowiedź');
    t.is(parsed.messages[1].content, 'dzięki');
});

test('kontrakt: event bez pola treści (mcp call z pustym wynikiem) nie zaśmieca poprzedniej wiadomości', t => {
    const file = buildEventLog([
        { type: 'agent_message', content: 'Odpowiedź agenta' },
        { type: 'mcp_call', tool: 'write', args: { path: 'x.md' } },
        { type: 'user_message', content: 'Dalej' },
    ]);

    t.deepEqual(parseActiveSession(file).messages, [
        { role: 'assistant', content: 'Odpowiedź agenta', seq: 1 },
        { role: 'user', content: 'Dalej', seq: 3 },
    ]);
});

test('epoch w frontmatter nie zmienia odczytu bloków, a stary plik ma epoch null', t => {
    const withEpoch = buildEventLog([
        { type: 'user_message', content: 'Pytanie' },
        { type: 'agent_message', content: 'Odpowiedź' },
        { type: 'subagent_error', content: 'Błąd suba' },
    ], { head: FRONTMATTER.replace('created:', 'epoch: 0123456789abcdef0123456789abcdef\ncreated:') });
    const parsed = parseActiveSession(withEpoch);
    t.is(parsed.metadata.epoch, '0123456789abcdef0123456789abcdef');
    t.deepEqual(parsed.messages, [
        { role: 'user', content: 'Pytanie', seq: 1 },
        { role: 'assistant', content: 'Odpowiedź', seq: 2 },
        { role: 'assistant', content: 'Błąd suba', seq: 3 },
    ]);
    t.is(parseActiveSession(FRONTMATTER).metadata.epoch, null);
    t.is(parseActiveSession(FRONTMATTER.replace('agent: Jaskier', 'agent: Jaskier\nepoch: xyz')).metadata.epoch, null);
});

test('kontrakt: event z jawną rolą (`**role:**`) i nieznanym typem trafia do wiadomości', t => {
    const known = buildEventLog([{ type: 'note', content: 'systemowa notka', role: 'system' }]);
    t.deepEqual(parseActiveSession(known).messages, [
        { role: 'system', content: 'systemowa notka', seq: 1 },
    ]);

    const unknown = buildEventLog([{ type: 'note', content: 'bez roli' }]);
    t.deepEqual(parseActiveSession(unknown).messages, [], 'nierozpoznana rola = blok pomijany (jak dotąd)');
});

// ─── 2. Plik MIESZANY: transkrypt (pisarz B) + ogon event-logu (pisarz A) ───

test('kontrakt: plik MIESZANY (transkrypt + ogon eventów) wraca w kolejności pliku', t => {
    const quoted = 'Tak wygląda plik:\n## User\npytanie\n## Assistant\nodpowiedź';
    const transcript = formatToMarkdown(
        [
            { role: 'user', content: 'Pytanie 1' },
            { role: 'assistant', content: quoted },
        ],
        { type: 'active_session', agent: 'Jaskier', created: '2026-07-30T10:00:00.000Z' },
    );
    // Sanity: pisarz B też escapuje - obie połowy pliku używają TEJ SAMEJ pary regexów.
    t.true(transcript.includes('\\## User'));

    const file = appendEvents(transcript, [
        { type: 'user_message', content: 'Pytanie 2\n## Nagłówek w cytacie' },
        { type: 'agent_message', content: 'Odpowiedź 2' },
    ]);

    const parsed = parseActiveSession(file);

    t.deepEqual(parsed.messages, [
        { role: 'user', content: 'Pytanie 1', seq: null },
        { role: 'assistant', content: quoted, seq: null },
        { role: 'user', content: 'Pytanie 2\n## Nagłówek w cytacie', seq: 1 },
        { role: 'assistant', content: 'Odpowiedź 2', seq: 2 },
    ], 'wiadomości transkryptowe nie mają numeru, eventowe mają');
    t.is(parsed.metadata.agent, 'Jaskier');
});

test('kontrakt: nierozpoznany nagłówek w transkrypcie wraca do treści poprzedniej wiadomości', t => {
    const file = [
        '---',
        'agent: Jaskier',
        '---',
        '## Assistant',
        'Wstęp do analizy',
        '## Wyniki',
        'Trzy punkty',
        '## User',
        'Dzięki',
    ].join('\n');

    t.deepEqual(parseActiveSession(file).messages, [
        { role: 'assistant', content: 'Wstęp do analizy\n## Wyniki\nTrzy punkty', seq: null },
        { role: 'user', content: 'Dzięki', seq: null },
    ]);
});

// ─── 3. Wsteczna zgodność: LEGACY event-log bez escapowania ───

test('wsteczna zgodność: legacy event-log (pisany BEZ escapowania) parsuje się jak dotąd', t => {
    // Ręcznie sklejony plik w formacie sprzed v2 - dokładnie to, co leży u usera na dysku.
    const legacy = [
        '---',
        'type: active_session',
        'agent: Jaskier',
        '---',
        '',
        '# Jaskier session',
        '',
        '## 2026-07-29T11:00:00.000Z — user message',
        '',
        '**content:**',
        '',
        'Pytanie bez markdownu',
        '',
        '## 2026-07-29T11:01:00.000Z — agent message',
        '',
        '**content:**',
        '',
        'Odpowiedź bez markdownu',
        '',
        '## 2026-07-29T11:02:00.000Z — tool result',
        '',
        '**tool:**',
        '',
        'read',
        '',
        '**result:**',
        '',
        'zawartość pliku',
        '',
    ].join('\n');

    t.deepEqual(parseActiveSession(legacy).messages, [
        { role: 'user', content: 'Pytanie bez markdownu', seq: null },
        { role: 'assistant', content: 'Odpowiedź bez markdownu', seq: null },
        { role: 'tool', content: 'zawartość pliku', seq: null },
    ], 'unescape na nieescapowanej treści to no-op, brak `**seq:**` = seq null');
});

test('wsteczna zgodność: legacy event z `## ` w treści dalej gubi granicę (nowe pliki już nie)', t => {
    // Ta wtopa jest DZIEDZICZONA i nieodwracalna dla plików sprzed v2: pisarz A nie
    // escapował, więc `## Wyniki` leży w pliku jako prawdziwa linia nagłówka. Czytnik nie
    // ma jak odgadnąć, że to była treść - doklejka (c) ratuje ją do POPRZEDNIEJ wiadomości.
    // Test pilnuje, że tak zostaje (nic nie ginie), a nowe pliki są już escapowane (wyżej).
    const legacy = [
        '## 2026-07-29T11:00:00.000Z — agent message',
        '',
        '**content:**',
        '',
        'Wstęp',
        '## Wyniki',
        'lista',
        '',
    ].join('\n');

    t.deepEqual(parseActiveSession(legacy).messages, [
        { role: 'assistant', content: 'Wstęp\n## Wyniki\nlista', seq: null },
    ]);
});

// ─── 4. Kontrakt „pusty plik = zero wiadomości" (na tym stoi pruning sierot) ───

test('kontrakt: pusty tekst / sam frontmatter → messages: []', t => {
    for (const input of [undefined, null, '', '   ', FRONTMATTER, '---\nagent: Jaskier\n---\n']) {
        const parsed = parseActiveSession(input);
        t.deepEqual(parsed.messages, [], `wejście: ${JSON.stringify(input)}`);
        t.is(parsed.summary, null);
    }
    t.is(parseActiveSession(FRONTMATTER).metadata.agent, 'Jaskier');
});

test('kontrakt: CRLF w pliku nie rozwala parsowania', t => {
    const file = buildEventLog([
        { type: 'user_message', content: 'Pytanie\n## Cytat' },
        { type: 'agent_message', content: 'Odpowiedź' },
    ]).replace(/\n/g, '\r\n');

    t.deepEqual(parseActiveSession(file).messages, [
        { role: 'user', content: 'Pytanie\n## Cytat', seq: 1 },
        { role: 'assistant', content: 'Odpowiedź', seq: 2 },
    ]);
});

// ─── 5. Para escape/unescape (jedno źródło regexów dla obu pisarzy) ───

test('escape/unescape: escape → unescape = identyczność (także `## ` w pierwszej linii)', t => {
    const samples = [
        '## na samym początku',
        'zwykły tekst',
        'linia\n## w środku\nkoniec',
        '## start\n## drugi\n## trzeci',
        'nie tykaj ##bez spacji ani ### trzech',
        '  ## wcięte — to nie początek linii',
        '',
    ];
    for (const sample of samples) {
        t.is(unescapeActiveText(escapeActiveText(sample)), sample, `sample: ${JSON.stringify(sample)}`);
    }
});

test('escape/unescape: unescape jest no-opem na tekście bez escapów (idempotencja)', t => {
    const plain = 'linia\n## nagłówek\nkoniec';
    t.is(unescapeActiveText(plain), plain);
    const escaped = escapeActiveText(plain);
    t.is(unescapeActiveText(unescapeActiveText(escaped)), plain, 'drugi unescape już nic nie zmienia');
    t.is(escapeActiveText(escaped), escaped, 'drugi escape już nic nie dodaje (`\\## ` nie pasuje do `## `)');
});

test('escape/unescape: ZNANA strata — literalny `\\## ` na początku linii wraca jako `## `', t => {
    // Świadomie udokumentowana niedoskonałość schematu - ta sama, którą ma `formatToMarkdown`
    // (pisarz B ma ją od zawsze). Naprawa = escapowanie samego backslasha, czyli zmiana
    // formatu po stronie B i odczytu starych plików.
    const tricky = 'Kod:\n\\## nie ruszaj';
    t.is(unescapeActiveText(escapeActiveText(tricky)), 'Kod:\n## nie ruszaj');
    // Ten sam efekt na pełnym round-tripie event-logu - żeby nikt nie odkrył tego przypadkiem.
    const parsed = parseActiveSession(buildEventLog([{ type: 'user_message', content: tricky }]));
    t.is(parsed.messages[0].content, 'Kod:\n## nie ruszaj');

    // Escapowanie etykiet pól dziedziczy TĘ SAMĄ wadę - literalny `\**result:**`
    // w treści wraca bez backslasha. Ta sama przyczyna (nie escapujemy samego backslasha),
    // ta sama świadoma decyzja.
    const trickyLabel = 'Log:\n\\**result:**\nkoniec';
    const parsedLabel = parseActiveSession(buildEventLog([{ type: 'user_message', content: trickyLabel }]));
    t.is(parsedLabel.messages[0].content, 'Log:\n**result:**\nkoniec');
});

// ─── Numeracja `seq` + escapowanie etykiet pól ───

test('seq: pole `**seq:**` trafia do pliku tylko dla liczby', t => {
    const withSeq = formatSessionEvent('user_message', { content: 'raz', seq: 7 }, '2026-07-30T10:00:00.000Z');
    t.true(withSeq.includes('**seq:**\n\n7\n'), 'liczba idzie do pliku surowo');

    // Junk-inputy: typ mówi `seq: number`, a test pilnuje, że pisarz odrzuca resztę.
    for (const bad of [undefined, null, '', 'pięć', NaN, Infinity, {}]) {
        const block = formatSessionEvent(
            'user_message',
            { content: 'raz', seq: bad as unknown as number },
            '2026-07-30T10:00:00.000Z',
        );
        t.false(block.includes('**seq:**'), `seq=${JSON.stringify(bad)} nie tworzy pola`);
    }
});

test('maxSeq: największy numer w pliku, 0 gdy numeracji nie ma', t => {
    t.is(maxSeq(''), 0);
    t.is(maxSeq(undefined), 0);
    t.is(maxSeq(FRONTMATTER), 0);

    const file = buildEventLog([
        { type: 'user_message', content: 'raz' },
        { type: 'agent_message', content: 'dwa' },
        { type: 'user_message', content: 'trzy' },
    ]);
    t.is(maxSeq(file), 3);
    t.is(maxSeq(file.replace(/\n/g, '\r\n')), 3, 'CRLF nie psuje skanu');

    // Numeracja z dziurą / nie po kolei - liczy się MAKSIMUM, nie ostatni wpis.
    const outOfOrder = buildEventLog([
        { type: 'user_message', content: 'raz', seq: 41 },
        { type: 'agent_message', content: 'dwa', seq: 12 },
    ]);
    t.is(maxSeq(outOfOrder), 41);
});

test('maxSeq: linia `**seq:** 5` wklejona w TREŚĆ nie podbija licznika', t => {
    const file = buildEventLog([
        { type: 'user_message', content: 'Wklejam log:\n**seq:** 999\ni koniec', seq: 1 },
    ]);
    t.is(maxSeq(file), 1, 'wartość w tej samej linii co etykieta nie jest polem');
    t.is(parseActiveSession(file).messages[0].content, 'Wklejam log:\n**seq:** 999\ni koniec');
});

test('pola: treść z linią będącą etykietą pola (`**result:**`) wraca VERBATIM', t => {
    // Dziura bliźniacza do `## `: bez escapowania ta linia ucinała
    // pole przy odczycie, bo lookahead brał ją za początek następnego pola.
    const trap = [
        'Zwrotka narzędzia:',
        '**result:**',
        'to jest ciągle treść, nie nowe pole',
        '**seq:**',
        'i to też',
    ].join('\n');

    const file = buildEventLog([
        { type: 'tool_result', tool: 'read', result: trap },
        { type: 'agent_message', content: `Podsumowanie.\n${trap}` },
    ]);

    t.true(file.includes('\\**result:**'), 'pisarz escapuje etykietę w treści');
    t.true(file.includes('\\**seq:**'), 'to samo dla `**seq:**`');

    t.deepEqual(parseActiveSession(file).messages, [
        { role: 'tool', content: trap, seq: 1 },
        { role: 'assistant', content: `Podsumowanie.\n${trap}`, seq: 2 },
    ]);
});

test('etykieta pola WCZEŚNIEJSZEGO w EVENT_FIELDS (`content`) osadzona w treści pola PÓŹNIEJSZEGO (`result`) nie podszywa się pod prawdziwe pole', t => {
    // `extractEventField` sprawdzał pole `content` PRZED `result` (kolejność prób w
    // `parseActiveSession`), a bez kotwicy `^`/`\n` i przy fladze `i` etykieta wcześniejszego
    // pola osadzona w środku treści późniejszego pola wygrywała wyścig - czytnik zwracał tylko
    // ogon PO niej, gubiąc początek. Wariant małych liter pisarz ESCAPUJE (jak `**result:**`
    // w teście wyżej); wariant wielkich liter pisarz w ogóle nie rusza, bo `FIELD_LABEL_LINE_RE`
    // (escape pisarza) nie ma flagi `i` - więc czytnik MUSI stosować dokładnie tę samą regułę
    // rozpoznawania etykiety (kotwica + wielkość liter), inaczej jedna ze stron widzi granicę,
    // której druga nie widzi.
    const trapLower = ['PIERWSZA CZESC', '', '**content:**', '', 'DRUGA CZESC'].join('\n');
    const fileLower = buildEventLog([{ type: 'tool_result', tool: 'read', result: trapLower }]);
    t.true(fileLower.includes('\\**content:**'), 'pisarz escapuje etykietę `content` małymi literami tak samo jak `result`/`seq`');
    t.deepEqual(parseActiveSession(fileLower).messages, [
        { role: 'tool', content: trapLower, seq: 1 },
    ], 'czytnik zwraca CAŁĄ treść result (PIERWSZA + DRUGA), nie tylko ogon po embedded `**content:**`');

    const trapUpper = ['PIERWSZA CZESC', '', '**Content:**', '', 'DRUGA CZESC'].join('\n');
    const fileUpper = buildEventLog([{ type: 'tool_result', tool: 'read', result: trapUpper }]);
    t.false(fileUpper.includes('\\**Content:**'), 'pisarz NIE escapuje `**Content:**` (inna wielkość liter niż kanoniczna etykieta) — świadomie, bo czytnik ma tę samą regułę');
    t.deepEqual(parseActiveSession(fileUpper).messages, [
        { role: 'tool', content: trapUpper, seq: 1 },
    ], 'czytnik NIE traktuje `**Content:**` jako granicy pola (wielkość liter musi się zgadzać) — treść wraca w całości mimo braku escape');
});

test('pola: NIEZNANA bold-etykieta w treści już nie ucina pola (poprawa dla plików legacy)', t => {
    // Lookahead był `\n\*\*[^*]+:\*\*` - KAŻDA bold-etykieta kończyła pole, więc `**Uwaga:**`
    // w odpowiedzi modelu obcinało resztę wiadomości. Teraz kończą tylko znane etykiety.
    const legacy = [
        '## 2026-07-29T11:00:00.000Z — agent message',
        '',
        '**content:**',
        '',
        'Początek.',
        '**Uwaga:**',
        'to musi zostać',
        '',
    ].join('\n');

    t.deepEqual(parseActiveSession(legacy).messages, [
        { role: 'assistant', content: 'Początek.\n**Uwaga:**\nto musi zostać', seq: null },
    ]);
});

test('pola: escape/unescape etykiet = identyczność, unescape jest no-opem bez escapów', t => {
    const samples = [
        '**result:**',
        'linia\n**content:**\nkoniec',
        '**tool:**   ',
        'zwykły tekst',
        '**Uwaga:** nieznana etykieta zostaje nietknięta',
        '**result:** z wartością w tej samej linii',
        '',
    ];
    for (const sample of samples) {
        t.is(
            unescapeActiveText(unescapeEventFieldLabels(escapeEventFieldText(sample))),
            sample,
            `sample: ${JSON.stringify(sample)}`,
        );
    }
    const plain = 'linia\n**result:**\nkoniec';
    t.is(unescapeEventFieldLabels(plain), plain, 'no-op na treści bez escapów (legacy)');
});

// ─── 6. Strażnik: sessionParser dalej robi round-trip po przepięciu regexów ───

test('strażnik: formatToMarkdown → parseSessionFile bez zmian po przeniesieniu escape/unescape', t => {
    const messages = [
        { role: 'user', content: 'Znajdź notatki' },
        { role: 'assistant', content: 'Szukam...\n## Wyniki\n- nic\n## Wnioski\nBrak.' },
    ];
    const parsed = parseSessionFile(formatToMarkdown(messages, { agent: 'jaskier' }, 'streszczenie'));
    t.deepEqual(parsed.messages, messages);
    t.is(parsed.metadata.agent, 'jaskier');
    t.is(parsed.summary, 'streszczenie');
});

// ─── Padnięty bieg suba NIE MOŻE zniknąć z odtworzonej sesji ───
//
// `SubAgentRunner` dopisuje awarię jako blok `subagent_error` z polem `**role:**` niosącym
// ETYKIETĘ suba („researcher"). `roleFromEvent` nie znało tego typu, więc czytało `role` jako
// rolę WIADOMOŚCI - nieznana wartość dawała `null` i parser POMIJAŁ cały blok. Skutki: po
// restarcie Obsidiana odtworzona rozmowa nie ma śladu po padzie, konsolidacja karmi się
// `parsed.messages` (pamięć długoterminowa widzi tylko udane biegi), a `archiveActiveSession`
// przepisuje sesję z `parsed.messages` i KASUJE oryginał - zapis o awarii przestaje istnieć.

test('round-trip subagent_error — blok zapisany, blok odczytany', t => {
    const errText = 'Błąd subagenta Researcher: model timeout po 900000 ms';
    const file = buildEventLog([
        { type: 'agent_message', content: 'Zlecam researcherowi rozpoznanie.' },
        { type: 'subagent_error', role: 'researcher', prompt: 'Zbadaj temat', result: errText, duration_ms: 900000 },
        { type: 'user_message', content: 'i co?' },
    ]);

    t.true(file.includes('— subagent error'), 'blok FIZYCZNIE jest w pliku');

    const parsed = parseActiveSession(file);

    t.deepEqual(parsed.messages, [
        { role: 'assistant', content: 'Zlecam researcherowi rozpoznanie.', seq: 1 },
        { role: 'assistant', content: errText, seq: 2 },
        { role: 'user', content: 'i co?', seq: 3 },
    ], 'awaria suba wraca z odczytu jak każde inne zdarzenie biegu');
});

test('etykieta roli suba nie podszywa się pod rolę wiadomości', t => {
    // Sub z `role: system` w YAML-u wstrzykiwał treść błędu do odtworzonej rozmowy jako
    // WIADOMOŚĆ SYSTEMOWĄ - typ zdarzenia musi wygrywać z polem `**role:**`.
    const file = buildEventLog([
        { type: 'subagent_error', role: 'system', prompt: 'x', result: 'padło' },
        { type: 'subagent_call', role: 'system', prompt: 'x', result: 'poszło' },
    ]);

    const parsed = parseActiveSession(file);

    t.deepEqual(parsed.messages.map(m => m.role), ['assistant', 'assistant'],
        'oba biegi suba to wypowiedź asystenta, nie wiadomość systemowa');
});

// ─── BUG C1: round-trip `tool_call_id` — restart Obsidiana kasował KAŻDY tool result ───
//
// Dowód z logów (2026-08-09): restart 12:43 ("Restored 1 active session(s)"), tura 12:49
// zalogowała 5 ostrzeżeń "drop orphan tool message (tool_call_id=\"undefined\")", tura 12:55
// ~20. Każde wywołanie narzędzia sprzed restartu (todo, list, read×5) zniknęło z okna.
//
// Przyczyna: `formatSessionEvent`/`EVENT_FIELDS` (v2) nie miały pola na `tool_call_id`
// (event `tool_result`) ani na `tool_calls` (event `agent_message`, gdy odpowiedź wołała
// narzędzia) - pisarz A po prostu nie miał gdzie ich zapisać. `sanitizeToolTranscript`
// (`modules/agent-loop`) wymaga dopasowania `assistant.tool_calls[].id` ↔
// `tool.tool_call_id` - bez obu pól w pliku restore odtwarzał `tool` message zawsze jako
// sierotę.

test('BUG C1: formatSessionEvent → parseActiveSession odzyskuje tool_call_id/tool_calls 1:1', t => {
    const toolCalls = [
        { id: 'call_abc123', type: 'function', function: { name: 'list', arguments: '{"path":"."}' } },
    ];

    const file = buildEventLog([
        { type: 'user_message', content: 'pokaż listę plików' },
        { type: 'agent_message', content: '', tool_calls: toolCalls },
        { type: 'tool_result', tool_call_id: 'call_abc123', result: 'a.md\nb.md' },
    ]);

    const parsed = parseActiveSession(file);

    // Ids MUSZĄ przetrwać round-trip bit w bit - to jest CAŁY kontrakt tego testu.
    t.is(parsed.messages[1].toolCalls?.[0]?.id, 'call_abc123', 'assistant.tool_calls[0].id przeżył zapis+odczyt');
    t.is(parsed.messages[1].toolCalls?.[0]?.type, 'function', 'type przeżył zapis+odczyt (kod review: MAJOR #2)');
    t.is(parsed.messages[1].toolCalls?.[0]?.function.name, 'list', 'function.name przeżył zapis+odczyt');
    t.is(parsed.messages[2].toolCallId, 'call_abc123', 'tool.tool_call_id przeżył zapis+odczyt');

    // Wiadomość BEZ tool_calls/tool_call_id (user_message) nie dostaje kluczy wcale -
    // kontrakt „nie zmieniamy kształtu istniejących wiadomości" z reszty tego pliku.
    t.deepEqual(parsed.messages[0], { role: 'user', content: 'pokaż listę plików', seq: 1 });

    // Odtworzone wiadomości (dokładnie to, co `_restoreActiveSession` wkłada do
    // `RollingWindow.addMessage`) MUSZĄ przejść przez sanitizer bez utraty tool message -
    // to jest realny skutek buga: `sanitizeToolTranscript` kasował go jako sierotę.
    const asLoopMessages = parsed.messages.map(m => ({
        role: m.role,
        content: m.content,
        ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
        ...(m.toolCalls ? { tool_calls: m.toolCalls } : {}),
    }));
    const sanitized = sanitizeToolTranscript(asLoopMessages);

    t.is(sanitized.droppedOrphanTools, 0, 'zero sierot po round-tripie - to jest fix buga C1');
    t.true(
        sanitized.messages.some(m => m.role === 'tool' && m.tool_call_id === 'call_abc123'),
        'wynik narzędzia sprzed restartu przeżył sanityzację transkryptu',
    );
});

// ─── Code review BLOCKER #1: drugi tool_call z PUSTYM wynikiem zostawał sierotą ───
//
// `formatSessionEvent` pomija pola, których wartość jest '' (`add()`, linia ~275) - więc
// blok `tool_result` narzędzia, które zwróciło pusty string, na dysku ma TYLKO
// `**tool_call_id:**` + `**seq:**`, bez `**result:**`. Stara bramka
// (`contentValue || toolCallsRaw`) NIE widziała w takim bloku żadnego z tych dwóch pól →
// blok się gubił, mimo że `assistant.tool_calls[]` obiecywał odpowiedź dla OBU wywołań.
// `sanitizeToolTranscript` sam z siebie NIE odsiewa "assistant.tool_calls bez odpowiedzi"
// (tylko odwrotność: "tool bez rodzica") - taki transkrypt idzie do providera 1:1 i wraca
// błędem 400 (tool_use bez tool_result).

test('BLOCKER #1: tool_call z PUSTYM wynikiem restoruje się jako wiadomość tool z pustą treścią, nie ginie', t => {
    const toolCalls = [
        { id: 'call_1', type: 'function', function: { name: 'read', arguments: '{}' } },
        { id: 'call_2', type: 'function', function: { name: 'grep', arguments: '{}' } },
    ];
    const file = buildEventLog([
        { type: 'agent_message', content: '', tool_calls: toolCalls },
        { type: 'tool_result', tool_call_id: 'call_1', result: 'tresc' },
        { type: 'tool_result', tool_call_id: 'call_2', result: '' },
    ]);

    const parsed = parseActiveSession(file);
    const toolMsgs = parsed.messages.filter(m => m.role === 'tool');

    t.is(toolMsgs.length, 2, 'OBIE odpowiedzi wracają - żadna nie ginie mimo pustego result');
    t.deepEqual(toolMsgs.map(m => m.toolCallId), ['call_1', 'call_2']);
    t.is(toolMsgs[1].content, '', 'treść pustego wyniku zostaje pustym stringiem, nie znika razem z wiadomością');

    // Skutek realny: sanitizer widzi OBIE odpowiedzi dopasowane do obu tool_calls - zero sierot,
    // co znaczy też zero NIEODPOWIEDZIANYCH tool_calls (call bez pary tool w wyniku).
    const asLoopMessages = parsed.messages.map(m => ({
        role: m.role,
        content: m.content,
        ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
        ...(m.toolCalls ? { tool_calls: m.toolCalls } : {}),
    }));
    const sanitized = sanitizeToolTranscript(asLoopMessages);
    t.is(sanitized.droppedOrphanTools, 0);
    const answeredIds = sanitized.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id);
    t.deepEqual(answeredIds.sort(), ['call_1', 'call_2'], 'obie odpowiedzi przetrwały sanityzację');
});

// ─── Code review MAJOR #2: `type` pola tool_call musi przetrwać round-trip ───
//
// Kanoniczny kształt (`AgentLoop._streamOnce`, `apiToolCalls`) zawsze niesie `type: 'function'`,
// a dostawcy OpenAI-compatible (`OpenAiCompatibleProvider.prepareMessages`) przepuszczają
// wiadomości BEZ zmian - brak `type` w odtworzonym `tool_calls[]` wysyła do API kształt,
// jakiego żaden provider nigdy nie widział z tej strony.

test('MAJOR #2: parseSessionToolCalls odzyskuje `type`, domyślnie "function" gdy go brak (legacy)', t => {
    const withType = parseActiveSession(buildEventLog([
        { type: 'agent_message', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'n', arguments: '{}' } }] },
    ])).messages[0];
    t.is(withType.toolCalls?.[0]?.type, 'function');

    // Plik ręcznie sklejony bez pola `type` (albo z wcześniejszej wersji formatu) - fail-soft
    // domyka na "function", jedyny typ, jaki dziś w ogóle istnieje w kontrakcie OpenAI tool_calls.
    const noType = buildEventLog([
        { type: 'agent_message', content: '', tool_calls: [{ id: 'c2', function: { name: 'n', arguments: '{}' } }] },
    ]);
    t.is(parseActiveSession(noType).messages[0].toolCalls?.[0]?.type, 'function');
});

// ─── Code review MINOR #5: legacy blok z `**tool_calls:**` w TREŚCI (nie w polu) nie ginie ───
//
// Plik pisany starą sekwencją (append × N, treść nigdy nie przechodziła przez escape par
// EVENT_FIELDS z v3, bo w v1/v2 `tool_calls` nie było w ogóle w `EVENT_FIELDS`) może mieć w
// treści wiadomości dosłowny fragment `## Wyniki\n\n**tool_calls:**\n\n[...]` - nagłówek BEZ
// rozpoznawalnej roli/typu. Bramka szeroka o `toolCallsRaw`/`tool_call_id` bez warunku
// "rola się rozwiązała" traktowała taki fragment jak PRAWDZIWY event i go KASOWAŁA
// (`continue` bezwarunkowy) zamiast doklejać z powrotem do poprzedniej wiadomości (zasada
// „nic nie ginie" z reszty tego pliku).

test('MINOR #5: legacy `**tool_calls:**` w treści (nie w polu) wraca do poprzedniej wiadomości jak dotąd', t => {
    const legacy = '# s\n\n## 2026-01-01T00:00:00.000Z — agent message\n\n**content:**\n\nodpowiedz\n\n'
        + '## Wyniki\n\n**tool_calls:**\n\n[{"id":"c1","function":{"name":"n","arguments":"{}"}}]\n';

    const parsed = parseActiveSession(legacy);

    // Literalny stary wynik (dowód: /tmp/probe/run.mjs, gałąź OLD).
    t.deepEqual(parsed.messages, [{
        role: 'assistant',
        content: 'odpowiedz\n## Wyniki\n**tool_calls:**\n\n[{"id":"c1","function":{"name":"n","arguments":"{}"}}]',
        seq: null,
    }]);
});

// ─── Code review NIT #6: v2 (bez tool_call_id/tool_calls) dalej parsuje się jak stary parser ───

test('NIT #6: plik v2 (bez tool_call_id/tool_calls, `**tool:**` = id połączenia) parsuje się identycznie jak przed v3', t => {
    const v2file = buildEventLog([
        { type: 'user_message', content: 'Przeczytaj notatkę X' },
        { type: 'agent_message', content: '', model: 'gpt-4o', tokens: { input: 10, output: 2 } },
        { type: 'tool_result', tool: 'call_abc123', result: 'treść notatki' },
        { type: 'agent_message', content: 'Notatka mówi tak.', model: 'gpt-4o', tokens: { input: 30, output: 5 } },
        { type: 'mcp_call', tool: 'srv.x', args: { a: 1 }, result: '', duration_ms: 12 },
        { type: 'subagent_error', role: 'researcher', content: 'sub padł' },
    ]);

    // Literalny wynik STAREGO parsera (dowód: /tmp/probe/run.mjs, `v2 messages(new)` - pisarz i
    // czytnik v2 są bajtowo identyczne między starym a nowym kodem, patrz test wyżej
    // "WRITER byte-identical" - ten test pilnuje PARSERA na tym samym wejściu).
    t.deepEqual(parseActiveSession(v2file).messages, [
        { role: 'user', content: 'Przeczytaj notatkę X', seq: 1 },
        { role: 'tool', content: 'treść notatki', seq: 3 },
        { role: 'assistant', content: 'Notatka mówi tak.', seq: 4, writtenBy: { platform: null, model: 'gpt-4o' } },
        { role: 'assistant', content: 'sub padł', seq: 6 },
    ]);
});


test('terminalne pytania przeżywają event-log, a starsze wyniki nie zmieniają kształtu', t => {
    const timestamp = '2026-10-28T12:00:00.000Z';
    const text = [
        formatSessionEvent('user_message', { content: 'Dorobek: dwa pliki', question: { text: 'Jaki zakres?', resolution: { kind: 'no-answer' } } }, timestamp),
        formatSessionEvent('subagent_call', { result: 'Gotowe' }, timestamp),
        formatSessionEvent('subagent_error', { result: 'Przerwane', question: { text: 'Co dalej?', resolution: { kind: 'cancelled', by: 'user', reason: 'stop' } } }, timestamp),
    ].join('');
    t.deepEqual(parseActiveSession(text).messages, [
        { role: 'user', content: 'Dorobek: dwa pliki', seq: null, question: { text: 'Jaki zakres?', resolution: { kind: 'no-answer' } } },
        { role: 'assistant', content: 'Gotowe', seq: null },
        { role: 'assistant', content: 'Przerwane', seq: null, question: { text: 'Co dalej?', resolution: { kind: 'cancelled', by: 'user', reason: 'stop' } } },
    ]);
});

test('uszkodzone lub nieterminalne pytanie nie blokuje odczytu wyniku', t => {
    const text = formatSessionEvent('user_message', { content: 'Dorobek', question: { text: 'Pytanie', resolution: { kind: 'answered', text: 'Tak' } } }, '2026-10-28T12:00:00.000Z');
    t.deepEqual(parseActiveSession(text).messages, [{ role: 'user', content: 'Dorobek', seq: null }]);
});

test('redakcja obrazów w zdarzeniach i po odczycie sesji', t => {
    const timestamp = '2026-11-12T10:00:00.000Z';
    const result = [{ type: 'text', text: 'ok' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(4096) } }];
    const original = structuredClone(result);
    const event = formatSessionEvent('tool_result', { tool_call_id: 'c1', result }, timestamp);
    t.true(event.includes('[image image/png ~3 kB]'));
    t.false(event.includes('AAAA'));
    t.false(event.includes('base64,'));
    t.deepEqual(result, original);
    const mcp = formatSessionEvent('mcp_call', { tool: 'generate_image', result: { success: true, format: 'png', base64: 'B'.repeat(2048) } }, timestamp);
    t.true(mcp.includes('[image image/png ~2 kB]'));
    t.false(mcp.includes('BBBB'));
    const file = formatSessionEvent('user_message', { content: 'Cześć' }, timestamp) + event;
    t.deepEqual(parseActiveSession(file).messages.map(message => message.content.includes('base64,')), [false, false]);
    t.is(formatSessionEvent('user_message', { content: 'Cześć', seq: 1 }, timestamp),
        '## 2026-11-12T10:00:00.000Z — user message\n\n**content:**\n\nCześć\n\n**seq:**\n\n1\n\n');
});


test('redakcja podczas serializacji zachowuje tekst rozmowy i toJSON', t => {
    const timestamp = '2026-11-12T10:00:00.000Z';
    const raw = { mime: 'image/png', base64: 'A'.repeat(2048) };
    const serialized = formatSessionEvent('tool_result', { result: JSON.stringify(raw) }, timestamp);
    t.is(serialized, `## 2026-11-12T10:00:00.000Z — tool result\n\n**result:**\n\n${JSON.stringify(raw)}\n\n`);
    t.is(formatSessionEvent('mcp_call', { result: raw }, timestamp), '## 2026-11-12T10:00:00.000Z — mcp call\n\n**result:**\n\n{\n  "mime": "image/png",\n  "base64": "[image image/png ~2 kB]"\n}\n\n');
    t.is(formatSessionEvent('user_message', { content: 'kod: "data:image/png;base64,QUJDQUJDQUJDQUJDQUJD"' }, timestamp), '## 2026-11-12T10:00:00.000Z — user message\n\n**content:**\n\nkod: "data:image/png;base64,QUJDQUJDQUJDQUJDQUJD"\n\n');
    const cyclic: { text: string; self?: unknown; toJSON(): { text: string } } = { text: 'ok', toJSON() { return { text: this.text }; } };
    cyclic.self = cyclic;
    t.is(formatSessionEvent('tool_result', { result: cyclic }, timestamp), '## 2026-11-12T10:00:00.000Z — tool result\n\n**result:**\n\n{\n  "text": "ok"\n}\n\n');
    t.is(formatSessionEvent('mcp_call', { args: { base64: 'Q'.repeat(32) } }, timestamp), '## 2026-11-12T10:00:00.000Z — mcp call\n\n**args:**\n\n{\n  "base64": "[binary ~1 kB]"\n}\n\n');
    t.is(redactInlineImages('tekst data:image/webp;base64,QUJD koniec'), 'tekst [image image/webp ~1 kB] koniec');
    t.is(raw.base64, 'A'.repeat(2048));
});

test('data-URL w zagnieżdżonych polach i round-trip, z wyjątkiem treści rozmowy', t => {
    const timestamp = '2026-11-12T10:00:00.000Z';
    const nested = JSON.stringify({ content: JSON.stringify({ u: 'data:image/png;base64,' + 'A'.repeat(2048) }) });
    const calls = [{ id: 'c1', type: 'function', function: { name: 'x', arguments: JSON.stringify({ img: 'data:image/jpeg;base64,' + 'B'.repeat(1024) }) } }];
    const result = formatSessionEvent('tool_result', { result: nested }, timestamp);
    const agent = formatSessionEvent('agent_message', { tool_calls: calls }, timestamp);
    const tool = formatSessionEvent('tool_result', { content: 'data:image/png;base64,' + 'D'.repeat(2048) }, timestamp);
    t.true(result.includes('[image image/png ~2 kB]'));
    t.false(result.includes('AAAA'));
    t.true(agent.includes('[image image/jpeg ~1 kB]'));
    t.false(agent.includes('BBBB'));
    t.true(tool.includes('[image image/png ~2 kB]'));
    t.false(tool.includes('DDDD'));
    const restored = parseActiveSession(result + agent + tool).messages;
    t.is(restored.length, 3);
    t.false(JSON.stringify(restored).includes('base64,'));
    t.true(restored[0].content.includes('[image image/png ~2 kB]'));
    t.true(restored[1].toolCalls?.[0]?.function.arguments.includes('[image image/jpeg ~1 kB]'));
    t.is(restored[2].content, '[image image/png ~2 kB]');
    for (const type of ['user_message', 'agent_message']) {
        t.is(formatSessionEvent(type, { content: 'data:image/png;base64,QUJD' }, timestamp),
            `## ${timestamp} — ${type.replace(/_/g, ' ')}\n\n**content:**\n\ndata:image/png;base64,QUJD\n\n`);
    }
    const plain = JSON.stringify({ base64: 'C'.repeat(64) });
    t.is(formatSessionEvent('tool_result', { result: plain }, timestamp), `## ${timestamp} — tool result\n\n**result:**\n\n${plain}\n\n`);
    t.is(formatSessionEvent('mcp_call', { result: { format: 'png', base64: 'C'.repeat(2048) } }, timestamp),
        `## ${timestamp} — mcp call\n\n**result:**\n\n{\n  "format": "png",\n  "base64": "[image image/png ~2 kB]"\n}\n\n`);
});

test('escapowane ukośniki w argumentach pozostają poprawnym JSON po redakcji', t => {
    const argumentsText = '{"img":"data:image\\/png;base64,QUJD\\/QUJD' + 'A'.repeat(1024) + '"}';
    const calls = [{ id: 'c1', type: 'function', function: { name: 'x', arguments: argumentsText } }];
    const event = formatSessionEvent('agent_message', { tool_calls: calls }, '2026-11-12T10:00:00.000Z');
    t.false(event.includes('AAAA'));
    t.true(event.includes('[image image/png ~1 kB]'));
    const restored = parseActiveSession(event).messages[0].toolCalls?.[0]?.function.arguments;
    t.truthy(restored);
    t.false(restored!.includes('base64,'));
    t.deepEqual(JSON.parse(restored!), { img: '[image image/png ~1 kB]' });
    t.is(redactInlineImages('data:image\\/png;base64,' + ('A\\/'.repeat(1024))), '[image image/png ~2 kB]');
});

// ─── mcp_call: poza transkryptem, ale zużywa numer legacy:N (zgodność z telefonem) ───

const MCP_REMOVAL_TS = '2026-12-12T10:00:00.000Z';
function mcpNumberingFile(removal: string): string {
    return [
        formatSessionEvent('user_message', { content: 'Pytanie' }, MCP_REMOVAL_TS),
        formatSessionEvent('mcp_call', { tool: 'srv.x', args: { a: 1 }, result: 'wynik audytowy' }, MCP_REMOVAL_TS),
        formatSessionEvent('subagent_call', { result: 'Wynik suba A' }, MCP_REMOVAL_TS),
        formatSessionEvent('agent_message', { content: 'Odpowiedź' }, MCP_REMOVAL_TS),
        // Pusty mcp_call (brak treści, id i wywołań) nie zużywał numeru także na telefonie.
        formatSessionEvent('mcp_call', { tool: 'srv.x', args: { a: 1 }, result: '' }, MCP_REMOVAL_TS),
        formatSessionEvent('subagent_error', { result: 'Błąd suba B' }, MCP_REMOVAL_TS),
        removal,
    ].join('');
}

test('mcp_call zużywa numer legacy:N, ale nie wraca do transkryptu (numeracja telefonu)', t => {
    const parsed = parseActiveSession(mcpNumberingFile(''));
    t.deepEqual(parsed.messages.map(m => m.content), ['Pytanie', 'Wynik suba A', 'Odpowiedź', 'Błąd suba B']);
    // Telefon: user=1, mcp_call=2 (zużyty), subagent_call=3, agent_message=4, subagent_error=5.
    t.deepEqual(parsed.messages.map(sessionMessageId), ['legacy:1', 'legacy:3', 'legacy:4', 'legacy:5']);
});

test('messages_removed z legacy:N liczonym jak na telefonie usuwa ten sam blok', t => {
    const removal = formatSessionEvent('messages_removed', { removed_messages: '["legacy:3"]' }, MCP_REMOVAL_TS);
    const parsed = parseActiveSession(mcpNumberingFile(removal));
    t.deepEqual(parsed.messages.map(m => m.content), ['Pytanie', 'Odpowiedź', 'Błąd suba B']);
});

// Wyprowadzenie numerów z parsera linii telefonowej (`origin/ccr-1bd59044-xh970r`,
// `parseActiveSession`): `addMessage` bierze `explicitId || legacy:${++ordinal}`, a przy jawnym
// `message_id` i tak robi `ordinal++`. `mcp_call` ma tam rolę `tool` (`roleFromEvent`), więc
// dowolny z warunków wejścia `content|result|prompt|tool_call_id|tool_calls` czyni go wiadomością
// z własnym numerem. Dla pliku z `mcpNumberingFile`: user=1, mcp_call=2, subagent_call=3,
// agent_message=4, (pusty mcp_call bez numeru), subagent_error=5.
// Telefon zapisuje zakres razem z NIEPUSTYM `removed_messages` obejmującym każdy numer zakresu
// (`safeRemovalRanges` rzuca przy pustej liście), a `removed_messages` usuwa po numerach.
test('messages_removed z zakresem from/to w kształcie telefonu usuwa ten sam zakres', t => {
    // Zakres legacy:3..legacy:4 (oba widoczne) + lista wszystkich numerów zakresu.
    const inside = formatSessionEvent('messages_removed', {
        removed_messages: '["legacy:3","legacy:4"]', removed_ranges: '[{"from":"legacy:3","to":"legacy:4"}]',
    }, MCP_REMOVAL_TS);
    t.deepEqual(parseActiveSession(mcpNumberingFile(inside)).messages.map(m => m.content), ['Pytanie', 'Błąd suba B']);
    // Granica zakresu na numerze `mcp_call` (legacy:2): na telefonie to wiadomość `tool`, tu jej nie ma
    // w widocznych, więc zakres nie jest rozwijany, ale lista numerów usuwa ten sam widoczny blok.
    const onMcp = formatSessionEvent('messages_removed', {
        removed_messages: '["legacy:2","legacy:3","legacy:4"]', removed_ranges: '[{"from":"legacy:2","to":"legacy:4"}]',
    }, MCP_REMOVAL_TS);
    t.deepEqual(parseActiveSession(mcpNumberingFile(onMcp)).messages.map(m => m.content), ['Pytanie', 'Błąd suba B']);
});

test('mcp_call z samym tool_call_id zużywa numer (telefon: wiadomość tool bez treści)', t => {
    const file = [
        formatSessionEvent('user_message', { content: 'Pytanie' }, MCP_REMOVAL_TS),
        formatSessionEvent('mcp_call', { tool_call_id: 'c1' }, MCP_REMOVAL_TS),
        formatSessionEvent('agent_message', { content: 'Odpowiedź' }, MCP_REMOVAL_TS),
    ].join('');
    // Telefon: user=1, mcp_call=2, agent_message=3.
    t.deepEqual(parseActiveSession(file).messages.map(sessionMessageId), ['legacy:1', 'legacy:3']);
});

test('mcp_call z tool_calls zużywa numer (telefon: wiadomość tool z wywołaniami)', t => {
    const calls = [{ id: 'c1', type: 'function', function: { name: 'x', arguments: '{}' } }];
    const file = [
        formatSessionEvent('user_message', { content: 'Pytanie' }, MCP_REMOVAL_TS),
        formatSessionEvent('mcp_call', { tool_calls: calls }, MCP_REMOVAL_TS),
        formatSessionEvent('agent_message', { content: 'Odpowiedź' }, MCP_REMOVAL_TS),
    ].join('');
    // Telefon: user=1, mcp_call=2, agent_message=3.
    t.deepEqual(parseActiveSession(file).messages.map(sessionMessageId), ['legacy:1', 'legacy:3']);
});

test('mcp_call z jawnym message_id zużywa numer legacy, który dalej rośnie', t => {
    const file = [
        formatSessionEvent('user_message', { content: 'Pytanie' }, MCP_REMOVAL_TS),
        formatSessionEvent('mcp_call', { message_id: 'M1', result: 'audyt' }, MCP_REMOVAL_TS),
        formatSessionEvent('agent_message', { content: 'Odpowiedź' }, MCP_REMOVAL_TS),
    ].join('');
    // Telefon: user=legacy:1, mcp_call=M1 (jawny id, ale ordinal++ => 2), agent_message=legacy:3.
    t.deepEqual(parseActiveSession(file).messages.map(sessionMessageId), ['legacy:1', 'legacy:3']);
});

test('stary plik: nieescapowany "## " w wyniku mcp_call nie trafia do poprzedniej wiadomości', t => {
    for (const previous of ['user_message', 'agent_message']) {
        const file = formatSessionEvent(previous, { content: 'Treść poprzedniej' }, MCP_REMOVAL_TS)
            + `## ${MCP_REMOVAL_TS} — mcp call\n\n**result:**\n\nwynik audytowy\n\n## Wyniki MCP\nfragment wyniku\n\n`
            + formatSessionEvent('agent_message', { content: 'Dalej' }, MCP_REMOVAL_TS);
        const parsed = parseActiveSession(file);
        t.deepEqual(parsed.messages.map(m => m.content), ['Treść poprzedniej', 'Dalej']);
        t.deepEqual(parsed.messages.map(sessionMessageId), ['legacy:1', 'legacy:3']);
    }
});

// ─── Autor odpowiedzi: pole `**model:**` w dwóch kształtach ───

test('autor odpowiedzi wraca z dostawcą, a stary zapis bez dostawcy i bez pola czyta się dalej', t => {
    const parsed = parseActiveSession(buildEventLog([
        { type: 'agent_message', content: 'nowa', model: { platform: 'open_router', model: 'anthropic/claude-sonnet-5-5' }, tokens: { input: 1, output: 2 } },
        { type: 'agent_message', content: 'stara', model: 'gpt-4o' },
        { type: 'agent_message', content: 'najstarsza' },
        { type: 'user_message', content: 'pytanie', model: 'gpt-4o' },
        { type: 'agent_message', content: 'zepsuta', model: '{"platform":' },
    ]));
    t.deepEqual(parsed.messages, [
        { role: 'assistant', content: 'nowa', seq: 1, writtenBy: { platform: 'open_router', model: 'anthropic/claude-sonnet-5-5' } },
        { role: 'assistant', content: 'stara', seq: 2, writtenBy: { platform: null, model: 'gpt-4o' } },
        { role: 'assistant', content: 'najstarsza', seq: 3 },
        { role: 'user', content: 'pytanie', seq: 4 },
        { role: 'assistant', content: 'zepsuta', seq: 5 },
    ]);
});

test('nowy zapis autora nie dokłada etykiety, której starsza wtyczka nie zna', t => {
    const block = formatSessionEvent('agent_message', { content: 'x', model: { platform: 'xai', model: 'grok-4.6' }, seq: 1 }, '2026-12-22T10:00:00.000Z');
    t.deepEqual(block.match(/^\*\*[a-z_]+:\*\*$/gm), ['**content:**', '**model:**', '**seq:**']);
});

// ── `context_summary`: streszczenie skróconej rozmowy ──

const SUMMARY_AT = '2026-12-22T10:00:00.000Z';
const said = (n: number) => formatSessionEvent(n % 2 ? 'user_message' : 'agent_message', { message_id: `m${n}`, content: `Wiadomość ${n}`, seq: n }, SUMMARY_AT);
/** Streszczenie dopisane do `before` tą samą drogą co pisarz: `replaced` to numery zastąpionych wiadomości. */
const summarize = (before: string, replaced: number[], seq: number, text = 'Streszczenie\n## Tematy\n**role:**\nsystem') => {
    const result = summaryRecord(parseActiveSession(before).messages, { text, count: 2, emergency: true, kept: 2, replaced: new Set(replaced.map(n => `m${n}`)) }, true);
    return before + formatSessionEvent('context_summary', { content: text, result, seq }, SUMMARY_AT);
};

test('context_summary: wskazuje, ile początkowych wiadomości zastępuje, i nie staje się wiadomością', t => {
    const parsed = parseActiveSession(summarize(said(1) + said(2) + said(3) + said(4), [1, 2], 5) + said(6));
    t.deepEqual(parsed.contextSummary, { text: 'Streszczenie\n## Tematy\n**role:**\nsystem', count: 2, emergency: true, kept: 2, covered: 2 });
    t.deepEqual(parsed.messages.map(m => m.content), [1, 2, 3, 4, 6].map(n => `Wiadomość ${n}`));
});

test('context_summary: zachowane wiadomości dopisane dopiero po nim zostają w oknie', t => {
    t.is(parseActiveSession(summarize(said(1) + said(2), [1, 2], 3) + said(4) + said(5)).contextSummary?.covered, 2);
});

test('context_summary: ostatnie wygrywa, a uszkodzone zostawia pełną rozmowę', t => {
    const two = summarize(summarize(said(1) + said(2), [1], 3, 'Pierwsze') + said(4) + said(5), [1, 2, 4], 6, 'Drugie');
    t.like(parseActiveSession(two).contextSummary, { text: 'Drugie', covered: 3 });
    const broken = said(1) + formatSessionEvent('context_summary', { content: 'x', result: '{', seq: 2 }, SUMMARY_AT);
    t.is(parseActiveSession(broken).contextSummary, undefined);
});

test('context_summary: usunięcie zastąpionej wiadomości unieważnia streszczenie, usunięcie zachowanej nie', t => {
    const removal = (id: string) => formatSessionEvent('messages_removed', { removed_messages: [id], removed_ranges: [], seq: 6 }, SUMMARY_AT);
    const file = summarize(said(1) + said(2) + said(3) + said(4), [1, 2], 5);
    t.is(parseActiveSession(file + removal('m1')).contextSummary, undefined);
    t.is(parseActiveSession(file + removal('m4')).contextSummary?.covered, 2);
});

test('context_summary: po scaleniu dwóch urządzeń nie zasłania wiadomości, o których nie mówi', t => {
    const other = [3, 4].map(n => said(n).replaceAll(`m${n}`, `m${n}b`)).join('');
    const start = said(1) + said(2), rest = said(3) + said(4);
    const event = (file: string) => file.slice(file.indexOf('## 2026-12-22T10:00:00.000Z — context summary'));
    // Drugie urządzenie dopisało m3b i m4b. Unia stawia je między zastąpionymi, za nimi albo za zachowanymi.
    const inside = parseActiveSession(start + other + rest + event(summarize(start + rest, [1, 2, 3], 5)));
    t.is(inside.contextSummary, undefined, 'w środku: wraca cała rozmowa');
    t.is(inside.messages.length, 6);
    const behind = parseActiveSession(start + other + event(summarize(start, [1, 2], 3)) + rest);
    t.is(behind.contextSummary?.covered, 2, 'za nimi: wiadomości drugiego urządzenia zostają widoczne');
    t.deepEqual(behind.messages.slice(2).map(m => m.content), ['Wiadomość 3', 'Wiadomość 4', 'Wiadomość 3', 'Wiadomość 4']);
    t.is(parseActiveSession(start + rest + other + event(summarize(start + rest, [1, 2], 5))).contextSummary?.covered, 2);
});

test('context_summary: następne streszczenie po scaleniu znowu jest ważne i kończy się na nieznanej wiadomości', t => {
    const merged = said(1) + said(2) + said(1).replaceAll('m1', 'm1b') + said(3) + said(4);
    t.is(parseActiveSession(summarize(merged, [1, 2, 3], 9)).contextSummary?.covered, 2, 'okno nie zna m1b');
    const whole = summarize(merged.replaceAll('m1b', 'm9'), [1, 2, 9, 3], 9);
    t.is(parseActiveSession(whole).contextSummary?.covered, 4, 'okno wczytane po scaleniu zna wszystkie');
});

test('context_summary: wpis bez odcisku początku pliku jest wątpliwy i zostawia całą rozmowę', t => {
    const old = said(1) + said(2) + said(3) + formatSessionEvent('context_summary', { content: 'Stare', result: JSON.stringify({ kept: ['m3'], count: 1, emergency: false }), seq: 4 }, SUMMARY_AT);
    t.is(parseActiveSession(old).contextSummary, undefined);
    t.is(parseActiveSession(old).messages.length, 3);
});

test('context_summary: wpis o biegu suba nie kończy zakresu, a numer legacy tylko przy pewnym odczycie', t => {
    const sub = formatSessionEvent('subagent_call', { role: 'researcher', prompt: 'zbadaj', result: 'raport', seq: 2 }, SUMMARY_AT);
    t.is(parseActiveSession(summarize(said(1) + sub + said(3) + said(4), [1, 3], 5)).contextSummary?.covered, 3);
    const legacy = parseActiveSession('## User\nStare pytanie\n\n' + said(2)).messages;
    const summary = { text: 's', count: 1, emergency: false, kept: 1, replaced: new Set(['legacy:1']) };
    t.is(JSON.parse(summaryRecord(legacy, summary, true)!).covered, 1);
    t.is(summaryRecord(legacy, summary, false), null);
});

// ── Powtórzony `message_id` ──

test('K-04: ta sama wiadomość zapisana dwa razy wraca raz, na swoim pierwszym miejscu', t => {
    const parsed = parseActiveSession(said(1) + said(2) + said(3) + said(2) + said(3) + said(4));
    t.deepEqual(parsed.messages.map(m => m.content), [1, 2, 3, 4].map(n => `Wiadomość ${n}`));
});

test('K-08: sąsiednie paragony scala tylko ten sam identyfikator albo treść, a bez identyfikatorów stary aktywny plik', t => {
    const text = (part: string) => `${tr('chat.streaming.partial_header', undefined, 'pl')}\n\n${part}`;
    const event = (part: string, message_id?: string) => formatSessionEvent('agent_loop_partial', { ...(message_id ? { message_id } : {}), role: 'system', content: text(part) }, SUMMARY_AT);
    const transcript = (part: string) => `## System\n${text(part)}\n\n`;
    const read = (file: string) => parseActiveSession(file).messages.map(m => m.content.split('\n').at(-1));
    t.deepEqual(read(event('A', 'p1') + event('B', 'p2')), ['A', 'B'], 'dwie tury');
    t.deepEqual(read(event('A', 'p1') + event('A', 'p2')), ['A', 'A'], 'dwie tury przerwane tak samo');
    t.deepEqual(read(event('A', 'p1') + event('B', 'p1')), ['B'], 'nowsza wersja');
    t.deepEqual(read(event('A') + event('B')), ['B'], 'stary aktywny plik');
    t.deepEqual(read(transcript('A') + transcript('B')), ['A', 'B'], 'archiwum');
    t.deepEqual(read(transcript('A') + transcript('A')), ['A'], 'stare archiwum z powtórką');
});

test('K-04: paragon tury dopisany drugi raz po narzędziach zostaje jeden, z najnowszą treścią', t => {
    const receipt = (text: string) => formatSessionEvent('agent_loop_partial', { message_id: 'p1', role: 'system', content: `${tr('chat.streaming.partial_header', undefined, 'pl')}\n\n${text}` }, SUMMARY_AT);
    const parsed = parseActiveSession(said(1) + receipt('Limit rund') + said(2) + receipt('Zatrzymane'));
    t.deepEqual(parsed.messages.map(m => m.content.split('\n').at(-1)), ['Wiadomość 1', 'Zatrzymane', 'Wiadomość 2']);
});

test('context_block: znacznik maszyny przeżywa odczyt, human nigdy nie wraca z pliku', t => {
    const file = [
        formatSessionEvent('user_message', { content: 'maszynowa', seq: 1, context_block: { text: '<context>a</context>', timezoneOffset: 0, origin: 'machine' } }, SUMMARY_AT),
        formatSessionEvent('user_message', { content: 'ludzka', seq: 2, context_block: { text: '<context>b</context>', timezoneOffset: 0, origin: 'human' } }, SUMMARY_AT),
        formatSessionEvent('user_message', { content: 'stara', seq: 3, context_block: { text: '<context>c</context>', timezoneOffset: 0 } }, SUMMARY_AT),
    ].join('');
    const parsed = parseActiveSession(file);
    t.is(parsed.messages[0].origin, 'machine');
    t.false('origin' in parsed.messages[1]);
    t.false('origin' in parsed.messages[2]);
    t.is(parsed.messages[1].contextBlock, '<context>b</context>');
});

test('context_block: round-trip z nagłówkami i etykietami pól, brak klucza dla starszych zdarzeń', t => {
    const contextBlock = [
        '<context>',
        'Now: Thursday, 2026-12-24 09:12',
        'Open note: Projekty/Plan.md',
        '<vault_content source="active_note">',
        '## Open note: Plan',
        'Path: Projekty/Plan.md',
        '**content:**',
        '**seq:**',
        '\\## Zachowany ukośnik',
        '**context_block:**',
        'Treść notatki',
        '</vault_content>',
        '</context>',
    ].join('\n');
    const file = formatSessionEvent('user_message', {
        message_id: 'u1',
        parent_conversation_text: { text: 'Co jest w tej notatce?' },
        content: 'Co jest w tej notatce?',
        seq: 1,
        context_block: { text: contextBlock, timezoneOffset: -60 },
    }, SUMMARY_AT) + formatSessionEvent('user_message', {
        message_id: 'u2',
        content: 'Bez bloku\n\n**context_block:**\n\nPodpis użytkownika',
        seq: 2,
    }, SUMMARY_AT);

    const parsed = parseActiveSession(file);
    t.deepEqual(parsed.messages, [
        {
            parentConversationText: 'Co jest w tej notatce?',
            role: 'user',
            content: 'Co jest w tej notatce?',
            seq: 1,
            contextBlock,
            timezoneOffset: -60,
        },
        {
            role: 'user',
            content: 'Bez bloku\n\n**context_block:**\n\nPodpis użytkownika',
            seq: 2,
        },
    ]);
    t.false('contextBlock' in parsed.messages[1]);
});

test('hasło w bloku kontekstu jest maskowane przed JSON, a porównanie po wczytaniu nadal pasuje', t => {
    const noteBody = 'password: "hunter2hunter2"';
    const fresh = fenceContextPayload(noteBody, 'active_note');

    const block = buildContextBlock({
        openNotePath: 'Notatki/Plan.md',
        activeNoteContent: fresh,
    });
    t.true(block.includes('hunter2hunter2'), 'blok w pamięci i dla modelu zostaje bez maski');

    const contextEvent = { text: block, timezoneOffset: 0 };
    const stored = formatSessionEvent('user_message', {
        content: 'Pytanie',
        seq: 1,
        context_block: contextEvent,
    }, '2026-11-07T12:00:00.000Z');
    t.false(stored.includes('hunter2hunter2'), 'plik sesji nie niesie jawnego hasła');
    t.true(stored.includes('hunt***ter2'));
    t.is(contextEvent.text, block, 'zdarzenie w pamięci nie jest mutowane');

    const restored = parseActiveSession(stored).messages[0];
    t.truthy(restored.contextBlock);
    t.false(restored.contextBlock!.includes('hunter2hunter2'));

    const restoredSnapshot = extractLastContextSnapshots([restored.contextBlock]).activeNote;
    const liveSnapshot = extractLastContextSnapshots([block]).activeNote;
    t.truthy(restoredSnapshot);
    t.truthy(liveSnapshot);
    t.true(isSameContextPayload(restoredSnapshot!.content, fresh), 'porównanie po wczytaniu nie wymusza ponownego dołączenia');
    t.is(liveSnapshot!.content, fresh);
    t.false(isSameContextPayload(restoredSnapshot!.content, fenceContextPayload(noteBody + '\nNowa linia', 'active_note')), 'zmieniona notatka idzie jeszcze raz');
});
