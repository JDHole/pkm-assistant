/** Pola „Max tokenów odpowiedzi" w Ustawieniach pokazują limit, który naprawdę idzie do dostawcy. */
import test from 'ava';
import { Notice, Setting } from 'obsidian';
import { renderModelsSection } from './SettingsContent.js';
import type { ModelsSectionCtx } from './SettingsContent.js';
import { getLocale, setLocale } from '../../core/i18n/index.js';

type Field = { value: string; placeholder: string; desc: string; type(value: string): Promise<void> };

const GLOBAL = 'Max tokenów odpowiedzi';
const providerField = (label: string) => `${GLOBAL}: ${label}`;
const PROVIDERS = ['Anthropic', 'OpenAI', 'xAI', 'Ollama', 'Google Gemini'];

async function renderLimits(chat: { maxTokens?: number }, maxTokens?: Record<string, number>) {
    const fields: Record<string, Field> = {};
    let saves = 0;
    class TestSetting extends Setting {
        private title = '';
        private desc = '';
        override setName(value: string) { this.title = value; return this; }
        override setDesc(value: string) { this.desc = value; return this; }
        override addSlider() { return this; }
        override addText(callback: Parameters<Setting['addText']>[0]) {
            const field: Field = { value: '', placeholder: '', desc: this.desc, type: async () => {} };
            const text = {
                inputEl: { addClass() {} },
                setPlaceholder(value: string) { field.placeholder = value; return text; },
                setValue(value: string) { field.value = value; return text; },
                onChange(handler: (value: string) => unknown) {
                    field.type = async value => { field.value = value; await handler(value); };
                    return text;
                },
            };
            callback(text as never);
            fields[this.title] = field;
            return this;
        }
    }
    const pkm: { chat: typeof chat; modelLibrary: object; maxTokens?: Record<string, number> } = { chat, modelLibrary: { main: [], minion: [] }, maxTokens };
    const env = { settings: { pkmAssistant: pkm }, chatModel: null };
    await renderModelsSection(createDiv(), { pkm, env, chat, availablePlatforms: [], Setting: TestSetting, Notice,
        icons: { robot: () => '' }, owner: { _getEmbedModelKey: () => undefined }, save: () => { saves++; } } as unknown as ModelsSectionCtx);
    return { fields, pkm, saves: () => saves, shown: () => Object.fromEntries(PROVIDERS.map(label => [label, fields[providerField(label)].value])) };
}

test.beforeEach(t => { const locale = getLocale(); setLocale('pl'); t.teardown(() => setLocale(locale)); });

test.serial('fabryczne 4096: pole ogólne jest puste z podpowiedzią, a pola dostawców pokazują ich limity', async t => {
    const { fields, shown, pkm, saves } = await renderLimits({ maxTokens: 4096 });
    t.is(fields[GLOBAL].value, '');
    t.is(fields[GLOBAL].placeholder, 'limit modelu');
    t.regex(fields[GLOBAL].desc, /Puste pole/);
    t.deepEqual(shown(), { Anthropic: '16384', OpenAI: '16384', xAI: '8192', Ollama: '4096', 'Google Gemini': '16384' });
    t.is(pkm.chat.maxTokens, 4096, 'samo otwarcie Ustawień niczego nie przepisuje');
    t.is(saves(), 0);
});

test.serial('limit ogólny widać w polach dostawców bez własnej liczby, od razu po wpisaniu', async t => {
    const { fields, shown, pkm } = await renderLimits({ maxTokens: 4096 }, { openai: 1000 });
    await fields[GLOBAL].type('9000');
    t.is(pkm.chat.maxTokens, 9000);
    t.deepEqual(shown(), { Anthropic: '9000', OpenAI: '1000', xAI: '9000', Ollama: '9000', 'Google Gemini': '9000' });

    await fields[GLOBAL].type('');
    t.is(pkm.chat.maxTokens, 4096);
    t.deepEqual(shown(), { Anthropic: '16384', OpenAI: '1000', xAI: '8192', Ollama: '4096', 'Google Gemini': '16384' });
});

test.serial('wyczyszczone pole dostawcy wraca do limitu ogólnego zamiast zapisać stałą liczbę', async t => {
    const { fields, pkm } = await renderLimits({ maxTokens: 9000 }, { anthropic: 2000 });
    const field = fields[providerField('Anthropic')];
    t.is(field.value, '2000');
    await field.type('');
    t.deepEqual(pkm.maxTokens, {});
    t.is(field.placeholder, '9000');

    await field.type('4096');
    t.deepEqual(pkm.maxTokens, { anthropic: 4096 }, 'u dostawcy 4096 jest zwykłą liczbą');
});

test.serial('liczba ze spacją w tysiącach to nadal ta liczba, a nie jej początek', async t => {
    const { fields, pkm } = await renderLimits({ maxTokens: 4096 });
    for (const typed of ['16 384', '16\u00a0384', '16\u202f384', ' 16384 ']) {
        await fields[GLOBAL].type(typed);
        t.is(pkm.chat.maxTokens, 16384, JSON.stringify(typed));
        pkm.chat.maxTokens = 4096;
        await fields[providerField('OpenAI')].type(typed);
        t.deepEqual(pkm.maxTokens, { openai: 16384 }, JSON.stringify(typed));
        delete pkm.maxTokens!.openai;
    }
});

test.serial('wpis, który nie jest liczbą, niczego nie zmienia i nie zapisuje', async t => {
    const { fields, pkm, saves } = await renderLimits({ maxTokens: 9000 }, { openai: 2000 });
    for (const typed of ['dużo', '12abc', '16.384', '-5']) {
        await fields[GLOBAL].type(typed);
        await fields[providerField('OpenAI')].type(typed);
        t.deepEqual([pkm.chat.maxTokens, pkm.maxTokens], [9000, { openai: 2000 }], typed);
    }
    t.is(saves(), 0);
});

test.serial('liczba ogólna zapisana przez użytkownika zostaje w polu', async t => {
    const { fields } = await renderLimits({ maxTokens: 3000 });
    t.is(fields[GLOBAL].value, '3000');
});
