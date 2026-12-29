/**
 * `modules/models/ChatModel.ts` - model czatu: JEDYNY obiekt, jaki reszta pluginu trzyma
 * w ręku po stronie modeli.
 *
 * Dostawca tłumaczy kształty (żądanie → HTTP, ramki → zdarzenia). Model robi resztę:
 * pilnuje kolejki do platform lokalnych, składa zdarzenia w jedną odpowiedź, rozstrzyga
 * turę na jeden z trzech sposobów, prowadzi politykę 429 i wykonuje Stop tak, żeby nikt
 * po drugiej stronie nie został z wiszącą promisą.
 *
 * ODPOWIEDZIALNOŚCI (kontrakt, nie implementacja):
 *  • bramka równoległości platform lokalnych + priorytet biletu,
 *  • odroczone zwolnienie slotu przez statyczny seam `scheduleGateRelease`,
 *  • trzy wyjścia streamu: sentinel / domknięcie bez sentinela / błąd,
 *  • polityka 429: backoff wykładniczy, `Retry-After`, sufit `STREAM_MAX_RETRIES`, budzik
 *    po Stopie - transport tylko ujawnia `status` i `headers`,
 *  • tor `complete()` i emulacja streamu dla `streamMode === 'complete'`,
 *  • semantyka Stopu: jednorazowy uchwyt odrzucenia, bezwarunkowe przerwanie transportu,
 *    `StreamAbortError` / `GateCancelledError`,
 *  • `listModels()`: brak sieci → PUSTA tablica, nigdy wyjątek.
 *
 * CZEGO TU NIE MA: technicznych powiadomień, bo notka przy każdej zmianie modelu to szum na
 * ekranie usera. Jedyna notka mówi, że rozmowa nie mieści się w oknie modelu (`refusesOverflow`).
 */
import { log } from '../../core/utils/Logger.js';
import { hostWindow, maskSensitiveData, normalizeError, redactSecretsDeep, redactSecretValues, STREAM_TRANSPORT_TIMEOUT_MS } from '../../core/index.js';
import { t } from '../../core/i18n/index.js';
import { STREAM_MAX_RETRIES, STREAM_RETRY_BASE_DELAY_MS, TOOL_CALL_MAX_INDEX } from './contracts.js';
import { ModelRequestError } from './ModelRequestError.js';
import {
    bezMyslenia, bezStreszczenia, kluczModelu, modelOdmowilMyslenia, modelOdmowilStreszczenia, pierwszaOdmowaOkna, zadaMyslenia,
    zapamietajOdmoweMyslenia, zapamietajOdmoweStreszczenia,
} from './thinkingRefusals.js';
import type {
    ChatModelDeps,
    ChatProvider,
    ChatRequest,
    GateCancelledError,
    GateTicket,
    HttpClient,
    HttpRequestSpec,
    ModelInfo,
    ModelStreamActivity,
    ModelSettingsBag,
    NormalizedError,
    NoticeLike,
    OpenAiCompletion,
    OpenAiToolCall,
    ProviderContext,
    ProviderId,
    RequestGateLike,
    StreamAbortError,
    StreamEvent,
    StreamHandlers,
    StreamSink,
    StreamTransport,
} from './contracts.js';

/** Etykieta modułu w logu - jedna, żeby dało się filtrować po niej wszystkie zdarzenia modelu. */
const LOG_SCOPE = 'ChatModel';

/** Ile ms wisi komunikat o za małym oknie: kilka zdań, które widać raz. */
const OVERFLOW_NOTICE_MS = 15_000;

/** Widełki pojemności bramki platform lokalnych. */
const GATE_LIMIT_MIN = 1;
const GATE_LIMIT_MAX = 10;

/** Jak skończyła się JEDNA próba otwarcia strumienia. */
type AttemptOutcome =
    | { kind: 'settled' }
    | { kind: 'retry'; error: NormalizedError; delayMs: number | null }
    | { kind: 'without_thinking' }
    | { kind: 'without_summary' }
    | { kind: 'overflow'; window: string | null; message: string };

/** Co zamyka turę od strony dekodera. */
type TurnEnd =
    | { kind: 'done' }
    | { kind: 'error'; error: NormalizedError };

interface RequestOwner {
    readonly epoch: number;
    readonly requestId: string;
    readonly startedAt: number;
    settled: boolean;
    admitted: boolean;
    cancelled: false | 'stop' | 'superseded';
    releaseScheduled: boolean;
    ticket: GateTicket | null;
    controller: AbortController | null;
    retryWake?: () => void;
    reject?: (err: unknown) => void;
    cancelPromise: Promise<void>;
    cancelResolve: () => void;
    counts: { transportChunks: number; transportBytes: number; contentChars: number; reasoningChars: number; toolEvents: number };
    status: number | null;
    transportOutcome: 'complete' | 'aborted' | 'timeout' | 'error' | null;
    attempt: number;
    activity?: (event: ModelStreamActivity['event']) => void;
    activityEvents: Set<ModelStreamActivity['event']>;
    parseWarningEmitted: boolean;
    terminalActivity: 'completed' | 'cancelled' | 'failed' | null;
}

