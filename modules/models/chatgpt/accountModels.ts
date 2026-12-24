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

type LibrarySettings = Pick<PkmModelSettings, 'chat' | 'modelLibrary' | 'minionPlatform' | 'minionModel'>
    & { secureStorage?: { refs?: Record<string, unknown> } };

/** Rodzina to ostatni człon nazwy: `GPT-6.2-Sol` i `GPT-6.2 Sol` dają `sol`. */
export function modelFamily({ id, name }: Pick<ModelInfo, 'id' | 'name'>): string {
    return (name || id).trim().split(/[-\s]+/).at(-1)!.toLowerCase();
}

/** Zestaw na start: pierwszy model każdej rodziny w kolejności serwera, najwyżej trzy. */
export function pickStarterModels(models: readonly ModelInfo[]): { ids: string[]; defaultId: string | null } {
    const firsts = new Map<string, string>();
    for (const model of models) {
        const family = modelFamily(model);
        if (!firsts.has(family)) firsts.set(family, model.id);
    }
    const ids = [...firsts.values()].slice(0, STARTER_LIMIT);
    const everyday = firsts.get(EVERYDAY_FAMILY);
    return { ids, defaultId: everyday && ids.includes(everyday) ? everyday : ids[0] ?? null };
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
function defaultEntry(entries: readonly ModelLibraryEntry[] | undefined): ModelLibraryEntry | undefined {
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

/** Pierwszy wpis w pustej bibliotece staje się domyślny, więc najpierw wchodzi do niej to, co działało do tej pory. */
function keepWorkingDefault(plugin: ResolverPluginLike, pkm: LibrarySettings): boolean {
    const main = entriesOf(pkm, 'main');
    if (main.length) return main.some(entry => hasCredentials(plugin, pkm, entry.platform));
    const legacy = workingLegacyModel(plugin, pkm);
    if (legacy) main.push(legacy);
    return !!legacy;
}

function changed(plugin: ResolverPluginLike, pkm: LibrarySettings): void {
    syncLegacyModelKeys(pkm, pkm.chat ??= {});
    clearModelCache();
    if (plugin?.env) plugin.env.chatModel = null;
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
    for (const id of ids) main.push({ platform: CHATGPT, model: id, isDefault: false });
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
    const index = main.findIndex(isAccountModel(id));
    if (shown && index < 0) main.push({ platform: CHATGPT, model: id, isDefault: !main.length });
    if (!shown && index >= 0) {
        if (defaultEntry(main) === main[index]) return false;
        main.splice(index, 1);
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

/** `null` zdejmuje modele ChatGPT z subagentów; wpisy innych dostawców zostają. */
export function setHelperAccountModel(plugin: ResolverPluginLike, id: string | null): void {
    const pkm = settingsOf(plugin);
    if (!pkm) return;
    const others = entriesOf(pkm, 'minion').filter(entry => entry.platform !== CHATGPT);
    pkm.modelLibrary!.minion = others;
    if (id) makeDefault(others, id);
    else if (others.length && !others.some(entry => entry.isDefault)) others[0].isDefault = true;
    changed(plugin, pkm);
}
