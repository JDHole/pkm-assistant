/**
 * AccessGuard — Whitelist-based access control for agents.
 *
 * Filozofia: agent widzi TYLKO foldery/pliki z focusFolders.
 * Reszta vaulta NIE ISTNIEJE. Puste focusFolders = zero dostępu do zwykłego vaulta.
 *
 * .pkm-assistant/ obsługiwany osobno — memory tools (memory_save, memory_delete, memory_sessions, memory_summaries)
 * mają własny dostęp, vault tools NIE sięgają do .pkm-assistant/.
 * Wyjątek: playbook.md i vault_map.md agenta — zawsze widoczne.
 */

import { log } from '../utils/Logger.js';
import { tm } from '../i18n/index.js';
import { expandFocusEntries } from './vaultGroups.js';
import { sanitizePath, isPrivateDraftPath } from './keySanitizer.js';
import { getAgentSafeName } from '../utils/agentSlug.js';
import { globPatternToRegex } from './globPattern.js';
import type { FocusEntry, FocusFolder, VaultGroup } from './vaultGroups.js';

/** Minimalny kształt błędu w `catch` (err jest `unknown`). */

/** Werdykt strażnika: wpuścić czy nie, i dlaczego (`reason` bywa pokazywany modelowi/userowi). */
export interface AccessDecision {
    allowed: boolean;
    reason: string;
}

/**
 * Kształt agenta, jakiego POTRZEBUJE strażnik — świadomie strukturalny wycinek klasy `Agent`
 * (`modules/agents`), żeby core nie zależał od modułu. Typ jest NIE-nullowalny: `agent?.` w ciele
 * to pas bezpieczeństwa dla wołaczy z .js, a nie zaproszenie do podawania `null`.
 */
export interface GuardedAgent {
    name?: string;
    admin_access?: boolean;
    focusFolders?: FocusEntry[] | null;
    permissions?: { guidance_mode?: boolean } | null;
}

/**
 * Foldery `scope.folders` sub-agenta. Stary JSDoc mówił `string[]`, ale `_isInSubScope` czyta
 * też `entry?.path` — czyli realnie przechodzą tędy również wpisy obiektowe.
 */
export type ScopeFolders = Array<string | FocusFolder>;

/** Dodatkowe opcje sprawdzenia dostępu. */
export interface AccessCheckOptions {
    scopeFolders?: ScopeFolders | null;
    /**
     * Czy `targetPath` jest ŚCIEŻKĄ VAULTOWĄ (a nie zapytaniem, adresem URL czy
     * adresatem wiadomości). Domyślnie `true` - fail-closed, bo nowy wołacz najczęściej
     * przyjdzie ze ścieżką i ma dostać pełną ocenę bez proszenia się o nią.
     *
     * `false` mówi strażnikowi: „to w ogóle nie jest ścieżka" - oznacza NATYCHMIASTOWE
     * `{ allowed: true, reason: 'non-vault-target' }`, przed kanonizacją i przed każdą
     * bramką ścieżkową. Podaje je `PermissionSystem` dla akcji nie-vaultowych (`web.*`,
     * `agent.message`, `delegate`, `external.call`). Uzasadnienie i lista właściwych
     * bramek: komentarz w `checkAccess`.
     */
    targetIsVaultPath?: boolean;
}

/** Element wyniku, z którego domyślny ekstraktor ścieżek wyciąga `path`. */
interface PathBearing {
    path?: string;
}

export class AccessGuard {

    /** Zwykły vault bez listy folderów. Tę odpowiedź pokazują też profil agenta i zgody w czacie. */
    static seesWholeVault(agent: Pick<GuardedAgent, 'admin_access' | 'permissions'> | null | undefined): boolean {
        return agent?.admin_access === true || agent?.permissions?.guidance_mode === true;
    }

    /** No-Go folders — set once at plugin init */
    static _noGoFolders: string[] = [];

    /** Czy lista usera ma choć jeden folder; `null` = ustawień jeszcze nie wczytano. */
    static _hasUserNoGo: boolean | null = null;

    /** Vault folder groups - set at init + on settings change */
    static _vaultGroups: VaultGroup[] = [];

    /** Compiled regex cache for _matchesEntry patterns */
    static _regexCache: Map<string, RegExp> = new Map();

    /** Hardcoded system No-Go — blocked unless agent has explicit admin_access.
     *  `.trash` = kosz Obsidiana — bez sensu dawac dostep, i jako JEDYNY wpis tej listy nie ma
     *  odpowiednika w API Obsidiana (nazwa jest stała).
     *
     *  Folderu konfiguracji Obsidiana TU NIE MA i nie wolno go tu dopisywać: jego nazwę ustala
     *  user (`Vault#configDir`), więc przychodzi z ŻYWEGO odczytu przez `setConfigDir`, a do
     *  strefy zakazanej dokłada ją `setNoGoFolders`. Dopóki nie jest znana, dna pilnuje
     *  fail-closed w `_isNoGo`. */
    static SYSTEM_NO_GO = ['.trash'];

    /**
     * Nazwa folderu konfiguracji Obsidiana, wzięta z żywego `Vault#configDir`.
     *
     * `null` NIE znaczy „`.obsidian`" — znaczy „JESZCZE NIE WIEM". Ta różnica jest tu
     * sednem: zgadnięta nazwa przepuszczałaby prawdziwy folder configu (przemianowany),
     * a `null` włącza fail-closed w `_isNoGo` (patrz tam).
     */
    static _configDir: string | null = null;

