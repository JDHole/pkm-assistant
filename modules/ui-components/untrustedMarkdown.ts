import { MarkdownRenderer, TFile } from 'obsidian';
import type { App, Component } from 'obsidian';
import { docOf, log, t } from '../../core/index.js';
import {
    attributeAddress, cssAddress, CSS_RESOURCE, DOCUMENT_ELEMENTS, SIMPLE_STYLE, SVG_FRAGMENT_PAINT,
    SVG_NAMESPACE, SVG_PAINT_ATTRIBUTES, unsafeAttribute,
} from './markdownResources.js';
import { parseInternalLinkTarget } from './noteLink.js';
import { prepareUntrustedMarkdown, RESOURCE_MARKER } from './prepareUntrustedMarkdown.js';
import type { BlockedResource, PreparedMarkdown } from './prepareUntrustedMarkdown.js';

interface RenderRequest {
    app: App;
    markdown: string;
    sourcePath: string;
    owner: Component;
}

interface MessageFrame {
    pending?: RenderRequest;
    rendering?: Promise<void>;
    slots: Map<string, HTMLElement>;
    approved: Map<string, HTMLElement>;
}

// Each message owns its DOM target. Reopening a conversation makes new targets.
const frames = new WeakMap<HTMLElement, MessageFrame>();
const CODE_ELEMENTS = new Set(['code', 'pre', 'kbd', 'samp', 'textarea']);
const CURRENT_BLOCK = 'pkm-untrusted-markdown__current';
const RENDERING = 'pkm-untrusted-markdown--rendering';

function makeSlot(parent: Element, resource: BlockedResource, show?: (slot: HTMLElement, address: string) => void): HTMLElement {
    const slot = parent.createSpan({ cls: 'pkm-blocked-resource' });
    let url: URL | undefined;
    if (resource.address) {
        slot.setAttribute('title', resource.address);
        try { url = new URL(resource.address); } catch { /* An invalid URL cannot be revealed. */ }
    }
    slot.createSpan({ text: t(resource.image ? 'ui.remote_image.blocked' : 'ui.remote_resource.blocked') });
    if (url?.host) slot.createSpan({ text: url.host });
    if (show && resource.image && url && (url.protocol === 'http:' || url.protocol === 'https:')) {
        const address = resource.address;
        const button = slot.createEl('button', {
            cls: 'pkm-blocked-resource__show',
            text: t('ui.remote_image.show'),
            attr: { type: 'button', title: address },
        });
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            show(slot, address);
        });
    }
    return slot;
}

