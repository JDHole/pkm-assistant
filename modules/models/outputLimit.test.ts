/**
 * Limit odpowiedzi od ustawień użytkownika do ciała żądania: prawdziwy resolver, prawdziwy model
 * i prawdziwi dostawcy, podstawiona jest tylko sieć.
 */
import test from 'ava';
import { clearModelCache, createModelForRole } from './modelResolver.js';
import { CHAT_PROVIDERS } from './registry.js';
import type { HttpRequestSpec, ProviderId, ResolverPluginLike } from './contracts.js';
import { defaultSettings } from '../../config/defaultSettings.js';

const MODELS = {
    anthropic: 'claude-opus-5', openai: 'gpt-4o', gemini: 'gemini-3.8-flash', xai: 'grok-4.7', ollama: 'qwen3:8b',
    groq: 'openai/gpt-oss-120b', open_router: 'anthropic/claude-opus-5', deepseek: 'deepseek-flash', lm_studio: 'claude-opus-5',
} satisfies Partial<Record<ProviderId, string>>;
type Platform = keyof typeof MODELS;

/** Limit w ciele żądania, pod nazwą, której używa dostawca; `null` = pola nie ma. */
async function sentLimits(settings: { global?: number; perProvider?: Record<string, number> }): Promise<Record<Platform, number | null>> {
    const limits = {} as Record<Platform, number | null>;
    for (const [platform, model] of Object.entries(MODELS) as Array<[Platform, string]>) {
        clearModelCache();
        let body: Record<string, unknown> = {};
        const capture = (spec: HttpRequestSpec) => { body = JSON.parse(spec.body!) as Record<string, unknown>; };
        const factory = defaultSettings().pkmAssistant!;
        const plugin = { env: {
            settings: { pkmAssistant: { ...factory,
                chat: { ...factory.chat, apiKeys: { [platform]: 'key' }, ...(settings.global === undefined ? {} : { maxTokens: settings.global }) },
                maxTokens: settings.perProvider ?? {}, modelLibrary: { main: [{ platform, model, isDefault: true }] } } },
            config: { chat: { providers: CHAT_PROVIDERS,
                transport: { open: async (spec: HttpRequestSpec) => { capture(spec); return { status: 500, headers: {}, body: '' }; } },
                http: { send: async (spec: HttpRequestSpec) => { capture(spec); return { status: 500, headers: {}, text: '', json: () => ({}) }; } } } },
        } } as unknown as ResolverPluginLike;
        await refused(createModelForRole(plugin, 'main')!.stream({ messages: [{ role: 'user', content: 'hej' }] }));
        const nested = (body.generationConfig as Record<string, unknown> | undefined)?.maxOutputTokens
            ?? (body.options as Record<string, unknown> | undefined)?.num_predict;
        limits[platform] = (body.max_tokens ?? body.max_output_tokens ?? nested ?? null) as number | null;
    }
    return limits;
}

async function refused(work: Promise<unknown>): Promise<void> {
    await work.then(() => { throw new Error('atrapa sieci miała odmówić'); }, () => undefined);
}

test.serial('fabryczne ustawienia: każdy dostawca dostaje swój limit, a serwer z własnym limitem nie dostaje pola', async t => {
    t.deepEqual(await sentLimits({}), {
        anthropic: 16384, openai: 16384, gemini: 16384, xai: 8192, ollama: 4096, groq: 4096, open_router: 4096, deepseek: null, lm_studio: null,
    });
});

test.serial('4096 zapisane w ustawieniach ogólnych znaczy to samo co brak liczby', async t => {
    const { anthropic, lm_studio } = await sentLimits({ global: 4096 });
    t.deepEqual({ anthropic, lm_studio }, { anthropic: 16384, lm_studio: null });
});

for (const global of [2000, 8192]) {
    test.serial(`limit ogólny ${global} obowiązuje u każdego dostawcy`, async t => {
        t.deepEqual(new Set(Object.values(await sentLimits({ global }))), new Set([global]));
    });
}

test.serial('własna liczba dostawcy wygrywa z ogólną, także gdy wynosi 4096', async t => {
    const { anthropic, lm_studio, openai } = await sentLimits({ global: 8192, perProvider: { anthropic: 4096, lm_studio: 4096 } });
    t.deepEqual({ anthropic, lm_studio, openai }, { anthropic: 4096, lm_studio: 4096, openai: 8192 });
});
