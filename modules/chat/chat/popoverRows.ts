/** Klocki, z których składają się okienka czatu (`popover.ts`, `sheet.ts`). */
import { setSvg, UiIcons } from '../../crystal-soul/index.js';

export interface PopoverRow {
    /** Stały identyfikator wiersza: po przerysowaniu fokus wraca na niego. */
    key: string;
    title: string;
    icon?: string;
    desc?: string;
    /** Napis po prawej: licznik, skrót. */
    hint?: string;
    /** Wiersz prowadzi do następnej listy w tym samym okienku. */
    opens?: boolean;
    current?: boolean;
    /** Wiersz widać, a powód stoi w `desc`, ale kliknięcie nic nie zmienia. */
    disabled?: boolean;
    tooltip?: string;
    onSelect?: () => void;
}

export function popoverRow(parent: HTMLElement, row: PopoverRow): HTMLButtonElement {
    const button = parent.createEl('button', {
        cls: `cs-pop__row${row.current ? ' is-current' : ''}`,
        attr: {
            type: 'button', 'data-key': row.key,
            ...(row.current ? { 'aria-current': 'true' } : {}),
            ...(row.disabled ? { 'aria-disabled': 'true' } : {}),
            ...(row.tooltip ? { title: row.tooltip } : {}),
        },
    });
    button.dataset.key = row.key;
    if (row.icon) setSvg(button.createSpan({ cls: 'cs-pop__icon' }), row.icon);
    const text = button.createSpan({ cls: 'cs-pop__text' });
    text.createSpan({ cls: 'cs-pop__title', text: row.title });
    if (row.desc) text.createSpan({ cls: 'cs-pop__desc', text: row.desc });
    if (row.hint) button.createSpan({ cls: 'cs-pop__hint', text: row.hint });
    if (row.opens) button.createSpan({ cls: 'cs-pop__hint', text: '›', attr: { 'aria-hidden': 'true' } });
    if (row.current) setSvg(button.createSpan({ cls: 'cs-pop__check', attr: { 'aria-hidden': 'true' } }), UiIcons.check(14));
    button.addEventListener('click', () => { if (!row.disabled) row.onSelect?.(); });
    return button;
}

export interface PopoverSwitch extends Pick<PopoverRow, 'key' | 'title' | 'desc'> {
    icon: string;
    on: boolean;
    /** Przełącznik widać, a powód stoi w `desc`, ale kliknięcie nic nie zmienia. */
    disabled?: boolean;
    onToggle: () => void;
}

export function popoverSwitch(parent: HTMLElement, option: PopoverSwitch): void {
    const row = parent.createEl('button', {
        cls: 'cs-pop__row cs-pop__switch', attr: { type: 'button', role: 'switch', 'aria-checked': String(option.on), 'data-key': option.key, ...(option.disabled ? { 'aria-disabled': 'true' } : {}) },
    });
    row.dataset.key = option.key;
    setSvg(row.createSpan({ cls: 'cs-pop__icon' }), option.icon);
    const text = row.createSpan({ cls: 'cs-pop__text' });
    text.createSpan({ cls: 'cs-pop__title', text: option.title });
    if (option.desc) text.createSpan({ cls: 'cs-pop__desc', text: option.desc });
    row.createSpan({ cls: `cs-pop__toggle${option.on ? ' is-on' : ''}`, attr: { 'aria-hidden': 'true' } });
    row.addEventListener('click', () => { if (!option.disabled) option.onToggle(); });
}

let headingSeq = 0;

/** Rząd równych guzików pod nagłówkiem, z których wybrany jest najwyżej jeden (siła myślenia, zestawy zgód). */
export function popoverChoice(parent: HTMLElement, heading: HTMLElement, options: Array<{ key: string; label: string; selected: boolean; onSelect: () => void }>): void {
    heading.id = `cs-pop-choice-${++headingSeq}`;
    const group = parent.createDiv({ cls: 'cs-pop__choice', attr: { role: 'group', 'aria-labelledby': heading.id } });
    for (const option of options) {
        const button = group.createEl('button', {
            cls: `cs-pop__option${option.selected ? ' is-current' : ''}`, text: option.label,
            attr: { type: 'button', 'data-key': option.key, 'aria-pressed': String(option.selected) },
        });
        button.dataset.key = option.key;
        button.addEventListener('click', option.onSelect);
    }
}

export function popoverHeading(parent: HTMLElement, text: string): HTMLElement {
    return parent.createDiv({ cls: 'cs-pop__heading', text });
}

export function popoverLine(parent: HTMLElement): void {
    parent.createDiv({ cls: 'cs-pop__line' });
}

export function popoverNote(parent: HTMLElement, text: string, warning = false): void {
    parent.createDiv({ cls: `cs-pop__note${warning ? ' is-warning' : ''}`, text });
}

export function popoverPair(parent: HTMLElement, label: string, value: string): void {
    const row = parent.createDiv({ cls: 'cs-pop__pair' });
    row.createSpan({ text: label });
    row.createSpan({ cls: 'cs-pop__value', text: value });
}
