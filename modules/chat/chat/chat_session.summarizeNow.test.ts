/** „Zrób streszczenie teraz": materiał, porażki modelu i zmiana rozmowy w trakcie czekania. */
import test from 'ava';
import * as obsidian from 'obsidian';
import { AgentMemory } from '../../memory/index.js';
import { formatSessionEvent } from '../../memory/activeSessionFormat.js';
import { OpenSessionModal } from '../OpenSessionModal.js';
import { setLocale } from '../../../core/i18n/index.js';
import { RollingWindow } from './RollingWindow.js';
import { handleLoadSession } from './chat_session.js';

type Handlers = { done(value: unknown): void; error(error: Error): void };
type Model = { stream(payload: { messages: { content: string }[] }, handlers: Handlers): void; stopStream(): void };
const AT = '2026-12-01T10:00:00.000Z';
const archived = '---\nagent: Mira\n---\n## User\nStare pytanie\n## Assistant\nStara odpowiedź\n\\## Wniosek\nKONIEC-ODPOWIEDZI\n## Tool\nWYNIK-NARZĘDZIA\n';
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(t: import('ava').ExecutionContext, file = archived, { stallMs = 0, maxContextTokens = 100000, active = false, choice = 'compress' } = {}) {
    setLocale('pl');
    const files = new Map<string, string>();
    const memory = new AgentMemory({ adapter: {
        exists: async path => files.has(path), mkdir: async () => {}, remove: async path => { files.delete(path); },
        read: async path => { const text = files.get(path); if (text === undefined) throw new Error('missing'); return text; },
        write: async (path, text) => { files.set(path, text); },
        append: async (path, text) => { files.set(path, (files.get(path) ?? '') + text); },
        list: async folder => ({ files: [...files.keys()].filter(path => path.startsWith(folder + '/')), folders: [] }),
    } }, 'Mira');
    const path = `${active ? memory.paths.sessionsActive : memory.paths.sessionsArchive}/old.md`;
    files.set(path, file);
    const agent = { name: 'Mira' };
    const prompts: string[] = [];
    let stops = 0;
    let request: (handlers: Handlers) => void = () => {};
    const requested = new Promise<Handlers>(resolve => { request = resolve; });
    const model: Model = { stream: (_payload, handlers) => { request(handlers); }, stopStream: () => { stops++; } };
    const tab = { agentName: 'Mira', sessionId: 'a', isActive: true };
    const other = { agentName: 'Mira', sessionId: 'b', isActive: false };
    const modelRequests: unknown[] = [];
    const view = {
        app: {}, rollingWindow: new RollingWindow(), chatTabs: [tab, other], _agentStates: new Map<string, { rollingWindow: RollingWindow }>(),
        plugin: { agentManager: { getActiveAgent: () => agent, getAgent: () => agent, getAgentMemory: () => memory, getActiveMemory: () => memory } },
        env: { settings: { pkmAssistant: { maxContextTokens, limits: { chat_stream_stall_timeout_ms: stallMs } } } },
        is_generating: false, _createRollingWindow: () => new RollingWindow(), handleSaveSession: async () => {},
        render_messages: async () => {}, updateTokenCounter() {}, _updateTokenPanel() {},
        get_chat_model: (options: unknown): unknown => {
            modelRequests.push(options);
            return { ...model, stream(payload: { messages: { content: string }[] }, handlers: Handlers) {
                prompts.push(payload.messages[0].content);
                model.stream(payload, handlers);
            } };
        },
    };
    const requests: (number | undefined)[] = [];
    const prompt = OpenSessionModal.prototype.prompt;
    OpenSessionModal.prototype.prompt = async function () { requests.push(this.summaryRequests); return choice; };
    // Powiadomienia czytamy na granicy hosta: tekst i to, czy pasek czekania zniknął.
    const hidden: string[] = [];
    const hide = obsidian.Notice.prototype.hide;
    obsidian.Notice.prototype.hide = function () { hidden.push(String((this as unknown as { message: unknown }).message)); };
    t.teardown(() => { OpenSessionModal.prototype.prompt = prompt; obsidian.Notice.prototype.hide = hide; setLocale('en'); });
    return { view, files, path, memory, model, prompts, requests, hidden, modelRequests, requested, stops: () => stops,
        open: () => handleLoadSession.call(view as never, path),
        shown: () => view.rollingWindow.messages.map(m => [m.role, m.content]) };
}
const answer = (content: string) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
const full = [['user', 'Stare pytanie'], ['assistant', 'Stara odpowiedź\n## Wniosek\nKONIEC-ODPOWIEDZI']];

