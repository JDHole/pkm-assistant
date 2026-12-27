/** Złożenie konta ChatGPT z hosta: droga komputera, droga telefonu i start bez dotykania Node'a. */
import test from 'ava';
import http from 'node:http';
import { buildChatGptAccount } from './chatGptAccount.js';
import { buildRuntimeConfig } from './runtimeConfig.js';
import { hostWindow } from '../core/index.js';
import type { AppLike, HttpClient } from '../core/index.js';
import type { DesktopNode } from './chatGptAccount.js';

const offline: HttpClient = { send: async () => { throw new Error('test nie ma sieci'); } };
function device() {
    const values = new Map<string, unknown>();
    return { values, loadLocalStorage: (key: string) => values.get(key) ?? null, saveLocalStorage: (key: string, value: unknown) => { values.set(key, value); } };
}
function captureBrowser(t: { teardown(run: () => void): void }): Array<{ url: string; target: string | undefined }> {
    const opened: Array<{ url: string; target: string | undefined }> = [];
    const original = hostWindow.open;
    hostWindow.open = ((url: string, target?: string) => {
        opened.push({ url, target });
        return null;
    }) as typeof hostWindow.open;
    t.teardown(() => { hostWindow.open = original; });
    return opened;
}

test('sam start wtyczki nie ładuje Node ani nie wysyła niczego', t => {
    const config = buildRuntimeConfig({ app: { vault: {}, workspace: {} } as unknown as AppLike, node: () => { throw new Error('za wcześnie'); } });
    t.deepEqual(Object.keys(config.chat.accounts!), ['chatgpt']);
    t.notThrows(() => config.chat.accounts!.chatgpt.dispose());
});

test.serial('komputer: prawdziwy nasłuch odbiera powrót, a wyłączenie wtyczki zwalnia port', async t => {
    const opened = captureBrowser(t);
    const account = buildChatGptAccount({ app: device(), http: offline, node: (() => ({ https: http, http })) as unknown as DesktopNode });
    t.false(account.connect().transport.buffered);
    await account.session.startSignIn();
    t.is(account.session.view().attempt, 'listener');
    t.is(opened[0].target, '_external');
    const redirect = new URL(opened[0].url).searchParams.get('redirect_uri')!;
    const page = await fetch(`${redirect}?code=x&state=obcy`);
    t.is(page.status, 400);
    account.dispose();
    await t.throwsAsync(fetch(`${redirect}?code=x&state=obcy`));
});

test.serial('telefon: wklejanie adresu, całe ciało naraz, zapis tylko w pamięci urządzenia', async t => {
    const opened = captureBrowser(t);
    const app = device();
    const account = buildChatGptAccount({ app, http: offline, node: null });
    t.true(account.connect().transport.buffered);
    await account.session.startSignIn();
    t.is(opened[0].target, '_external');
    t.is(account.session.view().attempt, 'paste');
    t.deepEqual([...app.values.keys()], ['pkm-assistant.chatgpt']);
    account.dispose();
});

test.serial('komputer bez działającego Node schodzi na drogę telefonu zamiast paść', async t => {
    captureBrowser(t);
    const account = buildChatGptAccount({ app: device(), http: offline, node: () => { throw new Error('brak modułu'); } });
    t.true(account.connect().transport.buffered);
    await account.session.startSignIn();
    t.is(account.session.view().attempt, 'paste');
    account.dispose();
});

/** Blokady przeglądarki wspólne dla okien jednego Obsidiana. */
function shareLocks(t: { teardown(run: () => void): void }): string[] {
    const names: string[] = [];
    let queue: Promise<unknown> = Promise.resolve();
    const { navigator } = hostWindow;
    const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
        request: (name: string, run: () => Promise<unknown>) => {
            names.push(name);
            const next = queue.then(run);
            queue = next.catch(() => {});
            return next;
        },
    } });
    t.teardown(() => {
        if (original) Object.defineProperty(navigator, 'locks', original);
        else delete (navigator as { locks?: unknown }).locks;
    });
    return names;
}

