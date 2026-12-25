/** Porządki w notatkach nie gubią treści: model widzi całe notatki, a stare wersje idą do kosza. */
import test from 'ava';
import { AgentMemory } from './AgentMemory.js';
import { ArchiveWorkflow } from './ArchiveWorkflow.js';
import type { ArchiveWorkflowOptions } from './ArchiveWorkflow.js';
import { ConsolidationRun, STEP_STATUS } from './ConsolidationRun.js';
import { dedupScopeText, stepDetail } from './consolidationLabels.js';
import type { ConsolidationStepLike } from './consolidationLabels.js';
import { setLocale } from '../../core/i18n/index.js';
import type { StreamChatModelLike } from './streamHelper.js';

type SentNote = { filename: string; body: string };
type Payload = { notes: SentNote[]; note_count: number; part?: number; parts?: number };
type Answer = { merges?: object[]; deletions?: object[] };

const BRAIN = '.pkm-assistant/agents/mira/memory/brain/';

function fixture(notes: Record<string, string>, options: ArchiveWorkflowOptions = {}) {
    const files = new Map(Object.entries(notes).map(([name, text]) => [BRAIN + name, text]));
    /** Kosz pamięta bajty pliku z chwili wyrzucenia, każdą wersję osobno. */
    const bin: [string, string][] = [];
    const calls: Payload[] = [];
    /** Odpowiedź na kolejne zapytanie; `null` = cisza (zwis). */
    const answers: (Answer | null)[] = [];
    const adapter = {
        exists: async (path: string) => files.has(path),
        mkdir: async () => {},
        read: async (path: string) => { const text = files.get(path); if (text === undefined) throw new Error('ENOENT ' + path); return text; },
        write: async (path: string, text: string) => { files.set(path, text); },
        remove: async (path: string) => { files.delete(path); },
        list: async (folder: string) => ({ files: [...files.keys()].filter(path => path.startsWith(folder + '/')), folders: [] }),
        trashSystem: async (path: string) => { bin.push([path.slice(BRAIN.length), files.get(path)!]); files.delete(path); return true; },
        trashLocal: async () => { throw new Error('no local trash'); },
    };
    const model: StreamChatModelLike = {
        stopStream() {},
        stream({ messages }, handlers) {
            calls.push(JSON.parse(messages[1].content as string) as Payload);
            const answer = answers.length ? answers.shift()! : {};
            if (answer !== null) handlers.done({ choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 10, completion_tokens: 1 } });
        },
    };
    const memory = new AgentMemory({ adapter }, 'Mira');
    const workflow = new ArchiveWorkflow(memory, { model, agent: { name: 'Mira' }, ...options });
    return {
        files, bin, calls, answers, adapter, memory, workflow,
        note: (name: string) => files.get(BRAIN + name),
        names: () => [...files.keys()].filter(path => path.startsWith(BRAIN)).map(path => path.slice(BRAIN.length)).sort(),
    };
}

const header = (name: string, description = 'opis', type = 'user') => `---\nname: ${JSON.stringify(name)}\ndescription: "${description}"\ntype: ${type}\ncreated: 2026-05-15\n---\n`;
/** 40 faktów, razem ok. 4 tysięcy znaków. */
const facts = (tag: string) => Array.from({ length: 40 }, (_, i) => `FAKT-${tag}-${i} ${'x'.repeat(90)}`).join('\n');
const merge = (sources: string[], target: string, content = 'Scalona treść') => ({ sources, target_name: target, target_type: 'user', merged_content: content });
const detail = (run: ConsolidationRun) => stepDetail(run.getStep('dedup') as unknown as ConsolidationStepLike);
const breakTrash = (f: ReturnType<typeof fixture>) => { f.adapter.trashSystem = async () => { throw new Error('trash broken'); }; };

