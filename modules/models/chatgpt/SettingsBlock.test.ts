/** Blok konta ChatGPT w Ustawieniach: to, co widzi i klika użytkownik, na atrapie serwera OpenAI. */
import test from 'ava';
import { getLocale, setLocale } from '../../../core/i18n/index.js';
import { CHAT_PROVIDERS } from '../registry.js';
import { renderChatGptAccount } from './SettingsBlock.js';
import { settled, world } from './testUtils/fakeOpenAi.js';
import type { World } from './testUtils/fakeOpenAi.js';
import type { ModelsSectionCtx } from '../SettingsContent.js';
import type { ModelLibraryEntry } from '../contracts.js';

interface Row { name: string; desc: string; value?: string; buttons: Map<string, () => unknown>; options: string[]; pick?: (value: string) => void; type?: (value: string) => void }

function screen(w: World, library: Record<string, ModelLibraryEntry[]> = {}, apiKeys: Record<string, string> = {}) {
    const rows: Row[] = [];
    const paragraphs: string[] = [];
    const notices: string[] = [];
    let saves = 0;
    class Setting {
        row: Row = { name: '', desc: '', buttons: new Map(), options: [] };
        constructor() { rows.push(this.row); }
        setName(value: string) { this.row.name = value; return this; }
        setDesc(value: string) { this.row.desc = value; return this; }
        setHeading() { return this; }
        addButton(build: (button: unknown) => void) {
            let label = '';
            const button = { setButtonText: (value: string) => { label = value; return button; }, setCta: () => button, setDisabled: () => button, onClick: (run: () => unknown) => { this.row.buttons.set(label, run); return button; } };
            build(button);
            return this;
        }
        addExtraButton(build: (button: unknown) => void) {
            let label = '';
            const button = { setIcon: () => button, setTooltip: (value: string) => { label = value; return button; }, onClick: (run: () => unknown) => { this.row.buttons.set(label, run); return button; } };
            build(button);
            return this;
        }
        addText(build: (text: unknown) => void) {
            const text = { inputEl: { addClass() {} }, setPlaceholder: () => text, setValue: (value: string) => { this.row.value = value; return text; }, onChange: (run: (value: string) => void) => { this.row.type = run; return text; } };
            build(text);
            return this;
        }
        addDropdown(build: (dropdown: unknown) => void) {
            const dropdown = { addOption: (value: string, label: string) => { this.row.options.push(`${value}=${label}`); return dropdown; }, setValue: () => dropdown, onChange: (run: (value: string) => void) => { this.row.pick = run; return dropdown; } };
            build(dropdown);
            return this;
        }
    }
    class Notice { constructor(text: string) { notices.push(text); } }
    const box = { isConnected: true, empty() { rows.length = 0; paragraphs.length = 0; }, createEl: (_tag: string, options: { text: string }) => { paragraphs.push(options.text); } };
    const pkm = { modelLibrary: library, chat: { apiKeys } };
    const env = { settings: { pkmAssistant: pkm }, chatModel: 'stary' as unknown, config: { chat: { providers: CHAT_PROVIDERS, accounts: { chatgpt: w.account } } } };
    renderChatGptAccount({ createDiv: () => box } as unknown as HTMLElement, {
        chat: pkm.chat, pkm, env, plugin: { env }, Setting, Notice, availablePlatforms: [], icons: {},
        owner: { _syncLegacyModelKeys() {}, display() {} }, save: () => { saves++; },
    } as unknown as ModelsSectionCtx);
    return {
        box, pkm, env, notices, paragraphs, rows,
        get saves() { return saves; },
        account: () => rows[1],
        models: () => rows[2],
        async click(row: Row, label: string) { row.buttons.get(label)!(); await settled(w.account); },
    };
}

test.beforeEach(t => { const locale = getLocale(); setLocale('en'); t.teardown(() => setLocale(locale)); });