test.serial('dwa okna z wygasłym tokenem odświeżają go raz, bo dzielą blokadę przeglądarki', async t => {
    const names = shareLocks(t);
    const app = device();
    app.saveLocalStorage('pkm-assistant.chatgpt', JSON.stringify({
        version: 1, hostId: 'urn:uuid:x', registration: { clientId: 'oaiapp_1', subject: 'user-1', email: null }, issuedClientId: null, ended: false, attempt: null,
        session: { accessToken: 'stary', refreshToken: 'odswiez-0', idToken: 'x', expiresAt: 0, scopes: ['chatgpt.tokens.use.direct'] },
    }));
    const used: string[] = [];
    const server: HttpClient = {
        send: async spec => {
            if (!spec.url.endsWith('/oauth/token')) throw new Error('test nie ma katalogu');
            used.push(new URLSearchParams(spec.body).get('refresh_token')!);
            await new Promise(resolve => setTimeout(resolve, 10));
            const text = JSON.stringify({ access_token: `nowy-${used.length}`, refresh_token: `odswiez-${used.length}`, expires_in: 3600 });
            return { status: 200, headers: {}, text, json: <T>() => JSON.parse(text) as T };
        },
    };
    const windows = [0, 1].map(() => buildChatGptAccount({ app, http: server, node: null }));
    t.deepEqual(await Promise.all(windows.map(account => account.session.accessToken())), ['nowy-1', 'nowy-1']);
    t.deepEqual(used, ['odswiez-0']);
    t.deepEqual([...new Set(names)], ['pkm-assistant-chatgpt']);
});

const ASK = { url: 'https://api.openai.com/v1/responses', method: 'POST' as const, headers: {}, body: '{}' };

/** Zalogowany komputer: Node łączy się tam, gdzie każe test, albo pada z podanym kodem; sieć systemu odpowiada `system`. */
function computer(target: () => string | { code: string }, system: () => string) {
    const app = device();
    app.saveLocalStorage('pkm-assistant.chatgpt', JSON.stringify({
        version: 1, hostId: 'urn:uuid:x', registration: { clientId: 'c', subject: 's', email: null }, issuedClientId: null, ended: false, attempt: null,
        session: { accessToken: 'dostep', refreshToken: 'o', idToken: 'x', expiresAt: Date.now() + 3600_000, scopes: ['chatgpt.tokens.use.direct'] },
    }));
    const used = { direct: 0, system: 0 };
    const refusing = (error: { code: string }) => ({
        on: (event: string, listener: (value: unknown) => void) => { if (event === 'error') hostWindow.setTimeout(() => listener(error), 0); },
        end: () => {}, destroy: () => {},
    });
    const nodeHttp = { request: (_url: string, ...rest: unknown[]) => {
        used.direct++;
        const where = target();
        return typeof where === 'string' ? (http.request as (...args: unknown[]) => unknown)(where, ...rest) : refusing(where);
    } };
    const systemHttp: HttpClient = { send: async spec => {
        if (spec.url !== ASK.url) throw new Error('test nie ma katalogu');
        used.system++;
        return { status: 200, headers: {}, text: system(), json: <T>() => null as T };
    } };
    const account = buildChatGptAccount({ app, http: systemHttp, node: (() => ({ https: nodeHttp, http })) as unknown as DesktopNode });
    const { transport } = account.connect();
    const send = async () => {
        const seen: string[] = [];
        const activity: string[] = [];
        const buffered: Array<boolean | undefined> = [];
        const outcome = await transport.open(ASK, {
            onChunk: text => { seen.push(text); buffered.push(transport.buffered); },
            onActivity: item => { activity.push(item.kind === 'end' ? `end:${item.outcome}` : item.kind); },
        }, new AbortController().signal).then(result => result.status, (error: { code?: string }) => error.code);
        return { outcome, seen, activity, buffered };
    };
    return { used, transport, send };
}
async function listening(handler: http.RequestListener) {
    const server = http.createServer(handler);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    return { url, close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } };
}