test('model dostaje całe notatki, a po zapisie źródła i usunięta notatka leżą w koszu bajt w bajt', async t => {
    const a = header('Praca') + facts('A') + '\n\n---\n\nKONIEC-A\n';
    const b = '\uFEFF' + (header('Hobby') + facts('B') + '\nKONIEC-B').replace(/\n/g, '\r\n');
    const f = fixture({ 'user_a.md': a, 'user_b.md': b, 'user_c.md': header('Zbędna') + facts('C'), 'user_d.md': '---\nZostaje między kreskami\n---\n' + facts('D') });
    f.answers.push({ merges: [merge(['user_a.md', 'user_b.md'], 'profil')], deletions: [{ filename: 'user_c.md', why: 'stara' }] });

    const proposal = await f.workflow.proposeDedup();
    t.is(f.calls.length, 1);
    t.deepEqual(f.calls[0].notes.map(note => [note.filename, note.body]), [
        ['user_a.md', facts('A') + '\n\n---\n\nKONIEC-A'],
        ['user_b.md', facts('B') + '\nKONIEC-B'],
        ['user_c.md', facts('C')],
        ['user_d.md', '---\nZostaje między kreskami\n---\n' + facts('D')],
    ]);
    t.deepEqual(f.bin, [], 'propozycja niczego nie rusza');

    t.deepEqual(await f.workflow.applyDedup(proposal), { merged: 1, deleted: 1 });
    t.deepEqual(f.bin, [['user_a.md', a], ['user_b.md', b], ['user_c.md', header('Zbędna') + facts('C')]]);
    t.deepEqual(f.names(), ['user_d.md', 'user_profil.md']);
    t.true(f.note('user_profil.md')!.includes('Scalona treść'));
});

test('pola nagłówka, których zapytanie nie niesie osobno, też docierają do modelu', async t => {
    const f = fixture({
        'user_a.md': '---\nname: A\ndescription: >\n  Długi opis\n  w dwóch liniach\ntype: user\ncreated: 2026-05-15\nsource: auto\ntelefon: 600 100 200\n---\nTreść A',
        'user_b.md': header('B') + 'Treść B',
    });
    await f.workflow.proposeDedup();
    t.deepEqual(f.calls[0].notes.map(note => note.body), [
        'description: >\n  Długi opis\n  w dwóch liniach\ntelefon: 600 100 200\n\nTreść A',
        'Treść B',
    ]);
});

test('źródło zajmujące nazwę wyniku idzie do kosza, zanim wynik je zastąpi', async t => {
    const a = header('A') + facts('A'), b = header('B') + facts('B');
    const f = fixture({ 'user_a.md': a, 'user_b.md': b });
    f.answers.push({ merges: [merge(['user_a.md', 'user_b.md'], 'a')] });
    t.deepEqual(await f.workflow.applyDedup(await f.workflow.proposeDedup()), { merged: 1, deleted: 0 });
    t.deepEqual(f.bin, [['user_a.md', a], ['user_b.md', b]]);
    t.deepEqual(f.names(), ['user_a.md']);
    t.true(f.note('user_a.md')!.includes('Scalona treść'));
});

test('kosz nie działa: żadna notatka nie ginie i żadna nie jest nadpisana', async t => {
    const a = header('A') + facts('A'), b = header('B') + facts('B'), c = header('C') + facts('C');
    for (const target of ['a', 'profil']) {
        const f = fixture({ 'user_a.md': a, 'user_b.md': b, 'user_c.md': c });
        breakTrash(f);
        f.answers.push({ merges: [merge(['user_a.md', 'user_b.md'], target)], deletions: [{ filename: 'user_c.md' }] });
        const result = await f.workflow.applyDedup(await f.workflow.proposeDedup());
        t.deepEqual([f.note('user_a.md'), f.note('user_b.md'), f.note('user_c.md')], [a, b, c], target);
        t.deepEqual(result, { merged: 1, deleted: 0, kept: ['user_a.md', 'user_b.md', 'user_c.md'] }, target);
        const merged = target === 'a' ? 'user_a_2.md' : 'user_profil.md';
        t.true(f.note(merged)!.includes('Scalona treść'), target);
    }
});