    /**
     * Honor Vault#configDir (catalog guideline): the config folder can be renamed
     * by the user, and the renamed folder must stay No-Go. Called from main.js init.
     * @param dir - `unknown`, bo wartość idzie wprost z API Obsidiana / ustawień, a metoda
     *   sama sprawdza `typeof` zanim jej dotknie.
     */
    static setConfigDir(dir: unknown): void {
        if (dir && typeof dir === 'string') {
            AccessGuard._configDir = dir.replace(/\\/g, '/').replace(/\/$/, '');
        }
    }

    /**
     * Set global No-Go folders (called at plugin load and from settings).
     * The config folder and .trash are ALWAYS included — hardcoded, not removable.
     * @param folders
     */
    static setNoGoFolders(folders: string[] | null | undefined): void {
        // Wpis No-Go i porównywana ścieżka MUSZĄ przejść tę samą normalizację, inaczej
        // „./Prywatne/" z ustawień nie łapie „Prywatne/x.md" z argumentów modelu.
        // Tą normalizacją jest `_normalizeForDenyCompare` - wpisy lądują tu złożone
        // z małych liter, więc „Prywatne/" i „prywatne" to JEDEN wpis, a nie dwa.
        const userFolders = (folders || []).map(f => AccessGuard._normalizeForDenyCompare(f));
        AccessGuard._hasUserNoGo = userFolders.some(Boolean);
        // Merge: hardcoded system No-Go + real config dir (TYLKO gdy znany) + user No-Go (deduplicate).
        // Nieznany configDir NIE wchodzi tu żadnym zamiennikiem — dna pilnuje wtedy `_isNoGo`.
        const configDir = AccessGuard._configDir ? [AccessGuard._configDir] : [];
        const all = [...AccessGuard.SYSTEM_NO_GO, ...configDir, ...userFolders]
            .map(f => AccessGuard._normalizeForDenyCompare(f))
            .filter(Boolean);
        AccessGuard._noGoFolders = [...new Set(all)];
    }

    /**
     * Lekka normalizacja KSZTAŁTU ścieżki do porównania (nie mylić z `sanitizePath`).
     *
     * Robi dokładnie tyle, ile trzeba, żeby dwa zapisy tej samej ścieżki dały ten sam ciąg:
     * `\` → `/`, kolaps `//`, ucięcie wiodących/końcowych `/`, wycięcie segmentów `.`.
     * ŚWIADOMIE NIE dekoduje `%XX` - to robi `sanitizePath` warstwę wyżej.
     *
     * WIELKOŚCI LITER NIE RUSZA - i to jest wybór, nie przeoczenie. Ta funkcja jest
     * wspólną podstawą dla obu stron bramki, a strony te celowo różnią się wrażliwością:
     *
     *   • bramka ZAKAZU (No-Go) → `_normalizeForDenyCompare`, czyli TEN kształt
     *     PLUS złożenie liter (`toLowerCase`). Zakaz ma łapać za dużo, nie za mało;
     *   • bramka ZEZWOLENIA (whitelista `focusFolders`, `scope.folders` suba) → własne
     *     dopasowanie w `_matchesEntry`, DOSŁOWNE co do wielkości liter. Zezwolenie ma
     *     wpuszczać za mało, nie za dużo: literówka w ustawieniach kończy się odmową,
     *     a nie cichym poszerzeniem obszaru agenta.
     *
     * Oba kierunki są fail-closed - po prostu „bezpiecznie" znaczy dla nich co innego.
     * @private
     */
    static _normalizeForCompare(p: string | null | undefined): string {
        if (!p || typeof p !== 'string') return '';
        return p.replace(/\\/g, '/').split('/').filter(c => c !== '' && c !== '.').join('/');
    }

    /**
     * Normalizacja do porównania z bramką ZAKAZU (No-Go).
     *
     * Porównanie ze strefą No-Go musi być NIEWRAŻLIWE na wielkość liter: Windows i macOS
     * jej nie rozróżniają, więc `Projekty/prywatne/tajne.md` i `Projekty/Prywatne/tajne.md`
     * to na tych systemach JEDEN I TEN SAM PLIK - a porównanie bajt w bajt (bez `toLowerCase`)
     * przepuszczałoby jeden zapis i blokowało drugi. To samo dotyczy wpisów systemowych i
     * folderu konfiguracji (`.TRASH/x.md`, `.Obsidian/workspace.json` przy configDir
     * `.obsidian`). `isProtectedPath` (`keySanitizer.ts`)
     * składa litery od zawsze i dlatego tej luki nie ma.
     *
     * Ta funkcja robi więc DOKŁADNIE to samo co `isProtectedPath`: `\` → `/`, `NFC`,
     * `toLowerCase()` - a na to nakłada kształt z `_normalizeForCompare` (puste segmenty
     * i `.` wypadają).
     *
     * Cena na vaultcie NAPRAWDĘ case-sensitive (Linux): zakaz obejmie też „sąsiada"
     * różniącego się jedną literą - folder `prywatne/` obok `Prywatne/` stanie się
     * niedostępny, choć user zakazał tylko jednego. Świadomie zaakceptowane: lepiej
     * zakazać za dużo niż wypuścić plik, który miał być zakazany.
     * @private
     */
    static _normalizeForDenyCompare(p: string | null | undefined): string {
        if (!p || typeof p !== 'string') return '';
        return AccessGuard._normalizeForCompare(p.replace(/\\/g, '/').normalize('NFC').toLowerCase());
    }

