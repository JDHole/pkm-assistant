import test from 'ava';
import {
    conversationCharBudget, conversationTurns, fitConversations, readConversation, renderConversation, splitConversation,
} from './conversationText.js';
import type { ConversationPart, ConversationTurn } from './conversationText.js';
import { formatSessionEvent } from './activeSessionFormat.js';
import { formatAgentLoopPartial } from '../agent-loop/index.js';
import type { AgentLoopPartialSnapshot, AgentLoopToolOutcome } from '../agent-loop/index.js';
import { setInstructionLanguage, setLocale, t as tr } from '../../core/i18n/index.js';

const AT = '2026-12-01T10:00:00.000Z';
const user = (content: string): ConversationTurn => ({ role: 'user', content });
const agent = (content: string): ConversationTurn => ({ role: 'assistant', content });

test('budżet: 1,2 znaku na token okna, domyślnie 120 tys., nigdy poniżej 25 tys.', t => {
    t.is(conversationCharBudget(100000), 120000);
    t.is(conversationCharBudget(undefined), 120000);
    t.is(conversationCharBudget('śmieć'), 120000);
    t.is(conversationCharBudget(-5), 120000);
    t.is(conversationCharBudget(10000), 25000);
    t.is(conversationCharBudget(200000), 240000);
});

test('budżet: znane okno modelu wygrywa, gdy jest mniejsze, także z dolnym progiem', t => {
    t.is(conversationCharBudget(100000, 32000), 38400);
    t.is(conversationCharBudget(100000, 200000), 120000);
    t.is(conversationCharBudget(10000, 200000), 25000, 'niskie ustawienie dalej ma próg');
    t.is(conversationCharBudget(10000, 16000), 19200);
    t.is(conversationCharBudget(100000, 8000), 9600);
    t.is(conversationCharBudget(100000, undefined), 120000);
    t.is(conversationCharBudget(100000, 0), 120000);
});

test('dziennik zdarzeń: słowa obu stron zostają, wynik narzędzia i wpisy systemowe nie', t => {
    const file = '---\nagent: Mira\n---\n'
        + formatSessionEvent('user_message', { content: 'Znajdź notatkę o rowerze' }, AT)
        + formatSessionEvent('agent_message', { content: 'Szukam.', tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'search', arguments: '{}' } },
            { id: 'c2', type: 'function', function: { name: 'search', arguments: '{}' } },
        ] }, AT)
        + formatSessionEvent('mcp_call', { tool: 'search', result: 'AUDYT-NARZĘDZIA' }, AT)
        + formatSessionEvent('tool_result', { result: 'WYNIK-NARZĘDZIA', tool_call_id: 'c1' }, AT)
        + formatSessionEvent('agent_loop_partial', { role: 'system', content: 'PARAGON z WYNIK-NARZĘDZIA' }, AT)
        + formatSessionEvent('agent_message', { content: 'Rower stoi w piwnicy.' }, AT);
    t.is(renderConversation(readConversation(file)),
        'User:\nZnajdź notatkę o rowerze\n\nAgent:\nSzukam.\n[tools used: search]\n\nAgent:\nRower stoi w piwnicy.');
});

const INTERRUPTED = "[the agent's answer was interrupted here]";
const tool = (resultPreview: string, outcome: AgentLoopToolOutcome['outcome'] = 'returned'): AgentLoopToolOutcome =>
    ({ invocation: 0, name: 'search', outcome, effect: 'unverified', resultPreview });
/** Paragon w kształcie z `turnPartial.ts`, z prawdziwego formatera pętli, w języku `locale`. */
function receipt(locale: string, lastText: string, toolOutcomes: AgentLoopToolOutcome[] = [], stop = 'manual-stop'): { role: string; content: string } {
    setLocale(locale);
    setInstructionLanguage('interface');
    const body = formatAgentLoopPartial({
        kind: 'agent-loop-partial', revision: 1, stopReason: { kind: stop } as AgentLoopPartialSnapshot['stopReason'], synthesis: 'skipped',
        toolsUsed: [], toolOutcomes, toolCallDetails: [], usage: { prompt_tokens: 0, completion_tokens: 0 }, iterations: 1, lastText, text: '',
    });
    return { role: 'system', content: `${tr('chat.streaming.partial_header')}\n\n${body}` };
}

test.serial('paragon ze starszym polskim nagłówkiem i angielską treścią zachowuje odpowiedź', t => {
    t.teardown(() => { setLocale('en'); setInstructionLanguage('en'); });
    const mixed = receipt('en', 'Chwileczkę.', [tool('WYNIK-NARZĘDZIA')]);
    mixed.content = mixed.content.replace('Partial work from this turn', 'Częściowy wynik tej tury');
    t.deepEqual(conversationTurns([user('Pytanie'), mixed]), [user('Pytanie'), agent(`Chwileczkę.\n${INTERRUPTED}`)]);
});

