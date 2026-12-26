import { getInstructionLocale, t, tm } from './i18n/index.js';
import { fenceUntrusted } from './security/promptFence.js';

export interface ContextInboxPing {
    count: number;
    senders?: readonly string[];
}

export interface ContextBlockInput {
    /** Message timestamp (defaults to current time). */
    date?: Date;
    /** Timezone offset (`Date.getTimezoneOffset()`) of the previous message in the conversation, if known. */
    previousTimezoneOffset?: number;
    /** Path of the open note (sanitized to single line, tag-safe). */
    openNotePath?: string | null;
    /** Open note excerpt (raw or already wrapped in `<vault_content source="active_note">`). */
    activeNoteContent?: string | null;
    /** Unread mail summary (included only when `count > 0`). */
    inboxPing?: ContextInboxPing | null;
    /** Active artifact payload (raw or already wrapped in `<vault_content source="active_artifact">`). */
    activeArtifactContent?: string | null;
    /** Explicit instruction locale override (defaults to `getInstructionLocale()`). */
    locale?: 'pl' | 'en';
}

export interface ContextSnapshots {
    activeNote?: { path: string; content: string };
    activeArtifact?: string;
}

const ACTIVE_NOTE_OPEN = '<vault_content source="active_note">';
const ACTIVE_ARTIFACT_OPEN = '<vault_content source="active_artifact">';
const VAULT_CONTENT_CLOSE = '</vault_content>';

/** Single-line sanitizer for untrusted paths and sender names: strips line breaks and neutralizes tags. */
export function sanitizeContextInline(value: string | null | undefined): string {
    return (value ?? '')
        .replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, ' ')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .trim();
}

/** Neutralize `<context>` / `</context>` and `<kontekst>` / `</kontekst>` inside untrusted payloads. */
function escapeContextTags(text: string): string {
    return text
        .replace(/<\s*\/\s*(context|kontekst)\b/gi, '&lt;/$1')
        .replace(/<\s*(context|kontekst)\b/gi, '&lt;$1');
}

/** Wrap an untrusted active-note or active-artifact payload in a single `<vault_content>` fence safe inside `<context>`. */
export function fenceContextPayload(content: string | null | undefined, source: 'active_note' | 'active_artifact'): string {
    if (!content || !content.trim()) return '';
    const open = `<vault_content source="${source}">\n`;
    const close = `\n${VAULT_CONTENT_CLOSE}`;
    const inner = content.startsWith(open) && content.endsWith(close)
        ? content.slice(open.length, -close.length)
        : content;
    return fenceUntrusted(escapeContextTags(inner), source);
}

/** Format the `Now` timestamp value; timezone is appended only when it changed from the previous message. */
export function formatContextNow(date: Date = new Date(), previousTimezoneOffset?: number, locale?: 'pl' | 'en'): string {
    const loc = locale ?? getInstructionLocale();
    const pad = (n: number) => String(n).padStart(2, '0');
    const day = new Intl.DateTimeFormat(loc === 'pl' ? 'pl-PL' : 'en-US', { weekday: 'long' }).format(date);
    const base = `${day}, ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    const tzOffset = date.getTimezoneOffset();
    if (previousTimezoneOffset !== undefined && previousTimezoneOffset !== tzOffset) {
        const offset = -tzOffset;
        const zone = `UTC${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
        return `${base}, ${zone}`;
    }
    return base;
}

/** Build a frozen `<context>...</context>` (or `<kontekst>...</kontekst>`) block once at message creation. */
export function buildContextBlock(input: ContextBlockInput = {}): string {
    const loc = input.locale ?? getInstructionLocale();
    const forced = input.locale;
    const tag = forced ? t('context.tag', undefined, forced) : tm('context.tag');
    const nowValue = formatContextNow(input.date ?? new Date(), input.previousTimezoneOffset, loc);
    const lines: string[] = [
        `<${tag}>`,
        forced ? t('context.now', { value: nowValue }, forced) : tm('context.now', { value: nowValue }),
    ];

    const cleanPath = sanitizeContextInline(input.openNotePath);
    if (cleanPath) {
        lines.push(forced ? t('context.open_note', { path: cleanPath }, forced) : tm('context.open_note', { path: cleanPath }));
    }

    const fencedNote = fenceContextPayload(input.activeNoteContent, 'active_note');
    if (fencedNote) lines.push(fencedNote);

    if (input.inboxPing && input.inboxPing.count > 0) {
        const senders = (input.inboxPing.senders ?? []).map(sanitizeContextInline).filter(Boolean);
        lines.push(senders.length > 0
            ? (forced
                ? t('context.unread_mail', { count: input.inboxPing.count, senders: senders.join(', ') }, forced)
                : tm('context.unread_mail', { count: input.inboxPing.count, senders: senders.join(', ') }))
            : (forced
                ? t('context.unread_mail_nosender', { count: input.inboxPing.count }, forced)
                : tm('context.unread_mail_nosender', { count: input.inboxPing.count })));
    }

    const fencedArtifact = fenceContextPayload(input.activeArtifactContent, 'active_artifact');
    if (fencedArtifact) lines.push(fencedArtifact);

    lines.push(`</${tag}>`);
    return lines.join('\n');
}

function extractFencedSection(block: string, openMarker: string): { text: string; start: number } | null {
    const start = block.indexOf(openMarker);
    if (start < 0) return null;
    const close = block.indexOf(VAULT_CONTENT_CLOSE, start + openMarker.length);
    if (close < 0) return null;
    return { text: block.slice(start, close + VAULT_CONTENT_CLOSE.length), start };
}

function extractOpenNotePathBefore(block: string, beforeIndex: number): string {
    const prefix = block.slice(0, beforeIndex);
    for (const line of prefix.split('\n')) {
        if (line.startsWith('Open note: ')) return line.slice('Open note: '.length);
        if (line.startsWith('Otwarta notatka: ')) return line.slice('Otwarta notatka: '.length);
    }
    return '';
}

/**
 * Find the most recent active-note and active-artifact snapshots still present in the window's context blocks.
 * Works identically for live messages and messages restored from active session files.
 */
export function extractLastContextSnapshots(blocks: readonly (string | undefined)[]): ContextSnapshots {
    const snapshots: ContextSnapshots = {};
    for (let i = blocks.length - 1; i >= 0; i--) {
        const block = blocks[i];
        if (!block) continue;
        if (!snapshots.activeNote) {
            const found = extractFencedSection(block, ACTIVE_NOTE_OPEN);
            if (found) {
                snapshots.activeNote = {
                    path: extractOpenNotePathBefore(block, found.start),
                    content: found.text,
                };
            }
        }
        if (!snapshots.activeArtifact) {
            const found = extractFencedSection(block, ACTIVE_ARTIFACT_OPEN);
            if (found) snapshots.activeArtifact = found.text;
        }
        if (snapshots.activeNote && snapshots.activeArtifact) break;
    }
    return snapshots;
}
