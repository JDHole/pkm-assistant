import type { App } from 'obsidian';
import type { PluginApi } from '../../core/index.js';
import { ChatView } from './chat_view.js';
import { CHAT_VIEW_TYPE } from './chatViewType.js';
import type { ChatViewLike } from './chat/chatViewShape.js';

/** Own conversation opens in its tab; another device's one goes through the takeover question. */
export async function openProfileSession(plugin: Pick<PluginApi, 'app' | 'openChatView'>, agentName: string, path: string): Promise<void> {
    const workspace = plugin.app.workspace as unknown as Pick<App['workspace'], 'getLeavesOfType'>;
    if (typeof workspace.getLeavesOfType !== 'function') throw new Error('Chat workspace unavailable');
    // The command awaits setViewState and falls back to a new tab without a right leaf.
    await plugin.openChatView();
    const view = workspace.getLeavesOfType(CHAT_VIEW_TYPE)[0]?.view;
    if (!(view instanceof ChatView)) throw new Error('Chat view unavailable');
    const chat = view as ChatViewLike;
    if (await chat.openActiveSession(agentName, path)) return;
    await chat.handleAgentChange(agentName);
    if (chat.chatTabs.find(tab => tab.isActive)?.agentName !== agentName) return;
    await chat.handleLoadSession(path);
}
