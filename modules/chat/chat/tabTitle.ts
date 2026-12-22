/**
 * Nazwa zakładki: agent, a przy rozmowie wczytanej z dysku i przy kilku rozmowach jednego agenta
 * także to, po czym się ją pozna. Dymek zawsze mówi wszystko.
 */
import { t, getDateLocale } from '../../../core/i18n/index.js';
import { sessionStartedAt } from '../../memory/index.js';
import { _contentBlocksToText } from './chat_model.js';
import { classifyMachineMessage } from './machineMessage.js';
import type { ChatTab } from './chatViewShape.js';
import type { RollingWindow } from './RollingWindow.js';

const FIRST_WORDS = 80;

function shortDate(date: Date, now: Date): string {
    const locale = getDateLocale(), time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    const daysAgo = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
    if (daysAgo === 0) return time;
    if (daysAgo === 1) return t('chat.tab.yesterday', { time });
    return `${date.toLocaleDateString(locale, { day: 'numeric', month: 'short' })}, ${time}`;
}

function firstWords(window: RollingWindow | undefined): string {
    const first = window?.messages.find(message => message.role === 'user' && !classifyMachineMessage(message));
    if (!first) return '';
    const { content } = first;
    const text = (first.parentConversationText ?? (typeof content === 'string' ? content : _contentBlocksToText(content))).replace(/\s+/g, ' ').trim();
    return text.length > FIRST_WORDS ? `${text.slice(0, FIRST_WORDS).trimEnd()}…` : text;
}

const longDate = (date: Date | null | undefined) =>
    date?.toLocaleString(getDateLocale(), { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Rozmowa, której nie ma w żadnej zakładce: po agencie i chwili rozpoczęcia. */
export function conversationName(agentName: string, path: string): string {
    return [agentName, longDate(sessionStartedAt(path)) ?? path.split('/').pop()].filter(Boolean).join(' · ');
}

export function tabTitle(tab: ChatTab, tabs: ChatTab[], window: RollingWindow | undefined, now = new Date()): { agent: string; detail: string; full: string } {
    const sameMinute = (other: ChatTab) => other !== tab && other.agentName === tab.agentName
        && sessionStartedAt(other.sessionPath)?.getTime() === sessionStartedAt(tab.sessionPath)?.getTime();
    // Nazwa pliku ma dokładność minuty, a następna rozmowa z tej samej minuty dostaje numer: `_2.md`.
    const number = tabs.some(sameMinute) ? ` (${/_\d{2}-\d{2}_(\d+)\.md$/.exec(tab.sessionPath ?? '')?.[1] ?? 1})` : '';
    const agent = tab.agentName, started = sessionStartedAt(tab.sessionPath), words = firstWords(window);
    const needsDetail = !!tab.sessionLabel || tabs.some(other => other !== tab && other.agentName === agent);
    return {
        agent,
        detail: needsDetail ? started ? shortDate(started, now) + number : words : '',
        full: [agent, longDate(started), words].filter(Boolean).join(' · '),
    };
}
