/**
 * Rząd pod polem: plus, model, zgody, a po prawej kółko kontekstu, mikrofon i Wyślij/Stop.
 * Komputer i tablet mają w nim jeszcze Oczko i chip listy zadań; na telefonie Oczko stoi w okienku plusa,
 * a lista zadań ma własny pasek nad polem (`_renderTodoPanel`).
 */
import { Platform } from 'obsidian';
import { UiIcons, setSvg } from '../../crystal-soul/index.js';
import { t } from '../../../core/i18n/index.js';
import { activeConsentAgent, autonomyIcon, canModifyVault, matchingPreset, permissionPresets } from './consentOptions.js';
import { consentPanel } from './consentPanel.js';
import { contextPanel } from './contextPanel.js';
import { contextUsage, formatTokens, getContextLevel } from './contextUsage.js';
import { insertPanel, isEyeOn, toggleEye } from './insertPanel.js';
import { isCompressing } from './manualCompression.js';
import { describeCurrentModel } from './modelChoice.js';
import { modelPanel } from './modelPanel.js';
import { syncPlanLine } from './planLine.js';
import { syncPendingModelChange } from './modelLabels.js';
import { togglePopover } from './popover.js';
import type { PopoverSpec } from './popover.js';
import type { ChatViewLike } from './chatViewShape.js';

export interface ComposerRefs {
    bar: HTMLElement;
    plus: HTMLButtonElement;
    model: HTMLButtonElement;
    /** `null` na telefonie. */
    eye: HTMLButtonElement | null;
    consent: HTMLButtonElement;
    ring: HTMLButtonElement;
    observer: ResizeObserver | null;
    /** Rozmowa, którą rząd ostatnio pokazał. */
    window: ChatViewLike['rollingWindow'] | null;
}

/** Kolejność ustępowania miejsca: napisy, procent, nazwa modelu z wielokropkiem, sama ikona modelu. */
const FIT_LEVELS = ['is-compact', 'is-tight', 'is-tiny', 'is-micro'] as const;
/** Telefon oddaje najpierw procent, a nazwy modelu nie oddaje nigdy. */
const PHONE_FIT_LEVELS = ['is-tight', 'is-compact', 'is-tiny'] as const;
/** Poniżej tej szerokości z nazwy modelu zostają dwie litery, więc czytelniejsza jest ikona. */
const MIN_MODEL_WIDTH = 56;

/** Skrócona nazwa na wąski panel: producent bywa już w pierwszym członie identyfikatora. */
export function compactModelName(name: string): string {
    return name.replace(/^claude-/, '').replace(/-\d{8}$/, '');
}

