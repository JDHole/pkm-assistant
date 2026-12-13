import test from 'ava';
import { Modal, Setting } from 'obsidian';
import type { App } from 'obsidian';
import { renderApiKeysSection } from './SettingsContent.js';
import { renderWebSearchSection } from '../modules/web/SettingsContent.js';
import { renderMediaToolsSection } from '../modules/tools/SettingsContent.js';
import { SecretsStorage, sanitizeSettingsForSave, withUnlockedSecrets } from './security/SecretsStorage.js';
import { MasterPasswordModal } from './security/MasterPasswordModal.js';
import { PluginRuntime } from './runtime/PluginRuntime.js';
import { SETTINGS_BACKUPS_DIR, SETTINGS_LAST_GOOD_PATH, SETTINGS_PATH, SETTINGS_PRE_MIGRATION_PATH } from './runtime/contracts.js';
import { setLocale } from './i18n/index.js';
import { hostWindow } from './utils/hostWindow.js';

type Change = (value: string) => unknown;
type Toggle = (value: boolean) => unknown;
const texts: Change[] = [];
const toggles: Toggle[] = [];
class CapturingSetting extends Setting {
    override addText(cb: Parameters<Setting['addText']>[0]): this {
        return super.addText(text => {
            text.onChange = callback => { texts.push(callback); return text; };
            cb(text);
        });
    }
    override addToggle(cb: Parameters<Setting['addToggle']>[0]): this {
        return super.addToggle(toggle => {
            toggle.onChange = callback => { toggles.push(callback); return toggle; };
            cb(toggle);
        });
    }
}

interface MemoryVault {
    files: Record<string, string>;
    writes: Array<{ path: string; data: string }>;
    setWriteHook: (hook: ((path: string, data: string) => Promise<void> | void) | null) => void;
    adapter: {
        read: (path: string) => Promise<string>;
        write: (path: string, data: string) => Promise<void>;
        exists: (path: string) => Promise<boolean>;
        mkdir: (path: string) => Promise<void>;
        list: (dir: string) => Promise<{ files: string[]; folders: string[] }>;
        remove: (path: string) => Promise<void>;
    };
}

function makeMemoryVault(initial: Record<string, string> = {}): MemoryVault {
    const files: Record<string, string> = { ...initial };
    const writes: Array<{ path: string; data: string }> = [];
    let writeHook: ((path: string, data: string) => Promise<void> | void) | null = null;
    const adapter = {
        async read(path: string): Promise<string> {
            if (!(path in files)) throw new Error(`ENOENT ${path}`);
            return files[path];
        },
        async write(path: string, data: string): Promise<void> {
            if (writeHook) await writeHook(path, data);
            writes.push({ path, data });
            files[path] = data;
        },
        async exists(path: string): Promise<boolean> {
            return path in files;
        },
        async mkdir(): Promise<void> {},
        async list(dir: string): Promise<{ files: string[]; folders: string[] }> {
            const prefix = dir.endsWith('/') ? dir : `${dir}/`;
            return { files: Object.keys(files).filter(k => k.startsWith(prefix)), folders: [] };
        },
        async remove(path: string): Promise<void> {
            delete files[path];
        },
    };
    return {
        files,
        writes,
        setWriteHook: hook => { writeHook = hook; },
        adapter,
    };
}

async function reloadAndHydrate(rawJson: string, password: string) {
    const reloaded = JSON.parse(rawJson);
    const reader = new SecretsStorage({});
    await reader.unlock(password, reloaded.pkmAssistant?.secureStorage?.masterSalt);
    const status = await reader.hydrateSettings(reloaded);
    return { reloaded, reader, status };
}

type TestSettingsBag = {
    pkmAssistant: {
        chat: { apiKeys: Record<string, string | undefined>; hosts?: Record<string, string> };
        webSearch: { provider: string; apiKey?: string; apiKeys: Record<string, string | undefined> };
        imageGen?: Record<string, string | undefined>;
        stt?: Record<string, string | undefined>;
        secureStorage: {
            enabled?: boolean;
            backend?: string;
            masterSalt: string;
            verifier?: { salt: string; iv: string; data: string };
            refs?: Record<string, string>;
            encrypted?: Record<string, { salt: string; iv: string; data: string }>;
            legacy?: {
                masterSalt?: string;
                refs?: Record<string, string>;
                encrypted?: Record<string, { salt: string; iv: string; data: string }>;
            };
        };
    };
};

async function fixture(options: { initialKeys?: boolean } = {}) {
    texts.length = 0; toggles.length = 0;
    const vault = makeMemoryVault();
    const notices: string[] = [];
    class CapturingNotice {
        constructor(message: string) { notices.push(message); }
    }
    const app = { vault: { adapter: vault.adapter }, workspace: { onLayoutReady: (cb: () => void) => cb() } } as unknown as App;
    const settings: TestSettingsBag = options.initialKeys === false
        ? { pkmAssistant: { chat: { apiKeys: {} }, webSearch: { provider: 'jina', apiKeys: {} }, secureStorage: { masterSalt: '' } } }
        : { pkmAssistant: { chat: { apiKeys: { openai: 'old-key' } }, webSearch: { provider: 'jina', apiKeys: { jina: 'old-web' } }, secureStorage: { masterSalt: '' } } };
    const storage = new SecretsStorage(app);
    settings.pkmAssistant.secureStorage.masterSalt = (await storage.unlock('correct password')).salt;
    await storage.migratePlainSettings(settings);
    const runtime = new PluginRuntime({ app, secretsStorage: storage } as never, { defaults: {} } as never);
    runtime.settingsStore.settings = settings as never;
    await runtime.saveSettings(settings as never);
    let renderCount = 0;
    let displayCount = 0;
    const ctx = {
        chat: settings.pkmAssistant.chat,
        pkm: settings.pkmAssistant,
        env: runtime,
        plugin: { secretsStorage: storage },
        owner: {
            app,
            _showKeys: {},
            display() { displayCount += 1; },
            render() { renderCount += 1; },
            openSection() {},
        },
        save: () => runtime.settingsStore.save(),
        Setting: CapturingSetting,
        Notice: CapturingNotice,
        setSvgLabel() {},
        setSvg() {},
        openCostTrackingModal() {},
    };
    return {
        app,
        settings,
        storage,
        runtime,
        vault,
        notices,
        ctx,
        saved: () => vault.files[SETTINGS_PATH] ?? '',
        renderCount: () => renderCount,
        displayCount: () => displayCount,
    };
}

test.serial('all four media keys are encrypted, updated, deleted and survive reload via PluginRuntime', async t => {
    const f = await fixture();
    const cases = [
        { section: 'imageGen', platform: 'stability', field: 'stability_api_key', initial: 'stab-secret-1', updated: 'stab-secret-2', inputIndex: 1 },
        { section: 'imageGen', platform: 'replicate', field: 'replicate_api_key', initial: 'repl-secret-1', updated: 'repl-secret-2', inputIndex: 1 },
        { section: 'stt', platform: 'deepgram', field: 'deepgram_api_key', initial: 'deep-secret-1', updated: 'deep-secret-2', inputIndex: 1 },
        { section: 'stt', platform: 'assemblyai', field: 'assemblyai_api_key', initial: 'asmb-secret-1', updated: 'asmb-secret-2', inputIndex: 1 },
    ] as const;

    for (const c of cases) {
        texts.length = 0;
        f.settings.pkmAssistant.imageGen = c.section === 'imageGen' ? { platform: c.platform } : { platform: 'disabled' };
        f.settings.pkmAssistant.stt = c.section === 'stt' ? { platform: c.platform } : { platform: 'disabled' };
        renderMediaToolsSection(new Modal(f.app).contentEl, f.ctx as never);

        await texts[c.inputIndex](c.initial);
        t.false(f.saved().includes(c.initial), `${c.field} leaked plaintext on add`);
        let loaded = await reloadAndHydrate(f.saved(), 'correct password');
        t.is(loaded.reloaded.pkmAssistant[c.section][c.field], c.initial);

        await texts[c.inputIndex](c.updated);
        t.false(f.saved().includes(c.updated), `${c.field} leaked plaintext on update`);
        loaded = await reloadAndHydrate(f.saved(), 'correct password');
        t.is(loaded.reloaded.pkmAssistant[c.section][c.field], c.updated);

        await texts[c.inputIndex]('');
        loaded = await reloadAndHydrate(f.saved(), 'correct password');
        t.is(loaded.reloaded.pkmAssistant[c.section][c.field], undefined);
    }
});

