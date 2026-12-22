import { Modal, type App } from 'obsidian';
import { t } from '../../core/i18n/index.js';
import { HANDOFF_MAX_CHARS } from '../memory/index.js';
import { noteDisplayName, sectionDisplayLabel } from './saveSessionSectionLabel.js';
import { naTerazLabel, normalizeNaTerazSection } from './naTerazUpdate.js';

type ModalState = 'loading' | 'proposals';
type SaveAction = 'archive' | 'archive_close' | 'archive_new' | 'cancel';

interface SessionNote {
    name?: string;
    section?: string;
    description?: string;
    content?: string;
    accepted?: boolean;
    /**
     * Pole obecne WYŁĄCZNIE dla
     * propozycji dołożonych z poczekalni `brain/pending_rescue/` (`SaveSessionWorkflow.
     * _proposePendingRescue`). `SaveSessionWorkflow.applyDecision` rozpoznaje po tym polu,
     * czy accept/reject ma iść przez `acceptPendingRescue`/`rejectPendingRescue`, czy zwykłą
     * ścieżkę tworzenia notatki. Przeżywa round-trip przez ten modal tylko dlatego, że
     * `setProposals`/`_resolveWith` operują na SPREADACH (`{...note, accepted: ...}`) - gdyby
     * ktoś kiedyś dopisał tu jawną rekonstrukcję pól (jak `_normalizeUpdate` niżej dla
     * `BrainUpdate`), a zapomniał o tych trzech polach, kandydat zgubiłby `pendingFilename`
     * po cichu: `applyDecision` potraktowałby go jak zwykłą notatkę (utworzyłby DRUGĄ kopię
     * przez `_createBrainNote`), a oryginał zostałby w poczekalni NA ZAWSZE (nic już go stamtąd
     * nie skasuje - dublowałby się przy KAŻDEJ kolejnej rundzie `/save session`). Trzymaj te
     * pola przy każdej zmianie sposobu, w jaki `SessionNote` jest budowany/kopiowany.
     */
    pendingFilename?: string;
    /** Opis BEZ prefiksu pochodzenia „[z kompresji okna, DATA]" — patrz pole niżej i pole wyżej. */
    pendingOriginalDescription?: string;
    /** Dokładnie ta wartość została wstawiona jako startowy `description` w tym modalu. */
    pendingPrefixedDescription?: string;
}

interface BrainUpdate {
    action: string;
    section: string;
    content: string;
    oldContent: string;
    why: string;
    accepted: boolean;
}

interface SaveSessionPayload {
    action: SaveAction;
    notes: SessionNote[];
    brainUpdates: BrainUpdate[];
    /** Przekazanie dla następnej rozmowy; `null` = odznaczone albo go nie było. */
    handoff?: string | null;
}

interface SaveSessionModalOptions {
    agentName?: string;
    messageCount?: number;
    state?: ModalState;
    llmDriven?: boolean;
    /** Model nie odpowiedział: pustej listy nie wolno pokazać jako „brak nowych notatek". */
    modelSilent?: boolean;
    notes?: SessionNote[];
    brainUpdates?: Array<Partial<BrainUpdate> | null>;
    handoff?: string;
}

/**
 * SaveSessionModal — Memory v3 review modal for `/save session`.
 *
 * State machine:
 *   1. 'loading' — opened immediately, shows spinner while the agent (LLM) analyzes the session.
 *      Caller (slash handler) calls `setProposals(...)` once the workflow returns proposals.
 *   2. 'proposals' — renders 4 columns (NEW NOTES, ADD, UPDATE, DELETE) with per-item Accept,
 *      plus the action buttons (Archiwizuj / Archiwizuj+zamknij / Anuluj). Po archiwizacji zakładka
 *      zawsze zaczyna czystą rozmowę, więc osobnego „i otwórz nową" nie ma.
 *
 * Resolve payload:
 *   { action, notes, brainUpdates, handoff }
 *   - notes: only the accepted ones, with possibly user-edited name/description/content
 *   - brainUpdates: legacy entries kept for old payloads; index mode ignores them
 *   - handoff: text for the next conversation, possibly edited; null when absent or unticked
 */
