/** Okienko wyboru modelu i siły myślenia dla widocznej rozmowy. */
import { Notice, Platform } from 'obsidian';
import { UiIcons } from '../../crystal-soul/index.js';
import { t } from '../../../core/i18n/index.js';
import { getModelAvailability, openChatGptUsage, usesAccount } from '../../models/index.js';
import type { ReasoningEffort } from '../../models/index.js';
import { checkContextFit, listModelChoices } from './modelChoice.js';
import type { CurrentModel, ModelChoiceChange, ModelChoiceOption } from './modelChoice.js';
import { changeConversationModel, modelRefusalText, modelWarningText, thinkingOffText } from './modelCommand.js';
import { popoverChoice, popoverHeading, popoverLine, popoverNote, popoverRow } from './popoverRows.js';
import type { ChatPanel } from './chatPanel.js';
import { openSettingsSection } from './sessionActions.js';
import type { ChatViewLike } from './chatViewShape.js';

const UNAVAILABLE = {
    no_key: 'chat.model_panel.no_key', key_locked: 'chat.model_panel.key_locked', no_provider: 'chat.model_panel.no_provider',
    signed_out: 'chat.model_panel.signed_out', plan_off: 'chat.model_panel.plan_off',
} as const;

/** Co mówi o bieżącym modelu silnik poza jego nazwą, np. że myślenie jest w tej rozmowie wyłączone. */
function currentModelNotes(current: CurrentModel): string[] {
    const off = thinkingOffText(current);
    return off ? [off] : [];
}

interface ModelGroup {
    kind: 'account' | 'other';
    label?: string;
    options: ModelChoiceOption[];
}

/** Bez modeli z ChatGPT lista zostaje jedna, bez nagłówków. */
export function modelGroups(options: readonly ModelChoiceOption[]): ModelGroup[] {
    const account = options.filter(option => usesAccount(option.platform));
    const others = options.filter(option => !usesAccount(option.platform));
    if (!account.length) return others.length ? [{ kind: 'other', options: others }] : [];
    const groups: ModelGroup[] = [
        { kind: 'account', options: account },
        { kind: 'other', label: 'chat.model_panel.with_key', options: others.filter(option => !option.local) },
        { kind: 'other', label: 'chat.model_panel.on_device', options: others.filter(option => option.local) },
    ];
    return groups.filter(group => group.options.length);
}

/** Znak ChatGPT z zatwierdzonych materiałów OpenAI stanąłby przed nazwą grupy. */
function accountHeading(parent: HTMLElement, usesPlan: boolean): void {
    parent.createDiv({ cls: 'cs-pop__group', text: t('chat.model_panel.chatgpt') });
    if (!usesPlan) return;
    const plan = parent.createDiv({ cls: 'cs-pop__plan' });
    plan.createSpan({ text: t('chatgpt.using_plan') });
    const usage = plan.createEl('button', { cls: 'cs-pop__link', text: t('chatgpt.manage_usage'), attr: { type: 'button', 'data-key': 'manage-usage' } });
    usage.dataset.key = 'manage-usage';
    usage.addEventListener('click', openChatGptUsage);
}

export function modelPanel(view: ChatViewLike): (body: HTMLElement, popover: ChatPanel) => void {
    /** Skutki ostatniej zmiany z tego okienka; znikają razem z nim. */
    let notes: string[] = [];
    /** Numer ostatniej zmiany modelu: limit poprzedniego potrafi doczytać się dopiero po niej. */
    let latest = 0;

    const change = async (popover: ChatPanel, wanted: ModelChoiceChange) => {
        const window = view.rollingWindow;
        const result = await changeConversationModel(view, wanted);
        if (!result) return;
        if (result.refused) {
            new Notice(modelRefusalText(result.refused, result.after?.fullName ?? ''), 8000);
            return;
        }
        const id = result.modelChanged ? ++latest : latest;
        notes = result.warnings.filter(warning => warning.kind !== 'local_to_cloud').map(modelWarningText);
        if (result.effortDropped) notes.push(t('chat.model_choice.effort_dropped'));
        popover.refresh();
        if (!result.modelChanged) return;
        const tight = await checkContextFit(view).catch(() => null);
        if (!tight || id !== latest || view.rollingWindow !== window) return;
        notes.push(modelWarningText(tight));
        popover.refresh();
    };

    return (body, popover) => {
        const list = listModelChoices(view);
        const { current, defaultModel, options } = list;
        const twice = (option: ModelChoiceOption) => options.some(other => other !== option && other.shortName === option.shortName);
        const modelRow = (parent: HTMLElement, option: ModelChoiceOption, selected: boolean) => popoverRow(parent, {
            key: `model:${option.platform}/${option.model}`,
            title: option.local ? `${option.platformLabel}: ${option.shortName}` : option.shortName,
            desc: option.availability !== 'available' ? t(UNAVAILABLE[option.availability], { provider: option.platformLabel })
                : option.local ? t(Platform.isPhone ? 'chat.model_panel.local_phone' : 'chat.model_panel.local') : twice(option) ? option.platformLabel : undefined,
            tooltip: option.fullName,
            current: selected,
            disabled: option.availability !== 'available',
            onSelect: () => { void change(popover, { model: { platform: option.platform, model: option.model } }); },
        });

        popoverHeading(body, t('chat.model_panel.title'));
        popoverRow(body, {
            key: 'default', title: t('chat.model_panel.default'),
            desc: defaultModel?.shortName ?? t('chat.model_panel.default_missing'), tooltip: defaultModel?.fullName,
            current: !!current?.isDefault, disabled: !defaultModel,
            onSelect: () => { void change(popover, { model: null }); },
        });
        popoverLine(body);
        const models = body.createDiv({ cls: 'cs-pop__list' });
        if (current && !current.isDefault && !list.currentListed) modelRow(models, current, true);
        const groups = modelGroups(options);
        if (groups.some(group => group.kind === 'account')) models.addClass('cs-pop__list--grouped');
        groups.forEach((group, index) => {
            if (index) popoverLine(models);
            if (group.kind === 'account') accountHeading(models, group.options[0].availability === 'available');
            else if (group.label) popoverHeading(models, t(group.label));
            for (const option of group.options) {
                modelRow(models, option, !!current && !current.isDefault && current.platform === option.platform && current.model === option.model);
            }
        });
        if (!options.length) popoverNote(models, t('chat.model_choice.none'));

        if (current && list.efforts.length) {
            const heading = popoverHeading(body, t('chat.model_panel.effort'));
            const effort = (value: ReasoningEffort | null, label: string) => ({
                key: `effort:${value ?? 'default'}`, label, selected: current.effort === value,
                onSelect: () => { void change(popover, { effort: value }); },
            });
            popoverChoice(body, heading, [
                effort(null, t('chat.model_panel.effort.default')),
                ...list.efforts.map(value => effort(value, t(`chat.model_panel.effort.${value}`))),
            ]);
        }
        // Zmiana na model bez myślenia mówi to samo co opis bieżącego modelu.
        for (const note of new Set([...(current ? currentModelNotes(current) : []), ...notes])) popoverNote(body, note, true);
        popoverLine(body);
        popoverRow(body, {
            key: 'add', icon: UiIcons.settings(15), title: t('chat.model_panel.add'),
            onSelect: () => {
                popover.close();
                // Modele z konta włącza się przełącznikami na karcie ChatGPT, pozostałe dodaje w sekcji Modele.
                openSettingsSection(view, getModelAvailability(view.plugin, 'chatgpt') === 'available' ? 'api-keys' : 'models');
            },
        });
        popoverNote(body, t('chat.model_panel.note'));
    };
}