    /**
     * Set the global vault folder groups. Called at plugin init and whenever the user
     * edits groups in Settings→Vault, so `{group}` references in agent focus folders resolve live.
     * @param groups
     */
    static setVaultGroups(groups: VaultGroup[] | null | undefined): void {
        AccessGuard._vaultGroups = Array.isArray(groups) ? groups : [];
    }

    /**
     * Check if a path is in the No-Go zone.
     *
     * Porównanie idzie BEZ rozróżniania wielkości liter (patrz
     * `_normalizeForDenyCompare`). To jedyne miejsce, w którym pytamy „czy to strefa
     * zakazana" - wołacze poza `PermissionSystem` (m.in. bramka załączników w
     * `modules/chat/chat/chat_model.ts`) dostają tę samą regułę przez tę funkcję.
     *
     * FAIL-CLOSED przy NIEZNANYM folderze konfiguracji (`_configDir === null`, czyli przed
     * `setConfigDir` albo gdy Obsidian nic nie podał): nie wiem, gdzie jest konfiguracja
     * Obsidiana, więc nie wpuszczam do żadnego ukrytego folderu. Każda ścieżka, której
     * PIERWSZY segment zaczyna się od kropki, jest wtedy strefą zakazaną.
     *
     * Jedyny wyjątek to `.pkm-assistant` (i jego wnętrze) — bebechy pluginu mają WŁASNĄ
     * bramkę `_checkPkmPath`, sprawdzaną w `checkAccess` PO tej; bez wyjątku agent straciłby
     * własną pamięć, skille i artefakty.
     *
     * Gdy configDir jest znany, zgadywanie przestaje być potrzebne i decyduje wyłącznie
     * migawka `_noGoFolders` (system + configDir + wpisy usera) - jak dotąd.
     */
    static _isNoGo(targetPath: string | null | undefined): boolean {
        if (!targetPath) return false;
        // Cel w tej samej normalizacji co wpisy (patrz `_normalizeForDenyCompare`).
        const norm = AccessGuard._normalizeForDenyCompare(targetPath);
        if (!norm) return false;
        if (AccessGuard._configDir === null) {
            const firstSegment = norm.split('/')[0];
            if (firstSegment.startsWith('.') && firstSegment !== '.pkm-assistant') return true;
        }
        if (AccessGuard._noGoFolders.length === 0) return false;
        return AccessGuard._noGoFolders.some(ng =>
            norm === ng || norm.startsWith(ng + '/')
        );
    }

    /**
     * Czy strefa No-Go obowiązuje TEGO agenta na tej ścieżce: `_isNoGo` plus jedyny wyjątek,
     * `admin_access` (wywołanie z zakresem suba z niego nie korzysta). Sama strefa, bez plików
     * chronionych, whitelisty i `sanitizePath`, więc działa dla każdej nazwy pliku z vaulta.
     */
    static isNoGoFor(
        agent: Pick<GuardedAgent, 'admin_access'> | null | undefined,
        targetPath: string | null | undefined,
        hasScope = false,
    ): boolean {
        if (agent?.admin_access === true && !hasScope) return false;
        return AccessGuard._isNoGo(targetPath);
    }

    /**
     * To samo pytanie o treść z NIEZNANEJ ścieżki: agent bez wyjątku jej nie dostaje, dopóki user ma jakąkolwiek
     * strefę. Same wpisy systemowe nie zatrzymują, bo zaznaczenie w edytorze nie pochodzi z kosza ani z folderu configu.
     */
    static mayBeNoGoFor(agent: Pick<GuardedAgent, 'admin_access'> | null | undefined): boolean {
        return agent?.admin_access !== true && AccessGuard._hasUserNoGo !== false;
    }

    /**
     * Bariera scope sub-agenta (`scope.folders` z SUB_AGENT.yaml).
     *
     * Bez tej bramki `scope` byłby WYŁĄCZNIE tekstem w prompcie suba - model mógłby go
     * zignorować i sięgnąć wszędzie tam, gdzie sięga rodzic. Foldery są więc realną,
     * KONIUNKCYJNĄ bramką: ścieżka w zwykłym vaulcie musi przejść zarówno reguły rodzica,
     * jak i ten filtr.
     *
     * Świadome granice:
     * - `.pkm-assistant/**` NIE jest objęte - tam rządzi wyłącznie `_checkPkmPath` rodzica
     *   (pamięć/skille/artefakty suba to nie „foldery robocze").
     * - No-Go i pliki chronione zostają nietknięte (są warstwą wyżej / obok).
     * - `admin_access` rodzica NIE zwalnia z tej bariery - dlatego sprawdzenie idzie PRZED
     *   skrótem admina (fail-closed: sub admina nadal siedzi w swoim kącie).
     *
     * @private
     * @param targetPath
     * @param scopeFolders
     * @returns obiekt odmowy albo null (brak zastrzeżeń)
     */
    static _checkSubScope(
        targetPath: string | null | undefined,
        scopeFolders: ScopeFolders | null | undefined,
    ): AccessDecision | null {
        if (AccessGuard._isInSubScope(targetPath, scopeFolders)) return null;

        log.debug('AccessGuard', `SUB-SCOPE BLOCKED: ${targetPath} (poza scope.folders suba)`);
        return {
            allowed: false,
            // Asercja, nie `?.`: dotarcie tutaj oznacza, że `_isInSubScope` zwróciło false,
            // a to jest możliwe WYŁĄCZNIE dla niepustej tablicy (patrz jej pierwsze dwie linie).
            reason: tm('security.sub_scope_denied', {
                path: targetPath,
                // Ta sama ekstrakcja co `_isInSubScope`: wpis bywa gołym stringiem albo
                // `{path, access}` — goły `.join()` dałby tu `[object Object]` dla wpisów-obiektów.
                folders: (scopeFolders as ScopeFolders).map(entry => (typeof entry === 'string' ? entry : (entry?.path ?? ''))).join(', '),
            })
        };
    }

