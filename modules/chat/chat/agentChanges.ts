/**
 * Co się dzieje z otwartą rozmową, gdy jej agent znika, wraca albo zmienia nazwę.
 *
 * Rozmowa usuniętego agenta zostaje do przeczytania: nic nie wysyła, nie kolejkuje, nie streszcza i nie zapisuje.
 * O tym, czy agent jest, rozstrzyga zawsze menedżer (`isAgentGone`), a nie zapamiętany stan zakładki: po synchronizacji
 * plik agenta potrafi wrócić.
 */
import { Notice } from 'obsidian';
import { t } from '../../../core/i18n/index.js';
import { log } from '../../../core/utils/Logger.js';
import { _freeTabId, _stopTabWork, _tabKey } from './chat_tabs.js';
import type { ChatTab, ChatViewLike } from './chatViewShape.js';
import { idlePlaceholder } from './inputLifecycle.js';
import { conversationFile } from './conversationFile.js';
import { goneAgentName } from '../conversationAgent.js';
import { leaveEdit } from './sendDraft.js';

/** Zakładki, których pracę już zatrzymaliśmy, bo zniknął ich agent. */
const stopped = new WeakSet<ChatTab>();

/** Rozmowa usuniętego agenta nie przyjmuje zmian. `true` = odmowa, user wie dlaczego. */
export function refuseWithoutAgent(view: ChatViewLike): boolean {
    const agent = goneAgentName(view);
    if (!agent) return false;
    new Notice(t('chat.agent_gone.refused', { agent }), 8000);
    return true;
}

/** Zdanie nad polem i pole tylko do kopiowania. Reszty (guziki rzędu, ponowienie, edycja) pilnuje CSS i {@link refuseWithoutAgent}. */
export function showAgentState(view: ChatViewLike): void {
    if (!view._agentGoneBar || !view.input_area) return;
    const agent = goneAgentName(view);
    const wasGone = view.input_area.readOnly;
    view.container.classList.toggle('is-agent-gone', !!agent);
    view._agentGoneBar.textContent = agent ? t('chat.agent_gone.bar', { agent }) : '';
    view.input_area.readOnly = !!agent;
    // Spacja, a nie pusty tekst: po niej CSS poznaje puste pole i je chowa. Zostaje tylko pole z tekstem do skopiowania.
    if (agent) view.input_area.placeholder = ' ';
    else if (wasGone) view.input_area.placeholder = idlePlaceholder();
    if (!agent) return;
    view._popover?.close('done');
    view._showInputField();
}

const windowOf = (view: ChatViewLike, tab: ChatTab) => tab.isActive ? view.rollingWindow : view._agentStates.get(_tabKey(tab))?.rollingWindow;

/** Agent, który ma teraz plik tej rozmowy: na innym urządzeniu zmieniono mu nazwę. Rozmowę rozpoznaje epoka z pliku. */
async function findRenamedAgent(view: ChatViewLike, tab: ChatTab): Promise<string | null> {
    const file = tab.sessionPath?.split('/').pop(), manager = view.plugin?.agentManager;
    if (!file || !tab.sessionEpoch || !manager) return null;
    for (const agent of manager.getAllAgents()) {
        const memory = manager.getAgentMemory(agent.name), path = memory && `${memory.paths.sessionsActive}/${file}`;
        if (!path || path === tab.sessionPath || !await memory.vault.adapter.exists(path)) continue;
        if ((await memory.loadActiveSession(path)).metadata.epoch === tab.sessionEpoch) return agent.name;
    }
    return null;
}

