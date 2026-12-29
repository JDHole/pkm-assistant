import { cancelMessageEdit } from './messageEdit.js';
/**
 * @module chat_ui
 * ChatView UI rendering methods — extracted from chat_view.js.
 *
 * All functions use `this` and are meant to be mixed into ChatView.prototype
 * via Object.assign(ChatView.prototype, { ...exports }).
 */

import { Notice, TFile, Platform } from 'obsidian';
import { SkinManager, UiIcons, IconGenerator, setSvg, setSvgLabel, adoptSheet } from '../../crystal-soul/index.js';
import { substituteVariables } from '../../skills/index.js';
import {
    MentionAutocomplete,
    AttachmentManager,
    setNoteOpener,
    installNoteLinkDelegation,
    parseInternalLinkTarget,
} from '../../ui-components/index.js';
import type { MentionAutocompletePlugin, MentionChip, NoteOpener } from '../../ui-components/index.js';
import { summonAgentForArtifact, activateArtifactInChat } from '../../artifacts/index.js';
import type { SummonPlugin } from '../../artifacts/index.js';
import { buildTodoPanelModel, resolveBottomBarMode, DEFAULT_BOTTOM_BAR_MODE } from './todoPanel.js';
import { renderSubTaskStrip } from './subTaskStrip.js';
import { installSelectionMenu } from './selectionMenu.js';
// Łącznik (scheduler + nasłuch rozwinięcia kafelka) - plik CELOWO poza `obsidian`/CSS-modułowym
// importem tego pliku, żeby dało się go testować bezpośrednim importem (patrz nagłówek
// `connectorActivity.ts`). Re-eksport WYŁĄCZNIE `_scheduleConnectorRedraw`/`_cancelConnectorRedraw`
// (te dwie UŻYWAJĄ `this` - mają sens jako metody na `ChatView.prototype`, `Object.assign` w
// `chat_view.ts` czyta WSZYSTKIE nazwane eksporty tego modułu, re-eksporty też, `UiMethods` w
// `chatViewShape.ts` = `typeof uiMethods` więc każdy re-eksport tutaj wchodzi też do TYPU
// `ChatViewLike`). `onMessagesContainerActivity`/`installMessagesContainerActivity` NIE używają
// `this` (biorą `view` jako pierwszy, jawny argument) - lądowałyby na prototypie i w typie jako
// martwe, niewołane przez nikogo `this.metoda(...)` (naprawa recenzji niezależnej); instalacja
// woła je przez ZWYKŁY import niżej, w `renderView`.
import { installMessagesContainerActivity } from './connectorActivity.js';
import { scheduleTriggerPopupOpen, closeTriggerPopup, mobileTriggerPosition } from './triggerPopupLifecycle.js';
import { idlePlaceholder, replaceMentionAutocomplete } from './inputLifecycle.js';
import { installPhoneKeyboard } from './phoneKeyboard.js';
import { endFollowing, hasLeftAnswer, isAtBottom, shouldFollowAnswer, watchAnswerScroll } from './answerScroll.js';
import { releaseHistoryPlace, releaseUnlessBottom } from './historyPlace.js';
import { reserveScrollSpace } from './scrollReservation.js';
import { makeNoticeRoom } from './noticeRoom.js';
export { _scheduleConnectorRedraw, _cancelConnectorRedraw } from './connectorActivity.js';
import { _tabKey } from './chat_tabs.js';
import { addToStoredDraft, captureDraftOwner, watchUnsent } from './sendDraft.js';
import { insertInlineTriggerMarker } from './InlineChipPlugin.js';
import { TriggerPopup } from './TriggerPopup.js';
import { isSessionViewAlive } from '../sessionViewLifecycle.js';
import { countRunForOwner } from './subUsage.js';
import type { SubTask } from '../../sub-agents/index.js';
import { watchOverlays } from './overlayWatch.js';
import { keepSendAbovePlanLine, renderPlanLine } from './planLine.js';
import { showWaiting } from './waitingAnswer.js';
import { openModelPanel, refitComposer, refreshComposer, renderComposerBar, updateComposerContext } from './composerBar.js';
import { togglePopover } from './popover.js';
import { t } from '../../../core/i18n/index.js';
import { HUMAN_MESSAGE_META, docOf } from '../../../core/index.js';
import chat_view_styles from '../chat_view.css' with { type: 'css' };
import { log } from '../../../core/utils/Logger.js';
import { queuedMessages } from './queuedMessage.js';
import { showAgentState } from './agentChanges.js';
import { conversationAgent, conversationMemory, goneAgentName } from '../conversationAgent.js';
import type { Agent } from '../../agents/index.js';
import type { AgentMemory } from '../../memory/index.js';
// Receiver mixina = ZŁOŻONY widok (`ChatViewLike`: klasa + osiem paczek mixinów).
import type { ChatSkillConfig, ChatSkillPreQuestion, ChatTab, ChatViewLike } from './chatViewShape.js';
/**
 * Wpis rejestru artefaktów w zakresie, jaki czyta czat (chip aktywnego).
 * Pełny kształt jest wewnętrzny dla `modules/artifacts` i nie wychodzi jego barrelem.
 */
interface ArtifactListEntry {
    id: string;
    tytul?: string | null;
}
import type { TriggerItem } from './TriggerPopup.js';
import type { SlashCommand } from './SlashCommandsRegistry.js';
import type { CacheMetadata } from '../../models/index.js';

/** Opcja listy rozwijanej w mini-formularzu skilla. */
type PreQuestionOption = string | { value: string; label?: string; group?: string };

/**
 * Kontrolka mini-formularza skilla. Pola `_dependsOn`/`_allOptions` dokleja do węzła sam render
 * (kaskada „rodzic filtruje opcje dziecka"), więc typ musi je znać.
 */
type PreQuestionInput = (HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) & {
    _dependsOn?: string;
    _allOptions?: PreQuestionOption[];
};

/**
 * Otwiera notatke ZAWSZE w nowej karcie w glownym obszarze workspace'u - nigdy nie podmienia
 * zawartosci panelu czatu (spec C, "Czat bez scian" 2.3.0, werdykt wlasciciela: klik w nazwe
 * notatki ma otworzyc ja OSOBNO, "w osobnym glownym oknie"). `core/utils/obsidianNav.ts` ma
 * rownowazna funkcje (`openNoteInMainTab`), ale TEN plik nie moze jej deep-importowac:
 * `core/utils/*` poza `Logger.js` jest poza barrelem `core/index.ts` (kontrakt node-safe -
 * `obsidianNav.ts` dotyka `Keymap` jako wartosci) i poza dozwolonymi wyjatkami ESLint-a
 * (`compositionRootPatterns` w `eslint.config.js` obejmuje WYLACZNIE `src/main.ts`) - patrz
 * `modules/ui-components/CLAUDE.md`, sekcja "Linki do notatek", po pelne uzasadnienie tej
 * decyzji. Zwykly i Ctrl/Cmd-klik daja TEN SAM wynik (nowa karta) - spec chce tego dla obu, wiec
 * nie ma po co duplikowac tutaj rozpoznawanie modyfikatorow `Keymap.isModEvent`.
 */
