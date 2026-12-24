import { renderAdvancedSection, renderAiConnectionHeading, renderApiKeysSection, renderInfoSection, renderNoGoSection, renderLimitsSection } from './SettingsContent.js';
import { t } from './i18n/index.js';
import type { SettingsSectionCtx } from './SettingsContent.js';

/** Trzeci argument renderera z `SettingsRegistry.render(container, plugin, options)`. */
interface SettingsRenderOptions {
    owner: { buildSectionContext: () => SettingsSectionCtx };
}

/** Jedna sekcja w rejestrze ustawień (`modules/shell/SettingsRegistry`). */
interface SettingsSectionDef {
    id: string;
    label?: string;
    icon?: string;
    order?: number;
    render: (containerEl: HTMLElement, plugin: unknown, options: SettingsRenderOptions) => void;
}

/** Rejestr z `modules/shell` — core zna z niego wyłącznie rejestrację (kierunek: shell → core). */
interface SettingsRegistryLike {
    register: (section: SettingsSectionDef) => void;
    registerSubFields: (sectionId: string, field: SettingsSectionDef) => void;
}

export function registerSettings(registry: SettingsRegistryLike): void {
    // Pierwsza sekcja składa się z pod-pól: shell wstawia kartę ChatGPT (order 10) nad klucze.
    registry.register({
        id: 'api-keys',
        label: t('settings.nav.ai_connection'),
        icon: '🔑',
        order: 10,
        render: (containerEl, _plugin, options) => renderAiConnectionHeading(containerEl, options.owner.buildSectionContext()),
    });
    registry.registerSubFields('api-keys', {
        id: 'api-keys-list',
        order: 20,
        render: (containerEl, _plugin, options) => renderApiKeysSection(containerEl, options.owner.buildSectionContext()),
    });
    registry.register({
        id: 'nogo',
        label: 'No-Go',
        icon: '🛡️',
        order: 60,
        render: (containerEl, _plugin, options) => renderNoGoSection(containerEl, options.owner.buildSectionContext()),
    });
    registry.register({
        id: 'limits',
        label: t('settings.nav.limits'),
        icon: '🎚️',
        order: 75,
        render: (containerEl, _plugin, options) => renderLimitsSection(containerEl, options.owner.buildSectionContext()),
    });
    registry.register({
        id: 'advanced',
        label: t('settings.nav.advanced'),
        icon: '🔧',
        order: 80,
        render: (containerEl, _plugin, options) => renderAdvancedSection(containerEl, options.owner.buildSectionContext()),
    });
    registry.register({
        id: 'info',
        label: t('settings.nav.info'),
        icon: 'ℹ️',
        order: 110,
        render: (containerEl, _plugin, options) => renderInfoSection(containerEl, options.owner.buildSectionContext()),
    });
}
