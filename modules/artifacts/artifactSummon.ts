/**
 * artifactSummon.js - przywołanie agenta po interakcji z artefaktem w notatce.
 *
 * Dwie warstwy w jednym pliku (BEZ importu `obsidian`, żeby `buildSummonMessage` był node-testowalny):
 *  - `buildSummonMessage(thin, actionLabel)` - PURE. Buduje wiadomość user-side: nagłówek
 *    „📄 Artefakt „<tytul>" (<id>) - user: <akcja>" + sparsowany chudy JSON (ten sam kształt co
 *    `artifact_read`). Testowalny.
 *  - `summonAgentForArtifact(plugin, {...})` - RUNTIME. Czyta świeży stan (`artifactStore.read`),
 *    otwiera/aktywuje ChatView z agentem instancji, ustawia artefakt jako AKTYWNY w tej rozmowie
 *    i wysyła wiadomość przez `ChatView.sendPluginMessage` (jak `main.sendInlineComment`): pole
 *    wpisywania, załączniki i wzmianki usera zostają nietknięte.
 *  - `activateArtifactInChat(plugin, {id})` - RUNTIME, wariant CICHY. To samo ustawienie aktywnego
 *    artefaktu, ale BEZ budowania i wysyłania wiadomości. Dla klików, które mają tylko przypiąć
 *    artefakt (lista w czacie); wysyłkę robią guziki w notatce i 🔄 na chipie.
 */
import { t, tm } from '../../core/i18n/index.js';
// CHAT_VIEW_TYPE - kanoniczna stała żyje w core/ (node-safe barrel), nie w
// `modules/chat/index.js` (ten ciągnie `obsidian` przez ChatView/chat_streaming.js i złamałby
// "BEZ importu obsidian" tego pliku - patrz `core/utils/viewTypes.ts`).
import { machineMeta, CHAT_VIEW_TYPE, log, fenceUntrusted } from '../../core/index.js';
import type { ThinArtifact } from './types.js';

/** Ścisły wzorzec identyfikatora artefaktu generowanego przez `ArtifactStore._genId()`. */
export const ARTIFACT_ID_RE = /^art-\d{8}-[0-9a-f]{4}$/;

const MAX_AGENT_DISPLAY_LEN = 36;

const SUMMON_ACTION_MAP: ReadonlyArray<{ short: string; key: string }> = [
    { short: 'approve', key: 'artifact.summon.action.approve' },
    { short: 'revise', key: 'artifact.summon.action.revise' },
    { short: 'summon', key: 'artifact.summon.action.summon' },
    { short: 'refresh', key: 'artifact.summon.action.refresh' },
];

/** Zamknięty zbiór fraz akcji usera poza ogrodzeniem — nieznany napis spada na domyślne przywołanie. */
function resolveSummonAction(actionLabel: unknown): string {
    if (typeof actionLabel === 'string' && actionLabel.length > 0) {
        for (const entry of SUMMON_ACTION_MAP) {
            if (actionLabel === entry.short || actionLabel === entry.key) {
                return tm(entry.key);
            }
            if (actionLabel === t(entry.key, undefined, 'pl') || actionLabel === t(entry.key, undefined, 'en')) {
                return tm(entry.key);
            }
        }
    }
    return tm('artifact.summon.action.summon');
}

function isUnsafeAgentCharCode(code: number): boolean {
    return code <= 0x1f
        || (code >= 0x7f && code <= 0x9f)
        || code === 0x2028
        || code === 0x2029
        || (code >= 0x202a && code <= 0x202e)
        || (code >= 0x2066 && code <= 0x2069);
}

/** Oczyść nazwę agenta ze znaków sterujących/nowej linii/bidi i przytnij do bezpiecznej długości. */
export function sanitizeAgentDisplay(name: unknown): string {
    if (typeof name !== 'string') return '';
    let out = '';
    let prevSpace = false;
    for (let i = 0; i < name.length; i++) {
        const ch = name[i];
        const code = name.charCodeAt(i);
        if (isUnsafeAgentCharCode(code) || ch === ' ') {
            if (out.length > 0 && !prevSpace) {
                out += ' ';
                prevSpace = true;
            }
        } else {
            out += ch;
            prevSpace = false;
        }
    }
    const cleaned = out.trim();
    if (!cleaned) return '';
    return cleaned.length > MAX_AGENT_DISPLAY_LEN ? cleaned.slice(0, MAX_AGENT_DISPLAY_LEN) + '…' : cleaned;
}

/**
 * Zbuduj wiadomość przywołania (user-side) dla agenta.
 * Poza ogrodzeniem trafia wyłącznie stały tekst pluginu, akcja z zamkniętego zbioru i
 * (opcjonalnie) `id` po walidacji ścisłym wzorcem modułu. Tytuł, typ i reszta stanu idą do `fenceUntrusted`.
 * @param {Object} thin - sparsowany stan artefaktu (z `ArtifactStore.read`)
 * @param {string} actionLabel - fraza/klucz akcji usera z zamkniętego zbioru
 * @returns {string}
 */
