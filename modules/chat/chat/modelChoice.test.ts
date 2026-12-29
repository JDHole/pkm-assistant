import test from 'ava';
import { RollingWindow } from './RollingWindow.js';
import {
    applyModelChoice, checkContextFit, describeCurrentModel, findModelChoices, getMessageModel, listModelChoices, previewModelChoice,
} from './modelChoice.js';
import type { ModelChoiceView } from './modelChoice.js';
import { MAX_STORED_CHOICES, MODEL_CHOICE_STORAGE_KEY, forgetStoredChoice, loadStoredChoice, saveStoredChoice, touchStoredChoice } from '../modelChoiceStore.js';
import { CHAT_PROVIDERS } from '../../models/index.js';
import { applyPostArchiveAction } from '../slash-commands/save_session.js';

const GPT = { platform: 'openai', model: 'gpt-5' };
const OLLAMA = { platform: 'ollama', model: 'llama3' };
const ROUTER = { platform: 'open_router', model: 'anthropic/claude-sonnet-5-5' };
const DEEPSEEK = { platform: 'deepseek', model: 'deepseek-v4-pro' };

function deviceStorage() {
    const values = new Map<string, unknown>();
    let writes = 0;
    return { values, get writes() { return writes; },
        loadLocalStorage: (key: string) => values.get(key) ?? null,
        saveLocalStorage: (key: string, value: unknown) => { writes++; values.set(key, value); } };
}

function makeView(options: { agent?: object; settings?: object; library?: object[] } = {}) {
    const env = {
        settings: { pkmAssistant: {
            modelLibrary: { main: options.library ?? [{ ...GPT, isDefault: true }, OLLAMA, ROUTER, DEEPSEEK, GPT] },
            chat: { platform: 'openai', apiKeys: { openai: 'k', open_router: 'k' } as Record<string, string> },
            ...options.settings,
        } },
        config: { chat: { providers: CHAT_PROVIDERS, transport: { open: async () => ({ status: 200, headers: {}, body: '' }) },
            http: { send: async () => ({ status: 200, headers: {}, text: '', json: () => ({ data: [] }) }) } } },
    };
    const app = deviceStorage();
    const view = {
        app, env, rollingWindow: new RollingWindow(),
        plugin: { env, agentManager: { getActiveAgent: () => ({ name: 'Mira', ...options.agent }) }, secretsStorage: { passwordKey: null } },
        chatTabs: [{ agentName: 'Mira', isActive: true, sessionPath: 'active/a.md', sessionEpoch: 'e1' }],
    };
    return { view: view as unknown as ModelChoiceView, app, env };
}

test('lista: domyślny ze źródłem, biblioteka bez powtórek, dostępność z powodem', t => {
    const { view, env } = makeView({ settings: { secureStorage: { refs: { 'pkmAssistant.chat.apiKeys.deepseek': 'x' } } } });
    const list = listModelChoices(view);
    t.deepEqual(list.options.map(o => [o.fullName, o.shortName, o.local, o.availability, o.supportsEffort]), [
        ['OpenAI / gpt-5', 'gpt-5', false, 'available', true],
        ['Ollama / llama3', 'llama3', true, 'available', false],
        ['OpenRouter / anthropic/claude-sonnet-5-5', 'claude-sonnet-5-5', false, 'available', true],
        ['DeepSeek / deepseek-v4-pro', 'deepseek-v4-pro', false, 'key_locked', true],
    ]);
    t.is(list.defaultModel?.source, 'library');
    t.deepEqual(list.efforts, ['low', 'medium', 'high']);
    delete env.settings.pkmAssistant.chat.apiKeys.open_router;
    t.is(listModelChoices(view).options[2].availability, 'no_key');
});

