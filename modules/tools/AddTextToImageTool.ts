/**
 * add_text_to_image — MCP tool do nakładania tekstu na obrazy.
 * Używa OffscreenCanvas (Electron) do renderowania tekstu na grafice.
 * Działa autonomicznie (render + zapis).
 */
import { log } from '../../core/utils/Logger.js';
import { t } from '../../core/i18n/index.js';
import { validateVaultPath, invocationHasAdminAccess, isAllowedWritePath } from './vault_path_validator.js';
import { renderTextOverlay } from './text_overlay_helper.js';
import type { TextOverlayStyle } from './text_overlay_helper.js';
import { readBinary, writeBinary } from './vault_binary_io.js';
import type { BinaryIoApp, VaultFileLike } from './vault_binary_io.js';

/**
 * `App` widziany przez to narzędzie: to samo co dla I/O binarnego, ale `getAbstractFileByPath`
 * jest tu WYMAGANE — istnienie obrazu sprawdzamy przez Vault API (to zwykły plik vaulta,
 * nie ukryta ścieżka), bez feature-detectu, który robi u siebie `vault_binary_io`.
 */
interface ImageOverlayApp extends BinaryIoApp {
    vault: BinaryIoApp['vault'] & { getAbstractFileByPath: (path: string) => VaultFileLike | null };
}

/** Werdykt bramki uprawnień w zakresie, jakiego dotyka to narzędzie. */
interface PermissionDecisionLike {
    allowed?: boolean;
    reason?: string;
}

/**
 * Agent w zakresie, jakiego dotyka bramka — narzędzie niczego z niego nie czyta samo,
 * tylko podaje go dalej do `PermissionSystem`.
 */
type OverlayAgent = Record<string, unknown>;

/**
 * Minimalny widok pluginu — bramka uprawnień + rejestr agentów.
 * Lokalny typ strukturalny (konwencja modułu): `PKMPlugin` nie jest importowany, bo to
 * deep-import, a barrel `core` go nie eksportuje.
 */
interface AddTextToImagePlugin {
    permissionSystem?: {
        checkPermission(
            agent: OverlayAgent,
            action: string,
            targetPath?: string | null,
            opts?: { scopeFolders?: unknown },
        ): PermissionDecisionLike;
    } | null;
    agentManager?: {
        getAgent?: (name: string) => OverlayAgent | null | undefined;
        getActiveAgent?: () => OverlayAgent | null | undefined;
    } | null;
}

/**
 * Odczyt zaufanego znacznika-listy z args (`_invocationScopeFolders`). Wszystko,
 * co nie jest niepustą tablicą stringów, znaczy „wołający nie zawęża" (kopia reguły
 * z `DelegateTool` — te znaczniki są kontraktem runtime'u, nie polem od modelu).
 */
function readScopeFolders(raw: unknown): string[] | null {
    if (!Array.isArray(raw)) return null;
    const out = raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
    return out.length > 0 ? out : null;
}

/**
 * OBRAZ ŹRÓDŁOWY PRZEZ PEŁNĄ BRAMKĘ UPRAWNIEŃ.
 *
 * `contextExtractor` oddaje bramce `MCPClienta` WYŁĄCZNIE cel zapisu (akcja `image.generate`),
 * bo to on jest zlewem. Źródło szło dotąd tylko przez `validateVaultPath` — a ta zna
 * `sanitizePath`, pliki chronione i granicę `.pkm-assistant/`, ale NIE zna whitelisty
 * `focusFolders`, strefy No-Go ani `scope.folders` suba. Agent z whitelistą `Publiczne`
 * i No-Go `Prywatne` wołał `{path:'Prywatne/skan.png', output_path:'Publiczne/kopia.png'}`,
 * bramka widziała sam legalny cel — i plik z `Prywatne/` lądował przepisany tam, gdzie agent
 * sięga. Dlatego źródło dostaje TĘ SAMĄ, pełną bramkę (`checkPermission` + `vault.read`),
 * a nie gołego `AccessGuard`: No-Go, pliki chronione, whitelista, zakres suba i `admin_access`
 * mają być liczone w jednym miejscu.
 *
 * Tożsamość i zakres biorą się z ZAUFANYCH znaczników wstrzykiwanych przez `MCPClient`
 * (`_invocationAgentName`, `_invocationScopeFolders`) — model ich nie podrabia. Rozwiązanie
 * agenta jest DOKŁADNIE takie samo jak w `MCPClient` (nazwa, a w jej braku aktywny agent),
 * żeby obie bramki oceniały tę samą tożsamość.
 *
 * Brak bramki albo brak jakiejkolwiek tożsamości (bieg poza `MCPClient`) = ODMOWA fail-closed.
 * Cichy fallback „no to czytaj" znaczyłby, że każda nowa droga wywołania omija kontrolę.
 *
 * @returns `null` gdy wolno; gotowy komunikat odmowy gdy nie.
 */
