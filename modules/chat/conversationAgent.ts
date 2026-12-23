/**
 * Czyja jest rozmowa, która jest na wierzchu.
 *
 * Bierze się z zakładki, nigdy z globalnego „aktywnego" agenta: tamten po usunięciu agenta jest już kimś innym, a przy
 * dwóch panelach czatu bywa agentem drugiego. Bez `obsidian`, bo czyta to też zamrożenie tury (`chat/turnOwner.ts`).
 */
interface ConversationView<A, M> {
    chatTabs?: { agentName?: string; isActive?: boolean }[];
    plugin?: { agentManager?: {
        getAgent?(name: string): A | null | undefined;
        getActiveAgent?(): A | null | undefined;
        getAgentMemory?(name: string): M | null | undefined;
        getActiveMemory?(): M | null | undefined;
        isAgentGone?(name: string): boolean;
    } | null } | null;
}

const tabAgent = (view: ConversationView<unknown, unknown>) => view.chatTabs?.find(tab => tab.isActive)?.agentName;

/** `null` = agenta usunięto. Aktywny agent zastępuje go wyłącznie wtedy, gdy zakładek jeszcze nie ma. */
export function conversationAgent<A>(view: ConversationView<A, unknown>): A | null {
    const manager = view.plugin?.agentManager, name = tabAgent(view);
    return (name && manager?.getAgent ? manager.getAgent(name) : manager?.getActiveAgent?.()) ?? null;
}

export function conversationMemory<M>(view: ConversationView<unknown, M>): M | null {
    const manager = view.plugin?.agentManager, name = tabAgent(view);
    return (name && manager?.getAgentMemory ? manager.getAgentMemory(name) : manager?.getActiveMemory?.()) ?? null;
}

/** Nazwa usuniętego agenta tej rozmowy; `null` = agent jest i rozmowa działa normalnie. */
export function goneAgentName(view: ConversationView<unknown, unknown>): string | null {
    const name = tabAgent(view);
    return name && view.plugin?.agentManager?.isAgentGone?.(name) ? name : null;
}
