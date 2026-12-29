import { captureSessionLifecycle, requestSessionLifecycle, serializeSessionLifecycle } from './sessionLifecycle.js';
import type { SessionLifecycleOwner } from './sessionLifecycle.js';
import { forgetDraft, moveDraft, parkDraft, restoreSendDraft, retireDraft, stashDraft } from './sendDraft.js';
import { rememberClosedTab } from '../closedTabs.js';
import { isArchiving } from '../archiveLock.js';
import { cancelMessageEdit } from './messageEdit.js';
import { phoneHistoryPending, renderPhoneHistory } from './phoneHistoryScroll.js';
/**
 * Multi-agent tab management — init, switch, close, picker, tab bar rendering.
 * Methods mixed into ChatView.prototype.
 */
import { Notice, Platform } from 'obsidian';
import { SkinManager, UiIcons, hexToRgbTriplet, setSvg } from '../../crystal-soul/index.js';
import { TokenTracker, docOf } from '../../../core/index.js';
import { t } from '../../../core/i18n/index.js';
import { log } from '../../../core/utils/Logger.js';
import { hasMissedError, showMissedError } from './errorTile.js';
import { hasLeftAnswer } from './answerScroll.js';
import { holdHistoryPlace, rememberHistoryPlace, showAnswerNext, showEndNext } from './historyPlace.js';
import { DEFAULT_BOTTOM_BAR_MODE } from './todoPanel.js';
import { togglePopover } from './popover.js';
import { popoverHeading, popoverRow } from './popoverRows.js';
import { tabTitle } from './tabTitle.js';
import { conversationAgent } from '../conversationAgent.js';
import { sessionAction } from './sessionActions.js';
import { sessionMenuPanel } from './sessionMenuPanel.js';
// Zamknięcie zakładki zatrzymuje też JEJ suby - po tym samym adresie zwrotnym, co
// zamknięcie całego panelu (`stop_all_turns`).
import { collectSubTaskIdsForOwners } from './turnAbort.js';
import { endSaveFailures, isSaveFailing } from './saveFailure.js';
import { announceTabClose, beginTabClose, endTabClose } from './subTaskDelivery.js';
// Receiver mixina = ZŁOŻONY widok (`ChatViewLike`: klasa + osiem paczek mixinów). Cykl typów
// chatViewShape ↔ mixin jest legalny i znika w buildzie (`import type`).
import type { ChatTab, ChatViewLike } from './chatViewShape.js';
import type { Agent } from '../../agents/index.js';
import type { ServerVisibilityAgent } from '../../tools/index.js';

const tabSwitches = new WeakMap<ChatViewLike, object>();

/**
 * Initialize chatTabs from the current active agent.
 * Called once in renderView.
 */
export function _initTabs(this: ChatViewLike) {
    const activeAgent = this.plugin?.agentManager?.getActiveAgent();
    const activeAgentName = activeAgent?.name || 'Jaskier';

    if (this.chatTabs.length === 0) {
        this.chatTabs.push({ agentName: activeAgentName, sessionId: activeAgentName, isActive: true });
        const restoredTab = this.chatTabs[0];
        for (const ctx of [this._streamCtxMap.get(''), this._preparingTurns.get('')]) {
            if (ctx && !ctx.tab && ctx.rollingWindow === this.rollingWindow) ctx.tab = restoredTab;
        }
    }

    const activeTab = this.chatTabs.find((t: ChatTab) => t.isActive) || this.chatTabs[0];
    const activeKey = _tabKey(activeTab);
    if (!this._agentStates.has(activeKey)) {
        this._agentStates.set(activeKey, {
            rollingWindow: this.rollingWindow,
            tokenTracker: this.tokenTracker,
            autonomy: this.currentAutonomy,
            currentArtifactId: this.currentArtifactId,
            scrollTop: 0,
        });
    }
}

/** Pasek u góry: zakładki z krzyżykiem, „+", „Nowy chat" i menu rozmowy. */
export function _renderTabBar(this: ChatViewLike, container: HTMLElement) {
    this._unsent?.note();
    container.empty();
    renderTabBar(this, container);
}

function tabLook(view: ChatViewLike, tab: ChatTab) {
    const agent = view.plugin?.agentManager?.getAgent(tab.agentName);
    const color = SkinManager.getAgentColor(agent || tab.agentName);
    const title = tabTitle(tab, view.chatTabs, tab.isActive ? view.rollingWindow : view._agentStates.get(_tabKey(tab))?.rollingWindow);
    return { rgb: hexToRgbTriplet(color), title, label: [title.agent, title.detail].filter(Boolean).join(' · '),
        crystal: SkinManager.getCrystal(agent || tab.agentName, { size: 14, color, glow: false }) };
}

