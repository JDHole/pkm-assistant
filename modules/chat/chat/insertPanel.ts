/** Okienko plusa: załącznik, wzmianka i listy tego, co agent ma pod ręką. Działa też w trakcie odpowiedzi. */
import { Platform } from 'obsidian';
import { IconGenerator, SkinManager, UiIcons } from '../../crystal-soul/index.js';
import { artifactStatusLabel, buildArtifactPickerItems } from '../../artifacts/index.js';
import { TOOL_INFO } from '../../ui-components/index.js';
import { t } from '../../../core/i18n/index.js';
import { agentSkills, agentSubAgents } from './composerLists.js';
import { toolGroups } from './toolGroups.js';
import { insertInlineTriggerMarker } from './InlineChipPlugin.js';
import type { InlineTriggerType } from './InlineChipPlugin.js';
import { popoverHeading, popoverLine, popoverNote, popoverRow, popoverSwitch } from './popoverRows.js';
import type { ChatPanel } from './chatPanel.js';
import { sessionAction } from './sessionActions.js';
import type { ChatViewLike } from './chatViewShape.js';
import { conversationAgent } from '../conversationAgent.js';
import type { Agent } from '../../agents/index.js';

type Section = 'skills' | 'subs' | 'artifacts' | 'tools';

const ICON = 15;

/** Artefakty aktywnego agenta; pusta lista także wtedy, gdy magazyn jeszcze nie wstał. */
export function agentArtifacts(view: ChatViewLike) {
    const agent = conversationAgent<Agent>(view);
    try {
        const list = view.plugin?.artifactStore?.list({ agent: agent?.name }) ?? [];
        return buildArtifactPickerItems(list, view.currentArtifactId).items;
    } catch { return []; }
}

/** Marker w pole, z kursorem za nim. Slot mógł pokazywać listę zadań, więc najpierw wraca pole. */
export function insertMarker(view: ChatViewLike, type: InlineTriggerType, name: string): void {
    view._showInputField();
    insertInlineTriggerMarker(view.input_area, type, name);
    view.handleInputResize();
}

/** `@` w miejscu kursora; resztę robi autouzupełnianie, które słucha zdarzenia `input`. */
function startMention(view: ChatViewLike): void {
    view._showInputField();
    const field = view.input_area;
    const at = field.selectionStart ?? field.value.length;
    const before = field.value.slice(0, at);
    const mark = before && !/\s$/.test(before) ? ' @' : '@';
    field.value = before + mark + field.value.slice(at);
    field.focus();
    field.setSelectionRange(at + mark.length, at + mark.length);
    field.dispatchEvent(new Event('input', { bubbles: true }));
}

export function isEyeOn(view: ChatViewLike): boolean {
    return view.env?.settings?.pkmAssistant?.enableOczko !== false;
}

/** Oczko: czy agent dostaje otwartą notatkę. Ustawienie wspólne dla wszystkich rozmów. */
export function toggleEye(view: ChatViewLike): void {
    const pkm = view.env.settings.pkmAssistant || (view.env.settings.pkmAssistant = {});
    pkm.enableOczko = !isEyeOn(view);
    view._refreshComposer();
    void view.env.settingsStore?.save();
}

