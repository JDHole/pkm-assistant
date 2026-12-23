/** Liczby o rozmowie dla kółka kontekstu i jego okienka. Bez DOM-u. */
import { getDateLocale } from '../../../core/i18n/index.js';
import type { ChatViewLike } from './chatViewShape.js';

type Breakdown = ReturnType<ChatViewLike['rollingWindow']['getBreakdown']>;
type UsageView = Pick<ChatViewLike, 'rollingWindow' | 'tokenTracker'>;

/** `estimated` przy samych zerach znaczy „nie wiadomo”: coś pracowało, a nikt nie podał liczb. */
export interface RoleUsage { input: number; output: number; estimated: boolean }

export interface ContextUsage {
    used: number;
    max: number;
    percent: number;
    /** Treść rozmowy razem z wynikami narzędzi. */
    messages: number;
    /** Prompt systemowy i definicje narzędzi. Dopełnienie do `used`, więc dwie liczby zawsze się sumują. */
    instructions: number;
    breakdown: Breakdown;
}

export function contextUsage(view: Pick<UsageView, 'rollingWindow'>): ContextUsage {
    const breakdown = view.rollingWindow.getBreakdown();
    const messages = Math.min(breakdown.layer1.messages, breakdown.total);
    return { used: breakdown.total, max: breakdown.max, percent: breakdown.percent, messages, instructions: breakdown.total - messages, breakdown };
}

/** Kolor kółka: im bliżej końca okna modelu, tym cieplejszy. */
export function getContextLevel(percent: number): 'critical' | 'hot' | 'warm' | 'calm' {
    if (percent >= 90) return 'critical';
    if (percent >= 70) return 'hot';
    return percent >= 50 ? 'warm' : 'calm';
}

/** Zużycie rozmowy od otwarcia czatu: licznik żyje w pamięci i nie przechodzi przez restart Obsidiana. */
export function conversationUsage(view: Pick<UsageView, 'tokenTracker'>): { main: RoleUsage; subs: RoleUsage } {
    const byRole = view.tokenTracker?.getSessionTotal?.().byRole ?? {};
    const role = (...names: string[]): RoleUsage => names.reduce<RoleUsage>((sum, name) => ({
        input: sum.input + (byRole[name]?.input || 0),
        output: sum.output + (byRole[name]?.output || 0),
        estimated: sum.estimated || !!view.tokenTracker?.hasEstimates?.(name),
    }), { input: 0, output: 0, estimated: false });
    // Rolę suba wpisuje jego autor (`worker`, `explorer`, własna), więc listy nazw tu nie ma.
    return { main: role('main'), subs: role(...Object.keys(byRole).filter(name => name !== 'main')) };
}

/** `13,9 tys.` po polsku, `13.9K` po angielsku. */
export function formatTokens(count: number): string {
    return new Intl.NumberFormat(getDateLocale(), { notation: 'compact', maximumFractionDigits: 1 }).format(count);
}

/** Para do porównania: gdy zaokrąglenie zjada różnicę, obie liczby idą co do tokena. */
export function formatTokenChange(before: number, after: number): { before: string; after: string } {
    const short = { before: formatTokens(before), after: formatTokens(after) };
    if (before === after || short.before !== short.after) return short;
    const exact = new Intl.NumberFormat(getDateLocale());
    return { before: exact.format(before), after: exact.format(after) };
}
