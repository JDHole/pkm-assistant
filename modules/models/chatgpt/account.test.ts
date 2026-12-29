/** Konto ChatGPT w całym silniku: resolver, `ChatModel`, sieć z tokenem i katalog. */
import test from 'ava';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { BufferedStreamTransport, NodeStreamTransport } from '../../../core/index.js';
import type { NodeRequestModule } from '../../../core/index.js';
import { log } from '../../../core/utils/Logger.js';
import { ChatModel } from '../ChatModel.js';
import { clearModelCache, createModelForRole, getAccountModels, getModelAvailability, getModelConfigSignature } from '../modelResolver.js';
import { CHAT_PROVIDERS } from '../registry.js';
import { CapturingHttpClient, ScriptedTransport, makeModel } from '../testing/harness.js';
import { AccountStreamTransport } from './accountTransport.js';
import { completed, settled, sse, textAnswer, textDelta, world } from './testUtils/fakeOpenAi.js';
import type { World } from './testUtils/fakeOpenAi.js';
import type { ChatRequest, HttpClient, OpenAiCompletion, ResolverPluginLike, StreamTransport } from '../contracts.js';

const HOUR = 3600_000;
const ask: ChatRequest = { messages: [{ role: 'user', content: 'Hej' }] };
const LIMIT = JSON.stringify({ error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'You hit the limit' } });
const contentOf = (answer: OpenAiCompletion) => answer.choices[0].message.content;

function pluginFor(w: World, model = 'model-b') {
    const shared = { http: new CapturingHttpClient(), transport: new ScriptedTransport() };
    const settings = { pkmAssistant: { chat: { apiKeys: { openai: 'sk-klucz' } as Record<string, string> }, modelLibrary: { main: [{ platform: 'chatgpt', model, isDefault: true }] } } };
    const plugin = { env: { settings, config: { chat: { providers: CHAT_PROVIDERS, ...shared, accounts: { chatgpt: w.account } } } } } as unknown as ResolverPluginLike;
    return { plugin, settings, shared };
}
async function signedIn(options?: Parameters<typeof world>[0]) {
    const w = world(options);
    await w.signIn();
    await settled(w.account);
    return { w, ...pluginFor(w) };
}
/** Błąd dostawcy jest gołym obiektem, nie `Error`, więc `throwsAsync` go nie przyjmie. */
const refusal = (pending: Promise<unknown>): Promise<any> => pending.then(() => { throw new Error('miał być błąd'); }, (error: unknown) => error);
const modelOf = (plugin: ResolverPluginLike) => createModelForRole(plugin, 'main', null, null, true)!;

test('rozmowa idzie przez konto, a pozostali dostawcy dostają dotychczasową parę sieciową', async t => {
    const { w, plugin, shared } = await signedIn();
    const model = modelOf(plugin);
    t.is(contentOf(await model.stream(ask)), 'Cześć');
    const call = w.openai.calls.find(item => item.url.endsWith('/responses'))!;
    t.is(call.authorization, `Bearer ${w.openai.access}`);
    t.is(shared.http.sends + shared.transport.opens, 0);

    const other = createModelForRole(plugin, 'main', null, null, true, { platform: 'openai', model: 'gpt-4o' })!;
    const pending = other.stream(ask);
    await new Promise(resolve => setTimeout(resolve, 0));
    t.is(shared.transport.lastSpec!.headers.Authorization, 'Bearer sk-klucz');
    other.stopStream();
    await t.throwsAsync(pending);
});

test('dostępność: brak logowania to nie brak klucza', async t => {
    const w = world();
    const { plugin, settings } = pluginFor(w);
    settings.pkmAssistant.chat.apiKeys.chatgpt = 'wpisany-recznie';
    t.is(getModelAvailability(plugin, 'chatgpt'), 'signed_out');
    t.is(getModelAvailability(plugin, 'anthropic'), 'no_key');
    t.is(createModelForRole(plugin, 'main'), null, 'klucz pod nazwą dostawcy z kontem nic nie daje');
    w.openai.scope = 'openid offline_access';
    await w.signIn();
    t.is(getModelAvailability(plugin, 'chatgpt'), 'plan_off');
    t.is(getModelAvailability({ env: { config: { chat: { providers: CHAT_PROVIDERS } } } } as unknown as ResolverPluginLike, 'chatgpt'), 'signed_out');
});