function renderTabBar(view: ChatViewLike, container: HTMLElement): void {
    const bar = container.createDiv({ cls: 'cs-head cs-root' });
    bar.style.setProperty('--cs-agent-color-rgb', view._getAgentRgb());
    const tabs = bar.createDiv({ cls: 'cs-head__tabs' });
    for (const tab of view.chatTabs) {
        const look = tabLook(view, tab);
        const tabEl = tabs.createDiv({ cls: `cs-head__tab${tab.isActive ? ' is-active' : ''}` });
        tabEl.style.setProperty('--cs-agent-color-rgb', look.rgb);
        const select = tabEl.createEl('button', { cls: 'cs-head__select', attr: {
            type: 'button', title: look.title.full, ...(tab.isActive ? { 'aria-current': 'true' } : {}),
        } });
        setSvg(select.createSpan({ cls: 'cs-head__crystal', attr: { 'aria-hidden': 'true' } }), look.crystal);
        select.createSpan({ cls: 'cs-head__name', text: look.title.agent });
        if (look.title.detail) select.createSpan({ cls: 'cs-head__detail', text: look.title.detail });
        select.addEventListener('click', () => { void view._switchTab(_tabKey(tab)); });
        const close = headButton(tabEl, 'cs-head__close', UiIcons.x(12), t('chat.tab.close', { name: look.label }));
        close.addEventListener('click', () => { void view._closeTab(tab); });
        if (tab.isActive) window.setTimeout(() => tabEl.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }), 0);
    }
    headButton(bar, 'cs-head__add', UiIcons.plus(15), t('chat.tab.add')).addEventListener('click', () => view._openAgentPickerModal());

    const actions = bar.createDiv({ cls: 'cs-head__actions' });
    const fresh = sessionAction(view, 'new');
    headButton(actions, 'cs-head__new', fresh.svg(16), t(fresh.label)).addEventListener('click', () => {
        const nothingToEnd = !view.rollingWindow.messages.length && !view.is_generating;
        void fresh.run().then(() => { if (nothingToEnd) new Notice(t('chat.new_chat_empty')); });
    });
    const menu = headButton(actions, 'cs-head__menu', MENU_ICON, t('chat.session_menu'));
    menu.setAttribute('aria-haspopup', 'dialog');
    menu.setAttribute('aria-expanded', String(view._popover?.spec.id === 'session'));
    menu.addEventListener('click', () => { togglePopover(view, {
        id: 'session', label: t('chat.session_menu'), side: 'below', align: 'end', width: 260,
        // Pasek powstaje na nowo przy zmianach agentów, a okienko ma trzymać się guzika, który widać.
        anchor: () => view._tabBarContainer?.querySelector<HTMLElement>('.cs-head__menu') ?? null,
        render: sessionMenuPanel(view),
    }); });
}

const MENU_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><circle cx="3" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="13" cy="8" r="1.4"/></svg>';

function headButton(parent: HTMLElement, cls: string, icon: string, label: string): HTMLButtonElement {
    const button = parent.createEl('button', { cls: `cs-head__btn ${cls}`, attr: { type: 'button', 'aria-label': label, title: label } });
    setSvg(button, icon);
    return button;
}

/**
 * Krzyżyk na zakładce. Zakładkę w tle najpierw pokazujemy: zapis, Stop i porządki po zamknięciu
 * znają tylko rozmowę widoczną, a po wszystkim user wraca tam, gdzie był.
 */
export async function _closeTab(this: ChatViewLike, tab: ChatTab): Promise<void> {
    if (tab.isActive) return sessionAction(this, 'close').run();
    const back = this.chatTabs.find(item => item.isActive);
    // Samo pokazanie zakładki odbiera czekające wyniki subów, czyli rusza w niej płatną turę.
    const release = announceTabClose(tab);
    try {
        await this._switchTab(_tabKey(tab));
        if (!tab.isActive) return;
        await sessionAction(this, 'close').run();
    } finally { release(); }
    if (back && this.chatTabs.includes(back) && !back.isActive) await this._switchTab(_tabKey(back));
}

/**
 * Switch to a different agent tab.
 */
