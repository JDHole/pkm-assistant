import test from 'ava';
import { AgentMemory } from './AgentMemory.js';
import { SaveSessionWorkflow } from './SaveSessionWorkflow.js';
import type { SaveAgentMemoryLike, SaveSessionDecision } from './SaveSessionWorkflow.js';
import type { StreamChatModelLike } from './streamHelper.js';
import { mergeStateConflict } from './stateConflict.js';
import { readConversation } from './conversationText.js';
import { parseAroundBrokenHandoff, parseHandoffField, readStateHandoff } from './sessionHandoff.js';

function disk() {
    const files = new Map<string, string>(), dirs = new Set<string>();
    const direct = (path: string) => (p: string) => p.startsWith(path + '/') && !p.slice(path.length + 1).includes('/');
    return { files, adapter: {
        exists: async (path: string) => files.has(path) || dirs.has(path),
        read: async (path: string) => { const text = files.get(path); if (text === undefined) throw new Error(`missing ${path}`); return text; },
        write: async (path: string, text: string) => { files.set(path, text); },
        append: async (path: string, text: string) => { files.set(path, (files.get(path) ?? '') + text); },
        remove: async (path: string) => { files.delete(path); },
        mkdir: async (path: string) => { dirs.add(path); },
        trashSystem: async (path: string) => files.delete(path),
        list: async (path: string) => ({ files: [...files.keys()].filter(direct(path)), folders: [...dirs].filter(direct(path)) }),
    } };
}

const model = (reply: unknown): StreamChatModelLike => ({ stream: (_payload: unknown, handlers: { done(result: unknown): void }) => {
    handlers.done({ choices: [{ message: { content: typeof reply === 'string' ? reply : JSON.stringify(reply) } }] });
} }) as unknown as StreamChatModelLike;

/** Prawdziwa droga: odpowiedź modelu -> propozycje -> decyzja -> archiwum. */
async function save(memory: AgentMemory, reply: unknown, decide: (d: SaveSessionDecision) => SaveSessionDecision = d => d, prompt = '') {
    const path = await memory.startActiveSession('Mira');
    await memory.appendToActiveSession({ type: 'user_message', agentName: 'Mira', content: 'Przejrzyjmy ofertę' });
    const messages = (await memory.loadActiveSession(path)).messages;
    const workflow = new SaveSessionWorkflow(memory as unknown as SaveAgentMemoryLike, {
        agent: { name: 'Mira', save_session_prompt: prompt }, model: model(reply) });
    const prep = await workflow.prepareProposals({ path, messages });
    const outcome = await workflow.applyDecision({ path, messages }, prep, decide({ action: 'archive', notes: prep.notes, brainUpdates: prep.brainUpdates, handoff: prep.handoff }));
    return { prep, outcome };
}

const long = 'x'.repeat(500);
for (const [name, field, expected] of [
    ['lista linii', ['Do decyzji: termin', 'Zacznij od: cennik'], '- Do decyzji: termin\n- Zacznij od: cennik'],
    ['tekst z punktorami', '- Do decyzji: termin\n* Zacznij od: cennik', '- Do decyzji: termin\n- Zacznij od: cennik'],
    ['linia z nową linią w środku', ['Do decyzji:\n\n## termin'], '- Do decyzji: ## termin'],
    ['zepsute elementy listy', [null, 7, { a: 1 }, 'Zacznij od: cennik'], '- Zacznij od: cennik'],
    ['obiekt', { open: ['x'] }, ''], ['liczba', 7, ''], ['null', null, ''], ['brak pola', undefined, ''], ['pusta lista', [], ''],
    ['zdanie o niczym', ['Brak.'], ''], ['nothing open', 'Nothing open', ''], ['sam punktor', ['-', '  '], ''],
    ['pełne zdania "nic nie zostało" po polsku', ['Brak otwartych spraw.', 'Nic nie zostało otwarte', 'Nie ma nic otwartego!', 'BRAK OTWARTYCH WĄTKÓW'], ''],
    ['pełne zdania "nic nie zostało" po angielsku', ['Nothing was left open.', 'No open items', 'Nothing left open', 'No open issues.', 'N/A'], ''],
    ['prawdziwe sprawy o podobnym początku', ['Brak otwartych spraw po stronie klienta, czekamy na fakturę', 'No open items list yet', 'Nic nie zostało wysłane do Anny'],
        '- Brak otwartych spraw po stronie klienta, czekamy na fakturę\n- No open items list yet\n- Nic nie zostało wysłane do Anny'],
    ['zdanie o niczym obok prawdziwej sprawy', ['Zacznij od: cennik', 'Brak innych otwartych spraw.'], '- Zacznij od: cennik'],
    ['zdanie zaczynające się od "Brak"', ['Brak zgody na termin'], '- Brak zgody na termin'],
    ['za dużo linii', ['1a', '2a', '3a', '4a', '5a', '6a'], '- 1a\n- 2a\n- 3a\n- 4a\n- 5a'],
    ['za długa linia', [long], `- ${'x'.repeat(197)}…`],
] as const) test(`pole handoff: ${name}`, t => { t.is(parseHandoffField(field), expected); });