function makeNoteOpener(app: ChatViewLike['app']): NoteOpener {
    const findExactPath = (path: string): TFile | null => {
        try {
            const file = app.vault?.getAbstractFileByPath?.(path);
            return file instanceof TFile ? file : null;
        } catch {
            return null;
        }
    };
    const findLink = (linkpath: string): TFile | null => app.metadataCache?.getFirstLinkpathDest?.(linkpath, '') ?? null;
    const openFile = (file: TFile, subpath: string, original: string) => {
        const leaf = app.workspace?.getLeaf?.('tab');
        if (!leaf || typeof leaf.openFile !== 'function') {
            log.warn('Chat', `Nie mam karty do otwarcia notatki "${original}"`);
            return;
        }
        const state = subpath ? { eState: { subpath } } : undefined;
        void leaf.openFile(file, state).catch((e: unknown) => {
            log.warn('Chat', `Nie udało się otworzyć notatki "${original}": ${(e as Error)?.message || String(e)}`);
        });
    };
    return (path: string) => {
        const raw = typeof path === 'string' ? path.trim() : '';
        if (!raw) return;
        // Najpierw dokładna ścieżka pliku (także po dopisaniu `.md` dla `[[Zadanie #1]]`):
        // `Zadanie #1.md` i `Spotkanie: budzet.md` mają `#` i `:` w nazwie, a kafelki i ukryte
        // pliki (`.pkm-assistant/...`) nie zawsze są w indeksie linków. `getAbstractFileByPath`
        // czyta mapę vaulta, więc świeżo zapisany plik też jest widoczny.
        const exact = findExactPath(raw)
            ?? (raw.includes('#') && !raw.endsWith('.md') ? findExactPath(`${raw}.md`) : null)
            ?? (raw.includes('#') ? findLink(raw) : null);
        if (exact) {
            openFile(exact, '', raw);
            return;
        }
        const parsed = parseInternalLinkTarget(raw);
        if (!parsed) {
            new Notice(t('chat.note_link.not_found', { name: raw }));
            return;
        }
        const dest = findExactPath(parsed.linkpath) ?? findLink(parsed.linkpath);
        if (!dest) {
            new Notice(t('chat.note_link.not_found', { name: parsed.linkpath }));
            return;
        }
        // `openFile` na znalezionym pliku, nie `openLinkText`: ten ostatni tnie cel na `#` i zakłada
        // brakującą notatkę, a klik w link nie ma prawa nic utworzyć.
        openFile(dest, parsed.subpath, raw);
    };
}

// ── Main view render ────────────────────────────────────────────────

