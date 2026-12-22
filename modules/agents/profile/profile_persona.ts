/**
 * Persona tab - Osobowość (personality) + panel aktywnych sesji.
 *
 * Wyprowadzki (zgodnie z makietą):
 *  - nazwa / opis / kryształ / kolor → Przegląd (edycja inline ✎),
 *  - temperatura → Zaawansowane,
 *  - archetyp / rola / drift → skasowane.
 *
 * „Aktywne sesje" (rozmowy, które jeszcze nie poszły do archiwum) domknięte tutaj - zakładka
 * Pamięć pokazuje TYLKO archiwum, więc żywe sesje nie miały gdzie się pokazać. Klik w wiersz = ten sam
 * podgląd ukrytego pliku co w Pamięci (`openHiddenFile`), a guzik otwiera rozmowę w czacie. To jedyna
 * droga powrotu do rozmowy, której zakładkę zamknięto.
 */
import { renderShard, openHiddenFile } from './profile_helpers.js';
import { UiIcons, setSvg } from '../../crystal-soul/index.js';
import { t } from '../../../core/i18n/index.js';
import type { Agent } from '../Agent.js';
import type { AgentManager } from '../AgentManager.js';
import type { AgentsPlugin } from './profile_types.js';
import { sessionStartedAt } from '../../memory/index.js';
import type { ActiveSessionInfo } from '../../memory/index.js';
import { Notice } from 'obsidian';
import { log } from '../../../core/utils/Logger.js';

interface PersonaContext {
    formData: { personality: string };
    agent: Agent;
    agentManager: AgentManager;
    plugin: AgentsPlugin;
}

/**
 * @param {Object} ctx - shared context
 * @param {HTMLElement} el
 */
export async function renderProfileTab(ctx: PersonaContext, el: HTMLElement) {
    const { formData } = ctx;
    const grid = el.createDiv({ cls: 'cs-shards' });

    // Osobowość - jedyny prawdziwy głos duszy w prompcie (sekcja „KIM JESTEM").
    renderShard(grid, t('profile.persona.personality'), t('profile.persona.personality_hint'),
        formData.personality, 'textarea',
        (v) => formData.personality = v as string,
        { big: true, placeholder: t('profile.persona.personality_placeholder'), rows: 10 });

    await _renderActiveSessions(ctx, el);
}

/**
 * Panel aktywnych sesji. Dane przez publiczne API pamięci agenta
 * (`agentManager.getAgentMemory(name).listActiveSessions()`) - tak samo jak zakładka Pamięć
 * dostaje `memory`. Brak pamięci (agent bez zainicjowanego folderu) = sekcji po prostu nie ma:
 * pusty panel jest uczciwszy niż kłamliwe „Brak aktywnych sesji".
 */
async function _renderActiveSessions(ctx: PersonaContext, el: HTMLElement) {
    const { agent, agentManager } = ctx;
    const memory = agent ? agentManager?.getAgentMemory?.(agent.name) : null;
    if (!memory?.listActiveSessions) return;

    const head = el.createDiv({ cls: 'cs-section-head' });
    setSvg(head, UiIcons.history(14));
    head.createSpan({ text: t('profile.persona.sessions_header') });
    el.createDiv({ text: t('profile.persona.sessions_hint'), cls: 'setting-item-description' });

    let sessions: ActiveSessionInfo[] = [];
    try {
        sessions = await memory.listActiveSessions() || [];
    } catch (e: unknown) {
        el.createEl('p', { text: t('profile.memory.sessions_read_error') + (e as Error).message, cls: 'cs-focus-hint' });
        return;
    }

    if (sessions.length === 0) {
        el.createEl('p', { text: t('profile.persona.sessions_empty'), cls: 'cs-focus-hint' });
        return;
    }

    const list = el.createDiv({ cls: 'cs-mem-list' });
    _fillActiveSessions(ctx, list, sessions, async () => await memory.listActiveSessions() || []);
}

/** Wiersze listy. `reload` czyta sesje od nowa: po przejęciu przycisk ma zniknąć razem z etykietą. */
function _fillActiveSessions(ctx: PersonaContext, list: HTMLElement, sessions: ActiveSessionInfo[], reload: () => Promise<ActiveSessionInfo[]>) {
    const { agent, plugin } = ctx;
    list.empty();
    for (const session of sessions) {
        const label = _sessionLabel(session) + (session.ownership === 'foreign' ? ` · ${t('session.on_other_device')}`
            : session.ownership === 'ambiguous' ? ` · ${t('session.needs_repair')}` : '');
        // `--has-icon` = stan dla CSS telefonu (zamiast `:has(> .cs-mem-item__icon)`).
        const item = list.createDiv({ cls: 'cs-mem-item cs-mem-item--has-icon' });
        setSvg(item.createSpan({ cls: 'cs-mem-item__icon' }), UiIcons.file(12));
        item.createSpan({ cls: 'cs-mem-item__date', text: label });
        if (session.ownership !== 'ambiguous') {
            // Cudzą rozmowę czat najpierw każe przejąć, własną otwiera od razu w jej zakładce.
            const foreign = session.ownership === 'foreign';
            const open = item.createEl('button', { cls: foreign ? 'cs-session-takeover' : 'cs-session-open',
                text: t(foreign ? 'modal.takeover_session.confirm' : 'session.open_in_chat') });
            open.addEventListener('click', event => {
                event.stopPropagation();
                if (open.disabled) return;
                open.disabled = true;
                void (async () => {
                    try {
                        const { openProfileSession } = await import('../../chat/index.js');
                        await openProfileSession(plugin, agent.name, session.path);
                    } catch (error) {
                        log.error('Agents', 'Could not open the session in chat:', error);
                        new Notice(t('chat.open_failed'));
                    }
                    try {
                        // Także po Anuluj: wtedy sesja jest dalej cudza i wraca z aktywnym przyciskiem.
                        _fillActiveSessions(ctx, list, await reload(), reload);
                    } catch (error) {
                        log.warn('Agents', 'Could not refresh the session list:', error);
                        open.disabled = false;
                    }
                })();
            });
        }
        item.addEventListener('click', () => {
            void openHiddenFile(plugin.app, session.path, label, {
                agentName: agent.name, agentColor: agent.color || '', readOnly: true
            });
        });
    }
}

/**
 * Czas początku rozmowy na zegarze usera („2026-07-30  14:05"), ten sam co na zakładce czatu.
 * Bez trafienia w wzorzec - sama nazwa pliku (lepiej surowa niż zmyślona).
 */
function _sessionLabel(session: ActiveSessionInfo) {
    const name = String(session?.name || session?.path || '').split('/').pop()!.replace(/\.md$/, '');
    const started = sessionStartedAt(name);
    if (!started) return name;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())}  ${pad(started.getHours())}:${pad(started.getMinutes())}`;
}
