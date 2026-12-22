/**
 * Pamięć wyboru modelu i siły myślenia per rozmowa, WYŁĄCZNIE na tym urządzeniu.
 *
 * Nie w pliku sesji: ten jeździ między urządzeniami, a różne wartości w nagłówku psułyby scalanie
 * konfliktów. Kluczem jest ścieżka sesji, a epoka odsiewa wpis po starej rozmowie, której nazwa
 * pliku (rozdzielczość minutowa) wróciła do puli.
 */
import { log } from '../../core/utils/Logger.js';
import type { ModelRef, ReasoningEffort } from '../models/index.js';

/** Wybór użytkownika dla jednej rozmowy. Brak pola = domyślne. Obiekt jest niezmienny. */
export interface ConversationModelChoice {
    readonly model?: ModelRef;
    readonly effort?: ReasoningEffort;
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
    if (!model && !effort) return null;
    return {
        path: value.path,
        epoch: 'epoch' in value && typeof value.epoch === 'string' ? value.epoch : null,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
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

export function loadStoredChoice(app: LocalStorageApp | null | undefined, identity: ConversationIdentity): ConversationModelChoice | undefined {
    if (!identity.path) return undefined;
    const entry = readAll(app).find(item => item.path === identity.path);
    if (!entry || (entry.epoch && identity.epoch && entry.epoch !== identity.epoch)) return undefined;
    return { ...(entry.model ? { model: entry.model } : {}), ...(entry.effort ? { effort: entry.effort } : {}) };
}

/** Zapisz wybór tej rozmowy; brak wyboru usuwa wpis. Bez zmiany nie ma zapisu. */
export function saveStoredChoice(app: LocalStorageApp | null | undefined, identity: ConversationIdentity, choice: ConversationModelChoice | undefined): void {
    const { path } = identity;
    if (!path) return;
    const entries = readAll(app);
    const previous = entries.find(item => item.path === path);
    const next = choice?.model || choice?.effort ? parseEntry({ ...choice, path, epoch: identity.epoch ?? null }) : null;
    if (!previous && !next || JSON.stringify(previous) === JSON.stringify(next)) return;
    const others = entries.filter(item => item.path !== path);
    writeAll(app, next ? [...others, next] : others);
}

/** Rozmowa zarchiwizowana albo wyrzucona: jej ścieżka wraca do puli nazw. */
export function forgetStoredChoice(app: LocalStorageApp | null | undefined, path: string | null | undefined): void {
    saveStoredChoice(app, { path }, undefined);
}
