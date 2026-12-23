/** Okienko kółka: ile zajmuje rozmowa, z czego się składa, ile zużyła i skracanie na prośbę. */
import { UiIcons } from '../../crystal-soul/index.js';
import { t } from '../../../core/i18n/index.js';
import { contextUsage, conversationUsage, formatTokens } from './contextUsage.js';
import type { RoleUsage } from './contextUsage.js';
import { isCompressing } from './manualCompression.js';
import { popoverHeading, popoverLine, popoverNote, popoverPair, popoverRow } from './popoverRows.js';
import type { ChatPopover } from './popover.js';
import { sessionAction } from './sessionActions.js';
import { subsAtWork } from './subUsage.js';
import type { ChatViewLike } from './chatViewShape.js';

const TOP_MESSAGES = 8;

/** Etykieta wiersza rozbicia; nieznany klucz pokazuje się czytelnie, zamiast zniknąć. */
export function breakdownRowLabel(key: string): string {
    const i18nKey = `chat.token_viewer.row.${key}`, label = t(i18nKey);
    return label === i18nKey ? key.replaceAll('_', ' ') : label;
}

export function contextPanel(view: ChatViewLike): (body: HTMLElement, popover: ChatPopover) => void {
    let details = false;

    return (body, popover) => {
        const usage = contextUsage(view), spent = conversationUsage(view);
        popoverHeading(body, t('chat.context.title'));
        const total = body.createDiv({ cls: 'cs-pop__total', attr: { title: t('chat.token_viewer.approx_tooltip') } });
        total.createSpan({ cls: 'cs-pop__percent', text: `${usage.percent}%` });
        total.createSpan({ text: t('chat.context.of', { used: formatTokens(usage.used), max: formatTokens(usage.max) }) });
        popoverPair(body, t('chat.context.messages'), formatTokens(usage.messages));
        popoverPair(body, t('chat.context.instructions'), formatTokens(usage.instructions));
        if (!usage.instructions) popoverNote(body, t('chat.context.before_first'));

        popoverHeading(body, t('chat.context.spent'));
        const role = (label: string, data: RoleUsage, atWork = false) => popoverPair(body, label,
            data.input + data.output > 0 || (!data.estimated && !atWork)
                ? t('chat.context.in_out', { input: `${data.estimated ? '~' : ''}${formatTokens(data.input)}`, output: formatTokens(data.output) })
                : t(atWork ? 'chat.context.counted_later' : 'chat.context.unknown'));
        const atWork = subsAtWork(view);
        role(t('chat.context.agent'), spent.main);
        role(t('chat.context.subs'), spent.subs, atWork);
        if (atWork && spent.subs.input + spent.subs.output > 0) popoverNote(body, t('chat.context.subs_at_work'));

        popoverRow(body, {
            key: 'details', title: t('chat.context.details'), hint: details ? '▴' : '▾',
            onSelect: () => { details = !details; popover.refresh(); },
        }).setAttribute('aria-expanded', String(details));
        if (details) renderDetails(body, usage.breakdown);

        popoverLine(body);
        const working = isCompressing(view);
        popoverRow(body, {
            key: 'compress', icon: UiIcons.layers(15), title: t(working ? 'chat.compress.working' : 'chat.compress.action'),
            desc: !working && view.is_generating ? t('chat.compress.wait') : undefined,
            disabled: working || view.is_generating,
            onSelect: () => { void sessionAction(view, 'summarize').run(); },
        });
    };
}

function renderDetails(body: HTMLElement, breakdown: ReturnType<typeof contextUsage>['breakdown']): void {
    const list = body.createDiv({ cls: 'cs-pop__list cs-pop__details' });
    for (const [label, layer] of [['chat.token_viewer.layer1', breakdown.layer1], ['chat.token_viewer.layer2', breakdown.layer2]] as const) {
        list.createDiv({ cls: 'cs-pop__subheading', text: t(label) });
        for (const [key, value] of Object.entries(layer)) popoverPair(list, breakdownRowLabel(key), formatTokens(value));
    }
    const biggest = breakdown.items.messages.slice().sort((a, b) => b.tokens - a.tokens).slice(0, TOP_MESSAGES);
    if (biggest.length) list.createDiv({ cls: 'cs-pop__subheading', text: t('chat.context.biggest') });
    for (const item of biggest) popoverPair(list, item.preview || item.role, formatTokens(item.tokens));
    if (breakdown.cache?.cached_tokens) popoverNote(list, t('chat.token_viewer.cache_note', {
        tokens: formatTokens(breakdown.cache.cached_tokens), pct: breakdown.cache.savings_pct || 0,
    }));
}
