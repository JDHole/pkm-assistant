/**
 * Tekst, który widzi użytkownik w dymku: jawny `displayText` (komentarz z notatki, dymek
 * delegacji), źródło człowieka (`parentConversationText`) albo tekst maszyny odtworzony
 * z jej treści po wczytaniu rozmowy. Czysty moduł (tylko i18n), żeby mogły go używać także
 * pliki ładowane przed atrapą Obsidiana w testach.
 */
import { t } from '../../../core/i18n/index.js';
import { isInlineCommentText } from '../../../core/index.js';

const LOCALES: readonly ('pl' | 'en')[] = ['pl', 'en'];
const INLINE_COMMENT_RULE_SUFFIXES = LOCALES.flatMap(locale => {
    const rule = t('prompt.rule.inline_action', undefined, locale);
    return rule ? [`\n\n${rule}`] : [];
});

/** Komentarz z notatki zbudowany przez `buildInlineCommentMessage`, w obu językach. */
export function isInlineCommentContent(text: string): boolean {
    return isInlineCommentText(text);
}

/** Tekst dla dymka komentarza: treść bez instrukcji odczytu pliku dopisanej dla modelu. */
function inlineCommentDisplay(text: string): string | undefined {
    if (!isInlineCommentContent(text)) return undefined;
    const suffix = INLINE_COMMENT_RULE_SUFFIXES.find(value => text.endsWith(value));
    return suffix ? text.slice(0, -suffix.length) : undefined;
}

/** Dymek delegacji w bieżącym języku interfejsu z treści wysłanej modelowi w języku instrukcji. */
function delegationDisplay(text: string): string | undefined {
    for (const locale of LOCALES) {
        const template = t('chat.artifact.delegation_msg', undefined, locale);
        const marker = template.indexOf('{{');
        if (marker <= 0) continue;
        const prefix = template.slice(0, marker);
        if (!text.startsWith(prefix)) continue;
        let message = text.slice(prefix.length);
        if (LOCALES.some(other => t('chat.artifact.delegation_from', undefined, other) === message)) {
            message = t('chat.artifact.delegation_from');
        }
        return t('chat.artifact.delegation_msg', { message, artifacts: '' });
    }
    return undefined;
}

/** Tekst dymka odtworzony z treści modelu, gdy meta z tekstem do pokazania nie przeżyła zapisu. */
export function derivedDisplayText(text: string): string | undefined {
    return inlineCommentDisplay(text) ?? delegationDisplay(text);
}

function contentTextOf(content: unknown): string {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    const blocks: unknown[] = content;
    const texts: string[] = [];
    for (const block of blocks) {
        if (block && typeof block === 'object' && 'type' in block && block.type === 'text'
            && 'text' in block && typeof block.text === 'string') {
            texts.push(block.text);
        }
    }
    return texts.join('\n');
}

/**
 * Co widzi użytkownik: jawny tekst do pokazania (komentarz, delegacja), źródło człowieka
 * albo tekst maszyny odtworzony z jej treści po wczytaniu rozmowy.
 */
export function messageDisplayText(
    message: { role?: unknown; content?: unknown; displayText?: unknown; parentConversationText?: unknown },
    contentText = contentTextOf(message.content),
): string {
    if (typeof message.displayText === 'string') return message.displayText;
    if (typeof message.parentConversationText === 'string') return message.parentConversationText;
    if (message.role === 'user') {
        const derived = derivedDisplayText(contentText);
        if (derived !== undefined) return derived;
    }
    return contentText;
}