export class SaveSessionModal extends Modal {
    declare agentName: string;
    declare messageCount: number;
    declare state: ModalState;
    declare llmDriven: boolean;
    declare modelSilent: boolean;
    declare notes: SessionNote[];
    declare brainUpdates: BrainUpdate[];
    declare handoff: string;
    declare handoffAccepted: boolean;
    declare _resolve: ((payload: SaveSessionPayload) => void) | null;
    declare _loadingStartedAt: number | null;
    // `window.setInterval`/`window.setTimeout` (obsidianmd/prefer-window-timers)
    // zwracają `number` (typ DOM), nie `NodeJS.Timeout` - `ReturnType<typeof window.setInterval>`
    // sam się myli (typ `window` to `Window & typeof globalThis`, więc przecina się z globalnym
    // `setInterval` z @types/node), więc typy pól wpisane wprost jako `number`.
    declare _loadingTimer: number | null;
    declare _loadingTimerEl: HTMLDivElement | null;
    declare _loadingHintEl: HTMLDivElement | null;
    declare _loadingTextEl: HTMLDivElement | null;
    declare _loadingWaits: boolean;
    declare _loadingPulseTimer: number | null;
    declare _loadingError: string | null;
    declare _retryResolve: ((choice: 'retry' | 'skip') => void) | null;

    constructor(app: App, opts: SaveSessionModalOptions = {}) {
        super(app);
        this.agentName = opts.agentName || 'Agent';
        this.messageCount = opts.messageCount || 0;
        this.state = opts.state === 'loading' ? 'loading' : 'proposals';
        this.llmDriven = Boolean(opts.llmDriven);
        this.modelSilent = Boolean(opts.modelSilent);

        this.notes = (opts.notes || []).map(note => ({ ...note, accepted: note.accepted !== false }));
        this.brainUpdates = (opts.brainUpdates || []).map(u => this._normalizeUpdate(u));
        this.handoff = opts.handoff || '';
        this.handoffAccepted = true;

        this._resolve = null;

        // Faza loading nie jest ekranem „coś się dzieje, nie wiadomo co":
        // sekundnik na żywo, puls na chunkach modelu
        // i możliwość ponowienia, gdy strzał padnie albo zwiśnie.
        this._loadingStartedAt = null;
        this._loadingTimer = null;
        this._loadingTimerEl = null;
        this._loadingHintEl = null;
        this._loadingTextEl = null;
        this._loadingWaits = false;
        this._loadingPulseTimer = null;
        this._loadingError = null;
        this._retryResolve = null;
    }

    /**
     * Switch from 'loading' state to 'proposals' state. Re-renders the modal body.
     * Called by the slash handler after workflow.prepareProposals() resolves.
     */
    setProposals(payload: SaveSessionModalOptions = {}): void {
        this.agentName = payload.agentName || this.agentName;
        this.messageCount = payload.messageCount ?? this.messageCount;
        this.llmDriven = Boolean(payload.llmDriven);
        this.modelSilent = Boolean(payload.modelSilent);
        this.notes = (payload.notes || []).map(note => ({ ...note, accepted: note.accepted !== false }));
        this.brainUpdates = (payload.brainUpdates || []).map(u => this._normalizeUpdate(u));
        this.handoff = payload.handoff || '';
        this.handoffAccepted = true;
        this.state = 'proposals';
        this._stopLoadingTimer();
        if (this.contentEl) this._renderCurrentState();
    }

    // Pad LLM zatrzymuje flow w fazie loading zamiast jechać dalej z pustymi propozycjami:
    // `awaitRetry()` pokazuje przyczynę i guzik „Ponów".

    /**
     * Znak życia z modelu (chunk streamu). Zamienia podpowiedź na „Model pisze…" i mruga -
     * user widzi różnicę między „myśli" a „zdechł".
     */
    noteChunk(): void {
        if (this.state !== 'loading' || !this._loadingHintEl) return;
        this._loadingHintEl.textContent = t('modal.save_session.analyzing_writing');
        this._loadingHintEl.addClass('is-pulsing');
        if (this._loadingPulseTimer) window.clearTimeout(this._loadingPulseTimer);
        this._loadingPulseTimer = window.setTimeout(() => {
            this._loadingHintEl?.removeClass?.('is-pulsing');
        }, 400);
    }

    /** Model na tym urządzeniu robi jedną rzecz naraz: dopóki kończy inną odpowiedź, nic jeszcze nie analizuje. */
    noteWaiting(waiting: boolean): void {
        this._loadingWaits = waiting;
        if (this.state === 'loading') this._renderLoadingText();
    }

