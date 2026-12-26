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
export { buildActiveArtifactBlock } from './artifactIndex.js';
export { collectUserRules, factoryPromptFingerprint } from './userRules.js';
export type {
    DecisionTreeOverride,
    DecisionTreeOverrides,
    UserRuleBlock,
    CollectUserRulesOptions,
} from './userRules.js';