function denySourceReason(
    args: AddTextToImageArgs,
    plugin: AddTextToImagePlugin | null | undefined,
    safeSource: string,
): string | null {
    const permissionSystem = plugin?.permissionSystem;
    const agentManager = plugin?.agentManager;
    const invocationName = typeof args?._invocationAgentName === 'string' ? args._invocationAgentName : null;
    // Nieznana nazwa nie dostaje uprawnień aktywnego agenta.
    const agent = (invocationName && agentManager?.getAgent ? agentManager.getAgent(invocationName) : agentManager?.getActiveAgent?.()) ?? null;

    if (!agent || typeof permissionSystem?.checkPermission !== 'function') {
        return t('mcp.text_overlay.source_denied', {
            path: safeSource,
            reason: t('mcp.text_overlay.no_permission_gate'),
        });
    }

    const decision = permissionSystem.checkPermission(agent, 'vault.read', safeSource, {
        scopeFolders: readScopeFolders(args?._invocationScopeFolders),
    });
    if (decision?.allowed) return null;

    return t('mcp.text_overlay.source_denied', {
        path: safeSource,
        reason: decision?.reason || t('mcp.text_overlay.no_permission_gate'),
    });
}

/** Argumenty `add_text_to_image` wg `inputSchema` (`image_path` = deprecated alias `path`). */
interface AddTextToImageArgs {
    path?: string;
    image_path?: string;
    text?: unknown;
    position?: string;
    x?: number;
    y?: number;
    fontSize?: number;
    fontFamily?: string;
    color?: string;
    shadow?: boolean;
    shadowColor?: string;
    bold?: boolean;
    italic?: boolean;
    outline?: boolean;
    outlineColor?: string;
    outlineWidth?: number;
    output_path?: string;
    [extra: string]: unknown;
}

/**
 * Ścieżka, pod którą narzędzie NAPRAWDĘ zapisze wynik.
 *
 * Domyślna wartość (`<obraz>_text.<ext>`) musi być liczona TAK SAMO w bramce i w `execute` —
 * inaczej bramka znów oceniałaby co innego niż zlew. Zwraca surowy ciąg; walidację robi wołacz.
 */
function outputPathFor(args: AddTextToImageArgs | null | undefined, sourceOverride?: string): string {
    const explicit = args?.output_path;
    if (typeof explicit === 'string' && explicit.trim()) return explicit;
    const source = sourceOverride || (args?.path || args?.image_path || '');
    if (!source) return '';
    const ext = source.split('.').pop();
    return `${source.replace(/\.[^.]+$/, '')}_text.${ext}`;
}

