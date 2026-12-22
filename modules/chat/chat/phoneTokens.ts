/** Liczniki na telefonie: zużycie rozmowy przy zakładkach i procent kontekstu pod polem. */
import { UiIcons, setSvg } from '../../crystal-soul/index.js';
import { t } from '../../../core/i18n/index.js';
import { contextUsage, conversationUsage } from './contextUsage.js';
import type { RoleUsage } from './contextUsage.js';
import type { ChatViewLike } from './chatViewShape.js';

type Role = 'main' | 'subs';
/** Wiersze liczników w pasku zakładek; pasek powstaje na nowo, więc uchwyt jest zawsze do ostatniego. */
export type PhoneTokenRows = Record<Role, { row: HTMLElement; value: HTMLElement }>;

export function renderPhoneTokenCounters(view: ChatViewLike, parent: HTMLElement): void {
    const wrap = parent.createDiv({ cls: 'cs-topbar-tokens' });
    const build = (role: Role, icon: string) => {
        // Suma tokenów z API za rozmowę, nie okno kontekstu; dymek mówi to wprost.
        const label = t('chat.token_viewer.session_total_tooltip');
        const row = wrap.createDiv({ cls: `cs-topbar-tokens__row cs-topbar-tokens__row--${role}`, attr: { title: label, 'aria-label': label } });
        setSvg(row.createSpan({ cls: 'cs-topbar-tokens__icon' }), icon);
        return { row, value: row.createSpan({ cls: 'cs-topbar-tokens__value', text: '0' }) };
    };
    view._phoneTokenRows = {
        main: build('main', '<svg viewBox="0 0 10 10" width="8" height="8"><polygon points="5,0 10,5 5,10 0,5" fill="currentColor"/></svg>'),
        subs: build('subs', UiIcons.robot(8)),
    };
    updatePhoneTokenCounters(view);
}

export function updatePhoneTokenCounters(view: ChatViewLike): void {
    const rows = view._phoneTokenRows;
    if (rows) {
        const usage = conversationUsage(view);
        const short = (n: number) => n > 999 ? `${(n / 1000).toFixed(1)}k` : String(n);
        const show = (role: Role, data: RoleUsage, visible: boolean) => {
            rows[role].value.textContent = data.input + data.output > 0 ? `${short(data.input)}↑${short(data.output)}↓` : '0';
            rows[role].row.classList.toggle('is-hidden', !visible);
        };
        const main = usage.main.input + usage.main.output, subs = usage.subs.input + usage.subs.output;
        show('main', usage.main, main + subs > 0);
        show('subs', usage.subs, subs > 0);
    }

    const el = view._tokenDisplay;
    if (el) {
        const { percent } = contextUsage(view);
        const threshold = Math.round((view.env?.settings?.pkmAssistant?.summarizationThreshold || 0.9) * 100);
        // Okno kontekstu to zawsze estymata — tylda i dymek mówią to wprost.
        el.textContent = `~${percent}%`;
        el.title = t('chat.token_viewer.approx_tooltip');
        el.classList.toggle('cs-context-hot', percent >= threshold);
        el.classList.toggle('cs-context-warm', percent >= 50 && percent < threshold);
    }
    view._tokenViewer?.update();
}
