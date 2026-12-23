/** Sprawdzenie tokenu tożsamości: podpis RS256 z kluczy OpenAI, potem wystawca, odbiorca, ważność i nonce. */
import { ISSUER, asRecord, asText, fromBase64Url, parseJson } from './protocol.js';

/** Zegary urządzeń się różnią; token świeżo po logowaniu nie może przez to odpaść. */
const CLOCK_LEEWAY_MS = 5 * 60_000;

export interface VerifiedIdentity {
    subject: string;
    email: string | null;
}

export interface IdTokenExpectation {
    clientId: string;
    nonce: string;
    now: number;
}

function part(text: string | undefined): Record<string, unknown> | null {
    try { return asRecord(parseJson(new TextDecoder().decode(fromBase64Url(text ?? '')))); } catch { return null; }
}

/** `null` = token odrzucony. Powodu nie podajemy dalej, bo użytkownik i tak może tylko zalogować się od nowa. */
export async function verifyIdToken(
    token: string, jwks: unknown, expected: IdTokenExpectation, subtle: SubtleCrypto,
): Promise<VerifiedIdentity | null> {
    const parts = token.split('.');
    const header = part(parts[0]);
    const claims = part(parts[1]);
    if (parts.length !== 3 || !header || !claims || header.alg !== 'RS256') return null;

    const keys = asRecord(jwks)?.keys;
    const key = (Array.isArray(keys) ? keys : []).map(asRecord).find(candidate => candidate?.kty === 'RSA' && candidate.kid === header.kid);
    const [n, e] = [asText(key?.n), asText(key?.e)];
    if (!n || !e) return null;
    try {
        const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
        const imported = await subtle.importKey('jwk', { kty: 'RSA', n, e }, algorithm, false, ['verify']);
        const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
        if (!await subtle.verify(algorithm.name, imported, fromBase64Url(parts[2]), signed)) return null;
    } catch {
        return null;
    }

    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const subject = asText(claims.sub);
    const valid = claims.iss === ISSUER
        && audience.includes(expected.clientId)
        && (audience.length === 1 || claims.azp === expected.clientId)
        && typeof claims.exp === 'number' && claims.exp * 1000 > expected.now - CLOCK_LEEWAY_MS
        && claims.nonce === expected.nonce;
    return valid && subject ? { subject, email: asText(claims.email) || null } : null;
}

/** Konto z tokenu, którego podpisu nie sprawdzamy; wolno tylko porównać z kontem już potwierdzonym. */
export function unverifiedSubject(token: string): string {
    return asText(part(token.split('.')[1])?.sub);
}
