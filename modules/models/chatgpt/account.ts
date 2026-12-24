/**
 * Konto ChatGPT złożone w całość: sesja, sieć z tokenem i katalog modeli.
 * Resolver widzi z niego wyłącznie {@link ProviderAccount}, Ustawienia dodatkowo logowanie.
 */
import type { HttpClient, ModelInfo, ProviderAccount, ProviderAccountState, StreamTransport } from '../contracts.js';
import { AccountHttpClient, AccountStreamTransport } from './accountTransport.js';
import { CATALOG_KEY, CATALOG_RETRY_MS, CatalogMemory, mapCatalog } from './catalog.js';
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
    private readonly ports: ChatGptAccountPorts;
    private readonly catalog: CatalogMemory;
    private readonly listeners = new Set<() => void>();
    private readonly disposers = new Set<() => void>();
    private loading: { account: string; models: Promise<ModelInfo[]> } | null = null;
    private failed: { account: string; at: number } | null = null;

    constructor(ports: ChatGptAccountPorts) {
        this.ports = ports;
        this.session = new ChatGptSession(ports);
        this.catalog = new CatalogMemory(ports.catalog, ports.now);
        // Bez odczytu zapisu na starcie wtyczki; pierwsza zmiana najwyżej sprawdzi, czy katalog nie jest stary.
        let account: string | null = null;
        this.session.onChange(() => {
            const current = this.state() === 'available' ? this.session.accountId() : null;
            const becameReady = current !== null && current !== account;
            account = current;
            if (becameReady) this.refreshStaleCatalog(0);
            this.changed();
        });
    }

    /** Sieć przypięta do konta zalogowanego teraz; po zmianie konta odmawia zamiast pisać na nowym. */
    connect(): { http: HttpClient; transport: StreamTransport } {
        return {
            http: new AccountHttpClient(this.ports.http, this.session, (body, owner) => this.keepCatalog(body, owner)),
            transport: new AccountStreamTransport(this.ports.transport, this.session, () => this.refreshStaleCatalog()),
        };
    }

    /** Zmiana stanu konta albo jego katalogu modeli. */
    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    /** Konto wyłącza się razem z wtyczką; okno, które na nie czeka, ma się wtedy zamknąć. */
    onDispose(run: () => void): () => void {
        this.disposers.add(run);
        return () => { this.disposers.delete(run); };
    }

    state(): ProviderAccountState {
        const status = this.session.status();
        return status.kind === 'signed_out' ? 'signed_out' : status.plan ? 'available' : 'plan_off';
    }

    signInId(): string | null {
        return this.session.signInId();
    }

    /** Konto i treść katalogu, nigdy token: odświeżenie logowania nie ma tworzyć nowych instancji modelu. */
    signature(): string {
        return JSON.stringify([this.session.accountId(), this.models() ?? null]);
    }

    models(): ModelInfo[] | undefined {
        return this.catalog.models(this.session.accountId());
    }

    /** Trwa pobieranie katalogu zalogowanego konta. */
    get loadingModels(): boolean {
        return this.loading !== null && this.loading.account === this.session.accountId();
    }

    /** Nazwa z ostatniego katalogu na tym urządzeniu, także po wylogowaniu: stare odpowiedzi mają nadal czytelny podpis. */
    modelName(id: string): string | undefined {
        return this.catalog.nameOf(id);
    }

    /** Logowanie było i wygasło, w odróżnieniu od urządzenia, na którym nikt się nie logował. */
    get sessionEnded(): boolean {
        const status = this.session.status();
        return status.kind === 'signed_out' && status.ended;
    }

    /** Telefon: przeglądarka nie odda logowania sama, adres trzeba wkleić. */
    get needsPastedAddress(): boolean {
        return this.ports.listen === null;
    }

    /** Pobiera katalog z serwera. Pusta lista = nie udało się; poprzednia wiedza zostaje. */
    refreshModels(): Promise<ModelInfo[]> {
        const account = this.session.accountId();
        if (!account) return Promise.resolve([]);
        if (this.loading?.account === account) return this.loading.models;
        const models = this.connect().http
            .send({ url: MODELS_URL, method: 'GET', headers: { Accept: 'application/json' }, timeoutMs: 60_000 })
            .then(response => response.status === 200 ? this.catalog.models(account) ?? [] : [], () => [])
            .then(loaded => {
                this.failed = loaded.length ? null : { account, at: this.ports.now() };
                if (this.loading === current) this.loading = null;
                this.changed();
                return loaded;
            });
        const current = { account, models };
        this.loading = current;
        return models;
    }

    /** W tle, gdy katalogu nie ma albo jest stary; po porażce najwcześniej za `retryMs`. */
    refreshStaleCatalog(retryMs = CATALOG_RETRY_MS): void {
        const account = this.state() === 'available' ? this.session.accountId() : null;
        if (!account || !this.catalog.stale(account)) return;
        if (this.failed?.account === account && Math.abs(this.ports.now() - this.failed.at) < retryMs) return;
        void this.refreshModels();
    }

    dispose(): void {
        this.session.dispose();
        this.listeners.clear();
        for (const run of [...this.disposers]) run();
        this.disposers.clear();
    }

    private changed(): void {
        for (const listener of [...this.listeners]) {
            try { listener(); } catch { /* odbiorca nie ma prawa zatrzymać konta */ }
        }
    }

    /** Odpowiedź należy do konta, które pytało. Gdy zalogowane jest już inne, przepada. */
    private keepCatalog(body: unknown, owner: string | null): void {
        if (!owner || this.session.accountId() !== owner) return;
        this.catalog.remember(owner, mapCatalog(body));
        this.changed();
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