export async function _switchTab(this: ChatViewLike, tabIdOrAgentName: string) {
    const currentTab = this.chatTabs.find((t: ChatTab) => t.isActive);
    const targetTab = this.chatTabs.find((t: ChatTab) => _tabKey(t) === tabIdOrAgentName)
        || this.chatTabs.find((t: ChatTab) => t.agentName === tabIdOrAgentName);
    if (!targetTab) return;

    const currentKey = currentTab ? _tabKey(currentTab) : null;
    const targetKey = _tabKey(targetTab);
    const agentName = targetTab.agentName;
    if (currentKey === targetKey) return;
    const switchToken = {};
    tabSwitches.set(this, switchToken);

    // 0. Rozbrój dren kolejki poprzedniej zakładki. Bez uchwytu na timer (goły `setTimeout`)
    // dren wybudzałby się po przełączeniu i startował turę u agenta, który akurat jest na
    // wierzchu. Kolejka należy do okna rozmowy i czeka tam na powrót na zakładkę.
    this._clearQueuedDrainTimer?.();

    // 0b. Rozbrój throttle malowania strumienia. Klatka uzbrojona ≤80 ms przed przełączeniem
    // wystrzeliłaby PO przerysowaniu listy (krok 7) i PO ustawieniu listy (krok 9):
    // tekst poszedłby w wypięte węzły starej zakładki (niewidoczny), ale `scrollToBottom`
    // przewinąłby NOWĄ zakładkę na dół. Nic nie ginie - tura leci dalej w tle, a jej finalna
    // treść i tak wchodzi do okna kontekstu i na listę po powrocie. Druga linia obrony
    // (na wypadek nowego `await` przed tym miejscem): bramka `shouldPaintFrame` w
    // `_paintStreamFrame`.
    this._renderThrottle?.cancel();
    // History redraw detaches the old tab's paint targets, including its thinking block.
    this._resetPaintTargets?.();
    this._currentThinkingBlock = null;
    this.hideTypingIndicator?.();

    stashDraft(this, currentTab ? this.rollingWindow : null);
    cancelMessageEdit(this.rollingWindow);
    // Capture the outgoing window and destination before any asynchronous work.
    // Switching the visible tab stays synchronous, so another click sees a coherent owner.
    const outgoingWindow = this.rollingWindow;
    const outgoingSession = currentTab?.sessionPath
        ? { path: currentTab.sessionPath, epoch: currentTab.sessionEpoch ?? null } : undefined;
    const saves: Promise<unknown>[] = [];

    // 1. Save current state
    if (currentTab) {
        rememberHistoryPlace(this);
        const pendingPosition = Platform.isPhone && phoneHistoryPending(this.messages_container);
        const previousState = this._agentStates.get(currentKey!);
        const scrollTop = pendingPosition ? previousState?.scrollTop ?? 0 : this.messages_container?.scrollTop || 0;
        // `currentKey` liczy się z `currentTab` tuż wyżej — w tej gałęzi jest stringiem.
        this._agentStates.set(currentKey!, {
            rollingWindow: this.rollingWindow,
            tokenTracker: this.tokenTracker,
            autonomy: this.currentAutonomy,
            currentArtifactId: this.currentArtifactId,
            scrollTop,
            ...(Platform.isPhone ? { hasScrollPosition: pendingPosition ? previousState?.hasScrollPosition : true } : {}),
            isGenerating: this.is_generating,
        });
    }

    if (outgoingWindow?.removedMessageIds?.length || outgoingWindow?.removedMessageRanges?.length) {
        saves.push(this.handleSaveSession(currentTab?.agentName, outgoingWindow, outgoingSession));
    }

    // 2. Switch active flag
    for (const tab of this.chatTabs) {
        tab.isActive = _tabKey(tab) === targetKey;
    }

    // 3. Switch agent in AgentManager
    const agentManager = this.plugin?.agentManager;
    if (agentManager) {
        // Rozmowa usuniętego agenta nie ma kogo wybrać; odpowiada za nią samo zdanie nad polem.
        if (!agentManager.isAgentGone?.(agentName)) agentManager.switchAgent(agentName);
        const memory = agentManager.getAgentMemory?.(agentName);
        if (memory) {
            memory.setActiveSessionIdentity?.(targetTab.sessionPath || null, targetTab.sessionEpoch ?? null);
            if (!memory.setActiveSessionIdentity) memory.activeSessionPath = targetTab.sessionPath || null;
        }
        if (memory && targetTab.sessionPath) {
            const persist = memory._persistActiveSession?.();
            if (persist !== undefined) saves.push(persist);
        }
    }

    // 3a. Sync built-in MCP servers for the newly active agent
    // TS-boundary: `modules/tools` czyta agenta własnym, węższym kontraktem widoczności serwerów.
    this.plugin?.serverManager?.syncBuiltInServersForAgent?.(agentManager?.getActiveAgent?.() as ServerVisibilityAgent | null);

    // 3b. Invalidate global model singleton
    if (this.env?.chatModel) {
        this.env.chatModel = null;
    }

    // 4. Restore or create state for new agent
    const stored = this._agentStates.get(targetKey);
    // default_autonomy agenta tej zakładki startuje nową sesję (per-czat override działa dalej w locie).
    const switchedAgent = conversationAgent<Agent>(this);
    if (stored) {
        this.rollingWindow = stored.rollingWindow;
        this.tokenTracker = stored.tokenTracker;
        this.currentAutonomy = stored.autonomy ?? this._getDefaultAutonomy(switchedAgent);
        this.currentArtifactId = stored.currentArtifactId ?? null;
    } else {
        this.rollingWindow = this._createRollingWindow(agentName);
        this.tokenTracker = new TokenTracker();
        this.currentAutonomy = this._getDefaultAutonomy(switchedAgent);
        this.currentArtifactId = null;
        this._agentStates.set(targetKey, {
            rollingWindow: this.rollingWindow,
            tokenTracker: this.tokenTracker,
            autonomy: this.currentAutonomy,
            currentArtifactId: this.currentArtifactId,
            scrollTop: 0,
            isGenerating: false,
        });
    }
    // Mirror for sub-agent inheritance.
    if (this.plugin) this.plugin.currentAutonomy = this.currentAutonomy;

    restoreSendDraft(this);

    // 5. Restore generating state
    this.set_generating(stored?.isGenerating || false);

    // 6. Update UI
    this._popover?.close('done');       // okienko mówiło o poprzedniej rozmowie
    this._refreshComposer?.();
    this._renderArtifactChip?.();   // chip aktywnego artefaktu per-tab
    this._resetTodoPanelState?.();  // todo jest per-agent - czyścimy przy switchu
    // Pasek biegów subów jest PER ZAKŁADKA — nowa zakładka = inne biegi (i zwinięty szczegół).
    this._subStripExpandedId = null;
    this._renderSubTaskStrip?.();
    this.updateTokenCounter();
    this._updateTokenPanel();

    // 6. Update agent color
    const agentRgb = this._getAgentRgb();
    const bottomPanel = this.container?.querySelector<HTMLElement>('.cs-input-panel');
    if (bottomPanel) {
        bottomPanel.style.setProperty('--cs-agent-color-rgb', agentRgb);
    }

    // 7. Re-render messages
    const phonePosition = stored?.hasScrollPosition && !hasMissedError(targetTab) ? stored.scrollTop : 'bottom';
    const finishedInBackground = !!targetTab._needsRefresh;
    delete targetTab._needsRefresh;
    const historyRender = Platform.isPhone ? renderPhoneHistory(this, phonePosition) : this.render_messages();
    const renderedWindow = this.rollingWindow;
    if (this.rollingWindow.messages.length === 0) {
        this.add_welcome_message();
    }

    // 8. Re-render tab bar
    if (this._tabBarContainer) {
        this._renderTabBar(this._tabBarContainer);
    }

    // 9. Miejsce w rozmowie. Odpowiedź z tła pokazuje swój początek, chyba że user czytał wyżej.
    // Kafelek błędu z tła stoi na końcu i ma pierwszeństwo; `showMissedError` kasuje wpis, więc pytamy przed nim.
    if (hasMissedError(targetTab)) showEndNext(this);
    else if (finishedInBackground && !hasLeftAnswer(this)) showAnswerNext(this);
    showMissedError(this, targetTab);
    holdHistoryPlace(this, historyRender);

    if (this.is_generating) void Promise.resolve(historyRender).then(() => {
        if (tabSwitches.get(this) === switchToken && this.chatTabs.includes(targetTab) && targetTab.isActive
            && this.rollingWindow === renderedWindow && this.is_generating) this.showTypingIndicator();
    });

    // 11. Wynik suba dla TEJ zakładki mógł przyjść, gdy była w tle - dostawca odmawiał
    // wtedy przyjęcia (auto-tura za plecami usera). Teraz zakładka jest na wierzchu, więc
    // ponawiamy próbę. Nic nie czeka = drain jest darmowy.
    this._drainSubTasks?.();
    await Promise.all(saves);
}