test('najdłuższe pole od modelu przechodzi zapis i odczyt bez kolejnego obcięcia', async t => {
    const memory = new AgentMemory({ adapter: disk().adapter }, 'Mira');
    const { prep } = await save(memory, { new_notes: [], handoff: Array(9).fill(long) });
    t.is(prep.handoff.length, 5 * 200 + 4);
    t.is((await memory.getSessionHandoff())?.text, prep.handoff);
});

test('ręcznie wklejony za długi tekst jest cięty przy zapisie, sekret jest maskowany', async t => {
    const memory = new AgentMemory({ adapter: disk().adapter }, 'Mira');
    await save(memory, { new_notes: [] }, d => ({ ...d, handoff: 'a'.repeat(5000) }));
    t.is((await memory.getSessionHandoff())?.text, 'a'.repeat(1004) + '…');
    const key = 'sk-' + 'abcd1234'.repeat(6);
    await save(memory, { new_notes: [] }, d => ({ ...d, handoff: `Sprawdź klucz ${key}` }));
    const text = (await memory.getSessionHandoff())?.text ?? '';
    t.true(text.startsWith('Sprawdź klucz'));
    t.false(text.includes(key));
});

test('zepsuty handoff nie zabiera propozycji notatek', async t => {
    const memory = new AgentMemory({ adapter: disk().adapter }, 'Mira');
    const { prep } = await save(memory, { new_notes: [{ name: 'oferta', content: 'Cennik na 2027', type: 'reference' }], handoff: { a: [1] } });
    t.deepEqual(prep.notes.map(n => n.name), ['oferta']);
    t.is(prep.handoff, '');
    t.true(prep.llmDriven);
    t.is(await memory.getSessionHandoff(), null);
});

const NOTE = '"new_notes": [{"name": "oferta", "content": "Pole \\"handoff\\": [\\"x\\"] i {nawias", "type": "reference"}]';
const NOW = '"na_teraz": {"user": {"add": ["Pisze ofertę"], "remove": []}}';
for (const [name, reply] of [
    ['zwykły cudzysłów w środku', `{${NOTE}, ${NOW}, "handoff": ["Do decyzji: nazwa „Cennik" czy „Oferta""]}`],
    ['przecinek na końcu listy', `{${NOTE}, ${NOW}, "handoff": ["Zacznij od: cennik",]}`],
    ['ucięte w tekście', `{${NOTE}, ${NOW}, "handoff": ["Zacznij od: cen`],
    ['ucięte po dwukropku', `{${NOTE}, ${NOW}, "handoff":`],
    ['ucięte w nazwie pola', `{${NOTE}, ${NOW}, "hand`],
    ['ucięte przed polem', `{${NOTE}, ${NOW},`],
    ['w bloku kodu, z komentarzem', `Oto wynik:\n\`\`\`json\n{${NOTE}, ${NOW}, "handoff": ["a "b" c"]}\n\`\`\`\nGotowe {ok}.`],
    ['na początku odpowiedzi', `{"handoff": ["Pole "new_notes": [] jest puste"], ${NOTE}, ${NOW}}`],
    ['w środku odpowiedzi', `{${NOTE}, "handoff": ["a "b" c"], ${NOW}}`],
] as const) test(`zepsuta składnia handoff (${name}) nie zabiera notatek ani "Na teraz"`, async t => {
    const { prep } = await save(new AgentMemory({ adapter: disk().adapter }, 'Mira'), reply);
    t.deepEqual(prep.notes.map(n => [n.name, n.content]), [['oferta', 'Pole "handoff": ["x"] i {nawias']]);
    t.deepEqual(prep.brainUpdates.map(u => [u.action, u.section, u.content]), [['ADD', 'user', 'Pisze ofertę']]);
    t.is(prep.handoff, '');
    t.true(prep.llmDriven);
});

