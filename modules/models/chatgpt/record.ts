/**
 * Jedyny zapis konta ChatGPT: jeden wpis na urządzeniu, nigdy w plikach vaulta.
 *
 * Vault jeździ między urządzeniami, a token odświeżania jest jednorazowy: kopia na drugim
 * urządzeniu wylogowałaby pierwsze. Jeden wpis zamiast kilku, bo nowa para tokenów musi wejść
 * razem albo wcale.
 */
import { asRecord, asText, parseJson } from './protocol.js';

export interface AccountRegistration {
    /** Wydany identyfikator klienta; należy do jednego konta i jednego workspace'u. */
    clientId: string;
    /** `sub` z potwierdzonego tokenu tożsamości. */
    subject: string;
    email: string | null;
}

export interface AccountSession {
    accessToken: string;
    refreshToken: string | null;
    idToken: string;
    /** Zegar tego urządzenia, milisekundy. */
    expiresAt: number;
    scopes: string[];
    /** Losowy znak tego logowania. Odświeżenie tokenu go nie zmienia, więc po nim widać, że ktoś zalogował się od nowa. */
    signInId: string;
}

export interface SignInAttempt {
    state: string;
    nonce: string;
    verifier: string;
    /** Identyfikator wysłany w żądaniu; `null` = pierwsza rejestracja. */
    clientId: string | null;
    /** Konto, do którego próba musi wrócić; `null` = nowe konto. */
    subject: string | null;
    /** Użytkownik wybrał "Użyj innego konta"; ponowne otwarcie przeglądarki ma o tym pamiętać. */
    otherAccount: boolean;
    redirectUri: string;
    expiresAt: number;
}

export interface AccountRecord {
    version: 1;
    /** Stały identyfikator tego urządzenia dla OpenAI (`ext_agent_host_id`). */
    hostId: string;
    registration: AccountRegistration | null;
    /** Identyfikator wydany w próbie, która jeszcze się nie udała. */
    issuedClientId: string | null;
    session: AccountSession | null;
    /** Sesję zakończyło OpenAI, a nie użytkownik. */
    ended: boolean;
    /** Tylko próba z wklejaniem adresu: na telefonie system potrafi ubić Obsidiana, gdy na wierzchu jest przeglądarka. */
    attempt: SignInAttempt | null;
}

export interface DeviceStore {
    read(): string | null;
    write(value: string): void;
}

function text(source: Record<string, unknown>, key: string): string | null {
    return asText(source[key]) || null;
}

function parseSession(raw: unknown): AccountSession | null {
    const source = asRecord(raw);
    const accessToken = source && text(source, 'accessToken');
    const idToken = source && text(source, 'idToken');
    if (!source || !accessToken || !idToken || typeof source.expiresAt !== 'number') return null;
    return {
        accessToken, idToken,
        refreshToken: text(source, 'refreshToken'),
        expiresAt: source.expiresAt,
        scopes: Array.isArray(source.scopes) ? source.scopes.filter((scope): scope is string => typeof scope === 'string') : [],
        signInId: asText(source.signInId),
    };
}

function parseAttempt(raw: unknown): SignInAttempt | null {
    const source = asRecord(raw);
    if (!source || typeof source.expiresAt !== 'number') return null;
    const [state, nonce, verifier, redirectUri] = ['state', 'nonce', 'verifier', 'redirectUri'].map(key => text(source, key));
    if (!state || !nonce || !verifier || !redirectUri) return null;
    return {
        state, nonce, verifier, redirectUri, expiresAt: source.expiresAt,
        clientId: text(source, 'clientId'), subject: text(source, 'subject'), otherAccount: source.otherAccount === true,
    };
}

/** `null` = nic czytelnego; wołacz zaczyna wtedy od czystego wpisu. */
export function parseRecord(raw: string | null): AccountRecord | null {
    const source = raw ? asRecord(parseJson(raw)) : null;
    const hostId = source && text(source, 'hostId');
    if (!source || !hostId) return null;
    const registered = asRecord(source.registration);
    const clientId = registered && text(registered, 'clientId');
    const subject = registered && text(registered, 'subject');
    const registration = registered && clientId && subject ? { clientId, subject, email: text(registered, 'email') } : null;
    return {
        version: 1,
        hostId,
        registration,
        issuedClientId: text(source, 'issuedClientId'),
        // Sesja bez znanego klienta jest bezużyteczna: odświeżenie wymaga jego identyfikatora.
        session: registration ? parseSession(source.session) : null,
        ended: source.ended === true,
        attempt: parseAttempt(source.attempt),
    };
}

export const SECRET_ID = 'pkm-assistant-chatgpt';
export const LOCAL_KEY = 'pkm-assistant.chatgpt';

type LocalStorageApp = {
    loadLocalStorage?: (key: string) => unknown;
    saveLocalStorage?: (key: string, value: unknown) => void;
};
type SecretStorageLike = { getSecret(id: string): string | null; setSecret(id: string, value: string): void };

/** Pęk kluczy Obsidiana jest od 1.11.4, a wtyczka wspiera 1.11.0, więc pytamy w locie. */
function secretStorage(app: unknown): SecretStorageLike | null {
    const candidate = (app as { secretStorage?: Partial<SecretStorageLike> } | null)?.secretStorage;
    return typeof candidate?.getSecret === 'function' && typeof candidate.setSecret === 'function' ? candidate as SecretStorageLike : null;
}

export function createDeviceStore(app: unknown): DeviceStore {
    const local = app as LocalStorageApp;
    const readLocal = (): string | null => asText(local.loadLocalStorage?.(LOCAL_KEY)) || null;
    return {
        read() {
            const secrets = secretStorage(app);
            if (!secrets) return readLocal();
            const stored = secrets.getSecret(SECRET_ID);
            if (stored) return stored;
            // Zapis sprzed aktualizacji Obsidiana przenosimy do pęku kluczy i kasujemy jawną kopię.
            const older = readLocal();
            if (!older) return null;
            try {
                secrets.setSecret(SECRET_ID, older);
                local.saveLocalStorage?.(LOCAL_KEY, null);
            } catch { /* zostaje stary zapis; następny odczyt spróbuje znowu */ }
            return older;
        },
        write(value) {
            const secrets = secretStorage(app);
            if (secrets) { secrets.setSecret(SECRET_ID, value); return; }
            if (typeof local.saveLocalStorage !== 'function') throw new Error('Device storage unavailable');
            local.saveLocalStorage(LOCAL_KEY, value);
        },
    };
}