for (const lying of [false, true]) test(`host zgłasza wyrzucenie, a plik dalej leży: scalenie go nie nadpisuje (kłamiące exists: ${lying})`, async t => {
    const a = header('A') + facts('A');
    const f = fixture({ 'user_a.md': a, 'user_b.md': header('B') });
    const { trashSystem, exists } = f.adapter;
    if (lying) f.adapter.exists = async path => !path.endsWith('user_a.md') && exists(path);
    f.adapter.trashSystem = async path => path.endsWith('user_a.md') || trashSystem(path);
    f.answers.push({ merges: [merge(['user_a.md', 'user_b.md'], 'a')] });
    t.deepEqual(await f.workflow.applyDedup(await f.workflow.proposeDedup()), { merged: 1, deleted: 0, kept: ['user_a.md'] });
    t.is(f.note('user_a.md'), a);
    t.deepEqual(f.names(), ['user_a.md', 'user_a_2.md']);
});

test('zapis wyniku się nie udał: źródło wraca na miejsce, a krok jest nieudany', async t => {
    const a = header('A') + facts('A'), b = header('B');
    const f = fixture({ 'user_a.md': a, 'user_b.md': b });
    f.answers.push({ merges: [merge(['user_a.md', 'user_b.md'], 'a')] });
    const proposal = await f.workflow.proposeDedup();
    const { write } = f.adapter;
    f.adapter.write = async (path, text) => { if (text.includes('Scalona treść')) throw new Error('ENOSPC'); await write(path, text); };
    await t.throwsAsync(f.workflow.applyDedup(proposal), { message: 'ENOSPC' });
    t.is(f.note('user_a.md'), a);
    t.is(f.note('user_b.md'), b);
});

/** Budżet 25 tys. znaków, a sama notatka ma ich ok. 30 tys. */
const HUGE = header('Wielka') + 'w'.repeat(30000);

test('za duża notatka nie idzie do modelu, nie bierze udziału w niczym, a użytkownik to widzi', async t => {
    const f = fixture({ 'user_a.md': header('A') + 'Treść A', 'user_b.md': header('B') + 'Treść B', 'user_huge.md': HUGE }, { settings: { maxContextTokens: 10000 } });
    f.answers.push({
        merges: [merge(['user_a.md', 'user_huge.md'], 'zla'), merge(['user_a.md', 'user_b.md', 'user_huge.md'], 'dobra')],
        deletions: [{ filename: 'user_huge.md', why: 'za długa' }],
    });
    const run = new ConsolidationRun({ counts: { brainNotesCount: 3 } });
    await f.workflow.runWithRun(run);
    t.deepEqual(f.calls.map(call => call.notes.map(note => note.filename)), [['user_a.md', 'user_b.md']]);
    const step = run.getStep('dedup')!;
    t.deepEqual((step.result!.merges as { sources: string[] }[]).map(item => item.sources), [['user_a.md', 'user_b.md']]);
    t.deepEqual(step.result!.deletions, []);

    setLocale('pl');
    t.is(dedupScopeText(step), 'Model nie dostał tych notatek w całości, więc zostają bez zmian: user_huge.md. Część propozycji modelu odrzucono, bo wskazywały notatki, których nie ma na liście.');
    setLocale('en');
    t.is(dedupScopeText(step), 'The model did not get these notes in full, so they stay unchanged: user_huge.md. Some of the model\'s proposals were rejected because they named notes that are not on the list.');

    t.true((await f.workflow.applyStepDecision(run, 'dedup', { accepted: true })).applied);
    t.is(f.note('user_huge.md'), HUGE);
    t.deepEqual(f.bin.map(([name]) => name), ['user_a.md', 'user_b.md']);
});

