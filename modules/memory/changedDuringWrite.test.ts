/** Inne urządzenie wstawia swoją wersję pliku dokładnie w chwili zapisu: obie zmiany zostają, a wołacz nie kręci się w kółko. */
import test from 'ava';
import { changingDisk } from '../../core/testUtils/changingDisk.js';
import { FileChangedError } from '../../core/index.js';
import { AgentMemory } from './AgentMemory.js';
import { ArchiveWorkflow } from './ArchiveWorkflow.js';
import { formatSessionEvent } from './activeSessionFormat.js';
import { bindSessionMessageId } from './sessionMessageIdentity.js';
import { parseDeviceId } from './sessionOwnership.js';

const ACTIVE = '.pkm-assistant/agents/mira/memory/sessions/active/';
const OWN = parseDeviceId('00000000000000aa'), OTHER = parseDeviceId('00000000000000bb');
const event = (content: string, seq: number) => formatSessionEvent('user_message', { content, seq }, '2026-12-22T10:00:00.000Z');

async function setup(device = OWN) {
    const disk = changingDisk();
    const memory = new AgentMemory({ adapter: disk.adapter }, 'Mira', {}, device);
    const path = await memory.appendToActiveSession({ type: 'user_message', content: 'Pierwsza', message_id: 'Pierwsza' });
    return { ...disk, memory, path, messages: async () => (await memory.loadActiveSession(path)).messages.map(message => message.content) };
}
const windowOf = (...texts: string[]) => texts.map(content => {
    const message = { role: 'user', content };
    bindSessionMessageId(message, content);
    return message;
});
const WINDOW = windowOf('Pierwsza', 'Druga');

test('zapis rozmowy dokłada swoje wiadomości do wersji, która przyszła w trakcie', async t => {
    const d = await setup(null);
    d.intrude(d.path, text => text + event('Z telefonu', 2));
    await d.memory.saveSession(WINDOW);
    t.deepEqual(await d.messages(), ['Pierwsza', 'Z telefonu', 'Druga']);
    t.deepEqual([...d.files.get(d.path)!.matchAll(/\*\*seq:\*\*\s+(\d+)/g)].map(match => match[1]), ['1', '2', '3']);
});

test('zapis rozmowy, którą ktoś w tej chwili przejął, odmawia zamiast ją nadpisać', async t => {
    const d = await setup();
    d.intrude(d.path, text => text!.replace(OWN!, OTHER!));
    await t.throwsAsync(d.memory.saveSession(WINDOW), { name: 'ForeignSessionError' });
    t.true(d.files.get(d.path)!.includes(`device: ${OTHER}`));
});

test('plik zmieniany bez końca: trzy próby, rozpoznawalny błąd i nietknięta cudza wersja', async t => {
    const d = await setup();
    let changes = 0;
    d.intrude(d.path, text => { changes++; return `${text} `; }, Infinity);
    await t.throwsAsync(d.memory.saveSession(WINDOW), { instanceOf: FileChangedError });
    t.is(changes, 3);
    t.false(d.files.get(d.path)!.includes('Druga'));
    d.intrude('nic', () => '');
    await d.memory.saveSession(WINDOW);
    t.deepEqual(await d.messages(), ['Pierwsza', 'Druga'], 'następny zapis dopisuje to, co nie weszło');
});

test('nowa rozmowa, której nazwę zajął w tej chwili ktoś inny, dostaje własny plik', async t => {
    for (const start of [(memory: AgentMemory) => memory.startActiveSession(), (memory: AgentMemory) => memory.saveSession(WINDOW)]) {
        const disk = changingDisk(), memory = new AgentMemory({ adapter: disk.adapter }, 'Mira', {}, OWN);
        disk.intrude(path => path.startsWith(ACTIVE), () => 'cudza rozmowa');
        const path = await start(memory);
        const sessions = [...disk.files].filter(([name]) => name.startsWith(ACTIVE));
        t.is(sessions.length, 2);
        t.is(sessions.find(([name]) => name !== path)![1], 'cudza rozmowa');
        t.is(memory.activeSessionPath, path);
    }
});

