/**
 * Okno logowania do ChatGPT. Na komputerze czeka na powrót z przeglądarki, na telefonie prowadzi przez
 * wklejenie adresu. Rysuje wyłącznie stan sesji (`session.view()`), sam o logowaniu nic nie wie.
 *
 * Zamknięcie krzyżykiem albo kliknięciem obok nie przerywa logowania: pierwsze kliknięcie po powrocie z przeglądarki
 * często trafia właśnie obok okna. Przerywa tylko "Anuluj"; niedokończone logowanie widać na karcie w Ustawieniach.
 */
import { Modal, Notice, Platform } from 'obsidian';
import type { App } from 'obsidian';
import { docOf, hostWindow } from '../../../core/index.js';
import { t } from '../../../core/i18n/index.js';
import { log } from '../../../core/utils/Logger.js';
import { parsePastedAddress } from '../../models/index.js';
import type { AccountView, ChatGptAccount, SignInFailure } from '../../models/index.js';

const FAILURE_TEXT: Record<SignInFailure, string> = {
    expired: 'chatgpt.failure.expired',
    wrong_address: 'chatgpt.failure.wrong_address',
    wrong_state: 'chatgpt.failure.wrong_state',
    denied: 'chatgpt.failure.denied',
    refused: 'chatgpt.failure.refused',
    registration: 'chatgpt.failure.refused',
    network: 'chatgpt.failure.network',
    code_rejected: 'chatgpt.failure.expired',
    identity: 'chatgpt.failure.identity',
    other_account: 'chatgpt.failure.other_account',
    storage: 'chatgpt.failure.storage',
};

/** Co zrobić po braku sieci zależy od guzików w zasięgu: karta, powrót przez nasłuch, wklejony albo pusty adres. */
export type FailurePlace = 'card' | 'reload' | 'pasted' | 'empty';

export function signInFailureText({ failure, attempt }: AccountView, place: FailurePlace): string | null {
    if (!failure) return null;
    // Brak sieci przed wymianą kodu nie zużywa próby, więc nie każemy zaczynać od nowa.
    return t(failure === 'network' && attempt ? `chatgpt.failure.network_${place}` : FAILURE_TEXT[failure]);
}

/** Akcja konta bez czekania; o porażce mówi dymek, bo okno mogło się już zamknąć. */
export function runAccountAction(action: () => Promise<unknown>): void {
    action().catch((error: unknown) => {
        log.warn('ChatGPT', 'Account action failed', error);
        new Notice(t('chatgpt.failure.storage'));
    });
}

/**
 * Okno z jedną wiadomością. Na telefonie nagłówek Obsidiana ma jedną linię i krzyżyk leży na dłuższym tytule,
 * więc tytuł wchodzi do treści, a okno zamyka guzik albo systemowy Wstecz.
 */
function asMessage(modal: Modal, title: string): void {
    modal.titleEl.setText(title);
    if (!Platform.isPhone) return;
    modal.modalEl.addClass('pkm-chatgpt-dialog--message');
    modal.contentEl.createDiv({ cls: 'pkm-chatgpt-dialog__heading', text: title, attr: { role: 'heading', 'aria-level': '2' } });
}

export class ChatGptSignInModal extends Modal {
    private readonly account: ChatGptAccount;
    private otherAccount: boolean;
    private stop: (() => void) | null = null;
    /** Logowanie sprzed otwarcia okna. Konto może wyglądać na działające od początku, a serwer je odrzuca. */
    private signInBefore: string | null = null;
    /** Próba z tego okna, która jeszcze się zaczyna, więc sesja jej nie pokazuje. */
    private starting: Promise<void> | null = null;
    private pasted = '';
    /** Błąd widoczny już po samym wklejonym tekście. */
    private pasteError: string | null = null;
    private manual = false;
    /** Logowanie z tego okna skończyło się bez zgody na plan. */
    private planRefused = false;
    private wasBusy = false;

    constructor(app: App, account: ChatGptAccount, options: { otherAccount?: boolean } = {}) {
        super(app);
        this.account = account;
        this.otherAccount = options.otherAccount === true;
    }

    onOpen(): void {
        this.modalEl.addClass('pkm-chatgpt-dialog');
        this.containerEl.addClass('pkm-phone-dialog-container');
        this.titleEl.setText(t('chatgpt.sign_in.title'));
        const { attempt, busy, otherAccount } = this.account.session.view();
        // Próba na inne konto, dokończana z karty, ma nią pozostać także po ponownym otwarciu przeglądarki.
        this.otherAccount ||= otherAccount;
        this.wasBusy = busy;
        this.signInBefore = this.account.signInId();
        const stops = [this.account.onChange(() => this.follow()), this.account.onDispose(() => this.close())];
        this.stop = () => { for (const stop of stops) stop(); };
        // `busy` = poprzednie logowanie właśnie się kończy; nowe by je przerwało.
        if (!this.pastes() && !attempt && !busy) this.start();
        this.draw();
    }

