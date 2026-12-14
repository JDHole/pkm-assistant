interface MarkdownLine {
    start: number;
    end: number;
    contentStart: number;
    text: string;
    code: boolean;
    raw: boolean;
    paragraph: boolean;
    block: boolean;
    container: string;
}

const HTML_BLOCK_TAGS = /^(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[\s/>]|$)/i;
const BLOCK_MARKER = /^(?:#{1,6}(?:\s|$)|(?:[-*_][ \t]*){3,}$|(?:=+|-+)[ \t]*$)/;
const LIST_MARKER = /^( {0,3})(?:[-*+]|\d{1,9}[.)])([ \t]+)(?=\S)/;
const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const QUOTE = /^ {0,3}>[ \t]?/;
const COMPLETE_TAG = /^<\/?[a-z][a-z\d-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>[ \t]*$/i;

function indentation(text: string): number {
    let columns = 0;
    for (const char of text) {
        if (char === ' ') columns++;
        else if (char === '\t') columns += 4 - columns % 4;
        else break;
    }
    return columns;
}

function deindent(text: string, columns: number): string {
    let offset = 0;
    for (let count = 0; count < columns; offset++) {
        count += text[offset] === '\t' ? 4 - count % 4 : 1;
    }
    return text.slice(offset);
}

function containerContent(text: string, quotes: string, indent: number): string | undefined {
    for (let depth = 0; depth < quotes.length; depth++) {
        const quote = QUOTE.exec(text);
        if (!quote) return undefined;
        text = text.slice(quote[0].length);
    }
    if (!text.trim()) return text;
    if (indentation(text) >= indent) return deindent(text, indent);
    return undefined;
}

// HTML blocks can contain literal backticks. Treat them as raw until the
// CommonMark terminator, so backticks cannot hide an HTML tag from the filter.
function rawBlock(text: string, paragraph: boolean): RegExp | 'blank' | undefined {
    const rawComment = [
        ['<!--', /-->/], ['<?', /\?>/], ['<![CDATA[', /\]\]>/],
    ] as const;
    for (const [prefix, close] of rawComment) if (text.startsWith(prefix)) return close;
    if (/^<![A-Z]/.test(text)) return />/;
    const special = /^<(script|pre|style|textarea)(?=[\s>/]|$)/i.exec(text);
    if (special) return new RegExp(`</${special[1]}[ \t]*>`, 'i');
    const tag = /^<\/?([a-z][a-z\d-]*)(?=[\s/>]|$)/i.exec(text);
    if (tag && (HTML_BLOCK_TAGS.test(tag[1]) || (!paragraph && COMPLETE_TAG.test(text)))) return 'blank';
    return undefined;
}

export function markdownLines(markdown: string): MarkdownLine[] {
    const lines: MarkdownLine[] = [];
    let paragraph = false;
    let quotes = '';
    let listIndent = 0;
    let raw: { close: RegExp | 'blank'; quotes: string; indent: number } | undefined;
    let fence: { quotes: string; indent: number; delimiter: string } | undefined;

    for (const line of markdown.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
        if (!line[0]) break;
        const start = line.index;
        const end = start + line[0].length;
        const original = line[0].replace(/[\r\n]+$/, '');
        let text = original;
        const quote = /^(?: {0,3}>[ \t]?)+/.exec(text)?.[0] ?? '';
        const depth = quote.replace(/[^>]/g, '');
        const fencedLine = fence && containerContent(text, fence.quotes, fence.indent);
        if (fence && fencedLine !== undefined) {
            const body = fencedLine.replace(/^ {0,3}/, '').trimEnd();
            if (body.startsWith(fence.delimiter) && !body.replaceAll(fence.delimiter[0], '')) fence = undefined;
            lines.push({ start, end, contentStart: start, text, code: true, raw: false, paragraph: false, block: true, container: '' });
            continue;
        }
        fence = undefined;

        const rawLine = raw && containerContent(text, raw.quotes, raw.indent);
        if (raw && rawLine !== undefined && (rawLine.trim() || raw.close !== 'blank')) {
            lines.push({
                start, end, contentStart: start + original.length - rawLine.length, text: rawLine,
                code: false, raw: true, paragraph: false, block: true, container: `${raw.quotes}:${raw.indent}`,
            });
            if (raw.close instanceof RegExp && raw.close.test(rawLine)) raw = undefined;
            continue;
        }
        raw = undefined;

        if (depth !== quotes) {
            if (depth.length > quotes.length) paragraph = false;
            quotes = depth;
            listIndent = 0;
        }
        text = text.slice(quote.length);
        const indent = indentation(text);
        const blank = !text.trim();
        if (!blank && indent < listIndent) listIndent = 0;
        let content = deindent(text, listIndent);
        const list = LIST_MARKER.exec(content);
        if (list && !BLOCK_MARKER.test(content.trim())) {
            const offset = list[2].length > 4 ? list[0].length - list[2].length + 1 : list[0].length;
            listIndent += offset;
            content = content.slice(offset);
            paragraph = false;
        }

        const indented: boolean = !paragraph && indentation(content) >= 4;
        const opening: RegExpExecArray | null = indented ? null : FENCE.exec(content);
        if (opening && !(opening[2][0] === '`' && opening[3].includes('`'))) {
            fence = { quotes, indent: listIndent, delimiter: opening[2] };
        }
        const code: boolean = !!fence || indented;
        const textWithoutIndent = content.replace(/^ {0,3}/, '');
        const termination: ReturnType<typeof rawBlock> = !code && !blank ? rawBlock(textWithoutIndent, paragraph) : undefined;
        if (termination && (termination === 'blank' || !termination.test(textWithoutIndent))) {
            raw = { close: termination, quotes, indent: listIndent };
        }
        const block: boolean = code || !!termination || blank || BLOCK_MARKER.test(textWithoutIndent);
        lines.push({
            start, end, contentStart: code ? start : start + original.length - content.length,
            code, raw: !!termination, text: textWithoutIndent, paragraph, block,
            container: `${quotes}:${listIndent}`,
        });
        paragraph = !block;
    }
    return lines;
}

export function inlineCodeEnd(markdown: string, start: number, limit: number): number | undefined {
    let end = start;
    while (markdown[end] === '`') end++;
    const width = end - start;
    for (let cursor = markdown.indexOf('`', end); cursor !== -1 && cursor < limit;) {
        let close = cursor + 1;
        while (markdown[close] === '`') close++;
        if (close - cursor === width) return close;
        cursor = markdown.indexOf('`', close);
    }
    return undefined;
}
