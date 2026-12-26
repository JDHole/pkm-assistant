/**
 * partialReceipt - odczyt paragonu przerwanej tury z pliku sesji.
 *
 * Tekst odpowiedzi przerwanej (Stop, limit czasu, błąd modelu) nie ma własnej wiadomości agenta:
 * leży wyłącznie w paragonie roli `system`, razem z wynikami narzędzi. Paragon pisze
 * `modules/chat/chat/turnPartial.ts`, a jego treść składa `formatPartialText`
 * (`modules/agent-loop/AgentLoop.ts`):
 *
 *     <nagłówek tury>\n\n<nagłówek dorobku>\n<Powód: ...>[\n<ostrzeżenie o wynikach narzędzi>]
 *     [\n<ostatni tekst agenta>](\n### <narzędzie> - <stan>[\n<podgląd wyniku>])*
 *
 * Nagłówki rozpoznajemy w OBU językach: plik zostaje w języku z chwili zapisu, a user mógł
 * później przełączyć wtyczkę. Paragony subów mają inny nagłówek i tu nie wchodzą.
 */
import { t } from '../../core/i18n/index.js';

const LOCALES = ['pl', 'en'] as const;
/** Powody, po których pętla sama domyka turę zwykłą wiadomością agenta. */
const CLOSED_REASONS = ['natural', 'iteration-limit', 'tool-uncertain', 'synthesis-budget', 'iteration-then-synthesis-budget'];
const TOOL_OUTCOMES = ['returned', 'error', 'unknown'];
/** Brzmienie stanu `unknown` w paragonach sprzed 2.4.2. */
const LEGACY_OUTCOMES = ['wynik nieznany', 'outcome unknown'];

export interface PartialReceipt {
    /** Tekst agenta; `null`, gdy go nie było albo nie da się go pewnie oddzielić od wyników narzędzi. */
    answer: string | null;
    /** Powód należy do tych, po których tura dostaje jeszcze zwykłą odpowiedź agenta. */
    closesWithAnswer: boolean;
}

/** `null` = to nie jest paragon tury agenta. */
export function readPartialReceipt(content: string): PartialReceipt | null {
    const text = content.replace(/\r\n/g, '\n').trim();
    for (const locale of LOCALES) {
        const header = t('chat.streaming.partial_header', undefined, locale);
        if (text !== header && !text.startsWith(header + '\n')) continue;
        return readBody(text.slice(header.length).trim());
    }
    return null;
}

function readBody(body: string): PartialReceipt {
    const lines = body.split('\n');
    const header = lines.shift();
    const locale = LOCALES.find(lang => header === t('agentLoop.partial_header', undefined, lang));
    // Nieznany układ: nie wiemy, co jest wynikiem narzędzia, więc nie bierzemy niczego.
    if (!locale) return { answer: null, closesWithAnswer: false };
    const state = lines.shift() ?? '';
    const closesWithAnswer = CLOSED_REASONS.some(reason => state.startsWith(t('agentLoop.partial_state',
        { reason: t(`agentLoop.reason_${reason}`, undefined, locale), synthesis: '\n' }, locale).split('\n')[0]));
    const quotesTools = lines[0] === t('agentLoop.partial_unverified', undefined, locale);
    if (quotesTools) lines.shift();

    const outcomes = [...TOOL_OUTCOMES.map(name => t(`agentLoop.outcome_${name}`, undefined, locale)), ...LEGACY_OUTCOMES];
    const firstTool = lines.findIndex(line => line.startsWith('### ') && outcomes.some(outcome => line.endsWith(` - ${outcome}`)));
    // Paragon cytuje wyniki, a granicy nie widać: nagłówek `###` może być odpowiedzią albo narzędziem.
    if (quotesTools && firstTool < 0 && lines.some(line => line.startsWith('### '))) return { answer: null, closesWithAnswer };

    let answer = (firstTool < 0 ? lines : lines.slice(0, firstTool)).join('\n').trim();
    const storageNotice = LOCALES.map(lang => t('chat.streaming.partial_storage_error', undefined, lang))
        .find(notice => answer.endsWith(notice));
    if (storageNotice) answer = answer.slice(0, -storageNotice.length).trim();
    return { answer: answer || null, closesWithAnswer };
}
