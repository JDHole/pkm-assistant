/** Bounded literal text search for explicitly scoped vault files. */
import { validateVaultFolder, validateVaultPath } from './vault_path_validator.js';
import { isHiddenVaultPath } from './vault_adapter_io.js';
import type { BuiltinToolExecutionContext } from './ToolRegistry.js';
import { log } from '../../core/utils/Logger.js';
import { tm } from '../../core/i18n/index.js';
import { emptySearchNote, retryStem, stemRetryNote } from './searchHints.js';

type Where = { path?: unknown; folder?: unknown; glob?: unknown };
type Adapter = {
  list?: (path: string) => Promise<{ files?: string[]; folders?: string[] } | null>;
  read?: (path: string) => Promise<string>;
  stat?: (path: string) => Promise<{ size?: number } | null>;
  exists?: (path: string) => Promise<boolean>;
};
type Vault = { adapter?: Adapter; getAbstractFileByPath?: (path: string) => unknown };
type SearchResult = { path: string; offset: number; line: number; column: number; excerpt: string };
type Scan = { candidates: number; inspected: number; read: number; skipped_too_large: number; read_errors: number; truncated: boolean; reasons: string[] };
const MAX_ENTRIES = 2000, MAX_DEPTH = 8, MAX_READS = 200, MAX_FILE = 256 * 1024, MAX_TOTAL = 2_000_000, MAX_RESULTS = 20;
const CODE_EXT = /\.(?:js|json|md)$/i;
const err = (code: string) => ({ success: false, code, isError: true });
const pathError = (raw: unknown) => typeof raw !== 'string' || /[\0]/.test(raw) || /^[\\/]/.test(raw) || /^[A-Za-z]:/.test(raw) || raw.split(/[\\/]/).some(s => s === '..' || s.startsWith('.'));
function validGlob(glob: string): boolean {
  if (!glob || glob.length > 120 || glob.startsWith('/') || /^[A-Za-z]:/.test(glob) || glob.split('/').some(s => !s || s === '..' || s.startsWith('.'))) return false;
  return !/[\\\0]/.test(glob) && glob.split('/').every(segment => !segment.includes('**') || segment === '**');
}
function segmentMatches(pattern: string, text: string): boolean {
  const p = pattern.toLowerCase(), s = text.toLowerCase();
  let i = 0, j = 0, star = -1, retry = 0;
  while (j < s.length) {
    if (i < p.length && p[i] !== '*' && p[i] === s[j]) { i++; j++; }
    else if (i < p.length && p[i] === '*') { star = i++; retry = j; }
    else if (star >= 0) { i = star + 1; j = ++retry; }
    else return false;
  }
  while (p[i] === '*') i++;
  return i === p.length;
}
function globMatches(glob: string, relative: string): boolean {
  const patterns = glob.split('/'), segments = relative.split('/');
  const dp = Array.from({ length: patterns.length + 1 }, () => new Uint8Array(segments.length + 1));
  const firstRow = dp[0];
  if (!firstRow) return false;
  firstRow[0] = 1;
  for (let i = 0; i < patterns.length; i++) {
    const pattern = patterns[i], row = dp[i], nextRow = dp[i + 1];
    if (pattern === undefined || !row || !nextRow) return false;
    for (let j = 0; j <= segments.length; j++) {
      if (!row[j]) continue;
      if (pattern === '**') {
        nextRow[j] = 1;
        if (j < segments.length) row[j + 1] = 1;
      } else if (j < segments.length && segments[j] !== undefined && segmentMatches(pattern, segments[j])) nextRow[j + 1] = 1;
    }
  }
  return dp[patterns.length]?.[segments.length] === 1;
}
function addReason(scan: Scan, reason: string) { if (!scan.reasons.includes(reason)) scan.reasons.push(reason); scan.truncated = true; }
function ioCode(error: unknown): 'file_missing' | 'access_denied' | 'read_error' {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'file_missing';
  if (code === 'EACCES' || code === 'EPERM') return 'access_denied';
  return 'read_error';
}
function hitAt(content: string, index: number) {
  let line = 1, column = 0;
  for (let i = 0; i < index; i++) { if (content.charCodeAt(i) === 10) { line++; column = 0; } else column++; }
  const start = Math.max(0, index - 60), end = Math.min(content.length, start + 160);
  return { line, column, excerpt: content.slice(start, end) };
}
function safeResult(result: unknown, context?: BuiltinToolExecutionContext) {
  const cap = Math.min(context?.effectiveResultBudgetChars ?? 12000, 12000);
  const serial = (value: unknown) => context?.serializeFinalResult(value) ?? JSON.stringify(value);
  if (cap < 58) return 'B';
  if (serial(result).length <= cap) return result;
  return err('budget_too_small');
}
/** Znajduje rzeczywistą wielkość liter folderu (`projekty` -> `Projekty`) krok po kroku przez adapter. */
async function resolveFolderCase(adapter: Adapter, folder: string): Promise<string | null> {
  const segments = folder.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  let current = '';
  for (const segment of segments) {
    let listed: { folders?: string[] } | null = null;
    try { listed = await adapter.list?.(current) ?? null; } catch { return null; }
    const match = (listed?.folders ?? [])
      .map(entry => entry.split('/').filter(Boolean).pop() ?? '')
      .find(name => name.toLowerCase() === segment.toLowerCase());
    if (!match) return null;
    current = current ? `${current}/${match}` : match;
  }
  return current || null;
}