test('stan agenta zachowuje cudzą zmianę i własną', async t => {
    const d = await setup();
    d.intrude(d.memory.paths.state, text => JSON.stringify({ ...JSON.parse(text!), brain_notes_limit: 40 }));
    await d.memory.stateManager.update(state => { state.archived_since_last_consolidation += 1; });
    const state = await d.memory.stateManager.read();
    t.is(state.brain_notes_limit, 40);
    t.is(state.archived_since_last_consolidation, 1);
});

test('naprawa stanu po konflikcie gita nie bierze nowszej wersji za uszkodzony plik', async t => {
    const d = await setup(), side = (limit: number) => JSON.stringify({ active_sessions: [], brain_notes_limit: limit });
    d.files.set(d.memory.paths.state, `<<<<<<< a\n${side(20)}\n=======\n${side(30)}\n>>>>>>> b\n`);
    d.intrude(d.memory.paths.state, () => side(50));
    await d.memory.stateManager.update(state => { state.last_used = 'x.md'; });
    const state = await d.memory.stateManager.read();
    t.is(state.brain_notes_limit, 50);
    t.is(state.last_used, 'x.md');
});

test('indeks pamięci zachowuje wpis dopisany w trakcie i nowy, a wynik liczy obcięte wpisy raz', async t => {
    const d = await setup();
    await d.memory.writeNaTeraz({ section: 'user', add: ['Pakuje plecak'] } as never);
    d.intrude(d.memory.paths.brain, text => text!.replace('- Pakuje plecak', '- Pakuje plecak\n- Kupuje bilety'));
    const result = await d.memory.writeNaTeraz({ section: 'user', add: ['Jedzie w góry'] } as never);
    t.is(result.trimmed, 0);
    for (const entry of ['Pakuje plecak', 'Kupuje bilety', 'Jedzie w góry']) t.true(d.files.get(d.memory.paths.brain)!.includes(`- ${entry}`), entry);
});

test('nowa notatka, kandydat, archiwum notatki, archiwum rozmowy i podsumowanie nie nadpisują pliku, który właśnie powstał', async t => {
    const note = { name: 'Góry', description: 'Wyjazd', type: 'user', content: 'Zakopane' } as never;
    const created: Record<string, (d: Awaited<ReturnType<typeof setup>>) => Promise<unknown>> = {
        '/brain/': d => d.memory.writeBrainNote(note),
        '/brain/pending_rescue/': d => d.memory.writePendingRescue(note),
        '/brain/archive/': async d => d.memory.archiveBrainNote((await d.memory.writeBrainNote(note)).filename),
        '/sessions/archive/': d => d.memory.archiveActiveSession(),
        '/summaries/L1/': d => new ArchiveWorkflow(d.memory as never)._writeLevel1({ body: 'Zakopane' }),
    };
    for (const [folder, create] of Object.entries(created)) {
        const d = await setup(), root = d.memory.basePath + folder;
        d.intrude(path => path.startsWith(root) && !path.slice(root.length).includes('/'), () => 'cudzy plik');
        await create(d);
        const texts = [...d.files].filter(([path]) => path.startsWith(root) && !path.slice(root.length).includes('/')).map(([, text]) => text);
        t.is(texts.length, 2, folder);
        t.true(texts.includes('cudzy plik'), folder);
        t.true(texts.some(text => /Zakopane|Pierwsza/.test(text)), folder);
    }
});