    onClose(): void {
        this.stop?.();
        this.stop = null;
        this.contentEl.empty();
    }

    private follow(): void {
        const signedIn = this.account.signInId() !== this.signInBefore;
        if (signedIn && this.account.state() === 'available') { this.close(); return; }
        const { busy, attempt, failure, status } = this.account.session.view();
        if (this.wasBusy && !busy && !attempt && !failure && signedIn && status.kind === 'signed_in') this.planRefused = true;
        this.wasBusy = busy;
        this.draw();
    }

    private pastes(): boolean {
        return this.account.needsPastedAddress || this.account.session.view().attempt === 'paste';
    }

    private failurePlace(): FailurePlace {
        return this.pasted.trim() ? 'pasted' : this.pastes() ? 'empty' : 'reload';
    }

    private start(): void {
        // Adres z poprzedniej próby skleiłby się z nowym.
        this.pasted = '';
        this.pasteError = null;
        this.planRefused = false;
        const starting = this.account.session.startSignIn({ otherAccount: this.otherAccount });
        this.starting = starting;
        runAccountAction(() => starting.finally(() => {
            if (this.starting !== starting) return;
            this.starting = null;
            if (this.stop) this.draw();
        }));
    }

    private cancel(): void {
        this.account.session.cancelSignIn();
        this.close();
    }

    private submit(): void {
        const query = parsePastedAddress(this.pasted);
        const wholeEnough = query.has('error') || query.has('code') === query.has('state');
        this.pasteError = !this.pasted.trim() ? 'chatgpt.failure.empty_address' : wholeEnough ? null : 'chatgpt.failure.cut_address';
        if (this.pasteError) { this.draw(); return; }
        runAccountAction(() => this.account.session.submitAddress(this.pasted));
    }

    private draw(): void {
        const { contentEl } = this;
        const doc = docOf(contentEl);
        const typing = doc.activeElement?.classList.contains('pkm-chatgpt-dialog__address') && contentEl.contains(doc.activeElement);
        contentEl.empty();
        this.titleEl.setText(t('chatgpt.sign_in.title'));
        this.modalEl.classList.toggle('pkm-chatgpt-dialog--message', false);
        this.modalEl.classList.toggle('pkm-chatgpt-dialog--steps', this.pastes() && !this.planRefused);
        if (this.planRefused) this.drawPlanRefused();
        else if (this.pastes()) this.drawSteps();
        else this.drawWaiting();
        if (typing) contentEl.querySelector<HTMLElement>('.pkm-chatgpt-dialog__address')?.focus();
    }

    /** Komputer: powrót z przeglądarki odbiera wtyczka. */
    private drawWaiting(): void {
        const { contentEl } = this;
        const view = this.account.session.view();
        const failure = signInFailureText(view, this.failurePlace());
        // Bez błędu też: próbę można anulować gdzie indziej, np. na karcie w Ustawieniach.
        if (!view.attempt && !view.busy && !this.starting) {
            if (failure) contentEl.createDiv({ cls: 'pkm-chatgpt-error', text: failure, attr: { role: 'alert' } });
            const row = contentEl.createDiv({ cls: 'pkm-chatgpt-buttons' });
            this.button(row, t('generic.cancel'), () => this.close());
            continueButton(row, () => this.start());
            return;
        }
        contentEl.createEl('p', { text: t('chatgpt.sign_in.finish_in_browser') });
        this.drawProgress(view.busy ? 'chatgpt.busy' : 'chatgpt.sign_in.waiting');
        const cancel = this.button(contentEl, t('generic.cancel'), () => this.cancel());
        cancel.addClass('pkm-chatgpt-button--wide');
        if (view.busy) return;
        if (this.manual || failure) {
            contentEl.createEl('p', { cls: 'pkm-chatgpt-dialog__manual', text: t('chatgpt.sign_in.manual') });
            this.drawAddress(failure);
        } else {
            this.button(contentEl, t('chatgpt.sign_in.did_not_return'), () => { this.manual = true; this.draw(); }).addClass('pkm-chatgpt-text-button');
        }
    }

    /** Telefon: przeglądarka kończy na stronie, której nie umie otworzyć, a jej adres wraca tutaj ze schowka. */
    private drawSteps(): void {
        const view = this.account.session.view();
        const first = this.step(1, t('chatgpt.sign_in.step1'), t('chatgpt.sign_in.step1_desc'));
        const open = this.button(first, t('chatgpt.sign_in.open'), () => this.start());
        open.addClass('mod-cta', 'pkm-chatgpt-button--wide');
        open.disabled = view.busy;
        const second = this.step(2, t('chatgpt.sign_in.step2'), t('chatgpt.sign_in.step2_desc'));
        this.drawAddress(signInFailureText(view, this.failurePlace()), second);
        if (view.busy) this.drawProgress('chatgpt.busy', second);
    }

    private step(number: number, title: string, desc: string): HTMLElement {
        const box = this.contentEl.createDiv({ cls: 'pkm-chatgpt-step' });
        const head = box.createDiv({ cls: 'pkm-chatgpt-step__title' });
        head.createSpan({ cls: 'pkm-chatgpt-step__number', text: String(number) });
        head.createSpan({ text: title });
        box.createEl('p', { text: desc });
        return box;
    }

