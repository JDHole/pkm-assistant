/** Lista narzędzi agenta dla człowieka: grupy, czytelne nazwy i krótkie opisy. */
import { BUILTIN_TOOL_GROUPS, getGroupLabel, getPermissionToolLabel } from '../../agents/index.js';
import { t } from '../../../core/i18n/index.js';
import { agentTools, externalToolLabel } from './composerLists.js';
import type { ListAgent, ListPlugin } from './composerLists.js';

export interface ToolGroup {
    label: string;
    tools: Array<{ name: string; label: string; desc: string }>;
}

/** Narzędzia, które agent naprawdę ma: najpierw wbudowane według grup, potem serwery zewnętrzne. */
export function toolGroups(plugin: ListPlugin | null | undefined, agent: ListAgent | null | undefined): ToolGroup[] {
    const builtin = new Map<string, ToolGroup>(), external = new Map<string, ToolGroup>();
    for (const tool of agentTools(plugin, agent)) {
        if (!tool?.name) continue;
        const outside = tool.source === 'user';
        const server = (outside ? tool.serverName : builtinGroup(tool.name) ?? tool.serverName) || 'core';
        const groups = outside ? external : builtin;
        let group = groups.get(server);
        if (!group) groups.set(server, group = { label: outside ? server : getGroupLabel(server), tools: [] });
        group.tools.push(outside
            // Opis z serwera zaczyna się od jego nazwy, a ta stoi już w nagłówku grupy.
            ? { name: tool.name, label: externalToolLabel(tool), desc: (tool.description || '').replace(/^\[[^\]]*\]\s*/, '') }
            : { name: tool.name, label: getPermissionToolLabel(tool.name), desc: builtinToolHint(tool.name) });
    }
    return [...builtin.values(), ...external.values()];
}

function builtinGroup(name: string): string | undefined {
    return Object.keys(BUILTIN_TOOL_GROUPS).find(group => BUILTIN_TOOL_GROUPS[group].includes(name));
}

/** Opis narzędzia z rejestru jest instrukcją dla modelu, więc człowiek dostaje własny. */
function builtinToolHint(name: string): string {
    const key = `tools.hint.${name}`, text = t(key);
    return text === key ? '' : text;
}