export function createAddTextToImageTool() {
    return {
        name: 'add_text_to_image',
        description: t('mcp.add_text_to_image.desc'),

        inputSchema: {
            type: 'object',
            properties: {
                path: {
                    type: 'string',
                    description: t('mcp.add_text_to_image.param.path')
                },
                image_path: {
                    type: 'string',
                    description: t('mcp.add_text_to_image.param.image_path')
                },
                text: {
                    type: 'string',
                    description: t('mcp.add_text_to_image.param.text')
                },
                position: {
                    type: 'string',
                    enum: ['top-left', 'top-center', 'top-right', 'center', 'bottom-left', 'bottom-center', 'bottom-right', 'custom'],
                    description: t('mcp.add_text_to_image.param.position')
                },
                x: {
                    type: 'number',
                    description: t('mcp.add_text_to_image.param.x')
                },
                y: {
                    type: 'number',
                    description: t('mcp.add_text_to_image.param.y')
                },
                fontSize: {
                    type: 'number',
                    description: t('mcp.add_text_to_image.param.fontSize')
                },
                fontFamily: {
                    type: 'string',
                    description: t('mcp.add_text_to_image.param.fontFamily')
                },
                color: {
                    type: 'string',
                    description: t('mcp.add_text_to_image.param.color')
                },
                shadow: {
                    type: 'boolean',
                    description: t('mcp.add_text_to_image.param.shadow')
                },
                shadowColor: {
                    type: 'string',
                    description: t('mcp.add_text_to_image.param.shadowColor')
                },
                bold: {
                    type: 'boolean',
                    description: t('mcp.add_text_to_image.param.bold')
                },
                italic: {
                    type: 'boolean',
                    description: t('mcp.add_text_to_image.param.italic')
                },
                outline: {
                    type: 'boolean',
                    description: t('mcp.add_text_to_image.param.outline')
                },
                outlineColor: {
                    type: 'string',
                    description: t('mcp.add_text_to_image.param.outlineColor')
                },
                outlineWidth: {
                    type: 'number',
                    description: t('mcp.add_text_to_image.param.outlineWidth')
                },
                output_path: {
                    type: 'string',
                    description: t('mcp.add_text_to_image.param.output_path')
                },
            },
            // required is `text`; path/image_path either accepted (alias resolver in MCPClient).
            required: ['text'],
        },

        // Bramka dostaje CEL ZAPISU, nie źródło. Fallback na `default`, który oddawałby
        // `args.path` (obrazek wejściowy), sprawiałby, że AccessGuard oglądałby
        // legalną ścieżkę, a `output_path` — pod który narzędzie NAPRAWDĘ pisało — nie był
        // sprawdzany przez nikogo (ani whitelista, ani No-Go, ani blokada `.pkm-assistant/`).
        contextExtractor: (args: AddTextToImageArgs) => ({
            targetPath: outputPathFor(args),
            approvalContext: { sourcePath: args?.path || args?.image_path || '' },
        }),

        execute: async (args: AddTextToImageArgs, appRef: ImageOverlayApp, plugin: AddTextToImagePlugin | null | undefined) => {
            try {
                // Prefer canonical `path`, fallback to legacy `image_path` (alias resolver
                // w MCPClient już to robi, ale duplikujemy dla robustness gdy tool jest wywoływany direct).
                const imagePathArg = args.path || args.image_path;
                const {
                    text,
                    position = 'bottom-left',
                    x, y,
                    fontSize = 32,
                    fontFamily = 'Arial',
                    color = '#ffffff',
                    shadow = true,
                    shadowColor = 'rgba(0,0,0,0.7)',
                    bold = false,
                    italic = false,
                    outline = false,
                    outlineColor = '#000000',
                    outlineWidth = 2,
                    // `output_path` czyta `outputPathFor` (wspólne z `contextExtractor`).
                } = args;

                if (!imagePathArg || typeof imagePathArg !== 'string') {
                    throw new Error(t('mcp.text_overlay.image_required'));
                }
                if (!text || typeof text !== 'string') {
                    throw new Error(t('mcp.text_overlay.text_required'));
                }

                // OBIE ścieżki przez centralną walidację (`validateVaultPath`),
                // a nie przez lokalną parę `sanitizePath` + `isProtectedPath`. Ta para nie znała
                // blokady `.pkm-assistant/` (pamięć innych agentów, indeks semantyczny), a cel
                // zapisu nie przechodził przez nic. Walidacja CELU idzie PRZED odczytem i renderem —
                // odmowa ma być natychmiastowa, nie po przerobieniu obrazka.
                const sourceCheck = validateVaultPath(imagePathArg);
                if (!sourceCheck.ok) {
                    throw new Error(t('mcp.text_overlay.invalid_path', { path: imagePathArg }));
                }
                const safePath = sourceCheck.safePath;

                const wantedOut = outputPathFor(args, safePath);
                const adminAccess = invocationHasAdminAccess(args, plugin);
                const outCheck = validateVaultPath(wantedOut);
                if (!outCheck.ok || !isAllowedWritePath(wantedOut, adminAccess)) {
                    throw new Error(t('mcp.text_overlay.invalid_output_path', { path: wantedOut }));
                }
                let savePath = outCheck.safePath;

                // Obraz ŹRÓDŁOWY przez PEŁNĄ bramkę uprawnień —
                // No-Go, pliki chronione, whitelista `focusFolders`, zakres suba, `admin_access`.
                // Idzie PRZED sprawdzeniem istnienia pliku i przed odczytem: odmowa nie ma
                // prawa zdradzić nawet tego, czy plik istnieje. Szczegóły: `denySourceReason`.
                const sourceDenial = denySourceReason(args, plugin, safePath);
                if (sourceDenial) {
                    throw new Error(sourceDenial);
                }

                const dot = savePath.lastIndexOf('.');
                const split = dot > savePath.lastIndexOf('/') ? dot : savePath.length;
                const base = savePath.slice(0, split), ext = savePath.slice(split);
                let suffix = 2;
                while (appRef.vault.getAbstractFileByPath(savePath) || await appRef.vault.adapter.exists(savePath)) {
                    savePath = `${base}-${suffix++}${ext}`;
                }
                if (savePath !== outCheck.safePath) {
                    const agent = typeof args._invocationAgentName === 'string'
                        ? plugin?.agentManager?.getAgent?.(args._invocationAgentName) : plugin?.agentManager?.getActiveAgent?.();
                    if (!agent || !plugin?.permissionSystem?.checkPermission(agent, 'image.generate', savePath,
                        { scopeFolders: readScopeFolders(args._invocationScopeFolders) }).allowed) {
                        throw new Error(t('mcp.text_overlay.invalid_output_path', { path: savePath }));
                    }
                }

                // Sprawdź czy plik istnieje — Vault API, nie adapter (to zwykły obraz w vaulcie)
                const file = appRef.vault.getAbstractFileByPath(safePath);
                if (!file) {
                    throw new Error(t('mcp.text_overlay.image_not_found', { path: safePath }));
                }

                const textStyle: TextOverlayStyle = {
                    text,
                    position,
                    x: x ?? null,
                    y: y ?? null,
                    fontSize,
                    fontFamily,
                    color,
                    shadow,
                    shadowColor,
                    bold,
                    italic,
                    outline,
                    outlineColor,
                    outlineWidth,
                };

                // Renderuj i zapisz (ścieżka wyjściowa policzona i zwalidowana wyżej)
                log.info('TextOverlay', `Auto-render: "${text.slice(0, 40)}..." na ${safePath}`);

                // API-first: vault.readBinary/createBinary; adapter fallback dla ukrytych ścieżek.
                const imageData = await readBinary(appRef, safePath);
                const resultBuffer = await renderTextOverlay(imageData, textStyle);

                // writeBinary sam zapewnia folder docelowy (vault.createFolder / adapter.mkdir).
                await writeBinary(appRef, savePath, resultBuffer, true);

                log.info('TextOverlay', `Zapisano: ${savePath}`);

                return {
                    success: true,
                    path: savePath,
                    message: t('mcp.text_overlay.saved', { path: savePath }),
                };
            } catch (e) {
                log.error('TextOverlay', 'Błąd:', e);
                return {
                    success: false,
                    error: t('mcp.text_overlay.error', { error: (e as Error).message }),
                };
            }
        },
    };
}

// `renderTextOverlay` żyje w `text_overlay_helper.js` i importuje ją ten plik, wyżej —
// nie jest re-eksportowana z barrela, bo poza tym plikiem nikt jej nie woła.
