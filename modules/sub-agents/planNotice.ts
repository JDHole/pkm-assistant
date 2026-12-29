import { t, tm } from '../../core/i18n/index.js';
import type { PlanReport, PlanTaskState } from './DelegationPlan.js';
import type { SubTask } from './SubTaskRegistry.js';

type Translate = typeof t;
const LOCALES = ['pl', 'en'] as const;
const SENTINEL = '\u0000PLAN_VAR_';

const STATE_LABEL_KEYS = {
    waiting: 'chat.substrip.plan_waiting',
    blocked: 'chat.substrip.plan_blocked',
    queued: 'chat.substrip.state_queued',
    running: 'chat.substrip.state_running',
    finished: 'chat.substrip.state_done',
    'failed:error': 'chat.substrip.state_partial_error',
    'failed:timeout': 'chat.substrip.state_partial_timeout',
    'failed:aborted': 'chat.subagent_notification.status_aborted',
    'failed:no-answer': 'chat.subagent_notification.question_no_answer',
    'failed:incomplete': 'chat.substrip.state_partial_incomplete',
} as const;

function templateSegments(key: string, locale: 'pl' | 'en', varNames: readonly string[]): string[] {
    const params: Record<string, string> = {};
    varNames.forEach((name, index) => { params[name] = `${SENTINEL}${index}\u0000`; });
    const rendered = t(key, params, locale);
    const segments: string[] = [];
    let rest = rendered;
    for (let index = 0; index < varNames.length; index++) {
        const marker = `${SENTINEL}${index}\u0000`;
        const at = rest.indexOf(marker);
        if (at < 0) { segments.push(rest); return segments; }
        segments.push(rest.slice(0, at));
        rest = rest.slice(at + marker.length);
    }
    segments.push(rest);
    return segments;
}

function matchTemplate(text: string, key: string, varNames: readonly string[]): Record<string, string> | null {
    for (const locale of LOCALES) {
        const segments = templateSegments(key, locale, varNames);
        if (segments.length !== varNames.length + 1) continue;
        if (varNames.length === 0) {
            if (text === segments[0]) return {};
            continue;
        }
        if (!text.startsWith(segments[0])) continue;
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

function stateLabelKey(state: PlanTaskState): string {
    return state.kind === 'failed' ? STATE_LABEL_KEYS[`failed:${state.reason}`] : STATE_LABEL_KEYS[state.kind];
}

function stateLabelParams(state: PlanTaskState): Record<string, string> | undefined {
    if (state.kind === 'waiting') return { ids: state.pending.map(d => d.nodeId).join(', ') };
    if (state.kind === 'blocked') return { ids: state.causes.map(d => d.nodeId).join(', ') };
    return undefined;
}

export function planStateLabel(state: PlanTaskState, translate: Translate = tm): string {
    const params = stateLabelParams(state);
    return params ? translate(stateLabelKey(state), params) : translate(stateLabelKey(state));
}

function localizeStateText(text: string, translate: Translate): string {
    for (const key of new Set(Object.values(STATE_LABEL_KEYS))) {
        const params = matchTemplate(text, key, key === STATE_LABEL_KEYS.waiting || key === STATE_LABEL_KEYS.blocked ? ['ids'] : []);
        if (params) return translate(key, params);
    }
    return text;
}

/** Lokalizuje tekst tabeli planu w języku interfejsu, nie ruszając identyfikatorów węzłów. */
export function localizePlanSummary(summary: string, translate: Translate): string {
    return summary.split('\n').map(line => {
        if (LOCALES.some(locale => line === t('chat.subagent_notification.plan_columns', undefined, locale))) {
            return translate('chat.subagent_notification.plan_columns');
        }
        if (LOCALES.some(locale => line === t('chat.subagent_notification.plan_complete', undefined, locale))) {
            return translate('chat.subagent_notification.plan_complete');
        }
        const heading = matchTemplate(line, 'chat.subagent_notification.plan_heading', ['id']);
        if (heading) return translate('chat.subagent_notification.plan_heading', heading);
        const row = /^\| (.+) \| (.+) \|$/.exec(line);
        if (row) return `| ${row[1]} | ${localizeStateText(row[2], translate)} |`;
        return line;
    }).join('\n');
}

/** Czy akapit jest tabelą planu zbudowaną przez `buildPlanNotice` (w dowolnym języku). */
export function isPlanSummaryText(text: string): boolean {
    const lines = text.split('\n');
    if (lines.length < 3) return false;
    if (!matchTemplate(lines[0], 'chat.subagent_notification.plan_heading', ['id'])) return false;
    return LOCALES.some(locale => lines[1] === t('chat.subagent_notification.plan_columns', undefined, locale));
}

export function formatPlanSummary(report: PlanReport, translate: Translate = tm): string {
    const lines = [translate('chat.subagent_notification.plan_heading', { id: report.planId }),
        translate('chat.subagent_notification.plan_columns'), '| --- | --- |',
        ...report.nodes.map(node => `| ${node.nodeId} | ${planStateLabel(node.state, translate)} |`)];
    if (report.complete) lines.push(translate('chat.subagent_notification.plan_complete'));
    return lines.join('\n');
}

/** Shared by lead delivery and the parent's inbox. Never truncate the state table with material. */
export function buildPlanNotice(task: SubTask) {
    if (!task.plan || !task.planReport) return undefined;
    const report = task.planReport;
    return { plan: task.plan, plan_report: report, plan_complete: report.complete, plan_summary: formatPlanSummary(report) };
}
