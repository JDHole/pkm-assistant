/**
 * OpenSessionModal — user otwiera starą sesję, wybiera jedną z 3 opcji:
 *   - 'continue' — load pełną sesję
 *   - 'compress' — streszczenie zamiast pełnej treści (mniej tokenów)
 *   - 'fresh'    — nowa sesja z perspektywy agenta (brain + ostatnie 3 L1)
 *
 * Główny przycisk i fokus zależą od tego, czy streszczenie JUŻ JEST: gotowe (L1) → 'compress',
 * a gdy dopiero miałoby powstać i kosztować zapytanie do modelu → 'continue'.
 */
import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import { SkinManager, UiIcons, setSvgLabel } from '../crystal-soul/index.js';
import { SvgHelper } from '../crystal-soul/index.js';
import { t } from '../../core/i18n/index.js';

type OpenSessionChoice = 'continue' | 'compress' | 'fresh' | 'takeover' | 'cancel';
type OpenSessionOptions = { foreign?: boolean; summaryRequests?: number; agentName?: string; agentColor?: string; sessionTitle?: string; sessionDate?: string };

export class OpenSessionModal extends Modal {
    readonly foreign: boolean;
    /** Ile zapytań do modelu kosztuje zrobienie streszczenia teraz; 0 = gotowe już jest. */
    readonly summaryRequests: number;
    declare agentName: string;
    declare agentColor: string;
    declare sessionTitle: string;
    declare sessionDate: string;
    declare _resolve: ((choice: OpenSessionChoice) => void) | null;
    /**
     * @param {App} app
     * @param {Object} opts - { summaryRequests, agentName, agentColor, sessionTitle, sessionDate }
     */
    constructor(app: App, opts: OpenSessionOptions = {}) {
        super(app);
        this.foreign = opts.foreign === true;
        this.summaryRequests = opts.summaryRequests ?? 0;
        this.agentName = opts.agentName || '';
        this.agentColor = opts.agentColor || '';
        this.sessionTitle = opts.sessionTitle || '';
        this.sessionDate = opts.sessionDate || '';
        this._resolve = null;
    }

    /**
     * @returns {Promise<'continue'|'compress'|'fresh'|'cancel'>}
     */
    prompt() {
        return new Promise(resolve => {
            this._resolve = resolve;
            this.open();
        });
    }

    _resolveWith(choice: OpenSessionChoice) {
        if (!this._resolve) return;
        const r = this._resolve;
        this._resolve = null;
        r(choice);
        this.close();
    }

    onOpen() {
        const { contentEl, modalEl } = this;
        contentEl.empty();
        contentEl.addClass('cs-open-session-modal');
        if (this.foreign) contentEl.addClass('cs-takeover-session-modal');
        if (modalEl) {
            modalEl.addClass('cs-session-modal-narrow');
        }
        if (this.agentColor) {
            const target = modalEl || contentEl;
            target.style.setProperty('--cs-agent-color', this.agentColor);
        }

        const header = contentEl.createDiv({ cls: 'cs-open-session__header' });
        if (this.agentName) {
            const svg = SkinManager.getCrystal({ name: this.agentName, color: this.agentColor }, {
                size: 24, color: this.agentColor || 'var(--interactive-accent)', glow: true
            });
            const el = SvgHelper.toElement(svg);
            if (el) header.appendChild(el);
        }
        header.createSpan({
            text: t(this.foreign ? 'modal.takeover_session.title' : 'modal.open_session.title'),
            cls: 'cs-open-session__title'
        });

        const info = contentEl.createDiv({ cls: 'cs-open-session__info' });
        info.textContent = t('modal.open_session.info', {
            title: this.sessionTitle,
            date: this.sessionDate
        });

        if (this.foreign) {
            contentEl.createEl('p', { cls: 'cs-open-session__info', text: t('modal.takeover_session.description') });
            const actions = contentEl.createDiv({ cls: 'cs-open-session__actions' });
            const takeover = actions.createEl('button', { cls: 'cs-open-session__btn cs-open-session__btn--primary',
                text: t('modal.takeover_session.confirm') });
            takeover.addEventListener('click', () => this._resolveWith('takeover'));
            const cancelRow = contentEl.createDiv({ cls: 'cs-open-session__cancel-row' });
            const cancel = cancelRow.createEl('button', { cls: 'cs-open-session__btn cs-open-session__btn--cancel', text: t('generic.cancel') });
            cancel.addEventListener('click', () => this._resolveWith('cancel'));
            cancel.focus();
            return;
        }

        const actions = contentEl.createDiv({ cls: 'cs-open-session__actions' });

        const addChoice = (choice: OpenSessionChoice, icon: string, label: string, tooltip: string, primary = false) => {
            const button = actions.createEl('button', {
                cls: primary ? 'cs-open-session__btn cs-open-session__btn--primary' : 'cs-open-session__btn'
            });
            setSvgLabel(button, icon, label);
            button.title = tooltip;
            button.addEventListener('click', () => this._resolveWith(choice));
            return button;
        };
        const addContinue = (primary: boolean) => addChoice('continue', UiIcons.chat(14),
            t('modal.open_session.continue'), t('modal.open_session.continue_tooltip'), primary);

        let primaryBtn: HTMLButtonElement;
        if (this.summaryRequests === 0) {
            primaryBtn = addChoice('compress', UiIcons.brain(14),
                t('modal.open_session.compress'), t('modal.open_session.compress_tooltip'), true);
            addContinue(false);
        } else {
            primaryBtn = addContinue(true);
            addChoice('compress', UiIcons.brain(14), this.summaryRequests === 1
                ? t('modal.open_session.summarize_now')
                : t('modal.open_session.summarize_now_many', { count: this.summaryRequests }),
            t('modal.open_session.summarize_now_tooltip'));
        }
        addChoice('fresh', UiIcons.brain(14), t('modal.open_session.fresh'), t('modal.open_session.fresh_tooltip'));

        // Cancel
        const cancelRow = contentEl.createDiv({ cls: 'cs-open-session__cancel-row' });
        const cancelBtn = cancelRow.createEl('button', {
            cls: 'cs-open-session__btn cs-open-session__btn--cancel'
        });
        setSvgLabel(cancelBtn, UiIcons.cross(10), t('generic.cancel'));
        cancelBtn.addEventListener('click', () => this._resolveWith('cancel'));

        window.setTimeout(() => primaryBtn.focus(), 0);
    }

    onClose() {
        if (this._resolve) {
            const r = this._resolve;
            this._resolve = null;
            r('cancel');
        }
    }
}
