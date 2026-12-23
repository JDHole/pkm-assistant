/**
 * Zgody w czacie: kiedy agent pyta i co mu wolno. Jedna definicja trybów, zestawów i przełączników
 * dla okienka na komputerze i dla okienek telefonu.
 */
import { UiIcons } from '../../crystal-soul/index.js';
import { AccessGuard } from '../../../core/index.js';
import type { AutonomyMode } from '../../../core/index.js';
import { PERMISSION_PRESET_SWITCHES, applyPermissionPreset, applyPermissionSwitch, isPermissionSwitchOn } from '../../agents/index.js';
import { log } from '../../../core/utils/Logger.js';
import { t } from '../../../core/i18n/index.js';
import type { ChatViewLike } from './chatViewShape.js';
import { conversationAgent } from '../conversationAgent.js';
import type { Agent } from '../../agents/index.js';

type AgentUpdates = { default_permissions?: Record<string, boolean>; disabled_tools?: string[] };

export interface ConsentAgent {
    disabled_tools?: string[];
    permissions: Record<string, boolean>;
    admin_access?: boolean;
    name?: string;
    update(change: AgentUpdates): void;
}

type PresetId = 'safe' | 'standard' | 'full';

/** rocket = nie pyta, shield = pyta przy ważnych (domyślny), search = pyta o wszystko. */
export function autonomyIcon(mode: AutonomyMode, size: number): string {
    if (mode === 'yolo') return UiIcons.rocket(size);
    return mode === 'all' ? UiIcons.search(size) : UiIcons.shield(size);
}

export function activeConsentAgent(view: ChatViewLike): ConsentAgent | undefined {
    return conversationAgent<Agent>(view) ?? undefined;
}

/**
 * JEDNA droga zapisu. `loader.saveAgent` wprost gubiłby zmianę agenta wbudowanego po restarcie;
 * `updateAgent` ma dla niego osobny plik i rozgłasza `agent:updated`. Pamięć zmienia się od razu,
 * dysk dogania w tle.
 */
function persist(view: ChatViewLike, agent: ConsentAgent, updates: AgentUpdates): void {
    const manager = view.plugin?.agentManager;
    if (manager?.updateAgent && agent.name) {
        Promise.resolve(manager.updateAgent(agent.name, updates))
            .catch((e: unknown) => log.warn('Chat', 'Nie udało się zapisać uprawnień agenta:', e));
        return;
    }
    agent.update(updates);
}

/**
 * Zestawy ruszają wyłącznie narzędzia vaulta. Pamięci, miejsca pracy ani autonomii nie zmieniają,
 * bo to osobne decyzje z własnymi przełącznikami.
 */
export function permissionPresets(size: number): Array<{ id: PresetId; label: string; icon: string }> {
    return [
        { id: 'safe', label: t('chat.popover.safe'), icon: UiIcons.lock(size) },
        { id: 'standard', label: t('chat.popover.standard'), icon: UiIcons.scales(size) },
        { id: 'full', label: t('chat.popover.full'), icon: UiIcons.rocket(size) },
    ];
}

export function applyPreset(view: ChatViewLike, agent: ConsentAgent, id: PresetId): void {
    persist(view, agent, { disabled_tools: applyPermissionPreset(agent.disabled_tools, PERMISSION_PRESET_SWITCHES[id]) });
}

/** Zestaw zgodny ze wszystkimi przełącznikami; `null` = własne ustawienie. */
export function matchingPreset(agent: ConsentAgent): PresetId | null {
    return permissionPresets(12).find(({ id }) => Object.entries(PERMISSION_PRESET_SWITCHES[id])
        .every(([key, on]) => isPermissionSwitchOn(agent.disabled_tools, key) === on))?.id ?? null;
}

/** Agent bez prawa zmiany notatek nosi kłódkę zamiast tarczy. */
export function canModifyVault(agent: Pick<ConsentAgent, 'disabled_tools'>): boolean {
    return !(Array.isArray(agent.disabled_tools) && agent.disabled_tools.includes('write'));
}

export interface PermissionSwitch {
    key: string;
    label: string;
    icon: string;
    on: boolean;
    /** Powód, dla którego przełącznik niczego teraz nie zmieni. */
    locked?: string;
    set(on: boolean): void;
}

/**
 * Cztery pierwsze mieszkają w `disabled_tools` (oś egzekwowana przy wywołaniu narzędzia), dwa
 * ostatnie w żywych polach uprawnień. Serwerów zewnętrznych tu nie ma: włącza się je pojedynczo w profilu.
 */
export function permissionSwitches(view: ChatViewLike, agent: ConsentAgent, size: number): PermissionSwitch[] {
    const tool = (key: string, icon: string): PermissionSwitch => ({
        key, icon, label: t(`chat.popover.${key}`), on: isPermissionSwitchOn(agent.disabled_tools, key),
        set: on => persist(view, agent, { disabled_tools: applyPermissionSwitch(agent.disabled_tools, key, on) }),
    });
    const field = (key: string, icon: string): PermissionSwitch => ({
        key, icon, label: t(`chat.popover.${key}`), on: Boolean(agent.permissions?.[key]),
        set: on => persist(view, agent, { default_permissions: { ...agent.permissions, [key]: on } }),
    });
    return [
        tool('read_notes', UiIcons.eye(size)), tool('edit_notes', UiIcons.edit(size)),
        tool('create_files', UiIcons.file(size)), tool('delete_files', UiIcons.trash(size)),
        field('memory', UiIcons.brain(size)),
        { ...field('guidance_mode', UiIcons.compass(size)), on: AccessGuard.seesWholeVault(agent),
            ...(agent.admin_access ? { locked: t('chat.consent.whole_vault_locked') } : {}) },
    ];
}