test('bez logowania żaden stopień drabinki nie podstawia innego dostawcy z kluczem', async t => {
    const w = world();
    const { plugin, settings } = pluginFor(w);
    const pkm = settings.pkmAssistant as Record<string, any>;
    pkm.chat.apiKeys.anthropic = 'sk-ant';
    const setups: Array<[string, Record<string, unknown>, 'main' | 'researcher' | 'sub_worker', Record<string, unknown> | null]> = [
        ['biblioteka', { modelLibrary: { main: [{ platform: 'chatgpt', model: 'model-b' }] } }, 'main', null],
        ['stare ustawienia bez biblioteki', { modelLibrary: {}, chat: { ...pkm.chat, platform: 'chatgpt' } }, 'main', null],
        ['stary slot subów', { modelLibrary: {}, minionPlatform: 'chatgpt', minionModel: 'model-b' }, 'researcher', null],
        ['model agenta', { modelLibrary: { main: [{ platform: 'openai', model: 'gpt-4o' }] } }, 'main', { name: 'A', models: { main: 'chatgpt/model-b' } }],
        ['sub klasy rodzica', { modelLibrary: {} }, 'sub_worker', { name: 'A', models: { main: 'chatgpt/model-b' } }],
        ['ostatnia deska suba', { modelLibrary: {} }, 'researcher', { name: 'A', models: { main: 'chatgpt/model-b' } }],
        ['modele tego urządzenia', { useDeviceModels: true, modelLibrary: { main: [{ platform: 'chatgpt', model: 'model-b' }] } }, 'main', { name: 'A', models: { main: 'openai/gpt-4o' } }],
    ];
    const run = () => setups.map(([name, extra, role, agent]) => {
        const local = { env: { ...plugin!.env, settings: { pkmAssistant: { ...pkm, ...extra } } } } as unknown as ResolverPluginLike;
        return [name, createModelForRole(local, role, agent, null, true)?.providerId ?? null];
    });
    t.deepEqual(run(), setups.map(([name]) => [name, null]));
    await w.signIn();
    t.deepEqual(run(), setups.map(([name]) => [name, 'chatgpt']));
});

test('katalog konta: pobrany raz po zalogowaniu, daje okno, obrazy i siłę; odświeżenie tokenu nie tworzy nowej instancji', async t => {
    clearModelCache();
    const { w, plugin } = await signedIn();
    t.is(w.openai.count('/v1/models'), 1);
    t.deepEqual(getAccountModels(plugin, 'chatgpt')!.map(model => model.id), ['model-b', 'model-a']);
    const first = createModelForRole(plugin, 'main')!;
    t.is((await first.listModels())[0].max_input_tokens, 272000);
    const signature = getModelConfigSignature(plugin, 'main');
    w.openai.now += HOUR;
    await first.stream(ask);
    t.is(w.openai.grants('refresh_token'), 1);
    t.is(getModelConfigSignature(plugin, 'main'), signature);
    t.is(createModelForRole(plugin, 'main'), first);
    for (let i = 0; i < 3; i++) await modelOf(plugin).listModels();
    t.is(w.openai.count('/v1/models'), 1, 'kolejne tury nie ciągną katalogu');
    w.openai.now += 25 * HOUR;
    await first.stream(ask);
    await settled(w.account);
    t.is(w.openai.count('/v1/models'), 2, 'po dobie jedno pobranie w tle');
    await w.account.session.signOut();
    t.is(getAccountModels(plugin, 'chatgpt'), undefined);
});

test('zgoda na plan dołożona później do tego samego konta też pobiera katalog', async t => {
    const w = world();
    w.openai.scope = 'openid email offline_access';
    await w.signIn();
    await settled(w.account);
    t.is(w.openai.count('/v1/models'), 0);
    w.openai.scope += ' chatgpt.tokens.use.direct';
    await w.signIn();
    await settled(w.account);
    t.is(w.account.models()!.length, 2);
});

