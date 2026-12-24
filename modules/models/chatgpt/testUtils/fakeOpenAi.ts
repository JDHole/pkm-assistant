/** Atrapa OpenAI dla testów konta ChatGPT: prawdziwy podpis RS256, sprawdzanie PKCE i jednorazowe tokeny odświeżania. */
import { ChatGptAccount } from '../account.js';
import type { ChatGptAccountPorts } from '../account.js';
import { base64Url } from '../protocol.js';
import type { CallbackHandler } from '../loopback.js';
import type { HttpClient, HttpRequestSpec, HttpResponse, StreamOpenResult, StreamSink, StreamTransport } from '../../contracts.js';

type Json = Record<string, unknown>;
const RSA = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };
const keyPair = crypto.subtle.generateKey(RSA, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;
const strangerPair = crypto.subtle.generateKey(RSA, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;
const encode = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));

export async function signJwt(claims: Json, stranger = false): Promise<string> {
    const body = `${encode({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${encode(claims)}`;
    const { privateKey } = await (stranger ? strangerPair : keyPair);
    return `${body}.${base64Url(new Uint8Array(await crypto.subtle.sign(RSA.name, privateKey, new TextEncoder().encode(body))))}`;
}

export const PLAN = 'chatgpt.tokens.use.direct email offline_access openid profile resource.invoke';
export const CATALOG = {
    models: [
        { slug: 'model-b', display_name: 'Model B', description: 'Pierwszy.', visibility: 'list', context_window: 272000, input_modalities: ['text', 'image'], supported_reasoning_levels: ['low', 'medium', 'high', 'ultra'].map(effort => ({ effort, description: '' })) },
        { slug: 'ukryty', display_name: 'Ukryty', visibility: 'hide', context_window: 1, input_modalities: ['text'], supported_reasoning_levels: [] },
        { slug: 'model-a', display_name: 'Model A', visibility: 'list', context_window: 500000, input_modalities: ['text'], supported_reasoning_levels: [] },
    ],
};

export function sse(...events: Json[]): string {
    return events.map(event => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}
export const textDelta = (delta: string, item = 'm1'): Json => ({ type: 'response.output_text.delta', item_id: item, output_index: 0, content_index: 0, delta });
export function completed(output: Json[] = [], usage: Json = { input_tokens: 10, output_tokens: 2, total_tokens: 12 }): Json {
    return { type: 'response.completed', response: { id: 'r', status: 'completed', model: 'model-b', output, usage, error: null } };
}
export const textAnswer = (text: string): string => sse({ type: 'response.created', response: { status: 'in_progress' } }, textDelta(text),
    completed([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }]));

export interface Reply { status?: number; body?: string; headers?: Record<string, string> }

export class FakeOpenAi implements HttpClient {
    now = 1_800_000_000_000;
    calls: Array<{ url: string; method: string; body: string; authorization: string | undefined; timeoutMs: number | undefined }> = [];
    subject = 'user-1';
    scope = PLAN;
    /** Poprawki do tokenu tożsamości następnego logowania. */
    claims: Json = {};
    strangerKey = false;
    issued = 0;
    /** Ostatni wydany token dostępu; każdy inny serwer odrzuca. */
    access = '';
    refresh = '';
    /** Podmienia odpowiedź punktu tokenów przy odświeżaniu. */
    onRefresh: (() => Promise<Reply | null> | Reply | null) | null = null;
    onRevoke: () => Reply = () => ({});
    /** Wstrzymuje odpowiedź katalogu modeli albo podmienia ją na inną. */
    onModels: (() => Promise<Reply | null> | Reply | null) | null = null;
    /** Publiczny opis serwera logowania. */
    discovery: Json = { jwks_uri: 'https://auth.openai.com/jwks', revocation_endpoint: 'https://auth.openai.com/revoke' };
    /** Kolejne odpowiedzi `/v1/responses`; po wyczerpaniu zwykły tekst. */
    replies: Reply[] = [];
    private codes = new Map<string, { nonce: string; challenge: string; clientId: string; redirect: string }>();
    offline = false;
    /** Żądania, nad którymi atrapa właśnie pracuje; odpowiedź wstrzymana przez test się nie liczy. */
    working = 0;

    count(part: string): number { return this.calls.filter(call => call.url.includes(part)).length; }
    grants(kind: string): number { return this.calls.filter(call => call.body.includes(`grant_type=${kind}`)).length; }