function scrubElement(element: Element): boolean {
    const name = element.localName.toLowerCase();
    let blocked: string | undefined;
    for (const attr of Array.from(element.attributes)) {
        const key = attr.name.toLowerCase();
        const address = attributeAddress(name, key, attr.value);
        if (address) {
            blocked = address;
            break;
        }
        const svgPaint = element.namespaceURI === SVG_NAMESPACE && SVG_PAINT_ATTRIBUTES.has(key)
            && !SVG_FRAGMENT_PAINT.test(attr.value);
        if ((key === 'style' || svgPaint) && CSS_RESOURCE.test(attr.value)) {
            blocked = '';
            break;
        }
        if (key.startsWith('on') || ['is', 'xml:base', 'ping', 'attributionsrc', 'action', 'formaction'].includes(key)
            || (key === 'style' && !SIMPLE_STYLE.test(attr.value)) || (svgPaint && /[\\(]/.test(attr.value))
            || (key === 'href' && name === 'a' && unsafeAttribute(name, key, attr.value))
            || (name === 'use' && attr.localName === 'href' && !attr.value.startsWith('#'))) {
            element.removeAttribute(attr.name);
        }
    }
    if (name === 'style') {
        const css = element.textContent ?? '';
        blocked = cssAddress(css);
        if (blocked === undefined && !CSS_RESOURCE.test(css)) {
            element.remove();
            return false;
        }
        blocked ??= '';
    }
    if (DOCUMENT_ELEMENTS.has(name) || element.hasAttribute('srcdoc')
        || (name.includes('-') && !name.startsWith('mjx-'))) blocked ??= '';
    if (blocked === undefined || !element.parentElement) return true;
    log.warn('UntrustedMarkdown', 'Unexpected resource in rendered Markdown');
    const slot = makeSlot(element.parentElement, { address: blocked, alt: '', image: false });
    element.replaceWith(slot);
    return false;
}

function hasClass(element: Element, name: string): boolean {
    if (element.classList?.contains(name)) return true;
    const cls = element.getAttribute('class') ?? element.className;
    return typeof cls === 'string' && cls.split(/\s+/).includes(name);
}

function setClassFlag(element: Element, name: string, active: boolean): void {
    if (element.classList?.toggle) {
        element.classList.toggle(name, active);
        return;
    }
    const current = (element.getAttribute('class') ?? element.className ?? '').split(/\s+/).filter(Boolean);
    const next = active
        ? (current.includes(name) ? current : [...current, name])
        : current.filter(item => item !== name);
    element.setAttribute('class', next.join(' '));
}

function syncInternalLink(element: Element, app: App, sourcePath: string): void {
    if (element.localName.toLowerCase() !== 'a' || !hasClass(element, 'internal-link')) return;
    const rawTarget = (element.getAttribute('data-href') || element.getAttribute('href') || '').trim();
    if (rawTarget && typeof app?.vault?.getAbstractFileByPath === 'function') {
        const direct = app.vault.getAbstractFileByPath(rawTarget)
            ?? (rawTarget.includes('#') && !rawTarget.endsWith('.md') ? app.vault.getAbstractFileByPath(`${rawTarget}.md`) : null);
        if (direct instanceof TFile) {
            setClassFlag(element, 'is-unresolved', false);
            return;
        }
    }
    if (typeof app?.metadataCache?.getFirstLinkpathDest !== 'function') return;
    if (rawTarget.includes('#') && app.metadataCache.getFirstLinkpathDest(rawTarget, sourcePath)) {
        setClassFlag(element, 'is-unresolved', false);
        return;
    }
    const parsed = parseInternalLinkTarget(rawTarget);
    const resolved = parsed ? app.metadataCache.getFirstLinkpathDest(parsed.linkpath, sourcePath) : null;
    setClassFlag(element, 'is-unresolved', !resolved);
}

function visitRenderedNodes(
    node: ChildNode,
    replaceText: (node: ChildNode) => void,
    inCode = false,
    onElement?: (element: Element, inCode: boolean) => void,
): void {
    if (node.nodeType === 3 && !inCode) replaceText(node);
    if (node.nodeType !== 1) return;
    const element = node as Element;
    if (!scrubElement(element)) return;
    onElement?.(element, inCode);
    const code = inCode || CODE_ELEMENTS.has(element.localName);
    for (const child of Array.from(element.childNodes)) visitRenderedNodes(child, replaceText, code, onElement);
}

function restoreSlots(
    target: HTMLElement,
    nodes: ChildNode[],
    prepared: PreparedMarkdown,
    frame: MessageFrame,
    request: RenderRequest,
): void {
    const slots = new Map<string, HTMLElement>();
    const occurrences = new Map<string, number>();
    const used = new Set<number>();
    const targetDoc = docOf(target);
    for (const node of nodes) {
        visitRenderedNodes(node, child => {
            const parent = child.parentElement;
            const text = child.textContent ?? '';
            if (!parent || !text.includes('⟦') || parent.namespaceURI === SVG_NAMESPACE) return;
            let copied = 0;
            for (const match of text.matchAll(RESOURCE_MARKER)) {
                const index = Number(match[1]);
                const resource = prepared.blocked[index];
                if (!resource || used.has(index)) continue;
                used.add(index);
                const identity = JSON.stringify([resource.image, resource.address, resource.alt]);
                const occurrence = (occurrences.get(identity) ?? 0) + 1;
                occurrences.set(identity, occurrence);
                const key = `${identity}:${occurrence}`;

                const slot = frame.slots.get(key) ?? frame.approved.get(key) ?? makeSlot(parent, resource, (element, address) => {
                    if (frame.slots.get(key) !== element || !target.contains(element) || frame.approved.has(key)) return;
                    element.empty();
                    element.className = 'pkm-revealed-image';
                    const image = element.createEl('img', {
                        attr: { alt: resource.alt, referrerpolicy: 'no-referrer', loading: 'lazy' },
                    });
                    image.setAttribute('src', address);
                    frame.approved.set(key, element);
                });
                if (copied < match.index) parent.insertBefore(targetDoc.createTextNode(text.slice(copied, match.index)), child);
                slot.classList.remove(CURRENT_BLOCK);
                parent.insertBefore(slot, child);
                slots.set(key, slot);
                copied = match.index + match[0].length;
            }
            if (copied) {
                if (copied < text.length) parent.insertBefore(targetDoc.createTextNode(text.slice(copied)), child);
                child.remove();
            }
        }, false, (element, inCode) => {
            if (!inCode) syncInternalLink(element, request.app, request.sourcePath);
        });
    }
    frame.slots = slots;
}

async function renderFrame(target: HTMLElement, request: RenderRequest, frame: MessageFrame): Promise<void> {
    const prepared = prepareUntrustedMarkdown(request.markdown);
    const current = new Set<ChildNode>(target.childNodes ?? target.children ?? []);
    if (current.size) {
        for (const child of Array.from(target.children)) child.classList.add(CURRENT_BLOCK);
        target.classList.add(RENDERING);
    }
    try {
        try {
            // Obsidian appends to this element. Keep the current frame visible
            // until the new Markdown and its postprocessors have finished.
            await MarkdownRenderer.render(request.app, prepared.markdown, target, request.sourcePath, request.owner);
        } catch {
            log.warn('UntrustedMarkdown', 'Markdown rendering failed');
            target.textContent = request.markdown;
            frame.slots.clear();
            return;
        }
        const appended = Array.from<ChildNode>(target.childNodes ?? target.children ?? []).filter(child => !current.has(child));
        restoreSlots(target, appended, prepared, frame, request);
        const kept = new Set<Node>(frame.slots.values());
        for (const child of current) {
            // A renderer can emit a marker directly under target as a text
            // node. In that case a reused slot is now a new top-level child.
            if (child.parentNode === target && !kept.has(child)) child.remove();
        }
    } finally {
        if (current.size) target.classList.remove(RENDERING);
    }
}

/** Render model, tool or memory Markdown with per-message consent for remote images. */
export async function renderUntrustedMarkdown(app: App, markdown: string, target: HTMLElement, sourcePath: string, owner: Component): Promise<void> {
    const frame: MessageFrame = frames.get(target) ?? { slots: new Map(), approved: new Map() };
    frames.set(target, frame);
    frame.pending = { app, markdown, sourcePath, owner };
    // At most one host render may append into the target at a time. While it
    // completes, keep only the newest waiting streaming update.
    frame.rendering ??= Promise.resolve().then(async () => {
        try {
            while (frame.pending) {
                const request = frame.pending;
                frame.pending = undefined;
                await renderFrame(target, request, frame);
            }
        } finally {
            frame.rendering = undefined;
        }
    });
    await frame.rendering;
}
