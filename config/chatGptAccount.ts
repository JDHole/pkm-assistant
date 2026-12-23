/**
 * Składa konto ChatGPT z tego, co daje host: `requestUrl`, pamięć urządzenia, przeglądarka i, tylko
 * na komputerze, moduły Node'a. Sama logika mieszka w `modules/models/chatgpt/`.
 */
import { BufferedStreamTransport, NodeStreamTransport, hostWindow } from '../core/index.js';
import type { HttpClient, HttpRequestSpec, NodeRequestModule, StreamSink, StreamTransport } from '../core/index.js';
import { t } from '../core/i18n/index.js';
import { ChatGptAccount, deviceStorage, listenOnLoopback } from '../modules/models/index.js';
import type { NodeServerModule } from '../modules/models/index.js';

/** Ładowane dopiero przy użyciu; na telefonie nie istnieje. */
export type DesktopNode = () => { https: NodeRequestModule; http: NodeServerModule };

const LOCK_NAME = 'pkm-assistant-chatgpt';

/** Wybór drogi zapada przy pierwszym żądaniu, bo sam start wtyczki nie może zależeć od Node'a. */
class AccountNetwork implements StreamTransport {
    private chosen: StreamTransport | undefined;
    private readonly http: HttpClient;
    private readonly node: DesktopNode | null;

    constructor(http: HttpClient, node: DesktopNode | null) {
        this.http = http;
        this.node = node;
    }

    get buffered(): boolean {
        return this.pick().buffered === true;
    }

    open(spec: HttpRequestSpec, sink: StreamSink, signal: AbortSignal): ReturnType<StreamTransport['open']> {
        return this.pick().open(spec, sink, signal);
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
        openBrowser: url => { hostWindow.open(url, '_blank'); },
        listen: node && (onCallback => listenOnLoopback(
            node().http, () => ({ done: t('chatgpt.page_done'), stranger: t('chatgpt.page_stranger') }), onCallback,
        )),
        exclusive: createExclusive(),
    });
}