    /** Zgoda w przeglądarce: adres, na który OpenAI odsyła użytkownika. */
    approve(authorizeUrl: string, extra: Record<string, string> = {}): string {
        const query = new URL(authorizeUrl).searchParams;
        const asked = query.get('client_id')!;
        const clientId = asked === 'dynamic_agent_client' ? `oaiapp_${this.codes.size + 1}` : asked;
        const code = `kod-${this.codes.size + 1}`;
        this.codes.set(code, { nonce: query.get('nonce')!, challenge: query.get('code_challenge')!, clientId, redirect: query.get('redirect_uri')! });
        const back = new URLSearchParams({ code, scope: this.scope, state: query.get('state')!, ...(asked === clientId ? {} : { client_id: clientId }), ...extra });
        return `${query.get('redirect_uri')}?${back}`;
    }

    async send(spec: HttpRequestSpec): Promise<HttpResponse> {
        this.calls.push({ url: spec.url, method: spec.method, body: spec.body ?? '', authorization: spec.headers.Authorization, timeoutMs: spec.timeoutMs });
        if (this.offline) throw new Error('brak sieci');
        this.working++;
        const reply = await this.route(spec).finally(() => { this.working--; });
        const text = reply.body ?? '';
        return { status: reply.status ?? 200, headers: reply.headers ?? {}, text, json: <T = unknown>() => JSON.parse(text) as T };
    }

    private async held(hook: (() => Promise<Reply | null> | Reply | null) | null): Promise<Reply | null> {
        this.working--;
        try { return await hook?.() ?? null; } finally { this.working++; }
    }

    private json(body: unknown, status = 200): Reply { return { status, body: JSON.stringify(body) }; }

    private async route(spec: HttpRequestSpec): Promise<Reply> {
        const form = new URLSearchParams(spec.body);
        if (spec.url.endsWith('/.well-known/openid-configuration')) {
            return this.json(this.discovery);
        }
        if (spec.url === 'https://auth.openai.com/jwks') {
            const jwk = await crypto.subtle.exportKey('jwk', (await keyPair).publicKey);
            return this.json({ keys: [{ ...jwk, kid: 'k1' }] });
        }
        if (spec.url === 'https://auth.openai.com/revoke') return this.onRevoke();
        if (spec.url.endsWith('/oauth/token')) return form.get('grant_type') === 'refresh_token' ? this.renew(form) : this.exchange(form);
        if (spec.headers.Authorization !== `Bearer ${this.access}`) return this.json({ error: { message: `Bad token ${spec.headers.Authorization}`, code: 'invalid_token' } }, 401);
        if (spec.url === 'https://api.openai.com/v1/models') return await this.held(this.onModels) ?? this.json(CATALOG);
        if (spec.url === 'https://api.openai.com/v1/responses') return this.replies.shift() ?? { body: textAnswer('Cześć') };
        return { status: 404 };
    }

    private async exchange(form: URLSearchParams): Promise<Reply> {
        const code = form.get('code')!;
        const known = this.codes.get(code);
        this.codes.set(code, undefined as never);
        const digest = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(form.get('code_verifier')!))));
        if (!known || known.challenge !== digest || known.clientId !== form.get('client_id') || known.redirect !== form.get('redirect_uri')) {
            return this.json({ error: 'invalid_grant' }, 400);
        }
        return this.json(await this.tokens(known.clientId, known.nonce));
    }

    private async renew(form: URLSearchParams): Promise<Reply> {
        // O ważności decyduje chwila nadejścia żądania, nawet gdy odpowiedź czeka na później.
        const known = form.get('refresh_token') === this.refresh;
        const special = await this.held(this.onRefresh);
        if (special) return special;
        if (!known) return this.json({ error: { code: 'refresh_token_reused' } }, 400);
        return this.json(await this.tokens(form.get('client_id')!));
    }

    private async tokens(clientId: string, nonce?: string): Promise<Json> {
        this.issued++;
        const seconds = Math.floor(this.now / 1000);
        this.access = await signJwt({ jti: `dostep-${this.issued}`, sub: this.subject });
        this.refresh = `odswiez-tajny-${this.issued}`;
        const id_token = await signJwt({
            iss: 'https://auth.openai.com', aud: clientId, sub: this.subject, email: 'ja@example.com', iat: seconds, exp: seconds + 3600, ...(nonce ? { nonce } : {}), ...this.claims,
        }, this.strangerKey);
        return { access_token: this.access, refresh_token: this.refresh, id_token, token_type: 'Bearer', expires_in: 3600, scope: this.scope };
    }
}