test('401 w trakcie: jedno odświeżenie i jedno ponowienie, a druga odmowa wraca bez tokenu w treści', async t => {
    const { w, plugin } = await signedIn();
    const good = w.openai.access;
    w.openai.access = 'uniewazniony';
    t.is(contentOf(await modelOf(plugin).stream(ask)), 'Cześć');
    t.is(w.openai.grants('refresh_token'), 1);
    t.not(w.openai.access, good);
    t.is(w.stream.opens, 2);

    w.openai.onRefresh = async () => {
        w.openai.onRefresh = null;
        const reply = await w.openai.send({ url: 'https://auth.openai.com/api/accounts/oauth/token', method: 'POST', headers: {}, body: `grant_type=refresh_token&refresh_token=${w.openai.refresh}&client_id=oaiapp_1` });
        const issued = w.openai.access;
        w.openai.access = 'nic-nie-pasuje';
        t.truthy(issued);
        return { body: reply.text };
    };
    w.openai.access = 'nic-nie-pasuje';
    const refused = await refusal(modelOf(plugin).stream(ask));
    t.is(refused.http_status, 401);
    t.false(JSON.stringify(refused).includes('eyJ'), 'serwer odbił token w treści, a użytkownik go nie widzi');
    t.is(w.stream.opens, 4, 'pierwsza próba i jedno ponowienie');
});

test('Stop w czasie odświeżania działa od razu i nie wysyła żądania, a nowa para i tak się zapisuje', async t => {
    const { w, plugin } = await signedIn();
    w.openai.now += HOUR;
    let release!: () => void;
    w.openai.onRefresh = () => new Promise(resolve => { release = () => { resolve(null); }; });
    const model = modelOf(plugin);
    const pending = model.stream(ask);
    while (!w.openai.grants('refresh_token')) await new Promise(resolve => setTimeout(resolve, 1));
    model.stopStream();
    const stopped = await t.throwsAsync<any>(pending);
    t.true(stopped._aborted);
    release();
    while ((w.store.record.session as { refreshToken: string }).refreshToken !== w.openai.refresh) await new Promise(resolve => setTimeout(resolve, 1));
    await settled(w.account);
    t.is(w.stream.opens, 0);
    t.is(contentOf(await modelOf(plugin).stream(ask)), 'Cześć');
    t.is(w.openai.grants('refresh_token'), 1);
});

test('Stop przerywa samo czekanie na token także na poziomie transportu', async t => {
    const transport = new AccountStreamTransport({ open: async () => { t.fail('żądanie nie miało wyjść'); return { status: 200, headers: {}, body: '' }; } }, { accessToken: () => new Promise(() => {}), accountId: () => 'konto' });
    const stop = new AbortController();
    const pending = transport.open({ url: 'https://api.openai.com/v1/responses', method: 'POST', headers: {} }, { onChunk: () => {} }, stop.signal);
    stop.abort();
    await t.throwsAsync(pending);
});

test('token nie wychodzi pod inny adres niż API OpenAI', async t => {
    const { w } = await signedIn();
    const before = w.openai.calls.length;
    for (const url of ['https://zly.example/v1/responses', 'https://api.openai.com.zly.example/v1']) await t.throwsAsync(w.account.connect().http.send({ url, method: 'GET', headers: {} }));
    t.is(w.openai.calls.length, before);
});

/** Zegar ponowień odpala od razu, więc test liczy żądania, a nie sekundy. */
class QuickRetry extends ChatModel {
    static override scheduleRetry(run: () => void): void { run(); }
}

test('nieudane pobranie katalogu nie powtarza się przy każdej odpowiedzi, a po godzinie próbuje znowu', async t => {
    const { w, plugin } = await signedIn();
    w.openai.now += 25 * HOUR;
    w.openai.onModels = () => ({ status: 503 });
    const before = w.openai.count('/v1/models');
    for (let i = 0; i < 10; i++) { await modelOf(plugin).stream(ask); await settled(w.account); }
    t.is(w.openai.count('/v1/models'), before + 1);
    t.is(w.account.models()!.length, 2, 'stary katalog zostaje');
    w.openai.onModels = null;
    w.openai.now += HOUR;
    await modelOf(plugin).stream(ask);
    await settled(w.account);
    t.is(w.openai.count('/v1/models'), before + 2);
    await modelOf(plugin).stream(ask);
    await settled(w.account);
    t.is(w.openai.count('/v1/models'), before + 2);
});