export function insertPanel(view: ChatViewLike): (body: HTMLElement, popover: ChatPanel) => void {
    let section: Section | null = null;

    return (body, popover) => {
        popover.back = section && (() => open(null));
        const agent = conversationAgent<Agent>(view);
        const skills = agentSkills(view.plugin), subs = agentSubAgents(view.plugin, agent);
        const artifacts = agentArtifacts(view);
        const open = (next: Section | null) => { section = next; popover.refresh(); popover.focusFirst(); };
        const insert = (type: InlineTriggerType, name: string) => { popover.close('done'); insertMarker(view, type, name); };
        const profileRow = () => popoverRow(body, {
            key: 'profile', icon: UiIcons.user(ICON), title: t('chat.menu.profile'),
            onSelect: () => { popover.close(); void sessionAction(view, 'profile').run(); },
        });

        if (!section) {
            // W rzędzie telefonu nie ma na nie miejsca; komputer i tablet mają osobny guzik.
            if (Platform.isPhone) {
                popoverSwitch(body, {
                    key: 'eye', icon: UiIcons.eye(ICON), title: t('chat.insert.eye'), desc: t('chat.insert.eye_desc'), on: isEyeOn(view),
                    onToggle: () => toggleEye(view),
                });
                popoverLine(body);
            }
            popoverRow(body, {
                key: 'attach', icon: UiIcons.paperclip(ICON), title: t('chat.insert.attach'),
                onSelect: () => { popover.close('done'); view._showInputField(); (view.attachmentManager?.getAttachButton() as HTMLElement | null)?.click(); },
            });
            popoverRow(body, {
                key: 'mention', icon: AT_ICON, title: t('chat.insert.mention'), hint: '@',
                onSelect: () => { popover.close('done'); startMention(view); },
            });
            popoverLine(body);
            const row = (key: Section, icon: string, count?: number) => popoverRow(body, {
                key, icon, title: t(`chat.insert.${key}`), hint: count === undefined ? undefined : String(count), opens: true, onSelect: () => open(key),
            });
            row('skills', UiIcons.sparkle(ICON), skills.length);
            row('subs', UiIcons.robot(ICON), subs.length);
            row('artifacts', UiIcons.file(ICON), artifacts.length);
            row('tools', UiIcons.tool(ICON));
            popoverNote(body, t('chat.insert.note'));
            return;
        }

        const back = popoverRow(body, { key: 'back', icon: BACK_ICON, title: t(`chat.insert.${section}`), tooltip: t('chat.insert.back'), onSelect: () => open(null) });
        // Bez `aria-label`: Obsidian robi z niego dymek, który zostawał na ekranie po zamknięciu listy klawiszem Esc.
        const name = back.createSpan({ text: t('chat.insert.back_from', { section: t(`chat.insert.${section}`) }), attr: { hidden: '' } });
        name.id = `cs-pop-back-${++backSeq}`;
        back.setAttribute('aria-labelledby', name.id);
        popoverLine(body);
        switch (section) {
            case 'skills':
                for (const skill of skills) popoverRow(body, {
                    key: `skill:${skill.slug || skill.name}`, title: skill.name, desc: skill.description,
                    icon: IconGenerator.generate(skill.name, skill.icon_category || 'arcane', { size: ICON, color: 'currentColor' }),
                    onSelect: () => {
                        if (skill.preQuestions?.length) { popover.close('done'); view._showSkillPreQuestions(skill); }
                        else insert('skill', skill.slug || skill.name);
                    },
                });
                if (!skills.length) { popoverNote(body, t('chat.insert.skills_empty')); profileRow(); }
                break;
            case 'subs':
                for (const sub of subs) popoverRow(body, {
                    key: `sub:${sub.name}`, title: sub.name, desc: sub.description,
                    icon: SkinManager.getCrystal(sub.name, { size: ICON, color: SkinManager.getAgentColor(agent || sub.name), glow: false }),
                    onSelect: () => insert('sub-agent', sub.name),
                });
                if (!subs.length) { popoverNote(body, t('chat.insert.subs_empty')); profileRow(); }
                break;
            case 'artifacts':
                for (const item of artifacts) popoverRow(body, {
                    key: `artifact:${item.id}`, icon: UiIcons.file(ICON), title: item.tytul, current: item.active,
                    desc: [item.typ, item.status ? artifactStatusLabel(item.status) : ''].filter(Boolean).join(' · '),
                    onSelect: () => { popover.close(); void view._openArtifact(item.id); },
                });
                if (!artifacts.length) popoverNote(body, t('chat.insert.artifacts_empty'));
                else popoverNote(body, t('chat.insert.artifacts_note'));
                if (view.currentArtifactId) popoverRow(body, {
                    key: 'unpin', icon: UiIcons.x(ICON), title: t('artifact.chip.unpin'),
                    onSelect: () => { view._unpinArtifact(); popover.refresh(); },
                });
                break;
            case 'tools':
                for (const group of toolGroups(view.plugin, agent)) {
                    popoverHeading(body, group.label);
                    for (const tool of group.tools) popoverRow(body, {
                        key: `tool:${tool.name}`, title: tool.label, desc: tool.desc, tooltip: tool.name,
                        icon: (TOOL_INFO as Record<string, { icon?: () => string } | undefined>)[tool.name]?.icon?.() ?? UiIcons.tool(ICON),
                        onSelect: () => insert('tool', tool.name),
                    });
                }
                break;
            default: { const unknown: never = section; return unknown; }
        }
    };
}

const line = (path: string) => `<svg viewBox="0 0 16 16" width="${ICON}" height="${ICON}" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const AT_ICON = line('<circle cx="8" cy="8" r="2.6"/><path d="M10.6 5.4v3.4a1.9 1.9 0 0 0 3.8 0V8a6.4 6.4 0 1 0-2.6 5.1"/>');
let backSeq = 0;
const BACK_ICON = line('<path d="M10 3 5 8l5 5"/>');