/**
 * Zatrzymaj wszystko, co ZAMYKANA zakładka trzyma w locie.
 *
 * Bez tego „Zamknij chat" zapisywałby sesję i kasował stan zakładki bez wołania stopu -
 * w odróżnieniu od sąsiedniego „Nowy chat" (`chat_session.ts`) i od zamknięcia panelu
 * (`onClose` → `stop_all_turns`). Tura leciałaby dalej: wykonywałaby narzędzia i po
 * zakończeniu dopisywałaby odpowiedź do właśnie zapisanej, „zamkniętej" sesji. Suby tej
 * zakładki przeżywałyby nawet późniejsze zamknięcie panelu, bo ich `origin.tabKey` wskazuje
 * zakładkę, której już nie ma w `chatTabs` (dopasowanie po właścicielach nie ma jak trafić).
 *
 * Nowego mechanizmu Stopu tu NIE MA: wołamy dokładnie to, co już istnieje - `stop_generation`
 * dla tury tej zakładki i `requestStop` dla jej biegów (te same funkcje co guzik Stop i
 * `stop_all_turns`). Stop leci PRZED zapisem i przed `_agentStates.delete`.
 */
export function _stopTabWork(this: ChatViewLike, tab: ChatTab | undefined, tabKey: string, window: ChatViewLike['rollingWindow']) {
    const agentName = tab?.agentName;
    // Tylko gdy ta zakładka NAPRAWDĘ coś trzyma — `stop_generation` czyści stan streamingu
    // i podnosi `_drainSuppressed`, więc na cichej zakładce byłoby to szkodliwe.
    const turnKeys = [...new Set([...this._streamCtxMap.entries(), ...this._preparingTurns.entries()]
        .filter(([key, ctx]) => ctx.tab === tab || (key === tabKey && !ctx.tab)).map(([key]) => key))];
    for (const turnKey of turnKeys) {
        try {
            this.stop_generation(turnKey, 'close_tab');
        } catch (e) {
            log.warn('Chat', `Zatrzymanie tury zamykanej zakładki padło (zamykamy dalej): ${(e as Error)?.message || String(e)}`);
        }
    }
    // Stop oddał kolejkę razem z turą; bez tury czeka jeszcze ta, której dren nie zdążył wysłać.
    this._returnQueuedMessages?.(window);
    stopTabSubTasks(this, agentName, [...new Set([tabKey, ...turnKeys])]);
}