test('zmiana konta w trakcie tury przerywa ją zdaniem, zamiast pisać dalej na nowym koncie', async t => {
    const { w, plugin } = await signedIn();
    const model = modelOf(plugin);
    await model.stream(ask);
    await w.account.session.signOut();
    w.openai.subject = 'user-2';
    await w.account.session.startSignIn({ otherAccount: true });
    await w.account.session.submitAddress(w.openai.approve(w.opened.at(-1)!));
    await settled(w.account);
    const sent = w.stream.opens;
    const error = await t.throwsAsync<any>(model.stream(ask));
    t.is(error.code, 'chatgpt_account_changed');
    t.is(error.message, 'A different ChatGPT account was signed in during this answer, so it was stopped. Send the message again.');
    t.is((await t.throwsAsync<any>(model.complete(ask))).code, 'chatgpt_account_changed');
    t.is(w.stream.opens, sent);
    t.is(contentOf(await modelOf(plugin).stream(ask)), 'Cześć', 'następna wiadomość idzie nowym kontem');
});

test('katalog, który doszedł po zmianie konta, przepada, a nowe konto pobiera własny', async t => {
    const w = world();
    let release!: () => void;
    w.openai.onModels = () => new Promise(resolve => {
        w.openai.onModels = null;
        release = () => { resolve({ body: JSON.stringify({ models: [{ slug: 'z-konta-a', visibility: 'list' }] }) }); };
    });
    await w.signIn();
    while (!release) await new Promise(resolve => setTimeout(resolve, 1));
    await w.account.session.signOut();
    w.openai.subject = 'user-2';
    await w.account.session.startSignIn({ otherAccount: true });
    await w.account.session.submitAddress(w.openai.approve(w.opened.at(-1)!));
    await settled(w.account);
    release();
    await settled(w.account);
    t.deepEqual(w.account.models()!.map(model => model.id), ['model-b', 'model-a']);
    t.is(w.openai.count('/v1/models'), 2);
});

test('limit abonamentu kończy turę bez ponowień, zwykłe 429 nadal ponawia', async t => {
    const run = async (replies: string[]) => {
        const { w } = await signedIn();
        w.openai.replies = replies.map(body => ({ status: 429, body }));
        const model = new QuickRetry({
            provider: CHAT_PROVIDERS.chatgpt, ctx: { modelId: 'model-b', log: log as never }, ...w.account.connect(),
            gate: { acquireSlot: () => ({ admitted: Promise.resolve(true), queued: false, cancel() {}, release() {} }) }, settings: {},
        });
        const outcome = await model.stream(ask).then(contentOf, (error: { code: string; http_status: number }) => [error.code, error.http_status]);
        return { outcome, sent: w.stream.opens };
    };
    t.deepEqual(await run([LIMIT, LIMIT]), { outcome: ['subscription_sharing_usage_limit_exceeded', 429], sent: 1 });
    const busy = JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'Zwolnij' } });
    t.deepEqual(await run([busy, busy]), { outcome: 'Cześć', sent: 3 });
});

test('limit w trakcie odpowiedzi: błąd z kodem, choć przyszedł już tekst', async t => {
    const { w, plugin } = await signedIn();
    w.openai.replies = [{ body: sse(textDelta('Początek'), { type: 'response.failed', response: { status: 'failed', error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'x' } } }) }];
    const error = await refusal(modelOf(plugin).stream(ask));
    t.is(error.code, 'subscription_sharing_usage_limit_exceeded');
    t.is(w.stream.opens, 1);
});

test('urwany strumień z tekstem to błąd dla chatgpt, a dla dostawców wspólnej bazy zostaje jak dotąd', async t => {
    const { w, plugin } = await signedIn();
    w.openai.replies = [{ body: sse(textDelta('Pół odpowiedzi')) }];
    const seen: unknown[] = [];
    const error = await refusal(modelOf(plugin).stream(ask, { error: item => { seen.push(item); }, done: () => { t.fail('to nie jest koniec odpowiedzi'); } }));
    t.is(error.code, 'stream_incomplete');
    t.deepEqual(seen, [error]);

    const transport = new ScriptedTransport();
    const pending = makeModel(CHAT_PROVIDERS.deepseek, { transport }).stream(ask);
    await new Promise(resolve => setTimeout(resolve, 0));
    transport.push('data: {"choices":[{"index":0,"delta":{"content":"Pół odpowiedzi"}}]}\n\n');
    transport.closeOk();
    t.is(contentOf(await pending), 'Pół odpowiedzi');
});

