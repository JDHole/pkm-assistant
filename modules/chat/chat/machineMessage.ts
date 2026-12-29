import { buildParentConversationView } from './parentConversationView.js';
import type { ParentConversationMetadata } from '../../sub-agents/index.js';
import type { SubAgentConversationView } from '../../ui-components/index.js';
/**
 * @module machineMessage
 * Klasyfikator wiadomości maszynowych (spec A3, "Czat bez ścian" 2.3.0).
 *
 * Werdykt właściciela: powiadomienie o wyniku suba z tła i przywołanie agenta po interakcji
 * z artefaktem docierają do rozmowy jako wiadomość `role: 'user'` (`send_message`/`append_message`
 * - ZERO zmian tam, treść dla MODELU zostaje identyczna), ale w OKNIE CZATU mają wyglądać inaczej
 * niż to, co napisał user: kafelek systemowy zwijalny, bez technikaliów, zamiast dymka.
 *
 * Ten plik jest CZYSTY (zero `obsidian`, zero DOM-u, zero I/O) - klasyfikacja i budowa widoku są
 * testowalne w AVA bez atrapy Obsidiana. `chat_messages.ts`/`chat_streaming.ts` wołają go i
 * renderują `createTile` z tego, co tu wraca.
 *
 * KLASYFIKACJA W DWÓCH KROKACH (deterministycznie, testowalnie):
 *   1. Meta na żywo - `addMessage()` rozlewa meta na wierzch wiadomości (`chat_messages.ts`,
 *      `RollingWindow.addMessage`), więc `msg._subTaskNotification === true` /
 *      `msg._artifactSummon === true` wystarczają, gdy wiadomość jeszcze żyje w oknie tej sesji.
 *   2. Treść (fallback) - meta NIE przeżywa zapisu sesji na dysk i restart Obsidiana
 *      (`chat_session.ts`'s `_restoredMessageMeta` niesie dalej WYŁĄCZNIE `tool_call_id`/
 *      `tool_calls`, sprawdzone czytaniem źródła). Po restarcie jedyny dowód to treść: obie
 *      wiadomości zaczynają się od STAŁEGO fragmentu nagłówka (przed pierwszym placeholderem),
 *      identycznego z tym, co naprawdę buduje `buildSubTaskNotificationText`/`buildSummonMessage`
 *      przez i18n. Fragment liczymy Z i18n (obu języków), a nie z zahardkodowanego literału - żeby
 *      zmiana tekstu nagłówka w `pl.ts`/`en.ts` nie rozjechała się cicho z klasyfikatorem.
 */
import { t, tm } from '../../../core/i18n/index.js';
import { isInlineCommentContent } from './displayText.js';
import { machineMeta, screenExactText } from '../../../core/index.js';
import { artifactStatusLabel, ARTIFACT_ID_RE } from '../../artifacts/index.js';
import { buildSubAgentResultView } from './subAgentResultView.js';
import type { BuildSubAgentResultViewInput } from './subAgentResultView.js';
import { formatPlanSummary, isPlanSummaryText, localizePlanSummary } from '../../sub-agents/index.js';
import type { PlanReport, RunOutcome, SubTaskResultThread } from '../../sub-agents/index.js';
import type { SubAgentResultView } from '../../ui-components/index.js';

export function buildInlineCommentMessage(file: string, selection: string, comment: string) {
    const display = [
        t('main.inline_comment'),
        t('main.file', { file }),
        t('main.fragment'),
        '```',
        selection,
        '```',
        t('main.what_to_change', { comment }),
    ].join('\n');
    return {
        text: display + '\n\n' + tm('prompt.rule.inline_action'),
        meta: machineMeta({ displayText: display }),
    };
}

export type MachineKind = 'subtask_notification' | 'subtask_question' | 'artifact_summon' | 'loop_partial' | null;

export interface MachineViewOpen {
    label: string;
    artifactId: string;
}

export interface MachineView {
    kind: Exclude<MachineKind, null>;
    /** Po ludzku, i18n. */
    title: string;
    /** Ucinane przez Tile do 80 znaków - tu zostaje pełne, `Tile.ts` sam przycina. */
    summary: string;
    /** Pełna treść dla usera (bez stopki-instrukcji dla modelu / bez bloku JSON). */
    details: string;
    /** Tylko `artifact_summon`, i tylko gdy jest artifactId do przywołania. */
    open?: MachineViewOpen;
    /** Steruje kolorem/domyślnym rozwinięciem kafelka (`createTile`'s `status`). */
    status: 'ok' | 'error' | 'attention';
    subAgentResult?: SubAgentResultView;
    conversation?: SubAgentConversationView;
    /** Gotowe dla ekranu: przetłumaczone tylko linie dopisane przez wtyczkę, treść raportu i wyników co do znaku. */
    display?: { summary: string; details: string; material?: string };
}

/** Kształt wiadomości, jaki realnie czyta klasyfikator - `RollingMessage` z `chat/RollingWindow.ts`
 *  i surowe transkrypty spełniają go strukturalnie (index signature akceptuje resztę pól). */
export interface MachineMessageLike {
    role: string;
    /** Opcjonalne - `RollingMessage.content` (kształt, jaki realnie przychodzi z `render_messages`/
     *  `append_message`) też jest opcjonalne, więc kontrakt musi to znosić bez rzutowania u wołacza. */
    content?: unknown;
    [key: string]: unknown;
}

const SUBTASK_HEADER_KEY = 'chat.subagent_notification.header';
const QUESTION_KEY = 'chat.subagent_question.notification';
const ARTIFACT_HEADER_KEY = 'artifact.summon.header';
const SUBTASK_FOOTER_KEY = 'chat.subagent_notification.footer';
const SUBTASK_REUSABLE_THREAD_KEY = 'chat.subagent_notification.reusable_thread';
// B3 fix (recenzja A3-fix): stan suba jest wyliczany z ETYKIET linii stanu
// (`status_error`/`status_aborted`), NIGDY z frazy "Zadanie się nie udało: " w treści wyniku -
// patrz `subtaskOutcome` niżej.
const SUBTASK_STATUS_ERROR_KEY = 'chat.subagent_notification.status_error';
const SUBTASK_STATUS_ABORTED_KEY = 'chat.subagent_notification.status_aborted';
const SUBTASK_META_KEY = 'chat.subagent_notification.meta';
const SUBTASK_META_WITH_TIME_KEY = 'chat.subagent_notification.meta_with_time';
const SUBTASK_COMPLETENESS_KEYS = {
    unconfirmed: 'chat.subagent_notification.completeness_unconfirmed',
    partial: 'chat.subagent_notification.completeness_partial',
    empty: 'chat.subagent_notification.completeness_empty',
} as const;
// Identyfikator suba jako ostatnia linia details (uwaga 2, spec A3-fix) - reużywa i18n suba w
// tle (`SubAgentBlock.ts`'s `buildBackgroundReceiptText`), ten sam kształt "Identyfikator: {id}".
const SUBTASK_ID_LINE_KEY = 'chat.tile.sub.background_id';
const LOCALES: readonly ('pl' | 'en')[] = ['pl', 'en'];