/**
 * Suby zlecone Z TEJ zakładki — po adresie zwrotnym (`origin`), jak w `stop_all_turns`.
 * `requestStop` to PROŚBA: bieg gaśnie przy najbliższym punkcie przerwania swojej pętli.
 */
function stopTabSubTasks(view: ChatViewLike, agentName: string | undefined, tabKeys: string[]): void {
    const registry = view.plugin?.subTaskRegistry;
    if (!registry) return;
    try {
        registry.closeQueuedForOwners?.({
            tabKeys,
            agentNames: agentName ? [agentName] : [],
        }, 'system');
    } catch (e) {
        log.warn('Chat', `Zamknięcie kolejki subów zamykanej zakładki padło: ${(e as Error)?.message || String(e)}`);
    }
    if (!registry.list || !registry.requestStop) return;
    try {
        const ids = collectSubTaskIdsForOwners(registry.list(), {
            tabKeys,
            ...(agentName ? { agentNames: [agentName] } : {}),
        });
        for (const id of ids) {
            log.info('Chat', `Zamknięcie zakładki → zatrzymuję bieg suba ${id}`);
            registry.requestStop(id, 'system');
        }
    } catch (e) {
        log.warn('Chat', `Zatrzymanie subów zamykanej zakładki padło: ${(e as Error)?.message || String(e)}`);
    }
}

/**
 * Czyści stan panelu `todo` (lista w slocie inputu — patrz `todoPanel.ts`) i przemalowuje pasek.
 *
 * Lista jest per agent/sesja - wołacz, który wymienia sesję pod zakładką (przełączenie
 * zakładki w `_switchTab`, nowa rozmowa w `handleNewSession`), musi zgasić panel POPRZEDNIEJ
 * rozmowy, inaczej user widzi listę sesji, która już nie istnieje (BUG C3: `handleNewSession`
 * czyścił tylko na switchu agenta, nie na nowej sesji tego samego agenta). Jedno miejsce
 * prawdy - `_switchTab` i `handleNewSession` (`chat_session.ts`) wołają TĘ SAMĄ funkcję,
 * zamiast dwóch kopii tych samych trzech przypisań.
 */
