/** Lista modeli dzielona z drugim urządzeniem: przed zmianą dochodzą wpisy z pliku, a reszta ustawień zostaje w spokoju. */
import test from 'ava';
import { SharedModelLibrary } from './sharedLibrary.js';
import type { ModelLibraryEntry } from '../contracts.js';

type Roles = Record<string, ModelLibraryEntry[]>;
const list = (names: string): ModelLibraryEntry[] => names.split(' ').filter(Boolean).map(name => {
    const [platform, model] = name.replace('*', '').split('/');
    return { platform, model, isDefault: name.startsWith('*') };
});
const show = (entries: ModelLibraryEntry[] | undefined) => (entries ?? []).map(entry => `${entry.isDefault ? '*' : ''}${entry.platform}/${entry.model}`).join(' ');

/** Urządzenie z ustawieniami w pamięci i plik, który potrafi podmienić ktoś inny. */
function device(memory: Roles | undefined, file: Roles | string) {
    const pkm: { modelLibrary?: Roles; userName: string } = { userName: 'Ala', ...(memory ? { modelLibrary: memory } : {}) };
    const disk = { text: '', broken: false, saves: 0, slow: 0 };
    const put = (next: Roles | string) => { disk.text = typeof next === 'string' ? next : JSON.stringify({ pkmAssistant: { modelLibrary: next, userName: 'Ola z laptopa', no_go_folders: ['Finanse'] } }); };
    put(file);
    const seen = { changes: 0 };
    const library = new SharedModelLibrary({
        settings: () => pkm,
        read: async () => { if (disk.text === 'brak') throw new Error('ENOENT'); return disk.text; },
        save: async () => {
            await new Promise(resolve => setTimeout(resolve, disk.slow));
            if (disk.broken) throw new Error('dysk pełny');
            disk.text = JSON.stringify({ pkmAssistant: pkm });
            disk.saves++;
        },
        modelsChanged: () => { seen.changes++; },
    });
    const main = () => pkm.modelLibrary!.main;
    return {
        pkm, disk, put, library, seen,
        remove: (model: string) => library.change(() => { main().splice(main().findIndex(entry => entry.model === model), 1); }),
        add: (model: string) => library.change(() => { main().push({ platform: 'chatgpt', model, isDefault: false }); }),
        choose: (model: string) => library.change(() => { for (const entry of main()) entry.isDefault = entry.model === model; }),
        look: () => library.change(() => false),
        get main() { return show(pkm.modelLibrary?.main); },
        get saved() { return show((JSON.parse(disk.text) as { pkmAssistant: { modelLibrary: Roles } }).pkmAssistant.modelLibrary.main); },
    };
}

for (const [name, memory, file, expected] of [
    ['wpisy wszystkich dostawców dochodzą na koniec, nic nie znika', '*openai/a groq/b', 'anthropic/c *openai/a chatgpt/sol', '*openai/a groq/b anthropic/c chatgpt/sol'],
    ['domyślny z pliku z modelami ChatGPT wygrywa, gdy tu nikt nie wybierał', '*openai/a', 'openai/a *chatgpt/sol', 'openai/a *chatgpt/sol'],
    ['domyślny z pliku wygrywa także wtedy, gdy ten model już tu jest', '*openai/a chatgpt/sol', 'openai/a *chatgpt/sol', 'openai/a *chatgpt/sol'],
    ['plik bez modeli ChatGPT nie zmienia domyślnego', '*openai/a', '*groq/b', '*openai/a groq/b'],
    ['pusta lista bierze domyślny z pliku', '', 'openai/a *groq/b', 'openai/a *groq/b'],
    ['plik bez niektórych wpisów niczego tu nie usuwa', '*openai/a chatgpt/sol', '*openai/a', '*openai/a chatgpt/sol'],
    ['powtórzony wpis w pliku wchodzi raz', '*openai/a', 'groq/b groq/b', '*openai/a groq/b'],
] as const) test(name, async t => {
    const here = device({ main: list(memory) }, { main: list(file) });
    t.false(await here.look());
    t.is(here.main, expected);
    t.deepEqual([here.disk.saves, here.pkm.userName, 'no_go_folders' in here.pkm], [0, 'Ala', false], 'bez zapisu i bez innych ustawień');
    t.is(here.seen.changes, expected === memory ? 0 : 1);
});