test('gdy nie ma żadnej propozycji, pominięty krok też mówi o za dużej notatce', async t => {
    for (const other of [header('A'), HUGE]) {
        const f = fixture({ 'user_a.md': other, 'user_huge.md': HUGE }, { settings: { maxContextTokens: 10000 } });
        const run = new ConsolidationRun({ counts: { brainNotesCount: 2 } });
        await f.workflow.runWithRun(run);
        const step = run.getStep('dedup')!;
        t.is(step.status, STEP_STATUS.SKIPPED);
        t.true(detail(run).includes('user_huge.md'));
        t.is(f.note('user_huge.md'), HUGE);
    }
});

test('okno modelu mniejsze niż ustawienie też ogranicza zapytanie', async t => {
    const f = fixture({ 'user_a.md': header('A') + facts('A'), 'user_b.md': header('B') + 'Krótka' }, { modelContextTokens: async () => 2000 });
    t.deepEqual((await f.workflow.proposeDedup()).unseen, ['user_a.md']);
    t.deepEqual(f.calls.map(call => call.notes.map(note => note.filename)), [['user_b.md']]);
});

test('notatki ponad budżet idą w częściach: każda raz i w całości, a część nie sięga po cudze', async t => {
    const names = ['user_1.md', 'user_2.md', 'user_3.md', 'user_4.md', 'user_5.md'];
    const text = (name: string) => header(name) + `${name} ${'y'.repeat(9000)} KONIEC`;
    const f = fixture(Object.fromEntries(names.map(name => [name, text(name)])), { settings: { pkmAssistant: { maxContextTokens: 10000 } } });
    f.answers.push(
        { merges: [merge(['user_1.md', 'user_2.md'], 'para')], deletions: [{ filename: 'user_5.md' }] },
        { merges: [merge(['user_3.md', 'user_1.md'], 'miedzy')], deletions: [{ filename: 'user_4.md' }] },
    );
    const run = new ConsolidationRun({ counts: { brainNotesCount: 5 } });
    await f.workflow.runWithRun(run);
    t.deepEqual(f.calls.map(call => [call.part, call.parts, call.note_count]), [[1, 3, 2], [2, 3, 2], [3, 3, 1]]);
    t.deepEqual(f.calls.flatMap(call => call.notes.map(note => note.body)), names.map(name => `${name} ${'y'.repeat(9000)} KONIEC`));
    for (const call of f.calls) t.true(JSON.stringify(call.notes).length <= 25000);

    const step = run.getStep('dedup')!;
    t.deepEqual((step.result!.merges as { sources: string[] }[]).map(item => item.sources), [['user_1.md', 'user_2.md']]);
    t.deepEqual((step.result!.deletions as { filename: string }[]).map(item => item.filename), ['user_4.md']);
    t.is(step.usage.calls, 3);
    setLocale('pl');
    t.is(dedupScopeText(step), 'Notatki nie zmieściły się w jednym zapytaniu, więc model porównał je w 3 częściach i mógł nie zauważyć podobnych z różnych części. Część propozycji modelu odrzucono, bo wskazywały notatki, których nie ma na liście.');
    setLocale('en');
    t.is(dedupScopeText(step), 'The notes did not fit in one request, so the model compared them in 3 parts and may have missed similar ones from different parts. Some of the model\'s proposals were rejected because they named notes that are not on the list.');
});

test('zwis w drugiej części: ponowienie nie powtarza pierwszej', async t => {
    const f = fixture({ 'user_1.md': 'y'.repeat(20000), 'user_2.md': 'z'.repeat(20000) }, { settings: { maxContextTokens: 10000 } });
    f.answers.push({ deletions: [{ filename: 'user_1.md' }] }, null);
    const run = new ConsolidationRun({ counts: { brainNotesCount: 2 } });
    await f.workflow.runWithRun(run, { stallTimeoutMs: 30 });
    t.deepEqual(f.calls.map(call => call.part), [1, 2, 2]);
    t.deepEqual((run.getStep('dedup')!.result!.deletions as { filename: string }[]).map(item => item.filename), ['user_1.md']);
});