    /**
     * Czysty predykat bariery scope suba (bez logu i bez i18n), żeby ta sama
     * reguła mogła obsłużyć POJEDYNCZE sprawdzenie (`checkAccess`) i HURTOWE cięcie wyników
     * (`filterResults`). Bez tego `search`/`list` oddawałyby subowi nagłówki i excerpty
     * z całego obszaru rodzica, choć otwarcie tych plików jest dla niego zablokowane.
     *
     * @private
     * @param targetPath
     * @param scopeFolders
     * @returns true = ścieżka mieści się w scope (albo scope nie obowiązuje)
     */
    static _isInSubScope(
        targetPath: string | null | undefined,
        scopeFolders: ScopeFolders | null | undefined,
    ): boolean {
        if (!Array.isArray(scopeFolders) || scopeFolders.length === 0) return true;
        // Brak ścieżki = akcja bez celu vaultowego (web, delegate, external) — nie nasza sprawa.
        if (!targetPath) return true;

        const norm = String(targetPath).replace(/\\/g, '/');
        const lower = norm.toLowerCase();
        if (lower === '.pkm-assistant/komunikator' || lower.startsWith('.pkm-assistant/komunikator/')) return false;
        // `.pkm-assistant/**` zostaje przy regułach rodzica (`_checkPkmPath`) — pamięć/skille
        // /artefakty suba to nie „foldery robocze".
        if (norm.toLowerCase() === '.pkm-assistant' || norm.toLowerCase().startsWith('.pkm-assistant/')) return true;

        for (const entry of scopeFolders) {
            const pattern = typeof entry === 'string' ? entry : entry?.path;
            if (pattern && AccessGuard._matchesEntry(norm, pattern)) return true;
        }
        return false;
    }

    /**
     * PRZECIĘCIE dwóch zakresów folderów.
     *
     * Bez tej funkcji delegacja piętro niżej liczyłaby zakres wyłącznie z configu dziecka,
     * więc wnuk odpalony przez wąskiego suba (`scope.folders: ['Publiczne']`) startowałby
     * z zakresem `null`, czyli z pełnymi uprawnieniami agenta-rodzica. Zakres dziecka NIGDY
     * nie może być szerszy niż zakres tego, kto je zleca - stąd ta funkcja.
     *
     * Reguła na parę wpisów: zostaje ten WĘŻSZY (ten, który mieści się w drugim, liczone
     * tą samą metodą co bramka ścieżek — `_matchesEntry`). Wpisy rozłączne wypadają.
     *
     * @param caller foldery zlecającego (`null`/pusta = nie zawęża)
     * @param child foldery zlecanego (`null`/pusta = nie zawęża)
     * @returns `null` = żadna strona nie zawęża (zero nowych ograniczeń);
     *   niepusta lista = przecięcie; **pusta lista = zakresy ROZŁĄCZNE** — wołacz ma
     *   odmówić fail-closed (nie ma ani jednego folderu wspólnego dla obu stron).
     */
    static intersectScopeFolders(
        caller: ScopeFolders | null | undefined,
        child: ScopeFolders | null | undefined,
    ): ScopeFolders | null {
        const clean = (list: ScopeFolders | null | undefined): string[] => (Array.isArray(list) ? list : [])
            .map(entry => (typeof entry === 'string' ? entry : entry?.path))
            .filter((p): p is string => typeof p === 'string')
            .map(p => {
                const trimmed = p.trim();
                const normalized = AccessGuard._normalizeEntryPattern(trimmed);
                if (!normalized) return '';
                // Jeśli wpis bez `*` miał końcowy ukośnik, ale bez niego wyglądałby jak plik
                // (np. `Projekt.Alfa/`), zachowujemy pojedynczy końcowy `/`, żeby po przecięciu
                // nadal był traktowany jako folder w `_isInSubScope` i `intersectScopeFolders`.
                if (!normalized.includes('*')
                    && AccessGuard._isFolderPattern(trimmed, normalized)
                    && !AccessGuard._isFolderPattern(normalized, normalized)) {
                    return `${normalized}/`;
                }
                return normalized;
            })
            .filter(Boolean);

        const hasCaller = Array.isArray(caller) && caller.length > 0;
        const hasChild = Array.isArray(child) && child.length > 0;
        const c = clean(caller);
        const s = clean(child);
        // Niepusta lista bez ani jednego poprawnego wpisu oznacza całkowitą blokadę ([]),
        // nigdy „brak zakresu" (null) - inaczej zablokowany pod-agent otwierałby wnuka.
        if ((hasCaller && c.length === 0) || (hasChild && s.length === 0)) return [];
        if (c.length === 0) return s.length > 0 ? s : null;
        if (s.length === 0) return c;

        const out = new Set<string>();
        const stripTrailingSlash = (entry: string): string => entry.replace(/\/+$/, '');
        const isFileEntry = (entry: string): boolean => {
            const base = stripTrailingSlash(entry);
            return !AccessGuard._isFolderPattern(entry, base);
        };
        type GlobToken = { kind: 'any' } | { kind: 'seg' } | { kind: 'lit'; ch: string };
        const tokenizeGlob = (pattern: string): GlobToken[] => {
            const tokens: GlobToken[] = [];
            const pushWildcard = (kind: 'any' | 'seg') => {
                const last = tokens[tokens.length - 1];
                if (!last || last.kind === 'lit') tokens.push({ kind });
                else if (kind === 'any') tokens[tokens.length - 1] = { kind: 'any' };
            };
            for (const part of pattern.split(/(\*\*|\*)/)) {
                if (!part) continue;
                if (part === '**') pushWildcard('any');
                else if (part === '*') pushWildcard('seg');
                else for (const ch of part) tokens.push({ kind: 'lit', ch });
            }
            return tokens;
        };
        const globSubsumes = (narrowPattern: string, broadPattern: string): boolean => {
            const n = tokenizeGlob(narrowPattern);
            const b = tokenizeGlob(broadPattern);
            const memo = new Map<string, boolean>();
            const solve = (i: number, j: number): boolean => {
                if (i === n.length && j === b.length) return true;
                if (i === n.length) {
                    for (let r = j; r < b.length; r++) {
                        if (b[r].kind === 'lit') return false;
                    }
                    return true;
                }
                if (j === b.length) return false;
                const key = `${i}:${j}`;
                const cached = memo.get(key);
                if (cached !== undefined) return cached;
                const nt = n[i];
                const bt = b[j];
                let ok = false;
                if (bt.kind === 'any') {
                    ok = solve(i, j + 1) || solve(i + 1, j);
                } else if (bt.kind === 'seg') {
                    ok = solve(i, j + 1)
                        || ((nt.kind === 'seg' || (nt.kind === 'lit' && nt.ch !== '/')) && solve(i + 1, j));
                } else {
                    ok = nt.kind === 'lit' && nt.ch === bt.ch && solve(i + 1, j + 1);
                }
                memo.set(key, ok);
                return ok;
            };
            return solve(0, 0);
        };
        /**
         * Dowodzi `narrow ⊆ broad` bez zgadywania. Wpis bez globu to albo plik
         * (ostatni segment z kropką), albo folder obejmujący całe poddrzewo.
         * Zwraca `false`, gdy zawierania nie da się wykazać - wołacz zostaje
         * przy fail-closed (`[]`).
         */
        const isSubset = (narrow: string, broad: string): boolean => {
            if (narrow === broad) return true;

            const narrowBase = stripTrailingSlash(narrow);
            const broadBase = stripTrailingSlash(broad);

            // Rodzic bez globu: folder obejmuje siebie i całe poddrzewo, plik tylko siebie.
            if (!broad.includes('*')) {
                if (isFileEntry(broad)) return false;
                if (narrowBase === broadBase) return !narrow.includes('*');
                return narrowBase.startsWith(`${broadBase}/`);
            }

            if (!narrow.includes('*')) {
                // Konkretny plik: jeden ciąg, wystarczy dopasowanie.
                if (isFileEntry(narrow)) return AccessGuard._matchesEntry(narrowBase, broad);
                // Zwykły folder: sam folder ORAZ całe jego poddrzewo muszą pasować do `broad`.
                return AccessGuard._matchesEntry(narrowBase, broad) && globSubsumes(`${narrowBase}/**`, broad);
            }

            return globSubsumes(narrow, broad);
        };
        for (const a of c) {
            for (const b of s) {
                if (isSubset(b, a)) out.add(b);
                else if (isSubset(a, b)) out.add(a);
            }
        }
        return [...out];
    }

