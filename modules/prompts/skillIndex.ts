/**
 * skillIndex.js - cienki indeks skilli do system promptu.
 *
 * Model NIE ma już narzędzi skill_list/skill_execute. Odkrywalność skilli = ten indeks
 * (nazwa + opis + ścieżka SKILL.md) wstrzykiwany do system promptu od startu; pełny przepis
 * model wciąga narzędziem `read(ścieżka)`. Skille manual-only (`disable-model-invocation`)
 * lądują na osobnej, krótkiej liście „tylko na wyraźne życzenie usera".
 *
 * BUDŻET: cała sekcja capowana (domyślnie ~8000 znaków - wzór Codex 2%/8k, bierzemy flat 8k).
 * Nadmiarowe skille wypadają, a zamykająca linia kieruje do list(".pkm-assistant/skills").
 *
 * Pure module (zależność tylko od i18n) → testowalny node'em (PromptBuilder przez łańcuch
 * importów wciąga `obsidian`, więc logika indeksu musi żyć osobno, żeby dało się ją pokryć).
 */
import { tm } from '../../core/i18n/index.js';

export const SKILL_INDEX_MAX_CHARS = 8000;

export interface PromptSkill {
    name: string;
    description?: string;
    path?: string;
    icon?: string;
    disableModelInvocation?: boolean;
}

/**
 * Zbuduj tekst indeksu skilli.
 * @param {Array<{name:string, description?:string, path?:string, icon?:string, disableModelInvocation?:boolean}>} skills
 * @param {number} [maxChars=SKILL_INDEX_MAX_CHARS] - budżet znaków sekcji (nadmiar → linia „…i N kolejnych")
 * @returns {string} pusty string gdy brak skilli
 */
export function buildSkillIndex(skills: unknown = [], maxChars: number = SKILL_INDEX_MAX_CHARS): string {
    if (!Array.isArray(skills) || skills.length === 0) return '';

    const rows = skills.map((skill: PromptSkill) => {
        const icon = skill.icon || '⚡';
        const description = skill.description || tm('prompt.dt.no_description');
        const path = skill.path ? ` → ${skill.path}` : '';
        return { manual: skill.disableModelInvocation === true, line: `  ${icon} ${skill.name}: ${description}${path}` };
    });
    const lines: string[] = [];
    let used = 0;
    let omitted = 0;
    for (const [manual, heading] of [[false, tm('prompt.dt.your_skills')], [true, tm('prompt.dt.manual_skills')]] as const) {
        const group = rows.filter(row => row.manual === manual);
        if (group.length === 0) continue;
        lines.push(heading + ':');
        used += heading.length + 2;
        for (const { line } of group) {
            if (used + line.length + 1 > maxChars && lines.length > 1) {
                omitted++;
                continue;
            }
            lines.push(line);
            used += line.length + 1;
        }
    }
    if (omitted > 0) lines.push(`  ${tm('prompt.dt.skill_index_more', { count: omitted })}`);
    return lines.join('\n');
}