test('źródło modelu domyślnego: agent, urządzenie, stare ustawienia, nic', t => {
    const agent = { models: { main: 'open_router/anthropic/claude-sonnet-5-5' } };
    const source = (options: Parameters<typeof makeView>[0]) => {
        const found = listModelChoices(makeView(options).view).defaultModel;
        return found && [found.source, found.model];
    };
    t.deepEqual(source({ agent }), ['agent', 'anthropic/claude-sonnet-5-5']);
    t.deepEqual(source({ agent, settings: { useDeviceModels: true } }), ['device', 'gpt-5']);
    t.deepEqual(source({ library: [] }), ['settings', 'gpt-6.2-sol']);
    t.is(source({ library: [], settings: { chat: { platform: 'azure' } } }), null);
});

test('podgląd niczego nie zapisuje, a zastosowanie zapisuje raz i odświeża guzik', t => {
    const { view, app } = makeView();
    let refreshed = 0;
    view._modelChoiceChanged = () => { refreshed++; };
    const preview = previewModelChoice(view, { model: ROUTER, effort: 'high' });
    t.false(preview.applied);
    t.is(preview.after?.model, ROUTER.model);
    t.deepEqual([describeCurrentModel(view)?.model, app.writes, refreshed], ['gpt-5', 0, 0]);

    t.true(applyModelChoice(view, { model: ROUTER, effort: 'high' }).applied);
    const again = applyModelChoice(view, { model: ROUTER });
    t.deepEqual([again.applied, again.modelChanged, again.effortChanged], [true, false, false]);
    t.deepEqual([app.writes, refreshed], [1, 1]);
    t.deepEqual(app.values.get(MODEL_CHOICE_STORAGE_KEY), [{ path: 'active/a.md', epoch: 'e1', model: ROUTER, effort: 'high' }]);
    applyModelChoice(view, { model: null, effort: null });
    t.deepEqual(app.values.get(MODEL_CHOICE_STORAGE_KEY), []);
    t.is(view.rollingWindow.modelChoice, undefined);
});

test('siła jest osobnym polem i odpada tylko przy modelu, który jej nie obsługuje', t => {
    const { view } = makeView();
    applyModelChoice(view, { effort: 'low' });
    t.deepEqual([describeCurrentModel(view)?.isDefault, describeCurrentModel(view)?.effort], [true, 'low']);
    t.false(applyModelChoice(view, { model: ROUTER }).effortDropped);
    t.is(describeCurrentModel(view)?.effort, 'low');
    const dropped = applyModelChoice(view, { model: OLLAMA });
    t.deepEqual([dropped.effortDropped, dropped.effortChanged, dropped.after?.effort], [true, true, null]);
    t.deepEqual(listModelChoices(view).efforts, []);
    t.is(applyModelChoice(view, { model: ROUTER }).after?.effort, null, 'odrzucona siła nie wraca sama');
});

test('model bez klucza jest odmową, a wybrany i potem usunięty z biblioteki zostaje widoczny', t => {
    const { view, app, env } = makeView();
    const refused = applyModelChoice(view, { model: { platform: 'groq', model: 'x' } });
    t.deepEqual([refused.applied, refused.refused, app.writes], [false, 'no_key', 0]);
    t.is(applyModelChoice(view, { model: { platform: 'azure', model: 'x' } }).refused, 'no_provider');
    applyModelChoice(view, { model: ROUTER });
    env.settings.pkmAssistant.modelLibrary = { main: [{ ...GPT, isDefault: true }] };
    const list = listModelChoices(view);
    t.deepEqual([list.currentListed, list.current?.model, list.current?.availability], [false, ROUTER.model, 'available']);
});

test('ostrzeżenia dotyczą tylko rozpoczętej rozmowy i faktycznej zmiany', async t => {
    const { view } = makeView({ library: [{ ...OLLAMA, isDefault: true }, GPT] });
    const kinds = (model: typeof GPT | null) => previewModelChoice(view, { model }).warnings.map(warning => warning.kind);
    t.deepEqual(kinds(GPT), []);
    await view.rollingWindow.addMessage('user', 'hej');
    t.deepEqual(kinds(GPT), ['provider_changed', 'local_to_cloud']);
    t.deepEqual(kinds(OLLAMA), [], 'jawny wybór tego samego modelu niczego nie zmienia');
    applyModelChoice(view, { model: GPT });
    t.deepEqual(kinds(null), ['provider_changed'], 'z chmury na lokalny bez pytania o zgodę');
});