    /**
     * Check if agent can access a given path.
     * @param agent - Agent object with focusFolders
     * @param targetPath - path being accessed
     * @param accessLevel - required access level
     * @param opts - Extra options
     * @param opts.scopeFolders - foldery scope sub-agenta (koniunkcja z
     *   regułami rodzica). Brak/pusta lista = zero nowych ograniczeń.
     * @param opts.targetIsVaultPath - `false` = cel NIE jest ścieżką (zapytanie, URL,
     *   adresat) → strażnik wraca od razu z `non-vault-target`, bez kanonizacji i bez bramek
     *   ścieżkowych. Domyślnie `true`.
     */
    static checkAccess(
        agent: GuardedAgent,
        targetPath: string | null | undefined,
        accessLevel: 'read' | 'write' = 'read',
        opts: AccessCheckOptions = {},
    ): AccessDecision {
        // Cel, który NIE JEST ŚCIEŻKĄ, nie ma czego szukać w bramce ścieżek: No-Go, pliki
        // chronione, whitelista `focusFolders` i bariera `scope.folders` suba mierzą ścieżki,
        // a nie zapytania/adresy/adresatów. Gdyby ta gałąź nie wracała od razu, agent w trybie
        // „Tylko przypisane" z whitelistą `['A/']` dostawałby na `web_search "jak dziala X"`
        // odmowę „poza obszarem roboczym" i tracił wyszukiwarkę, pobieranie stron, pocztę
        // i delegację w całości. Whitelista folderów pilnuje ŚCIEŻEK i tylko ścieżek -
        // porównywanie z nią frazy wyszukiwania jest kategorią błędu, nie ostrożnością.
        //
        // Te akcje mają WŁASNE, właściwe im bramki i to one zostają jedynymi:
        //   • `web.search` / `web.read` - rejestr znanych adresów (`modules/web/urlRegistry`)
        //     + zgoda usera (`web_search` / `web_read` w APPROVAL_DEFAULTS);
        //   • `agent.message` - widoczność adresata + limity skrzynki (`modules/komunikator`);
        //   • `delegate` - przecięcie zakresów rodzic∩dziecko (`intersectScopeFolders`)
        //     i głębokość delegacji liczona w runtime;
        //   • `external.call` - ryzyko RED (obowiązkowa zgoda w `edge`) + whitelista serwerów.
        //
        // `PermissionSystem` NIE zmienia przez to przepływu: klasyfikacja ryzyka, zgody
        // i `disabled_tools` działają jak dla ścieżek - wypada wyłącznie pomiar ścieżkowy.
        // Domyślka `targetIsVaultPath === true` zostaje (fail-closed dla nowych wołaczy).
        if (opts?.targetIsVaultPath === false) {
            return { allowed: true, reason: 'non-vault-target' };
        }

        // Strażnik kanonizuje cel SAM, na wejściu, do PUNKTU STAŁEGO (patrz `sanitizePath`),
        // więc żadna dodatkowa warstwa "poprawek" nie ma prawa oddać innego ciągu niż wołacz
        // i bramka - a strażnik przestaje wisieć na dyscyplinie wołaczy (granica
        // `.pkm-assistant/` niżej stoi na `startsWith`, więc jedno wiodące `./` wystarczyłoby,
        // żeby ją ominąć, gdyby nie było kanonizowane tutaj).
        //
        // Kanonizacja idzie PRZED `_checkSubScope`, żeby także bariera suba oglądała formę
        // kanoniczną. Pusty cel i umowny root listingu (`/`) zostają bez zmian.
        if (typeof targetPath === 'string' && targetPath !== '' && targetPath !== '/') {
            const canonical = sanitizePath(targetPath);
            // Ten sam komunikat co w `PermissionSystem.checkPermission` — jedna nazwa dla
            // jednego zdarzenia („tej ścieżki nie da się sprowadzić do formy kanonicznej").
            if (!canonical) return { allowed: false, reason: tm('security.invalid_path') };
            targetPath = canonical;
        }

        // Bariera suba PRZED wszystkim innym - także przed admin_access rodzica.
        const subScopeDenial = AccessGuard._checkSubScope(targetPath, opts?.scopeFolders);
        if (subScopeDenial) return subScopeDenial;

        if (targetPath && isPrivateDraftPath(targetPath)) return { allowed: false, reason: tm('security.private_draft') };

        const hasScope = Array.isArray(opts?.scopeFolders) && opts.scopeFolders.length > 0;
        // A1: jawny, per-agent escape hatch. Wywołanie z niepustym zakresem nigdy nie jest adminem.
        if (agent?.admin_access === true && !hasScope) {
            return { allowed: true, reason: 'admin-access' };
        }

        // No-Go check — blokuje zwykłych agentów i wywołania z zakresem.
        if (AccessGuard._isNoGo(targetPath)) {
            return { allowed: false, reason: tm('security.no_go', { path: targetPath }) };
        }

        const folders = agent?.focusFolders;

        // Brak ścieżki = akcja bez celu vaultowego; własną bramkę ma jej narzędzie.
        if (!targetPath) {
            return { allowed: true, reason: 'no-path' };
        }

        // Bebechny pluginu sprawdzamy PRZED guidance_mode i zwykłym vaultem admina. "Cały vault"
        // nie oznacza `.pkm-assistant`; pełną granicę podnosi wyłącznie nieograniczony admin_access.
        const lowerPath = targetPath?.toLowerCase();
        const isPkmPath = lowerPath === '.pkm-assistant' || lowerPath?.startsWith('.pkm-assistant/');
        if (isPkmPath) {
            return AccessGuard._checkPkmPath(agent, targetPath, accessLevel);
        }

        // Admin z zakresem po przejściu _checkSubScope, _isNoGo i _checkPkmPath zachowuje dostęp do
        // zwykłego vaulta wewnątrz scopeFolders niezależnie od focusFolders. Guidance mode = cały
        // zwykły vault (focus folders są tylko wskazówkami).
        if (AccessGuard.seesWholeVault(agent)) {
            return { allowed: true, reason: agent?.admin_access === true ? 'admin-access' : 'guidance-mode' };
        }

        // A2: tryb "Tylko przypisane" + pusta lista = zero zwykłego vaulta.
        if (!folders || folders.length === 0) {
            return {
                allowed: false,
                reason: tm('security.outside_workspace', { path: targetPath })
            };
        }

        // Normalize entries
        const entries = AccessGuard._normalizeEntries(folders);

        // Check if path matches any whitelist entry
        for (const entry of entries) {
            if (AccessGuard._matchesEntry(targetPath, entry.path)) {
                // Check access level
                if (accessLevel === 'write' && entry.access === 'read') {
                    return {
                        allowed: false,
                        reason: tm('security.read_only', { path: entry.path })
                    };
                }
                return { allowed: true, reason: `whitelist: ${entry.path}` };
            }
        }

        // Path not in whitelist = invisible
        log.debug('AccessGuard', `BLOCKED: ${agent.name} → ${targetPath} (poza whitelistą)`);
        return {
            allowed: false,
            reason: tm('security.outside_workspace', { path: targetPath })
        };
    }

