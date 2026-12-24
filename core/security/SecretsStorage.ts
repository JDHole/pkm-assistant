/**
 * SecretsStorage - local encrypted API key storage.
 *
 * v2.0 intentionally keeps one supported backend: a user-provided master
 * password deriving an AES-GCM key. Native Obsidian secret storage can return in
 * v2.1 after its public API and at-rest guarantees are verified.
 */

import { MASTER_PASSWORD_MIN_LENGTH } from './masterPasswordPolicy.js';
import { cloneConfig, mergeExternalChanges } from '../runtime/configMerge.js';
import { hostWindow } from '../utils/hostWindow.js';

// Prefiks id NOWYCH sekretów. Stare id `obsek-*` żyją dalej w mapie
// `settings.pkmAssistant.secureStorage.refs` u userów i są w pełni poprawne —
// odszyfrowanie idzie po refs, nie po tym prefiksie.
const DEFAULT_NAMESPACE = 'pkm-assistant';

/** Stała wartość kontrolna szyfrowana w `secureStorage.verifier`, niezależna od liczby sekretów. */
const PASSWORD_VERIFIER_VALUE = 'pkm-assistant-vault-verifier-v1';

/** Zaszyfrowany sekret zapisany w ustawieniach (wszystko base64). */
export interface EncryptedSecret {
    salt: string;
    iv: string;
    data: string;
}

/** Nierozszyfrowane lub osierocone wpisy ze starszego sejfu zachowane pod `secureStorage.legacy`. */
export interface LegacySecureStorageSlice {
    masterSalt?: string;
    refs?: Record<string, string>;
    encrypted?: Record<string, EncryptedSecret>;
}

/** Wynik `enableWithPassword` — zapisany wycinek sejfu oraz liczniki odzysku ze starszego sejfu. */
export interface EnableWithPasswordResult {
    secureStorage: SecureStorageSlice;
    recovered: number;
    unrecovered: number;
}

/** Slice `settings.pkmAssistant.secureStorage`. */
export interface SecureStorageSlice {
    enabled?: boolean;
    backend?: string;
    masterSalt?: string;
    /** Zaszyfrowana stała kontrolna do weryfikacji hasła także dla pustego sejfu. */
    verifier?: EncryptedSecret;
    /** fieldPath → id sekretu (stare id `obsek-*` żyją tu dalej, patrz nagłówek pliku). */
    refs?: Record<string, string>;
    /** id sekretu → zaszyfrowana wartość. */
    encrypted?: Record<string, EncryptedSecret>;
    /** Nieodzyskane wpisy ze starszego sejfu (wyłącznie do kolejnej próby odzysku przy włączeniu). */
    legacy?: LegacySecureStorageSlice;
}

/**
 * Ustawienia pluginu widziane przez sejf. Index signature jest tu ISTOTNA: ścieżki
 * z `SECRET_FIELD_PATHS` są kropkowane i rozwiązywane dynamicznie (`getPath`).
 */
export interface SecretsSettings {
    pkmAssistant?: { secureStorage?: SecureStorageSlice; [key: string]: unknown };
    [key: string]: unknown;
}

/** Klucz wyprowadzony z hasła głównego + sól, w której go wyprowadzono (base64). */
export interface PasswordKey {
    key: CryptoKey;
    salt: string;
}

/** Raport z `hydrateSettings` — ile kluczy wróciło do pamięci i czego zabrakło. */
export interface HydrateStatus {
    hydrated: number;
    missing: string[];
    locked: boolean;
    errors: Array<{ fieldPath: string; message: string }>;
}

/** Wynik weryfikacji hasła i odblokowania sejfu wobec ustawień. */
export type UnlockSettingsResult =
    | { ok: true; status: HydrateStatus; verifierCreated: boolean }
    | { ok: false; reason: 'invalid-password'; status: HydrateStatus }
    | { ok: false; reason: 'error'; error: unknown; status: HydrateStatus };

/** Operacje dostępne wewnątrz jednej sekcji krytycznej `runSerialized` bez ryzyka zakleszczenia. */
export interface SerializedSecretsContext {
    prepareSettingsForSave(settings: SecretsSettings): Promise<SecretsSettings>;
    updateSettingsSecret(settings: SecretsSettings, fieldPath: string, value: string): Promise<void>;
    disable(settings: SecretsSettings): Promise<boolean>;
    migratePlainSettings(settings: SecretsSettings): Promise<SecureStorageSlice>;
    hydrateSettings(settings: SecretsSettings): Promise<HydrateStatus>;
    persist(save: () => Promise<void> | void): Promise<void>;
    /** Dołóż do `settings` zmiany między `base` a `theirs`, czyli to, co w pliku zmienił ktoś inny. */
    mergeFromDisk(settings: SecretsSettings, base: SecretsSettings, theirs: SecretsSettings): Promise<void>;
}

/** Opcje konstruktora. */
export interface SecretsStorageOptions {
    namespace?: string;
}

/** Minimalny kształt błędu w `catch` (err jest `unknown`). */
type ErrLike = { message?: string };

/** Skrót na „dowolny obiekt" — potrzebny przy chodzeniu po ścieżkach kropkowanych. */
type AnyRecord = Record<string, unknown>;

interface PropertySnapshot {
    path: string;
    exists: boolean;
    descriptor?: PropertyDescriptor;
}

interface SecretsStateSnapshot {
    hadPkmAssistant: boolean;
    hadSecureStorage: boolean;
    secureStorage: SecureStorageSlice | undefined;
    fields: PropertySnapshot[];
}

