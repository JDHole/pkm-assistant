import { tm } from '../../core/i18n/index.js';
import type { PlanTaskState } from './DelegationPlan.js';
import type { SubTask } from './SubTaskRegistry.js';

function stateLabel(state: PlanTaskState): string {
    switch (state.kind) {
        case 'waiting': return tm('chat.substrip.plan_waiting', { ids: state.pending.map(d => d.nodeId).join(', ') });
        case 'blocked': return tm('chat.substrip.plan_blocked', { ids: state.causes.map(d => d.nodeId).join(', ') });
        case 'queued': return tm('chat.substrip.state_queued');
        case 'running': return tm('chat.substrip.state_running');
        case 'finished': return tm('chat.substrip.state_done');
        case 'failed': {
            switch (state.reason) {
                case 'error': return tm('chat.substrip.state_partial_error');
                case 'timeout': return tm('chat.substrip.state_partial_timeout');
                case 'aborted': return tm('chat.subagent_notification.status_aborted');
                case 'no-answer': return tm('chat.subagent_notification.question_no_answer');
                case 'incomplete': return tm('chat.substrip.state_partial_incomplete');
                default: { const exhaustive: never = state.reason; return exhaustive; }
            }
        }
        default: { const exhaustive: never = state; return exhaustive; }
    }
}

/** Shared by lead delivery and the parent's inbox. Never truncate the state table with material. */
export function buildPlanNotice(task: SubTask) {
    if (!task.plan || !task.planReport) return undefined;
    const report = task.planReport;
    const lines = [tm('chat.subagent_notification.plan_heading', { id: report.planId }),
        tm('chat.subagent_notification.plan_columns'), '| --- | --- |',
        ...report.nodes.map(node => `| ${node.nodeId} | ${stateLabel(node.state)} |`)];
    if (report.complete) lines.push(tm('chat.subagent_notification.plan_complete'));
    return { plan: task.plan, plan_report: report, plan_complete: report.complete, plan_summary: lines.join('\n') };
}
