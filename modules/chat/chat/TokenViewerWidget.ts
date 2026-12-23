import { Notice } from 'obsidian';
import { confirmModal } from '../../ui-components/index.js';
import { conversationUsage } from './contextUsage.js';
import { breakdownRowLabel } from './contextPanel.js';
import { runManualCompression } from './manualCompression.js';
import { t } from '../../../core/i18n/index.js';
import { docOf } from '../../../core/index.js';
import { UiIcons, setSvg } from '../../crystal-soul/index.js';
import { estimateContextWindow, formatTokenCount, getContextLevel } from './TokenViewerUtils.js';
import { log } from '../../../core/utils/Logger.js';
import { compressWithConsent } from './modelGate.js';
import type { ChatViewLike } from './chatViewShape.js';
import { conversationAgent } from '../conversationAgent.js';
import type { Agent } from '../../agents/index.js';
import type { ModelLibraryEntry } from '../../models/index.js';

/** Wpis modelu: skrót `platforma/model` albo rozbity obiekt — oba kształty leżą w ustawieniach. */
type ConfiguredModel = string | { platform?: string; model?: string };

type CompressionPreset = 'delicate' | 'medium' | 'aggressive';
type TokenUsage = { input?: number; output?: number };
type BreakdownItem = { role: string; tokens: number; preview: string };
type TokenBreakdown = {
    total?: number;
    max?: number;
    layer1?: Record<string, number>;
    layer2?: Record<string, number>;
    buffer?: Record<string, number>;
    cache?: { cached_tokens?: number; savings_pct?: number } | null;
    items?: { messages?: BreakdownItem[] };
};
type RoleData = {
    used: number;
    max: number;
    breakdown: TokenBreakdown | null;
    session?: TokenUsage;
};
/**
 * Okienko tokenów z menu telefonu. Komputer i tablet mają `contextPanel.ts`; to zostaje w dawnym
 * kształcie do osobnego etapu przebudowy telefonu.
 */
export class TokenViewerWidget {
    declare view: ChatViewLike;
    declare selectedRole: string;
    declare autoUpdate: boolean;
    declare compactView: boolean;
    declare settingsOpen: boolean;
    declare expanded: Set<string>;
    declare popover: HTMLDivElement | null;
    declare closeHandler: ((event: MouseEvent) => void) | null;
    /** Dokument okna, na którym wisi `closeHandler` (popout ma własny); ten sam do zdjęcia nasłuchu. */
    declare closeDoc: Document | null;

    constructor(view: ChatViewLike) {
        this.view = view;
        // Legacy role names may linger in the per-view state from before the rename.
        const LEGACY_ROLES: Record<string, string> = { minion: 'researcher', master: 'researcher', strategist: 'researcher' };
        const storedRole: string = view._tokenViewerRole || 'main';
        this.selectedRole = LEGACY_ROLES[storedRole] || storedRole;
        this.autoUpdate = view._tokenViewerAutoUpdate !== false;
        this.compactView = !!view._tokenViewerCompactView;
        this.settingsOpen = false;
        this.expanded = new Set(['layer1', 'layer2']);
        this.popover = null;
        this.closeHandler = null;
        this.closeDoc = null;
    }

    /** Odśwież otwarte okienko. Zamknięte nic nie liczy, a `update()` leci kilkanaście razy na turę. */
    update(force = false): void {
        if (!this.popover?.isConnected || (!force && !this.autoUpdate)) return;
        this.renderPopover();
    }

    getRoleData(role: string): RoleData {
        if (role === 'main') {
            const breakdown = this.view.rollingWindow?.getBreakdown?.() || { total: 0, max: 0 };
            return { used: breakdown.total || 0, max: breakdown.max || this.view.rollingWindow?.maxTokens || 0, breakdown };
        }
        // Do wyboru są tylko agent i suby, a suby mają różne role.
        const { input, output } = conversationUsage(this.view).subs;
        const totals = { input, output };
        const max = this.resolveRoleMax(role);
        return {
            used: (totals.input || 0) + (totals.output || 0),
            max,
            breakdown: null,
            session: totals,
        };
    }