// Bez `export` — zero konsumentów poza tym plikiem.
const SECRET_FIELD_PATHS: readonly string[] = [
    'pkmAssistant.chat.apiKeys.anthropic',
    'pkmAssistant.chat.apiKeys.openai',
    'pkmAssistant.chat.apiKeys.deepseek',
    'pkmAssistant.chat.apiKeys.gemini',
    'pkmAssistant.chat.apiKeys.groq',
    'pkmAssistant.chat.apiKeys.xai',
    'pkmAssistant.chat.apiKeys.open_router',
    'pkmAssistant.embedding.apiKeys.openai',
    'pkmAssistant.embedding.apiKeys.ollama',
    'pkmAssistant.embedding.apiKeys.lm_studio',
    'pkmAssistant.embedding.apiKeys.gemini',
    // Web Search: klucz per dostawca. Stare wspólne `apiKey` ZOSTAJE na liście —
    // user, który go nie przeklikał, dalej ma go schowanego w sejfie.
    'pkmAssistant.webSearch.apiKey',
    'pkmAssistant.webSearch.apiKeys.jina',
    'pkmAssistant.webSearch.apiKeys.tavily',
    'pkmAssistant.webSearch.apiKeys.brave',
    'pkmAssistant.webSearch.apiKeys.serper',
    'pkmAssistant.imageGen.stability_api_key',
    'pkmAssistant.imageGen.replicate_api_key',
    'pkmAssistant.stt.deepgram_api_key',
    'pkmAssistant.stt.assemblyai_api_key',
];
const SECRET_FIELD_PATH_SET = new Set<string>(SECRET_FIELD_PATHS);
const FORBIDDEN_RECORD_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

/**
 * Usuwa jawne pola objęte sejfem z kopii ustawień, gdy sejf jest włączony.
 * Współdzielone między zapisem głównym (`prepareSettingsForSave`) a tworzeniem kopii zapasowych.
 */
export function sanitizeSettingsForSave(settings: SecretsSettings): SecretsSettings {
    if (!settings?.pkmAssistant?.secureStorage?.enabled) return settings;
    const copy = JSON.parse(JSON.stringify(settings)) as SecretsSettings;
    for (const path of SECRET_FIELD_PATHS) deletePath(copy, path);
    return copy;
}

export class SecretsStorage {
    private _queue: Promise<void> = Promise.resolve();
    /**
     * Licznik synchronicznego wejścia zagnieżdżonego (np. `ops.persist(save)` wywołujące
     * synchronicznie `SettingsStore.save()` → `PluginRuntime.saveSettings()`).
     * W jednowątkowym JS jest > 0 wyłącznie w synchronicznym prologu przed pierwszym `await`,
     * więc równoległe wywołania z innych tur ZAWSZE widzą 0 i wchodzą do wspólnej kolejki.
     */
    private _syncOwnerDepth = 0;

    // `declare` = sama deklaracja typu, zero emitu.
    declare app: unknown;
    declare namespace: string;
    declare passwordKey: PasswordKey | null;

    constructor(app: unknown, options: SecretsStorageOptions = {}) {
        this.app = app;
        this.namespace = options.namespace || DEFAULT_NAMESPACE;
        this.passwordKey = null;
    }

    get backend(): 'master-password' | 'unavailable' {
        if (this._crypto()) return 'master-password';
        return 'unavailable';
    }

    // WebCrypto przez `hostWindow` (Obsidian: window, Node: globalThis) — ten plik jest node-safe (testowany wprost
    // przez AVA, `security_hardening.test.ts`) w gołym Node, gdzie `window` nie istnieje, ale
    // `hostWindow.crypto` tak (Node ma natywne WebCrypto pod `globalThis`, tak samo jak
    // przeglądarka/Electron renderer).
    _crypto(): SubtleCrypto | null {
        return hostWindow.crypto?.subtle || null;
    }

    /**
     * Wykonuje operację w jednej wspólnej kolejce sejfu i zapisu ustawień.
     */
    runSerialized<T>(operation: (ops: SerializedSecretsContext) => Promise<T>): Promise<T> {
        const ops = this._createSerializedContext();
        if (this._syncOwnerDepth > 0) {
            return operation(ops);
        }
        const task = this._queue.then(() => operation(ops));
        this._queue = task.then(() => undefined, () => undefined);
        return task;
    }

