/** Akcje rozmowy. Jedna definicja dla menu „⋯" i paska na komputerze oraz dla menu telefonu. */
import { saveOnRequest } from './saveFailure.js';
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

export type SessionActionId = 'new' | 'close' | 'save' | 'consolidate' | 'discard' | 'summarize' | 'profile' | 'settings';

export interface SessionAction {
    id: SessionActionId;
    /** Klucze i18n: nazwa i podpis pod nią. */
    label: string;
    desc?: string;
    /** Telefon trzyma dawne nazwy do czasu przebudowy swojego menu. */
    phoneLabel?: string;
    /** Nazwa ikony Obsidiana (natywne menu telefonu) i ta sama ikona w stylu wtyczki. */
    icon: string;
    svg: (size: number) => string;
    busy: boolean;
    run: () => Promise<void>;
}

// One action set per view. Busy is an indicator only;
// it must not introduce a new generation/re-entry lock in either presentation.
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
            id: 'new', label: 'chat.new_chat', icon: 'refresh-cw', svg: UiIcons.edit, busy: false,
            run: () => newConversation(false),
        },
        {
            id: 'close', label: 'chat.close_chat', icon: 'x', svg: UiIcons.x, busy: false,
            run: async () => {
                try { await view._closeActiveTab(); }
                catch (error) {
                    log.warn('Chat', `Close tab failed: ${(error as Error)?.message || String(error)}`);
                }
            },
        },
        {
            // Tylko telefon: rozmowa i tak zapisuje się sama po każdej turze.
            id: 'save', label: 'chat.save_session', icon: 'save', svg: UiIcons.save, busy: false,
            run: async () => { if (!refuseWithoutAgent(view)) await saveOnRequest(view); },
        },
        {
            id: 'consolidate', label: 'chat.menu.finish', desc: 'chat.menu.finish_desc', phoneLabel: 'chat.consolidate',
            icon: 'brain', svg: UiIcons.save, busy: false,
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
            id: 'discard', label: 'chat.menu.discard', icon: 'trash-2', svg: UiIcons.trash, busy: false,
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
            id: 'summarize', label: 'chat.compress.action', phoneLabel: 'chat.summarize', icon: 'layers', svg: UiIcons.layers, busy: false,
            run: () => whileBusy('summarize', async () => { await runManualCompression(view); }),
        },
        {
            id: 'profile', label: 'chat.menu.profile', icon: 'user', svg: UiIcons.user, busy: false,
            run: async () => {
                if (refuseWithoutAgent(view)) return;
                const name = conversationAgent<Agent>(view)?.name;
                if (name) await view.plugin.openAgentProfile?.(name);
            },
        },
        {
            id: 'settings', label: 'chat.menu.settings', icon: 'settings', svg: UiIcons.settings, busy: false,
            run: async () => {
                // `App.setting` nie ma w publicznych typach Obsidiana.
                const { setting } = view.app as unknown as { setting?: { open?(): void; openTabById?(id: string): void } };
                setting?.open?.();
                setting?.openTabById?.(view.plugin.manifest?.id || 'pkm-assistant');
            },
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
