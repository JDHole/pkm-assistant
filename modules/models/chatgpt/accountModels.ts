/**
 * Modele konta ChatGPT w bibliotece modeli (`pkmAssistant.modelLibrary`): co widać w czacie, co jest
 * domyślne, czym jadą subagenci. Biblioteka jest jedynym zapisem tych wyborów; katalog konta mówi tylko,
 * z czego można wybierać. Funkcje zmieniają ustawienia w pamięci, zapis na dysk należy do wołacza.
 */
import { clearModelCache, getModelAvailability, isLocalPlatform, resolveModelSelection, usesAccount } from '../modelResolver.js';
import type { ChatSettingsSlice, ModelInfo, ModelLibraryEntry, PkmModelSettings, ResolverPluginLike } from '../contracts.js';

const CHATGPT = 'chatgpt';
const STARTER_LIMIT = 3;
const EVERYDAY_FAMILY = 'sol';
/** Najmocniejszy, na co dzień i szybki: trzy różne zastosowania, a nie trzy kolejne wersje. */
const STARTER_FAMILIES: readonly string[] = ['astra', EVERYDAY_FAMILY, 'luna'];

type LibrarySettings = Pick<PkmModelSettings, 'chat' | 'modelLibrary' | 'minionPlatform' | 'minionModel'>
    & { secureStorage?: { refs?: Record<string, unknown> } };

/** Rodzina to ostatni człon nazwy: `GPT-6.2-Sol` i `GPT-6.2 Sol` dają `sol`. */
export function modelFamily({ id, name }: Pick<ModelInfo, 'id' | 'name'>): string {
    return (name || id).trim().split(/[-\s]+/).at(-1)!.toLowerCase();
}

/**
 * Zestaw na start: pierwszy model z rodzin Astra, Sol i Luna według kolejności serwera. Miejsce brakującej rodziny
 * zajmuje pierwszy model kolejnej innej.
 */
export function pickStarterModels(models: readonly ModelInfo[]): { ids: string[]; defaultId: string | null } {
    const firsts = new Map<string, string>();
    for (const model of models) {
        const family = modelFamily(model);
        if (!firsts.has(family)) firsts.set(family, model.id);
    }
    const families = [...firsts.keys()];
    const wanted = [...families.filter(family => STARTER_FAMILIES.includes(family)), ...families.filter(family => !STARTER_FAMILIES.includes(family))];
    const chosen = new Set(wanted.slice(0, STARTER_LIMIT));
    const ids = families.filter(family => chosen.has(family)).map(family => firsts.get(family)!);
    return { ids, defaultId: firsts.get(EVERYDAY_FAMILY) ?? ids[0] ?? null };
}

/** Starsze miejsca zapisu modelu domyślnego; czyta je m.in. drabinka, gdy biblioteka jest pusta. */
export function syncLegacyModelKeys(pkm: LibrarySettings, chat: ChatSettingsSlice): void {
    const main = defaultEntry(pkm.modelLibrary?.main);
    if (main) {
        chat.platform = main.platform;
        (chat.models ??= {})[main.platform] = main.model;
    }
    const minion = defaultEntry(pkm.modelLibrary?.minion);
    pkm.minionPlatform = minion?.platform || '';
    pkm.minionModel = minion?.model || '';
}

/** Ta sama reguła co w drabince: oznaczony, a bez oznaczenia pierwszy. */
export function defaultEntry(entries: readonly ModelLibraryEntry[] | undefined): ModelLibraryEntry | undefined {
    return entries?.find(entry => entry.isDefault) ?? entries?.[0];
}

function settingsOf(plugin: ResolverPluginLike): LibrarySettings | null {
    const bag = plugin?.env?.settings;
    if (!bag) return null;
    return bag.pkmAssistant ??= {};
}

function entriesOf(pkm: LibrarySettings, role: 'main' | 'minion'): ModelLibraryEntry[] {
    return (pkm.modelLibrary ??= {})[role] ??= [];
}

const isAccountModel = (id: string) => (entry: ModelLibraryEntry): boolean => entry.platform === CHATGPT && entry.model === id;

/** Klucz zamknięty w sejfie też jest skonfigurowany: użytkownik odblokuje go później. */
function hasCredentials(plugin: ResolverPluginLike, pkm: LibrarySettings, platform: string): boolean {
    return getModelAvailability(plugin, platform) === 'available'
        || !usesAccount(platform) && !!pkm.secureStorage?.refs?.[`pkmAssistant.chat.apiKeys.${platform}`];
}

/** Model, którym rozmowy idą dziś spoza biblioteki. Bez żadnych ustawień drabinka wskazuje Ollamę, choć nikt jej nie skonfigurował. */
function workingLegacyModel(plugin: ResolverPluginLike, pkm: LibrarySettings): ModelLibraryEntry | null {
    const current = resolveModelSelection(plugin, 'main');
    if (!current || !hasCredentials(plugin, pkm, current.platform)) return null;
    if (isLocalPlatform(current.platform) && pkm.chat?.platform !== current.platform && !pkm.chat?.hosts?.[current.platform]) return null;
    return { platform: current.platform, model: current.model, isDefault: true };
}

/**
 * Pierwszy wpis w pustej bibliotece staje się domyślny, więc najpierw wchodzi do niej to, co działało do tej pory.
 * Zwraca, czy model domyślny da się użyć; inny działający wpis nic tu nie zmienia, bo rozmowy na niego nie przechodzą.
 */
function keepWorkingDefault(plugin: ResolverPluginLike, pkm: LibrarySettings): boolean {
    const main = entriesOf(pkm, 'main');
    const current = defaultEntry(main);
    if (current) return hasCredentials(plugin, pkm, current.platform);
    const legacy = workingLegacyModel(plugin, pkm);
    if (legacy) main.push(legacy);
    return !!legacy;
}