    makeSecretId(fieldPath: string): string {
        return `${this.namespace}-${fieldPath}`
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '');
    }

    /**
     * @param id - `unknown`, bo metoda sama waliduje kształt i rzuca własnym błędem
     * @param value - jw.
     * @param settings
     */
    async setSecret(
        id: unknown,
        value: unknown,
        settings: SecretsSettings | null = null,
    ): Promise<{ backend: string; id: string }> {
        return this.runSerialized(() => this._setSecretUnlocked(id, value, settings));
    }

    async getSecret(id: unknown, settings: SecretsSettings | null = null): Promise<string | null> {
        return this._getSecretUnlocked(id, settings);
    }

    async updateSettingsSecret(settings: SecretsSettings, fieldPath: string, value: string): Promise<void> {
        return this.runSerialized(ops => ops.updateSettingsSecret(settings, fieldPath, value));
    }

    /**
     * Atomowa zmiana pól sekretnych + zapis na dysk w jednej sekcji krytycznej.
     * Gdy zapis (lub mutacja) rzuci błąd, stan w pamięci wraca do migawki sprzed operacji.
     */
    async runAtomicSettingsUpdate<T>(
        settings: SecretsSettings,
        paths: readonly string[],
        mutate: (ops: SerializedSecretsContext) => Promise<T>,
        persist: () => Promise<void> | void,
    ): Promise<T> {
        return this.runSerialized(async ops => {
            const snapshot = snapshotSecretsState(settings, paths);
            try {
                const value = await mutate(ops);
                await ops.persist(persist);
                return value;
            } catch (error) {
                restoreSecretsState(settings, snapshot);
                throw error;
            }
        });
    }

    async disable(settings: SecretsSettings): Promise<boolean> {
        return this.runSerialized(ops => ops.disable(settings));
    }

    /**
     * Atomowe wyłączenie sejfu + zapis na dysk w jednej sekcji krytycznej.
     * Błąd zapisu przywraca sejf w pamięci do stanu sprzed wyłączenia.
     */
    async disableAndPersist(settings: SecretsSettings, persist: () => Promise<void> | void): Promise<boolean> {
        return this.runSerialized(async ops => {
            const snapshot = snapshotSecretsState(settings, SECRET_FIELD_PATHS);
            const disabled = await ops.disable(settings);
            if (!disabled) return false;
            try {
                await ops.persist(persist);
                return true;
            } catch (error) {
                restoreSecretsState(settings, snapshot);
                throw error;
            }
        });
    }

    /**
     * Atomowe włączenie sejfu hasłem głównym: próba odzysku starych szyfrogramów (z pozostałości
     * wyłączonego sejfu oraz z `legacy`), wyprowadzenie klucza, szyfrowanie wszystkich kluczy
     * i weryfikatora odbywa się przed mutacją ustawień; błąd zapisu cofa całość.
     */
    async enableWithPassword(
        settings: SecretsSettings,
        password: string,
        persist?: () => Promise<void> | void,
    ): Promise<EnableWithPasswordResult> {
        return this.runSerialized(async ops => {
            const { subtle, getRandomValues } = this._requireCrypto();
            validateMasterPassword(password);
            const recovery = await this._stageLegacyRecovery(settings, password, subtle);
            const salt = getRandomValues(new Uint8Array(16));
            const candidateKey = await derivePasswordKey(password, salt, subtle);
            const staged = await this._stageMigration(
                settings,
                candidateKey,
                subtle,
                getRandomValues,
                recovery.recoveredPlain,
            );
            const snapshot = snapshotSecretsState(settings, SECRET_FIELD_PATHS);
            const previousKey = this.passwordKey;
            try {
                const secure = this._commitStagedMigration(settings, candidateKey, {
                    ...staged,
                    legacy: recovery.nextLegacy,
                    updateLegacy: true,
                });
                this.passwordKey = candidateKey;
                if (persist) await ops.persist(persist);
                return {
                    secureStorage: secure,
                    recovered: recovery.recovered,
                    unrecovered: recovery.unrecovered,
                };
            } catch (error) {
                this.passwordKey = previousKey;
                restoreSecretsState(settings, snapshot);
                throw error;
            }
        });
    }

    /**
     * @param password
     * @param saltBase64 - brak / `null` / `undefined` = losujemy nową sól (kod pyta o samą
     *   „prawdziwość", więc typ obejmuje oba kształty pustki)
     */
    async unlock(password: string, saltBase64: string | null | undefined = null): Promise<{ salt: string }> {
        const { subtle, getRandomValues } = this._requireCrypto();
        validateMasterPassword(password);
        const salt = saltBase64 ? base64ToBytes(saltBase64) : getRandomValues(new Uint8Array(16));
        const derived = await derivePasswordKey(password, salt, subtle);
        this.passwordKey = derived;
        return { salt: derived.salt };
    }

    /**
     * Wyprowadza klucz z hasła i weryfikuje go (weryfikatorem oraz istniejącymi szyfrogramami)
     * PRZED przypisaniem `this.passwordKey`. W starszym sejfie bez weryfikatora tworzy weryfikator
     * przy pierwszym poprawnym odblokowaniu.
     */
    async unlockForSettings(
        password: string,
        settings: SecretsSettings,
    ): Promise<UnlockSettingsResult> {
        return this.runSerialized(async () => {
            const refs = settings?.pkmAssistant?.secureStorage?.refs || {};
            const buildFailureStatus = (errorMessage?: string): HydrateStatus => {
                const missing = Object.keys(refs);
                return {
                    hydrated: 0,
                    missing,
                    locked: missing.length > 0,
                    errors: errorMessage
                        ? (missing.length > 0
                            ? missing.map(fieldPath => ({ fieldPath, message: errorMessage }))
                            : [{ fieldPath: 'pkmAssistant.secureStorage.verifier', message: errorMessage }])
                        : [],
                };
            };

            let subtle: SubtleCrypto;
            let getRandomValues: Crypto['getRandomValues'];
            let candidateKey: PasswordKey;
            try {
                const cryptoProvider = this._requireCrypto();
                subtle = cryptoProvider.subtle;
                getRandomValues = cryptoProvider.getRandomValues;
                validateMasterPassword(password);
                const saltBase64 = settings?.pkmAssistant?.secureStorage?.masterSalt;
                const salt = saltBase64 ? base64ToBytes(saltBase64) : getRandomValues(new Uint8Array(16));
                candidateKey = await derivePasswordKey(password, salt, subtle);
            } catch (error) {
                return {
                    ok: false,
                    reason: 'error',
                    error,
                    status: buildFailureStatus((error as ErrLike)?.message || String(error)),
                };
            }

            const secureStorage = settings?.pkmAssistant?.secureStorage;
            if (secureStorage?.verifier) {
                try {
                    const check = await decryptWithKey(secureStorage.verifier, candidateKey, subtle);
                    if (check !== PASSWORD_VERIFIER_VALUE) {
                        return {
                            ok: false,
                            reason: 'invalid-password',
                            status: buildFailureStatus('Invalid master password'),
                        };
                    }
                } catch (error) {
                    return {
                        ok: false,
                        reason: 'invalid-password',
                        status: buildFailureStatus((error as ErrLike)?.message || String(error)),
                    };
                }
            } else {
                const encryptedEntries = Object.values(secureStorage?.encrypted ?? {});
                if (encryptedEntries.length > 0) {
                    let decryptedCount = 0;
                    let lastErrorMessage = '';
                    for (const entry of encryptedEntries) {
                        try {
                            const decrypted = await decryptWithKey(entry, candidateKey, subtle);
                            if (decrypted !== null) decryptedCount += 1;
                        } catch (error) {
                            lastErrorMessage = (error as ErrLike)?.message || String(error);
                        }
                    }
                    if (decryptedCount === 0) {
                        return {
                            ok: false,
                            reason: 'invalid-password',
                            status: buildFailureStatus(lastErrorMessage || 'Invalid master password'),
                        };
                    }
                }
            }

            const needsVerifier = !secureStorage?.verifier;
            const createdVerifier = needsVerifier
                ? await encryptWithKey(PASSWORD_VERIFIER_VALUE, candidateKey, subtle, getRandomValues)
                : null;

            // Klucz staje się aktywny DOPIERO po pełnej weryfikacji (N3).
            this.passwordKey = candidateKey;
            const status = await this._hydrateSettingsUnlocked(settings);

            if (createdVerifier) {
                const secure = ensureSecureStorage(settings);
                secure.masterSalt = candidateKey.salt;
                secure.verifier = createdVerifier;
            }

            return { ok: true, status, verifierCreated: createdVerifier !== null };
        });
    }

    lock(): void {
        this.passwordKey = null;
    }

    /** Protect legacy enumerable values before serializing enabled secure storage. */
    async prepareSettingsForSave(settings: SecretsSettings): Promise<SecretsSettings> {
        return this.runSerialized(ops => ops.prepareSettingsForSave(settings));
    }

    // Bramka zamkniętego sejfu żyła TYLKO u wołaczy (`setSecret`,
    // `getSecret`) — wywołanie wprost dawało gołe TypeError na `null.key`. Teraz obie metody
    // bronią się same (ten sam komunikat co u wołacza), a zawężenie zastępuje rzutowania.
    async encryptWithPassword(value: string): Promise<EncryptedSecret> {
        const { subtle, getRandomValues } = this._requireCrypto();
        const key = this.passwordKey;
        if (!key) throw new Error('SecretsStorage is locked');
        return encryptWithKey(value, key, subtle, getRandomValues);
    }

    async decryptWithPassword(encrypted: EncryptedSecret | null | undefined): Promise<string | null> {
        if (!encrypted?.iv || !encrypted?.data) return null;
        const { subtle } = this._requireCrypto();
        const key = this.passwordKey;
        if (!key) throw new Error('SecretsStorage is locked');
        return decryptWithKey(encrypted, key, subtle);
    }

    async migratePlainSettings(settings: SecretsSettings): Promise<SecureStorageSlice> {
        return this.runSerialized(ops => ops.migratePlainSettings(settings));
    }

    async hydrateSettings(settings: SecretsSettings): Promise<HydrateStatus> {
        return this._hydrateSettingsUnlocked(settings);
    }

    // ── wewnętrzne operacje bez ponownego kolejkowania ───────────────────────

    private _createSerializedContext(): SerializedSecretsContext {
        return {
            prepareSettingsForSave: settings => this._prepareSettingsForSaveUnlocked(settings),
            updateSettingsSecret: (settings, fieldPath, value) => this._updateSettingsSecretUnlocked(settings, fieldPath, value),
            disable: settings => this._disableUnlocked(settings),
            migratePlainSettings: settings => this._migratePlainSettingsUnlocked(settings),
            hydrateSettings: settings => this._hydrateSettingsUnlocked(settings),
            persist: save => this._invokeNested(save),
            mergeFromDisk: (settings, base, theirs) => this._mergeFromDiskUnlocked(settings, base, theirs),
        };
    }

    private async _invokeNested<T>(cb: () => Promise<T> | T): Promise<T> {
        this._syncOwnerDepth += 1;
        let result: Promise<T> | T;
        try {
            result = cb();
        } finally {
            this._syncOwnerDepth -= 1;
        }
        return await result;
    }

    private _requireCrypto(): { subtle: SubtleCrypto; getRandomValues: Crypto['getRandomValues'] } {
        const subtle = this._crypto();
        const cryptoObj = hostWindow.crypto;
        if (!subtle || !cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
            throw new Error('Secure storage unavailable: Web Crypto API missing');
        }
        return {
            subtle,
            getRandomValues: cryptoObj.getRandomValues.bind(cryptoObj),
        };
    }

    private async _setSecretUnlocked(
        id: unknown,
        value: unknown,
        settings: SecretsSettings | null = null,
    ): Promise<{ backend: string; id: string }> {
        if (!id || typeof id !== 'string') throw new Error('Secret id is required');
        if (typeof value !== 'string') throw new Error('Secret value must be a string');

        if (!settings) throw new Error('Settings object required for master-password fallback');
        const { subtle, getRandomValues } = this._requireCrypto();
        const key = this.passwordKey;
        if (!key) throw new Error('SecretsStorage is locked');
        const encrypted = await encryptWithKey(value, key, subtle, getRandomValues);
        const secure = ensureSecureStorage(settings);
        secure.encrypted = secure.encrypted || {};
        secure.encrypted[id] = encrypted;
        return { backend: 'master-password', id };
    }

    private async _getSecretUnlocked(id: unknown, settings: SecretsSettings | null = null): Promise<string | null> {
        if (!id || typeof id !== 'string') return null;

        if (!settings || !this.passwordKey) return null;
        const encrypted = settings?.pkmAssistant?.secureStorage?.encrypted?.[id];
        if (!encrypted) return null;
        return this.decryptWithPassword(encrypted);
    }

    private async _updateSettingsSecretUnlocked(settings: SecretsSettings, fieldPath: string, value: string): Promise<void> {
        if (!settings.pkmAssistant?.secureStorage?.enabled) {
            if (value) defineRuntimeSecret(settings, fieldPath, value, true);
            else deletePath(settings, fieldPath);
            return;
        }
        const key = this.passwordKey;
        if (!key) throw new Error('SecretsStorage is locked');
        const secure = ensureSecureStorage(settings);
        const refs = secure.refs ??= {};
        const id = refs[fieldPath] || this.makeSecretId(fieldPath);
        if (value) {
            const { subtle, getRandomValues } = this._requireCrypto();
            const encrypted = await encryptWithKey(value, key, subtle, getRandomValues);
            secure.encrypted = secure.encrypted || {};
            secure.encrypted[id] = encrypted;
            refs[fieldPath] = id;
            defineRuntimeSecret(settings, fieldPath, value);
        } else {
            delete refs[fieldPath];
            if (secure.encrypted) delete secure.encrypted[id];
            deletePath(settings, fieldPath);
        }
    }

    private async _disableUnlocked(settings: SecretsSettings): Promise<boolean> {
        if (!this.passwordKey) return false;
        const secure = ensureSecureStorage(settings);
        const values: Array<[string, string]> = [];
        for (const [path, id] of Object.entries(secure.refs || {})) {
            let value: string | null;
            try { value = await this._getSecretUnlocked(id, settings); } catch { return false; }
            if (!value) continue;
            values.push([path, value]);
        }
        for (const [path, value] of values) {
            defineRuntimeSecret(settings, path, value, true);
        }
        secure.enabled = false;
        secure.refs = {};
        secure.encrypted = {};
        delete secure.verifier;
        delete secure.masterSalt;
        return true;
    }

    private async _prepareSettingsForSaveUnlocked(settings: SecretsSettings): Promise<SecretsSettings> {
        if (!settings.pkmAssistant?.secureStorage?.enabled) return settings;
        if (this.passwordKey) {
            for (const path of SECRET_FIELD_PATHS) {
                const value = plainSecret(settings, path);
                if (value) await this._updateSettingsSecretUnlocked(settings, path, value);
            }
        }
        return sanitizeSettingsForSave(settings);
    }

    /**
     * Sejf i klucze, które szyfruje, wchodzą razem albo wcale. Ten sam sejf po obu stronach scala się wpis po wpisie.
     * Gdy po jednej stronie sejf włączono, wyłączono albo dostał nowe hasło, wygrywa ta strona, która to zrobiła,
     * a gdy zmieniły coś obie, zostaje nasza: bez hasła nie da się ich połączyć.
     */
    private async _mergeFromDiskUnlocked(settings: SecretsSettings, base: SecretsSettings, theirs: SecretsSettings): Promise<void> {
        const ours = settings.pkmAssistant?.secureStorage, vault = theirs.pkmAssistant?.secureStorage;
        const refsBefore = Object.keys(ours?.refs ?? {});
        if (!!ours?.enabled === !!vault?.enabled && ours?.masterSalt === vault?.masterSalt) {
            mergeExternalChanges(settings, base, theirs);
        } else {
            const untouched = vaultOnDisk(settings) === vaultOnDisk(base);
            mergeExternalChanges(settings, withoutVault(base), withoutVault(theirs));
            if (untouched) adoptVault(settings, theirs);
        }
        const secure = settings.pkmAssistant?.secureStorage;
        if (!secure?.enabled) { this.lock(); return; }
        // Klucz skasowany na drugim urządzeniu ma zniknąć także z pamięci.
        for (const path of refsBefore) if (!secure.refs?.[path] && !plainSecret(settings, path)) deletePath(settings, path);
        if (this.passwordKey && this.passwordKey.salt !== secure.masterSalt) this.lock();
        if (this.passwordKey) await this._hydrateSettingsUnlocked(settings);
    }

    private async _stageLegacyRecovery(
        settings: SecretsSettings,
        password: string,
        subtle: SubtleCrypto,
    ): Promise<{
        recoveredPlain: Map<string, string>;
        nextLegacy: LegacySecureStorageSlice | null;
        recovered: number;
        unrecovered: number;
    }> {
        const recoveredPlain = new Map<string, string>();
        const secure = settings?.pkmAssistant?.secureStorage;
        const sources: Array<{
            masterSalt: string;
            refs: AnyRecord;
            encrypted: AnyRecord;
        }> = [];

        if (
            secure &&
            secure.enabled !== true &&
            typeof secure.masterSalt === 'string' &&
            secure.masterSalt.length > 0 &&
            isPlainObject(secure.encrypted) &&
            Object.keys(secure.encrypted).length > 0
        ) {
            sources.push({
                masterSalt: secure.masterSalt,
                refs: isPlainObject(secure.refs) ? secure.refs : {},
                encrypted: secure.encrypted,
            });
        }

        if (secure && isPlainObject(secure.legacy)) {
            const leg = secure.legacy;
            if (isPlainObject(leg.encrypted) && Object.keys(leg.encrypted).length > 0) {
                sources.push({
                    masterSalt: typeof leg.masterSalt === 'string' ? leg.masterSalt : '',
                    refs: isPlainObject(leg.refs) ? leg.refs : {},
                    encrypted: leg.encrypted,
                });
            }
        }

        if (sources.length === 0) {
            return { recoveredPlain, nextLegacy: null, recovered: 0, unrecovered: 0 };
        }

        const keyCache = new Map<string, PasswordKey>();
        const getKeyForSalt = async (saltBase64: string): Promise<PasswordKey | null> => {
            if (!saltBase64) return null;
            const cached = keyCache.get(saltBase64);
            if (cached) return cached;
            try {
                const derived = await derivePasswordKey(password, base64ToBytes(saltBase64), subtle);
                keyCache.set(saltBase64, derived);
                return derived;
            } catch {
                return null;
            }
        };

        const unrecoveredRefs: Record<string, string> = {};
        const unrecoveredEncrypted: Record<string, EncryptedSecret> = {};
        let unrecoveredMasterSalt = '';
        let recovered = 0;
        let unrecovered = 0;

        for (const source of sources) {
            const idToPaths = new Map<string, string[]>();
            for (const [fieldPath, id] of Object.entries(source.refs)) {
                if (FORBIDDEN_RECORD_KEYS.has(fieldPath) || typeof id !== 'string' || !id || FORBIDDEN_RECORD_KEYS.has(id)) continue;
                const list = idToPaths.get(id);
                if (list) list.push(fieldPath);
                else idToPaths.set(id, [fieldPath]);
            }

            for (const [id, rawEntry] of Object.entries(source.encrypted)) {
                if (FORBIDDEN_RECORD_KEYS.has(id)) continue;
                const paths = idToPaths.get(id) ?? [];
                const validPaths = paths.filter(p => SECRET_FIELD_PATH_SET.has(p));
                const entrySalt = isPlainObject(rawEntry) && typeof rawEntry.salt === 'string' ? rawEntry.salt : '';

                const deferUnrecovered = (): void => {
                    if (!Object.prototype.hasOwnProperty.call(unrecoveredEncrypted, id)) {
                        unrecoveredEncrypted[id] = cloneEncryptedEntry(rawEntry);
                        unrecovered += 1;
                    }
                    for (const fieldPath of paths) {
                        if (!Object.prototype.hasOwnProperty.call(unrecoveredRefs, fieldPath)) {
                            unrecoveredRefs[fieldPath] = id;
                        }
                    }
                    if (!unrecoveredMasterSalt) {
                        unrecoveredMasterSalt = source.masterSalt || entrySalt;
                    }
                };

                if (validPaths.length === 0) {
                    deferUnrecovered();
                    continue;
                }

                let decrypted: string | null = null;
                const candidateSalts: string[] = [];
                if (source.masterSalt) candidateSalts.push(source.masterSalt);
                if (entrySalt && entrySalt !== source.masterSalt) candidateSalts.push(entrySalt);

                for (const s of candidateSalts) {
                    const oldKey = await getKeyForSalt(s);
                    if (!oldKey) continue;
                    try {
                        const plain = await decryptWithKey(rawEntry as EncryptedSecret, oldKey, subtle);
                        if (typeof plain === 'string') {
                            decrypted = plain;
                            break;
                        }
                    } catch {
                        // Wrong password or corrupted entry for this salt.
                    }
                }

                if (decrypted === null) {
                    deferUnrecovered();
                    continue;
                }

                for (const fieldPath of validPaths) {
                    const currentPlain = getPath(settings, fieldPath);
                    if ((typeof currentPlain === 'string' && currentPlain.length > 0) || recoveredPlain.has(fieldPath)) {
                        continue;
                    }
                    if (decrypted.length > 0) {
                        recoveredPlain.set(fieldPath, decrypted);
                        recovered += 1;
                    }
                }
            }
        }

        const nextLegacy: LegacySecureStorageSlice | null = Object.keys(unrecoveredEncrypted).length > 0
            ? { masterSalt: unrecoveredMasterSalt, refs: unrecoveredRefs, encrypted: unrecoveredEncrypted }
            : null;

        return { recoveredPlain, nextLegacy, recovered, unrecovered };
    }

    private async _stageMigration(
        settings: SecretsSettings,
        key: PasswordKey,
        subtle: SubtleCrypto,
        getRandomValues: Crypto['getRandomValues'],
        recoveredPlain?: Map<string, string>,
    ): Promise<{
        entries: Array<{ fieldPath: string; id: string; value: string; encrypted: EncryptedSecret }>;
        verifier: EncryptedSecret;
    }> {
        const entries: Array<{ fieldPath: string; id: string; value: string; encrypted: EncryptedSecret }> = [];
        for (const fieldPath of SECRET_FIELD_PATHS) {
            const currentValue = getPath(settings, fieldPath);
            const value = (typeof currentValue === 'string' && currentValue.length > 0)
                ? currentValue
                : recoveredPlain?.get(fieldPath);
            if (!value || typeof value !== 'string') continue;
            const id = this.makeSecretId(fieldPath);
            const encrypted = await encryptWithKey(value, key, subtle, getRandomValues);
            entries.push({ fieldPath, id, value, encrypted });
        }
        const verifier = await encryptWithKey(PASSWORD_VERIFIER_VALUE, key, subtle, getRandomValues);
        return { entries, verifier };
    }

    private _commitStagedMigration(
        settings: SecretsSettings,
        key: PasswordKey,
        staged: {
            entries: Array<{ fieldPath: string; id: string; value: string; encrypted: EncryptedSecret }>;
            verifier: EncryptedSecret;
            legacy?: LegacySecureStorageSlice | null;
            updateLegacy?: boolean;
        },
    ): SecureStorageSlice {
        const secure = ensureSecureStorage(settings);
        const nextRefs: Record<string, string> = {};
        const nextEncrypted: Record<string, EncryptedSecret> = {};
        for (const entry of staged.entries) {
            nextRefs[entry.fieldPath] = entry.id;
            nextEncrypted[entry.id] = entry.encrypted;
        }
        secure.backend = this.backend;
        secure.masterSalt = key.salt;
        secure.verifier = staged.verifier;
        secure.refs = nextRefs;
        secure.encrypted = nextEncrypted;
        if (staged.updateLegacy) {
            if (staged.legacy) secure.legacy = staged.legacy;
            else delete secure.legacy;
        }
        for (const entry of staged.entries) {
            deletePath(settings, entry.fieldPath);
            defineRuntimeSecret(settings, entry.fieldPath, entry.value);
        }
        secure.enabled = true;
        return secure;
    }

    private async _migratePlainSettingsUnlocked(settings: SecretsSettings): Promise<SecureStorageSlice> {
        const { subtle, getRandomValues } = this._requireCrypto();
        const key = this.passwordKey;
        if (!key) throw new Error('SecretsStorage is locked');
        const staged = await this._stageMigration(settings, key, subtle, getRandomValues);
        return this._commitStagedMigration(settings, key, staged);
    }

    private async _hydrateSettingsUnlocked(settings: SecretsSettings): Promise<HydrateStatus> {
        const refs = settings?.pkmAssistant?.secureStorage?.refs || {};
        const status: HydrateStatus = { hydrated: 0, missing: [], locked: false, errors: [] };
        if (Object.keys(refs).length > 0 && !this.passwordKey) status.locked = true;

        for (const [fieldPath, id] of Object.entries(refs)) {
            let value = null;
            try {
                value = await this._getSecretUnlocked(id, settings);
            } catch (error) {
                // `err` w catch jest `unknown` — dochodzi sama asercja, wyrażenie bez zmian.
                status.errors.push({ fieldPath, message: (error as ErrLike)?.message || String(error) });
            }
            if (value) {
                defineRuntimeSecret(settings, fieldPath, value);
                status.hydrated += 1;
            } else {
                status.missing.push(fieldPath);
            }
        }
        return status;
    }
}

