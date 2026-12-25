/** Modele z konta w bibliotece: zestaw na start, przełączniki, model domyślny i pierwsze logowanie. */
import test from 'ava';
import { getModelDisplayName, getModelsForRole, resolveModelSelection } from '../modelResolver.js';
import { CHAT_PROVIDERS } from '../registry.js';
import { addStarterModels, helperAccountModel, listAccountModels, pickStarterModels, setDefaultAccountModel, setHelperAccountModel, showAccountModel } from './accountModels.js';
import { watchFirstSignIn } from './firstSignIn.js';
import { SharedModelLibrary } from './sharedLibrary.js';
import { settled, world } from './testUtils/fakeOpenAi.js';
import type { World } from './testUtils/fakeOpenAi.js';
import type { ModelInfo, ModelLibraryEntry, ResolverPluginLike } from '../contracts.js';

const named = (...names: string[]): ModelInfo[] => names.map(name => ({ id: name.toLowerCase().replace(/ /g, '-'), name }));
const CATALOG = named('GPT-6.3-Astra', 'GPT-6.2-Astra', 'GPT-6.2-Sol', 'GPT-6-Sol', 'GPT-6-Luna', 'GPT-5.6-Luna');

function pluginWith(pkmAssistant: Record<string, unknown>, state = 'available') {
    const env = {
        settings: { pkmAssistant }, chatModel: 'stary' as unknown,
        config: { chat: { providers: CHAT_PROVIDERS, accounts: { chatgpt: { state: () => state, models: () => CATALOG, signature: () => '' } } } },
    };
    return { env } as unknown as ResolverPluginLike & { env: typeof env };
}
const main = (plugin: ResolverPluginLike) => getModelsForRole(plugin!.env!.settings!.pkmAssistant, 'main').map(entry => `${entry.isDefault ? '*' : ''}${entry.platform}/${entry.model}`);
const current = (plugin: ResolverPluginLike) => { const found = resolveModelSelection(plugin, 'main'); return found && `${found.platform}/${found.model}`; };