export function _resetTodoPanelState(this: ChatViewLike) {
    this._activeTodoState = null;   // bez tego resolver widziałby listę POPRZEDNIEJ rozmowy
    this._prevTodoModel = null;     // bez tego resolver widziałby model POPRZEDNIEJ rozmowy
    this._bottomBarMode = DEFAULT_BOTTOM_BAR_MODE;  // nowa rozmowa zaczyna od pola tekstowego
    this._renderTodoPanel?.();
}

/**
 * Close the active tab.
 *
 * Zapis MUSI się domknąć przed sprzątaniem stanu: `handleSaveSession()` i `_switchTab()`
 * fire-and-forget ścigałyby zapis pliku sesji z przełączeniem agenta (`activeSessionPath`
 * już przestawione) i z kasacją stanu zakładki - ostatnie wiadomości potrafiłyby wylądować
 * nie tam, gdzie trzeba, albo przepaść.
 * Pad zapisu nie może zablokować zamknięcia zakładki - łapiemy i lecimy dalej.
 *
 * Zamknięcie zakładki NAJPIERW zatrzymuje to, co ta zakładka trzyma w locie (turę + jej
 * suby), a dopiero potem zapisuje i kasuje stan - ta sama kolejność co w `onClose`.
 */
export async function _closeActiveTab(this: ChatViewLike) {
    const owner = captureSessionLifecycle(this);
    const activeTab = owner.tab;
    if (!activeTab) return;
    return requestSessionLifecycle(owner, 'close', async () => {
        if (!beginTabClose(activeTab)) return;
        try {
        cancelMessageEdit(owner.window);
        // Po zamknięciu nie będzie następnej próby, więc ta ma powiedzieć o błędzie nawet w trwającej serii.
        endSaveFailures(owner.window);
        _stopTabWork.call(this, activeTab, _tabKey(activeTab), owner.window);
        await serializeSessionLifecycle(owner, async () => {
            const gone = this.plugin?.agentManager?.isAgentGone?.(activeTab.agentName) === true;
            if (!gone && (owner.window.messages.length || owner.window.removedMessageIds?.length || owner.window.removedMessageRanges?.length)) {
                try {
                    await this.handleSaveSession(owner.agentName, owner.window,
                        owner.path ? { path: owner.path, epoch: owner.epoch } : undefined);
                } catch (e) {
                    log.warn('Chat', `Save on tab close failed (non-fatal): ${e instanceof Error ? e.message : String(e)}`);
                }
                // Zatwierdzona w międzyczasie archiwizacja kończy zakładkę sama: tej rozmowy nie ma już w „Aktywnych sesjach".
                if (isArchiving(owner.window) || !owner.current()) return;
                // O nieudanym zapisie mówi już komunikat o błędzie; zakładka zamyka się mimo to.
                if (owner.window.messages.length && !isSaveFailing(owner.window)) {
                    new Notice(t('chat.tab_closed_saved', { agent: activeTab.agentName }), 8000);
                }
            }
            // Nieudany zapis zostawia zakładkę do odtworzenia: niech rozmowa sama się przypomni.
            if (owner.path && !isSaveFailing(owner.window)) rememberClosedTab(this.app, { path: owner.path, epoch: owner.epoch });
            await removeTab(this, owner, activeTab, !!owner.path);
        });
        } finally { endTabClose(activeTab); }
    });
}

/**
 * Zdejmij zakładkę razem z jej stanem. Jedna droga dla krzyżyka i dla „Archiwizuj i zamknij chat": stan zostawiony w
 * `_agentStates` oddałby ponownie otwartemu agentowi okno skończonej rozmowy, które nie przyjmuje wiadomości.
 *
 * @param canReturn - rozmowę da się jeszcze otworzyć, więc szkic czeka na nią. Bez tego (archiwum) zostaje pod strzałką
 *   w górę, a przy ostatniej zakładce w polu nowej rozmowy.
 */
async function removeTab(view: ChatViewLike, owner: SessionLifecycleOwner, tab: ChatTab, canReturn: boolean): Promise<void> {
    const closingIndex = view.chatTabs.indexOf(tab);
    if (closingIndex < 0) return;
    const manager = view.plugin?.agentManager;
    const park = () => { if (owner.path) parkDraft(view, { path: owner.path, epoch: owner.epoch, agent: tab.agentName }); };
    view._agentStates.delete(_tabKey(tab));
    // Ostatnia zakładka zostaje zwykle pustą rozmową tego samego agenta, a tego już nie ma.
    const heir = view.chatTabs.length <= 1 && manager?.isAgentGone?.(tab.agentName) ? manager.getActiveAgent()?.name : null;
    if (heir) view.chatTabs.push({ agentName: heir, sessionId: heir, isActive: false });
    if (view.chatTabs.length <= 1) {
        // Pole czyścimy tylko, gdy jest rozmowa, do której tekst może wrócić; bez pliku zostaje w nowej.
        if (canReturn) {
            park();
            stashDraft(view, null);
        }
        await view._startFreshSession(owner);
        if (view._tabBarContainer) view._renderTabBar(view._tabBarContainer);
        return;
    }
    const wasActive = tab.isActive;
    if (wasActive && canReturn) park();
    view.chatTabs.splice(closingIndex, 1);
    if (wasActive) {
        const next = view.chatTabs[Math.min(closingIndex, view.chatTabs.length - 1)];
        await view._switchTab(_tabKey(next));
    } else if (view._tabBarContainer) view._renderTabBar(view._tabBarContainer);
}