    /**
     * Filter a list of results to only include whitelisted paths.
     * Used by vault_list and vault_search to make non-whitelisted files invisible.
     * @param agent
     * @param results
     * @param pathExtractor - function to get path from result item
     * @param opts - Extra options
     * @param opts.scopeFolders - foldery scope sub-agenta. Wyniki spoza
     *   scope wypadają tak samo jak wyniki spoza whitelisty rodzica (koniunkcja).
     * @returns filtered results
     */
    static filterResults<T>(
        agent: GuardedAgent,
        results: T[],
        // Domyślny ekstraktor obsługuje dwa kształty wyniku (obiekt z `path` ALBO goła ścieżka) —
        // asercje odtwarzają to, co robił nieotypowany JS; runtime bez zmian.
        pathExtractor: (item: T) => string = (r) => (r as PathBearing).path || (r as unknown as string),
        opts: AccessCheckOptions = {},
    ): T[] {
        if (!results || !Array.isArray(results)) return results;

        // Bariera scope suba PRZED wszystkim innym - także przed skrótem admina,
        // dokładnie jak w `checkAccess`. Inaczej `search`/`list` byłyby furtką: sub nie
        // otworzy pliku spoza swojego kąta, ale dostałby jego tytuł i fragment treści.
        const scopeFolders = opts?.scopeFolders;
        const hasScope = Array.isArray(scopeFolders) && scopeFolders.length > 0;
        if (hasScope) {
            results = results.filter(item => AccessGuard._isInSubScope(pathExtractor(item), scopeFolders));
            results = results.filter(item => {
                const path = pathExtractor(item);
                const lower = path?.toLowerCase().replace(/\\/g, '/');
                return !(lower === '.pkm-assistant' || lower?.startsWith('.pkm-assistant/'))
                    || AccessGuard._checkPkmPath(agent, path).allowed;
            });
        }

        if (agent?.admin_access === true && !hasScope) return results;

        // Zwykli agenci (i wywołania z zakresem) nigdy nie widzą No-Go w wynikach. Filtr idzie BEZWARUNKOWO przez
        // `_isNoGo`: pusta migawka `_noGoFolders` nie znaczy „nie ma czego blokować" - przy
        // nieznanym folderze konfiguracji `_isNoGo` sam trzyma fail-closed na ukrytych
        // folderach, a skrót `length > 0` po cichu by to wyłączał właśnie w listingach.
        results = results.filter(item => !AccessGuard._isNoGo(pathExtractor(item)));

        if (agent?.admin_access === true) return results;

        const folders = agent?.focusFolders;
        // Guidance mode = tylko filtr No-Go; bebechy pluginu bramkuje validator.
        if (agent?.permissions?.guidance_mode === true) {
            return results.filter(item => {
                const p = pathExtractor(item);
                const lower = p?.toLowerCase().replace(/\\/g, '/');
                return !(lower === '.pkm-assistant' || lower?.startsWith('.pkm-assistant/')) || AccessGuard._checkPkmPath(agent, p).allowed;
            });
        }

        // A2: puste przypisania = zero zwykłego vaulta. Zachowaj wyłącznie jawnie
        // dozwolone ścieżki systemowe (obecnie przepisy skilli do odczytu).
        if (!folders || folders.length === 0) {
            return results.filter(item => {
                const p = pathExtractor(item);
                return typeof p === 'string'
                    && (p.toLowerCase() === '.pkm-assistant' || p.toLowerCase().startsWith('.pkm-assistant/'))
                    && AccessGuard._checkPkmPath(agent, p).allowed;
            });
        }

        const entries = AccessGuard._normalizeEntries(folders);

        return results.filter(item => {
            const p = pathExtractor(item);
            if (!p) return true;

            // .pkm-assistant/ handled by _checkPkmPath
            if (p.toLowerCase() === '.pkm-assistant' || p.toLowerCase().startsWith('.pkm-assistant/')) {
                return AccessGuard._checkPkmPath(agent, p).allowed;
            }

            return entries.some(e => AccessGuard._matchesEntry(p, e.path));
        });
    }