/** Ta sama atrapa jako strumień. */
export class FakeStream implements StreamTransport {
    readonly openai: FakeOpenAi;
    readonly buffered: boolean;
    opens = 0;

    constructor(openai: FakeOpenAi, buffered = false) {
        this.openai = openai;
        this.buffered = buffered;
    }

    async open(spec: HttpRequestSpec, sink: StreamSink, signal: AbortSignal): Promise<StreamOpenResult> {
        this.opens++;
        const response = await this.openai.send(spec);
        if (signal.aborted) throw new Error('przerwane');
        const { status, headers, text } = response;
        const end = (outcome: 'complete' | 'aborted') => sink.onActivity?.({ kind: 'end', status, outcome, chunkCount: 1, byteCount: text.length, elapsedMs: 0 });
        if (status === 200) sink.onChunk(text);
        // Prawdziwy transport komputera odrzuca się, gdy odbiornik przerwał połączenie po znaczniku końca.
        if (signal.aborted) {
            end('aborted');
            throw new Error('przerwane');
        }
        end('complete');
        return { status, headers, body: status === 200 ? '' : text };
    }
}

export class MemoryStore {
    value: string | null = null;
    writes: string[] = [];
    broken = false;
    read(): string | null { return this.value; }
    write(value: string): void {
        if (this.broken) throw new Error('dysk pełny');
        this.value = value;
        this.writes.push(value);
    }
    get record(): Json { return JSON.parse(this.value ?? '{}') as Json; }
}

export interface World {
    openai: FakeOpenAi;
    store: MemoryStore;
    account: ChatGptAccount;
    stream: FakeStream;
    opened: string[];
    timers: Array<{ run: () => void; ms: number; live: boolean }>;
    listener: { open: number; closed: number; callback: CallbackHandler | null };
    /** Drugi obiekt nad tym samym zapisem, jak drugie okno Obsidiana. */
    another(): ChatGptAccount;
    signIn(): Promise<void>;
}

export function world(options: { listen?: boolean; buffered?: boolean } = {}): World {
    const openai = new FakeOpenAi();
    const store = new MemoryStore();
    const stream = new FakeStream(openai, options.buffered);
    const opened: string[] = [];
    const timers: World['timers'] = [];
    const listener: World['listener'] = { open: 0, closed: 0, callback: null };
    let catalog: unknown = null;
    let queue: Promise<unknown> = Promise.resolve();
    const ports: ChatGptAccountPorts = {
        http: openai, store, transport: stream, subtle: crypto.subtle,
        catalog: { read: () => catalog, write: value => { catalog = value; } },
        randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
        now: () => openai.now,
        schedule: (run, ms) => {
            const timer = { run, ms, live: true };
            timers.push(timer);
            return () => { timer.live = false; };
        },
        openBrowser: url => { opened.push(url); },
        listen: options.listen === false ? null : async callback => {
            listener.open++;
            listener.callback = callback;
            return { redirectUri: 'http://127.0.0.1:54321/auth/callback', close: () => { listener.closed++; } };
        },
        exclusive: <T>(run: () => Promise<T>): Promise<T> => {
            const next = queue.then(run);
            queue = next.catch(() => {});
            return next;
        },
    };
    const open = (): ChatGptAccount => {
        const account = new ChatGptAccount(ports);
        servers.set(account, openai);
        return account;
    };
    const account = open();
    return {
        openai, store, account, stream, opened, timers, listener,
        another: open,
        async signIn() {
            await account.session.startSignIn();
            await account.session.submitAddress(openai.approve(opened.at(-1)!));
        },
    };
}

const servers = new WeakMap<ChatGptAccount, FakeOpenAi>();

/** Czeka, aż konto skończy rozmawiać z atrapą w tle (powrót z przeglądarki, pobranie katalogu, spóźnione odświeżenie). */
export async function settled(account: ChatGptAccount): Promise<void> {
    // Podpisywanie tokenów trwa różnie długo, więc patrzymy na pracę atrapy, a nie na zegar.
    for (let quiet = 0; quiet < 2;) {
        await new Promise(resolve => setTimeout(resolve, 5));
        quiet = account.session.view().busy || servers.get(account)!.working ? 0 : quiet + 1;
    }
}
