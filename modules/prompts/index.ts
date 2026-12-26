/**
 * modules/prompts - publiczne API budowania system prompta agenta.
 *
 * To są JEDYNE drzwi na zewnątrz modułu. Reszta pluginu importuje stąd, nie z bebechów.
 * Szczegóły: CLAUDE.md w tym folderze.
 */

export { PromptBuilder, renderMobileEnvironment } from './PromptBuilder.js';
export { buildActiveArtifactBlock } from './artifactIndex.js';
export type { MobileEnvironment } from './PromptBuilder.js';
export type { PromptSkill } from './skillIndex.js';
export {
    collectUserRules,
    factoryPromptFingerprint,
    LEGACY_SECTION_NAMES,
    currentSectionKey,
    sectionAliases,
    findDisabledSectionKey,
    isSectionDisabled,
} from './userRules.js';
export type {
    DecisionTreeOverride,
    DecisionTreeOverrides,
    UserRuleBlock,
    CollectUserRulesOptions,
} from './userRules.js';