test.serial('telefon od zera: przycisk, wklejenie adresu, konto, modele i pierwszy model w bibliotece', async t => {
    const w = world({ listen: false });
    const ui = screen(w);
    t.deepEqual([...ui.account().buttons.keys()], ['Continue with ChatGPT']);
    await ui.click(ui.account(), 'Continue with ChatGPT');
    t.true(ui.account().desc.startsWith('After you sign in, the browser will say'));
    ui.account().type!('śmieci');
    await ui.click(ui.account(), 'Finish signing in');
    t.deepEqual(ui.paragraphs, ['This is not the address from the end of the sign-in. Copy the address of the page that did not open.']);
    ui.account().type!(w.openai.approve(w.opened[0]));
    await ui.click(ui.account(), 'Finish signing in');
    t.is(ui.account().desc, 'Signed in: ja@example.com. The plugin may use your ChatGPT plan.');
    t.deepEqual(ui.models().options, ['model-b=Model B', 'model-a=Model A']);
    t.deepEqual(ui.pkm.modelLibrary, { main: [{ platform: 'chatgpt', model: 'model-b', isDefault: true }] });
    t.is(ui.env.chatModel, null);

    ui.models().pick!('model-a');
    await ui.click(ui.models(), 'Add for sub-agents');
    t.deepEqual(ui.pkm.modelLibrary.minion, [{ platform: 'chatgpt', model: 'model-a', isDefault: true }]);
    t.is(ui.saves, 2);
    await ui.click(ui.models(), 'Add for sub-agents');
    t.is(ui.saves, 2);
    t.is(ui.notices.at(-1), 'This model is already on the list');

    await ui.click(ui.account(), 'Sign out');
    t.deepEqual([...ui.account().buttons.keys()], ['Continue with ChatGPT', 'Use a different account']);
    t.is(ui.rows.length, 2, 'bez konta nie ma listy modeli');
});

test.serial('kto ma działający model, temu logowanie niczego nie podmienia; anulowanie wraca do początku', async t => {
    const w = world();
    const library = { main: [{ platform: 'openai', model: 'gpt-4o', isDefault: true }] };
    const ui = screen(w, library, { openai: 'k' });
    await ui.click(ui.account(), 'Continue with ChatGPT');
    t.is(ui.account().desc, 'Finish signing in in your browser. This page will update on its own.');
    await ui.click(ui.account(), 'Cancel');
    t.deepEqual([...ui.account().buttons.keys()], ['Continue with ChatGPT']);
    await w.signIn();
    await settled(w.account);
    t.is(ui.models().options.length, 2);
    t.deepEqual(library.main, [{ platform: 'openai', model: 'gpt-4o', isDefault: true }]);
    t.is(ui.saves, 0);
});

test.serial('brak zgody na plan i niepotwierdzone wylogowanie są powiedziane wprost; odpięty ekran milczy', async t => {
    const w = world();
    w.openai.scope = 'openid email';
    const ui = screen(w);
    await w.signIn();
    t.true(ui.account().desc.includes('not allowed to use your ChatGPT plan yet'));
    t.deepEqual([...ui.account().buttons.keys()], ['Continue with ChatGPT', 'Sign out']);
    w.openai.onRevoke = () => ({ status: 400 });
    await ui.click(ui.account(), 'Sign out');
    t.true(ui.notices[0].startsWith('You are signed out on this device, but OpenAI did not confirm it.'));
    ui.box.isConnected = false;
    const before = [...ui.rows];
    await w.signIn();
    t.deepEqual(ui.rows, before);
});

test.serial('nowa próba zaczyna z pustym polem, a stara porażka znika po zalogowaniu', async t => {
    const w = world({ listen: false });
    const ui = screen(w);
    await ui.click(ui.account(), 'Continue with ChatGPT');
    ui.account().type!(w.openai.approve(w.opened[0], { state: 'obcy' }));
    await ui.click(ui.account(), 'Finish signing in');
    t.is(ui.paragraphs.length, 1);
    await ui.click(ui.account(), 'Cancel');
    await ui.click(ui.account(), 'Continue with ChatGPT');
    t.is(ui.account().value, '', 'adres z poprzedniej próby skleiłby się z nowym');
    w.openai.offline = true;
    ui.account().type!(w.openai.approve(w.opened[1]));
    await ui.click(ui.account(), 'Finish signing in');
    t.true(ui.paragraphs[0].includes('this sign-in is still valid'));
    t.true(ui.account().value!.includes('code='), 'przy ponowieniu tej samej próby adres zostaje');
    w.openai.offline = false;
    await ui.click(ui.account(), 'Finish signing in');
    t.deepEqual(ui.paragraphs, []);
    t.true(ui.account().desc.startsWith('Signed in'));
});

test.serial('otwarte Ustawienia same pobierają katalog, gdy go nie ma albo jest stary', async t => {
    const w = world();
    w.openai.onModels = () => ({ status: 503 });
    await w.signIn();
    await settled(w.account);
    t.is(w.openai.count('/v1/models'), 1);
    w.openai.onModels = null;
    w.openai.now += 60_000;
    const ui = screen(w);
    t.is(ui.models().desc, 'Loading the model list...');
    await settled(w.account);
    t.deepEqual(ui.models().options, ['model-b=Model B', 'model-a=Model A']);
    screen(w);
    await settled(w.account);
    t.is(w.openai.count('/v1/models'), 2, 'świeżego katalogu nie pobieramy drugi raz');
    w.openai.now += 25 * 3600_000;
    screen(w);
    await settled(w.account);
    t.is(w.openai.count('/v1/models'), 3);
});
