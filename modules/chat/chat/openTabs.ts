/**
 * Które zakładki stały na tym urządzeniu, w jakiej kolejności i która była na wierzchu.
 *
 * W pamięci lokalnej, nie w pliku sesji: drugie urządzenie ma własne zakładki. O tym, które rozmowy wracają,
 * rozstrzyga odtwarzanie sesji; tu jest tylko ich układ. Wyjątkiem są puste rozmowy: nie mają pliku, więc zna je tylko ten zapis.
 */
import { TokenTracker } from '../../../core/index.js';
import { log } from '../../../core/utils/Logger.js';
import { isSessionViewAlive } from '../sessionViewLifecycle.js';
import { flushDeviceStorage } from '../flushDeviceStorage.js';
import { isSameConversation } from '../unsentStore.js';
import type { UnsentOwner } from '../unsentStore.js';
import { _freeTabId, _tabKey } from './chat_tabs.js';
import type { ChatTab, ChatViewLike } from './chatViewShape.js';

interface OpenTab extends UnsentOwner { active: boolean }

export const OPEN_TABS_STORAGE_KEY = 'pkm-assistant.open-tabs';

function readOpenTabs(view: ChatViewLike): OpenTab[] {
    try {
        const raw: unknown = view.app?.loadLocalStorage?.(OPEN_TABS_STORAGE_KEY);
        if (!Array.isArray(raw)) return [];
        return raw.flatMap((item: unknown): OpenTab[] => {
            if (!item || typeof item !== 'object' || !('agent' in item) || typeof item.agent !== 'string') return [];
            return [{
                agent: item.agent, active: 'active' in item && item.active === true,
                path: 'path' in item && typeof item.path === 'string' && item.path ? item.path : null,
                epoch: 'epoch' in item && typeof item.epoch === 'string' && item.epoch ? item.epoch : null,
            }];
        });
    } catch {
        return [];
    }
}

type TabIdentity = Pick<ChatTab, 'agentName' | 'sessionPath' | 'sessionEpoch'>;

const isTab = (entry: OpenTab, tab: TabIdentity): boolean => tab.sessionPath
    ? isSameConversation(entry, { path: tab.sessionPath, epoch: tab.sessionEpoch ?? null })
    : !entry.path && entry.agent === tab.agentName;

/** Układ sprzed zamknięcia. Zakładki, których nie zna, zostają na końcu w kolejności, w jakiej je dostał. */
export function rememberedLayout(view: ChatViewLike): { sort<T>(items: T[], tabOf: (item: T) => TabIdentity): T[]; isTop(tab: TabIdentity): boolean } {
    const entries = readOpenTabs(view);
    const position = (tab: TabIdentity) => { const index = entries.findIndex(entry => isTab(entry, tab)); return index < 0 ? entries.length : index; };
    return {
        sort: (items, tabOf) => [...items].sort((a, b) => position(tabOf(a)) - position(tabOf(b))),
        isTop: tab => entries.some(entry => entry.active && isTab(entry, tab)),
    };
}

/** Widoki po odtworzeniu. Wcześniejszy zapis zastąpiłby układ jedną zakładką, z którą widok startuje. */
const settled = new WeakSet<ChatViewLike>();

export function areTabsRestored(view: ChatViewLike): boolean {
    return settled.has(view);
}

/** Zapisz układ zakładek na urządzeniu. Bez zmiany nie ma zapisu. */
export function rememberOpenTabs(view: ChatViewLike): void {
    if (!settled.has(view)) return;
    const tabs = view.chatTabs.map((tab): OpenTab => ({ agent: tab.agentName, path: tab.sessionPath || null, epoch: tab.sessionEpoch ?? null, active: !!tab.isActive }));
    if (JSON.stringify(tabs) === JSON.stringify(readOpenTabs(view))) return;
    try {
        view.app?.saveLocalStorage?.(OPEN_TABS_STORAGE_KEY, tabs);
        flushDeviceStorage();
    } catch {
        log.warn('Chat', 'Open chat tabs could not be remembered on this device');
    }
}

/**
 * Po odtworzeniu rozmów i niewysłanych tekstów: puste rozmowy wracają, zakładki stają w dawnej kolejności, a na wierzchu ta co przedtem.
 *
 * @param isEmpty - czy w tej zakładce nic nie stoi, także niewysłany tekst
 */
export async function restoreTabLayout(view: ChatViewLike, isEmpty: (tab: ChatTab) => boolean): Promise<void> {
    // Widok zamknięty w trakcie odtwarzania nie rusza agenta ani zapisu.
    if (!isSessionViewAlive(view)) return;
    const entries = readOpenTabs(view), manager = view.plugin?.agentManager;
    // Zakładka, z którą widok startuje, gdy nie ma czego odtworzyć. Należy do domyślnego agenta, a nie do dawnego układu.
    const starter = view.chatTabs.length === 1 && isEmpty(view.chatTabs[0]) && !entries.some(entry => isTab(entry, view.chatTabs[0])) ? view.chatTabs[0] : null;
    for (const { path, agent } of entries) {
        if (path || !manager?.getAgent?.(agent) || view.chatTabs.some(tab => tab.agentName === agent && !tab.sessionPath)) continue;
        const sessionId = _freeTabId.call(view, agent);
        view.chatTabs.push({ agentName: agent, sessionId, isActive: false });
        view._agentStates.set(sessionId, { rollingWindow: view._createRollingWindow(agent), tokenTracker: new TokenTracker(), scrollTop: 0, isGenerating: false,
            autonomy: view._getDefaultAutonomy(manager.getAgent(agent)) });
    }
    const layout = rememberedLayout(view);
    view.chatTabs = layout.sort(view.chatTabs, tab => tab);
    const top = view.chatTabs.find(tab => layout.isTop(tab));
    if (top && !top.isActive) await view._switchTab(_tabKey(top));
    if (starter && !starter.isActive) {
        view._agentStates.delete(_tabKey(starter));
        view.chatTabs = view.chatTabs.filter(tab => tab !== starter);
    }
    if (entries.length && view._tabBarContainer) view._renderTabBar(view._tabBarContainer);
    settled.add(view);
    rememberOpenTabs(view);
}