export async function withUnlockedSecrets(
    storage: SecretsStorage,
    settings: SecretsSettings,
    request: () => Promise<string | null>,
    operation: () => Promise<void>,
): Promise<'ok' | 'invalid' | 'cancelled'> {
    if (!storage.passwordKey) {
        const password = await request();
        if (!password) return 'cancelled';
        const unlocked = await storage.unlockForSettings(password, settings);
        if (!unlocked.ok) return 'invalid';
    }
    await operation();
    return 'ok';
}

function validateMasterPassword(password: string): void {
    if (!password || password.length < MASTER_PASSWORD_MIN_LENGTH) {
        throw new Error(`Master password must have at least ${MASTER_PASSWORD_MIN_LENGTH} characters`);
    }
}

function ensureSecureStorage(settings: SecretsSettings): SecureStorageSlice {
    if (!settings.pkmAssistant) settings.pkmAssistant = {};
    if (!settings.pkmAssistant.secureStorage) settings.pkmAssistant.secureStorage = {};
    return settings.pkmAssistant.secureStorage;
}

function snapshotSecretsState(settings: SecretsSettings, paths: readonly string[]): SecretsStateSnapshot {
    const hadPkmAssistant = !!settings.pkmAssistant;
    const hadSecureStorage = !!settings.pkmAssistant?.secureStorage;
    const secureStorage = hadSecureStorage
        ? (JSON.parse(JSON.stringify(settings.pkmAssistant!.secureStorage)) as SecureStorageSlice)
        : undefined;
    const fields: PropertySnapshot[] = [];
    for (const path of paths) {
        const parts = path.split('.');
        const key = parts.pop()!;
        const parent = getPath(settings, parts.join('.'));
        if (parent && typeof parent === 'object' && Object.prototype.hasOwnProperty.call(parent, key)) {
            fields.push({
                path,
                exists: true,
                descriptor: Object.getOwnPropertyDescriptor(parent, key),
            });
        } else {
            fields.push({ path, exists: false });
        }
    }
    return { hadPkmAssistant, hadSecureStorage, secureStorage, fields };
}