    // ─── Private helpers ───────────────────────────────────

    /**
     * Jedna definicja obszarów `.pkm-assistant/`, do których zwykły agent może pisać
     * (własny katalog agenta oraz współdzielone artefakty). Współdzielona z walidatorem
     * zapisu/szkiców (`isAllowedWritePath` w `modules/tools/vault_path_validator.ts`).
     */
    static isAllowedPkmWritePath(path: string, agent?: GuardedAgent | null): boolean {
        return AccessGuard._matchPkmWriteArea(path, agent) !== null;
    }

    private static _matchPkmWriteArea(
        path: string,
        agent?: GuardedAgent | null,
    ): 'own-agent-folder' | 'shared-artifacts' | null {
        const lower = path.toLowerCase().replace(/\\/g, '/');
        const safeName = getAgentSafeName(agent?.name);
        if (safeName) {
            const ownFolder = `.pkm-assistant/agents/${safeName}`;
            if (lower === ownFolder || lower.startsWith(`${ownFolder}/`)) {
                return 'own-agent-folder';
            }
        }
        if (lower === '.pkm-assistant/artifacts' || lower.startsWith('.pkm-assistant/artifacts/')) {
            return 'shared-artifacts';
        }
        return null;
    }

    /**
     * Handle .pkm-assistant/ paths.
     * Agent always sees own folder + shared system areas.
     */
    static _checkPkmPath(agent: GuardedAgent, path: string, accessLevel: 'read' | 'write' = 'read'): AccessDecision {
        path = path.toLowerCase().replace(/\\/g, '/');
        const writeArea = AccessGuard._matchPkmWriteArea(path, agent);
        // Agent's own folder: always allowed
        if (writeArea === 'own-agent-folder') {
            return { allowed: true, reason: 'own-agent-folder' };
        }

        if (accessLevel === 'write') {
            if (writeArea) {
                return { allowed: true, reason: writeArea };
            }
            return { allowed: false, reason: tm('security.no_access', { path }) };
        }

        // Shared areas: always allowed (match folder itself AND contents).
        // Celowo NIE ma tu `.pkm-assistant/roles` ani `agora`: to martwe furtki - nie dopisywać.
        const sharedAreas = [
            '.pkm-assistant/komunikator',
            '.pkm-assistant/skills',
            '.pkm-assistant/artifacts',
            '.pkm-assistant/sub-agents',
        ];
        for (const area of sharedAreas) {
            if (path === area || path.startsWith(area + '/')) {
                return { allowed: true, reason: 'shared-pkm-area' };
            }
        }

        // .pkm-assistant root itself — allow read (listing)
        if (path === '.pkm-assistant') {
            return { allowed: true, reason: 'pkm-root-listing' };
        }

        // Config files at root level
        if (path === '.pkm-assistant/config.yaml') {
            return { allowed: true, reason: 'pkm-config' };
        }

        // Other .pkm-assistant paths (other agents' folders etc.) — block
        return {
            allowed: false,
            reason: tm('security.no_access', { path })
        };
    }