test('scalenie, któremu ktoś w tej chwili wstawił nową wersję źródła, zapisuje się obok niej', async t => {
    const d = await setup(), bin = new Map<string, string>();
    Object.assign(d.adapter, { trashSystem: async (path: string) => { bin.set(path, d.files.get(path)!); d.files.delete(path); return true; } });
    const a = await d.memory.writeBrainNote({ name: 'gory', description: 'Wyjazd', type: 'user', content: 'Zakopane' } as never);
    const b = await d.memory.writeBrainNote({ name: 'morze', description: 'Wyjazd', type: 'user', content: 'Hel' } as never);
    const originals = [d.files.get(a.path), d.files.get(b.path)];
    d.intrude(a.path, () => 'wersja z telefonu');
    const result = await new ArchiveWorkflow(d.memory).applyDedup({
        merges: [{ sources: [a.filename, b.filename], target_name: 'gory', target_type: 'user', merged_content: 'Góry i morze' }],
    });
    t.deepEqual(result, { merged: 1, deleted: 0, kept: ['user_gory.md'] });
    t.is(d.files.get(a.path), 'wersja z telefonu');
    t.true(d.files.get(a.path.replace('.md', '_2.md'))!.includes('Góry i morze'));
    t.deepEqual([bin.get(a.path), bin.get(b.path)], originals);
    t.false(d.files.has(b.path));
});

test('pusta rozmowa, która w tej chwili wróciła z synchronizacji, nie dostaje starszej kopii', async t => {
    const d = await setup(), whole = d.files.get(d.path)!, name = d.path.split('/').pop()!.replace('.md', '');
    for (const at of [1000, 2000]) d.files.set(`.pkm-assistant/backups/session-mira-${name}-${at}.md.bak`, whole);
    d.files.set(d.path, '');
    d.intrude(d.path, () => whole + event('Z telefonu', 2));
    t.is(await d.memory.recoverEmptySession(d.path), null);
    t.deepEqual(await d.messages(), ['Pierwsza', 'Z telefonu']);
});

test('przejęcie rozmowy odmawia i nie przywraca starego nagłówka na nowszą wersję', async t => {
    const d = await setup(OTHER);
    const taking = new AgentMemory({ adapter: d.adapter }, 'Mira', {}, OWN);
    d.intrude(d.path, text => text + event('Z telefonu', 2));
    await t.throwsAsync(taking.takeOverActiveSession(d.path));
    t.true(d.files.get(d.path)!.includes('Z telefonu'));
    t.true(d.files.get(d.path)!.includes(`device: ${OTHER}`));
});

test('ręczna edycja notatki czeka w kolejce agenta, nie zeruje pliku i nie nadpisuje zmiany od otwarcia', async t => {
    const d = await setup(), { path } = await d.memory.writeBrainNote({ name: 'Góry', description: 'Wyjazd', type: 'user', content: 'Zakopane' } as never);
    const opened = d.files.get(path)!, order: string[] = [];
    let release!: () => void;
    void d.memory._enqueuePathWrite(path, () => new Promise<void>(resolve => { release = () => { order.push('agent'); resolve(); }; }));
    const saving = d.memory.saveEditedFile(path, 'moja wersja', opened).then(() => order.push('edytor'));
    await new Promise(resolve => setTimeout(resolve, 20));
    t.is(d.files.get(path), opened);
    release();
    await saving;
    t.deepEqual(order, ['agent', 'edytor']);
    t.is(d.files.get(path), 'moja wersja');
    t.deepEqual(d.inPlace, []);

    await t.throwsAsync(d.memory.saveEditedFile(path, 'starsza karta', opened), { instanceOf: FileChangedError });
    t.is(d.files.get(path), 'moja wersja');
    await t.throwsAsync(d.memory.saveEditedFile('.pkm-assistant/agents/borys/memory/brain.md', 'x', ''));
});

test('notatka usunięta w profilu w trakcie zapisu nie wraca', async t => {
    const d = await setup(), { path } = await d.memory.writeBrainNote({ name: 'Góry', description: 'Wyjazd', type: 'user', content: 'Zakopane' } as never);
    const saving = d.memory.saveEditedFile(path, 'moja wersja', d.files.get(path)!);
    await d.memory.deleteMemoryFile(path);
    await saving;
    t.false(d.files.has(path));
    await t.throwsAsync(d.memory.deleteMemoryFile('.pkm-assistant/settings.json'));
});