    resolveRoleMax(role: string): number {
        const agent = conversationAgent<Agent>(this.view);
        const pkm = this.view.env?.settings?.pkmAssistant || {};
        // Settings' model library may still hold roles under legacy keys (minion/master) -
        // modelResolver accepts both for one more release. `Agent._normalizeModelOverrides`
        // migrates `models.minion`/`models.master` into `researcher`/`strategist` and DELETES
        // the legacy keys on every construction/update, so `agent.models[legacyKey]` can never
        // be set; only the library-side fallback (`pkm.modelLibrary`) still needs the legacy
        // lookup below.
        const legacyKey = ({ researcher: 'minion', strategist: 'master' } as Record<string, string>)[role];
        const lib = pkm?.modelLibrary?.[role] || (legacyKey ? pkm?.modelLibrary?.[legacyKey] : null);
        const configured: ConfiguredModel | null = (pkm.useDeviceModels === true ? null : agent?.models?.[role])
            || lib?.find?.((m: ModelLibraryEntry) => m.isDefault) || lib?.[0] || null;
        // `configured` bywa `null` (agent bez modelu dla tej roli I pusty `modelLibrary`) -
        // `typeof null === 'object'` też jest `true`, więc goły `typeof` wysyłał `null` w gałąź
        // obiektową i `null.platform` rzucało `TypeError` (bug B2). Narrowing musi więc
        // odrzucić `null`/`undefined` PRZED sprawdzeniem `typeof` - `configured &&` robi
        // dokładnie to, string i `null` idą tą samą gałęzią co dotąd (`String(configured ||
        // '')` dla stringa oddaje ten string, dla `null` oddaje `''`). Puste `platform`/`model`
        // nie są nowym przypadkiem: `estimateContextWindow` już oddaje dla nich swój
        // `fallback` (200000) - to samo, co dostaje dziś KAŻDY nierozpoznany model.
        const platform = configured && typeof configured === 'object' ? configured.platform : '';
        const model = configured && typeof configured === 'object' ? configured.model : String(configured || '');
        return estimateContextWindow({ role, platform, model });
    }

    togglePopover(): void {
        if (this.popover?.isConnected) {
            this.closePopover();
            return;
        }
        this.renderPopover();
    }

    closePopover(): void {
        this.popover?.remove();
        this.popover = null;
        if (this.closeHandler) {
            this.closeDoc?.removeEventListener('click', this.closeHandler);
            this.closeHandler = null;
            this.closeDoc = null;
        }
    }