test('nazwy spoza listy nie są źródłem ani usunięciem, choć taki plik istnieje', async t => {
    const f = fixture({ 'user_a.md': header('A'), 'user_b.md': header('B'), 'archive/stara.md': header('Stara') });
    f.files.set('.pkm-assistant/agents/mira/memory/brain.md', '# brain');
    f.answers.push({
        merges: [merge(['user_a.md', 'archive/stara.md'], 'x'), merge(['user_a.md', 'user_a.md'], 'y')],
        deletions: [{ filename: '../brain.md' }, { filename: 'archive/stara.md' }, { filename: 'user_nie_ma.md' }],
    });
    const { merges, deletions } = await f.workflow.proposeDedup();
    t.deepEqual({ merges, deletions }, { merges: [], deletions: [] });
});

test('notatka zmieniona po propozycji zostaje, bo tej wersji model nie widział', async t => {
    const f = fixture({ 'user_a.md': header('A'), 'user_b.md': header('B'), 'user_c.md': header('C'), 'user_d.md': header('D') });
    f.answers.push({ merges: [merge(['user_a.md', 'user_b.md'], 'ab')], deletions: [{ filename: 'user_c.md' }, { filename: 'user_d.md' }] });
    const run = new ConsolidationRun({ counts: { brainNotesCount: 4 } });
    await f.workflow.runWithRun(run);
    f.files.set(BRAIN + 'user_b.md', header('B') + 'Dopisane z telefonu');
    f.files.set(BRAIN + 'user_c.md', header('C') + 'Dopisane z telefonu');
    const { result } = await f.workflow.applyStepDecision(run, 'dedup', { accepted: true });
    t.like(result, { merged: 0, deleted: 1, kept: ['user_a.md', 'user_b.md', 'user_c.md'], autoBumpedBrainNoteLimit: false });
    t.deepEqual(f.names(), ['user_a.md', 'user_b.md', 'user_c.md']);
    setLocale('pl');
    t.is(detail(run), 'Zostały na miejscu, bo po propozycji coś się w nich zmieniło albo kosz ich nie przyjął: user_a.md, user_b.md, user_c.md.');
    setLocale('en');
    t.is(detail(run), 'These stayed in place because something in them changed after the proposal or the trash did not take them: user_a.md, user_b.md, user_c.md.');
});

test('wynik jednego scalenia nie jest źródłem drugiego ani usunięciem', async t => {
    const f = fixture({ 'user_a.md': header('A'), 'user_b.md': header('B'), 'user_c.md': header('C') });
    f.answers.push({
        merges: [merge(['user_a.md', 'user_b.md'], 'a', 'Wynik pierwszy'), merge(['user_a.md', 'user_c.md'], 'ac', 'Wynik drugi')],
        deletions: [{ filename: 'user_a.md' }, { filename: 'user_b.md' }],
    });
    const proposal = await f.workflow.proposeDedup();
    t.deepEqual(proposal.deletions, [], 'źródło scalenia nie jest drugi raz propozycją usunięcia');
    await f.workflow.applyDedup(proposal);
    t.deepEqual(f.names(), ['user_a.md', 'user_c.md']);
    t.true(f.note('user_a.md')!.includes('Wynik pierwszy'));
});

test('ponowienie po błędzie nie robi drugiej kopii gotowego scalenia', async t => {
    const f = fixture({ 'user_a.md': header('A'), 'user_b.md': header('B') });
    f.answers.push({ merges: [merge(['user_a.md', 'user_b.md'], 'ab')] });
    const proposal = await f.workflow.proposeDedup();
    await f.workflow.applyDedup(proposal);
    t.deepEqual(await f.workflow.applyDedup(proposal), { merged: 0, deleted: 0 });
    t.deepEqual(f.names(), ['user_ab.md']);
});

