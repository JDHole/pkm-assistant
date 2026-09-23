import { log } from '../../core/utils/Logger.js';
import { UiIcons } from '../crystal-soul/index.js';
import type { PluginApi } from '../../core/index.js';
import type { App, TFile, TAbstractFile, EventRef } from 'obsidian';

/** Kontrakt pluginu widziany przez ten moduł — `app` zawężony do realnego Obsidian `App`
 *  (moduł realnie woła `app.vault.*`, których minimalny `AppLike` z `PluginApi` nie modeluje).
 *  Intersection zamiast `extends PluginApi { app: App }`: `DataAdapter` (prawdziwy typ) nie ma
 *  sygnatury indeksowej `AppLike.vault.adapter`, a `extends` na interfejsie to sprawdza.
 *  `Omit<PluginApi,'app'>` też nie działa — `PluginApi` ma `[key:string]: unknown`, więc
 *  `keyof PluginApi` zwija się do `string` i `Omit`/`Pick` gubią konkretne sygnatury metod. */
export type MentionAutocompletePlugin = PluginApi & { app: App };

interface MentionAutocompleteOptions {
    onChange?: (mentions: MentionChip[]) => void;
}

/** Chip dodany nad polem czatu (`getMentions()`). */
export interface MentionChip {
    type: string;
    name: string;
    path: string;
    icon: string;
}

/** Kandydat notatki/folderu zwrócony przez `queryCandidates()`. */
export interface MentionSuggestionItem {
    type: 'note' | 'folder';
    name: string;
    path: string;
    icon: string;
}

/** Wpis cache'u notatek — patrz `_ensureCaches`. */
interface NoteCacheEntry {
    file: TFile;
    basenameLower: string;
    pathLower: string;
}

/** Wpis cache'u folderów — patrz `_ensureCaches`. `TAbstractFile`, nie `TFolder`: kod czyta
 *  tylko `.name`/`.path` (oba na `TAbstractFile`), a odsianie folderów niżej celowo nie
 *  zawęża typu (patrz komentarz przy filtrze). */
interface FolderCacheEntry {
    folder: TAbstractFile;
    nameLower: string;
    pathLower: string;
}

/**
 * MentionAutocomplete — USŁUGA vaultowego wyszukiwania `@`-wzmianek (indeks/cache/fuzzy) +
 * rejestr chipów. Do 2.2.9 klasa renderowała TEŻ własny dropdown i obsługiwała klawisze na
 * `@` — dwa niezależne popupy (ten i `TriggerPopup`) walczyły wtedy o ten sam znak (Z1 w
 * `SPEC_W1_zalaczniki.md`: `stopPropagation()` w `chat_ui.ts` nie zatrzymywał drugiego
 * listenera na tym samym elemencie, więc strzałki/Enter sterowały OBOMA naraz). Fix: JEDEN
 * popup na `@` — `TriggerPopup` (`modules/chat/chat/TriggerPopup.ts`) renderuje sekcje
 * Notatki/Foldery obok Sub-agentów/Skilli/MCP i woła `queryCandidates()`/`commitMention()`
 * poniżej. Ta klasa nie ma już WŁASNEGO DOM-u popupu ani nasłuchu klawiszy na `@`.
 *
 * Zostaje: cache notatek/folderów (invalidacja zdarzeniami vaulta), rejestr chipów
 * (`getMentions`/`hasMentions`/`clear`/`removeMention`), i sama wstawka do textarea
 * (`commitMention`, dawne `_selectItem`) — `chat_model.ts:271-313` (`_resolveMentions`)
 * czyta `getMentions()` bez zmian.
 *
 * Usage:
 *   const autocomplete = new MentionAutocomplete(textarea, plugin, { onChange });
 *   const { notes, folders } = autocomplete.queryCandidates('foo');
 *   autocomplete.commitMention(notes[0], { start, end });
 *   // autocomplete.getMentions() → [{type, name, path, icon}]
 *   // autocomplete.destroy() → cleanup (cache listeners)
 */
export class MentionAutocomplete {
    declare textarea: HTMLTextAreaElement;
    declare plugin: MentionAutocompletePlugin;
    declare onChange: (mentions: MentionChip[]) => void;
    declare mentions: MentionChip[];
    declare _notesCache: NoteCacheEntry[] | null;
    declare _foldersCache: FolderCacheEntry[] | null;
    declare _vaultCacheRefs: EventRef[];
    declare _invalidateVaultCache: () => void;