    _renderLoadingText(): void {
        if (this._loadingTextEl) this._loadingTextEl.textContent = t(this._loadingWaits ? 'modal.save_session.waiting' : 'modal.save_session.analyzing', { agent: this.agentName });
        if (this._loadingHintEl) this._loadingHintEl.textContent = t(this._loadingWaits ? 'modal.save_session.waiting_hint' : 'modal.save_session.analyzing_hint');
    }

    /**
     * Strzał padł (zwis / błąd modelu). Zostajemy w fazie loading, ale zamiast kręcącego
     * się w nieskończoność diamentu user dostaje przyczynę i guzik „Ponów analizę".
     *
     * @returns wybór usera: jeszcze raz albo dalej bez notatek modelu (anulowanie idzie normalną
     *   drogą przez `prompt()` → `{action:'cancel'}`).
     */
    awaitRetry(message: string): Promise<'retry' | 'skip'> {
        this._loadingError = message || '';
        this._stopLoadingTimer();
        if (this.contentEl) this._renderCurrentState();
        return new Promise(resolve => { this._retryResolve = resolve; });
    }

    prompt(): Promise<SaveSessionPayload> {
        return new Promise<SaveSessionPayload>(resolve => {
            this._resolve = resolve;
            this.open();
        });
    }

    onOpen() {
        const { contentEl, modalEl } = this;
        contentEl.empty();
        contentEl.addClass('cs-save-session-modal');
        contentEl.addClass('pkm-review');
        // `-wide` na oknie i klasa kontenera zastępują w CSS `:has(.cs-save-session-modal)` (src/styles.css, telefon).
        if (modalEl) modalEl.addClass('cs-save-session-modal-wide');
        this.containerEl.addClass('pkm-phone-dialog-container');
        this._renderCurrentState();
    }

    onClose() {
        this._stopLoadingTimer();
        if (!this._resolve) return;
        const resolve = this._resolve;
        this._resolve = null;
        resolve({ action: 'cancel', notes: this.notes, brainUpdates: this.brainUpdates });
    }

    // ── Internal rendering ──────────────────────────────────────────────

    _renderCurrentState(): void {
        const { contentEl } = this;
        contentEl.empty();

        contentEl.createEl('h2', { text: t('modal.save_session.title') });
        contentEl.createEl('p', {
            cls: 'setting-item-description',
            text: t('modal.save_session.info', { agent: this.agentName, count: this.messageCount })
        });

        if (this.state === 'loading') {
            this._renderLoading(contentEl);
        } else {
            this._renderProposals(contentEl);
        }
    }

    _renderLoading(parent: HTMLElement): void {
        const wrap = parent.createDiv({ cls: 'cs-save-session__loading' });
        wrap.createDiv({ cls: 'cs-breathing cs-save-session__spinner', text: '◆' });
        this._loadingTextEl = wrap.createDiv({ cls: 'cs-save-session__loading-text' });
        this._loadingHintEl = wrap.createDiv({ cls: 'cs-save-session__loading-hint' });
        this._renderLoadingText();

        if (this._loadingError) {
            this._loadingTimerEl = null; // stary sekundnik odszedł razem z poprzednim renderem
            wrap.createDiv({
                cls: 'cs-save-session__error',
                text: this._loadingError,
            });
        } else {
            // Sekundnik zamiast obietnicy - kaskada potrafi trwać minuty.
            this._loadingTimerEl = wrap.createDiv({ cls: 'cs-save-session__loading-timer' });
            this._startLoadingTimer();
        }

        const actions = parent.createDiv({ cls: 'cs-save-session__loading-actions' });
        if (this._loadingError) {
            const retry = actions.createEl('button', { text: t('modal.save_session.analyzing_retry') });
            retry.addClass('mod-cta');
            retry.addEventListener('click', () => this._leaveError('retry'));
            const skip = actions.createEl('button', { text: t('modal.save_session.skip_analysis') });
            skip.addEventListener('click', () => this._leaveError('skip'));
        }
        const cancel = actions.createEl('button', { text: t('generic.cancel') });
        cancel.addEventListener('click', () => this._resolveWith('cancel'));
    }