export async function renderView(this: ChatViewLike, container = this.container) {
    this._phoneKeyboardDetach?.();
    this._phoneKeyboardDetach = null;
    cancelMessageEdit(this.rollingWindow);
    // Adopt chat styles (CSSStyleSheet from import) przez `adoptSheet`, żeby demontaż pluginu
    // zdjął arkusz zamiast zostawiać go w dokumencie do restartu.
    adoptSheet(chat_view_styles);

    // Rejestr openera notatek (modules/ui-components/noteLink.ts) - ui-components sam nie zna
    // `app`, wiec KAZDY klik w nazwe notatki gdziekolwiek w czacie (odczyt/search/list/zapis/
    // mencja/artefakt) przechodzi przez TEN callback. Sprzatania w `onClose` NIE ma - swiadomie:
    // callback jest tworzony poza widokiem i zamyka tylko `app`; dwa otwarte widoki czatu dziela jeden rejestr
    // (`null` z jednego odbieralby klikalnosc drugiemu); kazdy `renderView` nadpisuje poprzedni.
    setNoteOpener(makeNoteOpener(this.app));

    this._popover?.close('done');
    container.empty();
    container.addClass('pkm-chat-view');

    // ── Initialize tabs for active agent ──
    this._initTabs();

    // ── TAB BAR (replaces old header) ──
    this._tabBarContainer = container.createDiv();
    this._renderTabBar(this._tabBarContainer);

    // ── PASEK BIEGÓW SUBÓW ── pod zakładkami, nad wiadomościami.
    // Pusty = klasa `pkm-substrip--empty`, czyli zero wysokości; czat wygląda jak wcześniej.
    this._subStripContainer = container.createDiv({ cls: 'pkm-substrip pkm-substrip--empty' });
    this._renderSubTaskStrip();

    const chatBody = container.createDiv({ cls: 'pkm-chat-body' });
    this._chatBody = chatBody;
    const chatMain = chatBody.createDiv({ cls: 'pkm-chat-main' });

    // Messages area (cs-root activates Crystal Soul CSS variables)
    this.messages_container = chatMain.createDiv({ cls: 'pkm-chat-messages cs-root' });

    // Nasłuch rozwinięcia/zwinięcia kafelka, animacji wejścia i klawiszy aktywujących
    // (`.cs-tile__head`/`.cs-message--agent`/`.cs-ask-user`) - przerysowuje łącznik po zmianie
    // wysokości (patrz `onMessagesContainerActivity` w `connectorActivity.ts`). Odepnij
    // POPRZEDNI egzemplarz PRZED zamontowaniem nowego: `renderView` potrafi się powtórzyć,
    // `messages_container` powstaje na nowo za każdym razem (ten sam wzorzec co
    // `_selectionMenuDetach` niżej).
    this._connectorActivityDetach?.();
    const detachConnector = installMessagesContainerActivity(this);
    const detachNoteLinks = installNoteLinkDelegation(this.messages_container);
    this._connectorActivityDetach = () => {
        detachConnector();
        detachNoteLinks();
    };
    watchAnswerScroll(this);

    void this.render_messages();

    // Menu na zaznaczeniu (spec D, "Czat bez ścian" 2.3.0) - Kopiuj / Dodaj jako kontekst /
    // Cytuj. Odepnij POPRZEDNI egzemplarz PRZED montażem nowego: `renderView` potrafi się
    // powtórzyć w cyklu życia jednego widoku i `messages_container` powstaje na nowo za każdym
    // razem, więc bez tego nasłuchy na `document` (klik poza / Escape) by się mnożyły. Pełne
    // sprzątanie w `onClose` - patrz gotcha "Sprzątanie" w `selectionMenu.ts`.
    this._selectionMenuDetach?.();
    this._selectionMenuDetach = installSelectionMenu(this, { isMobile: Platform.isMobile });

    // ── BOTTOM PANEL: input + controls ──
    const planLine = this._planLine = renderPlanLine(chatMain);
    const bottomPanel = chatMain.createDiv({ cls: 'cs-input-panel cs-root' });
    bottomPanel.style.setProperty('--cs-agent-color-rgb', this._getAgentRgb());

    // Chip aktywnego artefaktu nad inputem (tytuł + odśwież + odepnij).
    this._artifactChipBar = bottomPanel.createDiv({ cls: 'cs-artifact-chip-bar' });
    this._renderArtifactChip();

    this._agentGoneBar = bottomPanel.createDiv({ cls: 'cs-agent-gone', attr: { role: 'status' } });

    // Textarea row — pierwszy z DWÓCH widoków slotu.
    const inputRow = bottomPanel.createDiv({ cls: 'cs-input-row' });
    this._inputRow = inputRow;
    this.input_area = inputRow.createEl('textarea', {
        cls: 'cs-input-textarea',
        attr: { rows: '1' }
    });

    // Live-widok listy `todo` agenta. Komputer i tablet: drugi widok TEGO SAMEGO slotu (w miejscu
    // textarea), przełącza go chip `📋 done/total` w rzędzie guzików. Telefon: pasek nad polem.
    this._todoPanelBar = bottomPanel.createDiv({ cls: 'cs-todo-panel-bar' });

    // Inline trigger popup - wyłącznie `/`. `@` obsługuje osobno MentionAutocomplete niżej
    // (własny nasłuch `input`), ten popup na `@` w ogóle nie reaguje.
    closeTriggerPopup(this);
    this._triggerPos = -1;
    this.input_area.addEventListener('keydown', (e: KeyboardEvent) => this._handleTriggerKeyDown(e));
    this.input_area.addEventListener('input', (e) => this._handleTriggerInput(e));
    this.input_area.addEventListener('blur', () => {
        // Defer close so click on popup item lands first
        window.setTimeout(() => this._closeTriggerPopup(), 150);
    });

    // Chip bar (attachment + mention chips)
    this._chipBar = bottomPanel.createDiv({ cls: 'cs-input-chips' });
    if (Platform.isPhone) {
        // Dodatki stoją nad polem i na niskim ekranie to one się przewijają, żeby Wyślij i Stop zawsze były widoczne.
        const extras = bottomPanel.createDiv({ cls: 'cs-input-extras' });
        for (const bar of [this._todoPanelBar, this._artifactChipBar, this._chipBar]) extras.appendChild(bar);
        bottomPanel.insertBefore(extras, this._agentGoneBar);
    }

    renderComposerBar(this, bottomPanel);
    if (Platform.isPhone) keepSendAbovePlanLine(planLine, bottomPanel);
    this.input_area.placeholder = idlePlaceholder();

    // Attachment manager — wire to chip bar
    this.attachmentManager = new AttachmentManager(this._chipBar, this.plugin, {
        onChange: () => this.handleInputResize(),
        dropZone: this.messages_container,
        pasteTarget: this.input_area,
        onReject: (message: string) => new Notice(message),
        captureOwner: () => {
            const owner = captureDraftOwner(this);
            return attachment => addToStoredDraft(this, owner, { attachment });
        },
    });
    // @ Mentions autocomplete — chips rendered in AttachmentManager's chip bar
    // TS-boundary: luka core - `PluginApi.app` to node-safe `AppLike`, a `MentionAutocomplete`
    // żąda prawdziwego `App` Obsidiana (woła `app.vault.*`, czego `AppLike` nie modeluje).
    // Runtime podaje ten sam, jeden obiekt pluginu; rozjazd jest wyłącznie w kontrakcie core.
    replaceMentionAutocomplete(this, () => new MentionAutocomplete(this.input_area, this.plugin as unknown as MentionAutocompletePlugin, {
        onChange: (mentions: MentionChip[]) => {
            this.attachmentManager!.setMentionChips(mentions, (index: number) => {
                this.mentionAutocomplete!.removeMention(index);
            });
            this.handleInputResize();
        },
    }));

    // Event listeners
    this.input_area.addEventListener('input', this.handleInputResize.bind(this));
    this.input_area.addEventListener('keydown', this.handle_input_keydown.bind(this));
    // Guzik Wyślij to jedna z dwóch ścieżek z pola wpisywania — jawny znacznik człowieka.
    // (`.bind(this)` podawałoby jako `opts` MouseEvent, więc proweniencja szłaby z UI, nie stąd.)
    this.send_button.addEventListener('click', () => { void this.send_message({ meta: HUMAN_MESSAGE_META }); });
    // TO SAMO co wyżej z guzikiem Wyślij — `.bind(this)` podawałoby jako `agentName` MouseEvent,
    // więc Stop nie trafiałby w kontekst ŻADNEJ tury (mapa jest kluczowana nazwą agenta).
    // Zostawałby tylko ubity XHR wspólnej instancji modelu; tura stojąca w narzędziu nie
    // widziałaby przerwania w ogóle. Wołamy bez argumentu = tura aktywnego agenta.
    this.stop_button.addEventListener('click', () => this.stop_generation());

    // Global listeners
    this.handleGlobalKeydownBound = this.handleGlobalKeydown.bind(this);
    // Dokument okna widoku (popout ma własny); to samo `docOf` zdejmuje nasłuch w `onClose`.
    this.handleGlobalKeydownDoc = docOf(container);
    this.handleGlobalKeydownDoc.addEventListener('keydown', this.handleGlobalKeydownBound);

    this._overlays?.detach();
    this._overlays = watchOverlays(docOf(container));
    this._unsent ??= watchUnsent(this);

    this._queuedIndicatorEl = null;
    if (queuedMessages(this.rollingWindow).length) this._showQueuedIndicator();

    // Widok slotu liczy się dopiero teraz — chip-przełącznik musi już istnieć w DOM.
    this._renderTodoPanel();

    // Pasek jest `position:absolute` NAD wiadomościami, więc każdy jego przyrost (chip artefaktu,
    // dłuższy tekst) zasłaniałby treść, gdyby polegać na sztywnym `padding-bottom: 120px` z CSS.
    // Obserwator rezerwuje dokładnie tyle, ile pasek zajmuje; CSS zostaje fallbackiem
    // (środowiska bez ResizeObserver — m.in. testy node'owe).
    this._bottomPanelObserver?.disconnect();
    this._bottomPanelObserver = null;
    // On phones the panel participates in flex layout, including chips, todo and queue.
    // No overlay means no reserved padding (or stale reservation after a resize).
    if (!Platform.isPhone && typeof ResizeObserver !== 'undefined') {
        const reserveSpace = () => {
            if (!this.messages_container) return;
            const messages = this.messages_container, atBottom = isAtBottom(messages);
            const panelHeight = bottomPanel.offsetHeight;
            planLine.style.bottom = `${panelHeight}px`;
            reserveScrollSpace(messages, panelHeight + planLine.offsetHeight);
            // Wyższe pole (oddany tekst, załącznik) nie ma prawa zasłonić tego, co było na dole.
            if (atBottom) messages.scrollTop = messages.scrollHeight - messages.clientHeight;
        };
        this._bottomPanelObserver = new ResizeObserver(reserveSpace);
        this._bottomPanelObserver.observe(bottomPanel);
        this._bottomPanelObserver.observe(planLine);
        reserveSpace();
    }

    this._noticeRoomDetach?.();
    this._noticeRoomDetach = makeNoticeRoom(container, this._tabBarContainer);

    this._phoneKeyboardDetach = installPhoneKeyboard(container, this.messages_container, bottomPanel, inputRow, Platform.isPhone);

    // Add welcome message if no messages
    if (this.rollingWindow.messages.length === 0) {
        this.add_welcome_message();
    }
    this._refreshComposer();
}

// ── Rząd pod polem i okienka ────────────────────────────────────────

/** Odśwież to, co rząd pod polem i otwarte okienko pokazują. */
export function _refreshComposer(this: ChatViewLike) {
    showAgentState(this);
    refreshComposer(this);
}