/** „Archiwizuj i zamknij chat" na widocznej zakładce. Tury już stoją (`_stopConversationWork`), a plik jest w archiwum. */
export async function _closeArchivedTab(this: ChatViewLike): Promise<void> {
    const owner = captureSessionLifecycle(this);
    if (!owner.tab) return;
    stopTabSubTasks(this, owner.tab.agentName, [_tabKey(owner.tab)]);
    forgetDraft(this, owner.window);
    await removeTab(this, owner, owner.tab, false);
}

/** Koniec zarchiwizowanej rozmowy z zakładki, która zeszła w tło, zanim archiwizacja się skończyła. */
export function _finishHiddenArchive(this: ChatViewLike, tab: ChatTab, action: string) {
    const index = this.chatTabs.indexOf(tab);
    if (index < 0) return;
    const state = this._agentStates.get(_tabKey(tab));
    const sessionId = _releaseTabKey.call(this, tab);
    if (action === 'archive_close') {
        stopTabSubTasks(this, tab.agentName, [_tabKey(tab)]);
        this.chatTabs.splice(index, 1);
        if (state) retireDraft(this, state.rollingWindow);
    } else {
        Object.assign(tab, { sessionPath: undefined, sessionEpoch: null, sessionId, sessionName: undefined, sessionLabel: undefined });
        if (state) {
            const fresh = this._createRollingWindow(tab.agentName);
            moveDraft(state.rollingWindow, fresh);
            state.rollingWindow = fresh;
            state.tokenTracker.clear();
            this._agentStates.set(_tabKey(tab), state);
        }
    }
    if (this._tabBarContainer) this._renderTabBar(this._tabBarContainer);
}

/**
 * Open the agent picker modal — grid of crystal cards.
 */
export function _openAgentPickerModal(this: ChatViewLike) {
    const agentManager = this.plugin?.agentManager;
    if (!agentManager) return;

    const allAgents = agentManager.getAllAgents();
    const openNames = new Set(this.chatTabs.map((t: ChatTab) => t.agentName));
    const available = allAgents.filter((a: Agent) => !openNames.has(a.name));

    if (available.length === 0) {
        new Notice(t('chat.all_agents_open'));
        return;
    }
    const openTab = (agent: Agent) => {
        this.chatTabs.push({ agentName: agent.name, sessionId: agent.name, isActive: false });
        void this._switchTab(agent.name);
    };
    // Nakładka poniżej nie jest oknem Obsidiana, więc systemowy Wstecz zamknąłby pod nią szufladę.
    if (Platform.isPhone) {
        togglePopover(this, {
            id: 'agents', label: t('chat.select_agent'), side: 'below', align: 'start', width: 260,
            anchor: () => this._tabBarContainer?.querySelector<HTMLElement>('.cs-head__add') ?? null,
            render: (body, popover) => {
                popoverHeading(body, t('chat.select_agent'));
                for (const agent of available) popoverRow(body, {
                    key: `agent:${agent.name}`, title: agent.name, desc: agent.role || undefined,
                    icon: SkinManager.getCrystal(agent, { size: 30, color: SkinManager.getAgentColor(agent), glow: false }),
                    onSelect: () => { popover.close('done'); openTab(agent); },
                });
            },
        });
        return;
    }

    const doc = docOf(this.container);
    const opener = doc.activeElement as HTMLElement | null;
    const overlay = createDiv();
    overlay.className = 'cs-agent-picker-overlay';
    const close = () => {
        overlay.remove();
        doc.removeEventListener('keydown', onKey, true);
    };
    // Faza przechwytywania, żeby Esc zamknął wybór, a nie przerwał odpowiedzi agenta.
    const onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        close();
        opener?.focus?.();
    };
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) close();
    });

    const modal = overlay.appendChild(createDiv());
    modal.className = 'cs-agent-picker cs-root';

    modal.appendChild(createDiv()).className = 'cs-agent-picker__title';
    modal.querySelector('.cs-agent-picker__title')!.textContent = t('chat.select_agent');

    const grid = modal.appendChild(createDiv());
    grid.className = 'cs-agent-picker__grid';

    for (const agent of available) {
        const color = SkinManager.getAgentColor(agent);

        const card = grid.appendChild(createDiv());
        card.className = 'cs-agent-picker__card';
        card.style.setProperty('--cs-agent-color-rgb', hexToRgbTriplet(color));

        const crystalDiv = card.appendChild(createDiv());
        crystalDiv.className = 'cs-agent-picker__crystal';
        setSvg(crystalDiv, SkinManager.getCrystal(agent, { size: 32, color, glow: false }));

        const nameDiv = card.appendChild(createDiv());
        nameDiv.className = 'cs-agent-picker__name';
        nameDiv.textContent = agent.name;

        if (agent.role) {
            const roleDiv = card.appendChild(createDiv());
            roleDiv.className = 'cs-agent-picker__role';
            roleDiv.textContent = agent.role;
        }

        const choose = () => {
            close();
            openTab(agent);
        };
        card.tabIndex = 0;
        card.setAttribute('role', 'button');
        card.addEventListener('click', choose);
        card.addEventListener('keydown', (e: KeyboardEvent) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            choose();
        });
    }

    doc.body.appendChild(overlay);
    doc.addEventListener('keydown', onKey, true);
    (grid.children[0] as HTMLElement | undefined)?.focus?.();
}

