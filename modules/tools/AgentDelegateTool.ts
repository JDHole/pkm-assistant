/**
 * AgentDelegateTool
 * MCP tool: Propose delegation of conversation to another agent.
 * Does NOT switch automatically - returns delegation data for UI to render a button.
 */
import { t, tm } from '../../core/i18n/index.js';
import { log } from '../../core/utils/Logger.js';
// `maskSensitiveData` — ta sama granica maskowania, co w `SubAgentRunner`.
import { maskSensitiveData } from '../../core/index.js';
import { sendAgentMail } from './KomunikatorTools.js';
import type { KomPlugin } from './KomunikatorTools.js';

/** Argumenty `agent_delegate` wg `inputSchema` (`context_summary` jest REQUIRED). */
interface AgentDelegateArgs {
    to_agent?: string;
    reason?: string;
    context_summary?: string;
    _invocationAgentName?: unknown;
    [extra: string]: unknown;
}

/** Agent w zakresie, jaki czyta to narzędzie. */
interface DelegateTargetAgent {
    name: string;
}

/** Minimalny widok AgentManagera. */
interface AgentDelegateManager {
    komunikatorManager?: unknown;
    getAgent(name: string | undefined): DelegateTargetAgent | null | undefined;
    getAllAgents(): DelegateTargetAgent[];
    /** Lista WIDOCZNYCH w komunikatorze — duchy nie mogą wyciec w błędzie „dostępni: …". */
    listKomunikatorAgents?(): DelegateTargetAgent[];
    getActiveAgent(): { name?: string } | null | undefined;
    isKomunikatorVisible?(agent: DelegateTargetAgent): boolean;
    _emit(event: string, payload: Record<string, unknown>): void;
}

/** Minimalny widok pluginu: tylko `agentManager`. */
interface AgentDelegatePlugin {
    agentManager?: AgentDelegateManager | null;
}

export function createAgentDelegateTool() {
    return {
        name: 'agent_delegate',
        get description() { return tm('mcp.agent_delegate.desc'); },
        get inputSchema() {
            return {
                type: 'object',
                properties: {
                    to_agent: {
                        type: 'string',
                        description: tm('mcp.agent_delegate.param.to_agent')
                    },
                    reason: {
                        type: 'string',
                        description: tm('mcp.agent_delegate.param.reason')
                    },
                    context_summary: {
                        type: 'string',
                        description: tm('mcp.agent_delegate.param.context_summary')
                    }
                },
                // context_summary WYMAGANY w schemacie — twarda reguła zamiast miękkiej
                // instrukcji w prompcie. Bez niego nowy agent nie ma kontekstu rozmowy (opis + param
                // to podkreślają). execute() i tak ma fallback ''=brak, więc kontrakt bezpieczny.
                required: ['to_agent', 'context_summary']
            };
        },

        execute: async (args: AgentDelegateArgs, _app: unknown, plugin: AgentDelegatePlugin | null | undefined) => {
            try {
                const agentManager = plugin?.agentManager;
                if (!agentManager) {
                    return { success: false, error: tm('mcp.agent_delegate.error.no_manager') };
                }

                // Validate recipient exists
                const toAgent = agentManager.getAgent(args.to_agent);
                if (!toAgent) {
                    // Lista „dostępni" WYŁĄCZNIE z widocznych w
                    // komunikatorze — `getAllAgents()` wypisywało też duchy, czyli błąd
                    // narzędzia był darmową enumeracją agentów ukrytych przed pocztą.
                    const available = (agentManager.listKomunikatorAgents?.() ?? agentManager.getAllAgents())
                        .map(a => a.name).join(', ');
                    return {
                        success: false,
                        error: tm('mcp.agent_delegate.error.not_found', { name: args.to_agent, available })
                    };
                }

                const fromName = (args?._invocationAgentName as string) || agentManager.getActiveAgent()?.name || 'System';

                // ── Kontekst do skrzynki adresata ──
                // Delegacja idzie przez `sendAgentMail`, czyli DOKŁADNIE ten sam kod co
                // `kom_send` — dzięki temu przechodzi komplet bramek poczty (filtr ducha po
                // stronie nadawcy, rate-limit, licznik odbić) zamiast wołać `sendMessage` wprost.
                //
                // Odmowa bramki (duch po którejkolwiek stronie, wyczerpany limit, łańcuch
                // odbić) NIE wywraca delegacji: kontekst niesie sam proposal
                // (`context_summary` w wyniku), więc nic nie ginie.
                if (!agentManager.komunikatorManager && args.context_summary) {
                    log.warn('AgentDelegateTool', `${tm('mcp.agent_delegate.error.no_communicator')}`);
                }
                if (args.context_summary) {
                    // Store v3 — bez osobnego pola kontekstu (powód doklejamy do treści).
                    const body = args.reason
                        ? `${args.context_summary}\n\n${t('communicator.field.context')}: ${args.reason}`
                        : args.context_summary;
                    const mail = await sendAgentMail(plugin as unknown as KomPlugin, {
                        from: fromName,
                        to: args.to_agent as string,
                        subject: t('mcp.agent_delegate.msg.subject', { from: fromName }),
                        content: body,
                    });
                    // Event `communicator:message_sent` emituje już `sendAgentMail` (odbiorcy
                    // czytają samą nazwę zdarzenia), więc drugi raz go tu nie wypychamy.
                    if (!mail.success) {
                        log.warn('AgentDelegateTool', 'Kontekst nie trafil do skrzynki:', mail.error);
                    }
                }

                // Return delegation proposal - chat_view.js will render a button
                return {
                    success: true,
                    delegation: true,
                    to_agent: args.to_agent,
                    to_name: toAgent.name,
                    from_agent: fromName,
                    reason: args.reason || tm('mcp.agent_delegate.msg.default_reason', { from: fromName }),
                    context_summary: args.context_summary || '',
                    message: tm('mcp.agent_delegate.msg.proposal', { name: toAgent.name })
                };
            } catch (e) {
                // Ten sam catch i ta sama klasa co w `delegate` — komunikat idzie MODELOWI
                // i do transkryptu, więc wyjątek z zapisu poczty (adapter vaulta, błąd I/O
                // z pełną ścieżką systemową) albo z rozwiązania agenta nie może wracać surowy.
                log.error('AgentDelegateTool', 'Error:', e);
                return { success: false, error: maskSensitiveData(String((e as Error)?.message ?? e)) };
            }
        }
    };
}
