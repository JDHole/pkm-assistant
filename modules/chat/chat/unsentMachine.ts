import { Notice } from 'obsidian';
import { t } from '../../../core/i18n/index.js';
import { buildMachineView } from './machineMessage.js';
import type { ChatViewLike } from './chatViewShape.js';

/** Wiadomość, którą złożyła wtyczka: guzik artefaktu, komentarz inline, propozycja delegacji. */
export interface UnsentMachineMessage { text: string; meta: Record<string, unknown> }

const pending = new WeakMap<ChatViewLike, UnsentMachineMessage[]>();
const MAX_NAME_CHARS = 80;

/** Po czym użytkownik pozna, co to było: nazwa artefaktu, a bez niej początek tekstu. */
function nameOf({ text, meta }: UnsentMachineMessage): string {
    const name = buildMachineView({ role: 'user', content: text, ...meta }, { t })?.title
        ?? text.split('\n').filter(line => line.trim()).slice(0, 2).join(', ');
    return name.length > MAX_NAME_CHARS ? `${name.slice(0, MAX_NAME_CHARS)}…` : name;
}

/**
 * Tekst wtyczki nie wraca do pola: wysłany stamtąd dostałby przywileje człowieka (adresy, `@@skill:`, komendy).
 * Użytkownik dostaje komunikat, a treść odtworzy ten sam przycisk. Jeden Stop oddaje kilka wiadomości z kilku miejsc
 * naraz, więc zbieramy je w jeden komunikat.
 */
export function reportUnsent(view: ChatViewLike, messages: readonly UnsentMachineMessage[]): void {
    if (!messages.length) return;
    const collected = pending.get(view);
    if (collected) {
        collected.push(...messages);
        return;
    }
    pending.set(view, [...messages]);
    queueMicrotask(() => {
        const items = [...new Set((pending.get(view) ?? []).map(nameOf))].join(', ');
        pending.delete(view);
        new Notice(t('chat.not_sent', { items }), 10000);
    });
}
