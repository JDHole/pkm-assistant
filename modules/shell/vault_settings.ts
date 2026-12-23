import { t } from '../../core/i18n/index.js';
import { AccessGuard } from '../../core/index.js';
import { log } from '../../core/utils/Logger.js';
import { setSvgLabel } from '../../modules/crystal-soul/index.js';
import { Notice as ObsidianNotice } from 'obsidian';
import type { ButtonComponent, TextComponent, ToggleComponent } from 'obsidian';

interface VaultFolderSetting {
    path: string;
    access: string;
}

type VaultFolderEntry = string | VaultFolderSetting;

interface VaultGroupSetting {
    name: string;
    folders: VaultFolderEntry[];
}

interface VaultPkmSettings {
    vaultGroups: VaultGroupSetting[];
    artifactsFolder?: string;
    indexArtifacts?: boolean;
}

interface LoadedVaultFileLike {
    path: string;
    children?: unknown;
}

interface VaultAgentManagerLike {
    readVaultMap?(): Promise<string>;
    writeVaultMap?(content: string): Promise<unknown>;
}

interface VaultPluginLike {
    app?: { vault?: { getAllLoadedFiles?(): LoadedVaultFileLike[] } };
    agentManager?: VaultAgentManagerLike;
}

interface VaultIconsLike {
    folder?: (size: number) => string;
    globe?: (size: number) => string;
}

interface VaultSectionContext {
    pkm: VaultPkmSettings;
    save: () => Promise<unknown>;
    icons?: VaultIconsLike;
    Setting: typeof import('obsidian').Setting;
    Notice?: typeof ObsidianNotice;
    plugin?: VaultPluginLike;
}

/**
 * Settings → Vault.
 *
 * Two things live here, both consumed by agents' focus folders / the environment prompt:
 *  1. GRUPY folderów - named, reusable bundles of folders (`settings.pkmAssistant.vaultGroups`).
 *     An agent references a group via `{group: 'Nazwa'}` in its focus folders.
 *  2. Opisy stref vaulta - the global vault map (`.pkm-assistant/agents/vault_map.md`): folder
 *     descriptions appended to the environment section of every agent's system prompt.
 */
