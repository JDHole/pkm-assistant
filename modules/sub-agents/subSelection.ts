export type SubSelection = { kind: 'user' } | { kind: 'model'; reason: string | null } | { kind: 'default' };

export function subSelectionFromArgs(args: unknown): SubSelection {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) return { kind: 'default' };
    if (!('aspect' in args) || typeof args.aspect !== 'string' || !args.aspect.trim()) return { kind: 'default' };
    if ('aspect_explicit' in args && args.aspect_explicit === true) return { kind: 'user' };
    const reason = 'reason' in args && typeof args.reason === 'string' ? args.reason.trim().slice(0, 200) : '';
    return { kind: 'model', reason: reason || null };
}