test.serial('runtime save protects plaintext with unlocked and locked vault', async t => {
    for (const locked of [false, true]) {
        const f = await fixture();
        if (locked) f.storage.lock();
        Object.defineProperty(f.settings.pkmAssistant.chat.apiKeys, 'openai', { value: 'legacy-plaintext', enumerable: true, configurable: true, writable: true });
        await f.runtime.saveSettings(f.settings as never);
        const written = f.saved();
        t.false(written.includes('legacy-plaintext'));
        const saved = JSON.parse(written);
        t.is(Object.keys(saved.pkmAssistant.secureStorage.encrypted).length, 2);
        const { reloaded } = await reloadAndHydrate(written, 'correct password');
        t.is(reloaded.pkmAssistant.chat.apiKeys.openai, locked ? 'old-key' : 'legacy-plaintext');
    }
});

test.serial('locked vault asks for password before operation', async t => {
    for (const [password, expected] of [['correct password', 'ok'], ['incorrect password', 'invalid'], [null, 'cancelled']] as const) {
        const f = await fixture();
        f.storage.lock();
        let changed = false;
        const result = await withUnlockedSecrets(f.storage, f.settings, async () => password, async () => { changed = true; });
        t.is(result, expected);
        t.is(changed, expected === 'ok');
        t.is(f.storage.passwordKey === null, expected !== 'ok');
    }
});

test.serial('POP-CORE-01: model key add, change and delete persist encrypted', async t => {
    const f = await fixture();
    renderApiKeysSection(new Modal(f.app).contentEl, f.ctx as never);
    await texts[0]('new-anthropic');
    await texts[1]('new-openai');
    const saved = f.saved();
    t.is(saved.includes('new-anthropic'), false);
    t.is(saved.includes('new-openai'), false);
    const { reloaded } = await reloadAndHydrate(saved, 'correct password');
    t.is(reloaded.pkmAssistant.chat.apiKeys.anthropic, 'new-anthropic');
    t.is(reloaded.pkmAssistant.chat.apiKeys.openai, 'new-openai');
    const secure = f.settings.pkmAssistant.secureStorage as unknown as { refs: Record<string, string>; encrypted: Record<string, unknown> };
    const removedId = secure.refs['pkmAssistant.chat.apiKeys.openai'];
    await texts[1]('');
    t.false(Object.hasOwn(secure.refs, 'pkmAssistant.chat.apiKeys.openai'));
    t.is(secure.encrypted[removedId], undefined);
    t.false(Object.prototype.hasOwnProperty.call(f.settings.pkmAssistant.chat.apiKeys, 'openai'));
    const deleted = await reloadAndHydrate(f.saved(), 'correct password');
    t.is(deleted.reloaded.pkmAssistant.chat.apiKeys.openai, undefined);
});

test.serial('POP-CORE-02: disabling secure storage keeps keys after reload', async t => {
    const f = await fixture();
    renderApiKeysSection(new Modal(f.app).contentEl, f.ctx as never);
    await toggles[0](false);
    const reloaded = JSON.parse(f.saved());
    t.is(reloaded.pkmAssistant.secureStorage.enabled, false);
    t.deepEqual(reloaded.pkmAssistant.secureStorage.refs, {});
    t.deepEqual(reloaded.pkmAssistant.secureStorage.encrypted, {});
    t.is(reloaded.pkmAssistant.chat.apiKeys.openai, 'old-key');
    t.is(reloaded.pkmAssistant.webSearch.apiKeys.jina, 'old-web');
});

test.serial('K4-02: web key add, change and delete persist encrypted', async t => {
    const f = await fixture();
    renderWebSearchSection(new Modal(f.app).contentEl, f.ctx as never);
    await texts[0]('new-web');
    let saved = f.saved();
    t.is(saved.includes('new-web'), false);
    let loaded = await reloadAndHydrate(saved, 'correct password');
    t.is(loaded.reloaded.pkmAssistant.webSearch.apiKeys.jina, 'new-web');
    await texts[0]('');
    loaded = await reloadAndHydrate(f.saved(), 'correct password');
    t.is(loaded.reloaded.pkmAssistant.webSearch.apiKeys.jina, undefined);
    f.settings.pkmAssistant.webSearch.provider = 'tavily';
    texts.length = 0;
    renderWebSearchSection(new Modal(f.app).contentEl, f.ctx as never);
    await texts[0]('brand-new-web');
    t.is(f.saved().includes('brand-new-web'), false);
    loaded = await reloadAndHydrate(f.saved(), 'correct password');
    t.is(loaded.reloaded.pkmAssistant.webSearch.apiKeys.tavily, 'brand-new-web');
});

test.serial('locked vault refuses disabling and preserves ciphertext', async t => {
    const f = await fixture();
    f.storage.lock();
    renderApiKeysSection(new Modal(f.app).contentEl, f.ctx as never);
    const beforeFile = f.saved();
    const beforeMem = JSON.stringify(f.settings);
    await toggles[0](false);
    t.is(JSON.stringify(f.settings), beforeMem);
    t.is(f.saved(), beforeFile);
});

test.serial('disabled vault keeps plaintext key editing', async t => {
    const f = await fixture();
    await f.storage.disable(f.settings);
    await f.runtime.saveSettings(f.settings as never);
    renderApiKeysSection(new Modal(f.app).contentEl, f.ctx as never);
    await texts[1]('plain-model');
    texts.length = 0;
    renderWebSearchSection(new Modal(f.app).contentEl, f.ctx as never);
    await texts[0]('plain-web');
    const reloaded = JSON.parse(f.saved());
    t.is(reloaded.pkmAssistant.chat.apiKeys.openai, 'plain-model');
    t.is(reloaded.pkmAssistant.webSearch.apiKeys.jina, 'plain-web');
});

test.serial('N1: concurrent edit and deletion through production save leave no secret', async t => {
    const f = await fixture();
    renderApiKeysSection(new Modal(f.app).contentEl, f.ctx as never);
    let firstWriteStarted!: () => void;
    const firstWriteEntered = new Promise<void>(resolve => { firstWriteStarted = resolve; });
    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>(resolve => { releaseFirstWrite = resolve; });
    let writeIndex = 0;
    f.vault.setWriteHook(async () => {
        writeIndex += 1;
        if (writeIndex === 1) {
            firstWriteStarted();
            await firstWriteGate;
        }
    });
    const editPromise = texts[1]('replacement');
    await firstWriteEntered;
    const deletePromise = texts[1]('');
    releaseFirstWrite();
    await Promise.all([editPromise, deletePromise]);
    const raw = f.saved();
    t.false(raw.includes('replacement'));
    const reloadedJson = JSON.parse(raw);
    t.is(reloadedJson.pkmAssistant.secureStorage.refs['pkmAssistant.chat.apiKeys.openai'], undefined);
    t.is(Object.keys(reloadedJson.pkmAssistant.secureStorage.encrypted).length, 1);
    const { reloaded } = await reloadAndHydrate(raw, 'correct password');
    t.is(reloaded.pkmAssistant.chat.apiKeys.openai, undefined);
    t.is(reloaded.pkmAssistant.webSearch.apiKeys.jina, 'old-web');
});

test.serial('N1: concurrent edit before disabling through production save survives as plaintext', async t => {
    const f = await fixture();
    renderApiKeysSection(new Modal(f.app).contentEl, f.ctx as never);
    await Promise.all([texts[0]('parallel-key'), toggles[0](false)]);
    const reloaded = JSON.parse(f.saved());
    t.is(reloaded.pkmAssistant.secureStorage.enabled, false);
    t.deepEqual(reloaded.pkmAssistant.secureStorage.refs, {});
    t.deepEqual(reloaded.pkmAssistant.secureStorage.encrypted, {});
    t.is(reloaded.pkmAssistant.chat.apiKeys.anthropic, 'parallel-key');
    t.is(reloaded.pkmAssistant.chat.apiKeys.openai, 'old-key');
});

test.serial('N1: concurrent runtime save does not overwrite newer key with stale legacy plaintext', async t => {
    const f = await fixture();
    Object.defineProperty(f.settings.pkmAssistant.chat.apiKeys, 'openai', {
        value: 'stale-legacy-key',
        enumerable: true,
        configurable: true,
        writable: true,
    });
    const path = 'pkmAssistant.chat.apiKeys.openai';
    await Promise.all([
        f.storage.updateSettingsSecret(f.settings, path, 'fresh-new-key').then(() => f.runtime.saveSettings(f.settings as never)),
        f.runtime.saveSettings(f.settings as never),
    ]);
    const raw = f.saved();
    t.false(raw.includes('stale-legacy-key'));
    t.false(raw.includes('fresh-new-key'));
    const { reloaded, status } = await reloadAndHydrate(raw, 'correct password');
    t.deepEqual(status.errors, []);
    t.is(reloaded.pkmAssistant.chat.apiKeys.openai, 'fresh-new-key');
});