function restoreSecretsState(settings: SecretsSettings, snapshot: SecretsStateSnapshot): void {
    for (const field of snapshot.fields) {
        if (field.exists && field.descriptor) {
            const parts = field.path.split('.');
            const key = parts.pop()!;
            let parent = settings as AnyRecord;
            for (const part of parts) {
                if (!parent[part] || typeof parent[part] !== 'object') parent[part] = {};
                parent = parent[part] as AnyRecord;
            }
            Object.defineProperty(parent, key, field.descriptor);
        } else {
            deletePath(settings, field.path);
        }
    }
    if (!snapshot.hadPkmAssistant) {
        delete settings.pkmAssistant;
        return;
    }
    if (!snapshot.hadSecureStorage) {
        if (settings.pkmAssistant) delete settings.pkmAssistant.secureStorage;
        return;
    }
    if (settings.pkmAssistant && snapshot.secureStorage) {
        const target = (settings.pkmAssistant.secureStorage ??= {}) as AnyRecord;
        for (const existingKey of Object.keys(target)) {
            if (!Object.prototype.hasOwnProperty.call(snapshot.secureStorage, existingKey)) {
                delete target[existingKey];
            }
        }
        Object.assign(target, JSON.parse(JSON.stringify(snapshot.secureStorage)) as AnyRecord);
    }
}