test('telefon: całe ciało naraz daje ten sam wynik i mówi pętli, że cisza jest normalna', async t => {
    const desktop = await signedIn();
    const phone = await signedIn({ buffered: true });
    const events = sse(textDelta('Zażółć 🙂'), completed()).trimEnd();
    desktop.w.openai.replies = [{ body: events }];
    phone.w.openai.replies = [{ body: events }];
    const [a, b] = [modelOf(desktop.plugin), modelOf(phone.plugin)];
    t.deepEqual([a.answersAtOnce, b.answersAtOnce], [false, true]);
    const [first, second] = [await a.stream(ask), await b.stream(ask)];
    t.is(contentOf(first), 'Zażółć 🙂');
    t.deepEqual(second, first);
});

test('komputer przez prawdziwe połączenie, pocięte w środku znaku, daje to samo co telefon', async t => {
    const events = sse(textDelta('Zażółć 🙂 gęślą'), completed());
    const bytes = Buffer.from(events, 'utf8');
    const cut = bytes.indexOf(Buffer.from('🙂', 'utf8')) + 2;
    const server = http.createServer((_request, response) => {
        response.writeHead(200);
        response.write(bytes.subarray(0, cut));
        setTimeout(() => response.end(bytes.subarray(cut)), 20);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.teardown(() => server.close());
    const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const node = { request: (_url: string, ...rest: unknown[]) => (http.request as (...args: unknown[]) => unknown)(local, ...rest) } as unknown as NodeRequestModule;
    const model = (transport: StreamTransport) => makeModel(CHAT_PROVIDERS.chatgpt, { transport: new AccountStreamTransport(transport, { accessToken: async () => 'token-testowy', accountId: () => 'konto' }) });
    const whole: HttpClient = { send: async () => ({ status: 200, headers: {}, text: events, json: <T>() => null as T }) };
    const desktop = await model(new NodeStreamTransport(node)).stream(ask);
    const phone = await model(new BufferedStreamTransport(whole)).stream(ask);
    t.is(contentOf(desktop), 'Zażółć 🙂 gęślą');
    t.deepEqual(phone, desktop);
});

test('complete(): odpowiedź złożona ze strumienia, a niepełna albo odmowa rzuca z kodem', async t => {
    const { w, plugin } = await signedIn();
    const model = modelOf(plugin);
    w.openai.replies = [{ body: textAnswer('Streszczenie') }, { body: sse(textDelta('pół')) }, { status: 429, body: LIMIT }];
    const answer = await model.complete(ask);
    t.is(contentOf(answer), 'Streszczenie');
    t.is(answer.usage.prompt_tokens, 10);
    t.true((JSON.parse(w.openai.calls.at(-1)!.body) as { stream: boolean }).stream);
    t.is((await t.throwsAsync<any>(model.complete(ask))).code, 'stream_incomplete');
    t.is((await t.throwsAsync<any>(model.complete(ask))).code, 'subscription_sharing_usage_limit_exceeded');
});

test('martwa sesja: czytelne zdanie i kod zamiast surowego błędu', async t => {
    const { w, plugin } = await signedIn();
    const model = modelOf(plugin);
    w.openai.now += HOUR;
    w.openai.onRefresh = () => ({ status: 400, body: '{"error":"invalid_grant"}' });
    const error = await t.throwsAsync<any>(model.stream(ask));
    t.is(error.code, 'chatgpt_session_ended');
    t.is(error.message, 'Your ChatGPT sign-in has ended. Sign in again under Settings, AI connection.');
    t.is(w.stream.opens, 0);
    t.is((await t.throwsAsync<any>(model.complete(ask))).code, 'chatgpt_session_ended');
});

test('żaden token nie trafia do ustawień, kontekstu modelu ani sygnatury', async t => {
    const { w, plugin, settings } = await signedIn();
    const model = modelOf(plugin);
    await model.stream(ask);
    const secrets = [w.openai.access, w.openai.refresh];
    const visible = JSON.stringify([settings, getModelConfigSignature(plugin, 'main'), (model as unknown as { _ctx: Record<string, unknown> })._ctx.apiKey ?? null, getAccountModels(plugin, 'chatgpt'), w.account.session.view()]);
    for (const secret of secrets) t.false(visible.includes(secret));
    t.false(visible.includes('eyJ'));
});