for (const active of [false, true]) test.serial(`streszczenie powstaje z całej rozmowy i nie zostaje zapisane jako L1 (aktywna=${active})`, async t => {
    const f = fixture(t, active ? '---\nagent: Mira\n---\n'
        + formatSessionEvent('user_message', { content: 'Stare pytanie' }, AT)
        + formatSessionEvent('tool_result', { result: 'WYNIK-NARZĘDZIA', tool_call_id: 'c' }, AT)
        + formatSessionEvent('agent_message', { content: '## Wniosek\n' + 'x'.repeat(9000) + 'KONIEC-ODPOWIEDZI' }, AT) : archived, { active });
    f.model.stream = (_payload, handlers) => { handlers.done(answer('Streszczenie\n===MEMORY_CANDIDATES===\n```json\n{"memory_candidates":[]}\n```')); };
    const before = f.files.get(f.path);
    await f.open();
    t.deepEqual(f.requests, [1]);
    t.is(f.prompts.length, 1);
    t.true(f.prompts[0].includes('KONIEC-ODPOWIEDZI'));
    t.false(f.prompts[0].includes('WYNIK-NARZĘDZIA'));
    t.deepEqual(f.shown(), [['system', 'Context of the previous conversation (summary):\n\nStreszczenie']]);
    t.like(f.modelRequests[0] as object, { skipCache: true }, 'przerwanie nie może ubić cudzej tury na wspólnej instancji');
    t.is(f.files.get(f.path), before);
    t.deepEqual([...f.files.keys()].filter(path => path.includes('/summaries/')), []);
    t.deepEqual(f.hidden, ['Streszczam całą rozmowę, to może chwilę potrwać. Wysłanie wiadomości albo zmiana zakładki przerwie streszczanie.']);
    await tick();
    const cost = JSON.parse(f.files.get('.pkm-assistant/cost_log.jsonl')!);
    t.like(cost, { agent: 'Mira', role: 'session-summary', input_tokens: 10, output_tokens: 5 });
});

test.serial('rozmowa ponad budżet idzie w częściach, każda dostaje dotychczasowe streszczenie', async t => {
    const file = '---\nagent: Mira\n---\n' + Array.from({ length: 60 }, (_, i) => `## ${i % 2 ? 'Assistant' : 'User'}\nWYPOWIEDŹ-${i}- ${'x'.repeat(1000)}\n`).join('');
    const f = fixture(t, file, { maxContextTokens: 10000 });
    f.model.stream = (_payload, handlers) => { handlers.done(answer(`Skrót ${f.prompts.length}`)); };
    await f.open();
    t.deepEqual(f.requests, [3], 'okno podaje prawdziwą liczbę zapytań');
    t.is(f.prompts.length, 3);
    for (let i = 0; i < 60; i++) t.true(f.prompts.some(prompt => prompt.includes(`WYPOWIEDŹ-${i}- ${'x'.repeat(1000)}`)), `wypowiedź ${i}`);
    t.true(f.prompts[1].includes('Skrót 1'));
    t.true(f.prompts[2].includes('Skrót 2'));
    t.deepEqual(f.shown(), [['system', 'Context of the previous conversation (summary):\n\nSkrót 3']]);
});

for (const [name, limits, catalog, expected] of [
    ['limit z ustawień', { ollama: { bielik: 32000 } }, [], 2],
    ['limit z katalogu dostawcy', undefined, [{ id: 'bielik', max_input_tokens: 32000 }], 2],
    ['limit nieznany', undefined, [], 1],
] as const) test.serial(`R-02 części mieszczą się w oknie modelu, a okno pokazuje ich liczbę: ${name}`, async t => {
    const file = '---\nagent: Mira\n---\n' + Array.from({ length: 60 }, (_, i) => `## ${i % 2 ? 'Assistant' : 'User'}\nWYPOWIEDŹ-${i}- ${'x'.repeat(1000)}\n`).join('');
    const f = fixture(t, file);
    Object.assign(f.view.env.settings.pkmAssistant, { model_context_limits: limits });
    Object.assign(f.model, { providerId: 'ollama', modelId: 'bielik', listModels: async () => catalog });
    f.model.stream = (_payload, handlers) => { handlers.done(answer(`Skrót ${f.prompts.length}`)); };
    await f.open();
    t.deepEqual(f.requests, [expected]);
    t.is(f.prompts.length, expected);
    for (let i = 0; i < 60; i++) t.true(f.prompts.some(prompt => prompt.includes(`WYPOWIEDŹ-${i}-`)), `wypowiedź ${i}`);
    t.deepEqual(f.shown(), [['system', `Context of the previous conversation (summary):\n\nSkrót ${expected}`]]);
});

for (const failure of ['brak modelu', 'konfiguracja', 'błąd', 'pusta odpowiedź', 'zwis'] as const)
test.serial(`porażka (${failure}) wczytuje całą rozmowę`, async t => {
    const f = fixture(t, archived, { stallMs: failure === 'zwis' ? 30 : 0 });
    if (failure === 'brak modelu') f.view.get_chat_model = () => null;
    if (failure === 'konfiguracja') f.view.get_chat_model = () => { throw new Error('brak klucza'); };
    if (failure === 'błąd') f.model.stream = (_payload, handlers) => { handlers.error(new Error('500')); };
    if (failure === 'pusta odpowiedź') f.model.stream = (_payload, handlers) => { handlers.done(answer('')); };
    await f.open();
    t.deepEqual(f.shown(), full);
    t.is(f.hidden.length, 1);
});