/** Treść rzędu zmieniła szerokość (chip zadań, licznik nagrania): wybierz od nowa, co schować. */
export function _refitComposer(this: ChatViewLike) {
    refitComposer(this);
}

/** Otwieracz okienka modelu dla samego `/model`; `false` = nie ma guzika, komenda wypisze listę. */
export function _openModelChoice(this: ChatViewLike): boolean {
    return openModelPanel(this);
}

/** Wybór modelu się zmienił, niezależnie od tego, kto go zmienił (`modelChoice.ts`). */
export function _modelChoiceChanged(this: ChatViewLike) {
    this._refreshComposer();
    this.scrollToBottom();
}

/** Chip aktywnego artefaktu nad polem: tytuł, wysłanie jego bieżącego stanu do agenta i odpięcie. */
export function _renderArtifactChip(this: ChatViewLike) {
    const bar = this._artifactChipBar;
    if (!bar) return;
    bar.empty();

    const id = this.currentArtifactId;
    if (!id) {
        bar.addClass('is-hidden');
        return;
    }
    bar.removeClass('is-hidden');

    // Tytuł ze store'a (śledzenie po frontmatterze); brak → sam id.
    let tytul = id;
    try {
        const found = this.plugin?.artifactStore?.list?.()?.find((a: ArtifactListEntry) => a.id === id);
        if (found?.tytul) tytul = found.tytul;
    } catch { /* store niegotowy → pokaż id */ }

    const chip = bar.createDiv({ cls: 'cs-artifact-chip' });
    chip.createSpan({ cls: 'cs-artifact-chip__icon', text: '📄' });
    chip.createSpan({
        cls: 'cs-artifact-chip__title',
        text: tytul,
        attr: { 'aria-label': t('artifact.chip.active'), title: `${t('artifact.chip.active')}: ${id}` },
    });

    const refreshBtn = chip.createEl('button', {
        cls: 'cs-artifact-chip__btn',
        text: '🔄',
        attr: { 'aria-label': t('artifact.chip.refresh'), title: t('artifact.chip.refresh') },
    });
    refreshBtn.addEventListener('click', (e: MouseEvent) => {
        e.stopPropagation();
        // TS-boundary: ta sama luka core co przy `MentionAutocomplete` wyżej - `SummonPlugin`
        // (modules/artifacts) czyta `app.workspace.getLeavesOfType`, a `AppLike.workspace` jest
        // w core otwartym `Record<string, unknown>`, więc nie pokrywa się z nim w żadną stronę.
        void summonAgentForArtifact(this.plugin as unknown as SummonPlugin, { id, actionLabel: t('artifact.summon.action.refresh') });
    });

    const unpinBtn = chip.createEl('button', {
        cls: 'cs-artifact-chip__btn',
        text: '✕',
        attr: { 'aria-label': t('artifact.chip.unpin'), title: t('artifact.chip.unpin') },
    });
    unpinBtn.addEventListener('click', (e: MouseEvent) => {
        e.stopPropagation();
        this._unpinArtifact();
    });
}

/**
 * Pokaż właściwy widok slotu paska dolnego — textarea ('input') albo listę `todo` ('todo').
 * Rząd guzików zostaje widoczny w OBU. Na telefonie pole jest widoczne zawsze, a 'todo' znaczy,
 * że pasek nad nim jest rozwinięty.
 */
export function _applyBottomBarMode(this: ChatViewLike) {
    const todoMode = this._bottomBarMode === 'todo';
    if (Platform.isPhone) {
        this._todoPanelBar?.classList.toggle('is-hidden', !this._prevTodoModel?.visible);
        this._todoPanelBar?.classList.toggle('is-open', todoMode);
        this._todoPanelBar?.querySelector('.cs-todo-panel__header')?.setAttribute('aria-expanded', String(todoMode));
        return;
    }
    // Wytyczne katalogu wtyczek Obsidiana (obsidianmd/no-static-styles-assignment) wymagają
    // klasy CSS zamiast inline `.style.display`. Przełącznik widoku slotu jest dwustanowy
    // (nie ciągła wartość), więc `.is-hidden` w src/styles.css zastępuje bezpośredni zapis stylu.
    if (this._inputRow) this._inputRow.classList.toggle('is-hidden', todoMode);
    if (this._todoPanelBar) this._todoPanelBar.classList.toggle('is-hidden', !todoMode);
    this._todoToggleBtn?.classList.toggle('active', todoMode);
}

/** Ręczne przełączenie widoku slotu (klik w chip `📋 done/total`, na telefonie w pasek listy). */
export function _toggleBottomBarMode(this: ChatViewLike) {
    this._bottomBarMode = this._bottomBarMode === 'todo' ? 'input' : 'todo';
    this._applyBottomBarMode();
    if (this._bottomBarMode === 'input' && !Platform.isPhone) this.input_area?.focus();
}

/** Wstawka ma być widoczna: gdy slot pokazuje listę `todo`, wraca pole. Wołać PRZED focusem. */
export function _showInputField(this: ChatViewLike) {
    if (this._bottomBarMode !== 'todo' || Platform.isPhone) return;
    this._bottomBarMode = 'input';
    this._applyBottomBarMode();
}

/**
 * Live-widok listy `todo` W SLOCIE inputu. Odhaczana lista (read-only dla usera — agent nią
 * steruje przez narzędzie `todo`), aktualizowana po każdym tool-callu przez reactor, nie przez
 * polling. Stan trzymany w `this._activeTodoState`.
 *
 * O tym, KTÓRY widok jest na wierzchu, decyduje pure `resolveBottomBarMode`: pojawienie się listy
 * przeskakuje na 'todo', jej zniknięcie wraca na 'input', a ręczny wybór usera w trakcie życia
 * listy jest respektowany (check/add nie wyrzuca go z pisania). Telefon ma zamiast tego pasek nad
 * polem: pojawia się zwinięty, a rozwija go i zwija stuknięcie.
 */
