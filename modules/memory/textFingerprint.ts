/** Odcisk początku tekstu: długość i dwa niezależne skróty. Porównanie treści, nie zabezpieczenie kryptograficzne. */
export interface TextFingerprint { readonly length: number; readonly hash: number; readonly hash2: number }

/** FNV-1a and a separate multiply-add hash over UTF-16, in one synchronous pass. */
export function fingerprint(text: string, length = text.length): TextFingerprint {
    let hash = 0x811c9dc5;
    let hash2 = 5381;
    for (let i = 0; i < length; i++) {
        const code = text.charCodeAt(i);
        hash = Math.imul(hash ^ code, 0x01000193);
        hash2 = (Math.imul(hash2, 33) + code) | 0;
    }
    return { length, hash: hash >>> 0, hash2: hash2 >>> 0 };
}

export function sameFingerprint(a: TextFingerprint, b: TextFingerprint): boolean {
    return a.length === b.length && a.hash === b.hash && a.hash2 === b.hash2;
}