// Trzy helpery chodzą po ścieżkach kropkowanych (`chatModel.openai_api_key`) —
// stąd asercje na `AnyRecord`: struktura jest znana dopiero w runtime.
function getPath(root: unknown, dotted: string): unknown {
    return dotted.split('.').reduce((obj: unknown, key) => (obj as AnyRecord | null | undefined)?.[key], root);
}

function deletePath(root: unknown, dotted: string): void {
    const parts = dotted.split('.');
    const key = parts.pop() as string;
    const parent = parts.reduce((obj: unknown, part) => (obj as AnyRecord | null | undefined)?.[part], root) as AnyRecord | undefined;
    if (parent && Object.prototype.hasOwnProperty.call(parent, key)) delete parent[key];
}

/** Klucz widoczny przy zapisie pliku; odszyfrowany z sejfu jest niewyliczalny i tu nie wychodzi. */
function plainSecret(root: unknown, dotted: string): string | null {
    const dot = dotted.lastIndexOf('.');
    const parent = getPath(root, dotted.slice(0, dot)), key = dotted.slice(dot + 1);
    if (!parent || typeof parent !== 'object' || !Object.prototype.propertyIsEnumerable.call(parent, key)) return null;
    const value = (parent as AnyRecord)[key];
    return typeof value === 'string' && value ? value : null;
}