    /**
     * Normalize focusFolders entries to {path, access} format.
     * Handles old string[], new {path, access}[], AND {group} references - a group
     * reference expands to the folders defined for it in Settings→Vault (missing group = skipped).
     */
    static _normalizeEntries(folders: FocusEntry[] | null | undefined) {
        return expandFocusEntries(folders, AccessGuard._vaultGroups);
    }

    /**
     * Normalizuje wpis whitelisty / zakresu folderów (trim białych znaków z końców,
     * `\` → `/`, kolaps `//`, bez końcowych `/`).
     * Zwraca `''` dla wpisów zdegenerowanych (pustych, samych ukośników lub samych spacji),
     * żeby zarówno `_matchesEntry`, jak i `intersectScopeFolders` odmawiały fail-closed.
     */
    private static _normalizeEntryPattern(pattern: string): string {
        const trimmed = pattern.trim();
        const normalized = trimmed.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '');
        return normalized.length > 0 ? normalized : '';
    }

    /**
     * Rozpoznaje wzorzec bez `*` wskazujący folder (zamiast pojedynczego pliku).
     *
     * Reguła dla wpisu po przycięciu białych znaków z obu końców:
     * 1. Wpis zakończony `/` lub `\` jest zawsze folderem.
     * 2. Wpis bez kropki w ostatnim segmencie jest folderem.
     * 3. Wpis z kropką w ostatnim segmencie (bez końcowego ukośnika) jest folderem TYLKO wtedy,
     *    gdy segment nie zaczyna się od `.` i bezpośrednio po ostatniej kropce stoi biały znak
     *    oraz co najmniej jeden znak niebiały (np. `1. Projekty`, `01. Inbox`, a z uwagi na
     *    tę strukturę także `notatka. kopia`).
     * 4. Wszystko inne z kropką (`lista.md`, `raport.2024`, `a.1`, `v2.0`, `plik.1_bak`,
     *    `x.2-final`, `.env.1`, `..2024`, `notatka.`, `Projekt.Alfa`) jest dopasowywane
     *    dosłownie jako plik (fail-closed); folder o takiej nazwie wymaga końcowego `/`.
     */
    private static _isFolderPattern(rawPattern: string, normalizedPattern: string): boolean {
        const trimmed = rawPattern.trim();
        if (trimmed.endsWith('/') || trimmed.endsWith('\\')) return true;
        const lastSegment = normalizedPattern.split('/').pop() as string;
        const lastDot = lastSegment.lastIndexOf('.');
        if (lastDot === -1) return true;
        if (lastSegment.startsWith('.')) return false;
        const afterDot = lastSegment.slice(lastDot + 1);
        return /^\s+\S/.test(afterDot);
    }

    /**
     * Check if a file path matches a whitelist entry pattern.
     * Supports:
     * - Exact folder: "Projects" or "1. Projekty/" matches "Projects/file.md" and "Projects/sub/file.md"
     * - Glob with **: "Projects/**" matches any depth inside
     * - Glob with *: "Projects/*" matches one level only
     * - Exact file: "Notes/todo.md" matches exactly
     *
     * Glob→regex conversion via `globPatternToRegex` - the plain-folder branch below
     * and `_escapeRegex` stay local.
     */
    static _matchesEntry(filePath: string | null | undefined, pattern: string | null | undefined): boolean {
        if (!pattern || !filePath) return false;

        const normalizedPath = filePath.replace(/\\/g, '/');
        const trimmedPattern = pattern.trim();
        const normalizedPattern = AccessGuard._normalizeEntryPattern(trimmedPattern);
        if (!normalizedPattern) return false;

        // Plain folder (explicit trailing slash, no dot in last segment, or non-extension dot)
        if (!normalizedPattern.includes('*')) {
            if (AccessGuard._isFolderPattern(trimmedPattern, normalizedPattern)) {
                return AccessGuard._getCachedRegex(
                    `folder:${normalizedPattern}`,
                    () => new RegExp(`^${AccessGuard._escapeRegex(normalizedPattern)}(\\/.*)?$`)
                ).test(normalizedPath);
            }
            return normalizedPath === normalizedPattern;
        }

        // Glob pattern → cached regex
        return AccessGuard._getCachedRegex(
            `glob:${normalizedPattern}`,
            () => globPatternToRegex(normalizedPattern)
        ).test(normalizedPath);
    }

    /** Get or create cached regex */
    static _getCachedRegex(key: string, factory: () => RegExp): RegExp {
        let regex = AccessGuard._regexCache.get(key);
        if (!regex) {
            regex = factory();
            AccessGuard._regexCache.set(key, regex);
        }
        return regex;
    }

    /**
     * Escape special regex characters in a string.
     */
    static _escapeRegex(str: string): string {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
}
