/** Akcje rozmowy. Jedna definicja dla menu „⋯", guzików u góry i okienka kółka. */
import { Notice } from 'obsidian';
import { UiIcons } from '../../crystal-soul/index.js';
import { t } from '../../../core/i18n/index.js';
import { log } from '../../../core/utils/Logger.js';
import type { ChatViewLike } from './chatViewShape.js';
import { isSessionViewAlive } from '../sessionViewLifecycle.js';
import { runManualCompression } from './manualCompression.js';
import { refuseWithoutAgent } from './agentChanges.js';
import { conversationAgent, conversationMemory } from '../conversationAgent.js';
import type { Agent } from '../../agents/index.js';
import type { AgentMemory } from '../../memory/index.js';

export type SessionActionId = 'new' | 'close' | 'consolidate' | 'discard' | 'summarize' | 'profile' | 'settings';

export interface SessionAction {
    id: SessionActionId;
    /** Klucze i18n: nazwa i podpis pod nią. */
    label: string;
    desc?: string;
    svg: (size: number) => string;
    busy: boolean;
    run: () => Promise<void>;
}

/** Ustawienia wtyczki, a z `section` od razu na wskazanej zakładce. */
export function openSettingsSection(view: ChatViewLike, section?: string): void {
    // `App.setting` nie ma w publicznych typach Obsidiana.
    const { setting } = view.app as unknown as { setting?: { open?(): void; openTabById?(id: string): void; activeTab?: { openSection?(id: string): void } | null } };
    setting?.open?.();
    setting?.openTabById?.(view.plugin.manifest?.id || 'pkm-assistant');
    if (section) setting?.activeTab?.openSection?.(section);
}

// One action set per view. Busy is an indicator only;
// it must not introduce a new generation/re-entry lock.
const actionsByView = new WeakMap<ChatViewLike, SessionAction[]>();

export function sessionAction(view: ChatViewLike, id: SessionActionId): SessionAction {
    return getSessionActions(view).find(action => action.id === id)!;
}

export function getSessionActions(view: ChatViewLike): readonly SessionAction[] {
    const existing = actionsByView.get(view);
    if (existing) return existing;
    const newConversation = async (discard: boolean) => {
        try { await view.handleNewSession(discard ? { discard } : {}); }
        catch (error) {
            log.error('Chat', 'Nie udało się rozpocząć nowej rozmowy:', error);
            new Notice(t('chat.session.new_failed'), 6000);
        }
    };
    const actions: SessionAction[] = [
        {
            id: 'new', label: 'chat.new_chat', svg: UiIcons.edit, busy: false,
            run: () => newConversation(false),
        },
        {
            id: 'close', label: 'chat.close_chat', svg: UiIcons.x, busy: false,
            run: async () => {
                try { await view._closeActiveTab(); }
                catch (error) {
                    log.warn('Chat', `Close tab failed: ${(error as Error)?.message || String(error)}`);
                }
            },
        },
        {
            id: 'consolidate', label: 'chat.menu.finish', desc: 'chat.menu.finish_desc',
            svg: UiIcons.save, busy: false,
            run: async () => {
                if (refuseWithoutAgent(view)) return;
                const agentMemory = conversationMemory<AgentMemory>(view);
                // Trwająca pierwsza odpowiedź też jest rozmową: zapis ją zatrzyma i weźmie to, co zdążyła napisać.
                const messageCount = view.rollingWindow.messages.length;
                const hasCurrentMessages = messageCount >= 2 || messageCount > 0 && view.is_generating;
                let hasDiskSessions = false;
                if (agentMemory) {
                    try {
                        const unconsolidated = await agentMemory.getUnconsolidatedSessions();
                        hasDiskSessions = unconsolidated.length >= 1;
                    } catch { /* jak przy braku sesji na dysku */ }
                }
                if (!isSessionViewAlive(view)) return;
                if (!hasCurrentMessages && !hasDiskSessions) {
                    new Notice(t('chat.no_sessions'));
                    return;
                }
                await whileBusy('consolidate', async () => {
                    try {
                        new Notice(t('chat.consolidating'));
                        // Wynik (zapisane albo anulowane) ogłasza sam przepływ zapisu.
                        await view.consolidateSession();
                    } catch (error) {
                        log.error('Chat', 'Memory consolidation failed:', error);
                        new Notice(t('chat.consolidate_error'));
                    }
                });
            },
        },
        {
            id: 'discard', label: 'chat.menu.discard', svg: UiIcons.trash, busy: false,
            run: async () => {
                if (refuseWithoutAgent(view)) return;
                if (!view.rollingWindow.messages.length) {
                    new Notice(t('chat.menu.discard_empty'));
                    return;
                }
                await newConversation(true);
            },
        },
        {
            id: 'summarize', label: 'chat.compress.action', svg: UiIcons.layers, busy: false,
            run: () => whileBusy('summarize', async () => { await runManualCompression(view); }),
        },
        {
            id: 'profile', label: 'chat.menu.profile', svg: UiIcons.user, busy: false,
            run: async () => {
                if (refuseWithoutAgent(view)) return;
                const name = conversationAgent<Agent>(view)?.name;
                if (name) await view.plugin.openAgentProfile?.(name);
            },
        },
        {
            id: 'settings', label: 'chat.menu.settings', svg: UiIcons.settings, busy: false,
            run: async () => { openSettingsSection(view); },
        },
    ];
    async function whileBusy(id: SessionActionId, work: () => Promise<void>): Promise<void> {
        const action = actions.find(item => item.id === id)!;
        action.busy = true;
        try { await work(); }
        finally { action.busy = false; }
    }
    actionsByView.set(view, actions);
    return actions;
}
