/** Karta ChatGPT i okno logowania: to, co widzi i klika użytkownik, na atrapie serwera OpenAI. */
import test, { type ExecutionContext } from 'ava';
import { register } from 'node:module';
import type { App, Modal as HostModal } from 'obsidian';
import { getLocale, setLocale } from '../../../core/i18n/index.js';
import type { PluginApi } from '../../../core/index.js';
import { CHAT_PROVIDERS } from '../../models/index.js';
import type { ModelLibraryEntry } from '../../models/index.js';
import { settled, world } from '../../models/chatgpt/testUtils/fakeOpenAi.js';
import type { World } from '../../models/chatgpt/testUtils/fakeOpenAi.js';
import { PageEl } from './testUtils/page.js';

const hostUrl = 'data:text/javascript,' + encodeURIComponent(`
export * from 'obsidian';
export { default } from 'obsidian';
import { Notice as BaseNotice, Modal as BaseModal } from 'obsidian';
export const notices = [], hooks = {};
export class Notice extends BaseNotice { constructor(message, timeout) { super(message, timeout); notices.push(message); } }
export class Modal extends BaseModal {
    constructor(app) { super(app); hooks.build(this); }
    open() { hooks.opened.push(this); this.onOpen(); }
    close() { hooks.opened = hooks.opened.filter(modal => modal !== this); this.onClose(); }
}`);
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
    if (specifier === 'obsidian' && context.parentURL !== ${JSON.stringify(hostUrl)}) return { url: ${JSON.stringify(hostUrl)}, shortCircuit: true };
    return next(specifier, context);
}
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));
const host = await import('obsidian') as unknown as { notices: string[]; hooks: { opened: HostModal[]; build(modal: HostModal): void } };
const { describeApiKeys, renderChatGptCard } = await import('./AccountCard.js');
const { ChatGptWelcomeModal } = await import('./SignInModal.js');
host.hooks.build = modal => { Object.assign(modal, { contentEl: new PageEl(), titleEl: new PageEl(), modalEl: new PageEl(), containerEl: new PageEl() }); };

function screen(t: ExecutionContext, w: World, library: Record<string, ModelLibraryEntry[]> = {}, apiKeys: Record<string, string> = {}) {
    const locale = getLocale();
    setLocale('pl');
    host.notices.length = 0;
    host.hooks.opened = [];
    t.teardown(() => setLocale(locale));
    const pkm = { modelLibrary: library, chat: { apiKeys } };
    const plugin = { env: { settings: { pkmAssistant: pkm }, config: { chat: { providers: CHAT_PROVIDERS, accounts: { chatgpt: w.account } } } } } as unknown as PluginApi;
    const page = new PageEl(), keys = new PageEl('p');
    let saves = 0;
    renderChatGptCard(page as unknown as HTMLElement, { app: {} as App, plugin, save: () => { saves++; } });
    describeApiKeys(keys as unknown as HTMLElement, plugin);
    return {
        page, keys, pkm, plugin, notices: host.notices,
        get saves() { return saves; },
        /** Okno na wierzchu. */
        get dialog() { return host.hooks.opened.at(-1)?.contentEl as unknown as PageEl | undefined; },
        get title() { return (host.hooks.opened.at(-1)?.titleEl as unknown as PageEl | undefined)?.text; },
        settle: () => settled(w.account),
    };
}

test.serial('telefon: dwa kroki, przeglądarka dopiero po pierwszym, każdy zły adres ma swoje zdanie', async t => {
    const w = world({ listen: false });
    const ui = screen(t, w);
    t.is(ui.keys.text, 'Druga droga: własne klucze, płacisz za użycie.');
    ui.page.click('Continue with ChatGPT');
    t.deepEqual(w.opened, []);
    t.true(ui.dialog!.words.includes('Po zgodzie przeglądarka pokaże stronę z błędem. To normalne, tak ma być.'));
    ui.dialog!.click('Otwórz logowanie ChatGPT');
    await ui.settle();
    t.is(w.opened.length, 1);

    const back = w.openai.approve(w.opened[0]);
    for (const [pasted, said] of [
        ['', 'Najpierw wklej tutaj adres z przeglądarki.'],
        ['https://chatgpt.com/', 'To nie jest ten adres. Potrzebny jest cały adres ze strony z błędem. Zaczyna się od http://127.0.0.1'],
        [back.slice(0, back.indexOf('&state=')), 'Adres jest ucięty. Skopiuj go w całości i wklej jeszcze raz.'],
    ]) {
        ui.dialog!.type(pasted);
        ui.dialog!.click('Gotowe');
        await ui.settle();
        t.is(ui.dialog!.querySelector('.pkm-chatgpt-error')!.text, said);
        t.is(ui.dialog!.all.find(el => el.tag === 'input')!.value, pasted, 'wklejony tekst zostaje do poprawienia');
    }
    ui.dialog!.type(back);
    ui.dialog!.click('Gotowe');
    await ui.settle();
    t.is(ui.dialog, undefined, 'po zalogowaniu okno zamyka się samo');
    t.true(ui.page.words.includes('Połączono na tym urządzeniu'));
    t.true(ui.page.words.includes('ja@example.com'));
    t.is(ui.keys.text, 'Dodatkowo do ChatGPT: dla innych modeli i rzeczy spoza abonamentu.');
});