export function renderComposerBar(view: ChatViewLike, panel: HTMLElement): void {
    const bar = panel.createDiv({ cls: 'cs-composer' });
    const left = bar.createDiv({ cls: 'cs-composer__left' });
    const right = bar.createDiv({ cls: 'cs-composer__right' });
    const button = (parent: HTMLElement, cls: string, icon?: string) => {
        const el = parent.createEl('button', { cls: `cs-composer__btn ${cls}`, attr: { type: 'button' } });
        if (icon) setSvg(el, icon);
        return el;
    };
    /** `spec` powstaje przy każdym otwarciu, więc okienko zawsze zaczyna od pierwszej strony. */
    const opens = (el: HTMLElement, spec: () => Omit<PopoverSpec, 'anchor' | 'side'>) => {
        el.setAttribute('aria-haspopup', 'dialog');
        el.setAttribute('aria-expanded', 'false');
        el.addEventListener('click', () => { togglePopover(view, { ...spec(), side: 'above', anchor: () => el }); });
    };

    const plus = button(left, 'cs-composer__plus', UiIcons.plus(16));
    name(plus, t('chat.insert.title'));
    opens(plus, () => ({ id: 'insert', label: t('chat.insert.title'), align: 'start', width: 260, render: insertPanel(view) }));

    const model = button(left, 'cs-composer__model');
    model.addEventListener('click', () => { view._openModelChoice(); });
    model.setAttribute('aria-haspopup', 'dialog');
    model.setAttribute('aria-expanded', 'false');

    const eye = Platform.isPhone ? null : button(left, 'cs-composer__eye', UiIcons.eye(16));
    eye?.addEventListener('click', () => { toggleEye(view); });

    const consent = button(left, 'cs-composer__consent');
    opens(consent, () => ({ id: 'consent', label: t('chat.consent.title'), align: 'start', width: 300, render: consentPanel(view) }));

    view._todoToggleBtn = Platform.isPhone ? null : button(left, 'cs-composer__todo is-hidden');
    if (view._todoToggleBtn) {
        name(view._todoToggleBtn, t('chat.todo.toggle_title'));
        view._todoToggleBtn.addEventListener('click', () => view._toggleBottomBarMode());
    }

    const ring = button(right, 'cs-composer__ring');
    setSvg(ring, '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke-width="3"><circle class="cs-composer__ring-bg" cx="12" cy="12" r="9"/><circle class="cs-composer__ring-fg" cx="12" cy="12" r="9" pathLength="100" stroke-dasharray="0 100"/></svg>');
    ring.createSpan({ cls: 'cs-composer__percent' });
    opens(ring, () => ({ id: 'context', label: t('chat.context.title'), align: 'end', width: 280, render: contextPanel(view) }));

    view._micBtn = button(right, 'cs-composer__mic', UiIcons.microphone(16));
    name(view._micBtn, t('chat.voice_record'));
    view._micBtn.addEventListener('click', () => view._toggleRecording());

    view.send_button = button(right, 'cs-composer__send', UiIcons.send(16));
    name(view.send_button, t('chat.send'));
    view.stop_button = button(right, 'cs-composer__send cs-composer__stop hidden',
        '<svg viewBox="0 0 12 12" width="14" height="14"><rect x="2" y="2" width="8" height="8" rx="1" fill="currentColor"/></svg>');
    name(view.stop_button, t('chat.stop'));

    view._composer?.observer?.disconnect();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
        fitComposerBar(bar, model);
        // Węższy panel zwija też zakładki; bieżąca ma zostać na widoku.
        view._tabBarContainer?.querySelector('.cs-head__tab.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    observer?.observe(bar);
    view._composer = { bar, plus, model, eye, consent, ring, observer, window: null };
    view.toolbar = bar;
    refreshComposer(view);
}

/** Dymek i nazwa dla czytnika mówią to samo. */
function name(el: HTMLElement, text: string): void {
    el.setAttribute('aria-label', text);
    el.title = text;
}

/** `false` = brak guzika, przy którym okienko mogłoby stanąć. */
export function openModelPanel(view: ChatViewLike): boolean {
    const anchor = () => view._composer?.model ?? null;
    if (!anchor()) return false;
    togglePopover(view, { id: 'model', label: t('chat.model_panel.title'), side: 'above', align: 'start', width: 290, anchor, render: modelPanel(view) });
    return true;
}

/** Wszystko, co rząd pokazuje, z bieżącego stanu: agent, zakładka, ustawienia, model, zgody, kontekst. */
export function refreshComposer(view: ChatViewLike): void {
    const refs = view._composer;
    if (!refs) return;
    const settings = view.env?.settings?.pkmAssistant;
    refs.window = view.rollingWindow;
    refs.bar.parentElement?.style.setProperty('--cs-agent-color-rgb', view._getAgentRgb());

    const current = describeCurrentModel(view);
    syncPlanLine(view, current);
    const full = current?.shortName ?? t('chat.model_panel.missing');
    refs.model.empty();
    setSvg(refs.model.createSpan({ cls: 'cs-composer__model-icon', attr: { 'aria-hidden': 'true' } }), UiIcons.brain(16));
    refs.model.createSpan({ cls: 'cs-composer__model-full', text: full });
    refs.model.createSpan({ cls: 'cs-composer__model-short', text: compactModelName(full) });
    refs.model.createSpan({ cls: 'cs-composer__caret', text: '▾', attr: { 'aria-hidden': 'true' } });
    name(refs.model, t(current?.isDefault === false ? 'chat.model_choice.current' : 'chat.model_choice.current_default', { model: current?.fullName ?? full }));

    if (refs.eye) {
        const eyeOn = isEyeOn(view);
        refs.eye.classList.toggle('is-on', eyeOn);
        refs.eye.setAttribute('aria-pressed', String(eyeOn));
        name(refs.eye, t('chat.eye'));
    }

    const agent = activeConsentAgent(view);
    const mode = t(`chat.consent.mode.${view.currentAutonomy}`);
    const preset = agent && matchingPreset(agent);
    const allowed = preset ? permissionPresets(12).find(item => item.id === preset)!.label : t('chat.consent.custom');
    // Telefon nie ma obok ikony napisu z trybem, więc mówi o nim sama ikona.
    setSvg(refs.consent, agent && !canModifyVault(agent) ? UiIcons.lock(16) : Platform.isPhone ? autonomyIcon(view.currentAutonomy, 16) : UiIcons.shield(16));
    refs.consent.createSpan({ cls: 'cs-composer__label', text: mode });
    name(refs.consent, t('chat.consent.button', { mode, allowed }));

    const stt = settings?.stt?.platform;
    view._micBtn.classList.toggle('is-hidden', !stt || stt === 'disabled');

    updateComposerContext(view);
    syncPendingModelChange(view);
    if (view._popover) view._popover.refresh();
    else view._popoverClosed?.();
}

/** Samo kółko: leci po każdym zdarzeniu zużycia w turze, więc reszty rzędu nie rusza. */
export function updateComposerContext(view: ChatViewLike): void {
    const refs = view._composer;
    if (!refs) return;
    if (refs.window !== view.rollingWindow) {
        // Nowa, zarchiwizowana albo wczytana rozmowa ma własny model; okienko mówiło jeszcze o tamtej.
        view._popover?.close('done');
        refreshComposer(view);
        return;
    }
    const { percent, used, max } = contextUsage(view);
    refs.ring.dataset.level = getContextLevel(percent);
    refs.ring.querySelector('.cs-composer__ring-fg')?.setAttribute('stroke-dasharray', `${percent} ${100 - percent}`);
    const label = refs.ring.querySelector('.cs-composer__percent');
    if (label) label.textContent = `${percent}%`;
    refs.ring.classList.toggle('is-busy', isCompressing(view));
    name(refs.ring, t('chat.context.button', { percent, used: formatTokens(used), max: formatTokens(max) }));
    if (view._popover?.spec.id === 'context') view._popover.refresh();
    fitComposerBar(refs.bar, refs.model);
}

/** Po każdej zmianie treści rzędu, która nie idzie przez {@link refreshComposer}. */
export function refitComposer(view: Pick<ChatViewLike, '_composer'>): void {
    const refs = view._composer;
    if (refs) fitComposerBar(refs.bar, refs.model);
}

/**
 * O układzie decyduje szerokość panelu, nie okna: chowamy po jednym, aż lewa część się zmieści.
 * To tylko wybór, co schować. Prawej części z Wyślij i Stop pilnuje sam CSS.
 */
export function fitComposerBar(bar: HTMLElement, model: HTMLElement): void {
    const levels = Platform.isPhone ? PHONE_FIT_LEVELS : FIT_LEVELS;
    const left = model.parentElement;
    bar.classList.remove(...FIT_LEVELS);
    if (!left) return;
    for (const level of levels) {
        if (level === 'is-micro' ? model.offsetWidth >= MIN_MODEL_WIDTH : left.scrollWidth <= left.clientWidth) return;
        bar.classList.add(level);
    }
}