test('bez modelu: sklejona notatka niesie całą treść obu, a oryginały są w koszu', async t => {
    const a = header('Pierwsza') + facts('A');
    const b = '---\nname: Druga\ndescription: >\n  Długi opis\n  w dwóch liniach\ntype: user\ncreated: 2026-05-15\ntelefon: 600 100 200\ntags:\n  - rodzina\n---\n' + facts('B');
    const f = fixture({ 'user_jan_a.md': a, 'user_jan_b.md': b }, { model: null });
    const proposal = await f.workflow.proposeDedup();
    t.false(proposal.llmDriven);
    t.deepEqual(await f.workflow.applyDedup(proposal), { merged: 1, deleted: 0 });
    t.is(f.note('user_pierwsza.md'), `${a}\n\n---\n\n## Druga\n\ndescription: >\n  Długi opis\n  w dwóch liniach\ntelefon: 600 100 200\ntags:\n  - rodzina\n\n${facts('B')}`);
    t.deepEqual(f.bin, [['user_jan_a.md', a], ['user_jan_b.md', b]]);
});

test('bez modelu: źródło, którego nie da się odczytać, zatrzymuje całe scalenie', async t => {
    const f = fixture({ 'user_jan_a.md': header('A'), 'user_jan_b.md': header('B'), 'user_jan_c.md': header('C') }, { model: null });
    const proposal = await f.workflow.proposeDedup();
    const { read } = f.adapter;
    f.adapter.read = async path => { if (path.endsWith('user_jan_c.md')) throw new Error('EBUSY'); return read(path); };
    t.deepEqual(await f.workflow.applyDedup(proposal), { merged: 0, deleted: 0, kept: ['user_jan_a.md', 'user_jan_b.md', 'user_jan_c.md'] });
    t.deepEqual(f.names(), ['user_jan_a.md', 'user_jan_b.md', 'user_jan_c.md']);
    t.deepEqual(f.bin, []);
});

test('scalenie odpada przez literówkę: usunięcie jego źródła odpada razem z nim', async t => {
    const f = fixture({ 'user_a.md': header('A'), 'user_b.md': header('B'), 'user_c.md': header('C'), 'user_d.md': header('D') });
    f.answers.push({
        merges: [merge(['user_a.md', 'user_bb.md'], 'x')],
        deletions: [{ filename: 'user_a.md', why: 'scalone do x' }, { filename: 'user_b.md', why: 'scalone do x' }, { filename: 'user_c.md', why: 'pusta' }],
    }, {
        merges: [merge(['user_a.md', 'user_b.md'], 'x', '')],
        deletions: [{ filename: 'user_a.md', why: 'scalone do x' }, { filename: 'user_b.md', why: 'scalone do x' }, { filename: 'user_c.md', why: 'pusta' }],
    });
    const misspelled = await f.workflow.proposeDedup();
    t.deepEqual(misspelled.merges, []);
    // Nie wiadomo, którą notatkę model pomylił (tu: user_b.md), więc pozostałe usunięcia czekają na świadome zaznaczenie.
    t.deepEqual(misspelled.deletions.map(item => [item.filename, item.accepted]), [['user_b.md', false], ['user_c.md', false]]);
    t.is(misspelled.rejected, true);

    const empty = await f.workflow.proposeDedup();
    t.deepEqual(empty.merges, []);
    t.deepEqual(empty.deletions.map(item => [item.filename, item.accepted]), [['user_c.md', true]]);
    t.is(empty.rejected, false, 'pusta treść to nie zła nazwa');
});

test('nazwa bez .md wskazuje pokazaną notatkę', async t => {
    const f = fixture({ 'user_a.md': header('A'), 'user_b.md': header('B'), 'user_c.md': header('C') });
    f.answers.push({ merges: [merge(['user_a', ' user_b.md '], 'ab'), merge(['user_c', 'user_c.md'], 'cc')], deletions: [{ filename: 'user_c' }] });
    const { merges, deletions, rejected } = await f.workflow.proposeDedup();
    t.deepEqual(merges.map(item => item.sources), [['user_a.md', 'user_b.md']]);
    t.is(rejected, false);
    t.deepEqual(deletions, [], 'odpadło scalenie notatki z samą sobą, więc i usunięcie tej notatki');
});

