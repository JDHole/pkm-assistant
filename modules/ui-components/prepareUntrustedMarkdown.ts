import { inlineCodeEnd, markdownLines } from './markdownLines.js';
import {
    attributeAddress, cssAddress, decodeEntities, ENTITY, markdownText, RAW_RESOURCE_ELEMENTS,
    remoteAddress, unsafeAttribute, URL_SCHEME,
} from './markdownResources.js';

export interface BlockedResource {
    address: string;
    alt: string;
    image: boolean;
}

export interface PreparedMarkdown {
    markdown: string;
    blocked: BlockedResource[];
}

const MARKER_NAME = 'pkm-zdalny-obraz:';
export const RESOURCE_MARKER = /⟦pkm-zdalny-obraz:(\d+)⟧/g;
const ESCAPE = /[!-/:-@[-`{-~]/;
const TAG = /<(\/?)([a-z][a-z\d-]*(?::[a-z][a-z\d-]*)?)(?=[\s/>]|$)/iy;
const TAG_ATTRIBUTE = /[^\s/"'<>=`]+/y;
const LOCAL_IMG_ATTRIBUTES = new Set(['src', 'alt', 'title', 'width', 'height', 'loading', 'decoding']);
const PAIRED_RESOURCE_ELEMENTS = new Set([
    'video', 'audio', 'picture', 'object', 'iframe', 'svg', 'applet', 'fencedframe',
    'foreignobject', 'portal', 'script', 'style', 'template', 'webview', 'animate',
    'animatemotion', 'animatetransform', 'discard', 'set', 'image', 'use', 'body',
]);
const REF_LABEL = /^\[((?:\\[^\r\n]|[^[\]\\]){1,999})\]:/;
const TITLE = /(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\((?:\\[\s\S]|[^()\\])*\))/y;
const AUTOLINK = /<(?:[a-z][a-z\d+.-]{1,31}:[^<>\s]*|[\w.!#$%&'*+/=?^`{|}~-]+@[\w.-]+)>/iy;

function escaped(markdown: string, index: number): boolean {
    return markdown[index] === '\\' && ESCAPE.test(markdown[index + 1] ?? '');
}

function skipSpace(text: string, start: number): number {
    let end = start;
    while (/\s/.test(text[end] ?? '')) end++;
    return end;
}

function bracketEnd(text: string, start: number, limit: number, nested: boolean): number | undefined {
    let depth = 1;
    for (let cursor = start + 1; cursor < limit; cursor++) {
        if (escaped(text, cursor)) cursor++;
        else if (text[cursor] === '[') {
            if (!nested) break;
            depth++;
        } else if (text[cursor] === ']') {
            if (--depth === 0) return cursor;
        } else if (nested && text[cursor] === '`') {
            const end = inlineCodeEnd(text, cursor, limit);
            if (end !== undefined) cursor = end - 1;
            else while (text[cursor + 1] === '`') cursor++;
        }
    }
    return undefined;
}

function destination(text: string, start: number, limit: number): { value: string; end: number } | undefined {
    if (text[start] === '<') {
        for (let cursor = start + 1; cursor < limit; cursor++) {
            if (escaped(text, cursor)) cursor++;
            else if (text[cursor] === '>') return { value: text.slice(start + 1, cursor), end: cursor + 1 };
            else if (/[\r\n<]/.test(text[cursor])) break;
        }
        return undefined;
    }
    URL_SCHEME.lastIndex = start;
    const scheme = URL_SCHEME.exec(text)?.[0] ?? '';
    let cursor = start + scheme.length;
    let depth = 0;
    for (; cursor < limit; cursor++) {
        const char = text[cursor];
        if (escaped(text, cursor)) cursor++;
        else if (/\s/.test(char)) break;
        else if (char === '(') depth++;
        else if (char === ')' && depth-- === 0) break;
    }
    if (depth <= 0 && cursor <= limit) return { value: text.slice(start, cursor), end: cursor };
    return undefined;
}

function inlineDestination(text: string, open: number, limit: number): { value: string; end: number } | undefined {
    const dest = destination(text, skipSpace(text, open + 1), limit);
    if (!dest) return undefined;
    let close = skipSpace(text, dest.end);
    if (close > dest.end && text[close] !== ')') {
        TITLE.lastIndex = close;
        if (!TITLE.exec(text)) return undefined;
        close = skipSpace(text, TITLE.lastIndex);
    }
    if (close < limit && text[close] === ')') return { value: dest.value, end: close + 1 };
    return undefined;
}

function referenceKey(label: string): string {
    return label.trim().replace(/\s+/gu, ' ').toLowerCase().toUpperCase();
}

function referencesFrom(lines: ReturnType<typeof markdownLines>) {
    const references = new Map<string, string>();
    const definitionLines = new Set<number>();
    let lastDefinition = -2;
    for (const [index, line] of lines.entries()) {
        if (line.code || line.raw || !line.text.startsWith('[') || (line.paragraph && lastDefinition !== index - 1)) continue;
        let definition = line.text;
        let end = index;
        // A label and its destination may continue on the following lines.
        const extend = () => {
            const next = lines[end + 1];
            if (!next || next.code || next.raw || !next.text.trim() || next.container !== line.container) return false;
            definition += '\n' + next.text;
            end++;
            return true;
        };
        let label = REF_LABEL.exec(definition);
        while (!label && !definition.includes(']') && definition.length < 1002 && extend()) label = REF_LABEL.exec(definition);
        if (!label) continue;
        if (!definition.slice(label[0].length).trim()) extend();
        const dest = destination(definition, skipSpace(definition, label[0].length), definition.length);
        if (!dest?.value) continue;
        const tail = definition.slice(dest.end).trim();
        TITLE.lastIndex = 0;
        if (tail && TITLE.exec(tail)?.[0] !== tail) continue;
        const key = referenceKey(label[1]);
        if (!references.has(key)) references.set(key, dest.value);
        for (let cursor = index; cursor <= end; cursor++) definitionLines.add(cursor);
        lastDefinition = end;
    }
    return { references, definitionLines };
}

function markdownImage(
    text: string, start: number, limit: number, references: Map<string, string>,
): { end: number; address: string; alt: string; image: true } | undefined {
    if (text[start + 2] === '[') {
        const wiki = /!\[\[([^\]\r\n]+)\]\]/y;
        wiki.lastIndex = start;
        const match = wiki.exec(text);
        if (match) {
            const [value, alt = ''] = match[1].split('|', 2);
            const address = remoteAddress(markdownText(value)) ?? remoteAddress(decodeEntities(value));
            if (address) return { end: wiki.lastIndex, address, alt: markdownText(alt), image: true };
        }
    }
    const altEnd = bracketEnd(text, start + 1, limit, true);
    if (altEnd === undefined) return undefined;
    const alt = text.slice(start + 2, altEnd);
    let end = altEnd + 1;
    const inline = text[end] === '(' ? inlineDestination(text, end, limit) : undefined;
    let value = inline?.value;
    if (inline) end = inline.end;
    else {
        const referenceEnd = text[end] === '[' ? bracketEnd(text, end, limit, false) : undefined;
        const label = referenceEnd === undefined ? alt : text.slice(end + 1, referenceEnd) || alt;
        if (label.length <= 999) value = references.get(referenceKey(label));
        if (value !== undefined && referenceEnd !== undefined) end = referenceEnd + 1;
    }
    const address = value === undefined ? undefined : remoteAddress(markdownText(value));
    if (address) return { end, address, alt: markdownText(alt), image: true };
    return undefined;
}

function markerOpenerEnd(text: string, start: number): number | undefined {
    ENTITY.lastIndex = start;
    const opener = text[start] === '⟦' ? '⟦' : ENTITY.exec(text)?.[0];
    if (!opener || decodeEntities(opener) !== '⟦') return undefined;
    const end = start + opener.length;
    let cursor = end;
    for (const char of MARKER_NAME) {
        if (escaped(text, cursor)) cursor++;
        ENTITY.lastIndex = cursor;
        const part = text[cursor] === '&' ? ENTITY.exec(text)?.[0] ?? '&' : text[cursor];
        if (!part || decodeEntities(part) !== char) return undefined;
        cursor += part.length;
    }
    return end;
}

function neutralizeMarkers(text: string): string {
    return text.replace(/⟦|&(?:lobrk;|#(?:x[\da-f]+|\d+);?)/gi,
        (opener, offset: number) => markerOpenerEnd(text, offset) ? '〔' : opener);
}

function safeHtmlText(text: string): string {
    return neutralizeMarkers(text).replaceAll('<', '&lt;');
}

function readHtmlTag(text: string, start: number) {
    TAG.lastIndex = start;
    const tag = TAG.exec(text);
    if (!tag) return undefined;
    const name = tag[2].toLowerCase();
    const attrs: [string, string][] = [];
    let complete = false;
    let wellFormed = true;
    let cursor = TAG.lastIndex;
    while (cursor < text.length) {
        cursor = skipSpace(text, cursor);
        if (text[cursor] === '/' && text[cursor + 1] === '>') cursor++;
        if (text[cursor] === '>') {
            cursor++;
            complete = true;
            break;
        }
        if (cursor === text.length || text[cursor] === '<') break;
        TAG_ATTRIBUTE.lastIndex = cursor;
        const attr = TAG_ATTRIBUTE.exec(text)?.[0];
        if (!attr) {
            wellFormed = false;
            cursor++;
            continue;
        }
        cursor = skipSpace(text, TAG_ATTRIBUTE.lastIndex);
        let value = '';
        if (text[cursor] === '=') {
            cursor = skipSpace(text, cursor + 1);
            const quote = text[cursor];
            if (quote === '"' || quote === "'") {
                const end = text.indexOf(quote, ++cursor);
                value = text.slice(cursor, end < 0 ? text.length : end);
                cursor = end < 0 ? text.length : end + 1;
            } else {
                const end = /[^\s<>]*/y;
                end.lastIndex = cursor;
                value = end.exec(text)?.[0] ?? '';
                cursor = end.lastIndex;
                if (/["'`]/.test(value)) wellFormed = false;
            }
        }
        attrs.push([attr.toLowerCase(), decodeEntities(value)]);
    }
    return { name, closing: !!tag[1], attrs, cursor, complete, wellFormed };
}

function rawHtml(text: string, start: number) {
    const tag = readHtmlTag(text, start);
    if (!tag) return undefined;
    const { name, attrs, complete, closing, wellFormed } = tag;
    let end = tag.cursor;
    const displayableImage = name === 'img' && !closing && complete && wellFormed
        && attrs.filter(([key]) => key === 'src').length === 1
        && attrs.every(([key, value]) => key === 'src' || (key !== 'style' && !unsafeAttribute(name, key, value)));
    const localImage = displayableImage && attrs.every(([key]) => LOCAL_IMG_ATTRIBUTES.has(key));

    for (const [key, value] of attrs) {
        const address = attributeAddress(name, key, value);
        if (address) {
            const image = displayableImage && key === 'src';
            const alt = image ? attrs.find(([attr]) => attr === 'alt')?.[1] ?? '' : '';
            return { end, resource: { address, alt, image }, name, closing, complete };
        }
    }
    if (!closing && complete && (name === 'style' || name === 'script')) {
        const close = name === 'style' ? /<\/style\s*>/gi : /<\/script\s*>/gi;
        close.lastIndex = end;
        const body = text.slice(end, close.exec(text)?.index ?? text.length);
        end = close.lastIndex || text.length;
        const address = name === 'style' ? cssAddress(body) : attributeAddress(name, 'srcdoc', body);
        if (address) return { end, resource: { address, alt: '', image: false } };
    }

    const unsafe = !complete || !wellFormed || (!localImage && RAW_RESOURCE_ELEMENTS.has(name)) || name.includes('-')
        || attrs.some(([key, value]) => !(localImage && key === 'src') && unsafeAttribute(name, key, value));
    // Keep scanning benign HTML as a token so quotes/backticks in attributes
    // cannot change the interpretation of the text that follows it.
    return { end, unsafe };
}

function pairedResourceEnd(text: string, start: number, limit: number, name: string, raw: boolean): number | undefined {
    const block = text.slice(0, limit);
    let depth = 1;
    for (let cursor = start; cursor < limit;) {
        if (!raw && block[cursor] === '`') {
            const end = inlineCodeEnd(block, cursor, limit);
            if (end !== undefined) { cursor = end; continue; }
        }
        if (block.startsWith('<!--', cursor)) {
            const end = block.indexOf('-->', cursor + 4);
            if (end < 0) return undefined;
            cursor = end + 3;
            continue;
        }
        if (block[cursor] !== '<') { cursor++; continue; }
        const tag = readHtmlTag(block, cursor);
        if (!tag || !tag.complete) { cursor++; continue; }
        if (tag.name === name) {
            if (tag.closing) {
                if (--depth === 0) return tag.cursor;
            } else if (!/\/\s*>$/.test(block.slice(cursor, tag.cursor))) depth++;
        }
        cursor = tag.cursor;
    }
    return undefined;
}

// Markdown removes container prefixes before interpreting inline syntax and
// raw HTML. Parse that view, but splice replacements into the original bytes.
function contentView(input: string, lines: ReturnType<typeof markdownLines>) {
    let length = 0;
    const chunks: string[] = [];
    const offsets = lines.map(line => {
        const content = input.slice(line.contentStart, line.end);
        const start = length;
        length += content.length;
        chunks.push(content);
        return { start, end: length, origin: line.contentStart };
    });
    const origin = (position: number) => {
        let low = 0;
        let high = offsets.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (offsets[middle].end <= position) low = middle + 1;
            else high = middle;
        }
        return offsets[low].origin + position - offsets[low].start;
    };
    return { text: chunks.join(''), offsets, origin };
}

/** Reapplying preparation to the structured result preserves its marker table.
 * A plain string is always treated as new, untrusted input.
 */
export function prepareUntrustedMarkdown(input: string | PreparedMarkdown): PreparedMarkdown {
    if (typeof input !== 'string') return input;
    const lines = markdownLines(input);
    const { references, definitionLines } = referencesFrom(lines);
    const { text, offsets, origin } = contentView(input, lines);
    const blocked: BlockedResource[] = [];
    const chunks: string[] = [];
    let copied = 0;
    let lineIndex = 0;
    let inlineLimitIndex = -1;
    let linkDestinationEnd = 0;
    const replace = (start: number, end: number, replacement: string) => {
        chunks.push(input.slice(copied, origin(start)), replacement);
        copied = origin(end - 1) + 1;
    };

    for (let cursor = 0; cursor < text.length;) {
        while (cursor >= offsets[lineIndex].end) lineIndex++;
        const line = lines[lineIndex];
        if (line.code) {
            cursor = offsets[lineIndex].end;
            continue;
        }
        if (cursor >= (offsets[inlineLimitIndex]?.end ?? 0)) {
            inlineLimitIndex = lineIndex;
            while (lines[inlineLimitIndex + 1]?.paragraph && !lines[inlineLimitIndex + 1].block) inlineLimitIndex++;
        }
        const limit = offsets[inlineLimitIndex].end;
        const char = text[cursor];
        if (char === '`' && !line.raw && !definitionLines.has(lineIndex) && cursor >= linkDestinationEnd) {
            const end = inlineCodeEnd(text, cursor, limit);
            if (end !== undefined) cursor = end;
            else {
                do { cursor++; } while (text[cursor] === '`');
            }
            continue;
        }
        if (!line.raw && escaped(text, cursor)) {
            cursor += 2;
            continue;
        }
        if (char === '<') {
            AUTOLINK.lastIndex = cursor;
            if (!line.raw && AUTOLINK.exec(text)) {
                const end = AUTOLINK.lastIndex;
                const original = input.slice(origin(cursor), origin(end - 1) + 1);
                const sanitized = neutralizeMarkers(original);
                if (sanitized !== original) replace(cursor, end, sanitized);
                cursor = end;
                continue;
            }
            const html = rawHtml(text, cursor);
            if (html) {
                let end = html.end;
                if (html.resource && html.name && !html.closing && html.complete
                    && PAIRED_RESOURCE_ELEMENTS.has(html.name) && !/\/\s*>$/.test(text.slice(cursor, end))) {
                    let blockLimit = inlineLimitIndex;
                    while (line.raw && lines[blockLimit + 1]?.raw && lines[blockLimit + 1].text.trim()
                        && lines[blockLimit + 1].container === line.container) blockLimit++;
                    end = pairedResourceEnd(text, end, offsets[blockLimit].end, html.name, line.raw) ?? end;
                }
                const original = input.slice(origin(cursor), origin(end - 1) + 1);
                const replacement = html.resource
                    ? `⟦${MARKER_NAME}${blocked.push(html.resource) - 1}⟧`
                    : html.unsafe ? safeHtmlText(original) : neutralizeMarkers(original);
                if (replacement !== original) replace(cursor, end, replacement);
                cursor = end;
                continue;
            }
        }
        if (char === '!' && text[cursor + 1] === '[') {
            let imageLimit = inlineLimitIndex;
            while (line.raw && lines[imageLimit + 1]?.raw && lines[imageLimit + 1].text.trim()
                && lines[imageLimit + 1].container === line.container) imageLimit++;
            const image = markdownImage(text, cursor, offsets[imageLimit].end, references);
            if (image) {
                const { end, ...resource } = image;
                replace(cursor, end, `⟦${MARKER_NAME}${blocked.push(resource) - 1}⟧`);
                cursor = end;
                continue;
            }
        }
        if (char === '[' && !line.raw && cursor >= linkDestinationEnd) {
            const labelEnd = bracketEnd(text, cursor, limit, true);
            if (labelEnd !== undefined && text[labelEnd + 1] === '(') {
                // Backticks inside a link destination/title are literal.
                const dest = inlineDestination(text, labelEnd + 1, limit);
                if (dest) linkDestinationEnd = dest.end;
            }
        }
        if (char === '⟦' || char === '&') {
            const end = markerOpenerEnd(text, cursor);
            if (end !== undefined) {
                replace(cursor, end, '〔');
                cursor = end;
                continue;
            }
        }
        cursor++;
    }
    return { markdown: chunks.length ? chunks.join('') + input.slice(copied) : input, blocked };
}
