/**
 * Stałe i drobne kształty logowania kontem ChatGPT oraz nazwane błędy konta.
 * Źródło: https://developers.openai.com/siwc/token-sharing-open-source/sign-in (grudzień 2026).
 */

export const ISSUER = 'https://auth.openai.com';
export const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
export const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
export const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`;

/** Jedyny adres, pod który wolno dołożyć token dostępu. */
export const API_ORIGIN = 'https://api.openai.com';
/** Wartość parametru `resource`, nie adres wywołania. */
export const RESOURCE = `${API_ORIGIN}/v1`;
export const RESPONSES_URL = `${RESOURCE}/responses`;
export const MODELS_URL = `${RESOURCE}/models`;

/** Tylko do pierwszej rejestracji; potem liczy się wydany identyfikator. */
export const REGISTRATION_CLIENT_ID = 'dynamic_agent_client';
export const AGENT_NAME = 'PKM Assistant';
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
export const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
export const CALLBACK_PATH = '/auth/callback';

/** Odświeżamy z zapasem, żeby token nie zgasł między sprawdzeniem a wysłaniem. */
export const REFRESH_MARGIN_MS = 5 * 60_000;
export const ATTEMPT_TTL_MS = 10 * 60_000;
export const AUTH_TIMEOUT_MS = 30_000;
/** Po tylu ms czuwania urządzenia odświeżenie bez odpowiedzi oddaje blokadę. */
export const REFRESH_GIVE_UP_MS = 2 * 60_000;
/** Zegar spóźniony o więcej niż tyle przespał uśpienie urządzenia. */
export const SLEPT_MS = 5_000;

/** Po tych kodach token odświeżania jest martwy; wszystko inne traktujemy jak chwilową awarię. */
export const FINAL_REFRESH_CODES: ReadonlySet<string> = new Set([
    'invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired',
    'refresh_token_invalidated', 'refresh_token_reused', 'invalid_client',
]);

/** Dlaczego z konta nie da się teraz skorzystać. */
export type AccountProblem = 'signed_out' | 'session_ended' | 'plan_off' | 'refresh_unavailable' | 'account_changed';

export class ChatGptAccountError extends Error {
    readonly problem: AccountProblem;

    constructor(problem: AccountProblem) {
        super(`ChatGPT account: ${problem}`);
        this.problem = problem;
    }
}

export function asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function asText(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

export function parseJson(text: string): unknown {
    try { return JSON.parse(text) as unknown; } catch { return null; }
}

/** `{error:"invalid_grant"}` albo `{error:{code}}`. Kod jest nazwą; zdania i śmieci nie przepuszczamy. */
export function authErrorCode(body: unknown): string | null {
    const error = asRecord(body)?.error;
    const code = typeof error === 'string' ? error : asText(asRecord(error)?.code);
    return /^[a-z0-9_]{1,60}$/i.test(code) ? code : null;
}

/** Formularz zawsze jako tekst: `requestUrl` nie przyjmuje `URLSearchParams`. */
export function formBody(fields: Record<string, string>): string {
    return new URLSearchParams(fields).toString();
}

export function base64Url(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(binary, char => char.charCodeAt(0));
}