/** Sejf i jawne klucze tak, jak wyglądają w pliku. */
function vaultOnDisk(settings: SecretsSettings): string {
    return JSON.stringify([settings.pkmAssistant?.secureStorage ?? null, SECRET_FIELD_PATHS.map(path => plainSecret(settings, path))]);
}

function withoutVault(settings: SecretsSettings): SecretsSettings {
    const copy = cloneConfig(settings);
    for (const path of SECRET_FIELD_PATHS) deletePath(copy, path);
    if (copy.pkmAssistant) delete copy.pkmAssistant.secureStorage;
    return copy;
}

function adoptVault(settings: SecretsSettings, theirs: SecretsSettings): void {
    const vault = theirs.pkmAssistant?.secureStorage;
    for (const path of SECRET_FIELD_PATHS) {
        const plain = plainSecret(theirs, path), known = getPath(settings, path);
        deletePath(settings, path);
        if (plain) defineRuntimeSecret(settings, path, plain, true);
        // Nowego hasła jeszcze tu nie podano, a znany klucz ma działać do końca tej sesji.
        else if (typeof known === 'string' && known && vault?.refs?.[path]) defineRuntimeSecret(settings, path, known);
    }
    const pkm = settings.pkmAssistant ??= {};
    if (vault) pkm.secureStorage = cloneConfig(vault);
    else delete pkm.secureStorage;
}

