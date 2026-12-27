/**
 * Składa konto ChatGPT z tego, co daje host: `requestUrl`, pamięć urządzenia, przeglądarka i, tylko
 * na komputerze, moduły Node'a. Sama logika mieszka w `modules/models/chatgpt/`.
 */
import { BufferedStreamTransport, NodeStreamTransport, failedBeforeSending, failedOnCertificate, hostWindow, openInBrowser } from '../core/index.js';
import type {
    HttpClient, HttpRequestSpec, HttpStreamActivity, NodeRequestModule, StreamOpenResult, StreamSink, StreamTransport,
} from '../core/index.js';
import { t } from '../core/i18n/index.js';
import { log } from '../core/utils/Logger.js';
import { ChatGptAccount, deviceStorage, listenOnLoopback } from '../modules/models/index.js';
import type { NodeServerModule } from '../modules/models/index.js';

/** Ładowane dopiero przy użyciu; na telefonie nie istnieje. */
export type DesktopNode = () => { https: NodeRequestModule; http: NodeServerModule };

const LOCK_NAME = 'pkm-assistant-chatgpt';
/** Tyle razy z rzędu Node ma zawieść tam, gdzie sieć systemu działa, zanim z niego zrezygnujemy. */
const MISSES_TO_SWITCH = 2;

/**
 * Wybór drogi zapada przy pierwszym żądaniu, bo sam start wtyczki nie może zależeć od Node'a.
 *
 * Komputer za firmowym proxy albo z certyfikatem podmienionym przez antywirusa loguje się przez sieć
 * systemu, a Node tych ustawień nie zna. Żądanie, które przez to nie wyszło z komputera, idzie raz drogą
 * telefonu. Zostajemy przy niej do końca działania wtyczki, gdy tamtędy serwer odpowiedział, a Node odrzucił
 * certyfikat albo drugi raz z rzędu się nie połączył. Pojedyncza porażka DNS to zwykle laptop tuż po wybudzeniu.
 */
class AccountNetwork implements StreamTransport {
    private chosen: StreamTransport | undefined;
    /** Trwające powtórki: strażnicy ciszy mają już wtedy wiedzieć, że odpowiedź przyjdzie w jednym kawałku. */
    private retrying = 0;
    /** Porażki Node'a z rzędu; zeruje je każda odpowiedź, która przyszła przez Node'a. */
    private misses = 0;
    private readonly http: HttpClient;
    private readonly node: DesktopNode | null;

    constructor(http: HttpClient, node: DesktopNode | null) {
        this.http = http;
        this.node = node;
    }

    get buffered(): boolean {
        return this.retrying > 0 || this.pick().buffered === true;
    }

    async open(spec: HttpRequestSpec, sink: StreamSink, signal: AbortSignal): Promise<StreamOpenResult> {
        const transport = this.pick();
        if (transport.buffered) return transport.open(spec, sink, signal);
        const missesBefore = this.misses;
        let certificate = false;
        let failedEnd: HttpStreamActivity | null = null;
        const first: StreamSink = {
            onChunk: text => sink.onChunk(text),
            onActivity: activity => {
                if (activity.kind === 'response') this.misses = 0;
                // Koniec bez odpowiedzi nie jest jeszcze końcem dla odbiornika, jeśli żądanie pójdzie drugi raz.
                if (activity.kind === 'end' && activity.outcome === 'error' && activity.status === null) failedEnd = activity;
                else sink.onActivity?.(activity);
            },
        };
        try { return await transport.open(spec, first, signal); } catch (error) {
            if (!failedBeforeSending(error) || signal.aborted) {
                if (failedEnd) sink.onActivity?.(failedEnd);
                throw error;
            }
            certificate = failedOnCertificate(error);
        }
        log.warn('ChatGPT', 'Direct connection failed before sending, using the system network');
        return this.retryThroughSystem(spec, sink, signal, system => {
            // Równoległe żądania padają na tej samej przerwie w sieci, więc liczą się jako jedna porażka.
            if (this.misses === missesBefore) this.misses++;
            if (certificate || this.misses >= MISSES_TO_SWITCH) this.chosen = system;
        });
    }

    /** `onAnswer` = serwer odpowiedział tą drogą, czyli zawiódł sam Node, a nie sieć. */
    private async retryThroughSystem(
        spec: HttpRequestSpec, sink: StreamSink, signal: AbortSignal, onAnswer: (system: StreamTransport) => void,
    ): Promise<StreamOpenResult> {
        const system = new BufferedStreamTransport(this.http);
        this.retrying++;
        try {
            return await system.open(spec, {
                onChunk: text => sink.onChunk(text),
                onActivity: activity => {
                    if (activity.kind === 'response') onAnswer(system);
                    sink.onActivity?.(activity);
                },
            }, signal);
        } finally { this.retrying--; }
    }

    private pick(): StreamTransport {
        if (!this.chosen) {
            try { this.chosen = this.node ? new NodeStreamTransport(this.node().https) : undefined; } catch { /* zostaje droga telefonu */ }
            this.chosen ??= new BufferedStreamTransport(this.http);
        }
        return this.chosen;
    }
}

/** Blokada wspólna dla okien Obsidiana; bez niej zostaje kolejka w tym oknie. */
function createExclusive(): <T>(run: () => Promise<T>) => Promise<T> {
    let tail: Promise<unknown> = Promise.resolve();
    return <T>(run: () => Promise<T>): Promise<T> => {
        const { locks } = hostWindow.navigator as { locks?: LockManager };
        const next = tail.then(() => locks ? locks.request(LOCK_NAME, run) as Promise<T> : run());
        tail = next.catch(() => { /* porażka poprzednika nie zatrzymuje kolejki */ });
        return next;
    };
}

export function buildChatGptAccount({ app, http, node }: { app: unknown; http: HttpClient; node: DesktopNode | null }): ChatGptAccount {
    return new ChatGptAccount({
        ...deviceStorage(app),
        http,
        transport: new AccountNetwork(http, node),
        get subtle() { return hostWindow.crypto.subtle; },
        randomBytes: length => hostWindow.crypto.getRandomValues(new Uint8Array(length)),
        now: () => Date.now(),
        schedule: (run, ms) => {
            const timer = hostWindow.setTimeout(run, ms);
            return () => hostWindow.clearTimeout(timer);
        },
        openBrowser: url => { openInBrowser(url); },
        listen: node && (onCallback => listenOnLoopback(
            node().http, () => ({ done: t('chatgpt.page_done'), stranger: t('chatgpt.page_stranger') }), onCallback,
        )),
        exclusive: createExclusive(),
    });
}
