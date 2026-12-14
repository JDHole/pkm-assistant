import test from 'ava';
import { register } from 'node:module';
import { setLocale, t as tr } from '../core/i18n/index.js';
import type { IndexerNotice } from '../modules/embedding/index.js';

// Ten sam minimalny loader, którego używa `main.mobile.test.ts` do załadowania composition rootu.
register('data:text/javascript,' + encodeURIComponent(`
import { readFile } from 'node:fs/promises';
export async function resolve(specifier, context, next) {
    if (specifier.startsWith('@plugin/')) return next(new URL(specifier.slice(8), ${JSON.stringify(new URL('../', import.meta.url).href)}).href, context);
    return next(specifier, context);
}
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    if (url.endsWith('.md')) return { format: 'module', source: 'export default ' + JSON.stringify(await readFile(new URL(url), 'utf8')), shortCircuit: true };
    return next(url, context);
}`));

const { indexerNoticeKey, indexerNoticeParams } = await import('./main.js');

test.afterEach.always(() => setLocale('en'));

test('P9 komunikat wstrzymania: dosłowne teksty PL i EN dla braku modelu', t => {
    const notice: IndexerNotice = {
        kind: 'config_error',
        reason: 'model_missing',
        provider: 'ollama',
        model: 'snowflake-arctic-embed2',
        deferredFiles: 50,
    };
    setLocale('pl');
    t.is(
        tr(indexerNoticeKey(notice), indexerNoticeParams(notice)),
        'Wyszukiwanie semantyczne jest wstrzymane: model snowflake-arctic-embed2 nie jest dostępny u dostawcy Ollama. Sprawdź ustawienia wyszukiwania albo pobierz model.',
    );
    setLocale('en');
    t.is(
        tr(indexerNoticeKey(notice), indexerNoticeParams(notice)),
        'Semantic search is paused: model snowflake-arctic-embed2 is not available from provider Ollama. Check your search settings or download the model.',
    );
});

test('P9 komunikat wstrzymania: dosłowne teksty PL i EN dla brakującego i złego klucza', t => {
    const missing: IndexerNotice = {
        kind: 'config_error',
        reason: 'api_key_missing',
        provider: 'openai',
        model: 'text-embedding-3-small',
        deferredFiles: 5,
    };
    const rejected: IndexerNotice = {
        kind: 'config_error',
        reason: 'api_key_rejected',
        provider: 'openai',
        model: 'text-embedding-3-small',
        deferredFiles: 5,
    };
    setLocale('pl');
    t.is(
        tr(indexerNoticeKey(missing), indexerNoticeParams(missing)),
        'Wyszukiwanie semantyczne jest wstrzymane: brakuje klucza API dostawcy OpenAI. Dodaj klucz w ustawieniach wyszukiwania.',
    );
    t.is(
        tr(indexerNoticeKey(rejected), indexerNoticeParams(rejected)),
        'Wyszukiwanie semantyczne jest wstrzymane: dostawca OpenAI odrzucił klucz API. Sprawdź klucz w ustawieniach wyszukiwania.',
    );
    setLocale('en');
    t.is(
        tr(indexerNoticeKey(missing), indexerNoticeParams(missing)),
        'Semantic search is paused: the API key for provider OpenAI is missing. Add the key in search settings.',
    );
    t.is(
        tr(indexerNoticeKey(rejected), indexerNoticeParams(rejected)),
        'Semantic search is paused: provider OpenAI rejected the API key. Check the key in search settings.',
    );
});
