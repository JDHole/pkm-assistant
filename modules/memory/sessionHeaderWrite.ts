import type { MemoryVaultAdapterLike } from './AgentMemory.js';
import { FileChangedError, probeFile, replaceFile } from '../../core/index.js';
import { t } from '../../core/i18n/index.js';
import { log } from '../../core/utils/Logger.js';

/** Recognizable failure; the existing send admission restores the unsent draft. */
export class SessionHeaderWriteError extends Error {
    constructor() {
        super(t('chat.session.autosave_failed'));
        this.name = 'SessionHeaderWriteError';
    }
}

/** A pull arrived after the backup. No source write has been attempted. */
export class SessionSourceChangedError extends SessionHeaderWriteError {}

/** Caller holds the session queue. False means the original was preserved; refuse takeover.
 * Like D1/settingsArmor, keep a verbatim local copy, outside settings rotation. */
export async function writeSessionHeader(
    adapter: MemoryVaultAdapterLike, agent: string, path: string, original: string, output: string,
    purpose: 'takeover' | 'conflict' = 'takeover',
): Promise<boolean> {
    let backupPath: string | null = null;
    try {
        const dir = '.pkm-assistant/backups';
        if (!await adapter.exists(dir)) await adapter.mkdir(dir);
        const filename = path.split('/').pop()!.replace(/\.md$/, '');
        const stem = `session-${agent}-${filename}-${Date.now()}`;
        for (let suffix = 0; suffix < 50; suffix++) {
            const candidate = `${dir}/${stem}${suffix ? `-${suffix}` : ''}.md.bak`;
            if (await probeFile(adapter, candidate) === 'missing') { backupPath = candidate; break; }
        }
        if (!backupPath) throw new Error('No free backup path');
        await adapter.write(backupPath, original);
        if (await adapter.read(backupPath) !== original) throw new Error('Backup verification failed');
    } catch {
        log.warn('AgentMemory', 'Session header unchanged: backup unavailable', { path });
        return false;
    }
    // Do not overwrite a pull that arrived while the backup was being written.
    if (await adapter.read(path) !== original) throw new SessionSourceChangedError();
    try {
        await replaceFile(adapter, path, output);
        if (await adapter.read(path) === output) {
            if (purpose === 'conflict') log.warn('AgentMemory', 'Session synchronization conflict repaired', { path, backupPath });
            return true;
        }
    } catch (error) {
        // The refused write touched nothing; restoring the original would overwrite the newer version.
        if (error instanceof FileChangedError) throw new SessionSourceChangedError();
        /* One restoration attempt, including when write partially succeeded. */
    }
    try {
        await replaceFile(adapter, path, original);
        if (await adapter.read(path) === original) {
            log.warn('AgentMemory', 'Session header write failed; original restored', { path, backupPath });
            return false;
        }
    } catch { /* Keep the verified backup and refuse any append. */ }
    log.error('AgentMemory', 'Session header restoration failed; recover from backup', { path, backupPath });
    throw new SessionHeaderWriteError();
}