const SENTINEL_PREFIX = '\u0000MSG_VAR_';

function isResultThread(value: unknown): value is SubTaskResultThread {
    if (!value || typeof value !== 'object') return false;
    const thread = value as Record<string, unknown>;
    return thread.kind === 'single' || thread.kind === 'unknown'
        || (thread.kind === 'reusable' && typeof thread.sub_id === 'string' && thread.sub_id.trim().length > 0);
}

function isStoredOutcome(value: unknown): value is RunOutcome {
    if (!value || typeof value !== 'object') return false;
    const outcome = value as Record<string, unknown>;
    const end = outcome.end;
    if (!end || typeof end !== 'object' || !Array.isArray(outcome.effects)
        || !['unconfirmed', 'partial', 'empty'].includes(String(outcome.completeness))) return false;
    const kind = (end as Record<string, unknown>).kind;
    if (!['finished', 'limit', 'uncertain', 'stopped', 'timeout', 'failed'].includes(String(kind))) return false;
    if (kind === 'stopped' && !['user', 'lead', 'system'].includes(String((end as Record<string, unknown>).by))) return false;
    if (kind === 'failed' && !['work', 'synthesis'].includes(String((end as Record<string, unknown>).stage))) return false;
    if (kind === 'limit' && !['iteration-limit', 'synthesis-budget'].includes(String((end as Record<string, unknown>).reason))) return false;
    return typeof outcome.hasAnswer === 'boolean' && typeof outcome.hasMaterial === 'boolean';
}

/**
 * Renderuje `key` z `varNames` podmienionymi na znaczniki niekolidujące z realną treścią i tnie
 * wynik na odcinki MIĘDZY kolejnymi zmiennymi (`segments[0]` = tekst przed pierwszą zmienną,
 * `segments[i]` = tekst między zmienną i-1 a i, ostatni = tekst po ostatniej zmiennej). Tak samo
 * dla `pl` i `en` - klasyfikacja/parsowanie nagłówka próbuje OBU, bo treść wiadomości mogła
 * powstać w innym języku niż bieżący `getLocale()`.
 */
function templateSegments(key: string, locale: 'pl' | 'en', varNames: string[]): string[] {
    const marker = (i: number) => `${SENTINEL_PREFIX}${i}\u0000`;
    const params: Record<string, unknown> = {};
    varNames.forEach((name, i) => { params[name] = marker(i); });
    const rendered = t(key, params, locale);

    const segments: string[] = [];
    let rest = rendered;
    for (let i = 0; i < varNames.length; i++) {
        const idx = rest.indexOf(marker(i));
        if (idx < 0) { segments.push(rest); return segments; }
        segments.push(rest.slice(0, idx));
        rest = rest.slice(idx + marker(i).length);
    }
    segments.push(rest);
    return segments;
}

/** Stały fragment nagłówka (tekst PRZED pierwszą zmienną), dla obu języków. Pusty wpis pomijany
 *  przez wołających (szablon bez tekstu przed pierwszą zmienną nie da klasyfikacji po treści). */
function headerPrefixes(key: string, firstVar: string): string[] {
    return LOCALES.map(locale => templateSegments(key, locale, [firstVar])[0] || '').filter(Boolean);
}

const SUBTASK_HEADER_PREFIXES = headerPrefixes(SUBTASK_HEADER_KEY, 'name');
const ARTIFACT_HEADER_PREFIXES = [
    ...headerPrefixes(ARTIFACT_HEADER_KEY, 'id'),
    ...headerPrefixes('artifact.summon.header_no_id', 'akcja'),
    '📄 Artefakt „', '📄 Artifact "',
];

function startsWithAny(text: string, prefixes: string[]): boolean {
    return prefixes.some(p => p.length > 0 && text.startsWith(p));
}

/** Wartości parametrów szablonu z dowolnego języka; `null` gdy tekst nie pasuje. */
function matchTemplateVars(text: string, key: string, varNames: string[]): Record<string, string> | null {
    for (const locale of LOCALES) {
        const segments = templateSegments(key, locale, varNames);
        if (segments.length !== varNames.length + 1 || !text.startsWith(segments[0])) continue;
        const values: string[] = [];
        let cursor = segments[0].length;
        let ok = true;
        for (let index = 0; index < varNames.length; index++) {
            const next = segments[index + 1];
            if (index === varNames.length - 1) {
                if (text.length < cursor + next.length || (next && !text.endsWith(next))) { ok = false; break; }
                values.push(text.slice(cursor, text.length - next.length));
            } else {
                const end = next ? text.indexOf(next, cursor) : -1;
                if (end < 0) { ok = false; break; }
                values.push(text.slice(cursor, end));
                cursor = end + next.length;
            }
        }
        if (!ok) continue;
        const params: Record<string, string> = {};
        varNames.forEach((name, index) => { params[name] = values[index]; });
        return params;
    }
    return null;
}

const STATUS_LABEL_KEYS = [
    'chat.subagent_notification.status_done', 'chat.subagent_notification.status_error', 'chat.subagent_notification.status_aborted',
    'chat.subagent_notification.end_finished', 'chat.subagent_notification.end_iteration_limit', 'chat.subagent_notification.end_synthesis_budget',
    'chat.subagent_notification.end_uncertain', 'chat.subagent_notification.end_stopped_user', 'chat.subagent_notification.end_stopped_lead',
    'chat.subagent_notification.end_stopped_system', 'chat.subagent_notification.end_timeout', 'chat.subagent_notification.end_failed_work',
    'chat.subagent_notification.end_failed_synthesis',
    'chat.subagent_notification.completeness_unconfirmed', 'chat.subagent_notification.completeness_partial', 'chat.subagent_notification.completeness_empty',
] as const;
const PARTIAL_REASON_KEYS = [
    'agentLoop.reason_natural', 'agentLoop.reason_iteration-limit', 'agentLoop.reason_tool-uncertain', 'agentLoop.reason_synthesis-budget',
    'agentLoop.reason_iteration-then-synthesis-budget', 'agentLoop.reason_manual-stop', 'agentLoop.reason_task-timeout', 'agentLoop.reason_superseded',
    'agentLoop.reason_silence', 'agentLoop.reason_model-timeout', 'agentLoop.reason_transport-error', 'agentLoop.reason_model-error', 'agentLoop.reason_hook-error',
] as const;
const PARTIAL_SYNTHESIS_KEYS = [
    'agentLoop.synthesis_pending', 'agentLoop.synthesis_skipped', 'agentLoop.synthesis_completed',
    'agentLoop.synthesis_budget-expired', 'agentLoop.synthesis_failed',
] as const;
const PARTIAL_OUTCOME_KEYS = ['agentLoop.outcome_returned', 'agentLoop.outcome_error', 'agentLoop.outcome_unknown'] as const;
const CHECK_LABEL_KEYS = [
    'chat.subagent_notification.check_matches',
    'chat.subagent_notification.check_mismatch',
    'chat.subagent_notification.check_not_checked',
    'chat.subagent_notification.check_unknown',
] as const;
const NOTIFICATION_EXACT_KEYS = [
    'chat.substrip.plan_not_started',
    'chat.subagent_notification.empty_result',
    'chat.subagent_notification.unconfirmed',
    'chat.subagent_notification.partial',
    'chat.subagent_notification.partial_heading',
    'chat.subagent_notification.undelivered',
] as const;