for (const change of ['inna zakładka', 'zamknięta zakładka', 'nowa rozmowa', 'wysłana wiadomość', 'trwa odpowiedź', 'zamknięty czat'] as const)
for (const timing of ['w trakcie', 'tuż przed odpowiedzią'] as const)
test.serial(`${change} (${timing}) przerywa wczytanie i nic nie dopisuje`, async t => {
    const f = fixture(t);
    const opening = f.open();
    const handlers = await f.requested;
    const original = f.view.rollingWindow;
    let visible = original;
    let expected: unknown[] = [];
    if (change === 'inna zakładka' || change === 'zamknięta zakładka') {
        visible = new RollingWindow();
        await visible.addMessage('user', 'Druga rozmowa');
        expected = [['user', 'Druga rozmowa']];
        f.view._agentStates.set('a', { rollingWindow: original });
        f.view.chatTabs[0].isActive = false; f.view.chatTabs[1].isActive = true;
        if (change === 'zamknięta zakładka') f.view.chatTabs.shift();
        f.view.rollingWindow = visible;
    } else if (change === 'nowa rozmowa') f.view.rollingWindow = visible = new RollingWindow();
    else if (change === 'wysłana wiadomość') { await original.addMessage('user', 'Nowe pytanie'); expected = [['user', 'Nowe pytanie']]; }
    else if (change === 'trwa odpowiedź') f.view.is_generating = true;
    else Object.assign(f.view, { _viewClosed: true });
    if (timing === 'tuż przed odpowiedzią') handlers.done(answer('Spóźnione streszczenie'));
    await opening;
    if (timing === 'w trakcie') t.is(f.stops(), 1, 'zapytanie zostało zatrzymane');
    t.is(f.view.rollingWindow, visible);
    t.deepEqual(f.shown(), expected);
    if (change === 'inna zakładka') {
        t.true(f.view.chatTabs[1].isActive, 'nie wracamy na siłę do starej zakładki');
        t.deepEqual(f.view._agentStates.get('a')!.rollingWindow.messages, []);
    }
    t.is(f.hidden.length, 1);
});

test.serial('czekanie na model nie trzyma kolejki rozmowy: druga stara rozmowa otwiera się od razu', async t => {
    const f = fixture(t);
    const second = f.memory.paths.sessionsArchive + '/second.md';
    f.files.set(second, '## User\nDruga stara\n');
    const opening = f.open();
    await f.requested;
    OpenSessionModal.prototype.prompt = async () => 'continue';
    await handleLoadSession.call(f.view as never, second);
    t.deepEqual(f.shown(), [['user', 'Druga stara']]);
    await opening;
    t.deepEqual(f.shown(), [['user', 'Druga stara']]);
});

test.serial('świeży start pisze pamięć i streszczenia L1 po angielsku przy polskim interfejsie', async t => {
    const f = fixture(t, archived, { choice: 'fresh' });
    f.files.set(f.memory.paths.brain, '---\nlocale: pl\n---\n# Pamięć\n- fakt o projekcie');
    const l1Path = `${f.memory.paths.l1}/L1_2026-11-01.md`;
    f.files.set(l1Path, '---\n---\nTreść streszczenia L1');
    await f.open();
    const shown = f.shown();
    t.is(shown.length, 1);
    t.is(shown[0][0], 'system');
    const content = String(shown[0][1]);
    t.true(content.startsWith('AGENT LONG-TERM MEMORY:\n'));
    t.true(content.includes('# Pamięć\n- fakt o projekcie'));
    t.true(content.endsWith('=====\n\nRECENT SUMMARIES (L1):\n### L1_2026-11-01.md\nTreść streszczenia L1'));
    t.false(content.includes('PAMIĘĆ DŁUGOTERMINOWA'));
    t.false(content.includes('OSTATNIE PODSUMOWANIA'));
});

for (const [providerId, cost] of [['openai', '0.00007'], ['chatgpt', '0.00000']] as const) {
    test.serial(`streszczenie na abonamencie nie księguje dolarów: ${providerId}`, async t => {
        const f = fixture(t);
        Object.assign(f.model, { providerId, modelId: 'gpt-6.2-sol' });
        f.model.stream = (_payload, handlers) => { handlers.done(answer('Streszczenie')); };
        await f.open();
        await tick();
        const entry = JSON.parse(f.files.get('.pkm-assistant/cost_log.jsonl')!);
        t.like(entry, { model: 'gpt-6.2-sol', input_tokens: 10, output_tokens: 5 });
        t.is(entry.cost_usd.toFixed(5), cost);
    });
}