test('zestaw na start: Astra, Sol i Luna, najwyżej trzy, na co dzień Sol', t => {
    t.deepEqual(pickStarterModels(CATALOG), { ids: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna'], defaultId: 'gpt-6.2-sol' });
    t.deepEqual(pickStarterModels(named('GPT-7 Terra', 'GPT-7-Nova', 'GPT-7-Luna', 'GPT-7-Sol', 'GPT-7-Astra')),
        { ids: ['gpt-7-luna', 'gpt-7-sol', 'gpt-7-astra'], defaultId: 'gpt-7-sol' }, 'inne rodziny stoją wyżej u serwera, ale nie zabierają miejsca');
    t.deepEqual(pickStarterModels(named('GPT-7-Astra', 'GPT-6-Astra', 'GPT-7 Terra', 'GPT-6 Terra', 'GPT-7-Nova', 'GPT-7-Sol')),
        { ids: ['gpt-7-astra', 'gpt-7-terra', 'gpt-7-sol'], defaultId: 'gpt-7-sol' }, 'miejsce brakującej Luny zajmuje pierwsza inna rodzina');
    t.deepEqual(pickStarterModels(named('GPT-7 Terra', 'GPT-7-Luna')), { ids: ['gpt-7-terra', 'gpt-7-luna'], defaultId: 'gpt-7-terra' }, 'bez Sol domyślny jest pierwszy');
    t.deepEqual(pickStarterModels([]), { ids: [], defaultId: null });
});

test('pusta wtyczka: po pierwszym logowaniu rozmowy idą na Sol', t => {
    const plugin = pluginWith({ chat: {} });
    t.true(addStarterModels(plugin, CATALOG));
    t.deepEqual(main(plugin), ['chatgpt/gpt-6.3-astra', '*chatgpt/gpt-6.2-sol', 'chatgpt/gpt-6-luna']);
    t.is(current(plugin), 'chatgpt/gpt-6.2-sol');
    t.is(plugin.env.chatModel, null, 'stara instancja modelu nie zostaje w pamięci');
});

const WORKING: Array<[string, Record<string, unknown>, string]> = [
    ['biblioteka z kluczem', { chat: { apiKeys: { anthropic: 'k' } }, modelLibrary: { main: [{ platform: 'anthropic', model: 'claude-x', isDefault: true }] } }, 'anthropic/claude-x'],
    ['biblioteka bez oznaczonego domyślnego', { chat: { apiKeys: { openai: 'k' } }, modelLibrary: { main: [{ platform: 'openai', model: 'gpt-4o' }] } }, 'openai/gpt-4o'],
    ['stare ustawienia bez biblioteki', { chat: { platform: 'openai', apiKeys: { openai: 'k' }, models: { openai: 'gpt-4o' } } }, 'openai/gpt-4o'],
    ['sam klucz, bez wyboru modelu', { chat: { apiKeys: { deepseek: 'k' } } }, 'deepseek/deepseek-flash'],
    ['klucz zamknięty w sejfie', { chat: { apiKeys: {} }, secureStorage: { refs: { 'pkmAssistant.chat.apiKeys.anthropic': 'ref' } }, modelLibrary: { main: [{ platform: 'anthropic', model: 'claude-x', isDefault: true }] } }, 'anthropic/claude-x'],
    ['model lokalny', { chat: { platform: 'ollama', hosts: { ollama: 'http://localhost:11434' }, models: { ollama: 'gemma' } } }, 'ollama/gemma'],
];
for (const [name, settings, expected] of WORKING) {
    test(`kto ma działający model, temu logowanie go nie podmienia: ${name}`, t => {
        const plugin = pluginWith(structuredClone(settings));
        t.is(current(plugin), expected);
        t.true(addStarterModels(plugin, CATALOG));
        t.is(current(plugin), expected);
        t.deepEqual(main(plugin).filter(entry => entry.includes('chatgpt/')), ['chatgpt/gpt-6.3-astra', 'chatgpt/gpt-6.2-sol', 'chatgpt/gpt-6-luna']);
    });
}

test('model bez klucza to nie jest działający model; biblioteka z innego urządzenia zostaje bez zmian', t => {
    const broken = pluginWith({ chat: {}, modelLibrary: { main: [{ platform: 'anthropic', model: 'claude-x', isDefault: true }] } });
    addStarterModels(broken, CATALOG);
    t.deepEqual(main(broken), ['anthropic/claude-x', 'chatgpt/gpt-6.3-astra', '*chatgpt/gpt-6.2-sol', 'chatgpt/gpt-6-luna']);
    const oneWorks = pluginWith({ chat: { apiKeys: { openai: 'k' } }, modelLibrary: { main: [{ platform: 'openai', model: 'gpt-4o' }, { platform: 'anthropic', model: 'claude-x', isDefault: true }] } });
    addStarterModels(oneWorks, CATALOG);
    t.is(current(oneWorks), 'chatgpt/gpt-6.2-sol', 'liczy się model, na który idą rozmowy, a nie dowolny z listy');
    const synced = pluginWith({ chat: {}, modelLibrary: { main: [{ platform: 'chatgpt', model: 'gpt-6-luna', isDefault: true }] } });
    t.false(addStarterModels(synced, CATALOG));
    t.deepEqual(main(synced), ['*chatgpt/gpt-6-luna']);
});

test('przełącznik dodaje i zdejmuje model, domyślnego nie wyłączy, a zmiana domyślnego jest jedna', t => {
    const plugin = pluginWith({ chat: {} });
    addStarterModels(plugin, CATALOG);
    t.true(showAccountModel(plugin, 'gpt-6-sol', true));
    t.true(showAccountModel(plugin, 'gpt-6.3-astra', false));
    t.false(showAccountModel(plugin, 'gpt-6.2-sol', false));
    t.deepEqual(main(plugin), ['*chatgpt/gpt-6.2-sol', 'chatgpt/gpt-6-luna', 'chatgpt/gpt-6-sol']);
    setDefaultAccountModel(plugin, 'gpt-6-luna');
    t.deepEqual(main(plugin), ['chatgpt/gpt-6.2-sol', '*chatgpt/gpt-6-luna', 'chatgpt/gpt-6-sol']);
    t.true(showAccountModel(plugin, 'gpt-6.2-sol', false));
    t.is(current(plugin), 'chatgpt/gpt-6-luna');
    t.is(plugin.env.settings.pkmAssistant.chat && (plugin.env.settings.pkmAssistant.chat as { platform?: string }).platform, 'chatgpt');
});

test('włączenie modelu komuś z samym kluczem nie zmienia jego domyślnego', t => {
    const plugin = pluginWith({ chat: { platform: 'openai', apiKeys: { openai: 'k' }, models: { openai: 'gpt-4o' } } });
    t.true(showAccountModel(plugin, 'gpt-6-luna', true));
    t.is(current(plugin), 'openai/gpt-4o');
    t.deepEqual(main(plugin), ['*openai/gpt-4o', 'chatgpt/gpt-6-luna']);
});

test('lista pokazuje stan biblioteki; włączony model, którego konto już nie ma, da się wyłączyć', t => {
    const plugin = pluginWith({ chat: {}, modelLibrary: { main: [{ platform: 'chatgpt', model: 'gpt-5-stary' }, { platform: 'chatgpt', model: 'gpt-6-luna', isDefault: true }] } });
    t.deepEqual(listAccountModels(plugin, named('GPT-6-Sol', 'GPT-6-Luna')), [
        { id: 'gpt-6-sol', name: 'GPT-6-Sol', shown: false, isDefault: false },
        { id: 'gpt-6-luna', name: 'GPT-6-Luna', shown: true, isDefault: true },
        { id: 'gpt-5-stary', name: 'gpt-5-stary', shown: true, isDefault: false },
    ]);
});

test('stary zapis wskazujący model z ChatGPT nie dubluje się w zestawie, a dawny dublet znika jednym kliknięciem', t => {
    const plugin = pluginWith({ chat: { platform: 'chatgpt', models: { chatgpt: 'gpt-6-luna' } } });
    addStarterModels(plugin, CATALOG);
    t.deepEqual(main(plugin), ['*chatgpt/gpt-6-luna', 'chatgpt/gpt-6.3-astra', 'chatgpt/gpt-6.2-sol']);
    const twice = { platform: 'chatgpt', model: 'gpt-6-luna' };
    const doubled = pluginWith({ chat: {}, modelLibrary: { main: [{ ...twice }, { platform: 'chatgpt', model: 'gpt-6-sol', isDefault: true }, { ...twice }] } });
    t.true(showAccountModel(doubled, 'gpt-6-luna', false));
    t.deepEqual(main(doubled), ['*chatgpt/gpt-6-sol']);
});

const minions = (plugin: ResolverPluginLike) => getModelsForRole(plugin!.env!.settings!.pkmAssistant, 'minion').map(entry => `${entry.isDefault ? '*' : ''}${entry.platform}/${entry.model}`);
const helper = (plugin: ResolverPluginLike) => { const found = resolveModelSelection(plugin, 'researcher'); return found && `${found.platform}/${found.model}`; };

test('model subagentów: cofnięcie wyboru z konta przywraca poprzedni domyślny i zostawia wpisy z sekcji Modele', t => {
    const minion: ModelLibraryEntry[] = [{ platform: 'anthropic', model: 'claude-opus' }, { platform: 'openai', model: 'gpt-4o-mini', isDefault: true }, { platform: 'chatgpt', model: 'gpt-6-sol' }];
    const plugin = pluginWith({ chat: { apiKeys: { openai: 'k', anthropic: 'k' } }, modelLibrary: { main: [], minion } });
    setHelperAccountModel(plugin, 'gpt-6-luna');
    t.is(helperAccountModel(plugin), 'gpt-6-luna');
    t.is(helper(plugin), 'chatgpt/gpt-6-luna');
    setHelperAccountModel(plugin, 'gpt-6.2-sol');
    t.deepEqual(minions(plugin), ['anthropic/claude-opus', 'openai/gpt-4o-mini', 'chatgpt/gpt-6-sol', '*chatgpt/gpt-6.2-sol'], 'przebieranie na karcie nie zostawia śladów');
    setHelperAccountModel(plugin, 'gpt-6-sol');
    setHelperAccountModel(plugin, null);
    t.is(helperAccountModel(plugin), null);
    t.deepEqual(minions(plugin), ['anthropic/claude-opus', '*openai/gpt-4o-mini', 'chatgpt/gpt-6-sol']);
    setHelperAccountModel(plugin, null);
    t.is(helper(plugin), 'openai/gpt-4o-mini', 'powtórzone cofnięcie niczego nie zmienia');
});

test('model subagentów: gdy nie ma innego dostawcy, cofnięcie zostawia ich bez osobnego modelu', t => {
    const plugin = pluginWith({ chat: {}, modelLibrary: { main: [], minion: [{ platform: 'chatgpt', model: 'gpt-6-sol', isDefault: true }] } });
    setHelperAccountModel(plugin, 'gpt-6-luna');
    setHelperAccountModel(plugin, null);
    t.deepEqual(minions(plugin), []);
    t.is(helper(plugin), null);
});

function firstTime(w: World, storage = new Map<string, unknown>()) {
    const settings: { pkmAssistant: { chat: object; modelLibrary?: unknown } } = { pkmAssistant: { chat: {} } };
    const plugin = { env: { settings, config: { chat: { providers: CHAT_PROVIDERS, accounts: { chatgpt: w.account } } } } } as unknown as ResolverPluginLike;
    const seen = { welcomes: 0, saves: 0, failures: 0 };
    const disk = { broken: false, text: '' };
    const stop = watchFirstSignIn({
        account: w.account, plugin, saveFailed: () => { seen.failures++; }, welcome: () => { seen.welcomes++; },
        library: new SharedModelLibrary({
            settings: () => settings.pkmAssistant, read: async () => disk.text, modelsChanged: () => {},
            save: () => { if (disk.broken) throw new Error('dysk pełny'); seen.saves++; },
        }),
        storage: { loadLocalStorage: key => storage.get(key) ?? null, saveLocalStorage: (key, value) => { storage.set(key, structuredClone(value)); } },
    });
    return { plugin, seen, storage, stop, disk };
}

test('pierwsze logowanie: okno i zestaw raz na urządzenie, także po wylogowaniu i restarcie', async t => {
    const w = world();
    const { plugin, seen, storage, stop } = firstTime(w);
    t.is(seen.welcomes, 0);
    await w.signIn();
    await settled(w.account);
    t.deepEqual(seen, { welcomes: 1, saves: 1, failures: 0 });
    t.deepEqual(main(plugin), ['*chatgpt/model-b', 'chatgpt/model-a']);
    plugin!.env!.settings!.pkmAssistant!.modelLibrary = { main: [] };
    await w.account.session.signOut();
    await w.signIn();
    await settled(w.account);
    stop();
    const again = firstTime(w, storage);
    await w.account.session.signOut();
    await w.signIn();
    await settled(w.account);
    t.deepEqual([seen.welcomes, again.seen.welcomes], [1, 0]);
    t.deepEqual(main(plugin), [], 'kto sam opróżnił bibliotekę, nie dostaje modeli z powrotem');
});

test('bez zgody na plan nie ma okna ani modeli; katalog spóźniony dokłada zestaw później', async t => {
    const w = world();
    const { plugin, seen } = firstTime(w);
    w.openai.scope = 'openid email';
    await w.signIn();
    await settled(w.account);
    t.deepEqual([seen.welcomes, main(plugin).length], [0, 0]);
    w.openai.scope = 'openid chatgpt.tokens.use.direct offline_access';
    w.openai.onModels = () => ({ status: 503 });
    await w.signIn();
    await settled(w.account);
    t.deepEqual([seen.welcomes, main(plugin).length], [1, 0]);
    w.openai.onModels = null;
    await w.account.refreshModels();
    await settled(w.account);
    t.deepEqual(main(plugin), ['*chatgpt/model-b', 'chatgpt/model-a']);
});

test('modele, które właśnie przyszły z drugiego urządzenia, zostają zamiast zestawu', async t => {
    const w = world();
    const { plugin, seen, disk } = firstTime(w);
    disk.text = JSON.stringify({ pkmAssistant: { modelLibrary: { main: [{ platform: 'chatgpt', model: 'model-a', isDefault: true }] } } });
    await w.signIn();
    await settled(w.account);
    t.deepEqual([main(plugin), seen.saves], [['*chatgpt/model-a'], 0]);
});

test('nieudany zapis zestawu jest zgłoszony, a następna zmiana konta albo restart próbują jeszcze raz', async t => {
    const w = world();
    const { seen, storage, disk, stop } = firstTime(w);
    disk.broken = true;
    await w.signIn();
    await settled(w.account);
    t.deepEqual(seen, { welcomes: 1, saves: 0, failures: 1 });
    stop();
    const restarted = firstTime(w, storage);
    await w.account.refreshModels();
    await settled(w.account);
    t.deepEqual(main(restarted.plugin), ['*chatgpt/model-b', 'chatgpt/model-a']);
    t.deepEqual(restarted.seen, { welcomes: 0, saves: 1, failures: 0 });
    const again = world(), second = firstTime(again);
    second.disk.broken = true;
    await again.signIn();
    await settled(again.account);
    second.disk.broken = false;
    await again.account.refreshModels();
    await settled(again.account);
    t.deepEqual(second.seen, { welcomes: 1, saves: 1, failures: 1 });
    await again.account.refreshModels();
    await settled(again.account);
    t.is(second.seen.saves, 1);
});

test('nazwa z katalogu zostaje po wylogowaniu, a bez katalogu jest identyfikator', async t => {
    const w = world();
    const { plugin } = firstTime(w);
    const name = (platform: string, model: string) => getModelDisplayName(plugin, { platform, model });
    t.is(name('chatgpt', 'model-b'), 'model-b');
    await w.signIn();
    await settled(w.account);
    t.is(name('chatgpt', 'model-b'), 'Model B');
    t.is(name('chatgpt', 'nieznany'), 'nieznany');
    t.is(name('openai', 'model-b'), 'model-b');
    await w.account.session.signOut();
    t.is(name('chatgpt', 'model-b'), 'Model B');
});