for (const written of ['pl', 'en']) for (const current of ['pl', 'en']) test.serial(`R-03 paragon przerwanej tury (${written}, wtyczka ${current})`, t => {
    t.teardown(() => setLocale('en'));
    const read = (...messages: { role: string; content: string }[]) => { setLocale(current); return conversationTurns([user('Pytanie'), ...messages]); };
    const answer = 'Pierwszy akapit.\n\n### Plan - kroki\nDrugi akapit.';

    t.deepEqual(read(receipt(written, answer)), [user('Pytanie'), agent(`${answer}\n${INTERRUPTED}`)], 'sam tekst');
    t.deepEqual(read(receipt(written, answer, [tool('WYNIK-NARZĘDZIA'), tool('DRUGI-WYNIK', 'unknown')])),
        [user('Pytanie'), agent(`${answer}\n${INTERRUPTED}`)], 'tekst bez wyników narzędzi');
    t.deepEqual(read(receipt(written, '', [tool('WYNIK-NARZĘDZIA')])), [user('Pytanie'), agent(INTERRUPTED)], 'same narzędzia');
    const foreign = receipt(written, '### Nagłówek agenta', [tool('WYNIK-NARZĘDZIA')]);
    foreign.content = foreign.content.replace(/^### search - .*$/m, '### search - stan z innej wersji');
    t.deepEqual(read(foreign), [user('Pytanie'), agent(INTERRUPTED)], 'nie da się oddzielić: tylko znacznik');
});

test.serial('R-03 rewizje, runda zapisana osobno i tura domknięta odpowiedzią', t => {
    t.teardown(() => setLocale('en'));
    const first = receipt('pl', 'Zaczynam');
    const last = receipt('pl', 'Zaczynam od roweru');
    t.deepEqual(conversationTurns([user('A'), first, last, user('B'), agent('Odpowiedź B')]),
        [user('A'), agent(`Zaczynam od roweru\n${INTERRUPTED}`), user('B'), agent('Odpowiedź B')], 'liczy się ostatnia rewizja, znacznik zostaje w swojej turze');
    t.deepEqual(conversationTurns([user('A'), last, agent('Zaczynam od roweru')]),
        [user('A'), agent('Zaczynam od roweru'), agent(INTERRUPTED)], 'tekst nie jest powtórzony');
    const limit = receipt('pl', 'Wersja robocza', [tool('WYNIK')], 'iteration-limit');
    t.deepEqual(conversationTurns([user('A'), limit, agent('Pełna odpowiedź')]), [user('A'), agent('Pełna odpowiedź')], 'limit rund domknięty odpowiedzią to nie przerwanie');
    t.deepEqual(conversationTurns([user('A'), limit]), [user('A'), agent(`Wersja robocza\n${INTERRUPTED}`)]);
    t.deepEqual(conversationTurns([user('A'), { role: 'system', content: 'Częściowy wynik subagenta Ola\n\nPraca suba' }]), [user('A')], 'paragon suba to nie odpowiedź agenta');
});

test.serial('R-03 wiadomość wtrącona w trakcie tury nie powtarza zapisanej wypowiedzi agenta', t => {
    t.teardown(() => setLocale('en'));
    t.deepEqual(conversationTurns([
        user('Gdzie jest rower?'), agent('Sprawdzam notatki.'), user('Sprawdź też hulajnogę.'), receipt('pl', 'Sprawdzam notatki.'),
    ]), [user('Gdzie jest rower?'), agent('Sprawdzam notatki.'), user('Sprawdź też hulajnogę.'), agent(INTERRUPTED)]);
    t.deepEqual(conversationTurns([
        user('Gdzie jest rower?'), agent('Sprawdzam notatki.'), user('Sprawdź też hulajnogę.'), receipt('pl', 'Hulajnoga stoi w garażu.'),
    ]).at(-1), agent(`Hulajnoga stoi w garażu.\n${INTERRUPTED}`), 'nowy tekst zostaje');
});

test('transkrypt: nagłówek ## w odpowiedzi agenta (z escapem i bez) nie ucina wypowiedzi', t => {
    const file = '## User\nPytanie\n## Assistant\nWstęp\n\\## Wyniki\nPierwszy\n## Wnioski\nOstatni\n## Tool\nDANE\n## Szczegóły\nDALSZE DANE\n## Assistant\nKoniec\n';
    t.deepEqual(readConversation(file), [
        user('Pytanie'), agent('Wstęp\n## Wyniki\nPierwszy\n## Wnioski\nOstatni'), agent('Koniec'),
    ]);
});

test('plik mieszany: transkrypt i dopisane zdarzenia czytają się po kolei', t => {
    const file = '---\nagent: Mira\n---\n## User\nPierwsze\n## Assistant\nDrugie\n'
        + formatSessionEvent('user_message', { content: 'Trzecie' }, AT)
        + formatSessionEvent('agent_message', { content: '## Czwarte\nz nagłówkiem' }, AT);
    t.deepEqual(readConversation(file), [
        user('Pierwsze'), agent('Drugie'), user('Trzecie'), agent('## Czwarte\nz nagłówkiem'),
    ]);
});

test('plik bez wiadomości oddaje tekst nierozpoznany, ale nie wyniki narzędzi', t => {
    const file = '---\nagent: Mira\n---\nWstęp\n## Moje notatki\nTreść\n'
        + formatSessionEvent('mcp_call', { tool: 'read', result: 'AUDYT' }, AT);
    t.deepEqual(readConversation(file), [{ role: 'document', content: 'Wstęp\n## Moje notatki\nTreść' }]);
    t.deepEqual(readConversation('---\nagent: Mira\n---\n'), []);
});

test('puste wypowiedzi i wiadomości narzędzi nie tworzą pozycji', t => {
    t.deepEqual(conversationTurns([
        { role: 'assistant', content: '  ' }, { role: 'tool', content: 'DANE' }, { role: 'system', content: 'KONTEKST' }, { role: 'user', content: 'Hej' },
    ]), [user('Hej')]);
});

test('podział idzie po granicach wypowiedzi i zachowuje każdą, w kolejności', t => {
    const turns = Array.from({ length: 40 }, (_, i) => (i % 2 ? agent : user)(`wypowiedź ${i} ` + 'x'.repeat(90)));
    const parts = splitConversation(turns, 500);
    t.true(parts.length > 1);
    t.deepEqual(parts.flat(), turns);
    for (const part of parts) t.true(JSON.stringify(renderConversation(part)).length <= 500);
});

test('za długa wypowiedź: cięcie na akapicie, dalszy ciąg oznaczony', t => {
    const parts = splitConversation([agent(`${'a'.repeat(60)}\n\n${'b'.repeat(60)}`)], 100);
    t.deepEqual(parts, [
        [agent('a'.repeat(60) + '\n\n')],
        [{ role: 'assistant', content: 'b'.repeat(60), continued: true }],
    ]);
    t.is(renderConversation(parts[1]), 'Agent (continued):\n' + 'b'.repeat(60));
});

for (const [name, text] of [
    ['jednolity ciąg', 'x'.repeat(5000)], ['emoji', '😀'.repeat(1500)], ['same cudzysłowy', '"'.repeat(3000)],
    ['same nowe linie w środku', 'a' + '\n'.repeat(3000) + 'b'], ['znaki sterujące', '\u0001'.repeat(1000)],
] as const) test(`za długa wypowiedź bez akapitów (${name}): nic nie ginie, części mieszczą się w budżecie`, t => {
    const parts = splitConversation([user(text)], 400);
    t.is(parts.flat().map(turn => turn.content).join(''), text);
    for (const part of parts) {
        t.true(JSON.stringify(renderConversation(part)).length <= 400);
        t.false(/[\uD800-\uDBFF]$/.test(part[part.length - 1].content), 'para surogatów nie jest rozcięta');
    }
});

test('fitConversations: materiał w budżecie wraca dosłownie, bez zapytań', async t => {
    const result = await fitConversations([{ filename: 'a.md', turns: [user('Hej'), agent('Cześć')] }], 1000,
        async () => { throw new Error('zbędne zapytanie'); });
    t.deepEqual(result, [{ filename: 'a.md', content: 'User:\nHej\n\nAgent:\nCześć' }]);
});

test('fitConversations: notatki dostaje tylko najdłuższa rozmowa, krótka zostaje dosłowna', async t => {
    const seen: ConversationPart[] = [];
    const long = Array.from({ length: 30 }, (_, i) => user(`punkt-${i} ` + 'x'.repeat(100)));
    const result = await fitConversations([
        { filename: 'krótka.md', turns: [user('Krótkie pytanie')] }, { filename: 'długa.md', turns: long },
    ], 1500, async part => { seen.push(part); return `notatka ${part.part}`; });
    const count = seen.length;
    t.true(count >= 2);
    t.deepEqual(seen.map(part => [part.filename, part.part, part.parts]), seen.map((_, i) => ['długa.md', i + 1, count]));
    t.is(seen.map(part => part.content).join('\n\n'), renderConversation(long));
    t.deepEqual(result, [
        { filename: 'krótka.md', content: 'User:\nKrótkie pytanie' },
        { filename: 'długa.md', content: seen.map((_, i) => `[Notes from part ${i + 1}/${count}]\nnotatka ${i + 1}`).join('\n\n') },
    ]);
});

test('fitConversations: gdy notatki nie skracają materiału, rzuca zamiast obcinać', async t => {
    let calls = 0;
    const error = await t.throwsAsync(fitConversations([{ filename: 'a.md', turns: [user('x'.repeat(3000))] }], 1000,
        async part => { calls++; return part.content + part.content; }));
    t.regex(error.message, /exceed the request budget/);
    t.true(calls < 10, 'bez pętli zapytań');
});
