/**
 * Konto ChatGPT na tym urządzeniu: logowanie, ważny token, wylogowanie.
 *
 * Wszystko, co dotyka świata (sieć, zapis, zegar, losowość, przeglądarka, nasłuch, blokada między
 * oknami), wchodzi portami, więc całość wstaje w gołym Node.
 *
 * Trzy zasady, na których stoi reszta:
 *  1. Token odświeżania jest jednorazowy. Odświeża naraz jeden, a po wejściu do blokady czyta zapis
 *     od nowa, bo inne okno mogło właśnie wymienić parę.
 *  2. Próba logowania żyje obok działającej sesji i podmienia ją dopiero po sprawdzeniu tożsamości.
 *  3. Tokeny, kod i adres logowania nie trafiają do logu ani do treści błędu.
 */
import { log } from '../../../core/utils/Logger.js';
import type { HttpClient, HttpResponse } from '../contracts.js';
import {
    AGENT_NAME, ATTEMPT_TTL_MS, AUTH_TIMEOUT_MS, AUTHORIZE_URL, CALLBACK_PATH, ChatGptAccountError, DISCOVERY_URL, FINAL_REFRESH_CODES,
    ISSUER, PLAN_SCOPE, REFRESH_GIVE_UP_MS, REFRESH_MARGIN_MS, REGISTRATION_CLIENT_ID, RESOURCE, SCOPES, SLEPT_MS, TOKEN_URL,
    asRecord, asText, authErrorCode, base64Url, formBody, parseJson,
} from './protocol.js';
import { unverifiedSubject, verifyIdToken } from './idToken.js';
import { parseRecord } from './record.js';
import type { AccountRecord, AccountRegistration, AccountSession, DeviceStore, SignInAttempt } from './record.js';
import type { CallbackHandler, LoopbackListener } from './loopback.js';

const LOG_SCOPE = 'ChatGPT';
const REVOKE_RETRY_MS: readonly number[] = [1000, 3000];

export interface ChatGptPorts {
    /** Klient bez CORS (`requestUrl`); tą drogą idą wymiana i odświeżanie tokenu. */
    http: HttpClient;
    store: DeviceStore;
    subtle: SubtleCrypto;
    randomBytes(length: number): Uint8Array;
    now: () => number;
    /** Zwraca odwołanie. */
    schedule(run: () => void, ms: number): () => void;
    openBrowser(url: string): void;
    /** `null` = urządzenie nie potrafi nasłuchiwać (telefon); zostaje wklejenie adresu. */
    listen: ((onCallback: CallbackHandler) => Promise<LoopbackListener>) | null;
    /** Sekcja krytyczna wspólna dla okien Obsidiana na tym urządzeniu. */
    exclusive<T>(run: () => Promise<T>): Promise<T>;
}

export type SignInFailure =
    | 'expired' | 'wrong_address' | 'wrong_state' | 'denied' | 'refused' | 'registration' | 'network'
    | 'code_rejected' | 'identity' | 'other_account' | 'storage';

export type AccountStatus =
    | { kind: 'signed_out'; ended: boolean; knownEmail: string | null; known: boolean }
    | { kind: 'signed_in'; email: string | null; plan: boolean };

export interface AccountView {
    status: AccountStatus;
    /** `listener` = powrót odbierze wtyczka, `paste` = użytkownik wkleja adres. */
    attempt: 'listener' | 'paste' | null;
    /** Trwa wymiana kodu albo wylogowanie. */
    busy: boolean;
    failure: SignInFailure | null;
    /** Trwająca próba jest logowaniem na inne konto. */
    otherAccount: boolean;
}

interface LiveAttempt {
    data: SignInAttempt;
    mode: 'listener' | 'paste';
    release(): void;
}

