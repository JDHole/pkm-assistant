import { tm } from '../../core/i18n/index.js';
import { CHAT_VIEW_TYPE, sanitizePath } from '../../core/index.js';
import { OBSIDIAN_APP_OPERATION_TIMEOUT_MS } from '../../config/limits.js';
export { createWorkspacePort } from './workspace.js';
export { createCapturePort } from './capture.js';
import { buildRenderResult } from './render.js';
import type { RenderObservation, SourceBlocks } from './render.js';
import { encodeCapture } from './capture.js';
import type { CapturePort } from './capture.js';
export type { CapturePort, CapturedFrame } from './capture.js';

export type LeafIdentity = { kind: 'file'; path: string } | { kind: 'none' } | { kind: 'unknown' };
export type LeafInfo = { visible: boolean | 'unknown'; active: boolean; identity: { kind: 'unknown' } } | { visible: boolean | 'unknown'; active: boolean; identity: { kind: 'file'; path: string } | { kind: 'none' }; title: string; viewType: string };
export interface WorkspacePort {
    listLeaves(): LeafInfo[];
    observeRender?(path: string, waitMs: number, signal: AbortSignal, authorize?: () => boolean): Promise<RenderObservation>;
    dispose?(): void;
    isDisposed?(): boolean;
    describeCaptureTarget?(): CaptureTarget;
    getActivePath(): string | null;
    readSource?(path: string): Promise<string>;
    fileExists(path: string): boolean;
    openPath(path: string, options: { newTab: boolean }): Promise<void>;
}
export type CaptureRect = { x: number; y: number; width: number; height: number };
export type CaptureTarget = { kind: 'none' } | { kind: 'ok'; leaf: LeafInfo; rect: CaptureRect; embeds: (string | null)[]; blocked: string[]; overlays: string[] };
export type AppAction = { action: 'state' } | { action: 'screenshot' } | { action: 'open'; path: string; newTab: boolean } | { action: 'render_check'; path: string; waitMs: number };
export type AppErrorCode = 'invalid_args' | 'not_found' | 'access_denied' | 'sub_agent_denied' | 'aborted' | 'unavailable' | 'timeout' | 'busy' | 'capture_unavailable' | 'restricted_content_visible' | 'too_large' | 'no_capturable_view' | 'overlay_visible' | 'screenshot_disabled' | 'render_check_disabled';
export type AppResult = { ok: false; success: false; error: { code: AppErrorCode; message: string } } | { ok: true; success: true; verified: boolean; effect: 'changed' | 'unchanged' | 'unknown'; data: unknown } | { ok: true; success: true; verified: true; effect: 'unchanged'; kind: 'media'; summary: string; images: { mime: 'image/jpeg'; base64: string; width: number; height: number }[] };
export function isObsidianAppEnabled(settings: { pkmAssistant?: { obsidianAppEnabled?: boolean } }): boolean {
    return settings.pkmAssistant?.obsidianAppEnabled === true;
}
export function parseAction(input: unknown): AppAction | null {
    if (!input || typeof input !== 'object') return null;
    if (!('action' in input)) return null;
    if (input.action === 'state' || input.action === 'screenshot') return { action: input.action };
    if (input.action === 'render_check') {
        if (!('path' in input) || typeof input.path !== 'string' || !input.path.trim() || !input.path.endsWith('.md')) return null;
        const waitMs = 'wait_ms' in input ? input.wait_ms : 4000;
        if (typeof waitMs !== 'number' || !Number.isInteger(waitMs) || waitMs < 1 || waitMs > 15000) return null;
        return { action: 'render_check', path: input.path, waitMs };
    }
    if (input.action !== 'open' || !('path' in input) || typeof input.path !== 'string' || !input.path.trim()) return null;
    if ('new_tab' in input && typeof input.new_tab !== 'boolean') return null;
    return { action: 'open', path: input.path, newTab: 'new_tab' in input && input.new_tab === true };
}
export interface AppContext { authorizeFileRead?: (path: string) => { allowed: boolean }; abortSignal?: AbortSignal; shouldAbort?: () => boolean; canDiscloseDetails?: () => boolean; agentKnown?: boolean }
const fail = (code: AppErrorCode): AppResult => ({ ok: false, success: false, error: { code, message: code } });
const FILELESS_VIEWS = new Set(['graph', 'search', 'file-explorer', 'bookmarks', 'tag', 'empty', 'all-properties', CHAT_VIEW_TYPE, 'pkm-agent-sidebar', 'pkm-release-notes-view']);
function authorizedPath(path: string | null, authorize?: AppContext['authorizeFileRead']): path is string {
    try { return path !== null && sanitizePath(path) === path && authorize?.(path).allowed === true; } catch { return false; }
}
export function discloseLeaf(leaf: Omit<LeafInfo, 'visible'> | LeafInfo, authorize?: AppContext['authorizeFileRead']) {
    const restricted = { restricted: true as const, active: leaf.active };
    try {
        if (leaf.identity.kind === 'unknown' || !('title' in leaf)) return restricted;
        if (leaf.identity.kind === 'file') {
            const path = leaf.identity.path;
            if (!authorizedPath(path, authorize)) return restricted;
            const filename = path.split('/').pop() ?? '';
            const title = filename.replace(/\.[^.]+$/, '');
            return { title, view_type: leaf.viewType, path, active: leaf.active };
        }
        if (!FILELESS_VIEWS.has(leaf.viewType)) return restricted;
        return { title: leaf.title, view_type: leaf.viewType, path: null, active: leaf.active };
    } catch { return restricted; }
}
export function decideCapture(target: CaptureTarget, authorize?: AppContext['authorizeFileRead']): { kind: 'ok'; rect: CaptureRect } | { kind: 'error'; code: AppErrorCode } {
    if (target.kind === 'none') return { kind: 'error', code: 'no_capturable_view' };
    const leaf = discloseLeaf(target.leaf, authorize);
    const rect = target.rect;
    if (!target.leaf.active || target.leaf.visible !== true || !('path' in leaf) || !leaf.path || !['markdown', 'pdf', 'image'].includes(leaf.view_type) || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0) return { kind: 'error', code: 'no_capturable_view' };
    if (target.overlays.length) return { kind: 'error', code: 'overlay_visible' };
    if (target.blocked.length || target.embeds.some(path => !authorizedPath(path, authorize))) return { kind: 'error', code: 'restricted_content_visible' };
    return { kind: 'ok', rect };
}
export type AppExecutorOptions = { screenshot?: 'disabled' | 'enabled'; renderCheck?: 'disabled' | 'enabled'; countSourceBlocks?: (source: string) => SourceBlocks };
export function createAppExecutor(port: WorkspacePort, timeoutMs = OBSIDIAN_APP_OPERATION_TIMEOUT_MS, capturePort: CapturePort | null = null, options: AppExecutorOptions = {}) {
    const screenshotEnabled = options.screenshot === 'enabled';
    let queue: Promise<void> = Promise.resolve();
    let suspended = false;
    let capturing = false;
    return (args: Record<string, unknown>, context?: AppContext): Promise<AppResult> => {
        if (args.action === 'render_check' && options.renderCheck !== 'enabled') return Promise.resolve(fail('render_check_disabled'));
        if ('_invocationToolNames' in args || '_invocationSubRunContext' in args || (typeof args._invocationDelegationDepth === 'number' && args._invocationDelegationDepth >= 1)) return Promise.resolve(fail('sub_agent_denied'));
        const action = parseAction(args);
        if (!action) return Promise.resolve(fail('invalid_args'));
        if (action.action === 'screenshot' && !screenshotEnabled) return Promise.resolve(fail('screenshot_disabled'));
        const aborted = () => context?.abortSignal?.aborted === true || context?.shouldAbort?.() === true;
        if (aborted()) return Promise.resolve(fail('aborted'));
        if (((action.action === 'open' || action.action === 'render_check') && suspended) || (action.action === 'screenshot' && capturing)) return Promise.resolve(fail('busy'));
        const controller = new AbortController();
        const run = async (expired: () => boolean): Promise<AppResult> => {
            if (aborted()) return fail('aborted');
            try {
                if (action.action === 'state') {
                    const tabs = port.listLeaves().map(leaf => discloseLeaf(leaf, context?.authorizeFileRead));
                    const activeTab = tabs.find(tab => tab.active);
                    const activeFile = port.getActivePath();
                    return { ok: true, success: true, verified: true, effect: 'unchanged', data: { active_path: activeTab && 'path' in activeTab ? activeTab.path : null, active_file: authorizedPath(activeFile, context?.authorizeFileRead) ? activeFile : null, tabs } };
                }
                if (action.action === 'screenshot') {
                    const decision = decideCapture(port.describeCaptureTarget?.() ?? { kind: 'none' }, context?.authorizeFileRead);
                    if (decision.kind === 'error') return fail(decision.code);
                    if (aborted()) return fail('aborted');
                    if (!capturePort) return fail('capture_unavailable');
                    capturing = true;
                    let frame: unknown;
                    try { frame = await capturePort.capture(decision.rect); } finally { capturing = false; }
                    if (expired() || aborted()) return fail(aborted() ? 'aborted' : 'timeout');
                    const image = await encodeCapture(frame);
                    if (!image) return fail('too_large');
                    return { ok: true, success: true, verified: true, effect: 'unchanged', kind: 'media', summary: `Obsidian active note screenshot ${image.width}x${image.height}`, images: [image] };
                }
                if (action.action === 'render_check' && (context?.agentKnown !== true || !authorizedPath(action.path, context?.authorizeFileRead))) return fail('access_denied');
                if (!port.fileExists(action.path)) return fail('not_found');
                const before = port.getActivePath();
                if (aborted()) return fail('aborted');
                await port.openPath(action.path, { newTab: action.action === 'open' ? action.newTab : false });
                if (action.action === 'render_check') {
                    if (expired() || aborted()) return fail(aborted() ? 'aborted' : 'timeout');
                    if (port.isDisposed?.()) return fail('unavailable');
                    if (!authorizedPath(action.path, context?.authorizeFileRead)) return fail('access_denied');
                    if (port.getActivePath() !== action.path || !port.observeRender) return fail('unavailable');
                    if (!port.readSource) return fail('unavailable');
                    const source = await port.readSource(action.path);
                    if (!authorizedPath(action.path, context?.authorizeFileRead)) return fail('access_denied');
                    if (port.isDisposed?.()) return fail('unavailable');
                    const observation = await port.observeRender(action.path, action.waitMs, controller.signal, () => !port.isDisposed?.() && authorizedPath(action.path, context?.authorizeFileRead));
                    if (expired() || aborted()) return fail(aborted() ? 'aborted' : 'timeout');
                    if (port.isDisposed?.()) return fail('unavailable');
                    if (!authorizedPath(action.path, context?.authorizeFileRead)) return fail('access_denied');
                    if (port.getActivePath() !== action.path) return fail('unavailable');
                    if (observation.verify && !observation.verify()) return fail('unavailable');
                    let detail = false;
                    try { detail = context?.canDiscloseDetails?.() === true; } catch { /* Fail closed. */ }
                    if (port.isDisposed?.()) return fail('unavailable');
                    if (!authorizedPath(action.path, context?.authorizeFileRead)) return fail('access_denied');
                    return { ok: true, success: true, verified: true, effect: before === action.path ? 'unchanged' : 'changed', data: buildRenderResult(observation, detail, options.countSourceBlocks?.(source)) };
                }
                const verified = port.getActivePath() === action.path;
                return { ok: true, success: true, verified, effect: verified ? (before === action.path ? 'unchanged' : 'changed') : 'unknown', data: { path: action.path } };
            } catch {
                if (action.action === 'render_check') return { ok: false, success: false, error: { code: 'unavailable', message: tm('mcp.obsidian_app.reading_view_unavailable') } };
                return fail(action.action === 'screenshot' ? 'capture_unavailable' : 'unavailable');
            }
        };
        const scheduled = queue.then(async () => {
            if (aborted()) return fail('aborted');
            if (((action.action === 'open' || action.action === 'render_check') && suspended) || (action.action === 'screenshot' && capturing)) return fail('busy');
            let timer: number | undefined;
            let settled = false;
            let expired = false;
            const operation = run(() => expired).finally(() => { settled = true; if (action.action === 'open' || action.action === 'render_check') suspended = false; });
            const timeout = new Promise<AppResult>(resolve => { timer = window.setTimeout(() => {
                expired = true;
                controller.abort();
                if ((action.action === 'open' || action.action === 'render_check') && !settled) suspended = true;
                resolve(fail('timeout'));
            }, action.action === 'render_check' ? timeoutMs + action.waitMs : timeoutMs); });
            try { return await Promise.race([operation, timeout]); } finally { window.clearTimeout(timer); }
        });
        queue = scheduled.then(() => undefined, () => undefined);
        const signal = context?.abortSignal;
        if (!signal) return scheduled;
        return new Promise<AppResult>(resolve => {
            const onAbort = () => { controller.abort(); resolve(fail('aborted')); };
            signal.addEventListener('abort', onAbort, { once: true });
            if (signal.aborted) onAbort();
            void scheduled.then(result => { signal.removeEventListener('abort', onAbort); resolve(result); });
        });
    };
}
