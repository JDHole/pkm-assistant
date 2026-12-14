/**
 * Kanoniczna konwersja glob-wzorca (`*` / `**`) na regex.
 *
 * Znaki poza gwiazdkami są dosłowne, również metaznaki regex.
 * Jedynym żywym wołaczem jest dziś `AccessGuard._matchesEntry`.
 */
export function globPatternToRegex(pattern: string): RegExp {
    const regexStr = pattern.split(/(\*\*|\*)/).map(part => {
        if (part === '**') return '.*';
        if (part === '*') return '[^/]*';
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('');
    return new RegExp(`^${regexStr}$`);
}
