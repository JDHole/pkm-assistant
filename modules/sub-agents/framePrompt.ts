/**
 * Factory sub-agent task frame — sub-agents domain.
 *
 * The FIXED scaffolding of a sub-agent's system prompt (thin template): header, the
 * "pull memory" hint, and the shared rules. The mechanical, per-task sections (the custom method
 * from KNOWLEDGE.md, SCOPE from config, BUDGET from limits) are still composed in code and injected
 * into the placeholders. Resolved via the agent>global>factory chain (`resolveWorkPrompt`), so a
 * user can reshape the frame globally (Settings→Prompt) or per parent agent.
 *
 * Tekst ramy mieszka w słownikach i18n pod kluczem `subagent.frame` (PL+EN) i jest liczony
 * leniwie przy użyciu (`defaultSubAgentFramePrompt()`), domyślnie w języku instrukcji modelu
 * (`getInstructionLocale()`). Bloki wstrzykiwane w `{{METHOD}}`/`{{SCOPE}}`/`{{BUDGET}}` idą
 * przez klucze `subagent.frame.*` przez `tm()` (skleja je `SubAgentRunner._buildTaskPrompt`).
 *
 * Placeholders (filled by SubAgentRunner._buildTaskPrompt):
 *  - {{SUB_NAME}}    — config.name
 *  - {{AGENT_NAME}}  — parent agent name
 *  - {{DESCRIPTION}} — config.description (albo `subagent.frame.default_description`)
 *  - {{METHOD}}      — config.prompt (custom method, soft-capped) or empty
 *  - {{SCOPE}}       — SCOPE block when config.scope has any non-empty field, else empty
 *  - {{BUDGET}}      — BUDGET block (iterations + max tool result size)
 */
import { getInstructionLocale, t } from '../../core/i18n/index.js';

/**
 * Fabryczna rama zadania sub-agenta w podanym języku (domyślnie: bieżący język instrukcji modelu).
 * Nieznany kod języka = angielski, dokładnie jak `t()` w `core/i18n`.
 */
export function defaultSubAgentFramePrompt(locale: string = getInstructionLocale(), mayAskParent = true): string {
    const loc = locale === 'pl' ? 'pl' : 'en';
    const frame = t('subagent.frame', undefined, loc);
    if (mayAskParent) return frame;
    const rule5 = frame.lastIndexOf('\n5. ');
    return rule5 >= 0 ? frame.slice(0, rule5) : frame;
}
