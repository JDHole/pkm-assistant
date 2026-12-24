/** Logowanie, odświeżanie i wylogowanie konta ChatGPT na atrapie serwera z prawdziwym podpisem. */
import test from 'ava';
import { log } from '../../../core/utils/Logger.js';
import { parsePastedAddress } from './session.js';
import { LOCAL_KEY, SECRET_ID, createDeviceStore } from './record.js';
import { ChatGptAccountError } from './protocol.js';
import { settled, world } from './testUtils/fakeOpenAi.js';
import type { World } from './testUtils/fakeOpenAi.js';

const HOUR = 3600_000;
const problem = (error: unknown) => (error as ChatGptAccountError).problem;
const params = (url: string) => Object.fromEntries(new URL(url).searchParams);
const session = (w: World) => w.store.record.session as { accessToken: string; refreshToken: string } | null;

test('pierwsze logowanie: rejestracja, powrót na nasłuch, sesja i zgoda na plan', async t => {
    const w = world();
    await w.account.session.startSignIn();
    const asked = params(w.opened[0]);
    t.true(w.opened[0].startsWith('https://auth.openai.com/api/accounts/authorize?'));
    t.is(asked.client_id, 'dynamic_agent_client');
    t.is(asked.agent_name_hint, 'PKM Assistant');
    t.is(asked.redirect_uri, 'http://127.0.0.1:54321/auth/callback');
    t.is(asked.resource, 'https://api.openai.com/v1');
    t.is(asked.scope, 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct');
    t.is(asked.code_challenge_method, 'S256');
    t.regex(asked.ext_agent_host_id, /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    t.is(w.account.session.view().attempt, 'listener');
    t.is(w.account.state(), 'signed_out');

    const back = new URL(w.openai.approve(w.opened[0])).searchParams;
    t.true(w.listener.callback!(back));
    await settled(w.account);
    t.deepEqual(w.account.session.status(), { kind: 'signed_in', email: 'ja@example.com', plan: true });
    t.is(w.account.state(), 'available');
    t.is(w.listener.closed, 1);
    t.is(await w.account.session.accessToken(), w.openai.access);
    t.is(w.store.record.hostId, asked.ext_agent_host_id);
    // Identyfikator klienta jest na dysku, zanim kod pójdzie do wymiany.
    const firstWithClient = w.store.writes.findIndex(value => value.includes('oaiapp_1'));
    t.false(w.store.writes[firstWithClient].includes('accessToken'));
});

test('telefon: wklejony adres ze spacjami i bez http działa, a próba przeżywa restart Obsidiana', async t => {
    const w = world({ listen: false });
    await w.account.session.startSignIn();
    t.regex(params(w.opened[0]).redirect_uri, /^http:\/\/127\.0\.0\.1:(49|5\d|6[0-5])\d{3}\/auth\/callback$/);
    const address = w.openai.approve(w.opened[0]);
    const restarted = w.another();
    t.is(restarted.session.view().attempt, 'paste');
    await restarted.session.submitAddress(` ${address.replace('http://', '').replace('&state', ' \n&state')} `);
    t.is(restarted.state(), 'available');
    t.is(w.store.record.attempt, null);
});

test('adres z paska: wszystkie znośne postaci dają te same pola', t => {
    for (const text of ['http://127.0.0.1:5/auth/callback?code=a&state=b', '127.0.0.1:5/auth/callback?code=a&state=b', '?code=a&state=b', 'code=a&state=b', '"http://127.0.0.1:5/auth/callback?code=a&state=b"', 'http://127.0.0.1:5/auth/callback?code=a&sta te=b#x']) {
        const query = parsePastedAddress(text);
        t.deepEqual([query.get('code'), query.get('state')], ['a', 'b'], text);
    }
});

test('zły state nie kończy próby ani na nasłuchu, ani przy wklejaniu', async t => {
    const w = world();
    await w.account.session.startSignIn();
    const good = w.openai.approve(w.opened[0]);
    t.false(w.listener.callback!(new URLSearchParams({ code: 'x', state: 'obcy' })));
    await w.account.session.submitAddress('http://127.0.0.1/auth/callback?code=x&state=obcy');
    t.is(w.account.session.view().failure, 'wrong_state');
    await w.account.session.submitAddress(w.opened[0]);
    t.is(w.account.session.view().failure, 'wrong_address', 'adres sprzed logowania nie ma kodu');
    t.is(w.openai.grants('authorization_code'), 0);
    await w.account.session.submitAddress(good);
    t.is(w.account.state(), 'available');
});

const past = () => Math.floor(1_800_000_000_000 / 1000) - 7200;
for (const [name, spoil] of [
    ['nonce', w => { w.openai.claims = { nonce: 'inny' }; }],
    ['podpis obcym kluczem', w => { w.openai.strangerKey = true; }],
    ['odbiorca', w => { w.openai.claims = { aud: 'oaiapp_ktos' }; }],
    ['wystawca', w => { w.openai.claims = { iss: 'https://zly.example' }; }],
    ['wygasły', w => { w.openai.claims = { exp: past() }; }],
    ['brak sub', w => { w.openai.claims = { sub: '' }; }],
] as Array<[string, (w: World) => void]>) {
    test(`token tożsamości odrzucony: ${name}`, async t => {
        const w = world();
        spoil(w);
        await w.signIn();
        t.is(w.account.session.view().failure, 'identity');
        t.is(w.account.state(), 'signed_out');
        t.falsy(session(w));
    });
}

test('odmowa zgody i brak zakresu planu to dwa różne stany', async t => {
    const denied = world();
    await denied.account.session.startSignIn();
    await denied.account.session.submitAddress(`?error=access_denied&state=${params(denied.opened[0]).state}`);
    t.is(denied.account.session.view().failure, 'denied');
    t.is(denied.openai.grants('authorization_code'), 0);

    const w = world();
    w.openai.scope = 'openid profile email offline_access';
    await w.signIn();
    t.deepEqual(w.account.session.status(), { kind: 'signed_in', email: 'ja@example.com', plan: false });
    t.is(w.account.state(), 'plan_off');
    t.is(problem(await t.throwsAsync(w.account.session.accessToken())), 'plan_off');

    await w.account.session.startSignIn();
    t.is(params(w.opened[1]).prompt, 'consent', 'inaczej OpenAI oddałoby od razu tę samą odmowę');
    t.is(params(w.opened[1]).client_id, 'oaiapp_1');
    w.openai.scope += ' chatgpt.tokens.use.direct';
    await w.account.session.submitAddress(w.openai.approve(w.opened[1]));
    t.is(w.account.state(), 'available');
});

test('ten sam powrót drugi raz nic nie robi, a kod zużyty gdzie indziej jest odrzucony', async t => {
    const w = world();
    await w.account.session.startSignIn();
    const address = w.openai.approve(w.opened[0]);
    const query = new URL(address).searchParams;
    t.true(w.listener.callback!(query));
    t.true(w.listener.callback!(query), 'odświeżenie strony w trakcie to nadal to samo logowanie');
    await settled(w.account);
    t.false(w.listener.callback!(query));
    await w.account.session.submitAddress(address);
    t.is(w.openai.grants('authorization_code'), 1);
    t.is(w.account.state(), 'available');

    const other = world();
    await other.account.session.startSignIn();
    const used = other.openai.approve(other.opened[0]);
    await other.openai.send({ url: 'https://auth.openai.com/api/accounts/oauth/token', method: 'POST', headers: {}, body: `grant_type=authorization_code&code_verifier=x&code=${new URL(used).searchParams.get('code')}` });
    await other.account.session.submitAddress(used);
    t.is(other.account.session.view().failure, 'code_rejected');
    // Wydany klient zostaje: następna próba nie zakłada kolejnej rejestracji.
    await other.account.session.startSignIn();
    t.is(params(other.opened[1]).client_id, 'oaiapp_1');
    t.false('agent_name_hint' in params(other.opened[1]));
});

test('ponowne logowanie: podpowiada konto i nie przyjmuje innego', async t => {
    const w = world();
    await w.signIn();
    const before = session(w)!;
    await w.account.session.startSignIn();
    const asked = params(w.opened[1]);
    t.is(asked.client_id, 'oaiapp_1');
    t.is(asked.login_hint, 'ja@example.com');
    t.truthy(asked.id_token_hint);
    t.is(asked.ext_agent_host_id, params(w.opened[0]).ext_agent_host_id);
    w.openai.subject = 'user-2';
    await w.account.session.submitAddress(w.openai.approve(w.opened[1]));
    t.is(w.account.session.view().failure, 'other_account');
    t.deepEqual(session(w), before, 'działająca sesja zostaje nietknięta');

    await w.account.session.startSignIn();
    await w.account.session.submitAddress(w.openai.approve(w.opened[2], { client_id: 'oaiapp_obcy' }));
    t.is(w.account.session.view().failure, 'registration');

    await w.account.session.startSignIn({ otherAccount: true });
    t.is(params(w.opened[3]).client_id, 'dynamic_agent_client');
    t.false('id_token_hint' in params(w.opened[3]));
    const oldId = w.account.session.accountId();
    await w.account.session.submitAddress(w.openai.approve(w.opened[3]));
    t.is(w.account.state(), 'available');
    t.not(w.account.session.accountId(), oldId);
});

test('nasłuch zamyka się po anulowaniu, limicie czasu, nowej próbie i wyłączeniu wtyczki', async t => {
    const w = world();
    const { session: account } = w.account;
    await account.startSignIn();
    const stale = w.openai.approve(w.opened[0]);
    await account.startSignIn();
    t.is(w.listener.closed, 1);
    account.cancelSignIn();
    t.is(w.listener.closed, 2);
    t.is(account.view().attempt, null);
    await account.startSignIn();
    const timer = w.timers.at(-1)!;
    t.is(timer.ms, 600_000);
    timer.run();
    t.is(w.listener.closed, 3);
    t.is(account.view().failure, 'expired');
    await account.submitAddress(stale);
    t.is(account.view().failure, 'expired');
    await account.startSignIn();
    w.account.dispose();
    t.is(w.listener.closed, 4);
    t.is(w.openai.grants('authorization_code'), 0);
    t.true(w.timers.every(item => !item.live || item === timer));
});

test('nowa próba w trakcie wymiany kodu porzuca poprzednią i nie zawiesza ekranu', async t => {
    const w = world();
    const { session: account } = w.account;
    await account.startSignIn();
    const abandoned = account.submitAddress(w.openai.approve(w.opened[0]));
    t.true(account.view().busy);
    await account.startSignIn();
    await abandoned;
    t.deepEqual(account.view(), { status: { kind: 'signed_out', ended: false, known: false, knownEmail: null }, attempt: 'listener', busy: false, failure: null, otherAccount: false });
    await account.submitAddress(w.openai.approve(w.opened[1]));
    t.is(w.account.state(), 'available');
});

test('dwa równoległe żądania z wygasłym tokenem robią jedno odświeżenie, a para wchodzi razem', async t => {
    const w = world();
    await w.signIn();
    const old = w.openai.access;
    w.openai.now += HOUR;
    const second = w.another();
    const [a, b, c] = await Promise.all([w.account.session.accessToken(), w.account.session.accessToken(), second.session.accessToken()]);
    t.is(w.openai.grants('refresh_token'), 1, 'także drugie okno korzysta z wyniku pierwszego');
    t.deepEqual([a, b, c], [w.openai.access, w.openai.access, w.openai.access]);
    t.not(a, old);
    t.is(session(w)!.accessToken, a);
    t.is(session(w)!.refreshToken, w.openai.refresh);
});

test('zużyty token odświeżania prowadzi do ponownego logowania, 503 i brak sieci nie', async t => {
    const w = world();
    await w.signIn();
    const saved = session(w);
    w.openai.now += HOUR;
    w.openai.onRefresh = () => ({ status: 503, body: 'chwilowo' });
    t.is(problem(await t.throwsAsync(w.account.session.accessToken())), 'refresh_unavailable');
    w.openai.offline = true;
    t.is(problem(await t.throwsAsync(w.account.session.accessToken())), 'refresh_unavailable');
    t.deepEqual(session(w), saved);
    t.is(w.account.state(), 'available');

    w.openai.offline = false;
    w.openai.onRefresh = () => ({ status: 400, body: '{"error":{"code":"refresh_token_reused"}}' });
    t.is(problem(await t.throwsAsync(w.account.session.accessToken())), 'session_ended');
    t.deepEqual(w.account.session.status(), { kind: 'signed_out', ended: true, known: true, knownEmail: 'ja@example.com' });
    t.is(w.account.state(), 'signed_out');
});

test('awaria odświeżania w zapasie ważności nie przeszkadza, bo token jeszcze działa', async t => {
    const w = world();
    await w.signIn();
    w.openai.now += HOUR - 60_000;
    w.openai.onRefresh = () => ({ status: 503 });
    t.is(await w.account.session.accessToken(), w.openai.access);
});

test('nieudany zapis po odświeżeniu nie wylogowuje: nowa para działa z pamięci i zapisze się później', async t => {
    const w = world();
    await w.signIn();
    w.openai.now += HOUR;
    w.store.broken = true;
    t.is(await w.account.session.accessToken(), w.openai.access);
    w.openai.now += HOUR;
    w.store.broken = false;
    t.is(await w.account.session.accessToken(), w.openai.access);
    t.is(session(w)!.refreshToken, w.openai.refresh);
});

test('wylogowanie odwołuje token, a brak potwierdzenia mówi wprost', async t => {
    const w = world();
    await w.signIn();
    const { refresh } = w.openai;
    t.true(await w.account.session.signOut());
    const revoked = new URLSearchParams(w.openai.calls.find(call => call.url.endsWith('/revoke'))!.body);
    t.deepEqual([revoked.get('token'), revoked.get('client_id')], [refresh, 'oaiapp_1']);
    t.false(w.store.value!.includes(refresh));
    t.is(problem(await t.throwsAsync(w.account.session.accessToken())), 'signed_out');
    await w.account.session.startSignIn();
    t.is(params(w.opened[1]).client_id, 'oaiapp_1');
    t.false('id_token_hint' in params(w.opened[1]), 'po wylogowaniu nie podpowiadamy sesji');

    const unsure = world();
    await unsure.signIn();
    unsure.openai.onRevoke = () => ({ status: 503 });
    const pending = unsure.account.session.signOut();
    for (let i = 0; i < 2; i++) {
        const seen = unsure.timers.length;
        while (unsure.timers.length === seen && unsure.openai.count('/revoke') < 3) await new Promise(resolve => setTimeout(resolve, 2));
        unsure.timers.at(-1)!.run();
    }
    t.false(await pending);
    t.is(unsure.openai.count('/revoke'), 3);
    t.is(unsure.account.state(), 'signed_out');
});

test.serial('tokeny, kod i adres logowania nie trafiają do logu', async t => {
    const lines: string[] = [];
    const original = { ...console };
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) console[level] = (...args: unknown[]) => { lines.push(args.map(arg => typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' ')); };
    log.setDebug(true);
    try {
        const w = world();
        await w.signIn();
        w.openai.now += HOUR;
        w.openai.onRefresh = () => ({ status: 400, body: '{"error":"invalid_grant","error_description":"odswiez-tajny-1"}' });
        await t.throwsAsync(w.account.session.accessToken());
        const text = lines.join('\n');
        t.true(text.includes('invalid_grant'));
        for (const secret of [w.openai.access, 'odswiez-tajny', 'kod-1', 'code_challenge', 'ja@example.com']) t.false(text.includes(secret), secret);
    } finally {
        Object.assign(console, original);
        log.setDebug(false);
    }
});

test('zapis: pęk kluczy, gdy host go ma, inaczej pamięć lokalna; starszy zapis przechodzi i znika', t => {
    const local = new Map<string, unknown>();
    const app: Record<string, unknown> = { loadLocalStorage: (key: string) => local.get(key) ?? null, saveLocalStorage: (key: string, value: unknown) => { if (value === null) local.delete(key); else local.set(key, value); } };
    const store = createDeviceStore(app);
    t.is(store.read(), null);
    store.write('{"a":1}');
    t.is(local.get(LOCAL_KEY), '{"a":1}');
    const secrets = new Map<string, string>();
    app.secretStorage = { getSecret: (id: string) => secrets.get(id) ?? null, setSecret: (id: string, value: string) => { secrets.set(id, value); } };
    t.is(store.read(), '{"a":1}');
    t.is(secrets.get(SECRET_ID), '{"a":1}');
    t.false(local.has(LOCAL_KEY));
    t.regex(SECRET_ID, /^[a-z0-9-]+$/);
    t.throws(() => createDeviceStore({}).write('x'));
});

/** Odświeżenie, którego odpowiedź zatrzymuje test. */
async function heldRefresh() {
    const w = world();
    await w.signIn();
    await settled(w.account);
    w.openai.now += HOUR;
    let answer!: () => void;
    w.openai.onRefresh = () => new Promise(resolve => { answer = () => { w.openai.onRefresh = null; resolve(null); }; });
    const pending = w.account.session.accessToken();
    pending.catch(() => {});
    while (!w.openai.grants('refresh_token')) await new Promise(resolve => setTimeout(resolve, 1));
    const timer = (ms: number) => w.timers.find(item => item.ms === ms && item.live)!;
    return { w, pending, answer: () => answer(), timer };
}

test('odpowiedź odświeżania po limicie: wołacz dostaje błąd, a nowa para i tak się zapisuje', async t => {
    const { w, pending, answer, timer } = await heldRefresh();
    const used = session(w)!.refreshToken;
    w.openai.now += 30_000;
    timer(30_000).run();
    t.is(problem(await t.throwsAsync(pending)), 'refresh_unavailable');
    t.is(problem(await t.throwsAsync(w.account.session.accessToken())), 'refresh_unavailable', 'kolejne żądanie nie czeka następnych 30 s');
    t.is(w.openai.grants('refresh_token'), 1, 'zużyty token nie idzie drugi raz');
    t.is(w.openai.calls.find(call => call.body.includes('grant_type=refresh_token'))!.timeoutMs, undefined, 'limit klienta wyrzuciłby spóźnioną odpowiedź');
    answer();
    await settled(w.account);
    t.not(session(w)!.refreshToken, used);
    t.is(session(w)!.refreshToken, w.openai.refresh);
    t.is(await w.account.session.accessToken(), w.openai.access);
    t.is(w.openai.grants('refresh_token'), 1);
});

test('telefon uśpiony w trakcie odświeżania: zaległy zegar po wznowieniu nie przerywa, bo odpowiedź jest tuż za nim', async t => {
    const { w, pending, answer, timer } = await heldRefresh();
    w.openai.now += 20 * 60_000;
    const overdue = [timer(30_000), timer(120_000)];
    for (const item of overdue) { item.live = false; item.run(); }
    answer();
    t.is(await pending, w.openai.access);
    t.is(session(w)!.refreshToken, w.openai.refresh);
    t.true(w.timers.every(item => !item.live || item.ms !== 30_000 && item.ms !== 120_000), 'po odpowiedzi nie tyka żaden zegar');
});

test('odświeżenie bez odpowiedzi oddaje blokadę, a para, która przyjdzie jeszcze później, też się zapisuje', async t => {
    const { w, answer, timer } = await heldRefresh();
    w.openai.now += 120_000;
    timer(120_000).run();
    let entered = false;
    const signedOut = w.another().session;
    await new Promise(resolve => setTimeout(resolve, 5));
    w.openai.onRefresh = () => { entered = true; return { status: 503 }; };
    await t.throwsAsync(signedOut.accessToken());
    t.true(entered, 'drugie okno weszło do blokady');
    answer();
    await settled(w.account);
    t.is(session(w)!.refreshToken, w.openai.refresh);
});

test('wylogowanie w innym oknie w trakcie odświeżania wygrywa, a świeża para jest odwoływana', async t => {
    const { w, pending, answer } = await heldRefresh();
    w.store.write(JSON.stringify({ ...w.store.record, session: null }));
    answer();
    t.is(problem(await t.throwsAsync(pending)), 'signed_out');
    await settled(w.account);
    t.is(session(w), null);
    t.is(new URLSearchParams(w.openai.calls.find(call => call.url.endsWith('/revoke'))!.body).get('token'), w.openai.refresh);
});

const revoked = (w: World) => w.openai.calls.filter(call => call.url.endsWith('/revoke')).map(call => new URLSearchParams(call.body).get('token'));

/** Drugie okno wysyła ten sam, zużyty już token i serwer kończy sesję, zanim przyjdzie pierwsza odpowiedź. */
async function endedWhileHeld() {
    const held = await heldRefresh();
    const { w, timer } = held;
    w.openai.now += 120_000;
    timer(120_000).run();
    await new Promise(resolve => setTimeout(resolve, 5));
    w.openai.onRefresh = () => ({ status: 400, body: '{"error":{"code":"refresh_token_reused"}}' });
    await w.another().session.accessToken().catch(() => {});
    return held;
}

test('spóźniona dobra para po sesji zakończonej przez serwer przywraca logowanie zamiast zostać odwołana', async t => {
    const { w, answer } = await endedWhileHeld();
    w.account.session.reload();
    t.deepEqual(w.account.session.status(), { kind: 'signed_out', ended: true, known: true, knownEmail: 'ja@example.com' });
    answer();
    await settled(w.account);
    t.is(session(w)!.refreshToken, 'odswiez-tajny-2');
    t.is(w.store.record.ended, false);
    t.is(await w.account.session.accessToken(), w.openai.access);
    t.deepEqual(revoked(w), []);
});

test('spóźniona para po ręcznym wylogowaniu albo zmianie konta jest odwoływana', async t => {
    const left = await endedWhileHeld();
    await left.w.account.session.signOut();
    left.answer();
    await settled(left.w.account);
    t.is(session(left.w), null);
    t.deepEqual(revoked(left.w), ['odswiez-tajny-2']);

    const changed = await endedWhileHeld();
    const { w } = changed;
    w.openai.subject = 'user-2';
    await w.account.session.startSignIn({ otherAccount: true });
    await w.account.session.submitAddress(w.openai.approve(w.opened[1]));
    const current = session(w);
    t.is(current!.refreshToken, 'odswiez-tajny-2');
    changed.answer();
    await settled(w.account);
    t.deepEqual(session(w), current, 'nowe konto zostaje');
    const last = w.openai.calls.filter(call => call.url.endsWith('/revoke')).map(call => Object.fromEntries(new URLSearchParams(call.body)));
    t.deepEqual(last.map(({ token, client_id }) => [token, client_id]), [['odswiez-tajny-3', 'oaiapp_1']]);

    const replaced = await endedWhileHeld();
    const { record } = replaced.w.store;
    replaced.w.store.write(JSON.stringify({ ...record, registration: { ...record.registration as object, clientId: 'oaiapp_2' } }));
    replaced.answer();
    await settled(replaced.w.account);
    t.is(session(replaced.w), null, 'zakończona sesja nowego konta nie przywraca poprzedniego');
    t.deepEqual(revoked(replaced.w), ['odswiez-tajny-2']);
});

test('wylogowanie nie czeka na wiszące odświeżenie, a jego spóźniona para jest odwoływana', async t => {
    const { w, answer } = await heldRefresh();
    const leaving = w.account.session.signOut();
    t.is(session(w), null, 'zapis znika od razu');
    t.is(w.account.state(), 'signed_out');
    t.true(await leaving);
    t.false(w.account.session.view().busy);
    t.deepEqual(revoked(w), ['odswiez-tajny-1']);
    answer();
    await settled(w.account);
    t.is(session(w), null);
    t.deepEqual(revoked(w), ['odswiez-tajny-1', 'odswiez-tajny-2']);
});

test('nowe logowanie zapisuje się mimo wiszącego odświeżenia, a spóźniona para go nie rusza', async t => {
    const { w, answer } = await heldRefresh();
    await w.account.session.startSignIn();
    await w.account.session.submitAddress(w.openai.approve(w.opened[1]));
    t.is(w.account.session.view().busy, false);
    const current = session(w);
    t.is(current!.refreshToken, 'odswiez-tajny-2');
    t.is(await w.account.session.accessToken(), current!.accessToken);
    answer();
    await settled(w.account);
    t.deepEqual(session(w), current);
    t.deepEqual(revoked(w), [], 'ten sam klient ma działającą sesję');
});

test('nieudany zapis wylogowania nie gubi pary, która żyje tylko w pamięci', async t => {
    const w = world();
    await w.signIn();
    w.openai.now += HOUR;
    w.store.broken = true;
    const token = await w.account.session.accessToken();
    await t.throwsAsync(w.account.session.signOut());
    t.is(await w.account.session.accessToken(), token);
    await settled(w.account);
    t.deepEqual(revoked(w), ['odswiez-tajny-2']);
});

test('brak sieci tuż po powrocie z przeglądarki nie zużywa próby', async t => {
    for (const listen of [true, false]) {
        const w = world({ listen });
        await w.account.session.startSignIn();
        const address = w.openai.approve(w.opened[0]);
        w.openai.offline = true;
        await w.account.session.submitAddress(address);
        t.is(w.account.session.view().failure, 'network');
        t.is(w.account.session.view().attempt, listen ? 'listener' : 'paste');
        t.is(w.openai.grants('authorization_code'), 0);
        w.openai.offline = false;
        if (listen) { t.true(w.listener.callback!(new URL(address).searchParams)); await settled(w.account); }
        else await w.account.session.submitAddress(address);
        t.is(w.account.state(), 'available');
        t.is(w.account.session.view().failure, null);
    }
});

test('porzucone logowanie nie odwołuje swojej pary, gdy ten sam klient ma działającą sesję', async t => {
    const other = world();
    await other.signIn();
    const kept = session(other);
    other.openai.subject = 'user-2';
    await other.signIn();
    await settled(other.account);
    t.is(other.account.session.view().failure, 'other_account');
    t.deepEqual(revoked(other), []);
    t.deepEqual(session(other), kept);

    const cancelled = world();
    await cancelled.signIn();
    await cancelled.account.session.startSignIn();
    const pending = cancelled.account.session.submitAddress(cancelled.openai.approve(cancelled.opened[1]));
    while (cancelled.openai.grants('authorization_code') < 2) await new Promise(resolve => setTimeout(resolve, 0));
    cancelled.account.session.cancelSignIn();
    await pending;
    await settled(cancelled.account);
    t.deepEqual(revoked(cancelled), []);

    // Osobny klient nie ma wspólnej sesji, więc jego parę odwołujemy.
    cancelled.openai.claims = { nonce: 'inny' };
    await cancelled.account.session.startSignIn({ otherAccount: true });
    await cancelled.account.session.submitAddress(cancelled.openai.approve(cancelled.opened[2]));
    await settled(cancelled.account);
    t.is(cancelled.account.session.view().failure, 'identity');
    t.deepEqual(revoked(cancelled), ['odswiez-tajny-3']);
    t.is(session(cancelled)!.refreshToken, 'odswiez-tajny-1');
});

test('ponawiane odwołanie ustaje, gdy w międzyczasie ten sam klient się zalogował', async t => {
    const w = world();
    await w.signIn();
    w.openai.onRevoke = () => ({ status: 503 });
    const seen = w.timers.length;
    const leaving = w.account.session.signOut();
    while (w.timers.length === seen) await new Promise(resolve => setTimeout(resolve, 1));
    const retry = w.timers.at(-1)!;
    await w.signIn();
    retry.run();
    t.false(await leaving);
    t.is(w.openai.count('/revoke'), 1);
    t.is(w.account.state(), 'available');
});

test('porzucone logowanie odwołuje sesję, której wtyczka nie zapisała', async t => {
    const cancelled = world();
    await cancelled.account.session.startSignIn();
    const pending = cancelled.account.session.submitAddress(cancelled.openai.approve(cancelled.opened[0]));
    while (!cancelled.openai.grants('authorization_code')) await new Promise(resolve => setTimeout(resolve, 0));
    cancelled.account.session.cancelSignIn();
    await pending;
    await settled(cancelled.account);
    t.is(cancelled.account.state(), 'signed_out');
    t.deepEqual(revoked(cancelled), [cancelled.openai.refresh]);

    const fine = world();
    await fine.signIn();
    await settled(fine.account);
    t.deepEqual(revoked(fine), [], 'udane logowanie niczego nie odwołuje');
});

test('obcy adres z opisu serwera logowania nie dostaje ani pytania o klucze, ani tokenu', async t => {
    const w = world();
    w.openai.discovery.jwks_uri = 'https://auth.openai.com.zly.example/jwks';
    await w.signIn();
    t.is(w.account.session.view().failure, 'network');
    t.is(w.openai.grants('authorization_code'), 0);
    w.openai.discovery.jwks_uri = 'https://auth.openai.com/jwks';
    await w.signIn();
    t.is(w.account.state(), 'available');
    w.openai.discovery.revocation_endpoint = 'https://zly.example/revoke';
    const pending = w.account.session.signOut();
    for (let i = 0; i < 2; i++) {
        const seen = w.timers.length;
        for (let wait = 0; wait < 50 && w.timers.length === seen; wait++) await new Promise(resolve => setTimeout(resolve, 1));
        w.timers.at(-1)!.run();
    }
    t.false(await pending);
    t.deepEqual(w.openai.calls.filter(call => call.url.includes('zly.example')), []);
});

test('powrót podpisany przez innego wystawcę jest odrzucony przed wymianą kodu', async t => {
    const w = world();
    await w.account.session.startSignIn();
    await w.account.session.submitAddress(w.openai.approve(w.opened[0], { iss: 'https://zly.example' }));
    t.is(w.account.session.view().failure, 'identity');
    t.is(w.openai.grants('authorization_code'), 0);
    await w.account.session.startSignIn();
    await w.account.session.submitAddress(w.openai.approve(w.opened[1], { iss: 'https://auth.openai.com' }));
    t.is(w.account.state(), 'available');
});

test('logowanie w innym oknie kasuje stary powód porażki', async t => {
    const w = world();
    await w.account.session.startSignIn();
    await w.account.session.submitAddress(`?error=access_denied&state=${params(w.opened[0]).state}`);
    t.is(w.account.session.view().failure, 'denied');
    const second = w.another();
    await second.session.startSignIn();
    await second.session.submitAddress(w.openai.approve(w.opened[1]));
    w.account.session.reload();
    t.is(w.account.state(), 'available');
    t.is(w.account.session.view().failure, null);
});