    private drawProgress(key: string, parent: HTMLElement = this.contentEl): void {
        const box = parent.createDiv({ cls: 'pkm-chatgpt-progress', attr: { role: 'status' } });
        box.createSpan({ cls: 'pkm-chatgpt-progress__spinner', attr: { 'aria-hidden': 'true' } });
        box.createSpan({ text: t(key) });
    }

    private drawAddress(failure: string | null, parent: HTMLElement = this.contentEl): void {
        const { busy } = this.account.session.view();
        const problem = this.pasteError ? t(this.pasteError) : failure;
        const field = parent.createEl('input', {
            cls: `pkm-chatgpt-dialog__address${problem ? ' is-wrong' : ''}`,
            attr: { type: 'text', placeholder: t('chatgpt.sign_in.address_placeholder'), 'aria-label': t('chatgpt.sign_in.address_label'), autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' },
        });
        field.value = this.pasted;
        field.addEventListener('input', () => { this.pasted = field.value; });
        field.addEventListener('keydown', event => { if (event.key === 'Enter' && !busy) this.submit(); });
        if (problem) parent.createDiv({ cls: 'pkm-chatgpt-error', text: problem, attr: { role: 'alert' } });
        const row = parent.createDiv({ cls: 'pkm-chatgpt-buttons' });
        this.button(row, t('chatgpt.sign_in.paste'), () => { void this.pasteFromClipboard(); });
        const done = this.button(row, t('chatgpt.sign_in.done'), () => this.submit());
        done.addClass('mod-cta');
        done.disabled = busy;
    }

    private async pasteFromClipboard(): Promise<void> {
        const text = await readClipboard();
        if (!this.stop) return;
        if (text.trim()) {
            this.pasted = text.trim();
            this.pasteError = null;
            this.draw();
            return;
        }
        // System nie dał dostępu albo schowek jest pusty: zostaje zwykłe wklejanie palcem.
        new Notice(t('chatgpt.sign_in.clipboard_empty'), 8000);
        this.contentEl.querySelector<HTMLElement>('.pkm-chatgpt-dialog__address')?.focus();
    }

    private drawPlanRefused(): void {
        asMessage(this, t('chatgpt.plan_refused.title'));
        const { status } = this.account.session.view();
        const email = status.kind === 'signed_in' && status.email || 'ChatGPT';
        this.contentEl.createEl('p', { text: t('chatgpt.plan_refused.text', { account: email }) });
        const column = this.contentEl.createDiv({ cls: 'pkm-chatgpt-column' });
        continueButton(column, () => {
            // Telefon wraca do kroków: przeglądarkę otwiera dopiero pierwszy z nich.
            if (this.pastes()) { this.planRefused = false; this.draw(); } else this.start();
        });
        this.button(column, t('chatgpt.plan_refused.keep_keys'), () => this.close());
    }

    private button(parent: HTMLElement, text: string, onClick: () => void): HTMLButtonElement {
        const button = parent.createEl('button', { text, attr: { type: 'button' } });
        button.addEventListener('click', onClick);
        return button;
    }
}

async function readClipboard(): Promise<string> {
    try { return await hostWindow.navigator.clipboard.readText(); } catch { return ''; }
}

/**
 * Przycisk logowania z nazwą wymaganą przez OpenAI. Znak ChatGPT z zatwierdzonych materiałów wszedłby tutaj,
 * przed napisem.
 */
export function continueButton(parent: HTMLElement, onClick: () => void): HTMLButtonElement {
    const button = parent.createEl('button', { cls: 'pkm-chatgpt-continue', text: t('chatgpt.continue'), attr: { type: 'button' } });
    button.addEventListener('click', onClick);
    return button;
}

/** Po pierwszym logowaniu na tym urządzeniu (`watchFirstSignIn`). */
export class ChatGptWelcomeModal extends Modal {
    private readonly manageUsage: () => void;

    constructor(app: App, manageUsage: () => void) {
        super(app);
        this.manageUsage = manageUsage;
    }

    onOpen(): void {
        this.modalEl.addClass('pkm-chatgpt-dialog', 'pkm-chatgpt-dialog--welcome');
        asMessage(this, t('chatgpt.welcome.title'));
        this.contentEl.createEl('p', { text: t('chatgpt.welcome.text') });
        const ok = this.contentEl.createEl('button', { cls: 'mod-cta pkm-chatgpt-button--wide', text: t('chatgpt.welcome.ok'), attr: { type: 'button' } });
        ok.addEventListener('click', () => this.close());
        const usage = this.contentEl.createEl('button', { cls: 'pkm-chatgpt-link', text: t('chatgpt.manage_usage'), attr: { type: 'button' } });
        usage.addEventListener('click', this.manageUsage);
        ok.focus();
    }

    onClose(): void { this.contentEl.empty(); }
}
