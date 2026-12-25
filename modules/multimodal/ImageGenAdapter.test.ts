/**
 * Żądania i odpowiedzi adapterów obrazów: `requestUrl` podstawiony, sieci nie ma.
 */
import test from 'ava';
import { registerHooks } from 'node:module';
import { setLocale } from '../../core/i18n/index.js';

type Sent = { url: string; method?: string; headers?: Record<string, string>; body?: string };

const sent: Sent[] = [];
let reply: unknown = {};
(globalThis as Record<string, unknown>).__imageGenRequest = async (request: Sent) => {
    sent.push(request);
    return { json: reply };
};

const FAKE_OBSIDIAN = 'data:text/javascript,'
    + encodeURIComponent('export const requestUrl = (r) => globalThis.__imageGenRequest(r);');
registerHooks({
    resolve(specifier, context, next) {
        if (specifier === 'obsidian') return { url: FAKE_OBSIDIAN, shortCircuit: true };
        return next(specifier, context);
    },
});

const { generateImage } = await import('./ImageGenAdapter.js');
const keys = { openai: 'ok', gemini: 'gk', stability: 'sk' };

test.beforeEach(() => { sent.length = 0; reply = {}; });

test.serial('bez wybranego modelu OpenAI i Google nie dostają zapytania, a komunikat odsyła do Ustawień', async t => {
    for (const [locale, expected] of [
        ['pl', /wybierz model obrazów w Ustawieniach/],
        ['en', /choose an image model in Settings/],
    ] as const) {
        setLocale(locale);
        for (const platform of ['openai', 'gemini']) {
            await t.throwsAsync(generateImage(platform, keys, { prompt: 'kot' }), { message: expected }, `${locale} ${platform}`);
        }
    }
    t.deepEqual(sent, []);
});

test.serial('OpenAI: model GPT Image dostaje tylko znane sobie pola, a obraz jest odczytany', async t => {
    reply = { output_format: 'png', data: [{ b64_json: 'aW1n', revised_prompt: 'rudy kot' }] };

    const image = await generateImage('openai', keys, {
        prompt: 'kot', size: '1024x1792', style: 'vivid', model: 'gpt-image-2.6-flare',
    });

    t.is(sent[0]!.url, 'https://api.openai.com/v1/images/generations');
    t.deepEqual(JSON.parse(sent[0]!.body!), { model: 'gpt-image-2.6-flare', prompt: 'kot', size: '1024x1792', n: 1 });
    t.is(image.base64, 'aW1n');
    t.is(image.format, 'png');
    t.is(image.revised_prompt, 'rudy kot');
});

test.serial('Google: model Nano Banana idzie na Interactions API, klucz w nagłówku', async t => {
    reply = {
        status: 'completed',
        steps: [
            { type: 'thought' },
            { type: 'model_output', content: [{ type: 'text', text: 'oto' }, { type: 'image', data: 'aW1n', mime_type: 'image/jpeg' }] },
        ],
    };

    const image = await generateImage('gemini', keys, { prompt: 'kot', size: '1792x1024', model: 'gemini-nano-banana-3' });

    t.is(sent[0]!.url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
    t.is(sent[0]!.headers!['x-goog-api-key'], 'gk');
    t.deepEqual(JSON.parse(sent[0]!.body!), {
        model: 'gemini-nano-banana-3',
        input: [{ type: 'text', text: 'kot' }],
        response_format: { type: 'image', aspect_ratio: '16:9' },
        store: false,
    });
    t.deepEqual(image, { base64: 'aW1n', format: 'jpeg' });
});

test.serial('Google: odpowiedź bez obrazu daje czytelny błąd', async t => {
    setLocale('en');
    reply = { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'no' }] }] };
    await t.throwsAsync(
        generateImage('gemini', keys, { prompt: 'kot', model: 'gemini-nano-banana-3' }),
        { message: 'Google Gemini: no image data' },
    );
});

test.serial('Stability: usługa wycofana przez dostawcę, żadnego zapytania', async t => {
    setLocale('pl');
    await t.throwsAsync(generateImage('stability', keys, { prompt: 'kot' }), { message: /10\.12\.2026/ });
    t.deepEqual(sent, []);
});