test.serial('N1+N2: concurrent runtime save during disable never writes a keyless settings file', async t => {
    const f = await fixture();
    f.vault.writes.length = 0;
    renderApiKeysSection(new Modal(f.app).contentEl, f.ctx as never);
    let writeCount = 0;
    f.vault.setWriteHook(async () => {
        writeCount += 1;
        if (writeCount === 1) await new Promise(resolve => setTimeout(resolve, 15));
    });
    const disablePromise = toggles[0](false);
    const save1 = f.runtime.saveSettings(f.settings as never);
    await Promise.resolve();
    const save2 = f.runtime.saveSettings(f.settings as never);
    await Promise.all([disablePromise, save1, save2]);

    const settingsWrites = f.vault.writes.filter(w => w.path === SETTINGS_PATH);
    t.true(settingsWrites.length >= 2);
    for (const write of settingsWrites) {
        const snap = JSON.parse(write.data);
        const hasOpenaiPlain = snap.pkmAssistant?.chat?.apiKeys?.openai === 'old-key';
        const openaiRef = snap.pkmAssistant?.secureStorage?.refs?.['pkmAssistant.chat.apiKeys.openai'];
        const hasOpenaiCipher = !!(openaiRef && snap.pkmAssistant?.secureStorage?.encrypted?.[openaiRef]);
        t.true(hasOpenaiPlain || hasOpenaiCipher, 'intermediate or final write lost openai key');

        const hasJinaPlain = snap.pkmAssistant?.webSearch?.apiKeys?.jina === 'old-web';
        const jinaRef = snap.pkmAssistant?.secureStorage?.refs?.['pkmAssistant.webSearch.apiKeys.jina'];
        const hasJinaCipher = !!(jinaRef && snap.pkmAssistant?.secureStorage?.encrypted?.[jinaRef]);
        t.true(hasJinaPlain || hasJinaCipher, 'intermediate or final write lost jina key');
    }

    const finalState = JSON.parse(f.saved());
    t.is(finalState.pkmAssistant.secureStorage.enabled, false);
    t.deepEqual(finalState.pkmAssistant.secureStorage.refs, {});
    t.deepEqual(finalState.pkmAssistant.secureStorage.encrypted, {});
    t.is(finalState.pkmAssistant.chat.apiKeys.openai, 'old-key');
    t.is(finalState.pkmAssistant.webSearch.apiKeys.jina, 'old-web');
});

test.serial('N3: concurrent save during wrong password verification never encrypts with unverified key', async t => {
    const f = await fixture();
    f.storage.lock();
    f.settings.pkmAssistant.imageGen = { replicate_api_key: 'r8_legacy_plain' };

    const subtle = hostWindow.crypto!.subtle;
    const origDecrypt = subtle.decrypt.bind(subtle);
    let concurrentSave: Promise<void> | null = null;
    subtle.decrypt = ((...args: Parameters<SubtleCrypto['decrypt']>) => {
        if (!concurrentSave) {
            concurrentSave = f.runtime.saveSettings(f.settings as never);
        }
        return origDecrypt(...args);
    }) as SubtleCrypto['decrypt'];

    let unlockResult: 'ok' | 'invalid' | 'cancelled';
    try {
        unlockResult = await withUnlockedSecrets(
            f.storage,
            f.settings,
            async () => 'wrong master password',
            async () => {},
        );
        if (concurrentSave) await concurrentSave;
    } finally {
        subtle.decrypt = origDecrypt;
    }

    t.is(unlockResult, 'invalid');
    t.is(f.storage.passwordKey, null);
    const rawAfterWrong = f.saved();
    t.false(rawAfterWrong.includes('r8_legacy_plain'));
    const afterWrongLoaded = await reloadAndHydrate(rawAfterWrong, 'correct password');
    t.deepEqual(afterWrongLoaded.status.errors, []);
    t.is(afterWrongLoaded.reloaded.pkmAssistant.chat.apiKeys.openai, 'old-key');
    t.is(afterWrongLoaded.reloaded.pkmAssistant.secureStorage.refs['pkmAssistant.imageGen.replicate_api_key'], undefined);

    // Legacy key in memory was not poisoned by the wrong password: valid unlock + save encrypts it properly.
    t.is(f.settings.pkmAssistant.imageGen?.replicate_api_key, 'r8_legacy_plain');
    const validResult = await withUnlockedSecrets(
        f.storage,
        f.settings,
        async () => 'correct password',
        async () => { await f.runtime.saveSettings(f.settings as never); },
    );
    t.is(validResult, 'ok');
    const afterValidLoaded = await reloadAndHydrate(f.saved(), 'correct password');
    t.deepEqual(afterValidLoaded.status.errors, []);
    t.is(afterValidLoaded.reloaded.pkmAssistant.chat.apiKeys.openai, 'old-key');
    t.is(afterValidLoaded.reloaded.pkmAssistant.imageGen.replicate_api_key, 'r8_legacy_plain');
});

test.serial('N4: empty vault has persistent verifier rejecting wrong password and supports legacy migration', async t => {
    // 1. Newly enabled empty vault rejects wrong password after reload.
    const f = await fixture({ initialKeys: false });
    const rawEmpty = f.saved();
    const parsedEmpty = JSON.parse(rawEmpty);
    t.is(parsedEmpty.pkmAssistant.secureStorage.enabled, true);
    t.deepEqual(parsedEmpty.pkmAssistant.secureStorage.refs, {});
    t.deepEqual(parsedEmpty.pkmAssistant.secureStorage.encrypted, {});
    t.is(typeof parsedEmpty.pkmAssistant.secureStorage.verifier?.data, 'string');

    const freshStorage = new SecretsStorage(f.app);
    let ranWrong = false;
    const wrongResult = await withUnlockedSecrets(freshStorage, parsedEmpty, async () => 'different password', async () => { ranWrong = true; });
    t.is(wrongResult, 'invalid');
    t.false(ranWrong);
    t.is(freshStorage.passwordKey, null);

    let ranRight = false;
    const rightResult = await withUnlockedSecrets(freshStorage, parsedEmpty, async () => 'correct password', async () => { ranRight = true; });
    t.is(rightResult, 'ok');
    t.true(ranRight);

    // 2. Legacy vault WITH ciphertexts and NO verifier: verifies by ciphertext and creates verifier on valid unlock.
    const fLegacyCipher = await fixture();
    const legacyCipherSettings = JSON.parse(fLegacyCipher.saved());
    delete legacyCipherSettings.pkmAssistant.secureStorage.verifier;
    const legacyCipherVault = makeMemoryVault();
    const legacyCipherStorage = new SecretsStorage(fLegacyCipher.app);
    const legacyCipherRuntime = new PluginRuntime(
        { app: { vault: { adapter: legacyCipherVault.adapter } }, secretsStorage: legacyCipherStorage } as never,
        { defaults: {} } as never,
    );
    legacyCipherRuntime.settingsStore.settings = legacyCipherSettings as never;
    t.is(await withUnlockedSecrets(legacyCipherStorage, legacyCipherSettings, async () => 'wrong password 123', async () => {}), 'invalid');
    t.is(legacyCipherStorage.passwordKey, null);
    t.is(await withUnlockedSecrets(
        legacyCipherStorage,
        legacyCipherSettings,
        async () => 'correct password',
        async () => { await legacyCipherRuntime.settingsStore.save(); },
    ), 'ok');
    const migratedCipherJson = JSON.parse(legacyCipherVault.files[SETTINGS_PATH]);
    t.is(typeof migratedCipherJson.pkmAssistant.secureStorage.verifier?.data, 'string');
    t.is(legacyCipherSettings.pkmAssistant.chat.apiKeys.openai, 'old-key');

    // 3. Legacy EMPTY vault with NO verifier: accepts first password and operation() persists verifier.
    const legacyEmptyVault = makeMemoryVault();
    const legacyEmptyStorage = new SecretsStorage({});
    const legacyEmptySettings = {
        pkmAssistant: {
            chat: { apiKeys: {} },
            secureStorage: {
                enabled: true,
                backend: 'master-password',
                masterSalt: parsedEmpty.pkmAssistant.secureStorage.masterSalt,
                refs: {},
                encrypted: {},
            },
        },
    };
    const legacyEmptyRuntime = new PluginRuntime(
        { app: { vault: { adapter: legacyEmptyVault.adapter } }, secretsStorage: legacyEmptyStorage } as never,
        { defaults: {} } as never,
    );
    legacyEmptyRuntime.settingsStore.settings = legacyEmptySettings as never;
    const firstUnlock = await withUnlockedSecrets(
        legacyEmptyStorage,
        legacyEmptySettings,
        async () => 'first-valid-password',
        async () => { await legacyEmptyRuntime.settingsStore.save(); },
    );
    t.is(firstUnlock, 'ok');
    const savedLegacyEmpty = JSON.parse(legacyEmptyVault.files[SETTINGS_PATH]);
    t.is(typeof savedLegacyEmpty.pkmAssistant.secureStorage.verifier?.data, 'string');

    const verifierCheckStorage = new SecretsStorage({});
    t.is(await withUnlockedSecrets(verifierCheckStorage, savedLegacyEmpty, async () => 'second-other-password', async () => {}), 'invalid');
    t.is(verifierCheckStorage.passwordKey, null);
    t.is(await withUnlockedSecrets(verifierCheckStorage, savedLegacyEmpty, async () => 'first-valid-password', async () => {}), 'ok');
});