function uuid(bytes: Uint8Array): string {
    const b = Uint8Array.from(bytes);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = [...b].map(byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Adres z paska przeglądarki tak, jak go ludzie wklejają: ze spacjami, bez `http://`, sam ogon po `?`. */
export function parsePastedAddress(text: string): URLSearchParams {
    const compact = text.replace(/\s+/g, '').replace(/^[<"'(]+|[>"')]+$/g, '');
    const tail = compact.includes('?') ? compact.slice(compact.indexOf('?') + 1) : compact;
    return new URLSearchParams(tail.split('#')[0]);
}

export class ChatGptSession {
    private readonly ports: ChatGptPorts;
    private readonly listeners = new Set<() => void>();
    private record: AccountRecord | null = null;
    /** Czysty wpis sprzed pierwszego zapisu; jeden, żeby identyfikator urządzenia się nie zmieniał. */
    private blank: AccountRecord | null = null;
    /** Zapis po odświeżeniu się nie udał: nowa para żyje tylko tu, a na dysku leży zużyta. */
    private unsaved = false;
    private live: LiveAttempt | null = null;
    /** Rośnie przy każdej nowej próbie, anulowaniu i demontażu; spóźniona próba nie ma prawa nic zapisać. */
    private epoch = 0;
    private busy = false;
    private failure: SignInFailure | null = null;
    private refreshing: Promise<string> | null = null;

    constructor(ports: ChatGptPorts) {
        this.ports = ports;
    }

    // ── Stan ────────────────────────────────────────────────────────────────

    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    /** Weź pod uwagę zmianę zrobioną w innym oknie. */
    reload(): void {
        try { this.load(); } catch { /* `status()` pokaże ostatni znany stan */ }
    }

    /** Bez sieci; czyta zapis tylko przy pierwszym pytaniu, bo lista modeli pyta o to przy każdym wierszu. */
    status(): AccountStatus {
        const record = this.known();
        if (!record?.session || !record.registration) {
            const known = record?.registration ?? null;
            return { kind: 'signed_out', ended: record?.ended ?? false, known: !!known, knownEmail: known?.email ?? null };
        }
        return { kind: 'signed_in', email: record.registration.email, plan: record.session.scopes.includes(PLAN_SCOPE) };
    }

    /** Stała nazwa konta dla pamięci modeli. Nie zmienia się przy odświeżeniu tokenu. */
    accountId(): string | null {
        const record = this.known();
        return record?.session && record.registration ? `${record.registration.clientId}:${record.registration.subject}` : null;
    }

    /** Znak bieżącego logowania; `null` = nikt nie jest zalogowany. */
    signInId(): string | null {
        return this.known()?.session?.signInId ?? null;
    }

    view(): AccountView {
        const attempt = this.resumeAttempt();
        return {
            status: this.status(), attempt: this.busy ? null : attempt?.mode ?? null, busy: this.busy, failure: this.failure,
            otherAccount: attempt?.data.otherAccount === true,
        };
    }

    // ── Token ───────────────────────────────────────────────────────────────

    /** Ważny token. `rejected` = token, który serwer właśnie odrzucił, więc trzeba innego. */
    async accessToken(rejected?: string): Promise<string> {
        const session = this.usable(this.load());
        if (this.isFresh(session, rejected)) return session.accessToken;
        this.refreshing ??= this.startRefresh(rejected);
        try { return await this.refreshing; } catch (error) {
            if (!(error instanceof ChatGptAccountError) || error.problem !== 'refresh_unavailable') throw error;
            // Chwilowa awaria: token z zapasu ważności jeszcze działa, a sesji nie wolno skasować.
            const current = this.usable(this.load());
            if (current.accessToken !== rejected && current.expiresAt > this.ports.now()) return current.accessToken;
            throw error;
        }
    }

    private isFresh(session: AccountSession, rejected: string | undefined): boolean {
        return session.accessToken !== rejected && session.expiresAt - this.ports.now() > REFRESH_MARGIN_MS;
    }

    /**
     * Wołacz czeka najwyżej {@link AUTH_TIMEOUT_MS}, ale odświeżenie trwa dalej pod blokadą: serwer mógł
     * już wymienić token, a spóźniona odpowiedź niesie jedyną działającą parę.
     */
    private startRefresh(rejected: string | undefined): Promise<string> {
        const work = this.ports.exclusive(() => this.refresh(rejected));
        const finished = (): void => { this.refreshing = null; };
        void work.then(finished, finished);
        return this.within(AUTH_TIMEOUT_MS, work);
    }

    private usable(record: AccountRecord): AccountSession {
        if (!record.session) throw new ChatGptAccountError(record.ended ? 'session_ended' : 'signed_out');
        if (!record.session.scopes.includes(PLAN_SCOPE)) throw new ChatGptAccountError('plan_off');
        return record.session;
    }

    private async refresh(rejected: string | undefined): Promise<string> {
        const record = this.load();
        const session = this.usable(record);
        const { registration } = record;
        if (this.isFresh(session, rejected)) return session.accessToken;
        if (!session.refreshToken || !registration) return this.endSession(session, false);

        const renewed = this.post(TOKEN_URL, {
            grant_type: 'refresh_token', client_id: registration.clientId, refresh_token: session.refreshToken, resource: RESOURCE,
        }, null).then(
            response => this.acceptRenewed(response, session, registration),
            () => { throw new ChatGptAccountError('refresh_unavailable'); },
        );
        // Blokada nie może czekać bez końca; odpowiedź po tym terminie i tak zapisze `acceptRenewed`.
        return this.within(REFRESH_GIVE_UP_MS, renewed);
    }

    private acceptRenewed(response: HttpResponse, session: AccountSession, registration: AccountRegistration): string {
        const body = asRecord(parseJson(response.text));
        const next = response.status === 200 ? this.sessionFrom(body, session) : null;
        if (!next) {
            const code = authErrorCode(body);
            log.warn(LOG_SCOPE, 'Token refresh failed', { status: response.status, code });
            if (code && FINAL_REFRESH_CODES.has(code)) return this.endSession(session, code === 'invalid_client');
            throw new ChatGptAccountError('refresh_unavailable');
        }
        if (unverifiedSubject(next.idToken) !== registration.subject) next.idToken = session.idToken;

        const latest = this.load();
        // Drugie żądanie z tym samym, zużytym już tokenem potrafi zakończyć sesję przed nadejściem tej odpowiedzi.
        const endedByServer = !latest.session && latest.ended && latest.registration?.clientId === registration.clientId;
        if (latest.session?.refreshToken === session.refreshToken || endedByServer) {
            this.keep({ ...latest, session: next, ended: false });
            return next.accessToken;
        }
        // W czasie odpowiedzi użytkownik się wylogował albo zalogował ponownie: jego zapis wygrywa.
        this.abandon(registration.clientId, next);
        return this.usable(latest).accessToken;
    }

    private within<T>(ms: number, work: Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const cancel = this.after(ms, () => reject(new ChatGptAccountError('refresh_unavailable')));
            void work.then(resolve, reject).finally(cancel);
        });
    }

    /** Zegar odpalony długo po terminie znaczy, że urządzenie spało. Odpowiedź może czekać tuż za nim, więc liczymy od nowa. */
    private after(ms: number, run: () => void): () => void {
        const due = this.ports.now() + ms;
        let cancel = this.ports.schedule(() => {
            if (this.ports.now() - due > SLEPT_MS) cancel = this.after(ms, run);
            else run();
        }, ms);
        return () => cancel();
    }

    private endSession(used: AccountSession, forgetClient: boolean): string {
        const latest = this.load();
        if (latest.session && latest.session.refreshToken !== used.refreshToken) return this.usable(latest).accessToken;
        this.keep({ ...latest, session: null, ended: true, ...(forgetClient ? { registration: null, issuedClientId: null } : {}) });
        throw new ChatGptAccountError('session_ended');
    }

    private sessionFrom(body: Record<string, unknown> | null, previous?: AccountSession): AccountSession | null {
        const accessToken = asText(body?.access_token);
        const idToken = asText(body?.id_token) || previous?.idToken || '';
        if (!body || !accessToken || !idToken) return null;
        const seconds = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600;
        return {
            accessToken, idToken,
            refreshToken: asText(body.refresh_token) || previous?.refreshToken || null,
            expiresAt: this.ports.now() + seconds * 1000,
            // Brak `scope` przy odświeżeniu znaczy "bez zmian"; przy logowaniu nie zakładamy zgody, której nie widać.
            scopes: typeof body.scope === 'string' ? body.scope.split(/\s+/).filter(Boolean) : previous?.scopes ?? [],
            signInId: previous?.signInId ?? base64Url(this.ports.randomBytes(9)),
        };
    }

    // ── Logowanie ───────────────────────────────────────────────────────────

    /** Zaczyna próbę i otwiera przeglądarkę. Poprzednia próba kończy się, działająca sesja zostaje. */
    async startSignIn(options: { otherAccount?: boolean } = {}): Promise<void> {
        const epoch = this.dropAttempt();
        this.failure = null;
        // Porzucona wymiana kodu już nie zgłosi swojego końca.
        this.busy = false;
        let listener: LoopbackListener | null = null;
        try {
            const record = this.load();
            const registration = options.otherAccount ? null : record.registration;
            const secret = (length: number) => base64Url(this.ports.randomBytes(length));
            const verifier = secret(48);
            const challenge = base64Url(new Uint8Array(await this.ports.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
            if (epoch !== this.epoch) return;

            try { listener = await this.ports.listen?.(query => this.receive(epoch, query)) ?? null; } catch {
                log.warn(LOG_SCOPE, 'Local sign-in listener unavailable, falling back to pasting the address');
            }
            if (epoch !== this.epoch) { listener?.close(); return; }

            const attempt: SignInAttempt = {
                state: secret(32), nonce: secret(32), verifier,
                clientId: registration?.clientId ?? (options.otherAccount ? null : record.issuedClientId),
                subject: registration?.subject ?? null,
                otherAccount: options.otherAccount === true,
                redirectUri: listener?.redirectUri ?? `http://127.0.0.1:${this.sparePort()}${CALLBACK_PATH}`,
                expiresAt: this.ports.now() + ATTEMPT_TTL_MS,
            };
            // Zapis przed otwarciem przeglądarki: identyfikator urządzenia ma być trwały już przy pierwszej rejestracji.
            this.keep({ ...this.load(), attempt: listener ? null : attempt }, true);
            this.install(attempt, listener, epoch);
            this.ports.openBrowser(this.authorizeUrl(attempt, record, challenge));
        } catch {
            listener?.close();
            if (epoch !== this.epoch) return;
            this.dropAttempt();
            this.failure = 'storage';
        }
        this.changed();
    }

    cancelSignIn(): void {
        this.dropAttempt();
        this.failure = null;
        this.busy = false;
        this.changed();
    }

    /** Druga droga powrotu: adres wklejony z paska przeglądarki. */
    async submitAddress(text: string): Promise<void> {
        const attempt = this.resumeAttempt();
        if (!attempt) {
            this.failure = 'expired';
            this.changed();
            return;
        }
        await this.finish(this.epoch, parsePastedAddress(text));
    }

    private receive(epoch: number, query: URLSearchParams): boolean {
        if (epoch !== this.epoch || !this.live || query.get('state') !== this.live.data.state) return false;
        void this.finish(epoch, query);
        return true;
    }

    private async finish(epoch: number, query: URLSearchParams): Promise<void> {
        const attempt = this.live?.data;
        if (!attempt || epoch !== this.epoch || this.busy) return;
        // Pomyłka przy wklejaniu nie kończy próby: użytkownik poprawia i wkleja jeszcze raz.
        const reject = (failure: SignInFailure): void => { this.failure = failure; this.changed(); };
        if (!query.has('code') && !query.has('error')) { reject('wrong_address'); return; }
        if (query.get('state') !== attempt.state) { reject('wrong_state'); return; }

        const refused = query.get('error');
        const problem: SignInFailure | null = this.ports.now() > attempt.expiresAt ? 'expired'
            : query.has('iss') && query.get('iss') !== ISSUER ? 'identity'
                : refused ? (refused === 'access_denied' ? 'denied' : 'refused')
                    : this.issuedClient(attempt, query) ? null : 'registration';
        if (problem) { this.dropAttempt(); reject(problem); return; }

        this.failure = null;
        this.busy = true;
        this.changed();
        // Klucze przed wymianą kodu. Brak sieci na tym etapie nie zużywa próby: kod nigdzie jeszcze nie poszedł.
        const jwks = await this.discover('jwks_uri').then(url => this.getJson(url)).catch(() => null);
        if (epoch !== this.epoch) return;
        if (!jwks) { this.busy = false; reject('network'); return; }

        // Od tej linii próba jest zużyta: ten sam powrót drugi raz nic już nie zrobi.
        const claimed = this.dropAttempt();
        const failure = await this.exchange(attempt, query, jwks, claimed).catch(() => 'storage' as const);
        if (claimed !== this.epoch) return;
        this.busy = false;
        this.failure = failure;
        this.changed();
    }

    /** Klient tej próby; `null` = powrót nie niesie tego, którego oczekujemy. */
    private issuedClient(attempt: SignInAttempt, query: URLSearchParams): string | null {
        const returned = query.get('client_id');
        if (attempt.clientId) return !returned || returned === attempt.clientId ? attempt.clientId : null;
        return returned && returned !== REGISTRATION_CLIENT_ID ? returned : null;
    }

    /** `null` = zalogowano (albo próbę w międzyczasie porzucono i nie ma czego zgłaszać). */
    private async exchange(attempt: SignInAttempt, query: URLSearchParams, jwks: unknown, epoch: number): Promise<SignInFailure | null> {
        const clientId = this.issuedClient(attempt, query)!;
        // Przed wymianą kodu: gdyby wymiana padła, następna próba ma użyć tego klienta, a nie zakładać kolejnego.
        if (!attempt.subject) this.keep({ ...this.load(), issuedClientId: clientId }, true);

        let response: HttpResponse;
        try {
            response = await this.post(TOKEN_URL, {
                grant_type: 'authorization_code', client_id: clientId, code: query.get('code') ?? '',
                code_verifier: attempt.verifier, redirect_uri: attempt.redirectUri, resource: RESOURCE,
            });
        } catch {
            return 'network';
        }
        if (response.status !== 200) {
            const code = authErrorCode(parseJson(response.text));
            log.warn(LOG_SCOPE, 'Code exchange failed', { status: response.status, code });
            if (code === 'invalid_client' && epoch === this.epoch) this.keep({ ...this.load(), issuedClientId: null });
            return response.status >= 500 || response.status === 429 ? 'network' : 'code_rejected';
        }
        const session = this.sessionFrom(asRecord(parseJson(response.text)));
        if (!session) return 'identity';
        let saved = false;
        try {
            const identity = await verifyIdToken(session.idToken, jwks, { clientId, nonce: attempt.nonce, now: this.ports.now() }, this.ports.subtle);
            if (!identity) return 'identity';
            if (attempt.subject && identity.subject !== attempt.subject) return 'other_account';
            if (epoch !== this.epoch) return null;
            // Bez blokady: mogłoby ją trzymać wiszące odświeżenie, a ono i tak rozpozna zmieniony zapis.
            this.keep({
                ...this.load(), session, ended: false, issuedClientId: null, attempt: null,
                registration: { clientId, subject: identity.subject, email: identity.email },
            }, true);
            saved = true;
            return null;
        } finally {
            if (!saved) this.abandon(clientId, session);
        }
    }

    private authorizeUrl(attempt: SignInAttempt, record: AccountRecord, challenge: string): string {
        const returning = attempt.subject ? record : null;
        const planOff = !!returning?.session && !returning.session.scopes.includes(PLAN_SCOPE);
        return `${AUTHORIZE_URL}?${formBody({
            client_id: attempt.clientId ?? REGISTRATION_CLIENT_ID,
            ...(attempt.clientId ? {} : { agent_name_hint: AGENT_NAME }),
            ext_agent_host_id: record.hostId,
            ...(returning?.session ? { id_token_hint: returning.session.idToken } : {}),
            ...(returning?.registration?.email ? { login_hint: returning.registration.email } : {}),
            // Bez tego ponowne logowanie wróciłoby od razu z tą samą odmową zgody na plan.
            ...(planOff ? { prompt: 'consent' } : {}),
            response_type: 'code', redirect_uri: attempt.redirectUri, scope: SCOPES, resource: RESOURCE,
            state: attempt.state, nonce: attempt.nonce, code_challenge_method: 'S256', code_challenge: challenge,
        })}`;
    }

    private install(data: SignInAttempt, listener: LoopbackListener | null, epoch: number): void {
        const cancelTimer = this.ports.schedule(() => {
            if (epoch !== this.epoch) return;
            this.dropAttempt();
            this.busy = false;
            this.failure = 'expired';
            this.changed();
        }, Math.max(0, data.expiresAt - this.ports.now()));
        this.live = { data, mode: listener ? 'listener' : 'paste', release: () => { cancelTimer(); listener?.close(); } };
    }

    /** Próba z wklejaniem przeżywa ubicie Obsidiana w tle, więc odtwarzamy ją z zapisu. */
    private resumeAttempt(): LiveAttempt | null {
        if (this.live || this.busy) return this.live;
        const saved = this.known()?.attempt;
        if (saved && saved.expiresAt > this.ports.now()) this.install(saved, null, this.epoch);
        return this.live;
    }

    private dropAttempt(): number {
        this.live?.release();
        this.live = null;
        if (this.record?.attempt) {
            try { this.keep({ ...this.load(), attempt: null }); } catch { /* próba i tak ma termin ważności */ }
        }
        return ++this.epoch;
    }

    private sparePort(): number {
        const [high, low] = this.ports.randomBytes(2);
        return 49152 + ((high << 8 | low) % 16384);
    }

    // ── Wylogowanie i koniec ────────────────────────────────────────────────

    /** `false` = wylogowano tutaj, ale OpenAI nie potwierdziło odwołania dostępu. */
    async signOut(): Promise<boolean> {
        const epoch = this.dropAttempt();
        this.failure = null;
        this.busy = true;
        this.changed();
        try {
            // Bez blokady: mogłoby ją trzymać wiszące odświeżenie. Parę, którą ono przyniesie, odwoła `acceptRenewed`.
            const record = this.load();
            const { session, registration } = record;
            const confirmed = session?.refreshToken && registration ? this.revoke(registration.clientId, session.refreshToken) : true;
            // Klient i identyfikator urządzenia zostają: następne logowanie ma wrócić do tej samej rejestracji.
            this.keep({ ...record, session: null, ended: false }, true);
            return await confirmed;
        } finally {
            if (epoch === this.epoch) this.busy = false;
            this.changed();
        }
    }

    /** Wydana sesja, której nie zapisujemy, żyłaby po stronie OpenAI jeszcze miesiąc. Odwołujemy ją w tle. */
    private abandon(clientId: string, session: AccountSession): void {
        if (session.refreshToken) void this.revoke(clientId, session.refreshToken);
    }

    /** Nie wiemy, czy odwołanie jednej sesji klienta nie zamyka w OpenAI pozostałych, więc przy innej działającej milczymy. */
    private wouldRiskLiveSession(clientId: string, refreshToken: string): boolean {
        const { session, registration } = this.load();
        return !!session && registration?.clientId === clientId && session.refreshToken !== refreshToken;
    }

    private async revoke(clientId: string, refreshToken: string): Promise<boolean> {
        for (let attempt = 0; ; attempt++) {
            try {
                const url = await this.discover('revocation_endpoint');
                // Tuż przed każdym wysłaniem, bo w czasie ponowień użytkownik mógł się zalogować.
                if (this.wouldRiskLiveSession(clientId, refreshToken)) return false;
                const response = await this.post(url, {
                    token: refreshToken, token_type_hint: 'refresh_token', client_id: clientId,
                });
                if (response.status === 200) return true;
                if (response.status < 500) return false;
            } catch { /* sieć: spróbujemy jeszcze raz */ }
            if (attempt >= REVOKE_RETRY_MS.length) return false;
            await new Promise<void>(resolve => { this.ports.schedule(resolve, REVOKE_RETRY_MS[attempt]); });
        }
    }

    /** Zamyka nasłuch i zegary. Trwające odświeżenie ma się dokończyć, bo stary token jest już zużyty. */
    dispose(): void {
        this.live?.release();
        this.live = null;
        this.epoch++;
        this.listeners.clear();
    }

    // ── Sieć i zapis ────────────────────────────────────────────────────────

    /** `timeoutMs: null` = o czasie decyduje wołacz, bo limit klienta wyrzuciłby spóźnioną odpowiedź. */
    private post(url: string, fields: Record<string, string>, timeoutMs: number | null = AUTH_TIMEOUT_MS): Promise<HttpResponse> {
        return this.ports.http.send({
            url, method: 'POST', body: formBody(fields), ...(timeoutMs === null ? {} : { timeoutMs }),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        });
    }

    private async getJson(url: string): Promise<unknown> {
        const response = await this.ports.http.send({ url, method: 'GET', headers: { Accept: 'application/json' }, timeoutMs: AUTH_TIMEOUT_MS });
        const body = response.status === 200 ? parseJson(response.text) : null;
        if (!body) throw new Error('Unreadable response from OpenAI');
        return body;
    }

    /** Adres z publicznego opisu serwera. Obcego adresu nie przyjmujemy: poszedłby tam token. */
    private async discover(field: 'jwks_uri' | 'revocation_endpoint'): Promise<string> {
        const url = asText(asRecord(await this.getJson(DISCOVERY_URL))?.[field]);
        if (!url.startsWith(`${ISSUER}/`)) throw new Error('Unexpected address in the OpenAI server description');
        return url;
    }

    private known(): AccountRecord | null {
        if (this.record) return this.record;
        try { this.record = parseRecord(this.ports.store.read()); } catch {
            log.warn(LOG_SCOPE, 'Device storage unreadable');
        }
        return this.record;
    }

    /** Świeży odczyt: inne okno mogło zmienić zapis. Błąd odczytu leci dalej, żeby nie nadpisać czegoś, czego nie widać. */
    private load(): AccountRecord {
        if (this.unsaved && this.record) return this.record;
        const wasSignedIn = !!this.record?.session;
        this.record = parseRecord(this.ports.store.read()) ?? (this.blank ??= {
            version: 1, hostId: `urn:uuid:${uuid(this.ports.randomBytes(16))}`, registration: null,
            issuedClientId: null, session: null, ended: false, attempt: null,
        });
        // Zalogowano w innym oknie: powód wcześniejszej porażki jest nieaktualny.
        if (this.record.session && !wasSignedIn) this.failure = null;
        return this.record;
    }

    private keep(record: AccountRecord, mustSave = false): void {
        const before = this.record;
        this.record = record;
        try {
            this.ports.store.write(JSON.stringify(record));
            this.unsaved = false;
        } catch (error) {
            if (mustSave) {
                this.record = before;
                throw error;
            }
            // Stary token odświeżania jest już zużyty, więc nowa para żyje w pamięci do końca sesji Obsidiana.
            this.unsaved = true;
            log.warn(LOG_SCOPE, 'Device storage rejected the account record; keeping it in memory');
        }
        if (before?.session !== record.session) this.changed();
    }

    private changed(): void {
        for (const listener of [...this.listeners]) {
            try { listener(); } catch { /* odbiorca nie ma prawa zatrzymać logowania */ }
        }
    }
}
