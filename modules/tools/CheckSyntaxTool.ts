import { validateVaultPath, invocationHasAdminAccess } from './vault_path_validator.js';
import { t, tm } from '../../core/i18n/index.js';
import { createReadTool } from './ReadTool.js';
import type { ReadToolApp, ReadToolPlugin } from './ReadTool.js';
import type { ToolRegistry, BuiltinToolExecutionContext } from './ToolRegistry.js';
import { checkSyntax, syntaxByteLimit, syntaxLimitMessage } from './syntaxValidator.js';
import type { SyntaxKind } from './syntaxValidator.js';

export const CHECK_SYNTAX_ENABLED = true;

export function createCheckSyntaxTool() {
    return {
        name: 'check_syntax',
        get description() { return tm('mcp.check_syntax.desc'); },
        get inputSchema() {
            return { type: 'object', properties: {
                path: { type: 'string', description: tm('mcp.check_syntax.path') },
                kind: { type: 'string', enum: ['js', 'json'], description: tm('mcp.check_syntax.kind') },
            }, required: ['path'] };
        },
        contextExtractor: (args: { path?: unknown }) => ({ targetPath: args.path || '' }),
        execute: async (args: { path?: unknown; kind?: unknown; [key: string]: unknown }, app: ReadToolApp, plugin: ReadToolPlugin, context?: BuiltinToolExecutionContext) => {
            const kinds = new Map<string, SyntaxKind>([['js', 'js'], ['mjs', 'js'], ['cjs', 'js'], ['json', 'json']]);
            const extension = typeof args.path === 'string' ? args.path.split('.').pop()?.toLowerCase() ?? '' : '';
            if (['md', 'yaml', 'yml'].includes(extension)) return { success: false, error: t('mcp.check_syntax.unsupported') };
            const kind = args.kind === undefined ? kinds.get(extension) : typeof args.kind === 'string' && ['js', 'json'].includes(args.kind) ? args.kind as SyntaxKind : undefined;
            if (!kind) return { success: false, error: t('mcp.check_syntax.unsupported') };
            const limit = syntaxByteLimit(kind);
            const limitError = { success: false, error: syntaxLimitMessage(kind) };
            const read = createReadTool();
            const readArgs = {
                path: args.path,
                _invocationAgentName: args._invocationAgentName,
                _invocationScopeFolders: args._invocationScopeFolders,
                scope: 'vault',
            };
            const aborted = () => context?.abortSignal?.aborted || context?.shouldAbort?.();
            if (aborted()) return { success: false, error: 'Operation cancelled' };
            const failure = (value: unknown) => {
                if (value && typeof value === 'object') {
                    if ('error' in value && typeof value.error === 'string') return { success: false, error: value.error };
                    if ('code' in value && typeof value.code === 'string') return { success: false, error: `File read failed: ${value.code}` };
                }
                return { success: false, error: 'File read failed' };
            };
            const validation = validateVaultPath(args.path, { allowSkillsRead: true, adminAccess: invocationHasAdminAccess(readArgs, plugin) });
            let canStat = false;
            try { canStat = validation.ok && (!context || context.authorizeFileRead?.(validation.safePath)?.allowed === true); } catch { /* Fail closed, as read does. */ }
            const cancelled = { success: false, error: 'Operation cancelled' };
            const cancellable = async <T>(operation: Promise<T>): Promise<T | typeof cancelled> => {
                const signal = context?.abortSignal;
                if (!signal) return operation;
                if (signal.aborted) return cancelled;
                let onAbort: () => void = () => {};
                const stopped = new Promise<typeof cancelled>(resolve => { onAbort = () => resolve(cancelled); signal.addEventListener('abort', onAbort, { once: true }); });
                try { return await Promise.race([operation, stopped]); }
                finally { signal.removeEventListener('abort', onAbort); }
            };
            if (validation.ok && canStat) {
                try {
                    const adapter = app.vault.adapter as typeof app.vault.adapter & { stat?: (path: string) => Promise<{ size: number } | null> };
                    const stat = await cancellable(Promise.resolve(adapter.stat?.(validation.safePath)));
                    if (stat && 'success' in stat) return cancelled;
                    if (stat && stat.size > limit) return limitError;
                } catch { /* Metadata is optional; retain the read-time limit. */ }
            }
            if (aborted()) return cancelled;
            const readPage = (pageArgs: typeof readArgs & { offset?: number; source_version?: string }) =>
                cancellable(read.execute(pageArgs, app, plugin, context));
            const first = await readPage(readArgs);
            if (!first || typeof first !== 'object' || !('success' in first) || first.success !== true || !('content' in first) || typeof first.content !== 'string') return failure(first);
            let result: Record<string, unknown> = first;
            let content = first.content;
            if ('source_length' in first && typeof first.source_length === 'number' && first.source_length > limit) return limitError;
            let bytes = new TextEncoder().encode(content).length;
            if (bytes > limit) return limitError;
            let previousOffset = 0;
            while ('next_offset' in result && typeof result.next_offset === 'number' && 'source_version' in result && typeof result.source_version === 'string') {
                if (aborted()) return { success: false, error: 'Operation cancelled' };
                if (result.next_offset <= previousOffset) return { success: false, error: 'Read offset did not advance' };
                previousOffset = result.next_offset;
                const next = await readPage({ ...readArgs, offset: result.next_offset, source_version: result.source_version });
                if (!next || typeof next !== 'object' || !('success' in next) || next.success !== true || !('content' in next) || typeof next.content !== 'string') return failure(next);
                bytes += new TextEncoder().encode(next.content).length;
                if (bytes > limit) return limitError;
                content += next.content;
                result = next;
            }
            if (aborted()) return { success: false, error: 'Operation cancelled' };
            try { return { success: true, ...checkSyntax(content, kind, { shouldAbort: () => !!aborted() }) }; }
            catch (error) { if (aborted()) return cancelled; throw error; }
        },
    };
}

export function registerCheckSyntaxTool(registry: ToolRegistry, enabled: boolean = CHECK_SYNTAX_ENABLED): void {
    if (enabled) registry.registerTool(createCheckSyntaxTool());
}