test('podmieniony certyfikat: żądanie, które nie wyszło, idzie raz siecią systemu i od razu przy niej zostaje', async t => {
    const pc = computer(() => ({ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }), () => 'całość');
    t.false(pc.transport.buffered);
    const first = await pc.send();
    t.deepEqual(first, { outcome: 200, seen: ['całość'], activity: ['response', 'chunk', 'end:complete'], buffered: [true] });
    t.true(pc.transport.buffered, 'strażnicy ciszy mają wiedzieć, że porcji nie będzie');
    t.is((await pc.send()).outcome, 200);
    t.deepEqual(pc.used, { direct: 1, system: 2 });
});

test('odmowa połączenia przestawia komputer na sieć systemu dopiero za drugim razem z rzędu', async t => {
    const gone = await listening((_req, res) => { res.end(); });
    await gone.close();
    const pc = computer(() => gone.url, () => 'całość');
    t.deepEqual(await pc.send(), { outcome: 200, seen: ['całość'], activity: ['response', 'chunk', 'end:complete'], buffered: [true] });
    t.false(pc.transport.buffered, 'po jednej porażce następna próba znowu idzie przez Node');
    await pc.send();
    t.true(pc.transport.buffered);
    await pc.send();
    t.deepEqual(pc.used, { direct: 2, system: 3 });
});

test('laptop po wybudzeniu: odpowiedź przez Node zeruje licznik porażek DNS', async t => {
    const server = await listening((_req, res) => { res.end('strumień'); });
    t.teardown(server.close);
    const dns = { code: 'ENOTFOUND' };
    let target: string | { code: string } = dns;
    const pc = computer(() => target, () => 'całość');
    for (const [where, text] of [[dns, 'całość'], [server.url, 'strumień'], [dns, 'całość'], [server.url, 'strumień']] as const) {
        target = where;
        t.deepEqual((await pc.send()).seen, [text]);
        t.false(pc.transport.buffered);
    }
    t.deepEqual(pc.used, { direct: 4, system: 2 });
});

test('kilka równoległych żądań na jednej przerwie DNS liczy się jako jedna porażka', async t => {
    const pc = computer(() => ({ code: 'EAI_AGAIN' }), () => 'całość');
    await Promise.all([pc.send(), pc.send(), pc.send()]);
    t.false(pc.transport.buffered);
    t.deepEqual(pc.used, { direct: 3, system: 3 });
    await pc.send();
    t.true(pc.transport.buffered);
});

test('żądanie, które mogło dojść do serwera, nie jest powtarzane', async t => {
    let hits = 0;
    const server = await listening((req, res) => { hits++; req.resume(); req.on('end', () => res.destroy()); });
    t.teardown(server.close);
    const pc = computer(() => server.url, () => { throw new Error('nie wolno powtarzać'); });
    const broken = await pc.send();
    t.deepEqual([broken.outcome, broken.activity], ['transport', ['end:error']]);
    t.deepEqual([hits, pc.used.system], [1, 0]);
    t.false(pc.transport.buffered);
});

test('chwilowy brak sieci nie przestawia komputera na stałe', async t => {
    const gone = await listening((_req, res) => { res.end(); });
    await gone.close();
    const server = await listening((_req, res) => { res.end('strumień'); });
    t.teardown(server.close);
    let target = gone.url;
    let online = false;
    const pc = computer(() => target, () => { if (!online) throw new Error('system też nie ma sieci'); return 'całość'; });
    for (let i = 0; i < 3; i++) t.not((await pc.send()).outcome, 200);
    t.false(pc.transport.buffered);
    online = true;
    t.is((await pc.send()).outcome, 200);
    t.false(pc.transport.buffered, 'porażki bez żadnej sieci nic nie mówią o Node');
    target = server.url;
    t.deepEqual((await pc.send()).seen, ['strumień']);
    t.is(pc.used.direct, 5);
});
