/**
 * Przekazanie na prawdziwej drodze: ChatView, okna, AgentMemory, AgentManager i PromptBuilder są
 * produkcyjne. Zastąpione są tylko dysk, DOM hosta i sieć modelu (`payloads` = co naprawdę poszło).
 */
import test, { type ExecutionContext } from 'ava';
import { register } from 'node:module';
import { Modal } from 'obsidian';
import { setLocale } from '../../../core/i18n/index.js';
import { AgentMemory } from '../../memory/index.js';
import { SvgHelper } from '../../crystal-soul/index.js';
import { __test__ as models, clearModelCache } from '../../models/modelResolver.js';
import type { ChatViewLike } from './chatViewShape.js';

register('data:text/javascript,' + encodeURIComponent(`export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));
const { ChatView } = await import('../chat_view.js');
const { SessionCloseModal } = await import('../SessionCloseModal.js');
const { SaveSessionModal } = await import('../SaveSessionModal.js');
const { AgentManager } = await import('../../agents/AgentManager.js');
const { Agent } = await import('../../agents/Agent.js');

const descendants = (el: Element): HTMLElement[] => Array.from(el.children).flatMap(child => [child as HTMLElement, ...descendants(child)]);
function browserEvents(el: HTMLElement): void {
    const target = new EventTarget();
    el.addEventListener = target.addEventListener.bind(target);
    el.removeEventListener = target.removeEventListener.bind(target);
    el.dispatchEvent = target.dispatchEvent.bind(target);
    const div = el.createDiv.bind(el), span = el.createSpan.bind(el), create = el.createEl.bind(el);
    el.createDiv = options => { const child = div(options); browserEvents(child); return child; };
    el.createSpan = options => { const child = span(options); browserEvents(child); return child; };
    el.createEl = ((tag, options) => { const child = create(tag, options); browserEvents(child); return child; }) as typeof el.createEl;
}

async function until<T>(read: () => T | undefined): Promise<T> {
    for (let i = 0; i < 300; i++) {
        const value = read();
        if (value !== undefined) return value;
        await new Promise<void>(resolve => setImmediate(resolve));
    }
    throw new Error('UI did not settle');
}

type Message = { role: string; content: string };
const HANDOFF = ['Do decyzji: termin oferty', 'Zacznij od: cennik'];
const TEXT = '- Do decyzji: termin oferty\n- Zacznij od: cennik';
const FENCED = `<vault_content source="previous_conversation">\n${TEXT}\n</vault_content>`;

async function fixture(t: ExecutionContext, locale: 'pl' | 'en' = 'pl', agentConfig: Record<string, unknown> = {}, pkm: Record<string, unknown> = {}) {
    setLocale(locale);
    document.hasFocus = () => true;
    const events = new EventTarget();
    window.addEventListener = events.addEventListener.bind(events);
    window.removeEventListener = events.removeEventListener.bind(events);
    const files = new Map<string, string>(), dirs = new Set<string>();
    const direct = (path: string) => (p: string) => p.startsWith(path + '/') && !p.slice(path.length + 1).includes('/');
    const adapter = {
        exists: async (path: string) => files.has(path) || dirs.has(path),
        read: async (path: string) => { const text = files.get(path); if (text === undefined) throw new Error(`missing ${path}`); return text; },
        write: async (path: string, text: string) => { files.set(path, text); },
        append: async (path: string, text: string) => { files.set(path, (files.get(path) ?? '') + text); },
        remove: async (path: string) => { files.delete(path); },
        stat: async (path: string) => files.has(path) ? { mtime: 1, size: files.get(path)!.length } : null,
        mkdir: async (path: string) => { dirs.add(path); },
        trashSystem: async (path: string) => files.delete(path),
        list: async (path: string) => ({ files: [...files.keys()].filter(direct(path)), folders: [...dirs].filter(direct(path)) }),
    };
    const vault = { adapter, getName: () => 'Test', getMarkdownFiles: () => [], getAllLoadedFiles: () => [] };
    const app = { vault, workspace: { getActiveFile: () => null }, metadataCache: { getFirstLinkpathDest: () => null } };
    const settings = { pkmAssistant: { enableOczko: false, enableAutoSummarization: false,
        chat: { platform: 'openai', apiKeys: { openai: 'test' } }, limits: { chat_stream_stall_timeout_ms: 0 }, ...pkm } };

    // Model: analiza zapisu dostaje `reply`, zwykła tura "Odpowiedź". Wszystko ląduje w `payloads`.
    const payloads: Message[][] = [];
    const state = { reply: { new_notes: [], handoff: HANDOFF } as unknown };
    models.setChatModelFactory(() => ({ providerId: 'openai', stream(payload: { messages: Message[] }, cb: { done(result: unknown): void }) {
        payloads.push(payload.messages);
        const analysis = payload.messages.at(-1)!.content.startsWith('{"agent"');
        cb.done({ choices: [{ message: { role: 'assistant', content: analysis ? JSON.stringify(state.reply) : 'Odpowiedź' } }] });
    } }) as never);
    clearModelCache();

    const opened: Modal[] = [];
    const open = Modal.prototype.open, close = Modal.prototype.close, svg = SvgHelper.toElement;
    Modal.prototype.open = function () { browserEvents(this.contentEl); opened.push(this); this.onOpen(); };
    Modal.prototype.close = function () { this.onClose(); };
    SvgHelper.toElement = () => document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    t.teardown(() => { models.reset(); clearModelCache(); Modal.prototype.open = open; Modal.prototype.close = close; SvgHelper.toElement = svg; setLocale('en'); });

    /** Start Obsidiana: nowe obiekty nad tym samym dyskiem. */
    async function start() {
        const manager = new AgentManager(vault as never, settings as never);
        const memories = new Map<string, AgentMemory>();
        for (const name of ['Mira', 'Borys']) {
            const memory = new AgentMemory({ adapter }, name);
            await memory.ensureMemoryStructure();
            memories.set(name, memory);
            manager.agentMemories.set(name, memory);
            manager.agents.set(name, new Agent({ name, model: 'openai/test', ...(name === 'Mira' ? agentConfig : {}) }));
        }
        manager.activeAgent = manager.agents.get('Mira')!;
        const plugin = { app, settings, manifest: { id: 'pkm-assistant' }, agentManager: manager, showCrystalNotice() {},
            env: { settings, config: { chat: { providers: { openai: {} }, http: {}, transport: {} } } } };
        const view = new ChatView({ app, id: 'handoff' }, plugin as never) as ChatViewLike;
        browserEvents(view.container);
        await view.renderView();
        t.teardown(async () => { await view.onClose(); manager.dispose(); });
        const send = async (text: string) => {
            await view.send_message({ injectedText: text, meta: { origin: 'human' } });
            return payloads.at(-1)!;
        };
        /** Prawdziwe okno zapisu: `review` widzi gotowe propozycje, potem klik "Archiwizuj sesję". */
        const archive = async (running: Promise<void>, review: (el: HTMLElement) => void = () => {}) => {
            const { modal, button } = await until(() => {
                const modal = opened.at(-1);
                const button = modal instanceof SaveSessionModal ? descendants(modal.contentEl)
                    .find(el => el.textContent === (locale === 'pl' ? 'Archiwizuj sesję' : 'Archive session')) : undefined;
                return modal && button ? { modal, button } : undefined;
            });
            opened.length = 0;
            review(modal.contentEl);
            button.dispatchEvent(new Event('click'));
            await running;
        };
        const newConversation = async (choice: 'archive' | 'discard', review?: (el: HTMLElement) => void) => {
            const running = view.handleNewSession();
            const modal = await until(() => opened.find((m): m is InstanceType<typeof SessionCloseModal> => m instanceof SessionCloseModal));
            opened.length = 0;
            modal._resolveWith(choice);
            await (choice === 'archive' ? archive(running, review) : running);
            t.deepEqual(view.rollingWindow.messages, []);
        };
        return { view, manager, memories, send, archive, newConversation };
    }
    return { files, payloads, state, start };
}

const count = (messages: Message[], text: string) => messages.map(m => m.content).join('\n').split(text).length - 1;

for (const [locale, heading, tick, intro] of [
    ['pl', 'Dla następnej rozmowy: co zostało otwarte', 'Agent przeczyta to na początku następnej rozmowy', '## Na czym stanęła poprzednia rozmowa ('],
    ['en', 'For the next conversation: what is still open', 'The agent will read this at the start of the next conversation', '## Where the previous conversation stopped ('],
] as const) test.serial(`archiwizacja -> okno -> nowa rozmowa dostaje przekazanie raz, po restarcie już nie (${locale})`, async t => {
    const f = await fixture(t, locale);
    let app = await f.start();
    t.is(count(await app.send('Przejrzyjmy ofertę'), intro), 0);
    let shown: string[] = [];
    await app.newConversation('archive', el => {
        const all = descendants(el);
        shown = [...all.map(node => node.textContent ?? ''), ...all.filter(node => node.tagName.toLowerCase() === 'textarea').map(node => (node as HTMLTextAreaElement).value)];
    });
    for (const text of [heading, tick, TEXT]) t.true(shown.includes(text), `w oknie brakuje: ${text}`);

    const first = await app.send('Lecimy dalej');
    t.is(first[0].role, 'system');
    t.true(first[0].content.includes(FENCED));
    t.regex(first[0].content, locale === 'pl' ? /poprzednia rozmowa \(\d{1,2} \p{L}+ 20\d\d/u : /conversation stopped \(\p{L}+ \d{1,2}, 20\d\d/u);
    const second = await app.send('I jeszcze jedno');
    t.is(count(second, intro), 1, 'trwająca rozmowa nie dostaje drugiego egzemplarza');
    t.deepEqual(second.slice(1).map(m => m.role), ['user', 'assistant', 'user'], 'przekazanie nie jest wypowiedzią');
    const forSubs = JSON.stringify(app.view.rollingWindow.parentConversation.snapshot());
    t.true(forSubs.includes('Lecimy dalej'));
    t.false(forSubs.includes('cennik'), 'sub-agent z rozmową rodzica go nie widzi');
    const path = app.view.chatTabs[0].sessionPath!;
    await app.view.handleSaveSession();
    t.false(f.files.get(path)!.includes('cennik'), 'plik rozmowy go nie zawiera');

    app = await f.start();
    await app.view._restoreActiveSession();
    t.is(app.view.rollingWindow.messages.length, 4);
    t.is(count(await app.send('Po restarcie'), intro), 0);
});

test.serial('edycja w oknie trafia do agenta, a odznaczenie kasuje także poprzednie przekazanie', async t => {
    const f = await fixture(t);
    const app = await f.start();
    const field = (el: HTMLElement) => descendants(el).find(node => node.tagName.toLowerCase() === 'textarea') as HTMLTextAreaElement;
    await app.send('Pierwsza');
    await app.newConversation('archive', el => { const box = field(el); t.is(box.maxLength, 1005); box.value = 'Zacznij od faktury'; box.dispatchEvent(new Event('input')); });
    t.true((await app.send('Druga'))[0].content.includes('\nZacznij od faktury\n'));
    await app.newConversation('archive', el => {
        const box = descendants(el).find(node => (node as HTMLInputElement).type === 'checkbox') as HTMLInputElement;
        box.checked = false;
        box.dispatchEvent(new Event('change'));
    });
    t.is(count(await app.send('Trzecia'), 'previous_conversation'), 0);
});

test.serial('każda nowa rozmowa dostaje przekazanie aż do następnej archiwizacji', async t => {
    const f = await fixture(t);
    const app = await f.start();
    await app.send('Pierwsza');
    await app.newConversation('archive');
    t.is(count(await app.send('Druga'), FENCED), 1);
    await app.view._startFreshSession();
    t.is(count(await app.send('Trzecia, druga nie była archiwizowana'), FENCED), 1);
    f.state.reply = { new_notes: [], handoff: [] };
    await app.newConversation('archive');
    t.is(count(await app.send('Czwarta'), 'previous_conversation'), 0);
});

test.serial('"Wyrzuć" nie tworzy przekazania i nie kasuje poprzedniego', async t => {
    const f = await fixture(t);
    const app = await f.start();
    await app.send('Pierwsza');
    await app.newConversation('archive');
    await app.send('Ta poleci do kosza');
    f.state.reply = { new_notes: [], handoff: ['Z wyrzuconej'] };
    await app.newConversation('discard');
    const system = (await app.send('Trzecia'))[0].content;
    t.true(system.includes(FENCED));
    t.false(system.includes('Z wyrzuconej'));
});

test.serial('własny prompt zapisu bez pola handoff: okno bez sekcji, stare przekazanie znika', async t => {
    const f = await fixture(t, 'pl', { save_session_prompt: 'Zwróć JSON {"new_notes": []}' });
    const app = await f.start();
    await app.send('Pierwsza');
    await app.newConversation('archive');
    t.is(count(await app.send('Druga'), FENCED), 1);
    f.state.reply = { new_notes: [] };
    let texts: string[] = [];
    await app.newConversation('archive', el => { texts = descendants(el).map(node => node.textContent ?? ''); });
    t.true(texts.includes('Nowe notatki w pamięci'));
    t.false(texts.includes('Dla następnej rozmowy: co zostało otwarte'));
    t.is(count(await app.send('Trzecia'), 'previous_conversation'), 0);
});

test.serial('konsolidacja kończy rozmowę: następna w tej zakładce dostaje przekazanie raz', async t => {
    const f = await fixture(t);
    const app = await f.start();
    await app.send('Pierwsza');
    await app.archive(app.view.consolidateSession());
    t.is((await app.memories.get('Mira')!.getSessionHandoff())?.text, TEXT);
    t.deepEqual(app.view.rollingWindow.messages, []);
    t.is(count(await app.send('Następna'), FENCED), 1);
    t.is(count(await app.send('Piszę dalej'), FENCED), 1);
});

test.serial('ponowienie jedynej odpowiedzi nie zmienia decyzji okna: przekazanie nie znika ani się nie zmienia', async t => {
    const f = await fixture(t);
    const app = await f.start();
    const regenerate = async () => { await app.view.regenerateLastResponse(); return f.payloads.at(-1)!; };
    await app.send('Pierwsza');
    await app.memories.get('Mira')!.stateManager.markArchived('inna.md', 'Z innej zakładki');
    const own = await regenerate();
    t.deepEqual(own.slice(1).map(m => m.role), ['user']);
    t.is(count(own, 'previous_conversation'), 0, 'rozmowa bez przekazania nie dostaje go po ponowieniu');

    await app.newConversation('archive');
    t.is(count(await app.send('Druga'), FENCED), 1);
    await app.memories.get('Mira')!.stateManager.markArchived('inna.md', 'Z innej zakładki');
    const again = await regenerate();
    t.deepEqual(again.slice(1).map(m => m.role), ['user']);
    t.is(count(again, FENCED), 1, 'prompt trwającej rozmowy się nie zmienia');
});

test.serial('ponowienie po restarcie: przywrócona rozmowa z jednym pytaniem nie dostaje przekazania', async t => {
    const f = await fixture(t);
    let app = await f.start();
    await app.send('Pierwsza');
    await app.newConversation('archive');
    await app.send('Druga');
    app = await f.start();
    await app.view._restoreActiveSession();
    t.deepEqual(app.view.rollingWindow.messages.map(m => m.role), ['user', 'assistant']);
    await app.view.regenerateLastResponse();
    const sent = f.payloads.at(-1)!;
    t.deepEqual(sent.slice(1).map(m => m.role), ['user']);
    t.is(count(sent, 'previous_conversation'), 0);
});

test.serial('drugi agent nie widzi cudzego przekazania', async t => {
    const f = await fixture(t);
    const app = await f.start();
    await app.send('Pierwsza');
    await app.newConversation('archive');
    app.manager.activeAgent = app.manager.agents.get('Borys')!;
    app.view.chatTabs[0].agentName = 'Borys';
    const system = (await app.send('Hej Borys'))[0].content;
    t.true(system.includes('Borys'));
    t.is(count([{ role: 'system', content: system }], 'previous_conversation'), 0);
});

for (const [name, agent, pkm] of [
    ['agent bez pamięci', { default_permissions: { memory: false } }, {}],
    ['pamięć w prompcie wyłączona w Ustawieniach', {}, { injectMemoryToPrompt: false }],
    ['wyłączona sekcja pamięci', {}, { disabledPromptSections: ['memory'] }],
    ['sekcja pamięci wyłączona u agenta', { prompt_overrides: { disabledSections: ['memory'] } }, {}],
] as const) test.serial(`${name}: agent przekazania nie dostaje, okno go nie pokazuje i nic się nie zapisuje`, async t => {
    const f = await fixture(t, 'pl', agent, pkm);
    const app = await f.start();
    const memory = app.memories.get('Mira')!;
    await memory.stateManager.markArchived('dawna.md', 'Z czasów włączonej pamięci');
    t.is(count(await app.send('Pierwsza'), 'previous_conversation'), 0);
    let texts: string[] = [];
    await app.newConversation('archive', el => { texts = descendants(el).map(node => node.textContent ?? ''); });
    t.true(texts.includes('Nowe notatki w pamięci'));
    t.false(texts.includes('Dla następnej rozmowy: co zostało otwarte'));
    t.false('handoff' in await memory.stateManager.read());
    t.is(count(await app.send('Druga'), 'previous_conversation'), 0);
});