    constructor(textarea: HTMLTextAreaElement, plugin: MentionAutocompletePlugin, options: MentionAutocompleteOptions = {}) {
        this.textarea = textarea;
        this.plugin = plugin;
        this.onChange = options.onChange || (() => {});

        /** @type {Array<{type: string, name: string, path: string, icon: string}>} */
        this.mentions = [];

        // Without this cache, `queryCandidates()` would re-fetch notes/folders from the vault
        // (getMarkdownFiles/getAllLoadedFiles) AND re-lowercased on every single keystroke
        // inside an '@' mention — O(rozmiar vaulta) work on the keystroke path. Both lists
        // are built ONCE, lazily, on first use (`_ensureCaches`), with basename/path
        // lowercased up front, and invalidated only when the vault actually changes.
        this._notesCache = null;
        this._foldersCache = null;
        this._vaultCacheRefs = [];
        this._invalidateVaultCache = () => {
            // `renderView()` in chat_ui.ts builds a NEW
            // MentionAutocomplete on every skin change without calling `destroy()` on the old
            // one (that lifecycle belongs to modules/chat, out of scope here) — the old
            // instance's textarea gets detached from the live DOM, but its vault listeners
            // and cache kept living forever. Self-heal instead: once OUR textarea is no longer
            // connected to the document, the first vault event we see tears US down.
            if (this.textarea && this.textarea.isConnected === false) {
                this.destroy();
                return;
            }
            this._notesCache = null;
            this._foldersCache = null;
        };
        const vault = this.plugin?.app?.vault;
        if (vault?.on) {
            this._vaultCacheRefs = [
                vault.on('create', this._invalidateVaultCache),
                vault.on('delete', this._invalidateVaultCache),
                vault.on('rename', this._invalidateVaultCache),
            ].filter(Boolean);
            // Backstop: also tie these refs to plugin unload, in case destroy() never runs
            // and the DOM-detach self-heal above never fires (e.g. Obsidian disabling the
            // plugin entirely rather than the chat view being closed/recreated).
            if (this.plugin?.registerEvent) {
                for (const ref of this._vaultCacheRefs) {
                    this.plugin.registerEvent(ref);
                }
            }
        }
    }

    // ═══════════════════════════════════════════
    // VAULT CACHE — built once, invalidated by vault events
    // ═══════════════════════════════════════════

    _ensureCaches() {
        const vault = this.plugin.app.vault;
        if (this._notesCache === null) {
            this._notesCache = vault.getMarkdownFiles()
                .filter((f) => !f.path.startsWith('.')) // skip hidden
                .map((f) => ({
                    file: f,
                    basenameLower: f.basename.toLowerCase(),
                    pathLower: f.path.toLowerCase(),
                }));
        }
        if (this._foldersCache === null) {
            const allFiles = vault.getAllLoadedFiles();
            this._foldersCache = allFiles
                // TS-boundary: TAbstractFile nie ma wspólnego dyskryminatora TFolder/TFile w
                // typach - `children` istnieje tylko na TFolder. Test obecności pola (nie
                // predykat `f is TFolder`, którego `obsidianmd/no-tfile-tfolder-cast` zabrania;
                // nie `instanceof TFolder` - nowy warunek runtime zmieniłby bundle). `folder`
                // w cache'u zostaje `TAbstractFile` - kod niżej czyta tylko .name/.path.
                .filter((f) => (f as { children?: unknown }).children !== undefined)
                .filter((f) => !f.path.startsWith('.')) // skip hidden
                .map((f) => ({
                    folder: f,
                    nameLower: f.name.toLowerCase(),
                    pathLower: f.path.toLowerCase(),
                }));
        }
    }

    // ═══════════════════════════════════════════
    // QUERY — pure lookup against the cache, no DOM/render side effects.
    // ═══════════════════════════════════════════