export function _renderTodoPanel(this: ChatViewLike) {
    const bar = this._todoPanelBar;
    if (!bar) return;
    const scrolled = bar.querySelector('.cs-todo-panel__list')?.scrollTop ?? 0;
    bar.empty();

    const model = buildTodoPanelModel(this._activeTodoState);
    // Niewysłany szkic blokuje AUTO-przeskok na listę (chowanie wiersza inputu wyglądałoby dla
    // usera jak skasowanie tego, co pisał). Ręczne przełączenie chipem działa bez zmian.
    const hasDraft = !!(this.input_area?.value || '').trim();
    this._bottomBarMode = resolveBottomBarMode(
        this._prevTodoModel,
        model,
        this._bottomBarMode || DEFAULT_BOTTOM_BAR_MODE,
        hasDraft || Platform.isPhone,
    );
    this._prevTodoModel = model;

    if (this._todoToggleBtn) {
        this._todoToggleBtn.classList.toggle('is-hidden', !model.visible);
        this._todoToggleBtn.textContent = `📋 ${model.done}/${model.total}`;
        this._refitComposer();
    }

    // Widoczność samego paska todo należy do trybu (model niewidoczny ⇒ resolver wymusza 'input').
    if (!model.visible) {
        this._applyBottomBarMode();
        return;
    }

    const panel = bar.createDiv({ cls: 'cs-todo-panel' });

    const header = Platform.isPhone ? panel.createEl('button', { cls: 'cs-todo-panel__header', attr: { type: 'button' } })
        : panel.createDiv({ cls: 'cs-todo-panel__header' });
    if (Platform.isPhone) setSvg(header.createSpan({ cls: 'cs-todo-panel__icon' }), UiIcons.clipboard(17));
    else header.createSpan({ cls: 'cs-todo-panel__icon', text: model.allDone ? '✅' : '📝' });
    header.createSpan({
        cls: 'cs-todo-panel__title',
        text: model.title || t('chat.todo.panel_title'),
    });
    header.createSpan({ cls: 'cs-todo-panel__count', text: `${model.done}/${model.total}` });
    if (Platform.isPhone) {
        setSvg(header.createSpan({ cls: 'cs-todo-panel__chevron', attr: { 'aria-hidden': 'true' } }), CHEVRON_ICON);
        header.addEventListener('click', () => this._toggleBottomBarMode());
    }

    const list = panel.createDiv({ cls: 'cs-todo-panel__list' });
    for (const item of model.items) {
        const row = list.createDiv({ cls: 'cs-todo-panel__item' + (item.checked ? ' is-done' : '') });
        row.createSpan({ cls: 'cs-todo-panel__check', text: item.checked ? '✓' : '○' });
        row.createSpan({ cls: 'cs-todo-panel__text', text: item.text });
    }
    this._applyBottomBarMode();
    if (Platform.isPhone) list.scrollTop = scrolled;
}

/** Zwinięty pasek otwiera się w górę; rozwinięty odwraca strzałkę w CSS. */
const CHEVRON_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>';

// ── Pasek biegów subów (pod zakładkami czatu) ───────────────────────

/**
 * Przerysuj pasek biegów dla AKTYWNEJ zakładki.
 *
 * ⚠️ Stan rozwinięcia żyje na `this._subStripExpandedId`, a NIE w DOM — pasek przerysowuje
 * się na każdym kroku suba (debounce 250 ms), więc szczegół trzymany w klasie CSS znikałby
 * userowi co kilka sekund (ta sama mina, która w sidebarze zjadała wpisywaną wiadomość).
 * Rozwinięcie biegu, którego już nie ma na liście, gasimy — inaczej zostałoby na zawsze.
 */
export function _renderSubTaskStrip(this: ChatViewLike) {
    const host = this._subStripContainer;
    if (!host) return;
    const tab = this.chatTabs?.find((x: ChatTab) => x.isActive) || this.chatTabs?.[0];
    const count = renderSubTaskStrip(host, {
        plugin: this.plugin,
        tabKey: _tabKey(tab),
        agentName: tab?.agentName || this.plugin?.agentManager?.getActiveAgent?.()?.name || '',
        // Ta sama krynica, z której adres zwrotny delegacji bierze origin.sessionPath przy
        // zleceniu — dzięki temu porównanie „ta sama sesja?" jest symetryczne (inaczej chipy
        // przeżywałyby archiwizację).
        sessionPath: conversationMemory<AgentMemory>(this)?.activeSessionPath || '',
        sessionEpoch: tab?.sessionEpoch || '',
        expandedId: this._subStripExpandedId || null,
        onToggle: (id: string | null) => {
            this._subStripExpandedId = id;
            this._renderSubTaskStrip();
        },
    });
    if (count === 0) this._subStripExpandedId = null;
}

/**
 * Żywe odświeżanie paska: sub melduje krok co chwilę, więc zbieramy zdarzenia rejestru
 * w 250 ms okno. Świadomie NIE dotykamy pola tekstowego ani jego focusa — pasek jest
 * osobnym kontenerem nad wiadomościami, przerysowanie nie rusza inputu.
 */
export function _wireSubTaskStrip(this: ChatViewLike) {
    const events = this.plugin?.subTaskRegistry?.events;
    if (!events?.on || this._subStripUnsubs?.length) return;
    this._subStripUnsubs = [];
    const onChange = () => {
        if (this._subStripTimer) window.clearTimeout(this._subStripTimer);
        this._subStripTimer = window.setTimeout(() => {
            this._subStripTimer = null;
            this._renderSubTaskStrip();
        }, 250);
    };
    for (const event of ['task:created', 'task:step', 'task:partial', 'task:finished', 'thread:created', 'thread:idle', 'thread:closed']) {
        const off = events.on(event, onChange);
        if (typeof off === 'function') this._subStripUnsubs.push(off);
    }
    const offUsage = events.on('task:finished', task => countRunForOwner(this, task as SubTask));
    if (typeof offUsage === 'function') this._subStripUnsubs.push(offUsage);
}

/** Odpięcie subskrypcji + timera (zamknięty czat nie ma czego przerysowywać). */
export function _unwireSubTaskStrip(this: ChatViewLike) {
    for (const off of this._subStripUnsubs || []) {
        try { off(); } catch { /* sprzątanie nie ma prawa wywalić zamykania widoku */ }
    }
    this._subStripUnsubs = [];
    if (this._subStripTimer) {
        window.clearTimeout(this._subStripTimer);
        this._subStripTimer = null;
    }
}

/** Przypnij artefakt do rozmowy i pokaż jego notatkę. Do modelu nic nie idzie: stan wysyła guzik na chipie. */
export async function _openArtifact(this: ChatViewLike, id: string): Promise<void> {
    // TS-boundary: patrz `summonAgentForArtifact` wyżej - luka core `AppLike` vs `App`.
    const res = await activateArtifactInChat(this.plugin as unknown as SummonPlugin, { id });
    if (!res.ok || !res.path) return;
    const file = this.app.vault.getAbstractFileByPath(res.path);
    if (!(file instanceof TFile)) return;
    try {
        // Notatka już otwarta (także w karcie jeszcze niewczytanej) = ta sama karta.
        const { workspace } = this.app;
        const open = workspace.getLeavesOfType('markdown').find(leaf => leaf.getViewState().state?.file === file.path);
        if (open) {
            await workspace.revealLeaf(open);
            workspace.setActiveLeaf(open, { focus: true });
        } else await workspace.getLeaf('tab').openFile(file);
    } catch (e) {
        log.warn('Chat', `Open artifact note failed: ${(e as Error)?.message || String(e)}`);
    }
}

export function _unpinArtifact(this: ChatViewLike) {
    this.currentArtifactId = null;
    this._renderArtifactChip();
}

interface SkillForm { skill: ChatSkillConfig; form: HTMLElement }

/**
 * Formularze pytań skilla razem z wpisanymi odpowiedziami, osobno dla każdej rozmowy i tylko w pamięci.
 * `open` user ma na wierzchu: inne okienko i inna zakładka tylko go na chwilę zasłaniają. Zamknięty przez Esc, Wstecz
 * albo uchwyt sam już nie wraca, ale czeka w `kept`, aż user znów wybierze ten skill.
 */
const skillForms = new WeakMap<object, { open: SkillForm | null; kept: Map<string, SkillForm> }>();

/**
 * Pytania skilla przed użyciem, w okienku przy plusie. Po „Użyj" jego treść z odpowiedziami dochodzi do pola.
 */