function localizeKnownLabel(label: string, keys: readonly string[], translate: typeof t): string {
    for (const key of keys) {
        for (const locale of LOCALES) {
            if (label === t(key, undefined, locale)) return translate(key);
        }
    }
    return label;
}

function isKnownLabel(label: string, keys: readonly string[]): boolean {
    return keys.some(key => LOCALES.some(locale => label === t(key, undefined, locale)));
}

/** Linia stanu powiadomienia: tłumaczy szablon i znane etykiety stanu, nie dotyka identyfikatorów. */
function localizeNotificationSummary(line: string, translate: typeof t): string {
    const blocked = matchTemplateVars(line, 'chat.substrip.plan_blocked', ['ids']);
    if (blocked) return translate('chat.substrip.plan_blocked', blocked);
    for (const key of [SUBTASK_META_WITH_TIME_KEY, SUBTASK_META_KEY]) {
        const vars = matchTemplateVars(line, key, key === SUBTASK_META_WITH_TIME_KEY ? ['status', 'seconds'] : ['status']);
        if (!vars) continue;
        const status = vars.status.split(' · ').map(raw => {
            const label = raw.trim();
            const blockedPart = matchTemplateVars(label, 'chat.substrip.plan_blocked', ['ids']);
            if (blockedPart) return translate('chat.substrip.plan_blocked', blockedPart);
            return localizeKnownLabel(label, STATUS_LABEL_KEYS, translate);
        }).join(' · ');
        return translate(key, { ...vars, status });
    }
    return line;
}

function localizeTruncatedTail(paragraph: string, translate: typeof t): string {
    const split = paragraph.lastIndexOf('\n');
    const tail = split >= 0 ? paragraph.slice(split + 1) : paragraph;
    const truncated = matchTemplateVars(tail, 'chat.subagent_notification.truncated', ['chars']);
    if (!truncated || !/^\d+$/.test(truncated.chars)) return paragraph;
    const localizedTail = translate('chat.subagent_notification.truncated', truncated);
    return split >= 0 ? `${paragraph.slice(0, split + 1)}${localizedTail}` : localizedTail;
}

function localizeEffectLine(paragraph: string, translate: typeof t): string | null {
    const effect = matchTemplateVars(paragraph, 'chat.subagent_notification.effect', ['tool', 'target', 'check']);
    if (!effect || !isKnownLabel(effect.check, CHECK_LABEL_KEYS)) return null;
    return translate('chat.subagent_notification.effect', {
        ...effect,
        check: localizeKnownLabel(effect.check, CHECK_LABEL_KEYS, translate),
    });
}

function localizeDraftLine(paragraph: string, translate: typeof t): string | null {
    const uncounted = matchTemplateVars(paragraph, 'chat.subdraft.notification_uncounted', ['draft_id']);
    if (uncounted && !/\s/.test(uncounted.draft_id)) return translate('chat.subdraft.notification_uncounted', uncounted);
    const draft = matchTemplateVars(paragraph, 'chat.subdraft.notification', ['draft_id', 'count']);
    if (!draft || !/^\d+$/.test(draft.count)) return null;
    return translate('chat.subdraft.notification', draft);
}

/** Tłumaczy wyłącznie akapit dopisany przez `subTaskNotification.ts` / `planNotice.ts`; raport zwraca `null`. */
function localizeNotificationPluginParagraph(paragraph: string, translate: typeof t): string | null {
    if (isPlanSummaryText(paragraph)) return localizePlanSummary(paragraph, translate);
    const draft = localizeDraftLine(paragraph, translate);
    if (draft !== null) return draft;
    const effect = localizeEffectLine(paragraph, translate);
    if (effect !== null) return effect;
    for (const key of NOTIFICATION_EXACT_KEYS) {
        if (LOCALES.some(locale => paragraph === t(key, undefined, locale))) return translate(key);
    }
    const empty = matchTemplateVars(paragraph, 'chat.subagent_notification.empty', ['reason']);
    if (empty && isKnownLabel(empty.reason, STATUS_LABEL_KEYS)) {
        return translate('chat.subagent_notification.empty', {
            reason: localizeKnownLabel(empty.reason, STATUS_LABEL_KEYS, translate),
        });
    }
    const failed = matchTemplateVars(paragraph, 'chat.subagent_notification.failed', ['error']);
    if (failed) {
        const localizedErr = localizeKnownLabel(failed.error, ['chat.subagent_notification.unknown_error'], translate);
        const error = localizedErr !== failed.error ? localizedErr : screenExactText(failed.error);
        return translate('chat.subagent_notification.failed', { error });
    }
    return null;
}

function localizeNotificationDetails(text: string, translate: typeof t): string {
    return text.split('\n\n')
        .map(part => localizeNotificationPluginParagraph(part, translate) ?? localizeTruncatedTail(part, translate))
        .join('\n\n');
}

const PARTIAL_HEADER_KEYS = ['chat.streaming.partial_header', 'agentLoop.partial_header'] as const;
const PARTIAL_OTHER_KEYS = ['agentLoop.partial_unverified', 'chat.streaming.partial_storage_error', 'chat.streaming.partial_pending'] as const;

function localizePartialLine(line: string, translate: typeof t, index: number): string {
    for (const key of PARTIAL_HEADER_KEYS) {
        if (LOCALES.some(locale => line === t(key, undefined, locale))) return translate(key);
    }
    const state = matchTemplateVars(line, 'agentLoop.partial_state', ['reason', 'synthesis']);
    if (state) {
        return translate('agentLoop.partial_state', {
            reason: localizeKnownLabel(state.reason, PARTIAL_REASON_KEYS, translate),
            synthesis: localizeKnownLabel(state.synthesis, PARTIAL_SYNTHESIS_KEYS, translate),
        });
    }
    for (const key of PARTIAL_OTHER_KEYS) {
        if (LOCALES.some(locale => line === t(key, undefined, locale))) return translate(key);
    }
    if (index > 0 && line.startsWith('### ')) {
        const heading = /^### (.+) - (.+)$/.exec(line);
        if (heading) {
            for (const key of PARTIAL_OUTCOME_KEYS) {
                if (LOCALES.some(locale => heading[2] === t(key, undefined, locale))) {
                    return `### ${heading[1]} - ${translate(key)}`;
                }
            }
        }
    }
    return line;
}

function localizePartialDetails(text: string, translate: typeof t): string {
    return text.split('\n').map((line, index) => localizePartialLine(line, translate, index)).join('\n');
}

function isStoredPlanReport(value: unknown): value is PlanReport {
    if (!value || typeof value !== 'object') return false;
    const report = value as Record<string, unknown>;
    if (typeof report.planId !== 'string' || typeof report.complete !== 'boolean' || !Array.isArray(report.nodes)) return false;
    return report.nodes.every(node => {
        if (!node || typeof node !== 'object') return false;
        const entry = node as Record<string, unknown>;
        const state = entry.state;
        return typeof entry.nodeId === 'string' && !!state && typeof state === 'object' && typeof (state as Record<string, unknown>).kind === 'string';
    });
}