function newRequestId(): string {
    return hostWindow.crypto?.randomUUID?.() ?? `pkm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** Pusty, ale poprawny snapshot. `usage` jest PUSTYM obiektem - sygnał „estymuj" dla pętli. */
function emptyCompletion(): OpenAiCompletion {
    return {
        choices: [{ index: 0, message: { role: 'assistant', content: '' } }],
        usage: {},
    };
}

/**
 * Płytka kopia snapshotu z rozdzielonymi zagnieżdżeniami, których dotyka akumulacja.
 * Potrzebna, bo `decoder.finish()` domyka rezerwę parsera myślenia i nie ma prawa zmutować
 * obiektu, który poszedł już do `handlers.chunk`.
 */
function cloneCompletion(src: OpenAiCompletion): OpenAiCompletion {
    const choice = src.choices[0];
    const message = { ...choice.message };
    if (Array.isArray(message.tool_calls)) {
        message.tool_calls = message.tool_calls.map(call => ({
            ...call,
            function: { ...call.function },
        }));
    }
    return {
        ...src,
        choices: [{ ...choice, message }, ...src.choices.slice(1)],
        usage: { ...src.usage },
    };
}

/** Slot `tool_calls` wybiera INDEKS, nie kolejność; indeks spoza widełek ląduje w slocie 0. */
function toolCallSlot(message: OpenAiCompletion['choices'][number]['message'], index: number): OpenAiToolCall {
    const safe = Number.isInteger(index) && index >= 0 && index < TOOL_CALL_MAX_INDEX ? index : 0;
    if (!Array.isArray(message.tool_calls)) message.tool_calls = [];
    const calls = message.tool_calls;
    let slot = calls[safe];
    if (!slot) {
        slot = { id: '', type: 'function', function: { name: '', arguments: '' } };
        calls[safe] = slot;
    }
    return slot;
}

/**
 * Nazwa narzędzia w slocie po dołożeniu kolejnego fragmentu.
 *
 * Nazwa AKUMULUJE SIĘ tak samo jak argumenty - nie nadpisuje. Powód jest jeden i konkretny:
 * DeepSeek Reasoner potrafi wypchnąć DWA wywołania na TYM SAMYM indeksie (`read` z własnymi
 * argumentami, zaraz po nim `list` z własnymi). Przy nadpisaniu zostaje jedno wywołanie
 * o nazwie DRUGIEGO i sklejonych argumentach obu - pierwsze narzędzie znika po cichu, a to,
 * które zostało, dostaje ciało `{…}{…}`. Przy sklejaniu powstaje `readlist` + `{…}{…}`,
 * czyli DOKŁADNIE kształt, który rozkleja kanon pętli
 * (`splitConcatenatedToolCalls` + `_decomposeToolName` w `modules/agent-loop`), i oba
 * narzędzia wykonują się poprawnie. Strażnik end-to-end: scenariusz harnessa
 * `10_sklejone_tool_calls`.
 *
 * ⚠️ Powtórzenie TEJ SAMEJ nazwy w kolejnej delcie (są serwery kształtu OpenAI, które wysyłają
 * ją przy każdej porcji) NIE dokleja się drugi raz - inaczej `read` + `read` dałoby `readread`.
 */
function mergeToolName(previous: unknown, incoming: string): string {
    const before = typeof previous === 'string' ? previous : '';
    if (before === '' || before === incoming) return incoming;
    return before + incoming;
}

/**
 * Nanosi zdarzenia dekodera na snapshot i mówi, czy tura ma się na nich skończyć.
 * To JEDYNE miejsce, w którym język zdarzeń zamienia się w kształt kanoniczny.
 */
function applyEvents(snapshot: OpenAiCompletion, events: readonly StreamEvent[]): { end: TurnEnd | null; visible: boolean } {
    const choice = snapshot.choices[0];
    const message = choice.message;
    let end: TurnEnd | null = null;
    let visible = false;

    for (const event of events) {
        switch (event.type) {
            case 'text':
                message.content = `${typeof message.content === 'string' ? message.content : ''}${event.delta}`;
                visible = true;
                break;
            case 'reasoning':
                // Pole POWSTAJE dopiero przy pierwszej delcie - brak myślenia to brak pola.
                message.reasoning_content = `${message.reasoning_content ?? ''}${event.delta}`;
                visible = true;
                break;
            case 'tool_call': {
                const slot = toolCallSlot(message, event.index);
                if (event.id !== undefined) slot.id = event.id;
                // Nazwa AKUMULUJE SIĘ (patrz `mergeToolName`) - nadpisanie gubiło wywołanie,
                // gdy dostawca wypchnął dwa narzędzia na tym samym indeksie.
                if (event.name !== undefined) slot.function.name = mergeToolName(slot.function.name, event.name);
                if (event.argumentsDelta !== undefined) {
                    const previous = typeof slot.function.arguments === 'string' ? slot.function.arguments : '';
                    slot.function.arguments = previous + event.argumentsDelta;
                }
                visible = true;
                break;
            }
            case 'usage':
                // MERGE, nigdy nadpisanie całości: Anthropic przysyła usage w dwóch ratach.
                snapshot.usage = { ...snapshot.usage, ...event.usage };
                break;
            case 'done':
                choice.finish_reason = event.finishReason ?? null;
                if (!end) end = { kind: 'done' };
                break;
            case 'error':
                end = { kind: 'error', error: event.error };
                break;
        }
    }

    return { end, visible };
}

/** `Retry-After` w sekundach (RFC 9110 §10.2.3). Data zamiast liczby → ignorujemy. */
function retryAfterMs(headers: Record<string, string> | undefined): number | null {
    if (!headers) return null;
    for (const [name, value] of Object.entries(headers)) {
        if (name.toLowerCase() !== 'retry-after') continue;
        const seconds = Number(String(value).trim());
        if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
        return null;
    }
    return null;
}

/**
 * Błąd padu strumienia zbudowany PRZEZ NAS, nie z obiektu transportu.
 *
 * Gdy serwer nie odpisał ani bajta, do normalizacji nie wolno podać żądania ani
 * zdarzenia transportu - poszłyby tam nagłówki, a w nich klucz API. Stąd własne, krótkie
 * zdanie i zachowany `http_status`.
 */
function bodilessStreamError(status: number): NormalizedError {
    const reason = status > 0 ? `Stream error (HTTP ${status})` : 'Stream error (no response)';
    return normalizeError(reason, status > 0 ? status : null);
}

/**
 * Ciało błędu od dostawcy → jeden kształt. Nieparsowalne ciało nie może rzucić.
 *
 * Gałąź JSON redaguje PRZED normalizacją: `normalizeError` tnie `message` do
 * `MAX_ERROR_MESSAGE_LENGTH` znaków, a klucz siedzący dokładnie na granicy cięcia wyszedłby
 * przecięty na pół, gdyby redakcja czekała na gotowy `NormalizedError` (`redactSecretValues`
 * dopasowuje CAŁY sekret, więc połówki by nie złapała). `redactSecretsDeep` idzie więc po
 * SUROWYM sparsowanym obiekcie jako pierwsza warstwa; `redactSecretValues` po nim jest
 * idempotentna (sekret już zniknął) i zostaje jako obrona w głąb dla pól, do których
 * `normalizeError` sięga poza `message`.
 *
 * Dwie warstwy sekretu na WYJŚCIU, niezależnie od tego, którą gałąź (JSON / nieparsowalny
 * tekst) ciało wzięło, w TEJ kolejności: najpierw redakcja PO WARTOŚCI (klucz NAPRAWDĘ użyty
 * w tym żądaniu, `secrets`), potem maska WZORCEM (`maskSensitiveData` - kształt znanego klucza
 * albo nazwa pola, na tekście, w którym sekret już jest `[REDACTED]`). `_maskValue`
 * (`core/security/SensitiveDataGuard.ts`) zostawia token `[REDACTED]` bez zmian, więc ta
 * kolejność nie zjada go drugi raz.
 */
function errorFromBody(body: string, status: number, secrets: readonly string[]): NormalizedError {
    const raw = typeof body === 'string' ? body.trim() : '';
    if (!raw) return bodilessStreamError(status);
    try {
        const parsed = normalizeError(redactSecretsDeep(JSON.parse(raw), secrets), status > 0 ? status : null);
        const redacted = redactSecretValues(parsed, secrets);
        return { ...redacted, message: maskSensitiveData(redacted.message) };
    } catch {
        // Ciało, którego nie da się wyparsować, bywa stroną błędu proxy - a te potrafią
        // odbić NASZE nagłówki. Redakcja idzie na PEŁNYM, nieuciętym ciele - klucz siedzący
        // na granicy cięcia (znak 500) nie ma prawa wyjść nawet połówką, gdyby ucięcie
        // najpierw rozerwało go na dwie części.
        const redactedRaw = redactSecretValues({ message: raw, code: 'UNKNOWN', http_status: null }, secrets).message;
        const masked = maskSensitiveData(redactedRaw.slice(0, 500));
        return normalizeError(masked, status > 0 ? status : null);
    }
}

/**
 * Czy to jest już rozliczony błąd, którego NIE WOLNO przerabiać.
 *
 * Trzy rodziny: gotowy {@link NormalizedError} (goły obiekt - taki właśnie kształt widzi
 * pętla), instancja {@link ModelRequestError} (TEN SAM kształt, tyle że `throw`-owalny jako
 * prawdziwy `Error` - patrz `only-throw-error` w pięciu miejscach `_completeOnce`) oraz
 * znaczniki Stopu (`_aborted`) i anulowania w kolejce (`_queueCancelled`), które niosą sens
 * ponad treścią i po normalizacji przestałyby działać.
 *
 * ⚠️ `ModelRequestError` JEST `instanceof Error` - bez jawnego sprawdzenia niżej wpadłaby
 * w gałąź „nierozliczone" i `toConsumerError` odczytałby z niej goły `.message`, gubiąc
 * `code`/`details`/`http_status` przy KAŻDYM powtórnym przejściu przez tę funkcję (np. gdy
 * `_emulateStream` łapie błąd `_completeOnce` i normalizuje go DRUGI RAZ).
 */
function isSettledError(e: unknown): boolean {
    if (!e || typeof e !== 'object') return false;
    if (e instanceof ModelRequestError) return true;
    const bag = e as { _aborted?: boolean; _superseded?: boolean; _queueCancelled?: boolean; message?: unknown };
    if (bag._aborted === true || bag._superseded === true || bag._queueCancelled === true) return true;
    return !(e instanceof Error) && typeof bag.message === 'string';
}

/**
 * Granica normalizacji: cokolwiek wyleci z dostawcy albo z sieci, do konsumenta wychodzi
 * jednym kształtem i BEZ sekretu w treści (komunikat `fetch` potrafi nieść cały adres).
 * Błąd już rozliczony ({@link isSettledError}) przechodzi nietknięty.
 */
function toConsumerError(e: unknown, fallback = 'Stream error (no response)'): NormalizedError {
    if (isSettledError(e)) return e as NormalizedError;
    const text = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
    const safe = maskSensitiveData(text).trim();
    const normalized = normalizeError(safe || fallback);
    // Preserve only the transport's public reason, never its raw cause or request.
    if (e instanceof Error && e.name === 'HttpTransportError' && 'code' in e
        && (e.code === 'transport' || e.code === 'timeout')) {
        normalized.code = e.code;
    }
    return normalized;
}

export class ChatModel {
    /** Tania nazwa modelu do logów/trace. */
    readonly modelKey: string;
    /** Identyfikator modelu u dostawcy. */
    readonly modelId: string;
    readonly providerId: ProviderId;
    /** Ten sam katalog w RAM, którego adapter używa przy serializacji; bez I/O. */
    get models(): ModelInfo[] | undefined {
        return this._ctx.models;
    }

    /** Odpowiedź przychodzi w całości na końcu, więc cisza w trakcie nie jest zawieszeniem. */
    get answersAtOnce(): boolean {
        return this._transport.buffered === true;
    }

    /** `'streaming'` między wejściem na slot bramki a rozstrzygnięciem tury. */
    state: 'idle' | 'streaming' = 'idle';

    /**
     * Priorytet biletu bramki. BRAK POLA = 1 („to główny czat").
     * `modules/tools/DelegateTool.ts` zbija ŚWIEŻEJ instancji suba `_gatePriority = 0`.
     */
    _gatePriority = 1;

    /**
     * Seam testowy budzika okna backoffu 429. Istnieje tylko wtedy, gdy tura
     * faktycznie czeka na ponowienie.
     */
    _retryWake?: () => void;

    /** Produkcyjny cooldown zwolnienia slotu - DOKŁADNIE 150 ms. */
    static GATE_RELEASE_COOLDOWN_MS = 150;

    private readonly _provider: ChatProvider;
    private readonly _ctx: ProviderContext;
    private readonly _http: HttpClient;
    private readonly _transport: StreamTransport;
    private readonly _gate: RequestGateLike;
    private readonly _settings: ModelSettingsBag;
    private readonly _notices: NoticeLike | undefined;

    /**
     * Bilet bieżącej tury, ustawiany DOPIERO PO wejściu na slot. Pole jest
     * obserwowane przez testy jako dowód, że stream faktycznie zajął slot - stąd nazwa
     * z podkreśleniem, mimo że w produkcji nikt go nie czyta.
     */
    /** Legacy test seam, now a view of the active request's owned ticket. */
    get _gateTicket(): GateTicket | null {
        return this._activeOwner?.admitted ? this._activeOwner.ticket : null;
    }

    /**
     * Bilet toru BEZ strumienia. Osobne pole od biletu właściciela streamu,
     * bo `complete()` bywa wołane na instancji, na której AKURAT BIEGNIE tura strumienia
     * (`ChatModel` nie jest concurrent-safe, ale nikt tego wołaczom nie zabrania).
     * Wcześniej `complete()` zerowało `_gateTicket` biegnącej tury - a ta zwalnia slot
     * właśnie przez to pole, więc na platformie lokalnej (pojemność 1) slot zostawał
     * zajęty na zawsze i kolejka stawała. Tor bez strumienia rozlicza dziś WYŁĄCZNIE
     * własny bilet i nie dotyka ani jednego pola cudzej tury.
     */
    private _completeTicket: GateTicket | null = null;

    private _activeOwner: RequestOwner | null = null;
    private _epoch = 0;

    constructor(deps: ChatModelDeps) {
        if (!deps || typeof deps !== 'object') {
            throw new Error('ChatModel: brak zależności — model powstaje wyłącznie z pełnego zestawu deps.');
        }
        if (!deps.provider) throw new Error('ChatModel: brak zależności `provider` (dostawca platformy).');
        if (!deps.http) throw new Error('ChatModel: brak zależności `http` (klient HTTP bez strumienia).');
        if (!deps.transport) throw new Error('ChatModel: brak zależności `transport` (transport strumienia).');
        if (!deps.gate) throw new Error('ChatModel: brak zależności `gate` (bramka równoległości).');

        this._provider = deps.provider.forContext?.(deps.ctx) ?? deps.provider;
        this._ctx = deps.ctx;
        this._http = deps.http;
        this._transport = deps.transport;
        this._gate = deps.gate;
        this._settings = deps.settings ?? {};
        this._notices = deps.notices;

        this.modelId = String(deps.ctx?.modelId ?? '');
        this.modelKey = this.modelId;
        this.providerId = this._provider.info?.id;
    }

    // ───────────────────────────────────────────────────────────────────────────
    // Powierzchnia publiczna
    // ───────────────────────────────────────────────────────────────────────────

    /**
     * Strumień. Rozstrzyga się na trzy sposoby:
     * 1. sentinel platformy (zdarzenie `done` dekodera) - pełna treść, zero ostrzeżeń;
     * 2. domknięcie transportu przy HTTP 200 BEZ sentinela - `stream.closed_without_sentinel`
     *    + `handlers.done` + resolve tym, co przyszło; przy ZEROWEJ treści REJECT zdaniem;
     * 3. błąd - `handlers.error` ORAZ odrzucenie promisy TYM SAMYM obiektem.
     *
     * Sentinel przybyły RAZEM z domknięciem połączenia WYGRYWA: decyzja o „zamknięciu bez
     * sentinela" jest odroczona o jedno makrozadanie.
     *
     * @param req Żądanie w kształcie kanonicznym (OpenAI chat).
     * @param handlers Podzbiór handlerów; wszystkie są opcjonalne.
     */
    stream(req: ChatRequest, handlers: StreamHandlers = {}): Promise<OpenAiCompletion> {
        let resolveOuter!: (value: OpenAiCompletion) => void;
        let rejectOuter!: (err: unknown) => void;
        const turn = new Promise<OpenAiCompletion>((resolve, reject) => {
            resolveOuter = resolve;
            rejectOuter = reject;
        });

        const previousOwner = this._activeOwner;

        let cancelResolve!: () => void;
        const cancelPromise = new Promise<void>(resolve => { cancelResolve = resolve; });
        const owner: RequestOwner = {
            epoch: ++this._epoch,
            requestId: newRequestId(),
            startedAt: Date.now(),
            settled: false,
            admitted: false,
            cancelled: false,
            releaseScheduled: false,
            ticket: null,
            controller: null,
            cancelPromise,
            cancelResolve,
            counts: { transportChunks: 0, transportBytes: 0, contentChars: 0, reasoningChars: 0, toolEvents: 0 },
            status: null,
            transportOutcome: null,
            attempt: 0,
            activityEvents: new Set(),
            parseWarningEmitted: false,
            terminalActivity: null,
        };
        owner.activity = event => this._activity(handlers, owner, event);

        // Slot bramki zwalniamy PRZED rozstrzygnięciem promisy: konsument, który obudzi się
        // na `await`, ma zastać kolejkę już rozliczoną (a nie zwolnioną mikrozadanie później).
        const settleOk = (value: OpenAiCompletion): void => {
            if (owner.settled) return;
            owner.settled = true;
            owner.reject = undefined;
            if (this._activeOwner === owner) this.state = 'idle';
            this._releaseOwner(owner);
            this._activity(handlers, owner, 'completed');
            resolveOuter(value);
        };
        const settleErr = (err: unknown): void => {
            if (owner.settled) return;
            owner.settled = true;
            owner.reject = undefined;
            if (this._activeOwner === owner) this.state = 'idle';
            this._releaseOwner(owner);
            owner.activity?.(owner.cancelled ? 'cancelled' : 'failed');
            rejectOuter(err);
        };

        // Instalujemy nowego właściciela PRZED callbackami anulowania poprzedniej tury.
        // Callback może wejść w stream() ponownie: ta późniejsza tura ma wtedy przerwać
        // także tego właściciela, zanim zdąży wziąć bilet albo otworzyć sieć.
        owner.reject = settleErr;
        this._activeOwner = owner;
        this.state = 'idle';
        this._retryWake = undefined;
        this._supersedeRunningTurn(previousOwner);
        if (owner.settled || owner.cancelled) return turn;

        // Bilet bierzemy SYNCHRONICZNIE: `stopStream()` wywołany w tej samej turze pętli
        // zdarzeń musi mieć co anulować (bilet stojący w kolejce). Wybuch bramki (albo
        // dostawcy przy liczeniu jej pojemności) NIE MOŻE wylecieć synchronicznie - pętla
        // łapie ten błąd wyłącznie na odrzuceniu promisy i na `handlers.error`.
        let ticket: GateTicket;
        try {
            ticket = this._gate.acquireSlot(this._gateKey(), this._streamGateLimit(), { priority: this._gatePriority });
        } catch (e) {
            const err = toConsumerError(e, 'Nie udało się wejść do kolejki żądań modelu.');
            this._callHandler(() => handlers.error?.(err));
            settleErr(err);
            return turn;
        }
        owner.ticket = ticket;
        this._activity(handlers, owner, 'queued');

        void this._runTurn(owner, req, handlers, ticket, settleOk, settleErr);
        return turn;
    }

    /**
     * Tor BEZ strumienia. Idzie przez `deps.http`, czyta ciało jako JSON
     * i oddaje kształt kanoniczny. Błąd dostawcy jest NORMALIZOWANY, nie rzucany surowo.
     *
     * Bramka obowiązuje tak samo jak w torze strumieniowym - inaczej most lokalny
     * dostawałby żądania poza kolejką.
     */
    async complete(req: ChatRequest): Promise<OpenAiCompletion> {
        const ticket = this._gate.acquireSlot(this._gateKey(), this._streamGateLimit(), { priority: this._gatePriority });
        this._completeTicket = ticket;
        // Stan wjazdu trzymamy LOKALNIE, nie na polu instancji: dwa równoległe `complete()`
        // mają się rozliczyć każde swoim biletem, a nie ostatnim zapisanym.
        let admitted = false;
        try {
            admitted = await ticket.admitted;
            if (!admitted) throw this._gateCancelledError();
            return await this._completeOnce(req);
        } finally {
            if (this._completeTicket === ticket) this._completeTicket = null;
            // Bilet, który nigdy nie wjechał na slot, nie ma czego zwalniać - jego drogą
            // jest `cancel()`. Zwolnienie idzie z tym samym cooldownem co w torze strumienia.
            if (admitted) {
                const cls = this._class();
                cls.scheduleGateRelease(() => {
                    try { ticket.release(); } catch { /* release jest idempotentne, ale bramka bywa podmieniona */ }
                }, cls.GATE_RELEASE_COOLDOWN_MS);
            }
        }
    }

    /**
     * TWARDY Stop z zewnątrz.
     *
     * Kolejność jest kontraktem: najpierw budzimy okno backoffu 429 (po Stopie NIE wolno
     * polecieć kolejnemu, PŁATNEMU żądaniu), potem zwalniamy/anulujemy bilet bramki, potem
     * przerywamy transport, a na końcu zużywamy JEDNORAZOWY uchwyt odrzucenia. Odrzucenie
     * idzie łańcuchem mikrozadań - synchroniczny budzik pętli ma dalej wygrywać swój wyścig.
     */
    stopStream(): void {
        // Tor complete() jest niezależny: może czekać, gdy nie istnieje żadna tura streamu.
        // cancel() nie rusza już przyjętego biletu - takie HTTP rozliczy się samo.
        if (this._completeTicket) {
            try { this._completeTicket.cancel(); } catch { /* bilet mógł już zejść */ }
        }
        const owner = this._activeOwner;
        if (!owner) return;
        owner.cancelled ||= 'stop';
        owner.cancelResolve();

        // 1. Okno backoffu - obudź, żeby pętla ponowień zobaczyła anulowanie.
        const wake = owner.retryWake;
        owner.retryWake = undefined;
        this._retryWake = undefined;
        if (wake) {
            try { wake(); } catch { /* budzik nie ma prawa wywrócić Stopu */ }
        }

        // 2. Bilet: trzymający slot zwalniamy z cooldownem, czekający w kolejce anulujemy.
        if (owner.admitted) {
            this._releaseOwner(owner);
        } else if (owner.ticket) {
            try { owner.ticket.cancel(); } catch { /* bilet mógł już zejść */ }
        }

        // 3. Przerwanie transportu jest BEZWARUNKOWE - także przy powtórnym Stopie.
        this._signalAbort(owner);

        // 4. Wynik admission rozróżni anulowanie w kolejce od już zajętego slotu.
        // Bez biletu (reentrant Stop przy supersesji) odrzucamy bez czekania na admission.
        const reject = owner.admitted || !owner.ticket ? owner.reject : undefined;
        this._activityForActive(owner, 'cancelled');
        owner.reject = undefined;
        if (!reject) return;
        const err = this._abortError();
        void Promise.resolve().then(() => { reject(err); });
    }

    /**
     * Lista modeli dostawcy (dropdown Ustawień).
     *
     * Brak sieci → PUSTA tablica, nigdy wyjątek. Wołanie bez `await` z UI nie może zostawić
     * nieobsłużonego odrzucenia - dlatego cała treść siedzi w `try`.
     *
     * @param _refresh Zachowane dla wołaczy z UI; katalog i tak jest pobierany za każdym razem.
     */
    async listModels(_refresh?: boolean): Promise<ModelInfo[]> {
        try {
            const models = await this._provider.listModels(this._ctx, this._http);
            // Dostawcy zwracają [] także przy błędzie sieci. Nie kasuj ostatniej
            // dostępnej wiedzy; pusty wynik nadal oddaj wołaczowi jak dotychczas.
            if (Array.isArray(models) && models.length > 0) this._ctx.models = models;
            return Array.isArray(models) ? models : [];
        } catch (e) {
            log.debug(LOG_SCOPE, 'listModels: katalog modeli niedostępny', { provider: this.providerId, reason: maskSensitiveData(String((e as Error)?.message ?? e)) });
            return [];
        }
    }

    /**
     * Pojemność bramki platformy tego modelu (0 = brak bramki/chmura).
     * Konsument: `DelegateTool._resolveTaskConcurrency`.
     */
    _streamGateLimit(): number {
        if (!this._provider.info?.local) return 0;
        const raw = this._settings?.pkmAssistant?.limits?.local_platform_max_concurrent;
        const value = Number(raw);
        if (!Number.isFinite(value) || value < GATE_LIMIT_MIN) return GATE_LIMIT_MIN;
        return Math.min(GATE_LIMIT_MAX, Math.floor(value));
    }

    /**
     * Seam odroczenia zwolnienia slotu. `ms` MUSI pochodzić ze stałej klasy
     * (podklasa nadpisująca `GATE_RELEASE_COOLDOWN_MS` zmienia planowany odstęp), a dopóki
     * callback nie odpali, następny stream NIE dostaje slotu.
     */
    static scheduleGateRelease(fn: () => void, ms: number): void {
        hostWindow.setTimeout(fn, ms);
    }

    /**
     * Seam odroczenia PONOWIENIA po 429. Dostaje kolejno `STREAM_RETRY_BASE_DELAY_MS`,
     * ×2, ×4 - chyba że odpowiedź niosła `Retry-After`, który wygrywa nad backoffem.
     */
    static scheduleRetry(fn: () => void, ms: number): void {
        hostWindow.setTimeout(fn, ms);
    }

    // ───────────────────────────────────────────────────────────────────────────
    // Tura
    // ───────────────────────────────────────────────────────────────────────────

    /** Klasa TEJ instancji - statyczne seamy i stałe czyta się przez nią, nie przez `ChatModel`. */
    private _class(): typeof ChatModel {
        return this.constructor as typeof ChatModel;
    }

    private _cutOffError(): NormalizedError {
        return { message: this._text('model.answer_cut_off'), code: 'stream_incomplete', http_status: null };
    }

    /** Klucz bramki = nazwa platformy. Różne platformy = różne, niezależne kolejki. */
    private _gateKey(): string {
        return String(this._provider.info?.id ?? 'unknown');
    }

    private _text(key: string): string {
        const language = this._settings?.pkmAssistant?.language;
        return t(key, undefined, typeof language === 'string' ? language : undefined);
    }

    /** Odrzucenie po Stopie użytkownika - instancja `Error` ze znacznikiem `_aborted`. */
    private _abortError(superseded = false): StreamAbortError {
        const message = superseded
            ? 'Poprzednia tura tego modelu została przerwana przez nowe żądanie na tej samej instancji.'
            : this._text('model.stream_aborted');
        const err = new Error(message) as StreamAbortError;
        err._aborted = true;
        if (superseded) err._superseded = true;
        return err;
    }

    /** Odrzucenie biletu anulowanego W KOLEJCE - inna ścieżka niż Stop biegnącego streamu. */
    private _gateCancelledError(): GateCancelledError {
        const err = new Error(`Request do platformy ${this._gateKey()} anulowany w kolejce.`) as GateCancelledError;
        err._queueCancelled = true;
        return err;
    }

    private _signalAbort(owner: RequestOwner | null = this._activeOwner): void {
        const controller = owner?.controller;
        if (!controller) return;
        if (controller.signal.aborted) {
            // Powtórny Stop: sygnał jest już zgaszony, ale przerwanie transportu ma być
            // BEZWARUNKOWE - konsument sygnału musi zobaczyć każde wywołanie.
            try { controller.signal.dispatchEvent(new Event('abort')); } catch { /* środowisko bez dispatchEvent */ }
            return;
        }
        try { controller.abort(); } catch { /* kontroler mógł już zejść */ }
    }

    /**
     * Zwolnienie slotu jest ODROCZONE i wykonywane RAZ na turę.
     * Bilet, który nigdy nie wjechał na slot, nie ma czego zwalniać - jego drogą jest
     * `cancel()`, nie `release()`.
     */
    private _releaseOwner(owner: RequestOwner): void {
        const ticket = owner.ticket;
        if (!ticket || !owner.admitted || owner.releaseScheduled) return;
        owner.releaseScheduled = true;
        const cls = this._class();
        cls.scheduleGateRelease(() => {
            try { ticket.release(); } catch { /* release jest idempotentne */ }
        }, cls.GATE_RELEASE_COOLDOWN_MS);
    }

    private _activity(handlers: StreamHandlers, owner: RequestOwner, event: ModelStreamActivity['event']): void {
        if (owner.terminalActivity) return;
        if (event === 'completed' || event === 'cancelled' || event === 'failed') {
            // Stop, settlement i finally mogą zbiec się dla tego samego requestu.
            owner.terminalActivity = event;
        } else if (owner.cancelled || owner.settled || this._activeOwner !== owner) {
            return;
        }
        if (event === 'transport' || event === 'content' || event === 'reasoning' || event === 'tool') {
            if (owner.activityEvents.has(event)) return;
            owner.activityEvents.add(event);
        }
        try {
            log.debug(LOG_SCOPE, 'stream.activity', {
                event,
                requestId: owner.requestId,
                attempt: owner.attempt,
                elapsedMs: Math.max(0, Date.now() - owner.startedAt),
                provider: this.providerId,
                completionMode: this._provider.info?.streamMode ?? 'unknown',
                status: owner.status,
                outcome: owner.transportOutcome,
                counts: { ...owner.counts },
            });
            handlers.activity?.({
                event,
                requestId: owner.requestId,
                attempt: owner.attempt,
                elapsedMs: Math.max(0, Date.now() - owner.startedAt),
                counts: { ...owner.counts },
            });
        } catch { /* telemetry cannot affect request settlement */ }
    }

    private _activityForActive(owner: RequestOwner, event: ModelStreamActivity['event']): void {
        owner.activity?.(event);
    }

    /**
     * Domyka turę, która jeszcze biegnie, gdy na TEJ SAMEJ instancji rusza następna.
     *
     * Stan tury (bilet, uchwyt odrzucenia, kontroler przerwania) żyje na polach, więc druga
     * tura i tak by go nadpisała - bez tego pierwsza promisa nie miałaby już kto rozstrzygnąć
     * i konsument wisiałby na `await` do końca świata. Rozliczamy więc starą turę uczciwie:
     * przerwanie transportu, zwolnienie/anulowanie biletu i odrzucenie ZDANIEM.
     *
     * To siatka bezpieczeństwa, nie zaproszenie: właściwą drogą do równoległości są OSOBNE
     * instancje (`modelResolver` pomija cache dla ról sub i na żądanie dla `main`).
     *
     * Ścieżka jest bliźniacza do Stopu: ubijamy turę Z ZEWNĄTRZ, więc rozstrzygamy PROMISĘ,
     * a `handlers.error` starej tury zostawiamy w spokoju (tak samo jak `stopStream()`).
     * Odrzucenie leci SYNCHRONICZNIE i jest związane wyłącznie ze starym właścicielem;
     * spóźniony wynik admission odda jego bilet w finally.
     */
    private _supersedeRunningTurn(owner: RequestOwner | null): void {
        if (!owner || owner.settled) return;

        const reject = owner.reject;
        owner.cancelled ||= 'superseded';
        owner.cancelResolve();
        owner.activity?.('cancelled');
        const wake = owner.retryWake;
        owner.retryWake = undefined;
        if (wake) {
            try { wake(); } catch { /* budzik nie ma prawa wywrócić supersesji */ }
        }

        this._signalAbort(owner);
        if (owner.admitted) {
            this._releaseOwner(owner);
        } else if (owner.ticket) {
            try { owner.ticket.cancel(); } catch { /* bilet mógł już zejść */ }
        }

        if (!reject) return;

        const err = this._abortError(owner.cancelled === 'superseded');
        log.debug(LOG_SCOPE, 'poprzednia tura przykryta nowym żądaniem', { provider: this.providerId });
        // Reject jest związany ze starym ownerem i nie może rozliczyć nowszej tury.
        reject(err);
    }

    /** Handler konsumenta nie ma prawa wywrócić tury - jego wyjątek to jego sprawa. */
    private _callHandler(fn: (() => void) | undefined): void {
        if (!fn) return;
        try { fn(); } catch (e) {
            log.debug(LOG_SCOPE, 'handler konsumenta rzucił — tura leci dalej', String((e as Error)?.message ?? e));
        }
    }

    /** Sukces awaituje done; Stop/supersesja odwiązuje ownera od trzymanego callbacku. */
    private async _callDone(owner: RequestOwner, handlers: StreamHandlers, response: OpenAiCompletion): Promise<void> {
        if (!handlers.done || owner.settled || owner.cancelled) return;
        try { await Promise.race([handlers.done(response), owner.cancelPromise]); } catch (e) {
            log.debug(LOG_SCOPE, 'handlers.done rzucił — odpowiedź i tak wraca', String((e as Error)?.message ?? e));
        }
    }

    private async _runTurn(
        owner: RequestOwner,
        req: ChatRequest,
        handlers: StreamHandlers,
        ticket: GateTicket,
        settleOk: (value: OpenAiCompletion) => void,
        settleErr: (err: unknown) => void,
    ): Promise<void> {
        try {
            const admitted = await ticket.admitted;
            // Bramka mogła zająć slot synchronicznie, przed Stopem i wznowieniem await.
            // Faktyczny wynik zapisujemy także dla już rozliczonego ownera: finally musi
            // oddać jego własny bilet, nigdy bilet nowszej tury.
            owner.admitted = admitted;
            if (owner.settled) return;
            if (!admitted) {
                const err = owner.cancelled === 'superseded' ? this._abortError(true) : this._gateCancelledError();
                if (owner.cancelled !== 'superseded') this._callHandler(() => handlers.error?.(err));
                settleErr(err);
                return;
            }
            if (owner.cancelled) {
                settleErr(this._abortError(owner.cancelled === 'superseded'));
                return;
            }

            if (this._activeOwner === owner) this.state = 'streaming';
            owner.reject = settleErr;
            this._callHandler(() => handlers.gate_admitted?.());
            if (owner.settled || owner.cancelled) return;
            this._activity(handlers, owner, 'admitted');
            if (owner.settled || owner.cancelled) return;

            const info = this._provider.info;
            if (info?.streamMode === 'complete' || info?.streaming === false) {
                await Promise.race([
                    this._emulateStream(owner, req, handlers, settleOk, settleErr),
                    owner.cancelPromise,
                ]);
            } else {
                await this._streamWithRetries(owner, req, handlers, settleOk, settleErr);
            }
        } catch (e) {
            if (owner.settled || owner.cancelled) return;
            const err = toConsumerError(e);
            this._callHandler(() => handlers.error?.(err));
            settleErr(err);
        } finally {
            this._releaseOwner(owner);
        }
    }

    /**
     * Emulacja strumienia dla dostawcy bez użytecznego streamu (xAI/CORS): jedno wywołanie
     * bez strumienia, cała treść jako jeden chunk, potem AWAITOWANE `done` i resolve.
     */
    private async _emulateStream(
        owner: RequestOwner,
        req: ChatRequest,
        handlers: StreamHandlers,
        settleOk: (value: OpenAiCompletion) => void,
        settleErr: (err: unknown) => void,
    ): Promise<void> {
        if (owner.settled || owner.cancelled) return;
        let response: OpenAiCompletion;
        try {
            response = await this._completeOnce(req);
        } catch (e) {
            if (owner.settled || owner.cancelled) return;
            const err = toConsumerError(e);
            this._callHandler(() => handlers.error?.(err));
            settleErr(err);
            return;
        }

        if (owner.settled || owner.cancelled) return;
        if (response.error) {
            const err = response.error;
            this._callHandler(() => handlers.error?.(err));
            settleErr(err);
            return;
        }

        const message = response.choices[0]?.message;
        if (message) {
            owner.counts.contentChars = typeof message.content === 'string' ? message.content.length
                : Array.isArray(message.content) ? message.content.reduce((sum, block) => sum + (typeof block.text === 'string' ? block.text.length : 0), 0) : 0;
            owner.counts.reasoningChars = message.reasoning_content?.length ?? 0;
            owner.counts.toolEvents = message.tool_calls?.length ?? 0;
        }
        if (owner.counts.contentChars) this._activityForActive(owner, 'content');
        if (owner.settled || owner.cancelled) return;
        if (owner.counts.reasoningChars) this._activityForActive(owner, 'reasoning');
        if (owner.settled || owner.cancelled) return;
        if (owner.counts.toolEvents) this._activityForActive(owner, 'tool');
        if (owner.settled || owner.cancelled) return;
        this._callHandler(() => handlers.chunk?.(response));
        if (owner.settled || owner.cancelled) return;
        await this._callDone(owner, handlers, response);
        if (owner.settled || owner.cancelled) return;
        settleOk(response);
    }

    /**
     * Jedno wywołanie toru bez strumienia - bez bramki, bo bramkę trzyma wołacz.
     *
     * Z tej metody wychodzi WYŁĄCZNIE {@link ModelRequestError} (kształt {@link NormalizedError},
     * `throw`-owalny jako prawdziwy `Error` - `@typescript-eslint/only-throw-error`): pad sieci,
     * wybuch dostawcy przy składaniu żądania i nieczytelne ciało wyglądają dla konsumenta
     * tak samo jak błąd zwrócony przez API. Surowy `Error` z `fetch` bywa niesie adres,
     * a w nim klucz - stąd maska na granicy.
     */
    private async _completeOnce(req: ChatRequest): Promise<OpenAiCompletion> {
        let spec: HttpRequestSpec;
        try {
            spec = this._provider.buildRequest(req, this._ctx, false);
        } catch (e) {
            throw new ModelRequestError(toConsumerError(e, 'Nie udało się złożyć żądania do modelu.'));
        }

        let response: Awaited<ReturnType<HttpClient['send']>>;
        try {
            response = await this._http.send(spec);
        } catch (e) {
            throw new ModelRequestError(toConsumerError(e, 'Model nie odpowiedział (brak połączenia).'));
        }

        if (response.status >= 400) throw new ModelRequestError(errorFromBody(response.text, response.status, this._requestSecrets()));

        let body: unknown;
        try {
            body = response.json();
        } catch {
            throw new ModelRequestError(normalizeError('Model oddał odpowiedź, której nie da się odczytać jako JSON.', response.status));
        }

        let completion: OpenAiCompletion;
        try {
            completion = this._provider.parseCompletion(body, req, this._ctx);
        } catch (e) {
            throw new ModelRequestError(toConsumerError(e, 'Nie udało się odczytać odpowiedzi modelu.'));
        }
        // Pół odpowiedzi nie może wejść do pamięci ani streszczenia jako cała.
        if (completion.error && this._provider.info?.endsOnlyWithSentinel) throw new ModelRequestError(completion.error);
        return completion;
    }

    /**
     * Pętla ponowień po 429: próba początkowa + `STREAM_MAX_RETRIES` ponowień, backoff
     * wykładniczy od `STREAM_RETRY_BASE_DELAY_MS`, `Retry-After` ma pierwszeństwo.
     * Po wyczerpaniu sufitu tura ODRZUCA się błędem 429, a nie leci kolejne żądanie.
     * Odmowa trybu myślenia przez dostawcę to osobne, jednorazowe ponowienie bez pól myślenia:
     * bez backoffu i poza sufitem 429. Żądanie bez myślenia nie może już jej wywołać, więc pętla
     * się nie zapętla. Tak samo odmowa samego streszczenia myślenia (siła zostaje) i odmowa z powodu
     * za małego okna: jedno ponowienie z `allowTruncation`.
     * Wszystkie przychodzą ze statusem błędu, zanim pojawi się treść, więc ponowienie niczego nie podwaja.
     */
    private async _streamWithRetries(
        owner: RequestOwner,
        req: ChatRequest,
        handlers: StreamHandlers,
        settleOk: (value: OpenAiCompletion) => void,
        settleErr: (err: unknown) => void,
    ): Promise<void> {
        const klucz = kluczModelu(this._gateKey(), this._ctx.endpoint, req.model ?? this._ctx.modelId);
        const logDane = { provider: this._gateKey(), model: req.model ?? this._ctx.modelId };
        // Model, który już odmówił myślenia, dostaje żądanie bez niego od razu.
        if (zadaMyslenia(req) && modelOdmowilMyslenia(klucz)) {
            log.debug(LOG_SCOPE, 'stream.thinking_skipped', logDane);
            req = bezMyslenia(req);
        }
        // Dostawca prosi o streszczenie sam, więc nie pytamy, czy chciał go wołacz.
        if (modelOdmowilStreszczenia(klucz)) {
            log.debug(LOG_SCOPE, 'stream.thinking_summary_skipped', logDane);
            req = bezStreszczenia(req);
        }
        // Numer próby w telemetrii rośnie przy każdym żądaniu; sufit 429 liczy osobny licznik.
        let proba = 0;
        let ponowienia429 = 0;
        for (;;) {
            if (owner.cancelled || owner.settled) return;

            owner.attempt = proba++;
            const outcome = await this._streamAttempt(owner, req, handlers, settleOk, settleErr);
            if (owner.cancelled || owner.settled || outcome.kind === 'settled') return;

            if (outcome.kind === 'without_thinking') {
                zapamietajOdmoweMyslenia(klucz);
                log.info(LOG_SCOPE, 'stream.thinking_refused_retry', logDane);
                req = bezMyslenia(req);
                continue;
            }

            if (outcome.kind === 'without_summary') {
                zapamietajOdmoweStreszczenia(klucz);
                log.info(LOG_SCOPE, 'stream.thinking_summary_refused_retry', logDane);
                req = bezStreszczenia(req);
                continue;
            }

            if (outcome.kind === 'overflow') {
                if (pierwszaOdmowaOkna(klucz, outcome.window)) {
                    log.info(LOG_SCOPE, 'stream.overflow_retry', { ...logDane, window: outcome.window });
                    this._notices?.show(outcome.message, { timeout: OVERFLOW_NOTICE_MS });
                }
                req = { ...req, allowTruncation: true };
                continue;
            }

            if (ponowienia429 === STREAM_MAX_RETRIES) {
                this._failTurn(handlers, settleErr, outcome.error);
                return;
            }

            const backoff = STREAM_RETRY_BASE_DELAY_MS * Math.pow(2, ponowienia429);
            ponowienia429++;
            await this._waitBeforeRetry(owner, outcome.delayMs ?? backoff);
            if (owner.cancelled || owner.settled) return;
        }
    }

    /** Okno backoffu z hakiem budzenia - po Stopie NIE leci kolejne, płatne żądanie. */
    private _waitBeforeRetry(owner: RequestOwner, ms: number): Promise<void> {
        return new Promise<void>(resolve => {
            let fired = false;
            const wake = (): void => {
                if (fired) return;
                fired = true;
                owner.retryWake = undefined;
                if (this._activeOwner === owner) this._retryWake = undefined;
                resolve();
            };
            owner.retryWake = wake;
            if (this._activeOwner === owner) this._retryWake = wake;
            this._class().scheduleRetry(wake, ms);
        });
    }

    private _failTurn(handlers: StreamHandlers, settleErr: (err: unknown) => void, err: NormalizedError): void {
        this._callHandler(() => handlers.error?.(err));
        settleErr(err);
    }

    /**
     * Sekrety znane TEJ instancji (klucz użyty w żądaniu) - redakcja po wartości w
     * `errorFromBody`. `.trim()` na wyjściu, bo nagłówek żądania idzie po trim (`buildHeaders`
     * w dostawcach) - klucz z końcową nową linią w ustawieniach nie ma prawa przestać się
     * redagować tylko dlatego, że w treści błędu wraca już bez tego ogona.
     */
    private _requestSecrets(): readonly string[] {
        const key = this._ctx.apiKey?.trim();
        return key ? [key] : [];
    }

    /**
     * JEDNA próba otwarcia strumienia.
     *
     * Tura kończy się albo z sinka (sentinel / błąd w paśmie - transport może wtedy nadal
     * wisieć), albo ze zwrotki `open()`. Dlatego obie drogi są tu ścigane, a nie czekane
     * po kolei.
     */
    private async _streamAttempt(
        owner: RequestOwner,
        req: ChatRequest,
        handlers: StreamHandlers,
        settleOk: (value: OpenAiCompletion) => void,
        settleErr: (err: unknown) => void,
    ): Promise<AttemptOutcome> {
        const decoder = this._provider.createStreamDecoder(req, this._ctx);
        const snapshot = emptyCompletion();
        const controller = new AbortController();
        owner.controller = controller;

        let decided = false;
        let streamEnd: TurnEnd | null = null;
        let settleEnd!: (end: TurnEnd) => void;
        const ended = new Promise<TurnEnd>(resolve => { settleEnd = resolve; });
        const decide = (end: TurnEnd): void => {
            if (decided) return;
            decided = true;
            settleEnd(end);
        };

        const sink: StreamSink = {
            onActivity: activity => {
                if ((owner.settled || owner.cancelled) && activity.kind !== 'end') return;
                if (activity.kind === 'chunk') {
                    owner.counts.transportChunks += 1;
                    owner.counts.transportBytes += activity.byteLength;
                } else if (activity.kind === 'response') {
                    owner.status = activity.status;
                } else {
                    owner.status = activity.status;
                    owner.transportOutcome = activity.outcome;
                    let outcome: 'completed' | 'aborted' | 'error';
                    if (owner.cancelled && owner.terminalActivity !== 'completed') outcome = 'aborted';
                    else if (streamEnd?.kind === 'done') outcome = 'completed';
                    else if (streamEnd?.kind === 'error') outcome = 'error';
                    else if (activity.outcome === 'aborted') outcome = 'aborted';
                    // Transport reports `complete` even when reading an HTTP error body fails.
                    else if (activity.outcome === 'error' || activity.outcome === 'timeout' || activity.status !== 200) outcome = 'error';
                    else outcome = 'completed';
                    log.debug(LOG_SCOPE, 'stream.transport_end', {
                        requestId: owner.requestId,
                        attempt: owner.attempt,
                        provider: this.providerId,
                        status: activity.status,
                        outcome,
                        chunkCount: activity.chunkCount,
                        byteCount: activity.byteCount,
                        elapsedMs: activity.elapsedMs,
                    });
                }
                if (activity.kind === 'chunk') this._activityForActive(owner, 'transport');
            },
            onChunk: (text: string): void => {
                if (decided || owner.settled || owner.cancelled) return;
                const droppedBefore = decoder.droppedFrames ?? 0;
                let events: StreamEvent[] = [];
                let threw = false;
                try {
                    events = decoder.feed(text) ?? [];
                } catch {
                    threw = true;
                }

                // Ostrzegamy WYŁĄCZNIE o porcji, której dekoder nie umiał przeczytać:
                // rzucił albo zgłosił wyrzuconą ramkę. Sama pustka po `feed()` znaczy tyle,
                // że ramka jeszcze nie dojechała ALBO nie niosła nic widocznego - u OpenAI
                // to pierwsza (`delta:{role}`) i przedostatnia (`finish_reason`) ramka tury,
                // więc dawna heurystyka robiła 2 fałszywe alarmy na turę w logu usera.
                if ((threw || (decoder.droppedFrames ?? 0) > droppedBefore) && !owner.parseWarningEmitted) {
                    owner.parseWarningEmitted = true;
                    log.warn(LOG_SCOPE, 'stream.chunk_parse_failed', {
                        provider: this.providerId,
                        requestId: owner.requestId,
                        frameCount: owner.counts.transportChunks,
                        byteCount: owner.counts.transportBytes,
                    });
                }

                if (events.length === 0) return;

                const { end, visible } = applyEvents(snapshot, events);
                this._observeSemanticEvents(owner, events, visible && (!end || end.kind === 'done'));
                if (owner.settled || owner.cancelled) return;
                if (visible && (!end || end.kind === 'done')) {
                    this._callHandler(() => handlers.chunk?.(snapshot));
                    if (owner.settled || owner.cancelled) return;
                }
                if (end) {
                    streamEnd = end;
                    decide(end);
                    try { controller.abort(); } catch { /* terminal reader cleanup is best effort */ }
                }
            },
        };

        const spec: HttpRequestSpec = {
            ...this._provider.buildRequest(req, this._ctx, true),
        };
        if (spec.timeoutMs === undefined) spec.timeoutMs = STREAM_TRANSPORT_TIMEOUT_MS;

        const opened = this._transport.open(spec, sink, controller.signal).then(
            result => ({ kind: 'open' as const, result }),
            // `unknown`, nie domyślne `any`: transport może odrzucić czymkolwiek, a `toConsumerError`
            // i tak przyjmuje wszystko - bez tej adnotacji `any` przeciekałby dalej po cichu.
            (error: unknown) => ({ kind: 'openError' as const, error }),
        );

        const race = await Promise.race([
            ended.then(end => ({ kind: 'end' as const, end })),
            opened,
            owner.cancelPromise.then(() => ({ kind: 'cancel' as const })),
        ]);

        if (owner.settled || owner.cancelled || race.kind === 'cancel') return { kind: 'settled' };

        if (race.kind === 'end') {
            await this._finishTurn(owner, decoder, snapshot, race.end, handlers, settleOk, settleErr);
            return { kind: 'settled' };
        }

        if (race.kind === 'openError') {
            if (owner.settled || owner.cancelled) return { kind: 'settled' };
            const err = toConsumerError(race.error);
            this._failTurn(handlers, settleErr, err);
            return { kind: 'settled' };
        }

        const { status, headers, body } = race.result;

        if (status === 429 && !this._provider.isFinalRefusal?.(status, body)) {
            return { kind: 'retry', error: errorFromBody(body, 429, this._requestSecrets()), delayMs: retryAfterMs(headers) };
        }

        if (status !== 200 && zadaMyslenia(req) && this._provider.refusesThinking?.(status, body)) {
            return { kind: 'without_thinking' };
        }

        if (status !== 200 && !req.withoutThinkingSummary && this._provider.refusesThinkingSummary?.(status, body)) {
            return { kind: 'without_summary' };
        }

        const overflow = status !== 200 && !req.allowTruncation
            ? this._provider.refusesOverflow?.(status, body, req.model ?? this._ctx.modelId)
            : null;
        if (overflow) return { kind: 'overflow', ...overflow };

        if (status !== 200) {
            const err = body && body.trim() ? errorFromBody(body, status, this._requestSecrets()) : bodilessStreamError(status);
            this._failTurn(handlers, settleErr, err);
            return { kind: 'settled' };
        }

        // Sentinel przybyły RAZEM z domknięciem ciała WYGRYWA - decyzję o trzecim wyjściu
        // odraczamy o jedno makrozadanie, żeby ostatnia porcja zdążyła przejść przez dekoder.
        await new Promise<void>(resolve => { hostWindow.setTimeout(resolve, 0); });

        if (decided) {
            await this._finishTurn(owner, decoder, snapshot, await ended, handlers, settleOk, settleErr);
            return { kind: 'settled' };
        }
        if (owner.settled || owner.cancelled) return { kind: 'settled' };

        decided = true;
        await this._closeWithoutSentinel(owner, decoder, snapshot, handlers, settleOk, settleErr);
        return { kind: 'settled' };
    }

    /** Counts feed and finish deltas once; each semantic observer may cancel this owner. */
    private _observeSemanticEvents(owner: RequestOwner, events: StreamEvent[], notify: boolean): void {
        let hasContent = false;
        let hasReasoning = false;
        let hasTool = false;
        for (const event of events) {
            if (event.type === 'text') {
                owner.counts.contentChars += event.delta.length;
                hasContent = true;
            } else if (event.type === 'reasoning') {
                owner.counts.reasoningChars += event.delta.length;
                hasReasoning = true;
            } else if (event.type === 'tool_call') {
                owner.counts.toolEvents++;
                hasTool = true;
            }
        }
        if (!notify) return;
        if (hasContent) this._activityForActive(owner, 'content');
        if (owner.settled || owner.cancelled) return;
        if (hasReasoning) this._activityForActive(owner, 'reasoning');
        if (owner.settled || owner.cancelled) return;
        if (hasTool) this._activityForActive(owner, 'tool');
    }

    /** Zdarzenia domykające dekodera - rezerwa parsera myślenia nie ma prawa rzucić. */
    private _finishDecoder(decoder: { finish(): StreamEvent[] }): StreamEvent[] {
        try {
            return decoder.finish() ?? [];
        } catch (e) {
            log.debug(LOG_SCOPE, 'decoder.finish rzucił — domykamy tym, co jest', String((e as Error)?.message ?? e));
            return [];
        }
    }

    /**
     * Buduje FINALNĄ odpowiedź: kopia snapshotu + zdarzenia z `finish()`.
     * Kopia jest obowiązkowa - `finish()` nie może zmutować obiektu, który poszedł już
     * do `handlers.chunk`.
     */
    private _sealSnapshot(owner: RequestOwner, decoder: { finish(): StreamEvent[] }, snapshot: OpenAiCompletion): OpenAiCompletion {
        const final = cloneCompletion(snapshot);
        const events = this._finishDecoder(decoder);
        const { end, visible } = applyEvents(final, events);
        this._observeSemanticEvents(owner, events, visible && (!end || end.kind === 'done'));
        // Rollback niedomkniętego `<think>` kasuje myślenie, a nie zeruje go pustym stringiem.
        if (final.choices[0].message.reasoning_content === '') delete final.choices[0].message.reasoning_content;
        return final;
    }

    private async _finishTurn(
        owner: RequestOwner,
        decoder: { finish(): StreamEvent[] },
        snapshot: OpenAiCompletion,
        end: TurnEnd,
        handlers: StreamHandlers,
        settleOk: (value: OpenAiCompletion) => void,
        settleErr: (err: unknown) => void,
    ): Promise<void> {
        if (owner.settled || owner.cancelled) return;
        if (end.kind === 'error') {
            this._finishDecoder(decoder);
            this._failTurn(handlers, settleErr, end.error);
            return;
        }
        const final = this._sealSnapshot(owner, decoder, snapshot);
        if (owner.settled || owner.cancelled) return;
        await this._callDone(owner, handlers, final);
        if (owner.settled || owner.cancelled) return;
        settleOk(final);
    }

    /**
     * Trzecie wyjście: HTTP 200, ciało domknięte, sentinela nie było.
     * Dostawca z `endsOnlyWithSentinel` kończy się tu błędem, choćby część tekstu już przyszła.
     *
     * Coś przyszło → oddajemy to, co przyszło (konsumenci rozstrzygają się WYŁĄCZNIE na
     * `handlers.done`, więc milczenie zawiesiłoby ich na zawsze). Nie przyszło nic →
     * odrzucenie ZDANIEM, żeby user zobaczył powód, a nie pustą bańkę.
     */
    private async _closeWithoutSentinel(
        owner: RequestOwner,
        decoder: { finish(): StreamEvent[] },
        snapshot: OpenAiCompletion,
        handlers: StreamHandlers,
        settleOk: (value: OpenAiCompletion) => void,
        settleErr: (err: unknown) => void,
    ): Promise<void> {
        if (owner.settled || owner.cancelled) return;
        if (this._provider.info?.endsOnlyWithSentinel) {
            // Ostatnia ramka potrafi dojść dopiero przy domknięciu dekodera i nieść właśnie znacznik końca.
            const late = this._finishDecoder(decoder);
            const { end, visible } = applyEvents(snapshot, late);
            this._observeSemanticEvents(owner, late, visible);
            if (owner.settled || owner.cancelled) return;
            await this._finishTurn(owner, decoder, snapshot, end ?? { kind: 'error', error: this._cutOffError() }, handlers, settleOk, settleErr);
            return;
        }
        const final = this._sealSnapshot(owner, decoder, snapshot);
        if (owner.settled || owner.cancelled) return;
        const message = final.choices[0].message;
        const content = typeof message.content === 'string' ? message.content : '';
        const hasToolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;

        log.warn(LOG_SCOPE, 'stream.closed_without_sentinel', {
            provider: this.providerId,
            chars: content.length,
            toolCalls: hasToolCalls,
        });

        if (!content && !hasToolCalls) {
            const err = normalizeError('Model zamknął połączenie bez żadnej treści i bez znacznika końca odpowiedzi.');
            this._failTurn(handlers, settleErr, err);
            return;
        }

        await this._callDone(owner, handlers, final);
        if (owner.settled || owner.cancelled) return;
        settleOk(final);
    }
}

/**
 * Fabryka modelu z zależności - jedyna droga powstania {@link ChatModel}.
 *
 * @param deps Komplet zależności: dostawca, kontekst modelu, transport, bramka, ustawienia.
 */
export function createChatModel(deps: ChatModelDeps): ChatModel {
    return new ChatModel(deps);
}