test.serial('N5: enabling secure storage is atomic when Web Crypto is missing (PL and EN)', async t => {
    for (const [locale, expectedNotice] of [
        ['pl', 'Bezpieczny magazyn jest niedostępny (brak Web Crypto API). Ustawienia pozostały bez zmian.'],
        ['en', 'Secure storage is unavailable (Web Crypto API missing). Settings were not changed.'],
    ] as const) {
        setLocale(locale);
        texts.length = 0; toggles.length = 0;
        const vault = makeMemoryVault();
        const notices: string[] = [];
        class CapturingNotice {
            constructor(message: string) { notices.push(message); }
        }
        const app = { vault: { adapter: vault.adapter } } as unknown as App;
        const storage = new SecretsStorage(app);
        storage._crypto = () => null;
        const initialSettings = {
            pkmAssistant: {
                chat: { apiKeys: { openai: 'plain-key-must-survive' }, hosts: {} },
                secureStorage: { enabled: false },
            },
        };
        const runtime = new PluginRuntime({ app, secretsStorage: storage } as never, { defaults: {} } as never);
        runtime.settingsStore.settings = initialSettings as never;
        await runtime.saveSettings(runtime.settingsStore.raw);
        const beforeFile = vault.files[SETTINGS_PATH];

        const ctx = {
            chat: runtime.settings.pkmAssistant!.chat,
            pkm: runtime.settings.pkmAssistant!,
            env: runtime,
            plugin: { secretsStorage: storage },
            owner: { app, _showKeys: {}, display() {}, render() {} },
            save: () => runtime.settingsStore.save(),
            Setting: CapturingSetting,
            Notice: CapturingNotice,
            setSvgLabel() {},
            setSvg() {},
            openCostTrackingModal() {},
        };
        renderApiKeysSection(new Modal(app).contentEl, ctx as never);
        t.is(runtime.settingsStore.pendingSaveTimer, null);

        await toggles[0](true);
        t.is(runtime.settingsStore.pendingSaveTimer, null);
        t.is(runtime.settingsStore.raw.pkmAssistant?.secureStorage?.enabled, false);
        t.is(runtime.settingsStore.raw.pkmAssistant?.chat?.apiKeys?.openai, 'plain-key-must-survive');
        t.deepEqual(notices, [expectedNotice]);
        t.is(vault.files[SETTINGS_PATH], beforeFile);

        // Even an explicit subsequent save keeps the plaintext key intact.
        await runtime.saveSettings(runtime.settingsStore.raw);
        const reloaded = JSON.parse(vault.files[SETTINGS_PATH]);
        t.is(reloaded.pkmAssistant.secureStorage.enabled, false);
        t.is(reloaded.pkmAssistant.chat.apiKeys.openai, 'plain-key-must-survive');

        // Direct migratePlainSettings also fails atomically without setting enabled: true.
        await t.throwsAsync(() => storage.migratePlainSettings(runtime.settingsStore.raw as never));
        t.is(runtime.settingsStore.raw.pkmAssistant?.secureStorage?.enabled, false);
        t.is(runtime.settingsStore.raw.pkmAssistant?.chat?.apiKeys?.openai, 'plain-key-must-survive');
    }

    // Enabling with valid Web Crypto but failing disk save rolls back enabled: false and keeps plaintext key.
    const failVault = makeMemoryVault();
    const failApp = { vault: { adapter: failVault.adapter } } as unknown as App;
    const failStorage = new SecretsStorage(failApp);
    const failSettings = {
        pkmAssistant: {
            chat: { apiKeys: { openai: 'plain-before-disk-error' }, hosts: {} },
            secureStorage: { enabled: false },
        },
    };
    const failRuntime = new PluginRuntime({ app: failApp, secretsStorage: failStorage } as never, { defaults: {} } as never);
    failRuntime.settingsStore.settings = failSettings as never;
    await failRuntime.saveSettings(failRuntime.settingsStore.raw);
    failVault.setWriteHook(async () => { throw new Error('ENOSPC'); });
    await t.throwsAsync(() => failStorage.enableWithPassword(failRuntime.settingsStore.raw as never, 'valid master password', () => failRuntime.settingsStore.save()));
    t.is(failStorage.passwordKey, null);
    t.is(failRuntime.settingsStore.raw.pkmAssistant?.secureStorage?.enabled, false);
    t.is(failRuntime.settingsStore.raw.pkmAssistant?.chat?.apiKeys?.openai, 'plain-before-disk-error');
    t.true(Object.prototype.propertyIsEnumerable.call(failRuntime.settingsStore.raw.pkmAssistant?.chat?.apiKeys, 'openai'));

    setLocale('en');
});

test.serial('N6: newly created last-good, daily and pre-migration backups strip plaintext secrets when vault is enabled', async t => {
    const f = await fixture();
    const rawSettings = JSON.parse(f.saved());
    // Legacy top-level `language` triggers legacyKeys migration; leftover plaintext key simulates older version.
    rawSettings.language = 'pl';
    rawSettings.pkmAssistant.imageGen = { stability_api_key: 'sk-legacy-leak-in-file' };

    const existingOldBackupPath = `${SETTINGS_BACKUPS_DIR}/settings.2025-01-01.json`;
    const existingOldBackupContent = '{"pkmAssistant":{"untouched":"old-backup"}}';
    const vault = makeMemoryVault({
        [SETTINGS_PATH]: JSON.stringify(rawSettings),
        [existingOldBackupPath]: existingOldBackupContent,
    });
    const app = { vault: { adapter: vault.adapter }, workspace: { onLayoutReady: (cb: () => void) => cb() } } as unknown as App;
    const runtime = new PluginRuntime(
        { app, secretsStorage: f.storage, manifest: { id: 'pkm-assistant', version: '2.4.0' } } as never,
        { defaults: {} } as never,
    );
    await runtime.boot();
    await runtime.saveSettings(runtime.settingsStore.raw);

    const lastGood = vault.files[SETTINGS_LAST_GOOD_PATH];
    t.is(typeof lastGood, 'string');
    t.false(lastGood.includes('sk-legacy-leak-in-file'), 'settings.last-good.json leaked plaintext secret');
    t.is(JSON.parse(lastGood).pkmAssistant.imageGen?.stability_api_key, undefined);

    const newDailyPaths = Object.keys(vault.files).filter(
        p => p.startsWith(`${SETTINGS_BACKUPS_DIR}/`) && p !== existingOldBackupPath,
    );
    t.is(newDailyPaths.length, 1);
    const dailyBackup = vault.files[newDailyPaths[0]];
    t.false(dailyBackup.includes('sk-legacy-leak-in-file'), 'daily backup leaked plaintext secret');
    t.is(JSON.parse(dailyBackup).pkmAssistant.imageGen?.stability_api_key, undefined);

    const preMigration = vault.files[SETTINGS_PRE_MIGRATION_PATH];
    t.is(typeof preMigration, 'string');
    t.false(preMigration.includes('sk-legacy-leak-in-file'), 'settings.pre-migration.json leaked plaintext secret');
    t.is(JSON.parse(preMigration).pkmAssistant.imageGen?.stability_api_key, undefined);

    // Existing backups on disk are untouched.
    t.is(vault.files[existingOldBackupPath], existingOldBackupContent);
});