test('odpowiedź ucięta w dowolnym miejscu przekazania oddaje komplet notatek i "Na teraz"', t => {
    const kept = `{${NOTE}, ${NOW}`;
    const full = `${kept}, "handoff": ["Do decyzji: \\"new_notes\\": {termin}", "Zacznij od: cennik"]}`;
    for (let cut = kept.length; cut < full.length; cut++) {
        t.deepEqual(parseAroundBrokenHandoff(full.slice(0, cut)), JSON.parse(kept + '}'), full.slice(kept.length, cut));
    }
});

test('poprawna odpowiedź z dopiskiem w nawiasach zachowuje także przekazanie', async t => {
    const { prep } = await save(new AgentMemory({ adapter: disk().adapter }, 'Mira'),
        `{${NOTE}, "handoff": ["Zacznij od: cennik"], ${NOW}}\nPamiętaj o {tym}.`);
    t.deepEqual([prep.notes.length, prep.brainUpdates.length, prep.handoff], [1, 1, '- Zacznij od: cennik']);
});

for (const [name, reply] of [
    ['notatka ucięta na słowie handoff', '{"new_notes": [{"name": "oferta", "content": "Pole \\"handoff\\": ["'],
    ['notatka z niezabezpieczonym cudzysłowem', '{"new_notes": [{"name": "oferta", "content": "Pole "handoff": [] w odpowiedzi"}], "handoff": []}'],
    ['samo zepsute przekazanie', '{"handoff": ["a "b" c"]}'],
] as const) test(`${name}: jak dotąd droga bez modelu, bez okaleczonej notatki`, async t => {
    const { prep } = await save(new AgentMemory({ adapter: disk().adapter }, 'Mira'), reply);
    t.deepEqual([prep.llmDriven, prep.notes, prep.handoff], [false, [], '']);
});

test('każda archiwizacja zastępuje przekazanie, także gdy nie ma nic otwartego; "Na teraz" zostaje', async t => {
    const { adapter, files } = disk();
    const memory = new AgentMemory({ adapter }, 'Mira');
    await save(memory, { new_notes: [], na_teraz: { user: { add: ['Pisze ofertę'], remove: [] } }, handoff: ['Zacznij od: cennik'] });
    t.is((await memory.getSessionHandoff())?.text, '- Zacznij od: cennik');
    const brain = files.get(memory.paths.brain);
    t.true(brain?.includes('- Pisze ofertę'));
    t.false(brain?.includes('cennik'));
    await save(memory, { new_notes: [], handoff: ['Do decyzji: termin'] });
    t.is((await memory.getSessionHandoff())?.text, '- Do decyzji: termin');
    await save(memory, { new_notes: [], handoff: [] });
    t.is(await memory.getSessionHandoff(), null);
    t.is(files.get(memory.paths.brain), brain);
    t.false('handoff' in (await memory.stateManager.read()));
});

test('odznaczone przekazanie nie powstaje i kasuje poprzednie; anulowanie i "Wyrzuć" niczego nie ruszają', async t => {
    const memory = new AgentMemory({ adapter: disk().adapter }, 'Mira');
    await save(memory, { new_notes: [], handoff: ['Zacznij od: cennik'] });
    const cancelled = await save(memory, { new_notes: [], handoff: ['Nowe'] }, d => ({ ...d, action: 'cancel' }));
    t.true(cancelled.outcome.cancelled);
    t.is((await memory.getSessionHandoff())?.text, '- Zacznij od: cennik');
    t.is(await memory.discardActiveSession(), 'system-trash');
    t.is((await memory.getSessionHandoff())?.text, '- Zacznij od: cennik');
    await save(memory, { new_notes: [], handoff: ['Nowe'] }, d => ({ ...d, handoff: null }));
    t.is(await memory.getSessionHandoff(), null);
});

