/**
 * Dziennik pomocników w pliku sesji: zostaje na dysku i zajmuje swoje numery, a wiadomością rozmowy nie jest.
 * Kształt wpisów jest ten, który pisze `SubAgentRunner` (paragon: `run` = napis) i `turnPartial.ts` (`run` = numer tury).
 */
import test from 'ava';
import { AgentMemory } from './AgentMemory.js';
import { formatSessionEvent, parseActiveSession, parseSessionRecords } from './activeSessionFormat.js';
import { summaryRecord } from './contextSummary.js';
import { sessionMessageId } from './sessionMessageIdentity.js';

const AT = '2026-12-22T10:00:00.000Z';
const HEAD = '---\ntype: active_session\nagent: Mira\nmessageCount: 7\n---\n\n';
const PATH = '.pkm-assistant/agents/mira/memory/sessions/active/mira_2026-12-22_10-00.md';
const event = (type: string, fields: Record<string, unknown>) => formatSessionEvent(type, fields, AT);
const owner = { agentName: 'Mira', sessionPath: PATH };
/** Paragon pomocnika; nagłówek po polsku brzmiał do 2.5.2 inaczej niż dziś. */
const subPartial = (header: string) => event('agent_loop_partial', { role: 'system', content: `${header} worker\n\nDZIENNIK`,
    result: { owner, run: 'sub/worker#1', revision: 1, snapshot: { lastText: 'DZIENNIK' } } });
const turnPartial = event('agent_loop_partial', { role: 'system', content: 'Częściowy wynik tej tury\n\nCytat: Częściowy wynik suba worker',
    result: { owner, run: 7, revision: 1, snapshot: { note: '\n  "run": "sub/x"' } } });

/** Plik sprzed 2.5.0: bez identyfikatorów i bez `seq`, z transkryptem na początku i zleceniem bez wyniku. */
const OLD = HEAD + '## User\n\nPytanie 1\n\n'
    + event('subagent_call', { role: 'researcher', prompt: 'ZLECENIE' })
    + event('agent_message', { content: 'Odpowiedź 1' })
    + subPartial('Częściowy wynik suba') + subPartial('Częściowy wynik subagenta') + subPartial('Partial work from sub-agent')
    + event('subagent_error', { role: 'system', prompt: 'ZLECENIE', result: 'padł' })
    + turnPartial
    + event('user_message', { content: 'Pytanie 2' });
const OLD_TALK = [['legacy:1', 'Pytanie 1'], ['legacy:3', 'Odpowiedź 1'],
    ['legacy:8', 'Częściowy wynik tej tury\n\nCytat: Częściowy wynik suba worker'], ['legacy:9', 'Pytanie 2']];
const talk = (text: string) => parseActiveSession(text).messages.map(m => [sessionMessageId(m), m.content]);

test('wpisy pomocnika nie są wiadomościami, a numery rozmowy i paragon prowadzącego zostają', t => {
    t.deepEqual(talk(OLD), OLD_TALK);
    t.deepEqual(talk(OLD.replace(/\n/g, '\r\n')), OLD_TALK);
    t.is(parseSessionRecords(OLD).messages.length, 9, 'pisarz pliku widzi je dalej');
});

test('stary dziennik z nagłówkami bez zabezpieczenia nie dokleja się do rozmowy', t => {
    const raw = `## ${AT} — subagent call\n\n**result:**\n\nRaport\n\n## Wyniki\nDZIENNIK\n\n`;
    t.deepEqual(talk(HEAD + event('user_message', { content: 'Pytanie' }) + raw + event('agent_message', { content: 'Odpowiedź' })),
        [['legacy:1', 'Pytanie'], ['legacy:3', 'Odpowiedź']]);
});

test('usunięcia zapisane przez 2.7.1 z dymkiem pomocnika na brzegu zakresu usuwają to samo', t => {
    // Lista nie zna legacy:3, więc usuwa ją tylko zakres rozpięty między dwoma wpisami dziennika.
    const removal = event('messages_removed', { removed_messages: ['legacy:2', 'legacy:4'], removed_ranges: [{ from: 'legacy:2', to: 'legacy:4' }] });
    t.deepEqual(talk(OLD + removal), OLD_TALK.filter(([id]) => id !== 'legacy:3'));
});

const said = (n: number) => event(n % 2 ? 'user_message' : 'agent_message', { message_id: `m${n}`, content: `Wiadomość ${n}`, seq: n });
const SUB = event('subagent_call', { role: 'researcher', prompt: 'zbadaj', result: 'raport', seq: 2 });
/** Zapisane przez wydaną 2.7.1 dla `said(1) said(2) SUB said(3) said(4)` po zastąpieniu m1, m2, m3. */
const RECORD_271 = '{"covered":4,"print":{"length":124,"hash":1722758946,"hash2":940091174},"count":1,"emergency":false,"kept":1}';