export function buildSummonMessage(thin: unknown, actionLabel: string = ''): string {
    const tObj = thin && typeof thin === 'object' ? (thin as Partial<ThinArtifact>) : null;
    const rawId = tObj?.id ?? tObj?.frontmatter?.['pkm-artefakt'];
    const validId = typeof rawId === 'string' && ARTIFACT_ID_RE.test(rawId) ? rawId : '';
    const akcja = resolveSummonAction(actionLabel);
    const header = validId
        ? tm('artifact.summon.header', { id: validId, akcja })
        : tm('artifact.summon.header_no_id', { akcja });
    const state = formatThinState(thin);
    const fencedState = state ? fenceUntrusted(state, 'artifact') : '';
    return fencedState ? `${header}\n\n${fencedState}` : header;
}

/** Sparsowany stan jako czytelny blok JSON (ten sam kształt co odpowiedź `artifact_read`). */
function formatThinState(thin: unknown): string {
    if (!thin || typeof thin !== 'object') return '';
    const tObj = thin as Partial<ThinArtifact>;
    const slim = {
        id: tObj.id || null,
        ...(typeof tObj.tytul === 'string' && tObj.tytul ? { tytul: tObj.tytul } : {}),
        typ: tObj.typ || null,
        status: tObj.status || null,
        frontmatter: tObj.frontmatter || {},
        sections: (Array.isArray(tObj.sections)
            ? tObj.sections
            : []).map(s => ({
            heading: s.heading,
            ...(s.text ? { text: s.text } : {}),
            items: (Array.isArray(s.items) ? s.items : []).map(i => ({
                blockId: i.blockId || null,
                text: i.text,
                checked: !!i.checked,
            })),
        })),
    };
    return '```json\n' + JSON.stringify(slim, null, 2).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + '\n```';
}

// Ten plik wstaje w gołym Node bez mocka obsidiana (`artifactSummon.test.ts`), gdzie `window`
// nie istnieje — bramka `typeof window !== 'undefined'` odpada tam na gałąź Node. W prawdziwym
// Obsidianie (Electron) `window.setTimeout` jest identyczny z globalnym, więc zachowanie się nie
// zmienia — to tylko dodatkowa gałąź dla środowiska bez `window` (nazwa inna niż `setTimeout`,
// żeby `obsidianmd/prefer-window-timers` nie widziała tu bare-globala do zgłoszenia).
const scheduleTimeout: typeof setTimeout = typeof window !== 'undefined' ? window.setTimeout.bind(window) : setTimeout;

/** Widok czatu, jakiego potrzebuje przywołanie — `ChatView` (`modules/chat`) dokleja te pola
 *  DOPIERO w runtime przez osiem miksinów (`Object.assign(ChatView.prototype, ...)`, patrz
 *  `chat_view.ts`), więc statyczny typ klasy ich nie niesie - duck-type lokalny zamiast importu. */
interface SummonChatView {
    currentArtifactId?: string | null;
    _renderArtifactChip?: () => void;
    /** Pole istnieje dopiero w narysowanym widoku; przywołanie go nie czyta ani nie pisze. */
    input_area?: unknown;
    sendPluginMessage?: (text: string, meta: Record<string, unknown>) => void | Promise<void>;
    handleAgentChange?: (agent: string) => unknown;
    chatTabs?: ReadonlyArray<{ agentName: string; isActive?: boolean }>;
}

/** Fragment AgentManagera widziany przez przywołanie — duck-type bez importu `modules/agents`. */
export interface SummonAgentManager {
    getAgent?: (name: string) => { name?: string } | undefined | null;
    getAllAgents?: () => Array<{ name?: string }>;
    getActiveAgent?: () => { name?: string } | null | undefined;
}

/** Plugin widziany przez przywołanie — TYLKO pola, które ten plik realnie czyta. */
export interface SummonPlugin {
    artifactStore?: { read(id: string): Promise<unknown> } | null;
    agentManager?: SummonAgentManager | null;
    openChatView?: () => void;
    showCrystalNotice?: (message: string, opts?: { type?: 'info' | 'success' | 'warning' | 'error' | 'agent'; timeout?: number }) => unknown;
    notices?: { show(message: string, opts?: { timeout?: number }): unknown } | null;
    app?: { workspace?: { getLeavesOfType?: (viewType: string) => Array<{ view?: SummonChatView }> } } | null;
}

export type SummonAgentResolution =
    | { kind: 'active' }
    | { kind: 'target'; agentName: string }
    | { kind: 'invalid'; errorMessage: string };