/** Czy treść wiadomości bez meta z 2.7 ma nagłówek maszynowy (oba języki). */
export function isLegacyMachineContent(role: string, content: string): boolean {
    if (!content) return false;
    if (isInlineCommentContent(content)) return true;
    return classifyMachineMessage({ role, content }) !== null;
}

/**
 * Klasyfikacja: meta na żywo NAJPIERW, treść (nagłówek) jako fallback po restarcie.
 * Zwykła wiadomość usera (bez meta, bez znanego nagłówka) zawsze daje `null`.
 */
export function classifyMachineMessage(msg: MachineMessageLike | null | undefined): MachineKind {
    if (!msg) return null;
    if (msg.role === 'system' && (msg._loopPartial === true || LOCALES.some(locale => typeof msg.content === 'string' && msg.content.startsWith(t('chat.streaming.partial_header', undefined, locale))))) return 'loop_partial';
    if (msg.role !== 'user') return null;
    if (msg._subTaskNotification === true) return 'subtask_notification';
    if (msg._artifactSummon === true) return 'artifact_summon';
    // Uwaga 1 (spec A3-fix): meta ma pierwszeństwo w OBIE strony - `origin:'human'` zapisany na
    // żywo (`HUMAN_MESSAGE_META`, `chat_ui.ts`) wygrywa z fallbackiem po treści, nawet gdy
    // człowiek pisze tekst zaczynający się od tego samego stałego prefiksu nagłówka co
    // powiadomienie maszynowe (np. cytując "📄 Artefakt" w pytaniu). Fallback po treści zostaje
    // jedyną drogą TYLKO gdy `origin` w ogóle nieobecny (historia po restarcie - meta nie
    // przeżywa zapisu sesji, patrz komentarz modułu).
    if (msg.origin === 'human') return null;

    const text = typeof msg.content === 'string' ? msg.content : '';
    if (!text) return null;
    if (parseQuestion(text)) return 'subtask_question';
    if (startsWithAny(text, SUBTASK_HEADER_PREFIXES)) return 'subtask_notification';
    if (startsWithAny(text, ARTIFACT_HEADER_PREFIXES)) return 'artifact_summon';
    return null;
}

export function getSubTaskNotificationTaskId(msg: MachineMessageLike | null | undefined): string | null {
    if (classifyMachineMessage(msg) !== 'subtask_notification') return null;
    if (typeof msg?.subTaskId === 'string' && msg.subTaskId.trim()) return msg.subTaskId;
    const text = typeof msg?.content === 'string' ? msg.content : '';
    const id = extractSecondVar(text, SUBTASK_HEADER_KEY, ['name', 'task_id']);
    return id?.trim() || null;
}

function parseQuestion(text: string): { name: string; taskId: string; question: string } | null {
    for (const locale of LOCALES) {
        const segments = templateSegments(QUESTION_KEY, locale, ['name', 'task_id', 'text', 'sub_id', 'question_id']);
        if (segments.length !== 6 || !text.startsWith(segments[0])) continue;
        let rest = text.slice(segments[0].length);
        const values: string[] = [];
        for (let i = 1; i < segments.length; i++) {
            const boundary = segments[i];
            const end = boundary ? rest.indexOf(boundary) : rest.length;
            if (end < 0) break;
            values.push(rest.slice(0, end));
            rest = rest.slice(end + boundary.length);
        }
        if (values.length === 5 && !rest) return { name: values[0], taskId: values[1], question: values[2] };
    }
    return null;
}

/** Wyciąga wartość PIERWSZEJ zmiennej nagłówka (np. `name`/`tytul`) z realnej treści, próbując
 *  obu języków po kolei - zwraca `null`, gdy żaden wzorzec nie pasuje (treść spoza kontraktu). */
function extractFirstVar(text: string, key: string, varNames: string[]): string | null {
    for (const locale of LOCALES) {
        const segments = templateSegments(key, locale, varNames);
        const prefix = segments[0];
        const middle = segments[1];
        if (!prefix || !text.startsWith(prefix)) continue;
        const afterPrefix = text.slice(prefix.length);
        if (middle) {
            const endIdx = afterPrefix.indexOf(middle);
            if (endIdx >= 0) return afterPrefix.slice(0, endIdx);
        } else {
            const nl = afterPrefix.indexOf('\n');
            return nl >= 0 ? afterPrefix.slice(0, nl) : afterPrefix;
        }
    }
    return null;
}

/** Wyciąga wartość DRUGIEJ zmiennej nagłówka (`task_id`) z realnej treści - ten sam wzorzec co
 *  `extractFirstVar`, ale patrzy na odcinek MIĘDZY drugą i trzecią granicą szablonu
 *  (`segments[1]`..`segments[2]`). Używane wyłącznie dla identyfikatora suba w details (uwaga 2,
 *  spec A3-fix) - `extractFirstVar` sam nie rozszerzony, żeby nie zmieniać kontraktu jego
 *  jedynego dotychczasowego użycia (`name`/`tytul`). */
function extractSecondVar(text: string, key: string, varNames: [string, string]): string | null {
    for (const locale of LOCALES) {
        const segments = templateSegments(key, locale, varNames);
        const prefix = segments[0];
        const middle = segments[1];
        const suffix = segments[2];
        if (!prefix || !middle || !text.startsWith(prefix)) continue;
        const afterPrefix = text.slice(prefix.length);
        const midIdx = afterPrefix.indexOf(middle);
        if (midIdx < 0) continue;
        const afterMiddle = afterPrefix.slice(midIdx + middle.length);
        if (suffix) {
            const endIdx = afterMiddle.indexOf(suffix);
            if (endIdx >= 0) return afterMiddle.slice(0, endIdx);
        } else {
            const nl = afterMiddle.indexOf('\n');
            return nl >= 0 ? afterMiddle.slice(0, nl) : afterMiddle;
        }
    }
    return null;
}

/**
 * Wynik suba wg LINII STANU nagłówka (ta, którą `buildSubTaskNotificationText` buduje z
 * `status` przez `chat.subagent_notification.meta`/`meta_with_time` - `statusLine` to dokładnie
 * `firstParagraph(afterHeader)`, czyli to, co widok pokazuje jako `summary`), NIGDY z treści
 * wyniku (B3 fix, recenzja A3-fix). Stare `isSubtaskFailure` szukało frazy
 * `chat.subagent_notification.failed` (`"Zadanie się nie udało: "`) przez `.includes()` w CAŁEJ
 * treści razem z wynikiem suba - sub zakończony sukcesem, którego wynik tylko CYTOWAŁ tę frazę
 * (opisując wcześniejszą, już naprawioną awarię), dostawał fałszywy tytuł "padł w tle" i czerwony
 * kafelek. Porównanie tu jest z etykietami `status_error`/`status_aborted` (i18n, obie wersje
 * językowe) na SAMEJ linii stanu - treść wyniku nigdy nie jest oglądana.
 */