test('DeepSeek ostrzega o braku myślenia tylko przy odpowiedziach, których myślenia nie da się odesłać', async t => {
    const { view, env } = makeView();
    env.settings.pkmAssistant.chat.apiKeys.deepseek = 'k';
    const kinds = () => previewModelChoice(view, { model: DEEPSEEK }).warnings.map(warning => warning.kind);
    await view.rollingWindow.addMessage('user', 'hej');
    t.deepEqual(kinds(), ['provider_changed']);
    await view.rollingWindow.addMessage('assistant', 'odp', { reasoning_content: 'myśl', writtenBy: DEEPSEEK });
    t.deepEqual(kinds(), ['provider_changed']);
    await view.rollingWindow.addMessage('assistant', 'odp', { reasoning_content: 'myśl', writtenBy: GPT });
    t.deepEqual(kinds(), ['provider_changed', 'thinking_off']);
});

test('rozmowa większa niż znane okno modelu; nieznane okno milczy', async t => {
    const { view, env } = makeView();
    await view.rollingWindow.addMessage('user', 'słowo '.repeat(500));
    t.is(await checkContextFit(view), null);
    Object.assign(env.settings.pkmAssistant, { model_context_limits: { openai: { 'gpt-5': 100 } } });
    const warning = await checkContextFit(view);
    t.is(warning?.kind, 'context_too_small');
    t.true(warning?.kind === 'context_too_small' && warning.limit === 100 && warning.tokens > 100);
});

test('dopasowanie nazwy: pełna wygrywa z fragmentem', t => {
    const list = listModelChoices(makeView({ library: [GPT, { platform: 'openai', model: 'gpt-5-mini' }, ROUTER] }).view);
    const names = (text: string) => findModelChoices(list, text).map(option => option.model);
    t.deepEqual(names('GPT-5'), ['gpt-5']);
    t.deepEqual(names('gpt'), ['gpt-5', 'gpt-5-mini']);
    t.deepEqual(names('sonnet'), [ROUTER.model]);
    t.deepEqual(names(' '), []);
});

test('autora ma tylko odpowiedź agenta', t => {
    t.deepEqual(getMessageModel({ role: 'assistant', writtenBy: GPT }), GPT);
    t.is(getMessageModel({ role: 'assistant' }), null);
    t.is(getMessageModel({ role: 'user', writtenBy: GPT }), null);
});

test('pamięć urządzenia: limit wpisów, najstarsze wypadają, śmieci są pomijane, awaria nie rzuca', t => {
    const app = deviceStorage();
    for (let i = 0; i <= MAX_STORED_CHOICES; i++) saveStoredChoice(app, { path: `${i}.md`, epoch: null }, { effort: 'low' });
    t.is((app.values.get(MODEL_CHOICE_STORAGE_KEY) as unknown[]).length, 100);
    t.is(loadStoredChoice(app, { path: '0.md' }), undefined);
    t.deepEqual(loadStoredChoice(app, { path: '100.md', epoch: 'e' }), { effort: 'low' });

    app.values.set(MODEL_CHOICE_STORAGE_KEY, [null, { path: 'x.md', model: { platform: 1 }, effort: 'ultra' }, { path: 'y.md', model: GPT }]);
    t.is(loadStoredChoice(app, { path: 'x.md' }), undefined);
    t.deepEqual(loadStoredChoice(app, { path: 'y.md' }), { model: GPT });

    const broken = { loadLocalStorage: () => { throw new Error('x'); }, saveLocalStorage: () => { throw new Error('x'); } };
    t.notThrows(() => saveStoredChoice(broken, { path: 'a.md' }, { effort: 'low' }));
    t.is(loadStoredChoice(broken, { path: 'a.md' }), undefined);
    t.is(loadStoredChoice({}, { path: 'a.md' }), undefined);
    forgetStoredChoice(app, 'y.md');
    t.is(loadStoredChoice(app, { path: 'y.md' }), undefined);
});

