/**
 * Konto ChatGPT złożone w całość: sesja, sieć z tokenem i katalog modeli.
 * Resolver widzi z niego wyłącznie {@link ProviderAccount}, Ustawienia dodatkowo logowanie.
 */
import type { HttpClient, ModelInfo, ProviderAccount, ProviderAccountState, StreamTransport } from '../contracts.js';
import { AccountHttpClient, AccountStreamTransport } from './accountTransport.js';
import { CATALOG_KEY, CatalogMemory, mapCatalog } from './catalog.js';
import type { CatalogStore } from './catalog.js';
import { MODELS_URL } from './protocol.js';
import { createDeviceStore } from './record.js';
import { ChatGptSession } from './session.js';
import type { ChatGptPorts } from './session.js';

export interface ChatGptAccountPorts extends ChatGptPorts {
    /** Transport bez CORS: Node na komputerze, całe ciało naraz na telefonie. */
    transport: StreamTransport;
    catalog: CatalogStore;
}

export class ChatGptAccount implements ProviderAccount {
    readonly session: ChatGptSession;
    readonly http: HttpClient;
    readonly transport: StreamTransport;
    private readonly catalog: CatalogMemory;
    private readonly listeners = new Set<() => void>();
    private loading: Promise<ModelInfo[]> | null = null;

    constructor(ports: ChatGptAccountPorts) {
        this.session = new ChatGptSession(ports);
        this.catalog = new CatalogMemory(ports.catalog, ports.now);
        this.http = new AccountHttpClient(ports.http, this.session, body => {
            const account = this.session.accountId();
            if (!account) return;
            this.catalog.remember(account, mapCatalog(body));
            this.changed();
        });
        this.transport = new AccountStreamTransport(ports.transport, this.session, () => this.refreshStaleCatalog());
        const readyAccount = () => this.state() === 'available' ? this.session.accountId() : null;
        // Bez odczytu zapisu na starcie wtyczki; pierwsza zmiana najwyżej sprawdzi, czy katalog nie jest stary.
        let account: string | null = null;
        this.session.onChange(() => {
            const current = readyAccount();
            const becameReady = current !== null && current !== account;
            account = current;
            if (becameReady) this.refreshStaleCatalog();
            this.changed();
        });
    }

    /** Zmiana stanu konta albo jego katalogu modeli. */
    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    state(): ProviderAccountState {
        const status = this.session.status();
        return status.kind === 'signed_out' ? 'signed_out' : status.plan ? 'available' : 'plan_off';
    }

    /** Konto i treść katalogu, nigdy token: odświeżenie logowania nie ma tworzyć nowych instancji modelu. */
    signature(): string {
        return JSON.stringify([this.session.accountId(), this.models() ?? null]);
    }

    models(): ModelInfo[] | undefined {
        return this.catalog.models(this.session.accountId());
    }

    /** Pobiera katalog z serwera. Pusta lista = nie udało się; poprzednia wiedza zostaje. */
    refreshModels(): Promise<ModelInfo[]> {
        this.loading ??= this.http.send({ url: MODELS_URL, method: 'GET', headers: { Accept: 'application/json' }, timeoutMs: 60_000 })
            .then(response => response.status === 200 ? this.models() ?? [] : [], () => [])
            .finally(() => { this.loading = null; });
        return this.loading;
    }

    dispose(): void {
        this.session.dispose();
        this.listeners.clear();
    }

    private changed(): void {
        for (const listener of [...this.listeners]) {
            try { listener(); } catch { /* odbiorca nie ma prawa zatrzymać konta */ }
        }
    }

    /** W tle po zalogowaniu i po udanej odpowiedzi: rozmowa nie czeka, a wtyczka i tak właśnie rozmawia z serwerem. */
    private refreshStaleCatalog(): void {
        const account = this.session.accountId();
        if (account && this.catalog.stale(account)) void this.refreshModels();
    }
}

/** Zapis konta i katalogu w pamięci tego urządzenia, poza vaultem. */
export function deviceStorage(app: unknown): Pick<ChatGptAccountPorts, 'store' | 'catalog'> {
    const local = app as { loadLocalStorage?: (key: string) => unknown; saveLocalStorage?: (key: string, value: unknown) => void };
    return {
        store: createDeviceStore(app),
        catalog: {
            read: () => local.loadLocalStorage?.(CATALOG_KEY),
            write: value => local.saveLocalStorage?.(CATALOG_KEY, value),
        },
    };
}