    _leaveError(choice: 'retry' | 'skip'): void {
        const resolve = this._retryResolve;
        this._retryResolve = null;
        this._loadingError = null;
        this._loadingStartedAt = null; // licznik startuje od zera przy ponowieniu
        this._renderCurrentState();
        resolve?.(choice);
    }

    _startLoadingTimer(): void {
        this._stopLoadingTimer();
        if (!this._loadingStartedAt) this._loadingStartedAt = Date.now();
        const tick = () => {
            if (!this._loadingTimerEl) return;
            const seconds = Math.max(0, Math.round((Date.now() - this._loadingStartedAt!) / 1000));
            this._loadingTimerEl.textContent = t('modal.save_session.analyzing_timer', { seconds });
        };
        tick();
        this._loadingTimer = window.setInterval(tick, 1000);
    }

    _stopLoadingTimer(): void {
        if (this._loadingTimer) window.clearInterval(this._loadingTimer);
        this._loadingTimer = null;
        if (this._loadingPulseTimer) window.clearTimeout(this._loadingPulseTimer);
        this._loadingPulseTimer = null;
    }

    _renderProposals(parent: HTMLElement): void {
        if (this.llmDriven) {
            const banner = parent.createDiv({ cls: 'cs-save-session__llm-banner pkm-review__banner' });
            banner.textContent = t('modal.save_session.llm_driven', { agent: this.agentName });
        } else if (this.modelSilent) {
            parent.createDiv({ cls: 'cs-save-session__error', text: t('modal.save_session.model_silent') });
        }

        this._renderNotesColumn(parent, this.notes);
        this._renderNaTerazColumn(parent, this.brainUpdates);
        this._renderHandoff(parent);

        const actions = parent.createDiv({ cls: 'cs-save-session__actions pkm-review__actions' });
        this._button(actions, t('modal.save_session.archive'), 'archive');
        this._button(actions, t('modal.save_session.archive_close'), 'archive_close');
        this._button(actions, t('generic.cancel'), 'cancel');
    }

    _renderNotesColumn(parent: HTMLElement, notes: SessionNote[]): void {
        const wrap = this._columnWrap(parent, '📒', t('modal.save_session.col_notes'), notes.length);
        if (notes.length === 0) {
            this._emptyState(wrap, t(this.modelSilent ? 'modal.save_session.no_notes_silent' : 'modal.save_session.no_notes'));
            return;
        }
        for (const note of notes) {
            const item = this._itemBox(wrap);
            this._itemHeader(item, noteDisplayName(note.name), sectionDisplayLabel(note.section), (checked) => {
                note.accepted = checked;
            }, note.accepted !== false);

            const desc = item.createEl('input', { type: 'text', value: note.description || '', cls: 'cs-save-session__note-field' });
            desc.placeholder = t('modal.save_session.note_description_placeholder');
            desc.addEventListener('input', () => { note.description = desc.value; });

            const body = item.createEl('textarea', { cls: 'cs-save-session__note-field' });
            body.value = note.content || '';
            body.rows = 4;
            body.addEventListener('input', () => { note.content = body.value; });
        }
    }

    /**
     * Render the proposed „Na teraz" short-term updates as an accept-able diff
     * (− removed / + added, editable), one item per section. Empty = a friendly no-op state.
     */
    _renderNaTerazColumn(parent: HTMLElement, updates: BrainUpdate[]): void {
        const wrap = this._columnWrap(parent, '🕒', t('modal.save_session.col_na_teraz'), updates.length);
        if (updates.length === 0) {
            this._emptyState(wrap, t(this.modelSilent ? 'modal.save_session.no_notes_silent' : 'modal.save_session.no_na_teraz'));
            return;
        }
        for (const update of updates) {
            const item = this._itemBox(wrap);
            const label = item.createEl('label', { cls: 'pkm-review__row' });
            const checkbox = label.createEl('input', { type: 'checkbox' });
            checkbox.checked = update.accepted !== false;
            checkbox.addEventListener('change', () => { update.accepted = checkbox.checked; });
            label.createSpan({ text: naTerazLabel(update.section), cls: 'cs-save-session__na-teraz-badge' });

            const diff = item.createDiv({ cls: 'cs-save-session__diff' });
            const action = String(update.action || 'ADD').toUpperCase();
            if ((action === 'DELETE' || action === 'UPDATE') && update.oldContent) {
                diff.createDiv({ text: `− ${update.oldContent}`, cls: 'cs-save-session__diff-del' });
            }
            if (action === 'ADD' || action === 'UPDATE') {
                const row = diff.createDiv({ cls: 'cs-save-session__diff-row' });
                row.createSpan({ text: '+', cls: 'cs-save-session__diff-plus' });
                const input = row.createEl('input', { type: 'text', value: update.content || '', cls: 'cs-save-session__diff-input' });
                input.addEventListener('input', () => { update.content = input.value; });
            }
        }
    }