test('M-07: używana rozmowa nie traci wpisu po stu innych, a bez zmiany kolejności nie ma zapisu', t => {
    const app = deviceStorage();
    const used = { path: 'used.md', epoch: 'u' };
    saveStoredChoice(app, used, { model: GPT });
    for (let i = 0; i < 150; i++) {
        saveStoredChoice(app, { path: `${i}.md`, epoch: null }, { effort: 'low' });
        touchStoredChoice(app, used, { model: GPT });
    }
    t.deepEqual(loadStoredChoice(app, used), { model: GPT });
    t.is(loadStoredChoice(app, { path: '0.md' }), undefined, 'limit dalej działa');
    const { writes } = app;
    touchStoredChoice(app, used, { model: GPT });
    t.is(app.writes, writes);
});

test('M-07: widok, który wyboru nie zmieniał, nie kasuje ani nie cofa wyboru drugiego widoku', t => {
    const app = deviceStorage();
    const talk = { path: 'a.md', epoch: 'e' };
    saveStoredChoice(app, talk, { model: ROUTER });
    touchStoredChoice(app, talk, undefined);
    t.deepEqual(loadStoredChoice(app, talk), { model: ROUTER });
    touchStoredChoice(app, talk, { model: GPT });
    t.deepEqual(loadStoredChoice(app, talk), { model: ROUTER });
});

test('M-03: wpis idzie za epoką, gdy plik zmienił ścieżkę, i ginie razem z rozmową', t => {
    const app = deviceStorage();
    saveStoredChoice(app, { path: 'stary/a.md', epoch: 'e1' }, { model: GPT });
    saveStoredChoice(app, { path: 'nowy/b.md', epoch: 'e2' }, { model: ROUTER });
    const moved = { path: 'nowy/a.md', epoch: 'e1' };
    t.deepEqual(loadStoredChoice(app, moved), { model: GPT });
    t.deepEqual(loadStoredChoice(app, { path: 'nowy/b.md', epoch: 'e1' }), { model: GPT }, 'epoka wygrywa ze ścieżką innej rozmowy');
    touchStoredChoice(app, moved, { model: GPT });
    t.deepEqual((app.values.get(MODEL_CHOICE_STORAGE_KEY) as { path: string }[]).map(item => item.path), ['nowy/b.md', 'nowy/a.md']);
    forgetStoredChoice(app, 'inna/a.md', 'e1');
    t.is(loadStoredChoice(app, moved), undefined);
    t.deepEqual(loadStoredChoice(app, { path: 'nowy/b.md', epoch: 'e2' }), { model: ROUTER });
});

for (const action of ['archive', 'archive_new', 'archive_close'] as const) {
    test(`${action} sprząta wybór kończonej rozmowy i zostawia pozostałe`, async t => {
        const app = deviceStorage();
        saveStoredChoice(app, { path: 'active/old.md' }, { model: GPT });
        saveStoredChoice(app, { path: 'active/other.md' }, { model: ROUTER });
        const view = { app, chatTabs: [{ isActive: true, sessionPath: 'active/old.md' }], _createRollingWindow: () => ({ messages: [] }) };
        await applyPostArchiveAction(view as never, {} as never,
            { agentName: 'Mira', _persistActiveSession: async () => {}, startActiveSession: async () => 'active/new.md' } as never, { action } as never, 'active/old.md');
        t.is(loadStoredChoice(app, { path: 'active/old.md' }), undefined);
        t.deepEqual(loadStoredChoice(app, { path: 'active/other.md' }), { model: ROUTER });
    });
}