export async function runTextSearch(args: { query?: unknown; where?: unknown; limit?: unknown }, vaultLike: unknown, context?: BuiltinToolExecutionContext) {
  if (typeof args.query !== 'string' || args.query.length < 1 || args.query.length > 256) return safeResult(err('invalid_args'), context);
  if (!args.where || typeof args.where !== 'object' || Array.isArray(args.where)) return safeResult(err('invalid_args'), context);
  const where = args.where as Where, exact = typeof where.path === 'string', folderMode = typeof where.folder === 'string' && typeof where.glob === 'string';
  const allowedWhereKeys = exact ? new Set(['path']) : new Set(['folder', 'glob']);
  if (Object.keys(where).some(key => !allowedWhereKeys.has(key)) || exact === folderMode || (exact && ('folder' in where || 'glob' in where)) || (folderMode && 'path' in where)) return safeResult(err('invalid_args'), context);
  const vault = vaultLike as Vault | null;
  const adapter = vault?.adapter;
  if (!adapter?.read) return safeResult(err('read_error'), context);
  const scan: Scan = { candidates: 0, inspected: 0, read: 0, skipped_too_large: 0, read_errors: 0, truncated: false, reasons: [] };
  const results: SearchResult[] = [];
  const maxHits = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.min(MAX_RESULTS, Math.max(1, Math.floor(args.limit))) : MAX_RESULTS;
  let totalChars = 0;
  const cap = Math.min(context?.effectiveResultBudgetChars ?? 12000, 12000);
  if (cap < 58) return 'B';
  const contextValid = !!context && typeof context.authorizeFileRead === 'function';
  const auth = (path: string) => contextValid ? context.authorizeFileRead(path) : { allowed: false };
  // Pliki i foldery niewidoczne dla wołającego nie wchodzą do żadnej liczby ani powodu w wyniku
  // (zdradzałyby swoje istnienie). Zostaje tylko ich licznik w logu.
  let hidden = 0;
  const fileVisible = (path: string) => {
    const valid = validateVaultPath(path, { adminAccess: false, allowSkillsRead: false });
    return valid.ok && valid.safePath === path && !isHiddenVaultPath(path) && auth(path).allowed;
  };
  const folderVisible = (path: string) => {
    const valid = validateVaultFolder(path, { adminAccess: false, allowSkillsRead: false });
    return valid.ok && valid.safePath === path && !isHiddenVaultPath(path) && auth(path).allowed;
  };
  const mayEnter = (path: string) => context?.mayContainReadable?.(path) ?? true;
  const base = { success: true, query: args.query, scope: 'vault', mode_used: 'text' } as const;
  const stem = retryStem(args.query);
  const queryRe = new RegExp(args.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const stemRe = stem ? new RegExp(stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu') : null;
  const stemResults: SearchResult[] = [];
  let stemMore = false;
  let retriedStem: string | undefined;
  const valueWith = (hits: SearchResult[], status: 'complete' | 'partial' | 'aborted') => ({ ...base, status, results: hits, total: hits.length, scan });
  const value = (status: 'complete' | 'partial' | 'aborted') => valueWith(results, status);
  const fitsHits = (hits: SearchResult[], status: 'complete' | 'partial' | 'aborted') =>
    (context?.serializeFinalResult(valueWith(hits, status)) ?? JSON.stringify(valueWith(hits, status))).length <= cap;
  const fits = (status: 'complete' | 'partial' | 'aborted') => fitsHits(results, status);
  const finish = (status: 'complete' | 'partial' | 'aborted') => {
    if (hidden) log.debug('TextSearch', `hidden entries skipped: ${hidden}`);
    let finalStatus = status;
    if (!fits(finalStatus)) {
      if (status !== 'aborted') finalStatus = 'partial';
      addReason(scan, 'result_budget');
      while (results.length && !fits(finalStatus)) results.pop();
    }
    if (finalStatus === 'complete' && results.length === 0 && !context?.shouldAbort()
        && stem && stemResults.length > 0) {
      let reason: 'result_limit' | 'result_budget' | null = null;
      for (const hit of stemResults) {
        if (results.length >= maxHits) { reason = 'result_limit'; break; }
        results.push(hit);
        if (!fits('partial')) { results.pop(); reason = 'result_budget'; break; }
      }
      if (results.length > 0) {
        retriedStem = stem;
        if (!reason && stemMore && results.length >= maxHits) reason = 'result_limit';
        if (reason) {
          addReason(scan, reason);
          finalStatus = 'partial';
        }
      }
    }
    stemResults.length = 0;
    const result = value(finalStatus);
    const filters = exact ? ['where.path'] : ['where.folder', 'where.glob'];
    const triedStem = !retriedStem && stem && !context?.shouldAbort() ? stem : undefined;
    const note = [
      retriedStem
        ? stemRetryNote(base.query, retriedStem)
        : finalStatus === 'complete' && results.length === 0
          ? emptySearchNote(base.query.trim(), undefined, {
            filters,
            ...(triedStem ? { stem: triedStem } : {}),
          })
          : undefined,
      results.length > 0 && context?.hasTool?.('write') === true
        ? tm('mcp.search.read_before_change')
        : undefined,
    ].filter(Boolean).join('\n') || undefined;
    if (note) {
      const hinted = safeResult({ ...result, note }, context);
      if (typeof hinted === 'object' && hinted !== null && 'note' in hinted) return hinted;
    }
    return safeResult(result, context);
  };
  if (typeof args.limit === 'number' && args.limit <= 0) return safeResult(err('invalid_args'), context);
  if (!fits('partial')) return safeResult(err('budget_too_small'), context);

  let candidates: Array<{ path: string; depth: number; size?: number }> = [];
  if (exact) {
    if (pathError(where.path)) return safeResult(err('invalid_args'), context);
    const valid = validateVaultPath(where.path, { adminAccess: false, allowSkillsRead: false });
    if (!valid.ok || valid.safePath !== where.path) return safeResult(err('invalid_args'), context);
    const path = valid.safePath;
    if (!CODE_EXT.test(path)) return safeResult(err('unsupported_type'), context);
    const decision = auth(path);
    if (!decision.allowed) return safeResult(err('access_denied'), context);
    let stat: { size?: number } | null | undefined;
    try { stat = await adapter.stat?.(path); } catch { stat = null; }
    if (!stat && adapter.exists) {
      try { if (!await adapter.exists(path)) return safeResult(err('file_missing'), context); }
      catch (error) { return safeResult(err(ioCode(error)), context); }
    }
    candidates.push({ path, depth: 0, size: stat?.size });
    scan.candidates = 1;
  } else {
    if (typeof where.folder !== 'string' || !where.folder || pathError(where.folder) || typeof where.glob !== 'string') return safeResult(err('invalid_args'), context);
    const folderValid = validateVaultFolder(where.folder, { adminAccess: false, allowSkillsRead: false });
    const matcher = validGlob(where.glob);
    if (!folderValid.ok || folderValid.safePath !== where.folder || !matcher) return safeResult(err('invalid_args'), context);
    let folder = folderValid.safePath.replace(/\/$/, '');
    const queue: Array<{ folder: string; depth: number }> = [{ folder, depth: 0 }];
    let enumerationStopped = false;
    let caseResolved = false;
    // Foldery niewidoczne dla wołającego, przez które trzeba przejść do dozwolonych: osobny limit,
    // żeby nie zjadały limitu kandydatów.
    let passThrough = 0;
    while (queue.length && !enumerationStopped) {
      if (context?.shouldAbort()) { scan.truncated = true; scan.reasons = ['aborted']; return finish('aborted'); }
      const current = queue.shift();
      if (!current) break;
      let listing: { files?: string[]; folders?: string[] } | null;
      try { listing = await adapter.list?.(current.folder) ?? null; } catch { listing = null; }
      // Folder z inną wielkością liter na dysku nierozróżniającym wielkości: najpierw spróbuj
      // znaleźć rzeczywistą nazwę, zamiast raportować brak folderu.
      if (!listing && current.depth === 0 && !caseResolved) {
        caseResolved = true;
        const resolved = await resolveFolderCase(adapter, folder);
        if (resolved && resolved !== folder && folderVisible(resolved)) {
          folder = resolved;
          queue.unshift({ folder: resolved, depth: 0 });
          continue;
        }
      }
      // Folder przodka spoza whitelisty przechodzimy (w środku może być dozwolony), ale o nim nie mówimy.
      const reportable = current.depth === 0 || folderVisible(current.folder);
      if (!listing) {
        if (reportable) { addReason(scan, 'read_error'); scan.read_errors++; }
        continue;
      }
      // The adapter may return a full array. Touch and sort at most the remaining
      // candidate budget, checking Stop between accesses to external entries.
      const files = listing.files || [], folders = listing.folders || [];
      const remaining = MAX_ENTRIES - scan.candidates;
      const entries: Array<{ path: string; isFolder: boolean; visible: boolean }> = [];
      let nextFile = 0, nextFolder = 0;
      for (; nextFile < files.length && entries.length < remaining; nextFile++) {
        if (context?.shouldAbort()) { scan.truncated = true; scan.reasons = ['aborted']; return finish('aborted'); }
        const path = files[nextFile] ?? '';
        if (fileVisible(path)) entries.push({ path, isFolder: false, visible: true });
        else hidden++;
      }
      let counted = entries.length;
      for (; nextFolder < folders.length; nextFolder++) {
        if (context?.shouldAbort()) { scan.truncated = true; scan.reasons = ['aborted']; return finish('aborted'); }
        const path = folders[nextFolder] ?? '';
        const validFolder = validateVaultFolder(path, { adminAccess: false, allowSkillsRead: false });
        if (!validFolder.ok || validFolder.safePath !== path || !path.startsWith(`${folder}/`) || isHiddenVaultPath(path)) { hidden++; continue; }
        const visible = auth(path).allowed;
        if (!visible) hidden++;
        if (!mayEnter(path)) continue;
        if (visible) {
          if (counted >= remaining) break;
          counted++;
        }
        entries.push({ path, isFolder: true, visible });
      }
      if (nextFile < files.length || nextFolder < folders.length) { addReason(scan, 'candidate_limit'); enumerationStopped = true; }
      entries.sort((a, b) => a.path.localeCompare(b.path));
      for (const entry of entries) {
        if (context?.shouldAbort()) { scan.truncated = true; scan.reasons = ['aborted']; return finish('aborted'); }
        const prefix = `${folder}/`;
        if (entry.isFolder) {
          if (entry.visible) scan.candidates++;
          if (current.depth >= MAX_DEPTH) { if (entry.visible) addReason(scan, 'depth_limit'); continue; }
          if (!entry.visible) {
            if (passThrough >= MAX_ENTRIES) { addReason(scan, 'folder_limit'); continue; }
            passThrough++;
          }
          queue.push({ folder: entry.path, depth: current.depth + 1 });
        } else {
          scan.candidates++;
          if (entry.path.startsWith(prefix) && !pathError(entry.path) && CODE_EXT.test(entry.path)
              && globMatches(where.glob, entry.path.slice(prefix.length))) candidates.push({ path: entry.path, depth: current.depth });
        }
      }
      if (scan.candidates >= MAX_ENTRIES && queue.some(next => folderVisible(next.folder))) { addReason(scan, 'candidate_limit'); enumerationStopped = true; }
    }
    candidates.sort((a, b) => a.path.localeCompare(b.path));
  }
  for (const candidate of candidates) {
    if (context?.shouldAbort()) { scan.truncated = true; scan.reasons = ['aborted']; return finish('aborted'); }
    // Zgodę sprawdzamy jeszcze raz: mogła zniknąć po wyliczeniu listy (i dla `where.path`).
    if (!fileVisible(candidate.path)) {
      if (exact) return safeResult(err('access_denied'), context);
      hidden++; continue;
    }
    scan.inspected++;
    if (scan.read >= MAX_READS) { addReason(scan, 'file_limit'); return finish('partial'); }
    const stat = candidate.size !== undefined ? { size: candidate.size } : await adapter.stat?.(candidate.path).catch(() => null);
    if (typeof stat?.size === 'number' && stat.size > MAX_FILE) { addReason(scan, 'oversized'); scan.skipped_too_large++; if (exact) return finish('partial'); continue; }
    const beforeRead = auth(candidate.path);
    if (!beforeRead.allowed) {
      if (exact) return safeResult(err('access_denied'), context);
      hidden++; continue;
    }
    scan.read++;
    let content: string;
    try { content = await adapter.read(candidate.path); } catch (error) {
      if (exact) return safeResult(err(ioCode(error)), context);
      addReason(scan, 'read_error'); scan.read_errors++; continue;
    }
    if (context?.shouldAbort()) { scan.truncated = true; scan.reasons = ['aborted']; return finish('aborted'); }
    totalChars += content.length;
    if (totalChars > MAX_TOTAL) { addReason(scan, 'byte_limit'); return finish('partial'); }
    const contentBytes = new TextEncoder().encode(content).length;
    if (contentBytes > MAX_FILE) { addReason(scan, 'oversized'); scan.skipped_too_large++; if (exact) return finish('partial'); continue; }
    if (!fits('partial')) { addReason(scan, 'result_budget'); return finish('partial'); }
    queryRe.lastIndex = 0;
    for (const match of content.matchAll(queryRe)) {
      if (results.length >= maxHits) { addReason(scan, 'result_limit'); return finish('partial'); }
      const index = match.index ?? 0, loc = hitAt(content, index);
      results.push({ path: candidate.path, offset: index, line: loc.line, column: loc.column, excerpt: loc.excerpt });
      if (!fits('partial')) {
        results.pop(); addReason(scan, 'result_budget'); return finish('partial');
      }
    }
    if (results.length > 0) {
      stemResults.length = 0;
    } else if (stemRe && !stemMore) {
      stemRe.lastIndex = 0;
      for (const match of content.matchAll(stemRe)) {
        if (stemResults.length >= maxHits) { stemMore = true; break; }
        const index = match.index ?? 0, loc = hitAt(content, index);
        stemResults.push({ path: candidate.path, offset: index, line: loc.line, column: loc.column, excerpt: loc.excerpt });
      }
    }
  }
  return finish(scan.truncated ? 'partial' : 'complete');
}