test('nowe urządzenie bez biblioteki dostaje obie listy, a tablice otwartego ekranu zostają te same', async t => {
    const fresh = device(undefined, { main: list('*chatgpt/sol'), minion: list('*chatgpt/luna') });
    await fresh.look();
    t.deepEqual(fresh.pkm.modelLibrary, { main: list('*chatgpt/sol'), minion: list('*chatgpt/luna') });
    const open = device({ main: list('*openai/a'), minion: [] }, { main: list('*openai/a chatgpt/sol'), minion: list('*groq/b') });
    const onScreen = open.pkm.modelLibrary!;
    const { main, minion } = onScreen;
    await open.look();
    t.deepEqual([show(main), show(minion)], ['*openai/a chatgpt/sol', '*groq/b']);
    t.true(open.pkm.modelLibrary === onScreen && onScreen.main === main && onScreen.minion === minion);
});

for (const [name, file] of [
    ['pusty obiekt', '{}'], ['ucięty', '{"pkmAssistant": {"modelLibrary": {"main": [{"platform": "groq"'], ['pusty', ''], ['nie ma go', 'brak'],
    ['ze znacznikami gita', '<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> x'], ['tablica', '[]'], ['same śmieci w liście', '{"pkmAssistant":{"modelLibrary":{"main":[null,1,{"platform":"groq"}],"minion":"x"}}}'],
] as const) test(`plik ustawień, z którego nie ma co wziąć, nic nie zmienia: ${name}`, async t => {
    const here = device({ main: list('*openai/a chatgpt/sol') }, file);
    await here.look();
    t.is(here.main, '*openai/a chatgpt/sol');
    t.is(here.seen.changes, 0);
    await here.add('luna');
    t.is(here.saved, '*openai/a chatgpt/sol chatgpt/luna', 'sama zmiana zapisuje się jak zwykle');
});

test('domyślny wybrany tutaj zostaje, a wybrany na drugim urządzeniu wchodzi, dopóki tu nikt nie wybiera', async t => {
    const here = device({ main: list('*openai/a chatgpt/sol') }, { main: list('*openai/a chatgpt/sol') });
    here.put({ main: list('openai/a *chatgpt/sol') });
    await here.add('luna');
    t.is(here.saved, 'openai/a *chatgpt/sol chatgpt/luna');
    here.put({ main: list('openai/a chatgpt/sol *chatgpt/luna') });
    await here.look();
    t.is(here.main, 'openai/a chatgpt/sol *chatgpt/luna', 'przejęty z pliku nie jest wyborem z tego urządzenia');
    await here.choose('a');
    here.put({ main: list('openai/a *chatgpt/sol groq/b') });
    await here.look();
    t.is(here.main, '*openai/a chatgpt/sol chatgpt/luna groq/b');
});

test('wyłączony model nie wraca z dysku: ten sam klik, dwa szybkie kliki i klik po nieudanym zapisie', async t => {
    const here = device({ main: list('*openai/a chatgpt/sol chatgpt/luna') }, { main: list('*openai/a chatgpt/sol chatgpt/luna') });
    here.disk.slow = 10;
    await Promise.all([here.remove('sol'), here.add('astra')]);
    t.is(here.main, '*openai/a chatgpt/luna chatgpt/astra');
    t.is(here.saved, here.main);
    here.disk.broken = true;
    await t.throwsAsync(here.remove('luna'), { message: 'dysk pełny' });
    here.disk.broken = false;
    await here.add('terra');
    t.is(here.saved, '*openai/a chatgpt/astra chatgpt/terra');
    here.put({ main: list('*openai/a chatgpt/luna') });
    await here.look();
    t.is(here.main, '*openai/a chatgpt/astra chatgpt/terra chatgpt/luna', 'po udanym zapisie wpis z drugiego urządzenia znów dochodzi');
});

test('wybór subagentów z drugiego urządzenia przychodzi razem z tym, do czego wraca jego cofnięcie', async t => {
    const here = device({ minion: list('groq/b *openai/a') }, { minion: [list('groq/b')[0], { ...list('openai/a')[0], beforeChatGpt: true }, { ...list('*chatgpt/luna')[0], fromChatGptCard: true }] });
    await here.look();
    t.deepEqual(here.pkm.modelLibrary!.minion, [
        { platform: 'groq', model: 'b', isDefault: false }, { platform: 'openai', model: 'a', isDefault: false, beforeChatGpt: true },
        { platform: 'chatgpt', model: 'luna', isDefault: true, fromChatGptCard: true },
    ]);
});