    renderPopover(): void {
        const host = this.view._chatBody || this.view.container;
        if (!host) return;
        if (!this.popover?.isConnected) {
            this.popover = createDiv();
            this.popover.className = 'cs-token-popover';
            host.appendChild(this.popover);
            this.closeHandler = (event: MouseEvent) => {
                if (!this.popover?.contains(event.target as Node | null)) this.closePopover();
            };
            const doc = docOf(host);
            this.closeDoc = doc;
            window.setTimeout(() => doc.addEventListener('click', this.closeHandler as EventListener), 0);
        }

        const data = this.getRoleData(this.selectedRole);
        const percent = data.max > 0 ? Math.min(100, Math.round((data.used / data.max) * 100)) : 0;
        this.popover.empty();
        this.popover.classList.toggle('cs-token-popover--compact', this.compactView);

        const header = this.popover.createDiv({ cls: 'cs-token-popover__header' });
        header.createDiv({ cls: 'cs-token-popover__title', text: t('chat.token_viewer.title') });
        const select = header.createEl('select', { cls: 'cs-token-popover__select' });
        for (const role of ['main', 'researcher']) {
            const option = select.createEl('option', { value: role, text: t(`chat.token_viewer.role.${role}`) });
            option.selected = role === this.selectedRole;
        }
        select.addEventListener('change', () => {
            this.selectedRole = select.value;
            this.view._tokenViewerRole = this.selectedRole;
            this.update(true);
        });

        // main = szacunek okna kontekstu → oznacz jako przybliżony; role = realne usage
        // (albo fallback → hasEstimates).
        const meterIsEstimate = this.selectedRole === 'main' || conversationUsage(this.view).subs.estimated;
        const meter = this.popover.createDiv({
            cls: `cs-token-popover__meter cs-token-popover__meter--${getContextLevel(percent)}`,
            text: `${meterIsEstimate ? '~' : ''}${formatTokenCount(data.used)} / ${formatTokenCount(data.max)} (${percent}%)`,
        });
        if (meterIsEstimate) {
            meter.title = t('chat.token_viewer.approx_tooltip');
            meter.createSpan({ cls: 'cs-token-popover__approx', text: ` ${t('chat.token_viewer.approx_label')}` });
        }

        if (this.selectedRole === 'main') {
            this.renderMainBreakdown(data.breakdown);
        } else {
            this.renderRoleSession(data.session);
        }

        const footer = this.popover.createDiv({ cls: 'cs-token-popover__footer' });
        const presets = footer.createDiv({ cls: 'cs-token-popover__presets' });
        for (const preset of ['delicate', 'medium', 'aggressive'] as CompressionPreset[]) {
            const button = presets.createEl('button', {
                cls: `cs-token-popover__preset cs-token-popover__preset--${preset}`,
                text: t(`chat.token_viewer.preset.${preset}`),
            });
            button.addEventListener('click', () => this.confirmCompression(preset));
        }
        const settings = footer.createEl('button', {
            cls: 'cs-token-popover__icon-btn',
            attr: { 'aria-label': t('chat.token_viewer.settings.title') },
        });
        setSvg(settings, UiIcons.settings(14));
        settings.addEventListener('click', (event) => {
            event.stopPropagation();
            this.settingsOpen = !this.settingsOpen;
            this.renderPopover();
        });
        this.renderSettingsPanel();
    }

    renderMainBreakdown(breakdown: TokenBreakdown | null): void {
        if (!breakdown) return;
        // Sekcja „Odroczone" (layer3) usunięta — mcp_tools_deferred/system_tools_deferred
        // były zawsze 0. Zostają tylko realnie zasilane warstwy + bufor.
        this.renderGroup('layer1', t('chat.token_viewer.layer1'), breakdown.layer1, breakdown.items?.messages || []);
        this.renderGroup('layer2', t('chat.token_viewer.layer2'), breakdown.layer2);
        this.renderGroup('buffer', t('chat.token_viewer.buffer'), breakdown.buffer, [], t('chat.token_viewer.buffer_estimate_note'));
        // Cache nie wchodzi do licznika okna (to wymiar kosztu) — mówimy to wprost.
        if ((breakdown.cache?.cached_tokens as number) > 0) {
            this.popover!.createDiv({
                cls: 'cs-token-popover__row cs-token-popover__row--note',
                text: t('chat.token_viewer.cache_note', {
                    tokens: formatTokenCount(breakdown.cache!.cached_tokens),
                    pct: breakdown.cache!.savings_pct || 0,
                }),
            });
        }
    }

    renderRoleSession(session: TokenUsage = {}): void {
        const list = this.popover!.createDiv({ cls: 'cs-token-popover__group is-open' });
        list.createDiv({ cls: 'cs-token-popover__group-head', text: t('chat.token_viewer.session_usage') });
        list.createDiv({ cls: 'cs-token-popover__row', text: t('chat.token_viewer.input', { tokens: formatTokenCount(session.input || 0) }) });
        list.createDiv({ cls: 'cs-token-popover__row', text: t('chat.token_viewer.output', { tokens: formatTokenCount(session.output || 0) }) });
    }

