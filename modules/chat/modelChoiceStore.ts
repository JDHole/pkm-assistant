/**
 * Pamięć wyboru modelu i siły myślenia per rozmowa, WYŁĄCZNIE na tym urządzeniu.
 *
 * Nie w pliku sesji: ten jeździ między urządzeniami, a różne wartości w nagłówku psułyby scalanie
 * konfliktów. Kluczem jest epoka rozmowy, a ścieżka sesji służy wpisom i plikom bez epoki: nazwa
 * pliku (rozdzielczość minutowa) wraca do puli, a po zmianie nazwy agenta ścieżka jest inna.
 */
import { log } from '../../core/utils/Logger.js';
import type { ModelRef, ReasoningEffort } from '../models/index.js';

/** Wybór użytkownika dla jednej rozmowy. Brak pola = domyślne. Obiekt jest niezmienny. */
export interface ConversationModelChoice {
    readonly model?: ModelRef;
    readonly effort?: ReasoningEffort;
    /** Modele w chmurze, którym użytkownik pozwolił przeczytać tę rozmowę, choć prowadził ją model lokalny. */
    readonly cloudConsent?: readonly ModelRef[];
}

/** Tożsamość rozmowy na dysku. */
export interface ConversationIdentity {
    path: string | null | undefined;
    epoch?: string | null;
}

interface LocalStorageApp {
    loadLocalStorage?(key: string): unknown;
    saveLocalStorage?(key: string, value: unknown): void;
}

interface StoredChoice extends ConversationModelChoice {
    path: string;
    epoch: string | null;
}

export const MODEL_CHOICE_STORAGE_KEY = 'pkm-assistant.conversation-models';
export const MAX_STORED_CHOICES = 100;
export const EFFORTS: readonly ReasoningEffort[] = ['low', 'medium', 'high'];

function parseModel(value: unknown): ModelRef | undefined {
    if (!value || typeof value !== 'object' || !('platform' in value) || !('model' in value)) return undefined;
    const { platform, model } = value;
    return typeof platform === 'string' && platform && typeof model === 'string' && model ? { platform, model } : undefined;
}

function parseEntry(value: unknown): StoredChoice | null {
    if (!value || typeof value !== 'object' || !('path' in value) || typeof value.path !== 'string' || !value.path) return null;
    const model = parseModel('model' in value ? value.model : undefined);
    const effort = EFFORTS.find(item => 'effort' in value && value.effort === item);
    const consent = 'cloudConsent' in value && Array.isArray(value.cloudConsent)
        ? value.cloudConsent.map(parseModel).filter((item): item is ModelRef => item !== undefined) : [];
    if (!model && !effort && consent.length === 0) return null;
    return {
        path: value.path,
        epoch: 'epoch' in value && typeof value.epoch === 'string' ? value.epoch : null,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(consent.length ? { cloudConsent: consent } : {}),
    };
}

function readAll(app: LocalStorageApp | null | undefined): StoredChoice[] {
    try {
        const raw = app?.loadLocalStorage?.(MODEL_CHOICE_STORAGE_KEY);
        return Array.isArray(raw) ? raw.map(parseEntry).filter((entry): entry is StoredChoice => entry !== null) : [];
    } catch {
        return [];
    }
}

function writeAll(app: LocalStorageApp | null | undefined, entries: StoredChoice[]): void {
    try {
        app?.saveLocalStorage?.(MODEL_CHOICE_STORAGE_KEY, entries.slice(-MAX_STORED_CHOICES));
    } catch {
        // Wybór dalej działa w tej sesji Obsidiana, zniknie dopiero po restarcie.
        log.warn('Chat', 'Conversation model choice could not be stored on this device');
    }
}

/** Wpis tej rozmowy. Epoka jest jej tożsamością, a ścieżka zmienia się razem z nazwą agenta. */
function findEntry(entries: StoredChoice[], { path, epoch }: ConversationIdentity): StoredChoice | undefined {
    return (epoch ? entries.find(item => item.epoch === epoch) : undefined)
        ?? entries.find(item => item.path === path && !(item.epoch && epoch));
}

export function loadStoredChoice(app: LocalStorageApp | null | undefined, identity: ConversationIdentity): ConversationModelChoice | undefined {
    if (!identity.path) return undefined;
    const entry = findEntry(readAll(app), identity);
    return entry && choiceOf(entry);
}

function choiceOf({ model, effort, cloudConsent }: ConversationModelChoice): ConversationModelChoice {
    return { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(cloudConsent ? { cloudConsent } : {}) };
}

/** Zapisz wybór tej rozmowy; brak wyboru usuwa wpis. Bez zmiany nie ma zapisu. */
export function saveStoredChoice(app: LocalStorageApp | null | undefined, identity: ConversationIdentity, choice: ConversationModelChoice | undefined): void {
    const { path } = identity;
    if (!path) return;
    const entries = readAll(app);
    const previous = findEntry(entries, identity);
    const next = choice ? parseEntry({ ...choiceOf(choice), path, epoch: identity.epoch ?? null }) : null;
    if (!previous && !next || JSON.stringify(previous) === JSON.stringify(next)) return;
    const others = entries.filter(item => item !== previous && item.path !== path);
    writeAll(app, next ? [...others, next] : others);
}

/**
 * Rozmowa jest używana: jej wpis idzie na koniec kolejki do wyrzucenia i dostaje bieżącą ścieżkę.
 * Zapisany wybór wygrywa z podanym, bo mógł go zmienić drugi widok tej samej rozmowy.
 */
export function touchStoredChoice(app: LocalStorageApp | null | undefined, identity: ConversationIdentity, choice: ConversationModelChoice | undefined): void {
    const { path } = identity;
    if (!path) return;
    const entries = readAll(app);
    const previous = findEntry(entries, identity);
    if (!previous) { saveStoredChoice(app, identity, choice); return; }
    const next = parseEntry({ ...choiceOf(previous), path, epoch: identity.epoch ?? previous.epoch });
    if (!next || entries[entries.length - 1] === previous && JSON.stringify(previous) === JSON.stringify(next)) return;
    writeAll(app, [...entries.filter(item => item !== previous && item.path !== path), next]);
}

/** Rozmowa zarchiwizowana albo wyrzucona: jej ścieżka wraca do puli nazw. */
export function forgetStoredChoice(app: LocalStorageApp | null | undefined, path: string | null | undefined, epoch?: string | null): void {
    if (!path) return;
    const entries = readAll(app);
    const left = entries.filter(item => item.path !== path && !(epoch && item.epoch === epoch));
    if (left.length !== entries.length) writeAll(app, left);
}
