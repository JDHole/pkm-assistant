// Character references that can change URL or HTML syntax, whitespace or the
// placeholder delimiter. Numeric references also cover Unicode text.
const ENTITIES = new Map(Object.entries({
    amp: '&', AMP: '&', lt: '<', LT: '<', gt: '>', GT: '>', quot: '"', QUOT: '"', apos: "'",
    colon: ':', sol: '/', bsol: '\\', period: '.', plus: '+', Tab: '\t', NewLine: '\n',
    nbsp: '\u00a0', NonBreakingSpace: '\u00a0', ensp: '\u2002', emsp: '\u2003', emsp13: '\u2004',
    emsp14: '\u2005', numsp: '\u2007', puncsp: '\u2008', ThinSpace: '\u2009', thinsp: '\u2009',
    hairsp: '\u200a', VeryThinSpace: '\u200a', MediumSpace: '\u205f', ThickSpace: '\u205f\u200a',
    NoBreak: '\u2060', NegativeThinSpace: '\u200b', NegativeMediumSpace: '\u200b',
    NegativeThickSpace: '\u200b', NegativeVeryThinSpace: '\u200b', ZeroWidthSpace: '\u200b',
    zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f',
    commat: '@', num: '#', quest: '?', percnt: '%', equals: '=', semi: ';', lowbar: '_',
    lpar: '(', rpar: ')', comma: ',', vert: '|', VerticalLine: '|', lobrk: '⟦', robrk: '⟧',
}));
export const ENTITY = /&(?:#(?:x[0-9a-f]+|[0-9]+);?|[a-z][a-z\d]*;)/iy;
const ENTITY_QUOTES = /&(?:#(?:x[0-9a-f]+|[0-9]+);?|(?:amp|lt|gt|quot)(?:;|(?![a-z\d=]))|[a-z][a-z\d]*;)/gi;

export function decodeEntities(text: string): string {
    return text.replace(ENTITY_QUOTES, entity => {
        const key = entity.slice(1).replace(/;$/, '');
        if (!key.startsWith('#')) return ENTITIES.get(key) ?? entity;
        const hex = key[1]?.toLowerCase() === 'x';
        const point = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
        return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
            ? String.fromCodePoint(point) : '\ufffd';
    });
}

export const ESCAPED_PUNCTUATION = /\\([!-/:-@[-`{-~])/g;
export function markdownText(text: string): string {
    return decodeEntities(text.replace(ESCAPED_PUNCTUATION, '$1'));
}

const LOCAL_SCHEME = /^(?:app|capacitor|data|blob):$/i;
export const URL_SCHEME = /[a-z](?:[a-z\d+.-]|[\s\p{Cc}\p{Cf}])*:/iyu;
export function remoteAddress(decoded: string): string | undefined {
    const address = decoded.replace(/^[\s\p{Cc}\p{Cf}]+|[\s\p{Cc}\p{Cf}]+$/gu, '');
    const slashes = address.replace(/^[\\/][\s\p{Cc}\p{Cf}]*[\\/]/u, '//');
    if (slashes.startsWith('//')) return `https:${slashes.replaceAll('\\', '/').replace(/\p{Cc}/gu, '')}`;
    URL_SCHEME.lastIndex = 0;
    const scheme = URL_SCHEME.exec(address)?.[0];
    if (!scheme) return undefined;
    const normalized = scheme.replace(/[\s\p{Cc}\p{Cf}]/gu, '');
    if (LOCAL_SCHEME.test(normalized)) return undefined;
    return normalized + address.slice(scheme.length).replace(/\p{Cc}/gu, '');
}

export const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
export const URL_ATTRIBUTES = new Set([
    'archive', 'background', 'classid', 'codebase', 'data', 'dynsrc', 'href', 'lowsrc',
    'manifest', 'poster', 'src', 'xlink:href',
]);
export const SVG_PAINT_ATTRIBUTES = new Set([
    'clip-path', 'cursor', 'fill', 'filter', 'marker', 'marker-end', 'marker-mid', 'marker-start',
    'mask', 'stroke',
]);
export const DOCUMENT_ELEMENTS = new Set([
    'applet', 'base', 'embed', 'fencedframe', 'foreignobject', 'frame', 'iframe', 'link',
    'meta', 'object', 'portal', 'script', 'template', 'webview',
    'animate', 'animatemotion', 'animatetransform', 'discard', 'set',
]);
export const RAW_RESOURCE_ELEMENTS = new Set([
    ...DOCUMENT_ELEMENTS, 'img', 'picture', 'source', 'video', 'audio', 'track', 'style',
    'svg', 'image', 'use', 'input', 'body',
]);
const EXTRA_ATTRIBUTES = new Set(['attributionsrc', 'is', 'ping', 'srcdoc', 'xml:base']);
export const SIMPLE_STYLE = /^[\w\s#.:;,%+-]*$/;
export const CSS_RESOURCE = /[\\@]|\b(?:url|image|image-set|var|attr)\s*\(/i;
export const SVG_FRAGMENT_PAINT = /^url\(\s*(['"]?)#[\w:.-]+\1\s*\)$/i;

export function unsafeAttribute(tag: string, name: string, value: string): boolean {
    if (name === 'href' && tag === 'a') return /^(?:javascript|vbscript|data):/i.test(value.replace(/[\s\p{Cc}\p{Cf}]/gu, ''));
    if (name === 'style') return !SIMPLE_STYLE.test(value);
    if (SVG_PAINT_ATTRIBUTES.has(name) && /[\\(]/.test(value)) return !SVG_FRAGMENT_PAINT.test(value);
    return URL_ATTRIBUTES.has(name) || name === 'srcset' || name === 'imagesrcset'
        || EXTRA_ATTRIBUTES.has(name) || name.startsWith('on');
}

// Commas inside a URL token can belong to a data URL. A trailing comma
// or a comma after an image descriptor starts the next candidate.
function* candidates(srcset: string): Generator<string> {
    const tokens = /[^\t\n\f\r ,][^\t\n\f\r ]*/g;
    for (let match = tokens.exec(srcset); match; match = tokens.exec(srcset)) {
        const url = match[0];
        yield url.replace(/,+$/, '');
        if (url.endsWith(',')) continue;
        const descriptor = /(?:\([^)]*\)|[^,(])*(?:,|$)/y;
        descriptor.lastIndex = tokens.lastIndex;
        tokens.lastIndex = descriptor.exec(srcset) ? descriptor.lastIndex : srcset.length;
    }
}

export function cssAddress(css: string): string | undefined {
    for (const match of css.matchAll(/url\s*\(\s*["']?([^)"']+)|@import\s+["']([^"']+)/gi)) {
        const address = remoteAddress(match[1] ?? match[2]);
        if (address) return address;
    }
    return undefined;
}

export function attributeAddress(tag: string, name: string, value: string): string | undefined {
    if (name === 'href' && tag === 'a') return undefined;
    if (URL_ATTRIBUTES.has(name)) return remoteAddress(value);
    if (name === 'style' || SVG_PAINT_ATTRIBUTES.has(name)) return cssAddress(value);
    if (name === 'srcset' || name === 'imagesrcset') {
        for (const url of candidates(value)) {
            const address = remoteAddress(url);
            if (address) return address;
        }
    }
    if (name === 'srcdoc' || name === 'attributionsrc' || (tag === 'meta' && name === 'content')) {
        const address = /(?:[a-z][a-z\d+.-]*:|\/\/)[^\s"'<>]+/i.exec(value)?.[0];
        if (address) return remoteAddress(address);
    }
    return undefined;
}