function findKnownAgent(mgr: SummonAgentManager, agentName: string): { name?: string } | null {
    if (typeof mgr.getAgent === 'function') {
        return mgr.getAgent(agentName) || null;
    }
    if (typeof mgr.getAllAgents === 'function') {
        const list = mgr.getAllAgents();
        if (!Array.isArray(list)) return null;
        return list.find(a => a?.name === agentName) || null;
    }
    return null;
}

/**
 * Zwaliduj agenta docelowego ze stanu artefaktu (fail-closed):
 * - brak pola `agent` (nieobecne w `thin` ani `frontmatter`) -> `{ kind: 'active' }` (dawne zachowanie: aktywny agent),
 * - wartość obecna i nieprawidłowa (pusta, białoznakowa, nietekstowa, jawne `null` w frontmatterze) -> `{ kind: 'invalid' }`,
 * - wskazany agent przy braku menedżera/listy albo spoza listy -> `{ kind: 'invalid' }`,
 * - wskazany i istniejący agent -> `{ kind: 'target', agentName }` z kanoniczną nazwą z menedżera.
 */
export function validateSummonAgent(plugin: SummonPlugin, thin: Partial<ThinArtifact> | null | undefined): SummonAgentResolution {
    const hasTopAgent = thin != null && thin.agent !== undefined && thin.agent !== null;
    const fm = thin?.frontmatter;
    const hasFmAgent = fm != null && typeof fm === 'object' && Object.prototype.hasOwnProperty.call(fm, 'agent');

    if (!hasTopAgent && !hasFmAgent) {
        return { kind: 'active' };
    }

    const rawAgent: unknown = hasTopAgent ? thin.agent : (fm as Record<string, unknown>).agent;
    if (typeof rawAgent !== 'string' || rawAgent.trim().length === 0) {
        return { kind: 'invalid', errorMessage: t('artifact.summon.invalid_agent') };
    }

    const requested = rawAgent.trim();
    const mgr = plugin.agentManager;
    if (!mgr || (typeof mgr.getAgent !== 'function' && typeof mgr.getAllAgents !== 'function')) {
        return {
            kind: 'invalid',
            errorMessage: t('artifact.summon.agent_manager_unavailable', { agent: sanitizeAgentDisplay(requested) }),
        };
    }

    const found = findKnownAgent(mgr, requested);
    if (!found) {
        return {
            kind: 'invalid',
            errorMessage: t('artifact.summon.unknown_agent', { agent: sanitizeAgentDisplay(requested) }),
        };
    }

    const resolvedName = typeof found.name === 'string' && found.name.trim() ? found.name.trim() : requested;
    return { kind: 'target', agentName: resolvedName };
}

export function notifySummonUser(plugin: SummonPlugin, message: string, type: 'info' | 'error' = 'info'): void {
    if (typeof plugin.showCrystalNotice === 'function') {
        plugin.showCrystalNotice(message, { type });
        return;
    }
    if (typeof plugin.notices?.show === 'function') {
        plugin.notices.show(message);
        return;
    }
    log.warn('artifactSummon', message);
}

/** Świeży stan artefaktu ze store'a; null gdy brak store'a / id / nieznane id. */
async function readFreshArtifact(plugin: SummonPlugin | null | undefined, id: string): Promise<ThinArtifact | null> {
    if (!plugin?.artifactStore || !id) return null;
    try { return (await plugin.artifactStore.read(id)) as ThinArtifact | null; } catch { return null; }
}

/**
 * Otwórz/aktywuj czat (wzór main.openChatView) i wykonaj `fn(view)` po ticku (leaf render).
 * Wspólny przewód obu wejść — czatu szukamy tak samo, niezależnie czy wysyłamy wiadomość.
 */
function withChatView(plugin: SummonPlugin, fn: (view: SummonChatView) => void): void {
    try { plugin.openChatView?.(); } catch { /* brak metody / layout */ }
    scheduleTimeout(() => {
        const leaves = plugin.app?.workspace?.getLeavesOfType?.(CHAT_VIEW_TYPE) || [];
        const view = leaves[0]?.view;
        if (!view) return;
        fn(view);
    }, 300);
}

/** Ustaw artefakt jako AKTYWNY w tej rozmowie (B3) + odśwież chip nad inputem (B4). */
function setActiveArtifact(view: SummonChatView, id: string): void {
    view.currentArtifactId = id;
    try { view._renderArtifactChip?.(); } catch { /* UI jeszcze nie gotowe */ }
}

/**
 * Przywołaj agenta instancji: aktywuj czat, przełącz na agenta, ustaw artefakt aktywny, wyślij stan.
 * @param {Object} plugin
 * @param {Object} opts
 * @param {string} opts.id - id artefaktu (frontmatter `pkm-artefakt`)
 * @param {string} [opts.actionLabel] - zlokalizowana fraza akcji usera (do wiadomości)
 * @returns {Promise<boolean>} false gdy brak store'a / artefaktu
 */
