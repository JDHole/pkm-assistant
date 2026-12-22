/**
 * Zużycie subagentów w liczniku rozmowy: każdy bieg raz, niezależnie od tego, którędy wrócił.
 *
 * O końcu biegu mówi rejestr, także dla biegów w tle i subów zleconych przez suby. Wynik narzędzia i
 * doręczenie z kolejki to drugie wejścia: na bieg skończony przy zamkniętym czacie albo hosta bez rejestru.
 */
import { countTokens } from '../../../core/index.js';
import type { TokenTracker } from '../../../core/index.js';
import type { SubTask } from '../../sub-agents/index.js';
import { _tabKey } from './chat_tabs.js';
import type { ChatViewLike } from './chatViewShape.js';
import { matchTabForOrigin } from './subTaskNotification.js';

type Usage = { prompt_tokens?: number; completion_tokens?: number };

/** Wynik blokującej delegacji; lista zadań niesie wyniki w `results`. */
export interface DelegationResult {
    success?: boolean;
    started?: boolean;
    result?: unknown;
    aspect?: string;
    aspect_type?: string;
    usage?: unknown;
    tool_call_details?: Array<{ resultPreview?: string }>;
    results?: unknown;
}

interface Ledger {
    runs: Set<string>;
    /**
     * Wynik narzędzia nie niesie numeru biegu, więc bieg, na który tura czekała, parujemy po nazwie suba.
     * Dodatnio: policzone z rejestru, wynik narzędzia jeszcze nie przyszedł. Ujemnie: odwrotnie.
     */
    awaited: Map<string, number>;
}
const ledgers = new WeakMap<TokenTracker, Ledger>();
const DEFAULT_ROLE = 'researcher';

function ledgerOf(tracker: TokenTracker): Ledger {
    let ledger = ledgers.get(tracker);
    if (!ledger) ledgers.set(tracker, ledger = { runs: new Set(), awaited: new Map() });
    return ledger;
}

/** `true` = druga strona pary już ten bieg policzyła. */
function alreadyPaired(ledger: Ledger, name: string, side: 1 | -1): boolean {
    const balance = ledger.awaited.get(name) ?? 0;
    ledger.awaited.set(name, balance + side);
    return balance * side < 0;
}

/** Liczby od dostawcy, a gdy ich nie podał, szacunek z tego, co widać. Zero z szacunku znaczy „nie wiadomo". */
function record(tracker: TokenTracker, role: string, usage: Usage | null | undefined, sent: string, received: string): void {
    const input = usage?.prompt_tokens || 0, output = usage?.completion_tokens || 0;
    tracker.record(role, input || countTokens(sent), output || countTokens(received), { estimated: !input || !output });
}

export function countFinishedRun(tracker: TokenTracker | null | undefined, task: SubTask): void {
    if (!tracker) return;
    const ledger = ledgerOf(tracker);
    if (ledger.runs.has(task.id)) return;
    ledger.runs.add(task.id);
    const usage = [task.result?.usage, task.partial?.usage].find(item => (item as Usage | null | undefined)?.prompt_tokens) as Usage | undefined;
    // Odmowa przed startem: model nie dostał nic, więc zero jest prawdą.
    if (!usage && !task.steps.length) return;
    if (task.background !== true && task.parentId === undefined && alreadyPaired(ledger, task.name, 1)) return;
    record(tracker, DEFAULT_ROLE, usage, task.taskPreview ?? '', task.result?.text || task.partial?.text || '');
}

/** @returns `true`, gdy licznik się zmienił */
export function countDelegationResult(tracker: TokenTracker | null | undefined, result: DelegationResult, task: string): boolean {
    if (!tracker) return false;
    let counted = false;
    const list = Array.isArray(result.results) ? result.results as DelegationResult[] : [result];
    for (const item of list) {
        // Bez liczb i bez wyniku nie ma czego szacować: bieg zgłosi rejestr, gdy naprawdę się skończy.
        if (!item || item.started === true || (!item.success && !(item.usage as Usage | null)?.prompt_tokens)) continue;
        if (item.aspect && alreadyPaired(ledgerOf(tracker), item.aspect, -1)) continue;
        record(tracker, item.aspect_type || DEFAULT_ROLE, item.usage as Usage | null,
            task + (item.tool_call_details ?? []).map(detail => detail.resultPreview || '').join(''),
            typeof item.result === 'string' ? item.result : '');
        counted = true;
    }
    return counted;
}

function ownerTab(view: ChatViewLike, task: SubTask) {
    return matchTabForOrigin(view.chatTabs, { ...task.origin, agentName: task.origin?.agentName || task.agentName }, _tabKey);
}

/** Zdarzenie rejestru: dopisz bieg do rozmowy, która go zleciła, także tej w tle. */
export function countRunForOwner(view: ChatViewLike, task: SubTask): void {
    const tab = ownerTab(view, task);
    if (!tab) return;
    countFinishedRun(tab.isActive ? view.tokenTracker : view._agentStates.get(_tabKey(tab))?.tokenTracker, task);
    if (tab.isActive) view._updateTokenPanel();
}

/** Suby tej rozmowy, które jeszcze pracują: ich zużycia nikt teraz nie zna. */
export function subsAtWork(view: Pick<ChatViewLike, 'chatTabs' | 'plugin'>): boolean {
    const tab = view.chatTabs?.find(item => item.isActive);
    return !!tab && (view.plugin?.subTaskRegistry?.list?.() ?? [])
        .some(task => task.status === 'running' && ownerTab(view as ChatViewLike, task) === tab);
}
