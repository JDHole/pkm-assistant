/**
 * Katalog modeli konta. Odpowiedź serwera waży blisko megabajt, więc trzymamy z niej na urządzeniu
 * kilka pól na model i pobieramy ją od nowa najwyżej raz na dobę.
 */
import type { ModelInfo } from '../contracts.js';
import { asRecord, asText, parseJson } from './protocol.js';

export const CATALOG_KEY = 'pkm-assistant.chatgpt-models';
export const CATALOG_MAX_AGE_MS = 24 * 60 * 60_000;
/** Po nieudanym pobraniu: rozmowa próbuje dopiero po godzinie, a otwarte Ustawienia po chwili. */
export const CATALOG_RETRY_MS = 60 * 60_000;
export const CATALOG_SETTINGS_RETRY_MS = 30_000;

/** Kolejność serwera zostaje; modele ukryte przez OpenAI odpadają. */
export function mapCatalog(body: unknown): ModelInfo[] {
    const entries = asRecord(body)?.models;
    const models: ModelInfo[] = [];
    for (const raw of Array.isArray(entries) ? entries : []) {
        const entry = asRecord(raw);
        const id = asText(entry?.slug);
        if (!entry || !id || entry.visibility !== 'list') continue;
        const levels = Array.isArray(entry.supported_reasoning_levels) ? entry.supported_reasoning_levels : [];
        const info: ModelInfo = {
            id,
            name: asText(entry.display_name) || id,
            multimodal: Array.isArray(entry.input_modalities) && entry.input_modalities.includes('image'),
            efforts: levels.map(level => asText(asRecord(level)?.effort)).filter(Boolean),
        };
        const description = asText(entry.description);
        if (description) info.description = description;
        if (typeof entry.context_window === 'number' && entry.context_window > 0) info.max_input_tokens = entry.context_window;
        models.push(info);
    }
    return models;
}

interface Saved { account: string; savedAt: number; models: ModelInfo[] }

export interface CatalogStore {
    read(): unknown;
    write(value: string | null): void;
}

export class CatalogMemory {
    private saved: Saved | null | undefined;
    private readonly store: CatalogStore;
    private readonly now: () => number;

    constructor(store: CatalogStore, now: () => number) {
        this.store = store;
        this.now = now;
    }

    models(account: string | null): ModelInfo[] | undefined {
        const saved = this.load();
        return account && saved?.account === account ? saved.models : undefined;
    }

    /** Bez pytania o konto: nazwa modelu nie jest niczyją tajemnicą. */
    nameOf(id: string): string | undefined {
        return this.load()?.models.find(model => model.id === id)?.name;
    }

    stale(account: string): boolean {
        const saved = this.load();
        return saved?.account !== account || Math.abs(this.now() - saved.savedAt) > CATALOG_MAX_AGE_MS;
    }

    remember(account: string, models: ModelInfo[]): void {
        if (!models.length) return;
        this.saved = { account, savedAt: this.now(), models };
        try { this.store.write(JSON.stringify(this.saved)); } catch { /* bez zapisu katalog żyje do końca sesji Obsidiana */ }
    }

    private load(): Saved | null {
        if (this.saved !== undefined) return this.saved;
        this.saved = null;
        try {
            const raw = this.store.read();
            const source = asRecord(typeof raw === 'string' ? parseJson(raw) : null);
            const models = Array.isArray(source?.models) ? source.models.filter((model): model is ModelInfo => !!asText(asRecord(model)?.id)) : [];
            if (source && asText(source.account) && typeof source.savedAt === 'number' && models.length) {
                this.saved = { account: asText(source.account), savedAt: source.savedAt, models };
            }
        } catch { /* katalog pobierze się od nowa */ }
        return this.saved;
    }
}