export async function summonAgentForArtifact(plugin: SummonPlugin, { id, actionLabel = '' }: { id: string; actionLabel?: string } = {} as { id: string; actionLabel?: string }): Promise<boolean> {
    const thin = await readFreshArtifact(plugin, id);
    if (!thin) return false;

    const resolution = validateSummonAgent(plugin, thin);
    if (resolution.kind === 'invalid') {
        notifySummonUser(plugin, resolution.errorMessage, 'error');
        return false;
    }

    const targetAgent = resolution.kind === 'target' ? resolution.agentName : '';
    const activeAgent = plugin.agentManager?.getActiveAgent?.()?.name?.trim() || '';
    if (targetAgent && targetAgent !== activeAgent) {
        notifySummonUser(plugin, t('artifact.summon.switching_agent', { agent: sanitizeAgentDisplay(targetAgent) }), 'info');
    }

    const message = buildSummonMessage(thin, actionLabel);

    withChatView(plugin, view => {
        const activeTabAgent = () => view.chatTabs?.find(tab => tab.isActive)?.agentName;
        const send = () => {
            const shown = activeTabAgent();
            // Przełączenie się nie udało albo user zdążył zejść z zakładki: cudza rozmowa tego nie dostaje.
            if (targetAgent && shown && shown !== targetAgent) {
                notifySummonUser(plugin, t('chat.not_sent', { items: sanitizeAgentDisplay(thin.tytul) || id }), 'error');
                return;
            }
            setActiveArtifact(view, id);
            if (view.input_area) {
                // Treść artefaktu pisze AGENT (a jej materiał bywa z sieci), więc wysyłka jest
                // maszynowa mimo kliknięcia usera - inaczej adres wpisany przez model do sekcji
                // „Źródła" odblokowywałby `web_read`, a marker `@@skill:` udawałby polecenie
                // człowieka.
                // Wysyłka jest asynchroniczna - `try/catch` sam łapie WYŁĄCZNIE synchroniczny
                // throw sprzed zwrotu promisy, nie jej odrzucenie; `.catch` niżej zamyka tę
                // drugą drogę, inaczej pad uciekałby jako unhandled rejection.
                // `_artifactSummon: true` - znacznik dla klasyfikatora wiadomości maszynowych
                // (`modules/chat/chat/machineMessage.ts`, spec A3): renderuje tę wiadomość jako
                // kafelek systemowy zamiast dymka usera, mimo że `role` zostaje `'user'` dla
                // modelu (zasada nadrzędna A3 - treść dla modelu bez zmian).
                try {
                    const result = view.sendPluginMessage?.(message, machineMeta({ _artifactSummon: true }));
                    if (result && typeof result.then === 'function') {
                        result.catch((e: unknown) => {
                            log.warn('artifactSummon', 'wysyłka po przywołaniu agenta padła:', e);
                        });
                    }
                } catch (e) { log.warn('artifactSummon', 'wysyłka po przywołaniu agenta padła (sync):', e); }
            }
        };

        // Przełącz na agenta instancji, potem wyślij. Aktywna zakładka tego agenta zostaje:
        // `handleAgentChange` przy dwóch jego rozmowach przeskoczyłby na pierwszą.
        if (targetAgent && activeTabAgent() !== targetAgent && typeof view.handleAgentChange === 'function') {
            Promise.resolve(view.handleAgentChange(targetAgent)).then(send).catch(send);
        } else {
            send();
        }
    });

    return true;
}

/**
 * Przypnij artefakt do rozmowy BEZ wysyłania czegokolwiek (wybór z listy w czacie).
 *
 * Agenta świadomie NIE przełączamy — picker listuje wyłącznie artefakty aktywnego agenta,
 * więc nie ma czego przełączać (przełączanie robi `summonAgentForArtifact`, wołane z guzików
 * w notatce, gdzie artefakt może należeć do kogoś innego).
 *
 * @param {Object} plugin
 * @param {Object} opts
 * @param {string} opts.id - id artefaktu (frontmatter `pkm-artefakt`)
 * @returns {Promise<{ok:boolean, path?:string|null}>} `{ok:false}` gdy brak store'a / artefaktu
 */
export async function activateArtifactInChat(plugin: SummonPlugin, { id }: { id: string } = {} as { id: string }): Promise<{ ok: boolean; path?: string | null }> {
    const thin = await readFreshArtifact(plugin, id);
    if (!thin) return { ok: false };

    withChatView(plugin, view => setActiveArtifact(view, id));

    return { ok: true, path: thin.path || null };
}
