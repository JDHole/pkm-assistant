/**
 * `get_chat_model` NIE MA własnej drabinki - deleguje do `createModelForRole`.
 *
 * Ten mixin nie może trzymać DRUGĄ KOPIĘ pięciostopniowej drabinki: własne defaulty modeli
 * (`ollama: 'llama3.2'`), brak `lm_studio` i `xai`, ręczna budowa instancji z mapy DI. Taka kopia
 * rozjeżdżałaby się z `modelResolver` przy każdej zmianie tam.
 *
 * Strażnik chodzi PO ŹRÓDLE, bo `chat_model.ts` importuje `obsidian` - AVA go nie zaimportuje
 * (ten sam wzór co `chatModelSkipCache.test.ts` i `oczkoAccessGate.test.ts`).
 */
import test from 'ava';
import { readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { get_chat_model } from './chat_model.js';
import { CHAT_PROVIDERS, clearModelCache } from '../../models/index.js';
import type { ChatModel } from '../../models/index.js';
import type { HttpRequestSpec } from '../../../core/index.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'chat_model.ts');

test('get_chat_model deleguje do createModelForRole i nie ma własnej drabinki', async t => {
    const src = await readFile(SRC, 'utf8');

    t.true(
        src.includes("createModelForRole(this.plugin, 'main', activeAgent, null, skipCache)"),
        'jedyna droga do modelu to fabryka per rola, z pełną piątką argumentów',
    );

    // Druga kopia drabinki zostawiała po sobie DOKŁADNIE te ślady:
    t.false(/['"`]llama3\.2['"`]/.test(src), 'własny default modelu Ollamy = druga drabinka wróciła');
    t.false(src.includes('get_default_model'), 'lokalna tablica defaultów modeli nie może wrócić');
    t.false(
        /settings\[`\$\{p\}_api_key`\]|settings\.\w+_api_key/.test(src),
        'własne wykrywanie platformy czatu po kluczach należy do resolvera (klucze STT/obrazów to inny slice)',
    );
    t.false(src.includes('config?.modules'), 'ręczna budowa instancji z mapy DI zniknęła razem z mapą');

    // Slot runtime'u zostaje — na nim stoją Stop (chat_streaming) i fallback delegacji.
    t.true(src.includes('this.env.chatModel = model'), 'wynik nadal ląduje we wspólnym slocie runtime');
});

/**
 * Mikrofon (STT) nie może czytać klucze z płaskich pól `chat.groq_api_key` /
 * `openai_api_key` / `gemini_api_key` - te pola nie są zasilane, bo migrator ustawień
 * przenosi klucze do puli `chat.apiKeys.<platforma>`. Czytanie z płaskiego pola więc zawsze
 * trafia na puste i Groq Whisper melduje „brak klucza API" mimo wpisanego klucza. STT ma
 * czytać z TEJ SAMEJ puli co modelResolver i GenerateImageTool.
 */
test('STT: klucze czatu z puli chat.apiKeys, nie z płaskich pól sprzed migracji', async t => {
    const src = await readFile(SRC, 'utf8');

    t.true(src.includes('pkmAssistant?.chat?.apiKeys'), 'klucze STT biorą się z puli chat.apiKeys');
    for (const platform of ['openai', 'groq', 'gemini']) {
        t.true(src.includes(`${platform}: chatKeys.${platform}`), `${platform}: klucz z puli apiKeys`);
        t.false(new RegExp('[.]' + platform + '_api_key').test(src), `.${platform}_api_key = odczyt martwego kształtu sprzed migracji`);
    }
    // Klucze STT-only (Deepgram, AssemblyAI) mają własny slice `pkmAssistant.stt` — bez zmian.
    t.true(src.includes('sttSettings.deepgram_api_key'));
    t.true(src.includes('sttSettings.assemblyai_api_key'));
});

test.serial('get_chat_model: po zmianie samego klucza, potem samego hosta zwraca nową instancję z nową wartością; bez zmian tę samą', async t => {
    clearModelCache();
    t.teardown(() => clearModelCache());
    const requests: HttpRequestSpec[] = [];
    const env = {
        settings: {
            pkmAssistant: {
                modelLibrary: { main: [{ platform: 'openai', model: 'gpt-4o', isDefault: true }] },
                chat: {
                    apiKeys: { openai: 'key-1' },
                    hosts: { openai: 'https://host-1.example/v1/chat/completions' },
                },
            },
        },
        config: {
            chat: {
                providers: CHAT_PROVIDERS,
                http: {
                    async send(spec: HttpRequestSpec) {
                        requests.push(spec);
                        return {
                            status: 200,
                            headers: {},
                            text: '{"choices":[{"index":0,"message":{"role":"assistant","content":"ok"}}]}',
                            json: () => ({ choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }] }),
                        };
                    },
                },
                transport: {
                    async open() { return { status: 200, headers: {}, body: '' }; },
                },
            },
        },
        chatModel: null as ChatModel | null,
    };
    const view = {
        env,
        plugin: { env, agentManager: { getActiveAgent: () => null } },
    };

    const m1 = get_chat_model.call(view as never);
    t.truthy(m1);
    t.is(get_chat_model.call(view as never), m1, 'bez zmian ustawień zwraca tę samą instancję');

    // Zmiana samego klucza API
    env.settings.pkmAssistant.chat.apiKeys.openai = 'key-2';
    const m2 = get_chat_model.call(view as never);
    t.truthy(m2);
    t.not(m2, m1, 'po zmianie samego klucza musi powstać nowa instancja');
    t.is(get_chat_model.call(view as never), m2, 'kolejne pobranie bez zmian zwraca tę samą nową instancję');

    // Zmiana samego hosta
    env.settings.pkmAssistant.chat.hosts.openai = 'https://host-2.example/v1/chat/completions';
    const m3 = get_chat_model.call(view as never);
    t.truthy(m3);
    t.not(m3, m2, 'po zmianie samego hosta musi powstać nowa instancja');

    // Trwająca tura zachowuje swoją referencję (m1 nadal strzela ze starymi danymi, m2/m3 z nowymi)
    await m1!.complete({ messages: [{ role: 'user', content: 'a' }] });
    await m2!.complete({ messages: [{ role: 'user', content: 'b' }] });
    await m3!.complete({ messages: [{ role: 'user', content: 'c' }] });
    t.is(requests[0].headers.Authorization, 'Bearer key-1');
    t.is(requests[0].url, 'https://host-1.example/v1/chat/completions');
    t.is(requests[1].headers.Authorization, 'Bearer key-2');
    t.is(requests[1].url, 'https://host-1.example/v1/chat/completions');
    t.is(requests[2].headers.Authorization, 'Bearer key-2');
    t.is(requests[2].url, 'https://host-2.example/v1/chat/completions');
});
