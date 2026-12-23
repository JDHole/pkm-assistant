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
function captureBrowser(t: { teardown(run: () => void): void }): string[] {
    const opened: string[] = [];
    const original = hostWindow.open;
    hostWindow.open = ((url: string) => { opened.push(url); return null; }) as typeof hostWindow.open;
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
    t.false(account.transport.buffered);
    await account.session.startSignIn();
    t.is(account.session.view().attempt, 'listener');
    const redirect = new URL(opened[0]).searchParams.get('redirect_uri')!;
    const page = await fetch(`${redirect}?code=x&state=obcy`);
    t.is(page.status, 400);
    account.dispose();
    await t.throwsAsync(fetch(`${redirect}?code=x&state=obcy`));
});

test.serial('telefon: wklejanie adresu, całe ciało naraz, zapis tylko w pamięci urządzenia', async t => {
    captureBrowser(t);
    const app = device();
    const account = buildChatGptAccount({ app, http: offline, node: null });
    t.true(account.transport.buffered);
    await account.session.startSignIn();
    t.is(account.session.view().attempt, 'paste');
    t.deepEqual([...app.values.keys()], ['pkm-assistant.chatgpt']);
    account.dispose();
});

test.serial('komputer bez działającego Node schodzi na drogę telefonu zamiast paść', async t => {
    captureBrowser(t);
    const account = buildChatGptAccount({ app: device(), http: offline, node: () => { throw new Error('brak modułu'); } });
    t.true(account.transport.buffered);
    await account.session.startSignIn();
    t.is(account.session.view().attempt, 'paste');
    account.dispose();
});