/** Po każdej zmianie listy agentów: zatrzymaj rozmowy bez agenta, a tym, których agent wrócił, oddaj pamięć. */
export function followAgentList(view: ChatViewLike): void {
    const manager = view.plugin?.agentManager;
    if (!manager?.isAgentGone) return;
    for (const tab of [...view.chatTabs]) {
        const window = windowOf(view, tab);
        if (!manager.isAgentGone(tab.agentName)) {
            if (stopped.delete(tab) && tab.isActive) selectAgent(view, tab);
            continue;
        }
        // Przed zatrzymaniem pracy: oddana kolejka ma wejść do pola, a nie czekać na koniec edycji.
        if (tab.isActive) leaveEdit(view);
        if (!stopped.has(tab) && window) {
            stopped.add(tab);
            log.info('Chat', `Agent zakładki "${tab.agentName}" zniknął: zatrzymuję jej pracę`);
            window.cancelCompression?.();
            _stopTabWork.call(view, tab, _tabKey(tab), window);
        }
        void findRenamedAgent(view, tab).then(name => {
            if (name && view.chatTabs.includes(tab) && manager.isAgentGone(tab.agentName)) moveTab(view, tab, name);
        }).catch((error: unknown) => { log.warn('Chat', 'Renamed agent could not be recognized:', error); });
    }
}

/** Agent i jego pamięć mają wskazywać rozmowę, która jest na wierzchu. */
function selectAgent(view: ChatViewLike, tab: ChatTab): void {
    const manager = view.plugin?.agentManager, agent = manager?.getAgent(tab.agentName);
    if (!manager || !agent) return;
    if (manager.getActiveAgent() !== agent) manager.switchAgent(agent.name);
    manager.getAgentMemory(agent.name)?.setActiveSessionIdentity(tab.sessionPath || null, tab.sessionEpoch ?? null);
}

/** Zmiana nazwy we wtyczce. Rozmowa idzie z agentem, także ta z trwającą odpowiedzią. */
export function followAgentRename(view: ChatViewLike, from: string, to: string): void {
    for (const tab of view.chatTabs) if (tab.agentName === from) moveTab(view, tab, to);
}

function moveTab(view: ChatViewLike, tab: ChatTab, agentName: string): void {
    // Edycja nie przeżywa zmiany tożsamości rozmowy: kończy się jawnie, a poprawka i odłożony szkic zostają w polu.
    if (tab.isActive) leaveEdit(view);
    const memory = view.plugin?.agentManager?.getAgentMemory(agentName) ?? null, window = windowOf(view, tab);
    const previousKey = _tabKey(tab), previousPath = tab.sessionPath, previousName = tab.agentName;
    const file = previousPath?.split('/').pop();
    const path = file && memory ? `${memory.paths.sessionsActive}/${file}` : previousPath;
    if (previousPath) tab.formerSessions = [...tab.formerSessions ?? [], { agentName: previousName, sessionPath: previousPath }];
    // Nową nazwę mogła już mieć zakładka agenta, którego usunięto.
    if (previousKey === previousName) tab.sessionId = _freeTabId.call(view, agentName, tab);
    else if (tab.sessionId && tab.sessionId === previousPath) tab.sessionId = path;
    tab.agentName = agentName;
    tab.sessionPath = path;
    stopped.delete(tab);
    const state = view._agentStates.get(previousKey), key = _tabKey(tab);
    if (state && key !== previousKey) {
        view._agentStates.delete(previousKey);
        view._agentStates.set(key, state);
    }
    for (const turn of [...view._streamCtxMap.values(), ...view._preparingTurns.values()]) if (turn.tab === tab) turn.followAgent?.(agentName, memory, path ?? '');
    if (tab.isActive) selectAgent(view, tab);
    // Folder pamięci przeniesiono kopią: to, co rozmowa dopisała w tym czasie, zostało w starym.
    if (window?.messages.length && path && memory) {
        conversationFile(window).refused();
        void view.completeSessionFile(agentName, window, { path, epoch: tab.sessionEpoch ?? null })
            .catch((error: unknown) => { log.warn('Chat', 'Conversation file waits after the agent was renamed:', error); });
    }
    if (view._tabBarContainer) view._renderTabBar(view._tabBarContainer);
    view._renderSubTaskStrip?.();
    view._refreshComposer?.();
}