test.serial('N7: rapid set and clear of separate Tavily key preserves inherited shared webSearch.apiKey', async t => {
    const f = await fixture();
    await f.storage.updateSettingsSecret(f.settings, 'pkmAssistant.webSearch.apiKey', 'jina-shared-key');
    f.settings.pkmAssistant.webSearch.provider = 'tavily';
    await f.runtime.saveSettings(f.settings as never);

    texts.length = 0;
    renderWebSearchSection(new Modal(f.app).contentEl, f.ctx as never);
    await Promise.all([texts[0]('tavily-separate-key'), texts[0]('')]);

    const raw = f.saved();
    t.false(raw.includes('jina-shared-key'));
    t.false(raw.includes('tavily-separate-key'));
    const { reloaded } = await reloadAndHydrate(raw, 'correct password');
    t.is(reloaded.pkmAssistant.webSearch.apiKeys?.tavily, undefined);
    t.is(reloaded.pkmAssistant.webSearch.apiKey, 'jina-shared-key');
});

test.serial('N8: failed disk save rolls back memory and UI state honestly in tools, core and web sections', async t => {
    setLocale('pl');
    const expectedPlNotice = 'Nie udało się zapisać ustawień na dysk - zmiana została cofnięta. Sprawdź, czy vault jest dostępny do zapisu, i spróbuj ponownie.';
    const f = await fixture();
    await f.storage.updateSettingsSecret(f.settings, 'pkmAssistant.imageGen.stability_api_key', 'old-stab-key');
    f.settings.pkmAssistant.imageGen!.platform = 'stability';
    await f.runtime.saveSettings(f.settings as never);
    const persistedBefore = f.saved();

    f.vault.setWriteHook(async () => { throw new Error('EACCES: read-only disk'); });

    // 1. modules/tools: saveMediaSecret
    texts.length = 0; f.notices.length = 0;
    renderMediaToolsSection(new Modal(f.app).contentEl, f.ctx as never);
    await texts[1]('unsaved-stab-key');
    t.is(f.settings.pkmAssistant.imageGen?.stability_api_key, 'old-stab-key');
    t.deepEqual(f.notices, [expectedPlNotice]);
    t.is(f.saved(), persistedBefore);

    // 2. core: cloud API key + disable toggle
    texts.length = 0; toggles.length = 0; f.notices.length = 0;
    renderApiKeysSection(new Modal(f.app).contentEl, f.ctx as never);
    await texts[1]('unsaved-openai-key');
    t.is(f.settings.pkmAssistant.chat.apiKeys.openai, 'old-key');
    t.deepEqual(f.notices, [expectedPlNotice]);
    t.is(f.saved(), persistedBefore);

    f.notices.length = 0;
    await toggles[0](false);
    t.is((f.settings.pkmAssistant.secureStorage as { enabled?: boolean }).enabled, true);
    t.is(f.settings.pkmAssistant.chat.apiKeys.openai, 'old-key');
    t.deepEqual(f.notices, [expectedPlNotice]);
    t.is(f.saved(), persistedBefore);

    // 3. modules/web: web search API key
    texts.length = 0; f.notices.length = 0;
    renderWebSearchSection(new Modal(f.app).contentEl, f.ctx as never);
    await texts[0]('unsaved-web-key');
    t.is(f.settings.pkmAssistant.webSearch.apiKeys.jina, 'old-web');
    t.deepEqual(f.notices, [expectedPlNotice]);
    t.is(f.saved(), persistedBefore);

    // Subsequent reload of disk file still matches rolled-back in-memory state.
    const { reloaded } = await reloadAndHydrate(f.saved(), 'correct password');
    t.is(reloaded.pkmAssistant.imageGen.stability_api_key, 'old-stab-key');
    t.is(reloaded.pkmAssistant.chat.apiKeys.openai, 'old-key');
    t.is(reloaded.pkmAssistant.webSearch.apiKeys.jina, 'old-web');
    setLocale('en');
});

test.serial('orphan reference does not prevent disabling', async t => {
    const f = await fixture();
    const secure = f.settings.pkmAssistant.secureStorage as { masterSalt: string; refs: Record<string, string>; encrypted: Record<string, unknown> };
    secure.refs['pkmAssistant.chat.apiKeys.groq'] = 'orphan';
    t.true(await f.storage.disable(f.settings));
    t.deepEqual(secure.refs, {});
    t.deepEqual(secure.encrypted, {});
});

test.serial('clearing provider key preserves shared legacy key', async t => {
    const f = await fixture();
    await f.storage.updateSettingsSecret(f.settings, 'pkmAssistant.webSearch.apiKey', 'shared-key');
    await f.runtime.saveSettings(f.settings as never);
    renderWebSearchSection(new Modal(f.app).contentEl, f.ctx as never);
    await texts[0]('');
    const { reloaded } = await reloadAndHydrate(f.saved(), 'correct password');
    t.is(reloaded.pkmAssistant.webSearch.apiKey, 'shared-key');
});

test.serial('A1: re-enabling vault left disabled by older version keeps unrecovered entries in legacy and unlocks with new password', async t => {
    // 1. Build legacy disabled state on a separate instance: enabled once, then disabled with enabled=false only.
    const legacySetup = new SecretsStorage({});
    const legacyDiskSettings: TestSettingsBag = {
        pkmAssistant: {
            chat: { apiKeys: { openai: 'old-openai-key', anthropic: 'old-anthropic-key' } },
            webSearch: { provider: 'jina', apiKeys: {} },
            secureStorage: { masterSalt: '' },
        },
    };
    await legacySetup.enableWithPassword(legacyDiskSettings, 'old master password');
    const oldSalt = legacyDiskSettings.pkmAssistant.secureStorage.masterSalt;
    const oldOpenaiId = legacyDiskSettings.pkmAssistant.secureStorage.refs!['pkmAssistant.chat.apiKeys.openai'];
    const oldAnthropicId = legacyDiskSettings.pkmAssistant.secureStorage.refs!['pkmAssistant.chat.apiKeys.anthropic'];
    const oldEncryptedSnapshot = JSON.parse(JSON.stringify(legacyDiskSettings.pkmAssistant.secureStorage.encrypted));
    legacyDiskSettings.pkmAssistant.secureStorage.enabled = false;
    delete legacyDiskSettings.pkmAssistant.secureStorage.verifier;
    legacyDiskSettings.pkmAssistant.chat.apiKeys = { openai: 'fresh-openai-key' };

    const vault = makeMemoryVault({ [SETTINGS_PATH]: JSON.stringify(legacyDiskSettings) });
    const app = { vault: { adapter: vault.adapter }, workspace: { onLayoutReady: (cb: () => void) => cb() } } as unknown as App;
    const storage = new SecretsStorage(app);
    const runtime = new PluginRuntime({ app, secretsStorage: storage } as never, { defaults: {} } as never);
    runtime.settingsStore.settings = JSON.parse(JSON.stringify(legacyDiskSettings)) as never;

    // 2. Atomicity check (N5): disk write failure leaves stale state untouched.
    vault.setWriteHook(async () => { throw new Error('ENOSPC'); });
    await t.throwsAsync(() => storage.enableWithPassword(runtime.settingsStore.raw as never, 'brand new password', () => runtime.settingsStore.save()));
    t.is(runtime.settingsStore.raw.pkmAssistant?.secureStorage?.enabled, false);
    t.is(runtime.settingsStore.raw.pkmAssistant?.secureStorage?.masterSalt, oldSalt);
    t.truthy((runtime.settingsStore.raw.pkmAssistant?.secureStorage?.encrypted as Record<string, unknown>)[oldAnthropicId]);
    t.is((runtime.settingsStore.raw.pkmAssistant?.chat as { apiKeys?: Record<string, string> })?.apiKeys?.openai, 'fresh-openai-key');
    t.is(storage.passwordKey, null);

    // 3. Successful enable with new password.
    vault.setWriteHook(null);
    const enableResult = await storage.enableWithPassword(runtime.settingsStore.raw as never, 'brand new password', () => runtime.settingsStore.save());
    t.is(enableResult.recovered, 0);
    t.is(enableResult.unrecovered, 2);

    // 4. Reload from disk into a fresh instance (like after restart).
    const rawSaved = vault.files[SETTINGS_PATH];
    t.false(rawSaved.includes('fresh-openai-key'));
    const reloaded = JSON.parse(rawSaved);
    t.is(reloaded.pkmAssistant.secureStorage.enabled, true);
    t.not(reloaded.pkmAssistant.secureStorage.masterSalt, oldSalt);
    t.deepEqual(Object.keys(reloaded.pkmAssistant.secureStorage.refs), ['pkmAssistant.chat.apiKeys.openai']);
    t.is(reloaded.pkmAssistant.secureStorage.refs['pkmAssistant.chat.apiKeys.anthropic'], undefined);
    t.is(reloaded.pkmAssistant.secureStorage.encrypted[oldAnthropicId], undefined);
    t.is(Object.keys(reloaded.pkmAssistant.secureStorage.encrypted).length, 1);
    t.is(typeof reloaded.pkmAssistant.secureStorage.verifier?.data, 'string');
    t.deepEqual(reloaded.pkmAssistant.secureStorage.legacy, {
        masterSalt: oldSalt,
        refs: {
            'pkmAssistant.chat.apiKeys.openai': oldOpenaiId,
            'pkmAssistant.chat.apiKeys.anthropic': oldAnthropicId,
        },
        encrypted: oldEncryptedSnapshot,
    });

    const freshStorage = new SecretsStorage({});
    const wrongResult = await freshStorage.unlockForSettings('old master password', JSON.parse(rawSaved));
    t.is(wrongResult.ok, false);
    if (!wrongResult.ok) t.is(wrongResult.reason, 'invalid-password');
    t.is(freshStorage.passwordKey, null);

    const unlocked = await freshStorage.unlockForSettings('brand new password', reloaded);
    t.is(unlocked.ok, true);
    if (unlocked.ok) {
        t.is(unlocked.status.hydrated, 1);
        t.deepEqual(unlocked.status.missing, []);
        t.deepEqual(unlocked.status.errors, []);
    }
    t.is(reloaded.pkmAssistant.chat.apiKeys.openai, 'fresh-openai-key');
});