export function _showSkillPreQuestions(this: ChatViewLike, skill: ChatSkillConfig) {
    this._popover?.close('done');
    const forms = skillForms.get(this.rollingWindow) ?? { open: null, kept: new Map<string, SkillForm>() };
    skillForms.set(this.rollingWindow, forms);
    let entry = forms.kept.get(skill.name);
    // Skill zmieniony w ustawieniach pyta już o co innego.
    if (!entry || skillContent(entry.skill) !== skillContent(skill)) {
        entry = { skill, form: createDiv({ cls: 'pkm-skill-pq' }) };
        forms.kept.set(skill.name, entry);
        buildSkillForm(this, entry.form, skill, used => {
            forms.kept.delete(skill.name);
            forms.open = null;
            this._popover?.close(used ? 'done' : 'dismiss');
        });
    }
    forms.open = entry;
    showSkillForm(this, true);
}

function skillContent(skill: ChatSkillConfig): string {
    return JSON.stringify([skill.prompt, skill.preQuestions]);
}

/** Nic nie zasłania pola: wraca otwarty formularz skilla tej rozmowy, jeśli jakiś jest. */
export function _popoverClosed(this: ChatViewLike) {
    showSkillForm(this, false);
}

export function _fieldPopupOpen(this: ChatViewLike): boolean {
    return !!this._triggerPopup?.isOpen() || !!this.mentionAutocomplete?.isOpen;
}

function showSkillForm(view: ChatViewLike, takesFocus: boolean): void {
    const forms = skillForms.get(view.rollingWindow), open = forms?.open;
    if (!forms || !open || view._popover || !view._composer || !isSessionViewAlive(view)) return;
    // Arkusz zakrywa całą aplikację, więc sam wraca tylko do czatu, który widać.
    if (Platform.isPhone && !takesFocus && !view.container.isShown()) return;
    togglePopover(view, {
        id: 'skill', label: open.skill.name, side: 'above', align: 'start', width: 300, anchor: () => view._composer?.plus ?? null,
        keepsInput: true, takesFocus,
        onClose: reason => { if (reason === 'dismiss') forms.open = null; },
        render: body => { body.appendChild(open.form); },
    });
}

function buildSkillForm(view: ChatViewLike, overlay: HTMLElement, skill: ChatSkillConfig, close: (used: boolean) => void): void {
    const title = createDiv();
    title.className = 'pkm-skill-pq-title';
    setSvgLabel(title, IconGenerator.generate(skill.name, skill.icon_category || 'arcane', { size: 16, color: 'currentColor' }), skill.name);
    overlay.appendChild(title);

    const inputs: Record<string, PreQuestionInput> = {};

    for (const pq of skill.preQuestions as ChatSkillPreQuestion[]) {
        const row = createDiv();
        row.className = 'pkm-skill-pq-row';

        const label = createEl('label');
        label.className = 'pkm-skill-pq-label';
        label.textContent = pq.question;
        row.appendChild(label);

        let inputEl: PreQuestionInput;
        const pqType = pq.type || 'text';

        if (pqType === 'select') {
            inputEl = createEl('select');
            inputEl.className = 'pkm-skill-pq-input';
            if (Array.isArray(pq.options)) {
                for (const opt of pq.options) {
                    const optEl = createEl('option');
                    if (typeof opt === 'object' && opt !== null) {
                        optEl.value = opt.value;
                        optEl.textContent = opt.label || opt.value;
                        if (opt.group) optEl.dataset.group = opt.group;
                    } else {
                        optEl.value = String(opt);
                        optEl.textContent = String(opt);
                    }
                    inputEl.appendChild(optEl);
                }
            }
            if (pq.default) inputEl.value = pq.default;
        } else if (pqType === 'textarea') {
            inputEl = createEl('textarea');
            inputEl.value = pq.default || '';
            inputEl.placeholder = pq.placeholder || pq.key;
            inputEl.rows = pq.rows || 3;
            inputEl.className = 'pkm-skill-pq-input pkm-skill-pq-input--textarea';
        } else {
            inputEl = createEl('input');
            inputEl.type = 'text';
            inputEl.value = pq.default || '';
            inputEl.placeholder = pq.placeholder || pq.key;
            inputEl.className = 'pkm-skill-pq-input';
        }

        row.appendChild(inputEl);
        inputs[pq.key] = inputEl;

        // Store metadata for depends_on wiring
        if (pq.depends_on) {
            inputEl._dependsOn = pq.depends_on;
            inputEl._allOptions = Array.isArray(pq.options) ? [...pq.options] : [];
        }

        overlay.appendChild(row);
    }

    // Wire cascading: parent select change filters child options by group
    for (const el of Object.values(inputs)) {
        if (!el._dependsOn || !inputs[el._dependsOn]) continue;
        const parentEl = inputs[el._dependsOn];
        const childEl = el;
        const allOpts = el._allOptions as PreQuestionOption[];

        const filterOptions = () => {
            const parentVal = parentEl.value;
            childEl.empty();
            for (const opt of allOpts) {
                const group = (typeof opt === 'object' && opt !== null) ? opt.group : null;
                if (!group || group === parentVal) {
                    const optEl = createEl('option');
                    optEl.value = (typeof opt === 'object') ? opt.value : String(opt);
                    optEl.textContent = (typeof opt === 'object') ? (opt.label || opt.value) : String(opt);
                    childEl.appendChild(optEl);
                }
            }
        };

        parentEl.addEventListener('change', filterOptions);
        filterOptions(); // initial filter
    }

    const btnRow = createDiv();
    btnRow.className = 'pkm-skill-pq-btnrow';

    const cancelBtn = createEl('button');
    cancelBtn.textContent = t('chat.cancel');
    cancelBtn.className = 'pkm-skill-pq-btn';
    cancelBtn.addEventListener('click', () => close(false));
    btnRow.appendChild(cancelBtn);

    const useBtn = createEl('button');
    useBtn.textContent = t('chat.use');
    useBtn.className = 'mod-cta pkm-skill-pq-btn';
    useBtn.addEventListener('click', () => {
        // Collect values
        const values: Record<string, string> = {};
        for (const [key, inp] of Object.entries(inputs)) {
            values[key] = inp.value;
        }

        // Substitute variables in prompt
        const prompt = substituteVariables(skill.prompt || t('chat.use_skill', { name: skill.name }), values);

        close(true);
        view._showInputField();
        const draft = view.input_area.value;
        view.input_area.value = draft.trim() ? `${draft.trimEnd()}\n\n${prompt}` : prompt;
        view.input_area.focus();
        view.handleInputResize();
    });
    btnRow.appendChild(useBtn);

    overlay.appendChild(btnRow);
}

// ── Typing indicator ────────────────────────────────────────────────