    /**
     * Co zostało otwarte, dla następnej rozmowy. Bez przekazania nie ma sekcji: "nic otwartego"
     * byłoby zgadywaniem, gdy propozycje przyszły bez tego pola (własny prompt usera, brak modelu).
     */
    _renderHandoff(parent: HTMLElement): void {
        if (!this.handoff) return;
        const wrap = parent.createDiv({ cls: 'cs-save-session__col pkm-review__group' });
        const header = wrap.createDiv({ cls: 'pkm-review__group-header' });
        header.createSpan({ text: '➡️' });
        header.createSpan({ text: t('modal.save_session.col_handoff') });
        const item = this._itemBox(wrap);
        this._itemHeader(item, t('modal.save_session.handoff_accept'), '', checked => { this.handoffAccepted = checked; }, true);
        const body = item.createEl('textarea', { cls: 'cs-save-session__note-field' });
        body.value = this.handoff;
        body.rows = 4;
        body.maxLength = HANDOFF_MAX_CHARS;
        body.addEventListener('input', () => { this.handoff = body.value; });
    }

    _columnWrap(parent: HTMLElement, icon: string, label: string, count: number): HTMLDivElement {
        const wrap = parent.createDiv({ cls: 'cs-save-session__col pkm-review__group' });
        const header = wrap.createDiv({ cls: 'pkm-review__group-header' });
        header.createSpan({ text: icon });
        header.createSpan({ text: label });
        header.createSpan({ text: `(${count})`, cls: 'pkm-review__counter' });
        return wrap;
    }

    _itemBox(parent: HTMLElement): HTMLDivElement {
        return parent.createDiv({ cls: 'pkm-review__item' });
    }

    _itemHeader(
        parent: HTMLElement,
        name: string,
        sectionLabel: string,
        onCheckedChange: (checked: boolean) => void,
        initialChecked: boolean,
    ): HTMLLabelElement {
        const label = parent.createEl('label', { cls: 'pkm-review__item-header' });
        const checkbox = label.createEl('input', { type: 'checkbox' });
        checkbox.checked = initialChecked !== false;
        label.createSpan({ text: name });
        if (sectionLabel) {
            label.createSpan({ text: `→ ${sectionLabel}`, cls: 'cs-save-session__section-badge' });
        }
        checkbox.addEventListener('change', () => onCheckedChange(checkbox.checked));
        return label;
    }

    _emptyState(parent: HTMLElement, message: string): void {
        parent.createDiv({ text: message, cls: 'pkm-review__empty' });
    }

    _button(parent: HTMLElement, label: string, action: SaveAction): HTMLButtonElement {
        const button = parent.createEl('button', { text: label });
        if (action === 'archive') button.addClass('mod-cta');
        button.addEventListener('click', () => this._resolveWith(action));
        return button;
    }

    _resolveWith(action: SaveAction): void {
        if (!this._resolve) return;
        const resolve = this._resolve;
        this._resolve = null;
        resolve({
            action,
            notes: this.notes,
            brainUpdates: this.brainUpdates,
            handoff: this.handoffAccepted && this.handoff.trim() ? this.handoff : null
        });
        this.close();
    }

    _normalizeUpdate(u: Partial<BrainUpdate> | null): BrainUpdate {
        const action = String(u?.action || 'ADD').toUpperCase();
        return {
            action,
            // Kanoniczny klucz API ('user'/'environment'), nie nagłówek pliku brain.md - patrz
            // gotcha „Na teraz" w modules/chat/CLAUDE.md. Brak/nieznana sekcja -> 'user', tak
            // samo jak naTerazLabel() pokazuje userowi PRZED zatwierdzeniem.
            section: normalizeNaTerazSection(u?.section),
            content: u?.content || '',
            oldContent: u?.oldContent || '',
            why: u?.why || '',
            accepted: u?.accepted !== false
        };
    }
}