test.serial('telefon: schowek wypełnia pole, a bez dostępu do schowka zostaje ręczne wklejenie', async t => {
    const w = world({ listen: false });
    const ui = screen(t, w);
    const { navigator } = window;
    t.teardown(() => { Object.defineProperty(window, 'navigator', { configurable: true, value: navigator }); });
    const clipboard = (readText: () => Promise<string>) => { Object.defineProperty(window, 'navigator', { configurable: true, value: { clipboard: { readText } } }); };
    ui.page.click('Continue with ChatGPT');
    clipboard(async () => { throw new Error('NotAllowedError'); });
    ui.dialog!.click('Wklej ze schowka');
    await ui.settle();
    t.deepEqual(ui.notices, ['Nie udało się wziąć adresu ze schowka. Przytrzymaj pole i wybierz "Wklej".']);
    clipboard(async () => ' http://127.0.0.1/auth/callback?code=x&state=y ');
    ui.dialog!.click('Wklej ze schowka');
    await ui.settle();
    t.is(ui.dialog!.all.find(el => el.tag === 'input')!.value, 'http://127.0.0.1/auth/callback?code=x&state=y');
});

test.serial('komputer: czeka na przeglądarkę, zamknięcie okna nie przerywa logowania, a Anuluj tak', async t => {
    const w = world();
    const ui = screen(t, w);
    ui.page.click('Continue with ChatGPT');
    await ui.settle();
    t.is(w.opened.length, 1);
    t.true(ui.dialog!.words.includes('Czekam na powrót z przeglądarki...'));
    host.hooks.opened[0].close();
    t.is(w.account.session.view().attempt, 'listener');
    ui.page.click('Dokończ logowanie');
    t.is(w.opened.length, 1, 'powrót do okna nie zaczyna od nowa');
    ui.dialog!.click('Nie wróciło samo? Wklej adres');
    t.true(ui.dialog!.buttons.includes('Wklej ze schowka'));
    ui.dialog!.click('Anuluj');
    t.is(ui.dialog, undefined);
    t.is(w.account.session.view().attempt, null);
    t.deepEqual(ui.page.buttons, ['Continue with ChatGPT']);

    ui.page.click('Continue with ChatGPT');
    await ui.settle();
    const query = new URL(w.opened[1]).searchParams;
    w.listener.callback!(new URLSearchParams({ error: 'access_denied', state: query.get('state')! }));
    await ui.settle();
    t.is(ui.dialog!.querySelector('.pkm-chatgpt-error')!.text, 'Logowanie zostało anulowane na stronie ChatGPT. Spróbuj jeszcze raz od początku.');
    t.deepEqual(ui.dialog!.buttons, ['Anuluj', 'Continue with ChatGPT']);
});

test.serial('zgoda bez planu: okno tłumaczy, karta zostaje pomarańczowa, a druga próba prosi o zgodę', async t => {
    const w = world();
    const ui = screen(t, w);
    w.openai.scope = 'openid email';
    ui.page.click('Continue with ChatGPT');
    await ui.settle();
    w.listener.callback!(new URL(w.openai.approve(w.opened[0])).searchParams);
    await ui.settle();
    t.is(ui.title, 'Nie ma zgody na używanie planu');
    t.true(ui.dialog!.words[0].startsWith('Zalogowano jako ja@example.com, ale'));
    ui.dialog!.click('Zostań przy kluczach API');
    t.is(ui.dialog, undefined);
    t.true(ui.page.words.includes('ChatGPT: plan wyłączony'));
    t.deepEqual(ui.page.buttons, ['Continue with ChatGPT', 'Wyloguj']);
    ui.page.click('Continue with ChatGPT');
    await ui.settle();
    t.is(new URL(w.opened[1]).searchParams.get('prompt'), 'consent');
});