export function showTypingIndicator(this: ChatViewLike, statusText?: string) {
    if (!statusText) statusText = t('chat.crystallizing');
    if (this.typingIndicator) {
        showWaiting(this, this.typingIndicator);
        this.updateTypingStatus(statusText);
        return;
    }

    const activeAgent = conversationAgent<Agent>(this);
    const agentColor = SkinManager.getAgentColor(activeAgent || 'default');

    this.typingIndicator = this.messages_container.createDiv({ cls: 'cs-typing' });

    const crystalEl = this.typingIndicator.createDiv({ cls: 'cs-typing__crystal' });
    setSvg(crystalEl, SkinManager.getCrystal(activeAgent || 'default', { size: 20, color: agentColor, glow: true }));

    // Trzy kropki pojawiające się po kolei (animacja CSS, zero timera JS - patrz
    // @keyframes csTypingDots w chat_view.css). Kryształ nad nimi nadal pulsuje bez zmian.
    const dotsEl = this.typingIndicator.createDiv({ cls: 'cs-typing__dots' });
    dotsEl.createSpan({ cls: 'cs-typing__dot' });
    dotsEl.createSpan({ cls: 'cs-typing__dot' });
    dotsEl.createSpan({ cls: 'cs-typing__dot' });

    this.typingStatusEl = this.typingIndicator.createSpan({ cls: 'cs-typing__text', text: statusText });
    showWaiting(this, this.typingIndicator);

    this.scrollToBottom();
}

export function updateTypingStatus(this: ChatViewLike, statusText: string) {
    if (this.typingStatusEl) {
        this.typingStatusEl.textContent = statusText;
    }
    this.scrollToBottom();
}

export function hideTypingIndicator(this: ChatViewLike) {
    if (this.typingIndicator) {
        this.typingIndicator.remove();
        this.typingIndicator = null;
        this.typingStatusEl = null;
    }
}

// ── Scrolling ───────────────────────────────────────────────────────

/**
 * @param smooth - płynne przewinięcie (jak dotąd)
 * @param opts - `drawConnectors: false` = TRYB „TYLKO PRZEWIŃ". Malowanie strumienia
 *   (`_paintStreamFrame`) korzysta z niego, bo rosnący tekst ostatniej wiadomości nie przesuwa
 *   ani kryształu, ani wierszy akcji — a `_drawConnectorLines` skanuje CAŁĄ listę wiadomości
 *   i przeplata odczyty `getBoundingClientRect` z wstawianiem węzłów.
 */
export function scrollToBottom(this: ChatViewLike, smooth = true, opts: { drawConnectors?: boolean } = {}) {
    const container = this.messages_container;
    if (!container) return;

    if (!smooth || shouldFollowAnswer(this)) {
        releaseUnlessBottom(this);
        const target = container.scrollHeight - container.clientHeight;
        // Z daleka skok: animacja przez całą rozmowę goniłaby rosnącą odpowiedź.
        if (smooth && target - container.scrollTop < Math.max(150, container.clientHeight)) {
            container.scrollTo({ top: target, behavior: 'smooth' });
        } else {
            container.scrollTop = target;
        }
    }

    if (opts.drawConnectors === false) return;
    // Redraw connector lines (position depends on layout) — skoalescowane do jednej klatki.
    this._scheduleConnectorRedraw();
}

