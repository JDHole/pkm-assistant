import { t } from '../i18n/index.js';

const LOCALES: readonly ('pl' | 'en')[] = ['pl', 'en'];
const MARKER = '\u0000MSG_PREFIX\u0000';

function prefixBeforeVar(key: string, varName: string): string[] {
    const out: string[] = [];
    for (const locale of LOCALES) {
        const rendered = t(key, { [varName]: MARKER }, locale);
        const idx = rendered.indexOf(MARKER);
        const prefix = idx >= 0 ? rendered.slice(0, idx) : '';
        if (prefix && !out.includes(prefix)) out.push(prefix);
    }
    return out;
}

const SUBTASK_PREFIXES = [
    ...prefixBeforeVar('chat.subagent_notification.header', 'name'),
    ...prefixBeforeVar('chat.subagent_question.notification', 'name'),
].filter((prefix, idx, all) => all.indexOf(prefix) === idx);

const ARTIFACT_PREFIXES = [
    ...prefixBeforeVar('artifact.summon.header', 'id'),
    ...prefixBeforeVar('artifact.summon.header_no_id', 'akcja'),
    '📄 Artefakt „',
    '📄 Artifact "',
].filter((prefix, idx, all) => all.indexOf(prefix) === idx);

const INLINE_COMMENT_PREFIXES = LOCALES.flatMap(locale => {
    const header = t('main.inline_comment', undefined, locale);
    const fileLine = t('main.file', { file: MARKER }, locale);
    const idx = fileLine.indexOf(MARKER);
    const filePrefix = idx >= 0 ? fileLine.slice(0, idx) : '';
    return header && filePrefix ? [`${header}\n${filePrefix}`] : [];
});

/** Komentarz z notatki zbudowany przez `buildInlineCommentMessage`, w obu językach. */
export function isInlineCommentText(text: string): boolean {
    return INLINE_COMMENT_PREFIXES.some(prefix => text.startsWith(prefix));
}

/**
 * Rozpoznaje treść wiadomości wygenerowanej przez wtyczkę (powiadomienie/pytanie sub-agenta,
 * przywołanie artefaktu, komentarz z notatki) w obu językach (PL i EN).
 */
export function isKnownMachineMessageText(text: string): boolean {
    if (!text) return false;
    return SUBTASK_PREFIXES.some(prefix => text.startsWith(prefix))
        || ARTIFACT_PREFIXES.some(prefix => text.startsWith(prefix))
        || isInlineCommentText(text);
}