function subtaskOutcome(statusLine: string, meta?: unknown): 'error' | 'aborted' | 'done' {
    if (meta === 'unconfirmed' || meta === 'partial' || meta === 'empty') return meta === 'unconfirmed' ? 'done' : 'error';
    // Wartość `{{status}}` wyciągamy z szablonu słownika (obie wersje językowe, z czasem i bez),
    // a nie regexem z wpisanymi słowami: zmiana tekstu linii stanu nie może zgubić klasyfikacji.
    const statusText = extractFirstVar(statusLine, SUBTASK_META_WITH_TIME_KEY, ['status', 'seconds'])
        ?? extractFirstVar(statusLine, SUBTASK_META_KEY, ['status'])
        ?? statusLine;
    const labels = statusText.split(' · ').map((label) => label.trim());
    for (const value of ['partial', 'empty'] as const) {
        for (const locale of LOCALES) if (labels.includes(t(SUBTASK_COMPLETENESS_KEYS[value], undefined, locale))) return 'error';
    }
    for (const locale of LOCALES) {
        const errorLabel = t(SUBTASK_STATUS_ERROR_KEY, undefined, locale);
        if (errorLabel && labels.includes(errorLabel)) return 'error';
    }
    for (const locale of LOCALES) {
        const abortedLabel = t(SUBTASK_STATUS_ABORTED_KEY, undefined, locale);
        if (abortedLabel && labels.includes(abortedLabel)) return 'aborted';
    }
    return 'done';
}

/** Uwaga 8 (spec A3-fix, kosmetyka): `details` zaczynał się zawsze od DOKŁADNIE tego samego
 *  tekstu, który już siedzi w `summary` (nagłówek Tile) - powtórzenie zaraz pod nim. Ta sama
 *  reguła kształtu co `_composeTileBody` w `ToolCallDisplay.ts` (nieeksportowana stamtąd - ten
 *  moduł nie importuje bebechów `ui-components`), tu prościej: `details` i `summary` są DWOMA
 *  osobnymi polami `MachineView` (Tile pokazuje oba naraz, summary w nagłówku, details w ciele),
 *  więc wystarczy uciąć wiodący akapit `details`, gdy jest identyczny ze `summary`. */
function stripLeadingDuplicate(details: string, summary: string): string {
    if (!summary) return details;
    const idx = details.indexOf('\n\n');
    const first = idx >= 0 ? details.slice(0, idx) : details;
    if (first !== summary) return details;
    return idx >= 0 ? details.slice(idx + 2) : '';
}

/** Pierwszy akapit tekstu (do pierwszego podwójnego znaku nowej linii - separator akapitów
 *  `buildSubTaskNotificationText`/`buildSummonMessage`). */
function firstParagraph(text: string): string {
    const idx = text.indexOf('\n\n');
    return idx >= 0 ? text.slice(0, idx) : text;
}

/** Treść powiadomienia BEZ pierwszego akapitu (nagłówek - staje się `title`) i BEZ ostatniego
 *  akapitu-instrukcji dla modelu (`chat.subagent_notification.footer`, tekst STAŁY - bez
 *  placeholderów, więc porównanie `.endsWith()` jest dokładne w obu językach). */
function subtaskDetails(text: string): { afterHeader: string; details: string } {
    const firstSplit = text.indexOf('\n\n');
    let afterHeader = firstSplit >= 0 ? text.slice(firstSplit + 2) : text;
    // Informacja dla modelu trafia zaraz po stanie. Dawne wiadomości jej nie mają.
    const statusEnd = afterHeader.indexOf('\n\n');
    if (statusEnd >= 0) {
        const reportStart = statusEnd + 2;
        const notice = LOCALES.map(locale => t('subagent.report_notice', undefined, locale) + '\n\n')
            .find(prefix => afterHeader.startsWith(prefix, reportStart));
        if (notice) afterHeader = afterHeader.slice(0, reportStart) + afterHeader.slice(reportStart + notice.length);
    }
    let details = afterHeader;
    let hasReusableInstruction = false;
    for (const locale of LOCALES) {
        const footer = t(SUBTASK_FOOTER_KEY, undefined, locale);
        if (footer && details.endsWith(footer)) {
            details = details.slice(0, details.length - footer.length);
            const separator = details.match(/\n+$/)?.[0].length || 0;
            hasReusableInstruction = separator === 3 || separator === 5;
            details = details.slice(0, details.length - separator);
            break;
        }
    }
    // Instrukcja ma trzy znaki nowej linii przed stopką, albo pięć z sekcją pytania.
    if (hasReusableInstruction) {
        const lastSplit = details.lastIndexOf('\n\n');
        const lastParagraph = details.slice(lastSplit + 2);
        const isReusableInstruction = LOCALES.some(locale => {
            const [prefix, suffix] = templateSegments(SUBTASK_REUSABLE_THREAD_KEY, locale, ['sub_id']);
            if (!prefix || !suffix || !lastParagraph.startsWith(prefix) || !lastParagraph.endsWith(suffix)) return false;
            const subId = lastParagraph.slice(prefix.length, -suffix.length);
            return subId.length > 0;
        });
        if (lastSplit >= 0 && isReusableInstruction) details = details.slice(0, lastSplit);
    }
    return { afterHeader, details: details.trim() };
}

/** Wynik parsowania bloku ```json``` z `buildSummonMessage` (kształt `formatThinState`, patrz
 *  `modules/artifacts/artifactSummon.ts`) - tylko pola, które ten widok realnie czyta. */
interface ArtifactSlimItem { text?: unknown; checked?: unknown }
interface ArtifactSlimSection { heading?: unknown; text?: unknown; items?: unknown }
interface ArtifactSlim { id?: unknown; tytul?: unknown; typ?: unknown; status?: unknown; sections?: unknown }

