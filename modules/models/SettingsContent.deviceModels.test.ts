import test from 'ava';
import { Notice, Setting } from 'obsidian';
import { renderModelsSection } from './SettingsContent.js';
import type { ModelsSectionCtx } from './SettingsContent.js';
import { getLocale, setLocale } from '../../core/i18n/index.js';

test.serial('pole modelu Gemini podpowiada aktywny model embeddingu', async t => {
    let placeholder = '';
    const locale = getLocale(); setLocale('en'); t.teardown(() => setLocale(locale));
    class TestSetting extends Setting {
        private title = '';
        override setName(value: string) { this.title = value; return this; }
        override addSlider() { return this; }
        override addText(callback: Parameters<Setting['addText']>[0]) {
            if (this.title !== 'Embedding model') return this;
            const text = { inputEl: { addClass() {} }, setPlaceholder(value: string) { placeholder = value; return text; },
                setValue() { return text; }, onChange() { return text; } };
            callback(text as never);
            return this;
        }
    }
    const pkm = { modelLibrary: { main: [], minion: [] }, embedding: { provider: 'gemini' } };
    const env = { settings: { pkmAssistant: pkm } };
    const ctx = { pkm, env, chat: {}, availablePlatforms: [], Setting: TestSetting, Notice,
        icons: { robot: () => '', thermometer: () => '' }, owner: { _getEmbedModelKey: () => undefined }, save: () => {} } as unknown as ModelsSectionCtx;
    await renderModelsSection(createDiv(), ctx);
    t.is(placeholder, 'gemini-embedding-001');
});

test.serial('zmiana temperatury odświeża model czatu', async t => {
    let change: ((value: number) => unknown) | undefined;
    class TestSetting extends Setting {
        override addSlider(callback: Parameters<Setting['addSlider']>[0]) {
            const slider = {
                setLimits() { return slider; }, setValue() { return slider; },
                onChange(handler: (value: number) => unknown) { change = handler; return slider; },
            };
            callback(slider as never);
            return this;
        }
    }
    const pkm = { modelLibrary: { main: [], minion: [] } };
    const env = { settings: { pkmAssistant: pkm }, chatModel: { modelId: 'stary' } as unknown };
    const chat = { temperature: 0.7 };
    const ctx = { pkm, env, chat, availablePlatforms: [], Setting: TestSetting, Notice,
        icons: { robot: () => '', thermometer: () => '' },
        owner: { _getEmbedModelKey: () => undefined }, save: () => {} } as unknown as ModelsSectionCtx;
    await renderModelsSection(createDiv(), ctx);
    await change!(0.2);
    t.is(chat.temperature, 0.2);
    t.is(env.chatModel, null);
});

test.serial('device model toggle saves both choices and clears the runtime model', async t => {
    const locale = getLocale(); setLocale('en'); t.teardown(() => setLocale(locale));
    let change: ((value: boolean) => unknown) | undefined;
    let initial: boolean | undefined;
    let title = '';
    class TestSetting extends Setting {
        // The stock harness slider lacks setLimits; this fixture exercises only the toggle.
        override addSlider() { return this; }
        override setName(value: string) { title = value; return this; }
        override addToggle(callback: Parameters<Setting['addToggle']>[0]) {
            if (title !== 'Use this device’s models') return this;
            const toggle = {
                setValue(value: boolean) { initial = value; return toggle; },
                onChange(handler: (value: boolean) => unknown) { change = handler; return toggle; },
            };
            callback(toggle as never);
            return this;
        }
    }
    const saved: string[] = [];
    const pkm = { useDeviceModels: false, modelLibrary: { main: [], minion: [] } };
    const env = { settings: { pkmAssistant: pkm }, chatModel: { modelId: 'old-agent-model' } as unknown };
    const ctx = { pkm, env, chat: {}, availablePlatforms: [], Setting: TestSetting, Notice,
        icons: { robot: () => '', thermometer: () => '' },
        owner: { _getEmbedModelKey: () => undefined },
        save: () => { saved.push(JSON.stringify({ useDeviceModels: pkm.useDeviceModels })); },
    } as unknown as ModelsSectionCtx;
    await renderModelsSection(createDiv(), ctx);
    t.is(initial, false);
    t.is(typeof change, 'function');
    await change!(true);
    t.is(pkm.useDeviceModels, true);
    t.is(env.chatModel, null);
    await change!(false);
    t.deepEqual(saved, ['{"useDeviceModels":true}', '{"useDeviceModels":false}']);
});

test.serial('modele ChatGPT z drugiego urządzenia zostają na liście i mówią, czemu tu nie działają', async t => {
    const locale = getLocale(); setLocale('pl'); t.teardown(() => setLocale(locale));
    const descriptions = async (state: string) => {
        const seen: string[] = [];
        class TestSetting extends Setting {
            override addSlider() { return this; }
            override setDesc(value: string) { if (/^Domyślny|^Niedostępny|^$/.test(value)) seen.push(value); return this; }
        }
        const main = [{ platform: 'chatgpt', model: 'sol', isDefault: true }, { platform: 'chatgpt', model: 'luna' }, { platform: 'openai', model: 'gpt-4o' }];
        const pkm = { modelLibrary: { main, minion: [] } };
        const plugin = { env: { settings: { pkmAssistant: pkm }, config: { chat: { providers: { chatgpt: {}, openai: {} }, accounts: { chatgpt: { state: () => state } } } } } };
        const ctx = { pkm, plugin, env: { settings: { pkmAssistant: pkm } }, chat: {}, availablePlatforms: [], Setting: TestSetting, Notice,
            icons: { robot: () => '', thermometer: () => '', dotGreen: () => '', dotGray: () => '' },
            owner: { _getEmbedModelKey: () => undefined, get_platform_name: (id: string) => id }, save: () => {} } as unknown as ModelsSectionCtx;
        await renderModelsSection(createDiv(), ctx);
        t.is(pkm.modelLibrary.main.length, 3);
        return seen;
    };
    const why = 'Niedostępny na tym urządzeniu. Brak logowania do ChatGPT. Zaloguj się w Ustawieniach, w sekcji Połączenie z AI.';
    t.deepEqual(await descriptions('signed_out'), [`Domyślny. ${why}`, why, '']);
    t.deepEqual(await descriptions('available'), ['Domyślny', '', '']);
});