/** Koniec odpowiedzi: pokaż jej początek, chyba że user przewinął w górę i czyta coś innego. */
export function scrollToFinalMessage(this: ChatViewLike) {
    const container = this.messages_container;
    if (!container || hasLeftAnswer(this)) return;
    releaseHistoryPlace(this);
    endFollowing(this);
    // Za ostatnią odpowiedzią bywa jeszcze linia łącząca kafelki; telefon zachowuje dotychczasową regułę.
    const lastMessage = Platform.isPhone ? container.querySelector('.cs-message--agent:last-of-type')
        : Array.from(container.querySelectorAll('.cs-message--agent')).at(-1);
    if (lastMessage) {
        lastMessage.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}

/** Zamykany widok przestaje pilnować miejsca w rozmowie. */
export function _releaseHistoryPlace(this: ChatViewLike) {
    releaseHistoryPlace(this);
}

// ── Welcome message ─────────────────────────────────────────────────

export function add_welcome_message(this: ChatViewLike) {
    const activeAgent = conversationAgent<Agent>(this);
    const agentName = activeAgent?.name || goneAgentName(this) || 'PKM Assistant';

    const welcome = this.messages_container.createDiv({ cls: 'pkm-welcome-container' });
    const welcomeAvatar = welcome.createDiv({ cls: 'pkm-welcome-avatar' });
    welcomeAvatar.appendChild(this._createCrystalAvatar(activeAgent, 48));
    welcome.createDiv({ cls: 'pkm-welcome-name', text: agentName });
    welcome.createDiv({
        cls: 'pkm-welcome-text',
        text: t('chat.welcome')
    });
    welcome.createDiv({
        cls: 'pkm-welcome-hint',
        text: t('chat.welcome_hint')
    });
}

// ── Input handling ──────────────────────────────────────────────────

export function handleInputResize(this: ChatViewLike) {
    if (!this.input_area) return;
    this._unsent?.note();
    const textarea = this.input_area;
    textarea.style.removeProperty('height'); // Reset to count scrollHeight correctly (falls back to CSS auto)
    const newHeight = Math.min(Math.max(textarea.scrollHeight, 40), 160);
    textarea.style.height = newHeight + 'px';
}

export function resetInputArea(this: ChatViewLike) {
    if (this.input_area) {
        this.input_area.value = '';
        this.input_area.style.removeProperty('height'); // Reset to min-height (CSS floor, .cs-input-textarea)
        this.historyIndex = -1;
    }
    // Po wyczyszczeniu: porzucona edycja oddaje polu szkic sprzed niej.
    cancelMessageEdit(this.rollingWindow);
    this._unsent?.note();
}

export function handle_input_keydown(this: ChatViewLike, e: KeyboardEvent) {
    // @ mention autocomplete takes priority when open
    if (this.mentionAutocomplete?.isOpen) {
        if (['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
            return; // MentionAutocomplete handles these via its own keydown listener
        }
    }

    // Mobile keeps the native newline; sending uses the button. Popups retain priority.
    if (e.key === 'Enter' && !e.shiftKey && !Platform.isMobile) {
        e.preventDefault();
        // Druga (i ostatnia) ścieżka z pola wpisywania — jawny znacznik człowieka.
        void this.send_message({ meta: HUMAN_MESSAGE_META });
        return;
    }

    // History navigation
    if (e.key === 'ArrowUp' && this.input_area.selectionStart === 0) {
        // Only if cursor at start (or generic if preferred, but user asked for specific condition)
        e.preventDefault();
        if (this.inputHistory.length > 0) {
            if (this.historyIndex < this.inputHistory.length - 1) {
                this.historyIndex++;
                this.input_area.value = this.inputHistory[this.inputHistory.length - 1 - this.historyIndex] || '';
                this.handleInputResize();
            }
        }
        return;
    }

    if (e.key === 'ArrowDown' && this.input_area.selectionEnd === this.input_area.value.length) {
        e.preventDefault();
        if (this.historyIndex > 0) {
            this.historyIndex--;
            this.input_area.value = this.inputHistory[this.inputHistory.length - 1 - this.historyIndex] || '';
        } else if (this.historyIndex !== -1) {
            this.historyIndex = -1;
            this.input_area.value = '';
            cancelMessageEdit(this.rollingWindow);
        }
        this.handleInputResize();
        return;
    }
}

export function handleGlobalKeydown(this: ChatViewLike, e: KeyboardEvent) {
    if (e.key !== 'Escape' || this._overlays?.ownsEscape(e)) return;
    cancelMessageEdit(this.rollingWindow);
    if (this.is_generating) {
        e.preventDefault();
        this.stop_generation();
    }
}

// ── Token counter & context ─────────────────────────────────────────

/** Odśwież liczby o kontekście i zużyciu. Leci po każdym zdarzeniu zużycia w turze. */
export function updateTokenCounter(this: ChatViewLike) {
    updateComposerContext(this);
}

/** Ta sama liczba, druga nazwa: wołają ją miejsca, które zmieniają samo zużycie. */
export function _updateTokenPanel(this: ChatViewLike) {
    this.updateTokenCounter();
}

// ── Inline trigger popup ───────────────────────────

export function _handleTriggerKeyDown(this: ChatViewLike, e: KeyboardEvent) {
    // If popup open, give it first chance to consume key
    if (this._triggerPopup?.isOpen()) {
        if (this._triggerPopup.handleKeyDown(e)) {
            e.preventDefault();
            // stopImmediatePropagation, NIE stopPropagation: ten sam element (`input_area`) ma
            // DRUGI nasłuch `keydown` (`handle_input_keydown`, wpięty niżej w `renderView`), który
            // na Enter woła `send_message`. `stopPropagation` zatrzymuje tylko bąbelkowanie do
            // przodków, NIE inne nasłuchy na TYM SAMYM elemencie - Enter wybierający pozycję w
            // popupie (np. slash-komendę) wysyłałby więc od razu wiadomość. Wzór:
            // `modules/ui-components/MentionAutocomplete.ts`, `_handleKeyDown` (komentarz przy
            // Enter/Tab).
            e.stopImmediatePropagation();
            return;
        }
    }
    // `@` nie otwiera tego popupu - obsługuje go wyłącznie MentionAutocomplete (notatki/foldery).
    if (e.key !== '/') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const value = this.input_area.value || '';
    const cursor = this.input_area.selectionStart ?? value.length;
    const charBefore = cursor > 0 ? value.charAt(cursor - 1) : '';
    // Only open at start of line/value, or after whitespace — avoids triggering in URLs / mid-word
    if (cursor !== 0 && !/\s/.test(charBefore)) return;
    const triggerPos = cursor; // pre-key cursor; after key is committed, `/` will be at this index
    scheduleTriggerPopupOpen(this, () => this._openTriggerPopup(triggerPos));
}

export function _handleTriggerInput(this: ChatViewLike, e?: Event) {
    if (Platform.isMobile && e) {
        const triggerPos = mobileTriggerPosition({
            isMobile: Platform.isMobile,
            popupOpen: this._triggerPopup?.isOpen() ?? false,
            openScheduled: this._triggerOpenTimer !== null,
            inputType: 'inputType' in e ? e.inputType : undefined,
            data: 'data' in e ? e.data : undefined,
            value: this.input_area.value,
            selectionStart: this.input_area.selectionStart,
            selectionEnd: this.input_area.selectionEnd,
        });
        if (triggerPos !== null) {
            // Input is already committed; keep the initial empty filter from open().
            this._openTriggerPopup(triggerPos);
            return;
        }
    }
    if (!this._triggerPopup?.isOpen()) return;
    const value = this.input_area.value || '';
    const cursor = this.input_area.selectionStart ?? value.length;
    if (this._triggerPos < 0 || this._triggerPos >= value.length) {
        this._closeTriggerPopup();
        return;
    }
    // Ten popup rozumie wyłącznie `/` - `@` na pozycji wyzwalacza (np. gdy user go tam wklei/wpisze)
    // zamyka go zamiast filtrować, bo `@` prowadzi do MentionAutocomplete, nie tutaj.
    const triggerChar = value.charAt(this._triggerPos);
    if (triggerChar !== '/') {
        this._closeTriggerPopup();
        return;
    }
    if (cursor <= this._triggerPos) {
        this._closeTriggerPopup();
        return;
    }
    const filter = value.slice(this._triggerPos + 1, cursor);
    // `/@` (user otworzył popup `/`, potem wpisał `@` jako pierwszy znak filtra): filtr zawiera
    // `@`, więc MentionAutocomplete (własny, niezależny nasłuch `input` na tym samym polu) ma
    // przejąć - bez tej bramki oba popupy stały otwarte naraz (TriggerPopup z pustą listą pod
    // pozycją, której nie umie filtrować, MentionAutocomplete normalnie nad nim). Whitespace w
    // filtrze zamyka z tego samego powodu co dotąd (koniec słowa po triggerze).
    if (/\s/.test(filter) || filter.includes('@')) {
        this._closeTriggerPopup();
        return;
    }
    this._triggerPopup.setFilter(filter);
}

export function _openTriggerPopup(this: ChatViewLike, triggerPos: number) {
    this._closeTriggerPopup();
    const agent = conversationAgent<Agent>(this);
    this._triggerPos = triggerPos;
    const slashList = (typeof this.slashCommands?.list === 'function' ? this.slashCommands.list() : [])
        .map((cmd: SlashCommand) => ({ name: cmd.name, description: cmd.description || '' }));
    this._triggerPopup = new TriggerPopup(this.plugin, agent, this.input_area, {
        slashCommands: slashList,
        onSelect: (item: TriggerItem, marker: string) => {
            const value = this.input_area.value || '';
            const cursor = this.input_area.selectionStart ?? value.length;
            const cutStart = Math.max(0, this._triggerPos);
            const cutEnd = Math.max(cutStart, Math.min(value.length, cursor));
            const before = value.slice(0, cutStart);
            const after = value.slice(cutEnd);

            if (item.type === 'slash') {
                // Slash command: replace trigger+filter with `/cmd ` text so user can press Enter to run.
                const replacement = marker || `${item.name} `;
                this.input_area.value = before + replacement + after;
                const caret = before.length + replacement.length;
                this.input_area.setSelectionRange(caret, caret);
                this._triggerPos = -1;
                this.handleInputResize?.();
                this.input_area.focus();
                return;
            }

            this.input_area.value = before + after;
            this.input_area.setSelectionRange(before.length, before.length);
            insertInlineTriggerMarker(this.input_area, item.type, item.name);
            this._triggerPos = -1;
            this.handleInputResize?.();
        }
    });
    this._triggerPopup.open(this.input_area);
}

export function _closeTriggerPopup(this: ChatViewLike) {
    closeTriggerPopup(this);
    this._triggerPos = -1;
}

export function _renderCacheSavingsBadge(this: ChatViewLike, container: HTMLElement | null, cacheMeta: Partial<CacheMetadata> | null | undefined) {
    if (!container || !cacheMeta?.cached_tokens) return;
    const cached = Number(cacheMeta.cached_tokens || 0).toLocaleString();
    const total = Number(cacheMeta.total_input_tokens || 0).toLocaleString();
    const badge = container.createSpan({ cls: 'cs-cache-savings-badge', text: '💾' });
    const tooltip = t('chat.token_viewer.cache_badge_tooltip', { cached, total });
    badge.setAttribute('aria-label', tooltip);
    badge.setAttribute('title', tooltip);
}