test.serial('A2: valid verifier unlocks despite corrupted entry, reports missing key, and wrong password fails with or without verifier', async t => {
    const f = await fixture();
    const diskBase = JSON.parse(f.saved());
    diskBase.pkmAssistant.secureStorage.refs['pkmAssistant.chat.apiKeys.anthropic'] = 'corrupted-anth-id';
    diskBase.pkmAssistant.secureStorage.encrypted['corrupted-anth-id'] = {
        salt: diskBase.pkmAssistant.secureStorage.masterSalt,
        iv: 'AAAAAAAAAAAAAAAA',
        data: 'AAAAAAAAAAAAAAAAAAAAAA==',
    };
    diskBase.pkmAssistant.secureStorage.encrypted['orphan-stale-id'] = {
        salt: diskBase.pkmAssistant.secureStorage.masterSalt,
        iv: 'BBBBBBBBBBBBBBBB',
        data: 'BBBBBBBBBBBBBBBBBBBBBB==',
    };

    // 1. With verifier: wrong password rejected.
    const verifierWrongReader = new SecretsStorage({});
    const verifierWrong = await verifierWrongReader.unlockForSettings('wrong master password', JSON.parse(JSON.stringify(diskBase)));
    t.is(verifierWrong.ok, false);
    if (!verifierWrong.ok) t.is(verifierWrong.reason, 'invalid-password');
    t.is(verifierWrongReader.passwordKey, null);

    // 2. With verifier: valid password unlocks, valid keys return, corrupted entry is reported and kept in file.
    const verifierOkReader = new SecretsStorage({});
    const withVerifierSettings = JSON.parse(JSON.stringify(diskBase));
    const verifierOk = await verifierOkReader.unlockForSettings('correct password', withVerifierSettings);
    t.is(verifierOk.ok, true);
    if (verifierOk.ok) {
        t.is(verifierOk.status.hydrated, 2);
        t.deepEqual(verifierOk.status.missing, ['pkmAssistant.chat.apiKeys.anthropic']);
        t.is(verifierOk.status.errors.length, 1);
        t.is(verifierOk.status.errors[0].fieldPath, 'pkmAssistant.chat.apiKeys.anthropic');
    }
    t.is(withVerifierSettings.pkmAssistant.chat.apiKeys.openai, 'old-key');
    t.is(withVerifierSettings.pkmAssistant.webSearch.apiKeys.jina, 'old-web');
    t.truthy(withVerifierSettings.pkmAssistant.secureStorage.encrypted['corrupted-anth-id']);
    t.truthy(withVerifierSettings.pkmAssistant.secureStorage.encrypted['orphan-stale-id']);

    // 3. Without verifier (legacy): wrong password rejected, valid password decrypting >= 1 entry unlocks and reports bad entry.
    const legacySettings = JSON.parse(JSON.stringify(diskBase));
    delete legacySettings.pkmAssistant.secureStorage.verifier;

    const legacyWrongReader = new SecretsStorage({});
    const legacyWrong = await legacyWrongReader.unlockForSettings('wrong master password', JSON.parse(JSON.stringify(legacySettings)));
    t.is(legacyWrong.ok, false);
    if (!legacyWrong.ok) t.is(legacyWrong.reason, 'invalid-password');
    t.is(legacyWrongReader.passwordKey, null);

    const legacyOkReader = new SecretsStorage({});
    const legacyOk = await legacyOkReader.unlockForSettings('correct password', legacySettings);
    t.is(legacyOk.ok, true);
    if (legacyOk.ok) {
        t.is(legacyOk.verifierCreated, true);
        t.is(legacyOk.status.hydrated, 2);
        t.deepEqual(legacyOk.status.missing, ['pkmAssistant.chat.apiKeys.anthropic']);
        t.is(legacyOk.status.errors.length, 1);
        t.is(legacyOk.status.errors[0].fieldPath, 'pkmAssistant.chat.apiKeys.anthropic');
    }
    t.is(legacySettings.pkmAssistant.chat.apiKeys.openai, 'old-key');
    t.is(legacySettings.pkmAssistant.webSearch.apiKeys.jina, 'old-web');

    // 4. Without verifier and NO decryptable entry at all: rejected as invalid-password.
    const onlyCorruptedLegacy = {
        pkmAssistant: {
            chat: { apiKeys: {} },
            secureStorage: {
                enabled: true,
                backend: 'master-password',
                masterSalt: diskBase.pkmAssistant.secureStorage.masterSalt,
                refs: { 'pkmAssistant.chat.apiKeys.anthropic': 'corrupted-anth-id' },
                encrypted: {
                    'corrupted-anth-id': diskBase.pkmAssistant.secureStorage.encrypted['corrupted-anth-id'],
                },
            },
        },
    };
    const onlyCorruptedReader = new SecretsStorage({});
    const onlyCorruptedResult = await onlyCorruptedReader.unlockForSettings('correct password', onlyCorruptedLegacy);
    t.is(onlyCorruptedResult.ok, false);
    if (!onlyCorruptedResult.ok) t.is(onlyCorruptedResult.reason, 'invalid-password');
    t.is(onlyCorruptedReader.passwordKey, null);
});

test.serial('B: saveMediaSecret during enableWithPassword serializes in queue and preserves new Stability AI key', async t => {
    const f = await fixture({ initialKeys: false });
    await f.storage.disable(f.settings);
    f.settings.pkmAssistant.imageGen = { platform: 'stability', stability_api_key: 'old-stab-key' };
    await f.runtime.settingsStore.save();
    f.storage.lock();

    texts.length = 0;
    renderMediaToolsSection(new Modal(f.app).contentEl, f.ctx as never);

    const subtle = hostWindow.crypto!.subtle;
    const origEncrypt = subtle.encrypt.bind(subtle);
    let mediaPromise: Promise<void> | null = null;
    subtle.encrypt = ((...args: Parameters<SubtleCrypto['encrypt']>) => {
        if (!mediaPromise) {
            mediaPromise = texts[1]('new-stab-key') as Promise<void>;
        }
        return origEncrypt(...args);
    }) as SubtleCrypto['encrypt'];

    try {
        const enablePromise = f.storage.enableWithPassword(f.settings, 'new master password', () => f.ctx.save());
        await enablePromise;
        t.truthy(mediaPromise);
        await mediaPromise;
    } finally {
        subtle.encrypt = origEncrypt;
    }

    const raw = f.saved();
    t.false(raw.includes('new-stab-key'));
    t.false(raw.includes('old-stab-key'));
    const { reloaded, status } = await reloadAndHydrate(raw, 'new master password');
    t.deepEqual(status.errors, []);
    t.is(reloaded.pkmAssistant.imageGen.stability_api_key, 'new-stab-key');
});