test('odrzucone propozycje modelu widać w oknie, także gdy nic nie zostało', async t => {
    const texts = {
        pl: 'Część propozycji modelu odrzucono, bo wskazywały notatki, których nie ma na liście.',
        en: "Some of the model's proposals were rejected because they named notes that are not on the list.",
    };
    const none = { pl: 'brak propozycji do przejrzenia', en: 'no proposals to review' };
    for (const answer of [{ merges: [merge(['Notatka A', 'Notatka B'], 'ab')] }, { deletions: [{ filename: 'Notatka A' }] }]) {
        const f = fixture({ 'user_a.md': header('A'), 'user_b.md': header('B') });
        f.answers.push(answer);
        const run = new ConsolidationRun({ counts: { brainNotesCount: 2 } });
        await f.workflow.runWithRun(run);
        t.is(run.getStep('dedup')!.status, STEP_STATUS.SKIPPED);
        for (const locale of ['pl', 'en'] as const) {
            setLocale(locale);
            t.is(detail(run), `${none[locale]}. ${texts[locale]}`);
        }
    }
    const f = fixture({ 'user_a.md': header('A'), 'user_b.md': header('B') });
    f.answers.push({ merges: [merge(['user_a.md', 'user_b.md'], 'ab'), merge(['user_a.md', 'user_x.md'], 'ax')] });
    const run = new ConsolidationRun({ counts: { brainNotesCount: 2 } });
    await f.workflow.runWithRun(run);
    setLocale('pl');
    t.is(dedupScopeText(run.getStep('dedup')), texts.pl);
    setLocale('en');
    t.is(dedupScopeText(run.getStep('dedup')), texts.en);
});

/** „Ponów" po padzie zapisu: `RunController.retry` woła zapis jeszcze raz z decyzją zapamiętaną na kroku. */
async function applyTwice(f: ReturnType<typeof fixture>, notes: number, recover: () => void) {
    const run = new ConsolidationRun({ counts: { brainNotesCount: notes } });
    await f.workflow.runWithRun(run);
    const step = run.getStep('dedup')!;
    const first = await f.workflow.applyStepDecision(run, 'dedup', { accepted: true });
    const status = step.status;
    recover();
    const second = await f.workflow.applyStepDecision(run, 'dedup', step.decision as object);
    return { first, status, second };
}
const limit = (f: ReturnType<typeof fixture>) => (JSON.parse(f.files.get('.pkm-assistant/agents/mira/memory/.state.json') ?? '{}') as { brain_notes_limit?: number }).brain_notes_limit;