function extractJsonBlock(text: string): ArtifactSlim | null {
    const fenced = text.match(/<vault_content source="artifact">\n([\s\S]*?)\n<\/vault_content>/);
    if (!fenced && !text.startsWith('📄 Artefakt „') && !text.startsWith('📄 Artifact "')) return null;
    // escapeUntrusted normalizuje białe znaki w znaczniku; odwrócenie nie odzyska ich oryginalnego zapisu.
    const body = fenced ? fenced[1].replace(/&lt;\/(vault_content)/gi, '</$1').replace(/&lt;(vault_content)/gi, '<$1') : text;
    const m = body.match(/```json\n([\s\S]*?)\n```/);
    if (!m) return null;
    try {
        const parsed: unknown = JSON.parse(m[1]);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

/**
 * Sekcje "✓ tekst"/"○ tekst" z `parsed.sections`, BEZ JSON-a - `lines: null` gdy nie da się ich
 * zbudować (JSON uszkodzony/brak w ogóle, ALBO sekcje puste). Wołający (`buildMachineView`)
 * składa wtedy fallback PO LUDZKU z tytułu/typu/statusu (uwaga 3, spec A3-fix) - fallback NIE
 * MOŻE być surowym nagłówkiem: `stripJsonBlock(text)` (stare zachowanie) zwracał
 * `t('artifact.summon.header', ...)` w całości, czyli `id` artefaktu ORAZ frazę akcji DLA MODELU
 * ("user: zatwierdził plan") - obie rzeczy user nie ma prawa zobaczyć w widoku (zmierzone w
 * recenzji A3: `"details":"📄 Artefakt „Plan porządków\" (art-...) - user: przywołał"`).
 */
function artifactSectionLines(text: string): { lines: string | null; artifactId: string | null; tytul: string | null; typ: string | null; status: string | null } {
    const parsed = extractJsonBlock(text);
    if (!parsed) {
        return { lines: null, artifactId: null, tytul: null, typ: null, status: null };
    }
    const sections = Array.isArray(parsed.sections) ? (parsed.sections as ArtifactSlimSection[]) : [];
    const lines: string[] = [];
    for (const section of sections) {
        if (!section || typeof section !== 'object') continue;
        if (typeof section.heading === 'string' && section.heading) lines.push(section.heading);
        if (typeof section.text === 'string' && section.text) lines.push(section.text);
        const items = Array.isArray(section.items) ? (section.items as ArtifactSlimItem[]) : [];
        for (const item of items) {
            if (!item || typeof item !== 'object') continue;
            const mark = item.checked ? '✓' : '○';
            const itemText = typeof item.text === 'string' ? item.text : '';
            lines.push(`${mark} ${itemText}`);
        }
        lines.push('');
    }
    const joined = lines.join('\n').trim();
    return {
        lines: joined || null,
        artifactId: typeof parsed.id === 'string' && ARTIFACT_ID_RE.test(parsed.id) ? parsed.id : null,
        tytul: typeof parsed.tytul === 'string' && parsed.tytul ? parsed.tytul : null,
        typ: typeof parsed.typ === 'string' ? parsed.typ : null,
        status: typeof parsed.status === 'string' ? parsed.status : null,
    };
}

/** Live metadata can disappear from session history; the retained receipt headings survive. */
function partialHasToolResults(msg: MachineMessageLike | null | undefined, text: string): boolean {
    if (typeof msg?._loopPartialHasToolResults === 'boolean') return msg._loopPartialHasToolResults;
    if (!LOCALES.some(locale => text.includes(t('agentLoop.partial_unverified', undefined, locale)))) return false;
    const statuses = LOCALES.flatMap(locale => [
        t('agentLoop.outcome_returned', undefined, locale),
        t('agentLoop.outcome_error', undefined, locale),
        t('agentLoop.outcome_unknown', undefined, locale),
    ]);
    // Kafelki zapisane przed 2.4.2 zachowują dawne brzmienie statusu.
    const legacyUnknownStatuses = ['wynik nieznany', 'outcome unknown'];
    statuses.push(...legacyUnknownStatuses);
    return text.split('\n### ').slice(1).some(block => {
        const newline = block.indexOf('\n');
        return newline >= 0 && statuses.some(status => block.slice(0, newline).endsWith(' - ' + status))
            && block.slice(newline + 1).trim().length > 0;
    });
}

/**
 * Buduje widok kafelka dla wiadomości maszynowej. `null` gdy `msg` nie klasyfikuje się w ogóle
 * (wołający powinien sprawdzić `classifyMachineMessage` pierwej, ale funkcja jest bezpieczna
 * wywołana samodzielnie - nie zakłada, że ktoś już to zrobił).
 */
export function buildMachineView(msg: MachineMessageLike | null | undefined, ctx: { t: typeof t; getTask?: (taskId: string) => unknown; getThread?: (threadId: string) => unknown }): MachineView | null {
    const kind = classifyMachineMessage(msg);
    if (!kind) return null;
    const text = typeof msg?.content === 'string' ? msg.content : '';

    if (kind === 'loop_partial') {
        const lines = text.split('\n');
        if (lines[1] === '' && LOCALES.some(locale => lines[2] === t('agentLoop.partial_header', undefined, locale))) {
            lines[2] = ctx.t('agentLoop.partial_header');
        }
        const summary = msg?._loopPartialStorageError === true ? ctx.t('chat.streaming.partial_storage_error')
            : msg?._loopPartialSynthesis === 'pending' ? ctx.t('chat.streaming.partial_pending')
                : partialHasToolResults(msg, text) ? ctx.t('agentLoop.partial_unverified') : '';
        return {
            kind, title: ctx.t('chat.streaming.partial_header'),
            summary,
            details: lines.join('\n'), status: msg?._loopPartialStorageError === true ? 'error' : 'ok',
            display: { summary, details: localizePartialDetails(text, ctx.t) },
        };
    }
    if (kind === 'subtask_question') {
        const question = parseQuestion(text);
        if (!question) return null;
        const task = ctx.getTask?.(question.taskId);
        const preview = task && typeof task === 'object' && 'taskPreview' in task && typeof task.taskPreview === 'string' ? task.taskPreview : question.taskId;
        return { kind, title: ctx.t('chat.tile.machine.question_title', { name: question.name }),
            summary: preview, details: question.question, status: 'attention',
            display: { summary: preview, details: question.question } };
    }
    if (kind === 'subtask_notification') {
        const name = extractFirstVar(text, SUBTASK_HEADER_KEY, ['name', 'task_id']) || '?';
        const { afterHeader, details } = subtaskDetails(text);
        const statusLine = firstParagraph(afterHeader);
        const outcome = subtaskOutcome(statusLine, msg?.completeness ?? (msg?.outcome as { completeness?: unknown } | undefined)?.completeness);
        // B3 fix: tytuł "padł"/"przerwany" wyłącznie z linii stanu (`outcome`), nigdy z treści
        // wyniku. Uwaga 10 (kosmetyka, spec A3-fix): `aborted` dostaje WŁASNY tytuł zamiast
        // dzielić "padł w tle" z `error` - oba nadal kolorują kafelek na czerwono (status_error
        // obu, spec-a3fix.md, blok B3).
        const title = outcome === 'error'
            ? ctx.t('chat.tile.machine.subtask_title_error', { name })
            : outcome === 'aborted'
                ? ctx.t('chat.tile.machine.subtask_aborted', { name })
                : ctx.t('chat.tile.machine.subtask_title', { name });
        // Uwaga 2 (spec A3-fix): identyfikator suba jako OSTATNIA linia details - z meta na żywo
        // (`msg.subTaskId`, dopisane obok `_subTaskNotification:true` w `chat_streaming.ts`)
        // albo, po restarcie, z drugiej zmiennej nagłówka treści.
        const metaSubTaskId = msg?.subTaskId;
        const subTaskId = (typeof metaSubTaskId === 'string' && metaSubTaskId)
            || extractSecondVar(text, SUBTASK_HEADER_KEY, ['name', 'task_id'])
            || null;
        const task = subTaskId ? ctx.getTask?.(subTaskId) : undefined;
        const taskData = task && typeof task === 'object' ? task as { draftSummary?: unknown; parentConversation?: ParentConversationMetadata; questionState?: { kind?: unknown; question?: unknown; resolution?: unknown }; result?: { question?: unknown } } : undefined;
        const taskQuestion = taskData?.questionState?.kind === 'closed'
            ? { ...(typeof taskData.questionState.question === 'object' && taskData.questionState.question !== null ? taskData.questionState.question : {}), resolution: taskData.questionState.resolution }
            : taskData?.result?.question;
        // Uwaga 8 (spec A3-fix): details nie powtarza `summary` (linia stanu) jako swój
        // pierwszy akapit - Tile już pokazuje `summary` w nagłówku.
        const dedupedDetails = stripLeadingDuplicate(details, statusLine);
        const finalDetails = subTaskId
            ? [dedupedDetails, ctx.t(SUBTASK_ID_LINE_KEY, { id: subTaskId })].filter(Boolean).join('\n')
            : dedupedDetails;
        const saved = msg?._subTaskResult;
        const structural = saved && typeof saved === 'object' ? saved as {
            draftSummary?: unknown; name?: unknown; outcome?: unknown; result?: unknown; text?: unknown; handoff?: unknown;
            partial?: unknown; partialResult?: unknown; partialText?: unknown; error?: unknown; effects?: unknown;
            thread?: unknown; question?: unknown; plan_report?: unknown; plan_summary?: unknown;
        } : null;
        const structuredOutcome = isStoredOutcome(structural?.outcome) ? structural.outcome : undefined;
        const storedResult = typeof structural?.result === 'string' ? structural.result
            : structural?.result && typeof structural.result === 'object' ? structural.result as { text?: unknown; handoff?: unknown } : null;
        const storedPartial = structural?.partial && typeof structural.partial === 'object' ? structural.partial as { text?: unknown } : null;
        const storedThread = isResultThread(structural?.thread) ? structural.thread : { kind: 'unknown' as const };
        const reusableInstruction = extractReusableSubId(text);
        const availableThread = (thread: SubTaskResultThread): SubTaskResultThread => {
            if (thread.kind !== 'reusable') return thread;
            const current = ctx.getThread?.(thread.sub_id);
            if (current && typeof current === 'object' && 'phase' in current && 'reusable' in current
                && current.phase === 'idle' && current.reusable === true) return thread;
            return { kind: 'unknown' };
        };
        const subAgentResult = structuredOutcome ? buildSubAgentResultView({
            name: typeof structural?.name === 'string' ? structural.name : name,
            draftSummary: taskData?.draftSummary ?? structural?.draftSummary,
            outcome: structuredOutcome,
            text: typeof structural?.text === 'string' ? structural.text : typeof storedResult === 'string' ? storedResult : typeof storedResult?.text === 'string' ? storedResult.text : undefined,
            handoff: typeof structural?.handoff === 'string' ? structural.handoff : storedResult && typeof storedResult === 'object' && typeof storedResult.handoff === 'string' ? storedResult.handoff : undefined,
            partialResult: typeof structural?.partialResult === 'string' ? structural.partialResult : undefined,
            partialText: typeof structural?.partialText === 'string' ? structural.partialText : typeof storedPartial?.text === 'string' ? storedPartial.text : undefined,
            error: typeof structural?.error === 'string' ? structural.error : undefined,
            effects: Array.isArray(structural?.effects) ? structural.effects as BuildSubAgentResultViewInput['effects'] : undefined,
            question: structural?.question ?? taskQuestion,
            thread: availableThread(storedThread),
        }, ctx.t) : buildParsedNotificationResult(text, name, availableThread(reusableInstruction ? { kind: 'reusable', sub_id: reusableInstruction } : { kind: 'unknown' }), ctx.t, taskQuestion);
        if (subAgentResult && taskData?.draftSummary) subAgentResult.draftSummary = taskData.draftSummary;
        const planText = isStoredPlanReport(structural?.plan_report)
            ? formatPlanSummary(structural.plan_report, ctx.t)
            : typeof structural?.plan_summary === 'string' && isPlanSummaryText(structural.plan_summary)
                ? localizePlanSummary(structural.plan_summary, ctx.t)
                : '';
        if (subAgentResult && planText) subAgentResult.notes = [...subAgentResult.notes, planText];
        const localizedDeduped = localizeNotificationDetails(dedupedDetails, ctx.t);
        const displayDetails = subTaskId
            ? [localizedDeduped, ctx.t(SUBTASK_ID_LINE_KEY, { id: subTaskId })].filter(Boolean).join('\n')
            : localizedDeduped;
        return {
            kind,
            title,
            summary: statusLine,
            details: finalDetails,
            status: outcome === 'done' ? 'ok' : 'error',
            display: { summary: localizeNotificationSummary(statusLine, ctx.t), details: displayDetails },
            ...(subAgentResult ? { subAgentResult } : {}),
            ...(taskData?.parentConversation ? { conversation: buildParentConversationView(taskData.parentConversation, ctx.t) } : {}),
        };
    }

    // artifact_summon
    const legacyTitle = text.match(/^📄 (?:Artefakt „([^\n]*?)"|Artifact [“"]([^\n]*?)[”"])(?: \([^\n]*?\))? - user:/);
    const { lines, artifactId, tytul: jsonTitle, typ, status } = artifactSectionLines(text);
    const tytul = jsonTitle || legacyTitle?.[1] || legacyTitle?.[2] || '?';
    const title = ctx.t('chat.tile.machine.artifact_title', { tytul });
    const statusLabel = status ? artifactStatusLabel(status) : '';
    const summaryParts = [typ, statusLabel].filter(Boolean);
    // Uwaga 3 (spec A3-fix): sekcje puste/JSON uszkodzony -> details po ludzku z tego, co da się
    // ustalić ("{tytul}, {typ}, {status}"), BEZ id i BEZ frazy akcji dla modelu; brak danych poza
    // tytułem -> details = sam tytuł.
    const details = lines ?? [tytul, typ, statusLabel].filter(Boolean).join(', ');
    const open: MachineViewOpen | undefined = artifactId
        ? { label: ctx.t('chat.tile.machine.open'), artifactId }
        : undefined;
    return {
        kind,
        title,
        summary: summaryParts.join(', '),
        details,
        open,
        status: 'ok',
        display: { summary: summaryParts.join(', '), details },
    };
}

function extractReusableSubId(text: string): string | null {
    const firstSplit = text.indexOf('\n\n');
    let details = firstSplit >= 0 ? text.slice(firstSplit + 2) : text;
    const footer = LOCALES.map(locale => t(SUBTASK_FOOTER_KEY, undefined, locale)).find(value => value && details.endsWith(value));
    if (!footer) return null;
    details = details.slice(0, -footer.length);
    const separator = details.match(/\n+$/)?.[0].length || 0;
    if (separator !== 3 && separator !== 5) return null;
    const withoutSeparator = details.slice(0, -separator);
    const lastParagraph = withoutSeparator.slice(withoutSeparator.lastIndexOf('\n\n') + 2);
    for (const locale of LOCALES) {
        const [prefix, suffix] = templateSegments(SUBTASK_REUSABLE_THREAD_KEY, locale, ['sub_id']);
        if (!prefix || !suffix || !lastParagraph.startsWith(prefix) || !lastParagraph.endsWith(suffix)) continue;
        const id = lastParagraph.slice(prefix.length, -suffix.length).trim();
        if (id) return id;
    }
    return null;
}

function buildParsedNotificationResult(text: string, name: string, thread: SubTaskResultThread, translate: typeof t, taskQuestion?: unknown): SubAgentResultView | undefined {
    const { afterHeader, details: userDetails } = subtaskDetails(text);
    const statusLine = firstParagraph(afterHeader);
    const matchEnd = (keys: string[]): string | undefined => keys.find(key => LOCALES.some(locale => statusLine.includes(translate(key, undefined, locale))));
    const completeness = matchEnd(['chat.subagent_notification.completeness_unconfirmed', 'chat.subagent_notification.completeness_partial', 'chat.subagent_notification.completeness_empty']);
    const completionValue = completeness?.endsWith('unconfirmed') ? 'unconfirmed' : completeness?.endsWith('partial') ? 'partial' : 'empty';
    const endKinds = [
        ['chat.subagent_notification.end_finished', { kind: 'finished' }],
        ['chat.subagent_notification.end_iteration_limit', { kind: 'limit', reason: 'iteration-limit' }],
        ['chat.subagent_notification.end_synthesis_budget', { kind: 'limit', reason: 'synthesis-budget' }],
        ['chat.subagent_notification.end_uncertain', { kind: 'uncertain' }],
        ['chat.subagent_notification.end_stopped_user', { kind: 'stopped', by: 'user' }],
        ['chat.subagent_notification.end_stopped_lead', { kind: 'stopped', by: 'lead' }],
        ['chat.subagent_notification.end_stopped_system', { kind: 'stopped', by: 'system' }],
        ['chat.subagent_notification.end_timeout', { kind: 'timeout' }],
        ['chat.subagent_notification.end_failed_work', { kind: 'failed', stage: 'work' }],
        ['chat.subagent_notification.end_failed_synthesis', { kind: 'failed', stage: 'synthesis' }],
    ] as const;
    const end = endKinds.find(([key]) => LOCALES.some(locale => statusLine.includes(translate(key, undefined, locale))))?.[1];
    if (!end || !completeness) return undefined;
    let body = userDetails.slice(userDetails.indexOf('\n\n') + 2).trim();
    const emptyText = LOCALES.map(locale => translate('chat.subagent_notification.empty_result', undefined, locale));
    const boilerplate = [
        ...LOCALES.flatMap(locale => ['chat.subagent_notification.partial', 'chat.subagent_notification.partial_heading'].map(key => translate(key, undefined, locale))),
        ...LOCALES.map(locale => translate('chat.subagent_notification.unconfirmed', undefined, locale)),
        ...emptyText,
    ];
    // Po restarcie brak strukturalnego _subTaskResult. Zachowujemy więc body jako tekst
    // i odtwarzamy wyłącznie stan z jego dedykowanej linii systemowej. Treść może cytować
    // przykłady błędów lub efektów, więc nie klasyfikujemy akapitów jako dane.
    let openQuestion: string | undefined;
    let questionResolution: 'no-answer' | 'cancelled' = 'no-answer';
    const footerBoundary = LOCALES.some(locale => {
        const footer = translate(SUBTASK_FOOTER_KEY, undefined, locale);
        return text.endsWith(`\n\n\n\n${footer}`) || text.endsWith(`\n\n\n\n\n${footer}`);
    });
    if (completionValue !== 'unconfirmed' && footerBoundary) {
        let digitsStart = body.length - 1;
        if (body.endsWith(']')) {
            while (digitsStart > 0 && body.length - digitsStart <= 16 && body.charCodeAt(digitsStart - 1) >= 48 && body.charCodeAt(digitsStart - 1) <= 57) digitsStart--;
        }
        const closingPrefix = '\n[/SUBTASK_QUESTION ';
        const contentEnd = digitsStart - closingPrefix.length;
        const digits = body.slice(digitsStart, -1);
        const length = body.endsWith(']') && digits && body.slice(contentEnd, digitsStart) === closingPrefix ? Number(digits) : NaN;
        const contentStart = contentEnd - length;
        const header = '\n\n[SUBTASK_QUESTION]\n';
        const marker = contentStart - header.length;
        if (Number.isSafeInteger(length) && length >= 0 && marker >= 0 && body.slice(marker, contentStart) === header) {
            const content = body.slice(contentStart, contentEnd);
            for (const locale of LOCALES) for (const resolution of ['no-answer', 'cancelled'] as const) {
                const reason = translate(resolution === 'no-answer' ? 'chat.subagent_notification.question_no_answer' : 'chat.subagent_notification.question_cancelled', undefined, locale);
                const [prefix, suffix] = templateSegments('chat.subagent_notification.question', locale, ['reason', 'question']).slice(1);
                const start = reason + prefix;
                if (content.startsWith(start) && (!suffix || content.endsWith(suffix))) {
                    openQuestion = content.slice(start.length, suffix ? -suffix.length : undefined);
                    questionResolution = resolution;
                    body = body.slice(0, marker);
                    break;
                }
            }
        }
    }
    const paragraphs = body.split('\n\n').map(part => part.trim()).filter(Boolean);
    const extraNotes: string[] = [];
    const materialParts: string[] = [];
    for (const part of paragraphs) {
        if (isPlanSummaryText(part)) {
            extraNotes.push(localizePlanSummary(part, translate));
            continue;
        }
        const draft = localizeDraftLine(part, translate);
        if (draft !== null) {
            if (completionValue === 'empty') extraNotes.push(draft);
            else materialParts.push(draft);
            continue;
        }
        const effect = localizeEffectLine(part, translate);
        if (effect !== null) {
            if (completionValue === 'empty') extraNotes.push(effect);
            else materialParts.push(effect);
            continue;
        }
        if (boilerplate.includes(part)) continue;
        if (LOCALES.some(locale => part === translate('chat.subagent_notification.undelivered', undefined, locale))) {
            (completionValue === 'empty' ? extraNotes : materialParts).push(translate('chat.subagent_notification.undelivered'));
            continue;
        }
        materialParts.push(localizeTruncatedTail(part, translate));
    }
    const material = completionValue === 'empty' ? '' : materialParts.join('\n\n').trim();
    let error: string | undefined;
    if (completionValue === 'empty' && end.kind === 'failed') {
        for (const locale of LOCALES) {
            const [prefix, suffix] = templateSegments('chat.subagent_notification.failed', locale, ['error']);
            const paragraph = body.split('\n\n').find(part => part.startsWith(prefix) && part.endsWith(suffix));
            if (paragraph) {
                const rawError = paragraph.slice(prefix.length, suffix ? -suffix.length : undefined).trim();
                const knownErr = localizeKnownLabel(rawError, ['chat.subagent_notification.unknown_error'], translate);
                error = knownErr !== rawError ? knownErr : screenExactText(rawError);
                break;
            }
        }
    }
    const view = buildSubAgentResultView({ name, outcome: { end, completeness: completionValue, hasAnswer: completionValue === 'unconfirmed', hasMaterial: !!material, effects: [] },
        text: material, error, thread, question: openQuestion === undefined ? taskQuestion : { text: openQuestion, resolution: { kind: questionResolution } } }, translate);
    return extraNotes.length ? { ...view, notes: [...view.notes, ...extraNotes] } : view;
}