export function renderVaultSection(container: HTMLElement, ctx: VaultSectionContext): void {
    const { pkm, save, icons, Setting, plugin } = ctx;
    const NoticeCtor = ctx.Notice ?? ObsidianNotice;
    container.classList.add('cs-root');

    if (!Array.isArray(pkm.vaultGroups)) pkm.vaultGroups = [];

    const h2 = new Setting(container).setHeading();
    h2.settingEl.addClass('cs-settings-section');
    setSvgLabel(h2.nameEl, icons?.folder?.(18) || icons?.globe?.(18) || '', t('settings.vault_title'));
    container.createEl('p', { text: t('settings.vault_desc'), cls: 'setting-item-description' });

    // Shared folder autocomplete (all vault folders).
    const datalist = container.createEl('datalist');
    datalist.id = 'pkm-vault-folder-suggestions';
    const vaultFolders = new Set<string>();
    try {
        const folders = (plugin?.app?.vault?.getAllLoadedFiles?.() || [])
            .filter(f => f && f.children) // TFolder has children
            .map(f => f.path)
            .filter(p => p && p !== '/');
        for (const p of folders.sort()) {
            vaultFolders.add(p);
            datalist.createEl('option', { value: p });
        }
    } catch { /* no vault (tests) → empty datalist */ }
    const needsDotFolderSlash = (lastSeg: string): boolean => {
        const lastDot = lastSeg.lastIndexOf('.');
        if (lastDot === -1) return false;
        if (lastSeg.startsWith('.')) return true;
        return !/^\s+\S/.test(lastSeg.slice(lastDot + 1));
    };
    const withDotFolderMarker = (folderPath: string): string => {
        if (!folderPath || folderPath.includes('*') || /[\\/]$/.test(folderPath)) return folderPath;
        if (!vaultFolders.has(folderPath)) return folderPath;
        const lastSeg = folderPath.split(/[\\/]/).pop() ?? '';
        return needsDotFolderSlash(lastSeg) ? `${folderPath}/` : folderPath;
    };
    const isUpdatableLegacyDotEntry = (existingPath: string, nextValue: string): boolean => {
        if (/[\\/]$/.test(existingPath) || !/[\\/]$/.test(nextValue)) return false;
        const lastSeg = existingPath.split(/[\\/]/).pop() ?? '';
        return needsDotFolderSlash(lastSeg);
    };

    // ── Section A: folder groups ──
    container.createEl('h4', { text: t('settings.vault_groups_title') });
    container.createEl('p', { text: t('settings.vault_groups_desc'), cls: 'setting-item-description' });

    const groupsWrap = container.createDiv({ cls: 'pkm-vault-groups' });

    type FolderSnapshot = { ref: VaultFolderEntry; path: string; access: string };
    type GroupSnapshot = { ref: VaultGroupSetting; name: string; folders: FolderSnapshot[] };

    const captureSnapshot = (): GroupSnapshot[] =>
        pkm.vaultGroups.map(g => ({
            ref: g,
            name: g.name,
            folders: (g.folders || []).map(f => ({
                ref: f,
                path: typeof f === 'string' ? f : f.path,
                access: typeof f === 'string' ? 'readwrite' : f.access,
            })),
        }));

    const restoreSnapshot = (snap: GroupSnapshot[]): void => {
        pkm.vaultGroups.length = 0;
        for (const gs of snap) {
            gs.ref.name = gs.name;
            gs.ref.folders.length = 0;
            for (const fs of gs.folders) {
                if (typeof fs.ref === 'string') {
                    gs.ref.folders.push(fs.ref);
                } else {
                    fs.ref.path = fs.path;
                    fs.ref.access = fs.access;
                    gs.ref.folders.push(fs.ref);
                }
            }
            pkm.vaultGroups.push(gs.ref);
        }
    };

    let persistQueue: Promise<void> = Promise.resolve();
    let queuedCount = 0;
    let domDirty = false;

    const runVaultMutation = (mutate: () => boolean, options?: { rerender?: boolean }): Promise<void> => {
        queuedCount++;
        const task = persistQueue.then(async () => {
            const snapshot = captureSnapshot();
            let saved = true;
            let changed = false;
            try {
                changed = mutate();
                if (!changed) return;
                saved = false;
                await save();
                saved = true;
            } catch (err) {
                log.error('VaultSettings', 'Failed to save vault settings', err);
                restoreSnapshot(snapshot);
                new NoticeCtor(t('settings.save_failed'));
            } finally {
                queuedCount--;
                if (changed) {
                    AccessGuard.setVaultGroups(pkm.vaultGroups); // live refresh for `{group}` resolution
                }
                if ((changed && (options?.rerender || !saved)) || domDirty) {
                    renderGroups();
                    domDirty = queuedCount > 0;
                }
            }
        });
        persistQueue = task.catch(() => { /* keep queue alive */ });
        return task;
    };

    const makeFolderInput = (value: string): HTMLInputElement => {
        // Element odklejony (dopięty ręcznie przez appendChild niżej) - global `createEl` Obsidiana
        // zamiast document.createElement (obsidianmd/prefer-create-el), ten sam kształt atrybutów.
        const input = createEl('input', {
            type: 'text',
            cls: 'pkm-vault-folder-input',
            attr: { list: datalist.id, placeholder: t('settings.vault_group_folder_placeholder') },
        });
        if (value) input.value = value;
        return input;
    };

    const renderGroups = () => {
        groupsWrap.empty();

        for (const group of pkm.vaultGroups) {
            if (!group.folders) group.folders = [];
            for (let i = 0; i < group.folders.length; i++) {
                const entry = group.folders[i];
                if (typeof entry === 'string') {
                    group.folders[i] = { path: entry, access: 'readwrite' };
                }
            }
        }

        for (const group of pkm.vaultGroups) {
            const card = groupsWrap.createDiv({ cls: 'pkm-vault-group-card' });

            const head = card.createDiv({ cls: 'pkm-vault-group-head' });
            const nameInput = head.createEl('input', { type: 'text', value: group.name || '', cls: 'pkm-vault-group-name' });
            nameInput.placeholder = t('settings.vault_group_name_placeholder');
            nameInput.addEventListener('change', () => {
                void runVaultMutation(() => {
                    if (pkm.vaultGroups.indexOf(group) === -1) return false;
                    group.name = nameInput.value.trim();
                    return true;
                });
            });
            const delBtn = head.createEl('button', { text: '🗑', cls: 'clickable-icon' });
            delBtn.setAttribute('aria-label', t('settings.vault_group_remove'));
            delBtn.addEventListener('click', () => {
                void runVaultMutation(() => {
                    const idx = pkm.vaultGroups.indexOf(group);
                    if (idx === -1) return false;
                    pkm.vaultGroups.splice(idx, 1);
                    return true;
                }, { rerender: true });
            });

            // Folder rows
            for (const rawFolder of group.folders) {
                let folderEntry: VaultFolderEntry = rawFolder;
                const path = typeof folderEntry === 'string' ? folderEntry : (folderEntry.path || '');
                const access = typeof folderEntry === 'string' ? 'readwrite' : (folderEntry.access || 'readwrite');
                const row = card.createDiv({ cls: 'pkm-vault-folder-row' });

                const pathInput = makeFolderInput(path);
                row.appendChild(pathInput);

                const accessSel = row.createEl('select');
                accessSel.createEl('option', { value: 'readwrite', text: `📝 ${t('settings.vault_access_readwrite')}` });
                accessSel.createEl('option', { value: 'read', text: `👁️ ${t('settings.vault_access_read')}` });
                accessSel.value = access;

                // Read both controls live on every change so a path edit never reverts a prior access change.
                // Resolve group and row by object reference at invocation time so concurrent removals never shift targets.
                const saveRow = () => {
                    void runVaultMutation(() => {
                        if (pkm.vaultGroups.indexOf(group) === -1) return false;
                        const idx = group.folders.indexOf(folderEntry);
                        if (idx === -1) return false;
                        const nextPath = withDotFolderMarker(pathInput.value.trim());
                        if (pathInput.value !== nextPath) pathInput.value = nextPath;
                        if (typeof folderEntry === 'string') {
                            const normalized: VaultFolderSetting = { path: nextPath, access: accessSel.value };
                            group.folders[idx] = normalized;
                            folderEntry = normalized;
                        } else {
                            folderEntry.path = nextPath;
                            folderEntry.access = accessSel.value;
                        }
                        return true;
                    });
                };
                pathInput.addEventListener('change', saveRow);
                accessSel.addEventListener('change', saveRow);

                const rmFolder = row.createEl('button', { text: '✕', cls: 'clickable-icon' });
                rmFolder.setAttribute('aria-label', t('settings.vault_group_folder_remove'));
                rmFolder.addEventListener('click', () => {
                    void runVaultMutation(() => {
                        if (pkm.vaultGroups.indexOf(group) === -1) return false;
                        const idx = group.folders.indexOf(folderEntry);
                        if (idx === -1) return false;
                        group.folders.splice(idx, 1);
                        return true;
                    }, { rerender: true });
                });
            }

            // Add-folder row
            const addRow = card.createDiv({ cls: 'pkm-vault-folder-add-row' });
            const newPath = makeFolderInput('');
            addRow.appendChild(newPath);
            const addFolderBtn = addRow.createEl('button', { text: `+ ${t('settings.vault_group_folder_add')}` });
            const normalizeFolderPath = (p: string): string => p.trim().replace(/[/\\]+$/, '');
            addFolderBtn.addEventListener('click', () => {
                if (pkm.vaultGroups.indexOf(group) === -1) return;
                const val = withDotFolderMarker(newPath.value.trim());
                if (!val) return;
                newPath.value = '';
                void runVaultMutation(() => {
                    if (pkm.vaultGroups.indexOf(group) === -1) return false;
                    const norm = normalizeFolderPath(val);
                    const dupIdx = group.folders.findIndex(f => {
                        const existing = typeof f === 'string' ? f : (f.path || '');
                        return normalizeFolderPath(existing) === norm;
                    });
                    if (dupIdx !== -1) {
                        const existingEntry = group.folders[dupIdx];
                        const existingPath = (typeof existingEntry === 'string' ? existingEntry : (existingEntry.path || '')).trim();
                        if (!isUpdatableLegacyDotEntry(existingPath, val)) return false;
                        if (typeof existingEntry === 'string') {
                            group.folders[dupIdx] = { path: val, access: 'readwrite' };
                        } else {
                            existingEntry.path = val;
                        }
                        return true;
                    }
                    group.folders.push({ path: val, access: 'readwrite' });
                    return true;
                }, { rerender: true });
            });
        }
    };
    renderGroups();

    new Setting(container)
        .setName(t('settings.vault_group_add'))
        .setDesc(t('settings.vault_group_add_desc'))
        .addText((text: TextComponent) => {
            text.setPlaceholder(t('settings.vault_group_name_placeholder'));
            text.inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
                if (e.key === 'Enter' && text.getValue().trim()) {
                    const groupName = text.getValue().trim();
                    text.setValue('');
                    void runVaultMutation(() => {
                        pkm.vaultGroups.push({ name: groupName, folders: [] });
                        return true;
                    }, { rerender: true });
                }
            });
        })
        .addButton((btn: ButtonComponent) => btn
            .setButtonText(t('settings.vault_group_add'))
            .setCta()
            .onClick(async () => {
                await runVaultMutation(() => {
                    pkm.vaultGroups.push({ name: t('settings.vault_group_new_name'), folders: [] });
                    return true;
                }, { rerender: true });
            }));

    // ── Section B: vault zone descriptions (global vault map) ──
    container.createEl('h4', { text: t('settings.vault_map_title') });
    container.createEl('p', { text: t('settings.vault_map_desc'), cls: 'setting-item-description' });

    const mapArea = container.createEl('textarea', { cls: 'cs-prompt-textarea cs-prompt-textarea--vault-map' });
    mapArea.placeholder = t('settings.vault_map_placeholder');

    const mgr = plugin?.agentManager;
    if (mgr?.readVaultMap) {
        mgr.readVaultMap().then((content: string) => { mapArea.value = content || ''; }).catch(() => {});
    } else {
        mapArea.disabled = true;
        mapArea.placeholder = t('settings.vault_map_unavailable');
    }

    const mapControls = container.createDiv({ cls: 'pkm-vault-map-controls' });
    const saveMapBtn = mapControls.createEl('button', { text: t('settings.vault_map_save'), cls: 'mod-cta' });
    saveMapBtn.addEventListener('click', () => {
        void (async () => {
            if (!mgr?.writeVaultMap) return;
            try { await mgr.writeVaultMap(mapArea.value); }
            catch (error) {
                new NoticeCtor(t('settings.vault_map_save_error', { error: error instanceof Error ? error.message : String(error) }), 8000);
                return;
            }
            saveMapBtn.textContent = t('settings.vault_map_saved');
            window.setTimeout(() => { saveMapBtn.textContent = t('settings.vault_map_save'); }, 1500);
        })();
    });

    // ── Section C: artefakty żywe ──
    container.createEl('h4', { text: t('settings.artifacts_title') });
    container.createEl('p', { text: t('settings.artifacts_desc'), cls: 'setting-item-description' });

    new Setting(container)
        .setName(t('settings.artifacts_folder'))
        .setDesc(t('settings.artifacts_folder_desc'))
        .addText((text: TextComponent) => {
            text.setPlaceholder('PKM Assistant/Artefakty');
            text.setValue(pkm.artifactsFolder || 'PKM Assistant/Artefakty');
            text.onChange(async (v) => {
                pkm.artifactsFolder = v.trim() || 'PKM Assistant/Artefakty';
                await save();
            });
        });

    new Setting(container)
        .setName(t('settings.artifacts_index'))
        .setDesc(t('settings.artifacts_index_desc'))
        .addToggle((toggle: ToggleComponent) => {
            toggle.setValue(pkm.indexArtifacts === true);
            toggle.onChange(async (v) => {
                pkm.indexArtifacts = v;
                await save();
            });
        });
}