async function buildOlderDisabledVault(
    passwordA: string,
    keys: { openai: string; anthropic: string },
    plaintextOverrides: Record<string, string> = {},
) {
    const setupVault = makeMemoryVault();
    const setupApp = { vault: { adapter: setupVault.adapter }, workspace: { onLayoutReady: (cb: () => void) => cb() } } as unknown as App;
    const setupStorage = new SecretsStorage(setupApp);
    const setupRuntime = new PluginRuntime({ app: setupApp, secretsStorage: setupStorage } as never, { defaults: {} } as never);
    setupRuntime.settingsStore.settings = {
        pkmAssistant: {
            chat: { apiKeys: { ...keys } },
            webSearch: { provider: 'jina', apiKeys: {} },
            secureStorage: {},
        },
    } as never;

    await setupStorage.enableWithPassword(setupRuntime.settingsStore.raw as never, passwordA, () => setupRuntime.settingsStore.save());
    const savedBeforeDisable = JSON.parse(setupVault.files[SETTINGS_PATH]);
    const oldSalt = savedBeforeDisable.pkmAssistant.secureStorage.masterSalt as string;
    const oldRefs = JSON.parse(JSON.stringify(savedBeforeDisable.pkmAssistant.secureStorage.refs)) as Record<string, string>;
    const oldEncrypted = JSON.parse(JSON.stringify(savedBeforeDisable.pkmAssistant.secureStorage.encrypted)) as Record<string, { salt: string; iv: string; data: string }>;

    savedBeforeDisable.pkmAssistant.secureStorage.enabled = false;
    delete savedBeforeDisable.pkmAssistant.secureStorage.verifier;
    for (const [provider, val] of Object.entries(plaintextOverrides)) {
        savedBeforeDisable.pkmAssistant.chat.apiKeys[provider] = val;
    }

    const serialized = JSON.stringify(savedBeforeDisable, null, 2);
    const vault = makeMemoryVault({ [SETTINGS_PATH]: serialized });
    const app = { vault: { adapter: vault.adapter }, workspace: { onLayoutReady: (cb: () => void) => cb() } } as unknown as App;
    const storage = new SecretsStorage(app);
    const runtime = new PluginRuntime({ app, secretsStorage: storage } as never, { defaults: {} } as never);
    await runtime.boot();
    return { vault, app, storage, runtime, oldSalt, oldRefs, oldEncrypted, diskJsonBeforeEnable: serialized };
}

test.serial('T1: enabling older disabled vault with matching password A recovers both keys without legacy', async t => {
    const passwordA = 'older-vault-password-A';
    const { vault, storage, runtime, oldSalt } = await buildOlderDisabledVault(passwordA, {
        openai: 'sk-old-openai-key-A',
        anthropic: 'sk-old-anthropic-key-A',
    });

    const enableResult = await storage.enableWithPassword(
        runtime.settingsStore.raw as never,
        passwordA,
        () => runtime.settingsStore.save(),
    );

    t.is(enableResult.recovered, 2);
    t.is(enableResult.unrecovered, 0);

    const rawSaved = vault.files[SETTINGS_PATH];
    t.false(rawSaved.includes('sk-old-openai-key-A'));
    t.false(rawSaved.includes('sk-old-anthropic-key-A'));
    const disk = JSON.parse(rawSaved);
    t.is(disk.pkmAssistant.secureStorage.enabled, true);
    t.not(disk.pkmAssistant.secureStorage.masterSalt, oldSalt);
    t.false(Object.prototype.hasOwnProperty.call(disk.pkmAssistant.secureStorage, 'legacy'));

    const restartVault = makeMemoryVault({ [SETTINGS_PATH]: rawSaved });
    const restartApp = { vault: { adapter: restartVault.adapter }, workspace: { onLayoutReady: (cb: () => void) => cb() } } as unknown as App;
    const restartStorage = new SecretsStorage(restartApp);
    const restartRuntime = new PluginRuntime({ app: restartApp, secretsStorage: restartStorage } as never, { defaults: {} } as never);
    await restartRuntime.boot();

    const unlocked = await restartStorage.unlockForSettings(passwordA, restartRuntime.settingsStore.raw as never);
    t.is(unlocked.ok, true);
    if (unlocked.ok) {
        t.is(unlocked.status.hydrated, 2);
        t.deepEqual(unlocked.status.missing, []);
        t.deepEqual(unlocked.status.errors, []);
    }
    const chatKeys = (restartRuntime.settingsStore.raw.pkmAssistant?.chat as { apiKeys?: Record<string, string> })?.apiKeys;
    t.is(chatKeys?.openai, 'sk-old-openai-key-A');
    t.is(chatKeys?.anthropic, 'sk-old-anthropic-key-A');
});

test.serial('T2: enabling older disabled vault with different password B stores unrecovered entries in legacy and unlocks with B', async t => {
    const passwordA = 'older-vault-password-A';
    const passwordB = 'newer-vault-password-B';
    const { vault, storage, runtime, oldSalt, oldRefs, oldEncrypted } = await buildOlderDisabledVault(passwordA, {
        openai: 'sk-old-openai-key-A',
        anthropic: 'sk-old-anthropic-key-A',
    });

    const enableResult = await storage.enableWithPassword(
        runtime.settingsStore.raw as never,
        passwordB,
        () => runtime.settingsStore.save(),
    );

    t.is(enableResult.recovered, 0);
    t.is(enableResult.unrecovered, 2);

    const rawSaved = vault.files[SETTINGS_PATH];
    t.false(rawSaved.includes('sk-old-openai-key-A'));
    t.false(rawSaved.includes('sk-old-anthropic-key-A'));
    const disk = JSON.parse(rawSaved);
    t.is(disk.pkmAssistant.secureStorage.enabled, true);
    t.not(disk.pkmAssistant.secureStorage.masterSalt, oldSalt);
    t.deepEqual(disk.pkmAssistant.secureStorage.refs, {});
    t.deepEqual(disk.pkmAssistant.secureStorage.encrypted, {});
    t.deepEqual(disk.pkmAssistant.secureStorage.legacy, {
        masterSalt: oldSalt,
        refs: oldRefs,
        encrypted: oldEncrypted,
    });

    const restartVault = makeMemoryVault({ [SETTINGS_PATH]: rawSaved });
    const restartApp = { vault: { adapter: restartVault.adapter }, workspace: { onLayoutReady: (cb: () => void) => cb() } } as unknown as App;
    const restartStorage = new SecretsStorage(restartApp);
    const restartRuntime = new PluginRuntime({ app: restartApp, secretsStorage: restartStorage } as never, { defaults: {} } as never);
    await restartRuntime.boot();

    const wrongA = await restartStorage.unlockForSettings(passwordA, restartRuntime.settingsStore.raw as never);
    t.is(wrongA.ok, false);
    if (!wrongA.ok) t.is(wrongA.reason, 'invalid-password');
    t.is(restartStorage.passwordKey, null);

    const okB = await restartStorage.unlockForSettings(passwordB, restartRuntime.settingsStore.raw as never);
    t.is(okB.ok, true);
    if (okB.ok) {
        t.is(okB.status.hydrated, 0);
        t.deepEqual(okB.status.errors, []);
    }
});

test.serial('T3: disabling after T2 preserves legacy, and re-enabling with password A recovers both keys and removes legacy', async t => {
    const passwordA = 'older-vault-password-A';
    const passwordB = 'newer-vault-password-B';
    const { vault, storage, runtime, oldSalt, oldRefs, oldEncrypted } = await buildOlderDisabledVault(passwordA, {
        openai: 'sk-old-openai-key-A',
        anthropic: 'sk-old-anthropic-key-A',
    });

    await storage.enableWithPassword(runtime.settingsStore.raw as never, passwordB, () => runtime.settingsStore.save());

    // Restart with password B, then disable vault.
    const restartVault = makeMemoryVault({ [SETTINGS_PATH]: vault.files[SETTINGS_PATH] });
    const restartApp = { vault: { adapter: restartVault.adapter }, workspace: { onLayoutReady: (cb: () => void) => cb() } } as unknown as App;
    const restartStorage = new SecretsStorage(restartApp);
    const restartRuntime = new PluginRuntime({ app: restartApp, secretsStorage: restartStorage } as never, { defaults: {} } as never);
    await restartRuntime.boot();
    const unlockedB = await restartStorage.unlockForSettings(passwordB, restartRuntime.settingsStore.raw as never);
    t.is(unlockedB.ok, true);

    const disabled = await restartStorage.disableAndPersist(restartRuntime.settingsStore.raw as never, () => restartRuntime.settingsStore.save());
    t.true(disabled);
    const afterDisable = JSON.parse(restartVault.files[SETTINGS_PATH]);
    t.is(afterDisable.pkmAssistant.secureStorage.enabled, false);
    t.deepEqual(afterDisable.pkmAssistant.secureStorage.legacy, {
        masterSalt: oldSalt,
        refs: oldRefs,
        encrypted: oldEncrypted,
    });

    // Re-enable with password A -> recovers both keys and drops legacy.
    const reenableResult = await restartStorage.enableWithPassword(
        restartRuntime.settingsStore.raw as never,
        passwordA,
        () => restartRuntime.settingsStore.save(),
    );
    t.is(reenableResult.recovered, 2);
    t.is(reenableResult.unrecovered, 0);

    const finalRaw = restartVault.files[SETTINGS_PATH];
    t.false(finalRaw.includes('sk-old-openai-key-A'));
    t.false(finalRaw.includes('sk-old-anthropic-key-A'));
    const finalJson = JSON.parse(finalRaw);
    t.is(finalJson.pkmAssistant.secureStorage.enabled, true);
    t.false(Object.prototype.hasOwnProperty.call(finalJson.pkmAssistant.secureStorage, 'legacy'));

    const verifyStorage = new SecretsStorage({});
    const verifyUnlock = await verifyStorage.unlockForSettings(passwordA, finalJson);
    t.is(verifyUnlock.ok, true);
    if (verifyUnlock.ok) {
        t.is(verifyUnlock.status.hydrated, 2);
        t.deepEqual(verifyUnlock.status.errors, []);
    }
    t.is(finalJson.pkmAssistant.chat.apiKeys.openai, 'sk-old-openai-key-A');
    t.is(finalJson.pkmAssistant.chat.apiKeys.anthropic, 'sk-old-anthropic-key-A');
});

