import { maskSensitiveDeep } from '../../core/index.js';
import type { AgentLoopPartialSnapshot } from '../agent-loop/index.js';

/** Mask secrets, sensitive field values, and URL credentials across a partial snapshot without JSON round-trip. */
export function maskPartialSnapshot<T extends AgentLoopPartialSnapshot>(snapshot: T): T {
    return maskSensitiveDeep(snapshot, { redactUrlCredentials: true }) as T;
}
