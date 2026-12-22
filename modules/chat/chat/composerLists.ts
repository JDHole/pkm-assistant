/**
 * Co agent ma pod ręką: skille, subagenci i narzędzia. Z tych samych list korzystają popup `/`
 * i okienko plusa. Czysta logika, bez DOM-u.
 */
import { getVisibleSubAgentsForAgent } from '../../sub-agents/index.js';
import type { SubAgentData } from '../../sub-agents/index.js';
import type { ToolDefinition } from '../../tools/index.js';
import type { ChatSkillConfig } from './chatViewShape.js';

/** Tożsamość agenta w zakresie, jakiego dotykają listy. */
export interface ListAgent { name?: string }

/**
 * `source === 'user'` jest jedynym znakiem narzędzia z zewnętrznego serwera; jego `serverName` to
 * identyfikator serwera, a pełna nazwa ma kształt `<serwer>__<narzędzie>`.
 */
export type ListTool = Pick<ToolDefinition, 'name' | 'description' | 'serverName' | 'source'>;

/** Plugin w zakresie list. Strukturalny, bo testy podstawiają częściowe atrapy. */
export interface ListPlugin {
    agentManager?: {
        getActiveAgent?(): ListAgent | null;
        getActiveAgentSkills?(): ChatSkillConfig[];
        subAgentLoader?: { getAllSubAgents?(): SubAgentData[] } | null;
    } | null;
    toolRegistry?: {
        /** `unknown`: rejestr czyta agenta własnym kontraktem widoczności. */
        filterByAgent?(agent: unknown): ListTool[];
        getAllTools?(): ListTool[];
    } | null;
}

export function agentSkills(plugin: ListPlugin | null | undefined): ChatSkillConfig[] {
    return (plugin?.agentManager?.getActiveAgentSkills?.() || []).filter(skill => skill?.userInvocable !== false);
}

export function agentSubAgents(plugin: ListPlugin | null | undefined, agent: ListAgent | null | undefined): SubAgentData[] {
    return getVisibleSubAgentsForAgent(agent, plugin?.agentManager?.subAgentLoader?.getAllSubAgents?.() || []);
}

export function agentTools(plugin: ListPlugin | null | undefined, agent: ListAgent | null | undefined): ListTool[] {
    const registry = plugin?.toolRegistry;
    return registry?.filterByAgent?.(agent) || registry?.getAllTools?.() || [];
}

/** Czytelna część nazwy narzędzia zewnętrznego; marker niesie nadal pełną nazwę. */
export function externalToolLabel(tool: Pick<ListTool, 'name' | 'serverName'>): string {
    const prefix = `${tool.serverName}__`;
    return tool.serverName && tool.name.startsWith(prefix) ? tool.name.slice(prefix.length) : tool.name;
}