test.serial('T4: newer plaintext key wins over older ciphertext decrypting to stary when enabling with password A', async t => {
    const passwordA = 'older-vault-password-A';
    const { vault, storage, runtime } = await buildOlderDisabledVault(
        passwordA,
        { openai: 'stary', anthropic: 'old-anthropic-key' },
        { openai: 'nowy' },
    );

    const enableResult = await storage.enableWithPassword(
        runtime.settingsStore.raw as never,
        passwordA,
        () => runtime.settingsStore.save(),
    );

    t.is(enableResult.recovered, 1);
    t.is(enableResult.unrecovered, 0);

    const rawSaved = vault.files[SETTINGS_PATH];
    t.false(rawSaved.includes('nowy'));
    t.false(rawSaved.includes('stary'));
    t.false(rawSaved.includes('old-anthropic-key'));
    const disk = JSON.parse(rawSaved);
    t.false(Object.prototype.hasOwnProperty.call(disk.pkmAssistant.secureStorage, 'legacy'));

    const verifyStorage = new SecretsStorage({});
    const unlocked = await verifyStorage.unlockForSettings(passwordA, disk);
    t.is(unlocked.ok, true);
    if (unlocked.ok) {
        t.is(unlocked.status.hydrated, 2);
        t.deepEqual(unlocked.status.errors, []);
    }
    t.is(disk.pkmAssistant.chat.apiKeys.openai, 'nowy');
    t.is(disk.pkmAssistant.chat.apiKeys.anthropic, 'old-anthropic-key');
});

test.serial('T5: disk write error during enable leaves file and in-memory secureStorage byte-identical to before attempt', async t => {
    const passwordA = 'older-vault-password-A';
    const { vault, storage, runtime, diskJsonBeforeEnable } = await buildOlderDisabledVault(passwordA, {
        openai: 'sk-old-openai-key-A',
        anthropic: 'sk-old-anthropic-key-A',
    });

    const beforeSecureStorage = JSON.parse(JSON.stringify(runtime.settingsStore.raw.pkmAssistant?.secureStorage));
    vault.setWriteHook(async () => { throw new Error('ENOSPC'); });

    await t.throwsAsync(() => storage.enableWithPassword(
        runtime.settingsStore.raw as never,
        passwordA,
        () => runtime.settingsStore.save(),
    ));

    t.is(vault.files[SETTINGS_PATH], diskJsonBeforeEnable);
    t.deepEqual(runtime.settingsStore.raw.pkmAssistant?.secureStorage, beforeSecureStorage);
    t.is(storage.passwordKey, null);
});

test.serial('orphan encrypted entries without refs stay in legacy and backups preserve legacy', async t => {
    const passwordA = 'older-vault-password-A';
    const { vault, storage, runtime, oldSalt } = await buildOlderDisabledVault(passwordA, {
        openai: 'sk-old-openai-key-A',
        anthropic: 'sk-old-anthropic-key-A',
    });

    const rawSec = runtime.settingsStore.raw.pkmAssistant!.secureStorage!;
    const orphanId = 'orphan-without-ref';
    rawSec.encrypted![orphanId] = { salt: oldSalt, iv: 'AAAAAAAAAAAAAAAA', data: 'BBBBBBBBBBBBBBBBBBBBBB==' };

    const res = await storage.enableWithPassword(
        runtime.settingsStore.raw as never,
        passwordA,
        () => runtime.settingsStore.save(),
    );
    t.is(res.recovered, 2);
    t.is(res.unrecovered, 1);

    const disk = JSON.parse(vault.files[SETTINGS_PATH]);
    t.deepEqual(disk.pkmAssistant.secureStorage.legacy, {
        masterSalt: oldSalt,
        refs: {},
        encrypted: { [orphanId]: { salt: oldSalt, iv: 'AAAAAAAAAAAAAAAA', data: 'BBBBBBBBBBBBBBBBBBBBBB==' } },
    });

    // sanitizeSettingsForSave and boot backups keep legacy while stripping plaintext keys.
    const withPlain = JSON.parse(vault.files[SETTINGS_PATH]);
    withPlain.pkmAssistant.chat.apiKeys = { openai: 'leak-check-key' };
    const sanitized = sanitizeSettingsForSave(withPlain);
    t.is((sanitized.pkmAssistant?.chat as { apiKeys?: Record<string, unknown> } | undefined)?.apiKeys?.openai, undefined);
    t.deepEqual(sanitized.pkmAssistant?.secureStorage?.legacy, disk.pkmAssistant.secureStorage.legacy);

    const bootVault = makeMemoryVault({ [SETTINGS_PATH]: JSON.stringify(withPlain) });
    const bootApp = { vault: { adapter: bootVault.adapter }, workspace: { onLayoutReady: (cb: () => void) => cb() } } as unknown as App;
    const bootStorage = new SecretsStorage(bootApp);
    const bootRuntime = new PluginRuntime({ app: bootApp, secretsStorage: bootStorage } as never, { defaults: {} } as never);
    await bootRuntime.boot();
    const lastGood = JSON.parse(bootVault.files[SETTINGS_LAST_GOOD_PATH]);
    t.is(lastGood.pkmAssistant.chat.apiKeys.openai, undefined);
    t.deepEqual(lastGood.pkmAssistant.secureStorage.legacy, disk.pkmAssistant.secureStorage.legacy);
});

test.serial('SettingsContent toggle shows PL and EN recovery notices without leaking field names or key values', async t => {
    const passwordA = 'older-vault-password-A';
    const passwordB = 'newer-vault-password-B';
    const origRequest = MasterPasswordModal.request;

    try {
        for (const [locale, chosenPassword, expectedNotice] of [
            ['pl', passwordA, 'Klucze API przeniesione do bezpiecznego magazynu. Odzyskano ze starszego sejfu: 2.'],
            ['en', passwordA, 'API keys migrated to secure storage references. Recovered from older storage: 2.'],
            ['pl', passwordB, 'Klucze API przeniesione do bezpiecznego magazynu. Odzyskano ze starszego sejfu: 0. Zaszyfrowane innym hasłem (trzeba je wpisać ponownie): 2.'],
            ['en', passwordB, 'API keys migrated to secure storage references. Recovered from older storage: 0. Encrypted with a different password (re-enter required): 2.'],
        ] as const) {
            setLocale(locale);
            texts.length = 0; toggles.length = 0;
            const { app, storage, runtime } = await buildOlderDisabledVault(passwordA, {
                openai: 'secret-openai-value-xyz',
                anthropic: 'secret-anthropic-value-xyz',
            });
            const notices: string[] = [];
            class CapturingNotice {
                constructor(message: string) { notices.push(message); }
            }
            MasterPasswordModal.request = async () => chosenPassword;

            const ctx = {
                chat: (runtime.settingsStore.raw.pkmAssistant!.chat ?? {}) as never,
                pkm: runtime.settingsStore.raw.pkmAssistant!,
                env: runtime,
                plugin: { secretsStorage: storage },
                owner: { app, _showKeys: {}, display() {}, render() {} },
                save: () => runtime.settingsStore.save(),
                Setting: CapturingSetting,
                Notice: CapturingNotice,
                setSvgLabel() {},
                setSvg() {},
                openCostTrackingModal() {},
            };
            renderApiKeysSection(new Modal(app).contentEl, ctx as never);
            await toggles[0](true);

            t.deepEqual(notices, [expectedNotice]);
            t.false(notices[0].includes('openai'));
            t.false(notices[0].includes('anthropic'));
            t.false(notices[0].includes('secret-openai-value-xyz'));
            t.false(notices[0].includes('secret-anthropic-value-xyz'));
        }
    } finally {
        MasterPasswordModal.request = origRequest;
        setLocale('en');
    }
});