test('indeks się nie zapisał: ponowienie go przebudowuje, podaje prawdziwy wynik i nie podnosi limitu', async t => {
    const project = '---\nname: "Remont"\ndescription: "opis"\ntype: project_context\ncreated: 2026-05-15\n---\nKoniec';
    const variants: Record<string, [Answer, { merged: number; deleted: number }, string[]]> = {
        merge: [{ merges: [merge(['user_a.md', 'user_b.md'], 'ab')], deletions: [{ filename: 'user_c.md' }] }, { merged: 1, deleted: 1 }, ['project_context_remont.md', 'user_ab.md']],
        overwrite: [{ merges: [merge(['user_a.md', 'user_b.md'], 'a')] }, { merged: 1, deleted: 0 }, ['project_context_remont.md', 'user_a.md', 'user_c.md']],
        project: [
            { merges: [merge(['user_a.md', 'user_b.md'], 'ab', '')], deletions: [{ filename: 'project_context_remont.md', ...{ lessons_extracted: true } }] },
            { merged: 0, deleted: 1 }, ['user_a.md', 'user_b.md', 'user_c.md'],
        ],
    };
    for (const [name, [answer, expected, left]] of Object.entries(variants)) {
        const f = fixture({ 'user_a.md': header('A'), 'user_b.md': header('B'), 'user_c.md': header('C'), 'project_context_remont.md': project });
        f.answers.push(answer);
        await f.memory.rebuildBrainIndex();
        const { write } = f.adapter;
        const index = f.memory.paths.brain;
        f.adapter.write = async (path, text) => { if (path === index) throw new Error('EBUSY'); await write(path, text); };
        const { first, status, second } = await applyTwice(f, 4, () => { f.adapter.write = write; });
        t.false(first.applied, name);
        t.is(status, STEP_STATUS.FAILED, name);
        t.true(second.applied, name);
        t.deepEqual(second.result, { ...expected, autoBumpedBrainNoteLimit: false }, name);
        t.not(limit(f), 30, name);
        t.deepEqual(f.names().filter(item => !item.startsWith('archive/')), left, name);
        t.deepEqual([...f.files.get(index)!.matchAll(/\[\[brain\/([^\]|]+)/g)].map(match => match[1]).sort(), left, name);
    }
});

test('ponowienie nie tworzy drugiego egzemplarza scalenia, którego źródła kosz nie przyjął', async t => {
    const f = fixture({ 'user_a.md': header('A'), 'user_b.md': header('B'), 'user_c.md': header('C'), 'user_d.md': header('D') });
    f.answers.push({ merges: [merge(['user_a.md', 'user_b.md'], 'x'), merge(['user_c.md', 'user_d.md'], 'y', 'Drugi wynik')] });
    const { trashSystem, write } = f.adapter;
    f.adapter.trashSystem = async path => { if (path.endsWith('user_a.md')) throw new Error('trash broken'); return trashSystem(path); };
    f.adapter.write = async (path, text) => { if (text.includes('Drugi wynik')) throw new Error('ENOSPC'); await write(path, text); };
    const { first, second } = await applyTwice(f, 4, () => { f.adapter.write = write; });
    t.false(first.applied);
    t.deepEqual(second.result, { merged: 2, deleted: 0, kept: ['user_a.md'], autoBumpedBrainNoteLimit: false });
    t.deepEqual(f.names(), ['user_a.md', 'user_x.md', 'user_y.md']);
});

test('odcinamy tylko wartości nagłówka, które wpisuje wtyczka; wpisane ręcznie zostają', async t => {
    const own = (name: string, source: string, created: string) => `---\nname: ${name}\ndescription: opis\ntype: user\ncreated: ${created}\nsource: ${source}\n---\nTreść ${name}`;
    const notes = {
        'user_jan_a.md': own('A', 'auto', '2026-05-15'),
        'user_jan_b.md': own('B', 'rozmowa z lekarzem 3 maja', '2026-05-15T10:00:00.000Z'),
        'user_jan_c.md': own('C', '"archive_workflow_merge"', 'w szpitalu'),
        'user_jan_d.md': own('D', 'memory_v2_migration', '"2026-05-15"'),
        'user_jan_e.md': own('E', 'save_session', '2026-05-15'),
        'user_jan_f.md': own('F', 'auto_compaction', '2026-05-15'),
    };
    const f = fixture(notes);
    await f.workflow.proposeDedup();
    t.deepEqual(f.calls[0].notes.map(note => note.body), [
        'Treść A', 'source: rozmowa z lekarzem 3 maja\n\nTreść B', 'created: w szpitalu\n\nTreść C', 'Treść D', 'Treść E', 'Treść F',
    ]);

    const g = fixture({ 'user_jan_a.md': notes['user_jan_a.md'], 'user_jan_b.md': notes['user_jan_b.md'] }, { model: null });
    await g.workflow.applyDedup(await g.workflow.proposeDedup());
    t.true(g.note('user_a.md')!.endsWith('Treść A\n\n---\n\n## B\n\nopis\n\nsource: rozmowa z lekarzem 3 maja\n\nTreść B'));
});