test('streszczenie z 2.7.1 jest ważne i zasłania te same wiadomości, a nowe ma te same bajty', t => {
    const before = said(1) + said(2) + SUB + said(3) + said(4);
    const parsed = parseActiveSession(before + event('context_summary', { content: 'Skrót', result: RECORD_271, seq: 6 }));
    t.deepEqual(parsed.contextSummary, { text: 'Skrót', count: 1, emergency: false, kept: 1, covered: 3 });
    t.deepEqual(parsed.messages.slice(3).map(m => m.content), ['Wiadomość 4']);
    t.is(summaryRecord(parseSessionRecords(before).messages,
        { text: 'Skrót', count: 1, emergency: false, kept: 1, replaced: new Set(['m1', 'm2', 'm3']) }, true), RECORD_271);
});

test('streszczenie samego dziennika niczego z rozmowy nie zasłania, więc go nie ma', t => {
    const result = summaryRecord(parseSessionRecords(SUB).messages,
        { text: 'Skrót', count: 1, emergency: false, kept: 1, replaced: new Set(['legacy:1']) }, true);
    const parsed = parseActiveSession(SUB + event('context_summary', { content: 'Skrót', result }) + said(3));
    t.false('contextSummary' in parsed);
    t.deepEqual(parsed.messages.map(m => m.content), ['Wiadomość 3']);
});

function disk(text: string) {
    const files = new Map([[PATH, text]]), dirs = new Set<string>();
    let writes = 0;
    const adapter = {
        exists: async (path: string) => files.has(path) || dirs.has(path),
        read: async (path: string) => { const found = files.get(path); if (found === undefined) throw new Error('missing'); return found; },
        write: async (path: string, value: string) => { if (path === PATH) writes++; files.set(path, value); },
        append: async (path: string, value: string) => { if (path === PATH) writes++; files.set(path, (files.get(path) ?? '') + value); },
        remove: async (path: string) => { files.delete(path); },
        mkdir: async (path: string) => { dirs.add(path); },
        list: async (path: string) => ({ files: [...files.keys()].filter(file => file.startsWith(path + '/') && !file.slice(path.length + 1).includes('/')), folders: [] }),
    };
    /** Świeża instancja, jak po restarcie. */
    const open = () => { const memory = new AgentMemory({ adapter } as never, 'Mira'); memory.setActiveSessionIdentity(PATH, null); return memory; };
    return { files, open, writes: () => writes };
}
/** Okno po wczytaniu: te same obiekty, więc te same identyfikatory. */
const load = async (memory: AgentMemory) => (await memory.loadActiveSession(PATH)).messages;

