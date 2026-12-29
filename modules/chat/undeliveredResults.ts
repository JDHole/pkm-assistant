/**
 * Wyniki pomocników, których prowadzący nie dostał: po ponownym wczytaniu rozmowy wracają do kolejki notifiera, a przy
 * archiwizacji trafiają do pliku archiwum. Kolejka żyje w pamięci, więc bez tego gotowa praca przepadała z zamknięciem.
 *
 * Historia biegów nie mówi, czy bieg był w tle, i nie może: starsza wtyczka odrzuca rekord z nieznanym polem. Mówi o tym
 * pokwitowanie narzędzia w rozmowie. Bieg blokujący go nie ma, bo oddał wynik od razu.
 */
import { readPartialReceipt } from '../memory/index.js';
import type { AgentMemory } from '../memory/index.js';
import type { SubTask, SubTaskNotifier, SubTaskRegistry } from '../sub-agents/index.js';
import { t } from '../../core/i18n/index.js';
import { buildSubTaskResultDelivery } from './chat/subTaskResultDelivery.js';

export interface SubResultRuntime { subTaskRegistry?: SubTaskRegistry | null; subTaskNotifier?: SubTaskNotifier | null }
/** `former` = ta sama rozmowa pod adresem sprzed zmiany nazwy agenta. */
interface Conversation { agentName: string; sessionPath: string; sessionEpoch?: string | null; former?: readonly Pick<Conversation, 'agentName' | 'sessionPath'>[] }
type Parsed = Awaited<ReturnType<AgentMemory['loadActiveSession']>>;

/**
 * Biegi przyjęte do pracy w tle według pokwitowań w rozmowie: wynik narzędzia, a gdy Stop przerwał rundę, zanim trafił do
 * pliku, jego podgląd w paragonie tury. Tekstem, nie JSON-em, bo podgląd bywa ucięty. Usunięte zlecenie już tu nie stoi.
 */
export function backgroundRunIds(messages: Parsed['messages']): Set<string> {
    const ids = new Set<string>();
    for (const { role, content } of messages) {
        if (role !== 'tool' && !(role === 'system' && readPartialReceipt(content))) continue;
        for (const section of content.split(/^### /m)) {
            const start = section.search(/"started":\s*true/);
            if (start < 0) continue;
            // Lista za `completed_results` to biegi, których wynik narzędzie oddało od razu.
            for (const [, id] of section.slice(start).split('"completed_results"')[0].matchAll(/"task_id":\s*"([^"]+)"/g)) ids.add(id);
        }
    }
    return ids;
}

/** Ostatnia tura urwała się, a człowiek jeszcze nic po niej nie napisał. */
function lastTurnInterrupted(messages: Parsed['messages']): boolean {
    const asked = messages.map(message => message.role).lastIndexOf('user');
    return messages.slice(asked + 1).some(({ role, content }) => role === 'system' && readPartialReceipt(content)?.closesWithAnswer === false);
}

const isOver = (task: SubTask) => task.status !== 'running' && task.status !== 'waiting';

/** Bieg urwany przez zamknięcie, a nie skończony ani zatrzymany przez kogoś; razem z nim blokada, którą spowodował. */
function cutByClosing(task: SubTask | undefined, registry: SubTaskRegistry): boolean {
    if (!task) return false;
    if (task.plan?.state.kind === 'blocked') return task.plan.state.causes.some(cause => cutByClosing(registry.getTask(cause.runId), registry));
    return !!task.interruptedByRestart || task.outcome?.end.kind === 'stopped' && task.outcome.end.by === 'system';
}

/** Po `importHistory`: niedoręczone wyniki tej rozmowy wchodzą do kolejki, z której odbiera je zwykła dostawa. */
export function requeueUndelivered({ subTaskRegistry: registry, subTaskNotifier: notifier }: SubResultRuntime, parsed: Parsed, started: ReadonlySet<string>): void {
    // Nierozwiązany konflikt nie przyjmie zapisu, więc dostawa ponawiałaby się bez końca.
    if (!registry || !notifier?.requeue || parsed.conflict) return;
    const delivered = new Set(parsed.deliveredResults);
    const interrupted = lastTurnInterrupted(parsed.messages);
    const owed = [...started].flatMap(id => registry.getTask(id) ?? [])
        .filter(task => !delivered.has(task.id) && isOver(task) && !cutByClosing(task, registry))
        .sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0));
    for (const task of owed) {
        if (!notifier.requeue(task)) continue;
        // Po Stopie wynik czeka na wiadomość człowieka. Znacznik z tego uruchomienia: każda następna tura jest po nim.
        const { end } = task.outcome ?? {};
        if (interrupted || end?.kind === 'stopped' && end.by === 'user') task.userStopSeq ??= registry.issueTurnStartSequence();
    }
}

/**
 * Wyniki tej rozmowy do dopisania w archiwum. O tym, które prowadzący już dostał, rozstrzyga plik
 * (`AgentMemory.archiveActiveSession`), więc tu są wszystkie z tła.
 */
export function resultsForArchive({ subTaskRegistry: registry, subTaskNotifier: notifier }: SubResultRuntime, owner: Conversation): { runId: string; text: string }[] {
    if (!registry?.list) return [];
    const waiting = notifier?.pending() ?? [];
    const footer = t('chat.subagent_notification.footer');
    return [...new Map([...registry.list(), ...waiting].map(task => [task.id, task])).values()]
        .filter(task => task.background === true && task.parentId === undefined && isOver(task)
            && [owner, ...owner.former ?? []].some(({ agentName, sessionPath }) => task.origin?.agentName === agentName && task.origin.sessionPath === sessionPath)
            && (!owner.sessionEpoch || !task.origin?.sessionEpoch || task.origin.sessionEpoch === owner.sessionEpoch)
            && (waiting.includes(task) || !cutByClosing(task, registry) || !!(task.result?.text || task.partial?.text)))
        .map(task => {
            const { text } = buildSubTaskResultDelivery(task, registry, 0);
            // Stopka każe modelowi działać, a w archiwum nikt już tego nie zrobi.
            const said = text.endsWith(footer) ? text.slice(0, -footer.length).trimEnd() : text;
            // Powiadomienie o biegu bez wyniku pomija jego ostatnie słowa, a to jest ich jedyna kopia.
            const work = task.outcome?.completeness === 'empty' ? task.result?.handoff || task.result?.text : '';
            return { runId: task.id, text: [t('chat.subagent_notification.undelivered'), said, work].filter(Boolean).join('\n\n') };
        });
}