    /**
     * Notatki/foldery pasujące do `query` — TA SAMA logika dopasowania/sortowania, jaką miał
     * dawny prywatny `_updateSuggestions()`. `category: 'folder'` ogranicza wynik do folderów
     * (odpowiednik prefiksu `@folder:`); `null` (domyślnie) szuka notatek i dokłada foldery,
     * gdy trafień notatek jest mało (ten sam heurystyk co wcześniej). Wołający (`TriggerPopup`)
     * decyduje, jak podzielić `query`/`category` z tekstu po `@`.
     */
    queryCandidates(query: string, category: 'folder' | null = null): { notes: MentionSuggestionItem[]; folders: MentionSuggestionItem[] } {
        this._ensureCaches();
        const q = (query || '').toLowerCase();

        if (category === 'folder') {
            const folders = this._foldersCache!
                .filter((entry) => entry.pathLower.includes(q))
                .slice(0, 10)
                .map((entry): MentionSuggestionItem => ({ type: 'folder', name: entry.folder.name, path: entry.folder.path, icon: UiIcons.folder(14) }));
            return { notes: [], folders };
        }

        const notes = this._notesCache!
            .filter((entry) => entry.basenameLower.includes(q) || entry.pathLower.includes(q))
            .sort((a, b) => {
                // Prioritize basename match over path match
                const aBase = a.basenameLower.includes(q) ? 0 : 1;
                const bBase = b.basenameLower.includes(q) ? 0 : 1;
                if (aBase !== bBase) return aBase - bBase;
                // Then by modification time (newest first)
                return (b.file.stat?.mtime || 0) - (a.file.stat?.mtime || 0);
            })
            .slice(0, 10)
            .map((entry): MentionSuggestionItem => ({ type: 'note', name: entry.file.basename, path: entry.file.path, icon: UiIcons.file(14) }));

        // Also show folders if no category filter and few notes
        let folders: MentionSuggestionItem[] = [];
        if (notes.length < 5 && q.length > 0) {
            folders = this._foldersCache!
                .filter((entry) => entry.nameLower.includes(q))
                .slice(0, 3)
                .map((entry): MentionSuggestionItem => ({ type: 'folder', name: entry.folder.name, path: entry.folder.path, icon: UiIcons.folder(14) }));
        }
        return { notes, folders };
    }

    // ═══════════════════════════════════════════
    // COMMIT — insert chip exactly like the retired dropdown did (Z1)
    // ═══════════════════════════════════════════

    /**
     * Commit a note/folder pick: replace `[range.start, range.end)` in the textarea with
     * `@[Name] `, push the mention chip (dedup by path), fire `onChange` + an `input` event so
     * the textarea auto-resizes. Extracted from the retired dropdown's `_selectItem` so
     * `TriggerPopup` (single `@` popup — Z1) can commit through the EXACT SAME insertion this
     * class always did, just driven by an explicit range instead of internal dropdown state.
     */
    commitMention(item: MentionSuggestionItem, range: { start: number; end: number }): void {
        const value = this.textarea.value;
        const before = value.slice(0, Math.max(0, range.start));
        const after = value.slice(Math.max(range.start, range.end));
        const mentionTag = `@[${item.name}] `;
        this.textarea.value = before + mentionTag + after;
        const newCursor = before.length + mentionTag.length;
        this.textarea.setSelectionRange(newCursor, newCursor);
        this.textarea.focus();

        // Check for duplicates
        if (this.mentions.some((m) => m.path === item.path)) {
            log.debug('MentionAutocomplete', `Already added: ${item.path}`);
            return;
        }

        // Add mention
        this.mentions.push({
            type: item.type,
            name: item.name,
            path: item.path,
            icon: item.icon,
        });

        this.onChange(this.mentions);

        // Trigger input resize
        this.textarea.dispatchEvent(new Event('input'));

        log.debug('MentionAutocomplete', `Added chip: ${item.type} "${item.path}"`);
    }

    // ═══════════════════════════════════════════
    // PUBLIC API
    // ═══════════════════════════════════════════

    /**
     * Get current mention chips.
     * @returns {Array<{type: string, name: string, path: string, icon: string}>}
     */
    getMentions() {
        return [...this.mentions];
    }

    /**
     * Check if there are any mention chips.
     * @returns {boolean}
     */
    hasMentions() {
        return this.mentions.length > 0;
    }

    /**
     * Clear all mentions (call after send).
     */
    clear() {
        this.mentions = [];
        this.onChange(this.mentions);
    }

    /**
     * Remove a mention by index (called from AttachmentManager chip bar).
     * @param {number} index
     */
    removeMention(index: number) {
        if (index >= 0 && index < this.mentions.length) {
            const mention = this.mentions[index];
            // Remove corresponding @[Name] from textarea text
            const tag = `@[${mention.name}]`;
            const value = this.textarea.value;
            const pos = value.indexOf(tag);
            if (pos !== -1) {
                const end = pos + tag.length;
                const hasTrailingSpace = value[end] === ' ';
                this.textarea.value = value.slice(0, pos) + value.slice(end + (hasTrailingSpace ? 1 : 0));
            }
            this.mentions.splice(index, 1);
            this.onChange(this.mentions);
        }
    }

    // ═══════════════════════════════════════════
    // CLEANUP
    // ═══════════════════════════════════════════

    destroy() {
        const vault = this.plugin?.app?.vault;
        for (const ref of this._vaultCacheRefs) {
            vault?.offref?.(ref);
        }
        this._vaultCacheRefs = [];
    }
}
