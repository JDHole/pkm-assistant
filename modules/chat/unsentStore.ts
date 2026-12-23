/**
 * Niewysłane teksty rozmów na tym urządzeniu: szkic z pola i wiadomości, które czekały w kolejce.
 *
 * W pamięci lokalnej, nie w pliku sesji: ten jeździ między urządzeniami, a niedokończone zdanie nie jest częścią
 * rozmowy. Leży tak, jak go wpisano: maska kluczy zmieniłaby tekst, który ma wrócić do pola (opis: README, prywatność).
 * Sam tekst i wzmianki; z załączników tylko nazwy, bo plik potrafi mieć więcej niż cała pamięć lokalna.
 */
import { log } from '../../core/utils/Logger.js';
import { getAgentSafeName } from '../../core/index.js';
import { flushDeviceStorage } from './flushDeviceStorage.js';
import type { MentionAutocomplete } from '../ui-components/index.js';

type Mention = ReturnType<MentionAutocomplete['getMentions']>[number];

interface LocalStorageApp {
    loadLocalStorage?(key: string): unknown;
    saveLocalStorage?(key: string, value: unknown): void;
}

/** Rozmowa, do której wraca tekst; `path: null` = jeszcze bez pliku, zna ją tylko agent. */
export interface UnsentOwner {
    path: string | null;
    epoch: string | null;
    agent: string;
}

export interface UnsentEntry extends UnsentOwner {
    id: string;
    text: string;
    files: string[];
    mentions: Mention[];
    at: number;
}

export const UNSENT_STORAGE_KEY = 'pkm-assistant.unsent-messages';
export const MAX_UNSENT_ENTRIES = 100;
/** Pamięć lokalna Obsidiana jest wspólna dla wszystkich wtyczek i ma kilka megabajtów. */
export const MAX_UNSENT_CHARS = 1_000_000;
export const MAX_UNSENT_AGE_MS = 90 * 24 * 60 * 60 * 1000;

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

function parseMention(value: unknown): Mention[] {
    if (!value || typeof value !== 'object') return [];
    const { type, name, path, icon } = value as Record<string, unknown>;
    return typeof type === 'string' && typeof name === 'string' && typeof path === 'string'
        ? [{ type, name, path, icon: typeof icon === 'string' ? icon : '' }] : [];
}

function parseEntry(value: unknown): UnsentEntry[] {
    if (!value || typeof value !== 'object') return [];
    const { id, path, epoch, agent, text, files, mentions, at } = value as Record<string, unknown>;
    if (typeof id !== 'string' || typeof agent !== 'string' || typeof text !== 'string' || typeof at !== 'number') return [];
    return [{
        id, agent, text, at, files: strings(files), mentions: Array.isArray(mentions) ? mentions.flatMap(parseMention) : [],
        path: typeof path === 'string' && path ? path : null, epoch: typeof epoch === 'string' && epoch ? epoch : null,
    }];
}

export function readUnsent(app: LocalStorageApp | null | undefined, now = Date.now()): UnsentEntry[] {
    try {
        const raw = app?.loadLocalStorage?.(UNSENT_STORAGE_KEY);
        return Array.isArray(raw) ? raw.flatMap(parseEntry).filter(entry => now - entry.at < MAX_UNSENT_AGE_MS) : [];
    } catch {
        return [];
    }
}

/** Przeterminowane wpisy znikają z urządzenia, a nie tylko z widoku. Wołać przy starcie: bez nowego tekstu nic innego tu nie pisze. */
export function removeExpiredUnsent(app: LocalStorageApp | null | undefined, now = Date.now()): void {
    try {
        const raw = app?.loadLocalStorage?.(UNSENT_STORAGE_KEY), kept = readUnsent(app, now);
        if (Array.isArray(raw) && kept.length < raw.length) app?.saveLocalStorage?.(UNSENT_STORAGE_KEY, kept.length ? kept : null);
    } catch {
        log.warn('Chat', 'Expired unsent messages could not be removed from this device');
    }
}

/** Najnowsze, które się mieszczą. Najnowszy zostaje zawsze, choćby sam był za długi. */
function withinLimits(entries: UnsentEntry[]): UnsentEntry[] {
    let chars = 0;
    return [...entries].sort((a, b) => b.at - a.at)
        .filter((entry, index) => { chars += entry.text.length; return index === 0 || index < MAX_UNSENT_ENTRIES && chars <= MAX_UNSENT_CHARS; })
        .reverse();
}

/**
 * Zapisz bieżący stan. Bez zmiany nie ma zapisu.
 *
 * @param replaced - identyfikatory wpisów, za które odpowiada wołacz; których nie ma w `current`, te znikają
 */
export function writeUnsent(app: LocalStorageApp | null | undefined, replaced: ReadonlySet<string>, current: readonly Omit<UnsentEntry, 'at'>[], now = Date.now()): void {
    const before = readUnsent(app, now);
    const next = withinLimits([...before.filter(entry => !replaced.has(entry.id) && !current.some(item => item.id === entry.id)),
        ...current.flatMap(entry => parseEntry({ ...entry, at: now })).map(entry => {
            const previous = before.find(item => item.id === entry.id);
            return previous && JSON.stringify({ ...entry, at: previous.at }) === JSON.stringify(previous) ? previous : entry;
        })]);
    if (JSON.stringify(next) === JSON.stringify([...before].sort((a, b) => a.at - b.at))) return;
    try {
        app?.saveLocalStorage?.(UNSENT_STORAGE_KEY, next.length ? next : null);
        flushDeviceStorage();
    } catch {
        log.warn('Chat', 'Unsent messages could not be stored on this device');
    }
}

/** Zmiana nazwy agenta: teksty odłożone dla jego rozmów idą z nim, także przy zamkniętym czacie. */
export function renameUnsentAgent(app: LocalStorageApp | null | undefined, from: string, to: string): void {
    const folder = (name: string) => `/agents/${getAgentSafeName(name)}/`;
    const mine = readUnsent(app).filter(entry => entry.agent === from);
    if (!mine.length) return;
    writeUnsent(app, new Set(mine.map(entry => entry.id)),
        mine.map(entry => ({ ...entry, agent: to, path: entry.path?.replace(folder(from), folder(to)) ?? null })));
}

export function isSameConversation(entry: UnsentOwner, { path, epoch }: Pick<UnsentOwner, 'path' | 'epoch'>): boolean {
    if (!entry.path || !path) return false;
    return entry.epoch && epoch ? entry.epoch === epoch : entry.path === path;
}