test('własny prompt bez tego pola: jedno zapytanie, treść promptu nietknięta, brak przekazania', async t => {
    const memory = new AgentMemory({ adapter: disk().adapter }, 'Mira');
    const path = await memory.startActiveSession('Mira');
    const sent: Array<{ role: string; content: string }[]> = [];
    const prompt = 'Zwróć JSON {"new_notes": []}. Nic więcej.';
    const workflow = new SaveSessionWorkflow(memory as unknown as SaveAgentMemoryLike, { agent: { name: 'Mira', save_session_prompt: prompt },
        model: { stream: (payload: { messages: { role: string; content: string }[] }, handlers: { done(result: unknown): void }) => {
            sent.push(payload.messages);
            handlers.done({ choices: [{ message: { content: '{"new_notes":[{"name":"n","content":"c"}]}' } }] });
        } } as unknown as StreamChatModelLike });
    const prep = await workflow.prepareProposals({ path, messages: [{ role: 'user', content: 'Hej' }] });
    t.deepEqual(sent.map(messages => messages[0].content), [prompt]);
    t.deepEqual([prep.notes.map(n => n.name), prep.handoff], [['n'], '']);
});

test('przekazanie przeżywa restart, nie wchodzi do archiwum ani materiału streszczeń, a drugi agent go nie widzi', async t => {
    const { adapter, files } = disk();
    const { outcome } = await save(new AgentMemory({ adapter }, 'Mira'), { new_notes: [], handoff: ['Zacznij od: cennik'] });
    const again = new AgentMemory({ adapter }, 'Mira');
    const state = await again.stateManager.read();
    t.deepEqual(await again.getSessionHandoff(), { text: '- Zacznij od: cennik', archivedAt: state.last_archive_at! });
    t.is(await new AgentMemory({ adapter }, 'Borys').getSessionHandoff(), null);
    const archived = files.get(outcome.archivedPath!)!;
    t.false(archived.includes('cennik'));
    t.deepEqual(readConversation(archived), [{ role: 'user', content: 'Przejrzyjmy ofertę' }]);
    t.deepEqual([...files].filter(([, text]) => text.includes('cennik')).map(([path]) => path), [again.stateManager.statePath]);
});

const at = '2026-12-20T10:00:00.000Z', later = '2026-12-21T10:00:00.000Z';
for (const [name, handoff] of [
    ['inna data niż ostatnia archiwizacja (po niej pisała starsza wtyczka)', { text: 'Stare', archived_at: at }],
    ['pusty tekst', { text: '  ', archived_at: later }], ['zły typ tekstu', { text: 5, archived_at: later }],
    ['bez daty', { text: 'x' }], ['tekst zamiast obiektu', 'x'], ['null', null],
] as const) test(`stan na dysku: ${name} = brak przekazania`, t => {
    t.is(readStateHandoff({ last_archive_at: later, handoff }), null);
});

test('konflikt synchronizacji: przekazanie idzie ze stroną ostatniej archiwizacji, także gdy jest tam puste', t => {
    const older = JSON.stringify({ last_archive_at: at, handoff: { text: 'Starsze', archived_at: at } });
    const newer = JSON.stringify({ last_archive_at: later, handoff: { text: 'Nowsze', archived_at: later } });
    const empty = JSON.stringify({ last_archive_at: later });
    for (const [ours, theirs] of [[older, newer], [newer, older]]) {
        t.deepEqual(readStateHandoff(mergeStateConflict(ours, theirs)!), { text: 'Nowsze', archivedAt: later });
    }
    for (const [ours, theirs] of [[older, empty], [empty, older]]) t.false('handoff' in mergeStateConflict(ours, theirs)!);
});