function changed(plugin: ResolverPluginLike, pkm: LibrarySettings): void {
    syncLegacyModelKeys(pkm, pkm.chat ??= {});
    clearModelCache();
    if (plugin?.env) plugin.env.chatModel = null;
}

/** W miejscu: otwarty ekran ustawień trzyma tę samą tablicę. */
function removeWhere(entries: ModelLibraryEntry[], matches: (entry: ModelLibraryEntry) => boolean): void {
    for (let i = entries.length - 1; i >= 0; i--) if (matches(entries[i])) entries.splice(i, 1);
}

function makeDefault(entries: ModelLibraryEntry[], id: string): void {
    const chosen = isAccountModel(id);
    if (!entries.some(chosen)) entries.push({ platform: CHATGPT, model: id });
    for (const entry of entries) entry.isDefault = chosen(entry);
}

/**
 * Pierwsze logowanie: włącza zestaw na start. Model domyślny ustawia tylko komuś, kto nie ma jeszcze
 * żadnego działającego. `false` = biblioteka zna już modele ChatGPT (np. z innego urządzenia) i zostaje bez zmian.
 */
export function addStarterModels(plugin: ResolverPluginLike, models: readonly ModelInfo[]): boolean {
    const pkm = settingsOf(plugin);
    const { ids, defaultId } = pickStarterModels(models);
    if (!pkm || !defaultId || entriesOf(pkm, 'main').some(entry => entry.platform === CHATGPT)) return false;
    const hadWorking = keepWorkingDefault(plugin, pkm);
    const main = entriesOf(pkm, 'main');
    // Model ze starych ustawień mógł już być z ChatGPT.
    for (const id of ids) if (!main.some(isAccountModel(id))) main.push({ platform: CHATGPT, model: id, isDefault: false });
    if (!hadWorking) makeDefault(main, defaultId);
    changed(plugin, pkm);
    return true;
}

export interface AccountModelRow {
    id: string;
    name: string;
    shown: boolean;
    isDefault: boolean;
}

/** Katalog konta i to, co biblioteka mówi o każdym modelu. Włączony model, którego konto już nie ma, stoi na końcu, żeby dało się go wyłączyć. */
export function listAccountModels(plugin: ResolverPluginLike, models: readonly ModelInfo[]): AccountModelRow[] {
    const main = settingsOf(plugin)?.modelLibrary?.main ?? [];
    const current = defaultEntry(main);
    const row = (id: string, name: string): AccountModelRow => ({
        id, name, shown: main.some(isAccountModel(id)), isDefault: !!current && isAccountModel(id)(current),
    });
    const missing = main.filter(entry => entry.platform === CHATGPT && !models.some(model => model.id === entry.model));
    return [...models.map(model => row(model.id, model.name || model.id)), ...missing.map(entry => row(entry.model, entry.model))];
}

/** `false` = to model domyślny, więc zostaje włączony. */
export function showAccountModel(plugin: ResolverPluginLike, id: string, shown: boolean): boolean {
    const pkm = settingsOf(plugin);
    if (!pkm) return false;
    keepWorkingDefault(plugin, pkm);
    const main = entriesOf(pkm, 'main');
    const matches = isAccountModel(id), current = defaultEntry(main);
    if (shown && !main.some(matches)) main.push({ platform: CHATGPT, model: id, isDefault: !main.length });
    if (!shown) {
        if (current && matches(current)) return false;
        removeWhere(main, matches);
    }
    changed(plugin, pkm);
    return true;
}

export function setDefaultAccountModel(plugin: ResolverPluginLike, id: string): void {
    const pkm = settingsOf(plugin);
    if (!pkm) return;
    makeDefault(entriesOf(pkm, 'main'), id);
    changed(plugin, pkm);
}

/** Model z konta, którym jadą subagenci; `null` = jadą innym albo nie mają osobnego. */
export function helperAccountModel(plugin: ResolverPluginLike): string | null {
    const current = defaultEntry(settingsOf(plugin)?.modelLibrary?.minion);
    return current?.platform === CHATGPT ? current.model : null;
}

/**
 * Wybór modelu z konta dla subagentów. `null` go cofa: wraca domyślny sprzed wyboru, a wpisy dodane w sekcji Modele zostają.
 * Wyjątek: gdy zostałyby same modele ChatGPT, znikają, bo pierwszy z nich i tak byłby w użyciu.
 */
export function setHelperAccountModel(plugin: ResolverPluginLike, id: string | null): void {
    const pkm = settingsOf(plugin);
    if (!pkm) return;
    const entries = entriesOf(pkm, 'minion'), current = defaultEntry(entries);
    const fromAccount = (entry: ModelLibraryEntry) => entry.platform === CHATGPT;
    if (!id && !(current && fromAccount(current))) return;
    if (id && current && !fromAccount(current)) {
        for (const entry of entries) delete entry.beforeChatGpt;
        current.beforeChatGpt = true;
    }
    removeWhere(entries, entry => entry.fromChatGptCard === true && entry.model !== id);
    if (id) {
        if (!entries.some(isAccountModel(id))) entries.push({ platform: CHATGPT, model: id, fromChatGptCard: true });
        makeDefault(entries, id);
    } else {
        const next = entries.find(entry => entry.beforeChatGpt && !fromAccount(entry)) ?? entries.find(entry => !fromAccount(entry));
        if (!next) removeWhere(entries, fromAccount);
        for (const entry of entries) {
            entry.isDefault = entry === next;
            delete entry.beforeChatGpt;
        }
    }
    changed(plugin, pkm);
}