test.serial('zalogowany: przełączniki, domyślny i model subagentów zapisują się w bibliotece', async t => {
    const w = world();
    const library = { main: [{ platform: 'openai', model: 'gpt-4o', isDefault: true }] } as Record<string, ModelLibraryEntry[]>;
    const ui = screen(t, w, library, { openai: 'k' });
    await w.signIn();
    await ui.settle();
    ui.page.click('Pokazuj w czacie: Model A');
    t.deepEqual(library.main, [{ platform: 'openai', model: 'gpt-4o', isDefault: true }, { platform: 'chatgpt', model: 'model-a', isDefault: false }]);
    ui.page.click('Ustaw jako domyślny');
    t.deepEqual(library.main.map(entry => [entry.model, entry.isDefault]), [['gpt-4o', false], ['model-a', true]]);
    t.is(ui.saves, 2);
    ui.page.click('Pokazuj w czacie: Model A');
    t.deepEqual(ui.notices, ['To model domyślny. Najpierw ustaw inny jako domyślny.']);
    t.is(library.main.length, 2);
    const select = ui.page.all.find(el => el.tag === 'select')!;
    t.deepEqual(select.children.map(option => option.text), ['Bez modelu z ChatGPT', 'Model B', 'Model A']);
    select.value = 'model-b';
    select.fire('change');
    t.deepEqual(ui.pkm.modelLibrary.minion, [{ platform: 'chatgpt', model: 'model-b', isDefault: true }]);
});

test.serial('wylogowanie pyta, mówi o braku potwierdzenia i nie pokazuje modeli; odpięta karta milczy', async t => {
    const w = world();
    const ui = screen(t, w);
    await w.signIn();
    await ui.settle();
    ui.page.click('Wyloguj');
    ui.dialog!.click('Anuluj');
    await ui.settle();
    t.is(w.account.state(), 'available');
    w.openai.onRevoke = () => ({ status: 400 });
    ui.page.click('Wyloguj');
    ui.dialog!.click('Wyloguj');
    await ui.settle();
    await new Promise(resolve => setTimeout(resolve, 5));
    t.is(w.account.state(), 'signed_out');
    t.true(ui.notices[0].startsWith('Wylogowano na tym urządzeniu, ale OpenAI tego nie potwierdziło.'));
    t.deepEqual(ui.page.buttons, ['Continue with ChatGPT', 'Użyj innego konta']);
    const card = ui.page.children[0];
    card.isConnected = false;
    const before = [...card.words];
    await w.signIn();
    t.deepEqual(card.words, before);
});

test.serial('otwarta karta sama pobiera katalog, gdy go nie ma albo jest stary', async t => {
    const w = world();
    w.openai.onModels = () => ({ status: 503 });
    await w.signIn();
    await settled(w.account);
    t.is(w.openai.count('/v1/models'), 1);
    w.openai.onModels = null;
    w.openai.now += 60_000;
    const ui = screen(t, w);
    t.true(ui.page.words.includes('Pobieram listę modeli...'));
    await ui.settle();
    t.true(ui.page.words.includes('Model B'));
    screen(t, w);
    await settled(w.account);
    t.is(w.openai.count('/v1/models'), 2, 'świeżego katalogu nie pobieramy drugi raz');
    w.openai.now += 25 * 3600_000;
    screen(t, w);
    await settled(w.account);
    t.is(w.openai.count('/v1/models'), 3);
});

test.serial('okno powitalne: Manage usage nie zamyka, Rozumiem zamyka', t => {
    screen(t, world());
    let opened = 0;
    new ChatGptWelcomeModal({} as App, () => { opened++; }).open();
    const dialog = host.hooks.opened[0].contentEl as unknown as PageEl;
    dialog.click('Manage usage');
    t.deepEqual([opened, host.hooks.opened.length], [1, 1]);
    dialog.click('Rozumiem');
    t.is(host.hooks.opened.length, 0);
});
