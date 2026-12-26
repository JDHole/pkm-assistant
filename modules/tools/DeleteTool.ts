import { validateVaultPath, invocationHasAdminAccess } from './vault_path_validator.js';
import type { PathValidatorPlugin } from './vault_path_validator.js';
import { removeFile } from '../../core/index.js';
import { tm } from '../../core/i18n/index.js';
import { isHiddenVaultPath } from './vault_adapter_io.js';
import { isFolderLike } from './vault_binary_io.js';
import type { VaultFileLike } from './vault_binary_io.js';
import { log } from '../../core/utils/Logger.js';

/** Argumenty `delete` wg `inputSchema`. */
export interface DeleteToolArgs {
    path?: string;
    trash?: boolean;
    _invocationAgentName?: unknown;
    [extra: string]: unknown;
}

/** Minimalny widok `App`: Vault API + adapter (kasowanie ukrytych plików przez admina). */
interface DeleteToolApp {
    vault: {
        adapter: {
            stat?: (path: string) => Promise<{ type?: string } | null | undefined>;
            trashSystem: (path: string) => Promise<boolean>;
            trashLocal: (path: string) => Promise<void>;
            remove: (path: string) => Promise<void>;
        };
        getAbstractFileByPath: (path: string) => VaultFileLike | null;
        delete: (file: VaultFileLike) => Promise<void>;
    };
    fileManager: {
        // Typ wyniku `unknown`: Obsidian 1.14 zwraca Promise<void>, od 1.16 Promise<boolean>.
        trashFile: (file: VaultFileLike) => Promise<unknown>;
    };
}

export function createDeleteTool() {
    return {
        name: 'delete',
        get description() { return tm('mcp.delete.desc'); },
        get inputSchema() {
            return {
                type: 'object',
                properties: {
                    path: {
                        type: 'string',
                        description: tm('mcp.delete.param.path')
                    },
                    trash: {
                        type: 'boolean',
                        description: tm('mcp.delete.param.trash')
                    }
                },
                required: ['path']
            };
        },
        contextExtractor: (args: DeleteToolArgs) => ({ targetPath: args.path || '' }),
        execute: async (args: DeleteToolArgs, app: DeleteToolApp, plugin: PathValidatorPlugin) => {
            try {
                // Centralized vault path validation
                const adminAccess = invocationHasAdminAccess(args, plugin);
                const validation = validateVaultPath(args.path, { adminAccess });
                if (!validation.ok) {
                    const errorKey = validation.code === 'protected'
                        ? 'mcp.delete.protected_path'
                        : 'mcp.delete.invalid_path';
                    throw new Error(tm(errorKey));
                }
                const path = validation.safePath;

                // Default trash to true if undefined
                const trash = args.trash !== false;

                const file = app.vault.getAbstractFileByPath(path);

                // Ukryte pliki nie istnieją w indeksie Vault API. Admin usuwa je przez
                // DataAdapter, nadal z domyślnym koszem i bez kasowania folderów.
                if (adminAccess && (isHiddenVaultPath(path) || !file)) {
                    const adapter = app.vault.adapter;
                    const stat = await adapter.stat?.(path);
                    if (!stat) throw new Error(tm('mcp.delete.not_found', { path }));
                    if (stat.type === 'folder') throw new Error(tm('mcp.delete.not_a_file', { path }));

                    const trashedToSystem = await removeFile(adapter, path, async () => {
                        if (!trash) {
                            await adapter.remove(path);
                            return false;
                        }
                        const moved = await adapter.trashSystem(path);
                        if (!moved) await adapter.trashLocal(path);
                        return moved;
                    });
                    return {
                        success: true,
                        path,
                        trashedToSystem,
                        disposition: trash ? (trashedToSystem ? 'system_trash' : 'local_trash') : 'permanent'
                    };
                }

                if (!file) {
                    throw new Error(tm('mcp.delete.not_found', { path }));
                }

                if (isFolderLike(file)) {
                    throw new Error(tm('mcp.delete.not_a_file', { path }));
                }

                if (trash) {
                    // FileManager.trashFile respektuje ustawienie Obsidiana "Usunięte pliki"
                    // (kosz systemowy, folder .trash albo trwałe usunięcie). Wytyczna Obsidiana
                    // zabrania Vault.trash(). Wtyczka nie zna wybranego wariantu (API go nie zwraca),
                    // więc wynik nie twierdzi, że plik trafił do kosza systemowego.
                    await app.fileManager.trashFile(file);
                    return {
                        success: true,
                        path: file.path,
                        disposition: 'obsidian_setting',
                        note: tm('mcp.delete.note_obsidian_setting')
                    };
                }

                await app.vault.delete(file);
                return {
                    success: true,
                    path: file.path,
                    disposition: 'permanent',
                    note: tm('mcp.delete.note_permanent')
                };

            } catch (error) {
                log.error('DeleteTool', 'Error:', error);
                return {
                    success: false,
                    error: (error as Error).message
                };
            }
        }
    };
}