    renderGroup(id: string, label: string, values: Record<string, number> = {}, details: BreakdownItem[] = [], note = ''): void {
        const total = Object.values(values).reduce((sum, value) => sum + (Number(value) || 0), 0);
        const group = this.popover!.createDiv({ cls: `cs-token-popover__group ${this.expanded.has(id) ? 'is-open' : ''}` });
        const head = group.createDiv({ cls: 'cs-token-popover__group-head' });
        head.createSpan({ text: label });
        head.createSpan({ text: formatTokenCount(total) });
        head.addEventListener('click', (event) => {
            // Przerysowanie odpina nagłówek, więc nasłuch „klik obok" wziąłby ten klik za cudzy.
            event.stopPropagation();
            if (this.expanded.has(id)) this.expanded.delete(id);
            else this.expanded.add(id);
            this.renderPopover();
        });
        // Nota siedzi POZA group-body — widoczna też przy zwiniętej grupie (bufor jest zwinięty domyślnie).
        if (note) group.createDiv({ cls: 'cs-token-popover__row cs-token-popover__row--note', text: note });
        const body = group.createDiv({ cls: 'cs-token-popover__group-body' });
        for (const [key, value] of Object.entries(values)) {
            body.createDiv({ cls: 'cs-token-popover__row', text: `${breakdownRowLabel(key)} ${formatTokenCount(value)}` });
        }
        if (details.length > 0) {
            const top = details.slice().sort((a, b) => b.tokens - a.tokens).slice(0, 8);
            for (const item of top) {
                body.createDiv({ cls: 'cs-token-popover__row cs-token-popover__row--detail', text: `${item.role}: ${formatTokenCount(item.tokens)} ${item.preview}` });
            }
        }
    }

    renderSettingsPanel(): void {
        if (!this.settingsOpen) return;
        const panel = this.popover!.createDiv({ cls: 'cs-token-popover__settings' });
        this.renderToggle(panel, 'autoUpdate', t('chat.token_viewer.settings.auto_update'), this.autoUpdate, (checked) => {
            this.autoUpdate = checked;
            this.view._tokenViewerAutoUpdate = checked;
            if (checked) this.update(true);
        });
        this.renderToggle(panel, 'compactView', t('chat.token_viewer.settings.compact_view'), this.compactView, (checked) => {
            this.compactView = checked;
            this.view._tokenViewerCompactView = checked;
            this.popover?.classList.toggle('cs-token-popover--compact', checked);
        });
    }

    renderToggle(parent: HTMLElement, id: string, label: string, checked: boolean, onChange: (checked: boolean) => void): void {
        const row = parent.createEl('label', { cls: 'cs-token-popover__toggle' });
        const input = row.createEl('input', { attr: { type: 'checkbox', id: `cs-token-${id}` } });
        input.checked = checked;
        input.addEventListener('change', () => onChange(input.checked));
        row.createSpan({ text: label });
    }

    confirmCompression(preset: CompressionPreset): void {
        // Najmocniejszy poziom zawsze streszczał starszą część rozmowy; dziś robi to wspólna droga.
        if (preset === 'aggressive') {
            void runManualCompression(this.view);
            return;
        }
        void (async () => {
            if (!await confirmModal(this.view.app, {
                title: t('chat.token_viewer.confirm_title'), message: t(`chat.token_viewer.confirm_body_${preset}`),
                confirmText: t('chat.token_viewer.confirm_action'),
            })) return;
            const window = this.view.rollingWindow, before = window.getCurrentTokenCount();
            try {
                if (preset === 'delicate') window.trimOldToolResults(10);
                else {
                    const result = await compressWithConsent(this.view, () => window.performTwoPhaseCompression(false));
                    if (!result) return;
                    if (result.summaryFailed) {
                        new Notice(t('chat.summarize_failed'));
                        return;
                    }
                }
                new Notice(t(window.getCurrentTokenCount() < before ? 'chat.token_viewer.compression_done' : 'chat.nothing_to_summarize'));
            } catch (error) {
                new Notice(t('chat.token_viewer.compression_failed'));
                log.error('TokenViewer', 'compression failed:', error);
            } finally {
                this.view.updateTokenCounter?.();
                this.update(true);
            }
        })();
    }
}