/**
 * Handle agent change (delegate to tab system).
 */
export async function handleAgentChange(this: ChatViewLike, agentName: string) {
    if (!agentName || this.plugin?.agentManager?.isAgentGone?.(agentName)) return;
    // Sama nazwa trafia w pierwszą zakładkę agenta, a user stoi już w innej jego rozmowie.
    if (this.chatTabs.find((t: ChatTab) => t.isActive)?.agentName === agentName) return;
    const hasTab = this.chatTabs.some((t: ChatTab) => t.agentName === agentName);
    if (!hasTab) {
        this.chatTabs.push({ agentName, sessionId: agentName, isActive: false });
    }
    await this._switchTab(agentName);
}

/**
 * Tożsamość zakładki - jeden klucz, po którym rozpoznajemy ją w `_agentStates` i w originie tury.
 *
 * EKSPORTOWANE, bo adres zwrotny delegacji w tle (`turn.origin.tabKey` w `chat_streaming.js`)
 * i dopasowanie wracającego wyniku (`matchTabForOrigin`) muszą liczyć ten klucz DOKŁADNIE tak
 * samo jak `_switchTab`. Druga kopia tej logiki = wynik suba trafiałby do złej zakładki. Efekt
 * uboczny eksportu: funkcja ląduje też na `ChatView.prototype` (Object.assign kopiuje wszystkie
 * eksporty) - nie czyta `this`, więc jest to nieszkodliwe.
 */
export function _tabKey(tab: ChatTab | null | undefined): string {
    if (!tab) return '';
    return tab.sessionId || tab.sessionPath || tab.sessionName || tab.agentName;
}

/**
 * `sessionId` dla zakładki, która powstaje albo zaczyna od nowa: `wanted`, a gdy ten klucz ma już inna zakładka, z losowym
 * dopiskiem. Dwie zakładki z jednym kluczem dzielą wpis w `_agentStates`, więc jedna dostawała okno, plik i szkic drugiej.
 */
export function _freeTabId(this: ChatViewLike, wanted: string, own?: ChatTab): string {
    const taken = this.chatTabs?.some((tab: ChatTab) => tab !== own && _tabKey(tab) === wanted);
    return taken ? `${wanted}#${crypto.randomUUID()}` : wanted;
}

/**
 * Zakładka traci rozmowę (archiwum, „Wyrzuć", nowa rozmowa). Zdejmuje jej stan spod dawnego klucza, więc wołaj to, zanim
 * wyczyścisz tożsamość, a stan, który ma zostać, odczytaj wcześniej.
 *
 * @returns `sessionId` pustej zakładki; `undefined` = kluczem jest nazwa agenta, bo nikt inny jej nie zajmuje
 */
export function _releaseTabKey(this: ChatViewLike, tab: ChatTab): string | undefined {
    this._agentStates?.delete(_tabKey(tab));
    const id = _freeTabId.call(this, tab.agentName, tab);
    return id === tab.agentName ? undefined : id;
}