function defineRuntimeSecret(root: unknown, dotted: string, value: string, enumerable = false): void {
    const parts = dotted.split('.');
    const key = parts.pop() as string;
    let parent = root as AnyRecord;
    for (const part of parts) {
        if (!parent[part]) parent[part] = {};
        parent = parent[part] as AnyRecord;
    }
    Object.defineProperty(parent, key, {
        value,
        enumerable,
        configurable: true,
        writable: true,
    });
}

async function encryptWithKey(
    value: string,
    key: PasswordKey,
    subtle: SubtleCrypto,
    getRandomValues: Crypto['getRandomValues'],
): Promise<EncryptedSecret> {
    const iv = getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(value);
    const data = await subtle.encrypt({ name: 'AES-GCM', iv }, key.key, encoded);
    return {
        salt: key.salt,
        iv: bytesToBase64(iv),
        data: bytesToBase64(new Uint8Array(data)),
    };
}

async function decryptWithKey(
    encrypted: EncryptedSecret | null | undefined,
    key: PasswordKey,
    subtle: SubtleCrypto,
): Promise<string | null> {
    if (!encrypted?.iv || !encrypted?.data) return null;
    const iv = base64ToBytes(encrypted.iv);
    const data = base64ToBytes(encrypted.data);
    const decrypted = await subtle.decrypt({ name: 'AES-GCM', iv }, key.key, data);
    return new TextDecoder().decode(decrypted);
}

async function derivePasswordKey(password: string, salt: Uint8Array, subtle: SubtleCrypto): Promise<PasswordKey> {
    const keyMaterial = await subtle.importKey(
        'raw',
        new TextEncoder().encode(password),
        'PBKDF2',
        false,
        ['deriveKey'],
    );
    const key = await subtle.deriveKey(
        { name: 'PBKDF2', salt, iterations: 210000, hash: 'SHA-256' },
        keyMaterial,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
    );
    return { key, salt: bytesToBase64(salt) };
}

function isPlainObject(value: unknown): value is AnyRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneEncryptedEntry(entry: unknown): EncryptedSecret {
    if (!isPlainObject(entry)) {
        return { salt: '', iv: '', data: '' };
    }
    return JSON.parse(JSON.stringify(entry)) as EncryptedSecret;
}

function bytesToBase64(bytes: Uint8Array): string {
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}