test('trzy obroty wczytaj i zapisz: ta sama rozmowa, a dziennik zostaje co do bajtu', async t => {
    const d = disk(OLD);
    await load(d.open());
    t.is(d.writes(), 0, 'samo wczytanie nie pisze');
    const journal = (text: string) => text.split(/(?=^## )/m).filter(block => /— (subagent|agent loop)/.test(block)).join('');
    let after = '';
    for (let round = 1; round <= 3; round++) {
        const memory = d.open();
        await memory.saveSession(await load(memory));
        t.deepEqual(talk(d.files.get(PATH)!), OLD_TALK, `obrót ${round}`);
        t.is(journal(d.files.get(PATH)!), journal(OLD));
        if (round > 1) t.is(d.files.get(PATH), after);
        after = d.files.get(PATH)!;
    }
    const memory = d.open();
    await memory.saveSession([...await load(memory), { role: 'assistant', content: 'Odpowiedź 2' }]);
    t.deepEqual(talk(d.files.get(PATH)!).map(([, text]) => text), [...OLD_TALK.map(([, text]) => text), 'Odpowiedź 2']);
});

test('wołacz bez identyfikatorów: dziennik w pliku nie zjada końcówki rozmowy', async t => {
    const d = disk(HEAD + event('user_message', { content: 'Pytanie' }) + SUB + SUB);
    await d.open().saveSession([{ role: 'user', content: 'Pytanie' }, { role: 'assistant', content: 'Odpowiedź' }]);
    t.deepEqual(talk(d.files.get(PATH)!).map(([, text]) => text), ['Pytanie', 'Odpowiedź']);
});

test('archiwum ma samą rozmowę, a plik z samym dziennikiem zachowuje swoją treść', async t => {
    const d = disk(OLD);
    const archived = d.files.get((await d.open().archiveActiveSession(PATH))!)!;
    t.deepEqual(parseActiveSession(archived).messages.map(m => m.content), OLD_TALK.map(([, text]) => text));
    const only = disk(HEAD + SUB);
    t.true(only.files.get((await only.open().archiveActiveSession(PATH))!)!.includes(SUB));
});

/** Paragon tury sprzed 2.6: bez `message_id`, z numerem tury. Rewizja 2 dokłada tylko zużycie. */
const oldTurn = (text: string, run = 7, revision = 1) => event('agent_loop_partial', { role: 'system', content: `Częściowy wynik tej tury\n\n${text}`,
    result: { owner, run, revision, snapshot: { lastText: text } } });
const ASK = event('user_message', { content: 'Pytanie 1' }), NEXT = event('user_message', { content: 'Pytanie 2' });
const CALL = event('subagent_call', { role: 'worker', prompt: 'ZLECENIE', result: 'DZIENNIK' }), SUB_PARTIAL = subPartial('Częściowy wynik suba');
/** Zapisane przez kod z ead0d69 dla ASK, oldTurn, CALL, oldTurn, NEXT po zastąpieniu legacy:1, 2 i 4. */
const RECORD_OLD_TURN = '{"covered":4,"print":{"length":185,"hash":367868379,"hash2":297851947},"count":1,"emergency":false,"kept":1}';

for (const [name, between] of [['subagent_call', CALL], ['paragon pomocnika', SUB_PARTIAL], ['oba', SUB_PARTIAL + CALL]] as const) test(`plik sprzed 2.6: dwie wersje paragonu tury rozdzielone wpisem (${name}) to jedna wiadomość`, t => {
    const text = HEAD + ASK + oldTurn('W pół zdania') + between + oldTurn('W pół zdania, dalej', 7, 2) + NEXT;
    const last = between === SUB_PARTIAL + CALL ? 5 : 4;
    t.deepEqual(talk(text), [['legacy:1', 'Pytanie 1'], [`legacy:${last}`, 'Częściowy wynik tej tury\n\nW pół zdania, dalej'], [`legacy:${last + 1}`, 'Pytanie 2']]);
    t.is(parseSessionRecords(text).messages.length, last + 1, 'pisarz pliku widzi wszystkie wpisy pod tymi samymi numerami');
    const gone = text + event('messages_removed', { removed_messages: [`legacy:${last}`], removed_ranges: [] });
    t.deepEqual(talk(gone), [['legacy:1', 'Pytanie 1'], [`legacy:${last + 1}`, 'Pytanie 2']], 'po usunięciu wcześniejsza wersja nie wraca');
});

test('plik sprzed 2.6: streszczenie zapisane przed tą zmianą dalej jest ważne', t => {
    const before = HEAD + ASK + oldTurn('W pół') + CALL + oldTurn('W pół', 7, 2) + NEXT;
    const summary = { text: 'Skrót', count: 1, emergency: false, kept: 1, replaced: new Set(['legacy:1', 'legacy:2', 'legacy:4']) };
    t.is(summaryRecord(parseSessionRecords(before).messages, summary, true), RECORD_OLD_TURN);
    const parsed = parseActiveSession(before + event('context_summary', { content: 'Skrót', result: RECORD_OLD_TURN }));
    t.is(parsed.contextSummary?.covered, 2);
    t.deepEqual(parsed.messages.slice(2).map(m => m.content), ['Pytanie 2']);
});

test('dwie przerwane tury zostają dwiema, także gdy pytanie między nimi usunięto', t => {
    const first = 'Częściowy wynik tej tury\n\nPierwsza', second = 'Częściowy wynik tej tury\n\nDruga';
    const removal = event('messages_removed', { removed_messages: ['legacy:4'], removed_ranges: [] });
    t.deepEqual(talk(HEAD + ASK + oldTurn('Pierwsza') + CALL + NEXT + oldTurn('Druga', 8)).map(([, text]) => text), ['Pytanie 1', first, 'Pytanie 2', second]);
    t.deepEqual(talk(HEAD + ASK + oldTurn('Pierwsza') + CALL + NEXT + removal + oldTurn('Druga', 8)).map(([, text]) => text), ['Pytanie 1', first, second]);
    const named = (id: string, text: string) => oldTurn(text).replace('**content:**', `**message_id:**\n\n${id}\n\n**content:**`);
    t.is(talk(HEAD + ASK + named('a', 'Pierwsza') + CALL + named('b', 'Druga')).length, 3, 'od 2.6 rozstrzyga identyfikator');
});

test('doręczone wyniki pomocników zna cały plik, także usunięte', t => {
    const notice = (id: string) => event('user_message', { message_id: `sub-result:${id}`, content: 'Powiadomienie' });
    const parsed = parseActiveSession(HEAD + ASK + notice('sub/worker#1') + notice('sub/worker#2')
        + event('messages_removed', { removed_messages: ['sub-result:sub/worker#1'], removed_ranges: [] }));
    t.deepEqual(parsed.deliveredResults, ['sub/worker#1', 'sub/worker#2']);
    t.deepEqual(parsed.messages.map(m => m.content), ['Pytanie 1', 'Powiadomienie']);
    t.false('deliveredResults' in parseActiveSession(OLD));
});

test('archiwum dopisuje niedoręczone wyniki, a doręczone pomija', async t => {
    const d = disk(HEAD + ASK + event('user_message', { message_id: 'sub-result:sub/worker#1', content: 'Powiadomienie' }));
    const path = await d.open().archiveActiveSession(PATH, null, { subResults: [{ runId: 'sub/worker#1', text: 'dubel' }, { runId: 'sub/worker#2', text: 'NIEDORĘCZONY\n## Wynik' }] });
    const archive = parseActiveSession(d.files.get(path!)!);
    t.deepEqual(archive.messages.map(m => [m.role, m.content]), [['user', 'Pytanie 1'], ['user', 'Powiadomienie'], ['user', 'NIEDORĘCZONY\n## Wynik']]);
    t.is(Number(archive.metadata.messageCount), 3);
});
