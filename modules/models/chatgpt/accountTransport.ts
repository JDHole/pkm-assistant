/**
 * Sieć konta ChatGPT: dekoratory, które dokładają token tuż przed wysłaniem.
 *
 * Token istnieje tylko tutaj i w `session.ts`. Model, dostawca, ustawienia i diagnostyka go nie widzą.
 * Po odpowiedzi 401 najwyżej raz bierzemy świeży token i raz ponawiamy żądanie.
 */
import { SseFrames, redactSecretsDeep } from '../../../core/index.js';
import { t } from '../../../core/i18n/index.js';
import { ModelRequestError } from '../ModelRequestError.js';
import type { HttpClient, HttpRequestSpec, HttpResponse, StreamOpenResult, StreamSink, StreamTransport } from '../contracts.js';
import { API_ORIGIN, ChatGptAccountError, MODELS_URL, RESPONSES_URL, asRecord, asText, parseJson } from './protocol.js';
import type { AccountProblem } from './protocol.js';

/** Tyle z sesji potrzebuje sieć. */
export interface TokenSource {
    accessToken(rejected?: string): Promise<string>;
    accountId(): string | null;
}

const PROBLEM_TEXT: Record<AccountProblem, string> = {
    signed_out: 'model.chatgpt.signed_out',
    session_ended: 'model.chatgpt.session_ended',
    plan_off: 'model.chatgpt.plan_off',
    refresh_unavailable: 'model.chatgpt.refresh_unavailable',
    account_changed: 'model.chatgpt.account_changed',
};

/** Błąd konta w kształcie, który `ChatModel` przepuszcza bez zmian: zdanie dla człowieka i stały kod. */
function forConsumer(error: unknown): unknown {
    if (!(error instanceof ChatGptAccountError)) return error;
    return new ModelRequestError({ message: t(PROBLEM_TEXT[error.problem]), code: `chatgpt_${error.problem}`, http_status: null });
}

function withToken(spec: HttpRequestSpec, token: string): HttpRequestSpec {
    if (!spec.url.startsWith(`${API_ORIGIN}/`)) throw new Error('ChatGPT account token is only sent to the OpenAI API');
    return { ...spec, headers: { ...spec.headers, Authorization: `Bearer ${token}` } };
}

/**
 * Token konta, na którym zaczęła się praca. Długa tura przeżywa zmianę konta w Ustawieniach, a dalszy
 * ciąg rozmowy nie może trafić na cudze.
 */
async function tokenOf(owner: string | null, tokens: TokenSource, rejected?: string): Promise<string> {
    const token = await tokens.accessToken(rejected);
    if (tokens.accountId() !== owner) throw new ChatGptAccountError('account_changed');
    return token;
}

function withoutToken(text: string, token: string): string {
    return redactSecretsDeep(text, [token]) as string;
}

/** Stop w czasie czekania na token: obietnica odrzuca się od razu, a żądanie nie wychodzi. */
function unlessAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const abort = (): void => reject(new Error('Aborted while waiting for the ChatGPT account'));
        if (signal.aborted) {
            pending.catch(() => { /* wynik już nikogo nie obchodzi */ });
            abort();
            return;
        }
        signal.addEventListener('abort', abort, { once: true });
        pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
}

export class AccountStreamTransport implements StreamTransport {
    private readonly inner: StreamTransport;
    private readonly tokens: TokenSource;
    private readonly owner: string | null;
    private readonly onSuccess: () => void;

    constructor(inner: StreamTransport, tokens: TokenSource, onSuccess: () => void = () => {}) {
        this.inner = inner;
        this.tokens = tokens;
        this.owner = tokens.accountId();
        this.onSuccess = onSuccess;
    }

    get buffered(): boolean {
        return this.inner.buffered === true;
    }

    async open(spec: HttpRequestSpec, sink: StreamSink, signal: AbortSignal): Promise<StreamOpenResult> {
        // `ChatModel` przerywa połączenie zaraz po znaczniku końca, więc udana tura zwykle kończy się
        // odrzuceniem `open()`; o powodzeniu mówi status w obserwacji, a nie wynik obietnicy.
        const watched: StreamSink = {
            onChunk: text => sink.onChunk(text),
            onActivity: activity => {
                sink.onActivity?.(activity);
                if (activity.kind === 'end' && activity.status === 200) this.onSuccess();
            },
        };
        const token = await this.token(signal);
        let used = token;
        let result = await this.inner.open(withToken(spec, used), watched, signal);
        if (result.status === 401) {
            const refused = { ...result, body: withoutToken(result.body, used) };
            used = await this.token(signal, token);
            // Ten sam token drugi raz dałby tę samą odmowę.
            if (used === token) return refused;
            result = await this.inner.open(withToken(spec, used), watched, signal);
        }
        return { ...result, body: withoutToken(result.body, used) };
    }

    private async token(signal: AbortSignal, rejected?: string): Promise<string> {
        try { return await unlessAborted(tokenOf(this.owner, this.tokens, rejected), signal); } catch (error) { throw forConsumer(error); }
    }
}

/** Zdarzenia strumienia -> końcowy obiekt odpowiedzi, jakby serwer umiał odpowiedzieć bez strumienia. */
export function foldResponseBody(text: string): Record<string, unknown> {
    const frames = new SseFrames();
    const items = new Map<number, unknown>();
    for (const frame of [...frames.feed(text), ...frames.feed('\n\n')]) {
        const event = asRecord(parseJson(frame.data));
        const type = asText(event?.type);
        if (!event) continue;
        if (type === 'response.output_item.done' && typeof event.output_index === 'number') items.set(event.output_index, event.item);
        if (type === 'error') return { error: event.error ?? { message: event.message, code: event.code, param: event.param } };
        if (type === 'response.completed' || type === 'response.failed' || type === 'response.incomplete') {
            const response = { ...asRecord(event.response), status: type.slice('response.'.length) } as Record<string, unknown>;
            if (Array.isArray(response.output) && response.output.length) return response;
            return { ...response, output: [...items.entries()].sort(([a], [b]) => a - b).map(([, item]) => item) };
        }
    }
    // Bez znacznika końca: `parseCompletion` rozpozna brak `status: completed` i zgłosi urwaną odpowiedź.
    return {};
}

export class AccountHttpClient implements HttpClient {
    private readonly inner: HttpClient;
    private readonly tokens: TokenSource;
    private readonly owner: string | null;
    private readonly onCatalog: (body: unknown, owner: string | null) => void;

    constructor(inner: HttpClient, tokens: TokenSource, onCatalog: (body: unknown, owner: string | null) => void = () => {}) {
        this.inner = inner;
        this.tokens = tokens;
        this.owner = tokens.accountId();
        this.onCatalog = onCatalog;
    }

    async send(spec: HttpRequestSpec): Promise<HttpResponse> {
        const token = await this.token();
        let used = token;
        let response = await this.inner.send(withToken(spec, used));
        if (response.status === 401) {
            used = await this.token(token);
            if (used !== token) response = await this.inner.send(withToken(spec, used));
        }
        let text = withoutToken(response.text, used);
        if (response.status === 200 && spec.url === RESPONSES_URL) text = JSON.stringify(foldResponseBody(text));
        if (response.status === 200 && spec.url === MODELS_URL) this.onCatalog(parseJson(text), this.owner);
        return { status: response.status, headers: response.headers, text, json: <T = unknown>() => JSON.parse(text) as T };
    }

    private async token(rejected?: string): Promise<string> {
        try { return await tokenOf(this.owner, this.tokens, rejected); } catch (error) { throw forConsumer(error); }
    }
}
