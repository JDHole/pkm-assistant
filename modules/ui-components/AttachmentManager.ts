import { Menu, Platform } from 'obsidian';
import * as obsidian from 'obsidian';
import { log } from '../../core/utils/Logger.js';
import { UiIcons, setSvg } from '../crystal-soul/index.js';
import { t } from '../../core/i18n/index.js';
import { docOf } from '../../core/index.js';
import type { PluginApi } from '../../core/index.js';

/**
 * AttachmentManager — manages file attachments in chat input.
 *
 * Supports:
 *   - 📎 button (file picker)
 *   - Drag & drop onto chat
 *   - Clipboard paste (Ctrl+V)
 *
 * File types:
 *   - Images (png, jpg, jpeg, gif, webp, svg, bmp) → base64 content blocks
 *   - Text files (md, txt, js, ts, css, html, json, yaml, yml, xml, csv, py, etc.) → text context
 *   - PDF → text extraction
 *
 * Usage:
 *   const mgr = new AttachmentManager(container, plugin, { onChange });
 *   // Later: mgr.buildMessageContent(text) → content blocks incl. attachments
 *   // After send: mgr.clear()
 *   // Cleanup: mgr.destroy()
 */

/** Załącznik gotowy do wysyłki — kształt, który realnie budują `_processFile`/`_optimizeImage`. */
interface Attachment {
    type: 'image' | 'pdf' | 'text';
    name: string;
    content: string;
    mimeType: string;
    size: number;
}

/** Chip mencji renderowany obok chipów załączników (ten sam kształt co `MentionChip`
 *  w `MentionAutocomplete.ts` — ten plik go nie importuje, bo mencje przychodzą z zewnątrz
 *  jako zwykłe obiekty przez `setMentionChips`, bez zależności między dwoma klasami modułu). */
interface AttachmentMentionChip {
    type: string;
    name: string;
    path: string;
    icon: string;
}

interface AttachmentManagerOptions {
    onChange?: (attachments: Attachment[]) => void;
    onReject?: (message: string) => void;
    dropZone?: HTMLElement;
    pasteTarget?: HTMLElement | null;
    loadPdfJs?: () => Promise<PdfJsLib | null>;
    /**
     * Wołane na starcie wczytywania; zwrócona funkcja dostaje każdy gotowy plik. `true` = pole należy już do
     * innej rozmowy i wołacz oddał plik tej właściwej, więc menedżer go nie pokazuje.
     */
    captureOwner?: () => DeliverElsewhere;
}

type DeliverElsewhere = (attachment: Attachment) => boolean;

type FileIntake = { kind: 'cancelled' } | { kind: 'added'; elsewhere: boolean } | { kind: 'rejected'; message: string };

/** Wejście `addTextAttachment` - tylko tekst, bez `File`/`Blob` (patrz JSDoc metody). */
interface AddTextAttachmentInput {
    name: string;
    text: string;
}

/** Wynik `addTextAttachment` - `message` niesie literalny komunikat i18n przy odmowie. */
interface AddTextAttachmentResult {
    added: boolean;
    message?: string;
}

interface MessageContentTextBlock {
    type: 'text';
    text: string;
}

interface MessageContentImageBlock {
    type: 'image_url';
    image_url: { url: string };
}

type MessageContentBlock = MessageContentTextBlock | MessageContentImageBlock;

interface BuiltMessageContent {
    content: string | MessageContentBlock[];
    displayText: string;
}

// TS-boundary: pdf.js pochodzi z globalnego `window.pdfjsLib` lub API Obsidiana — brak stabilnych
// deklaracji typów dla tej biblioteki. Modelujemy tylko kształt, który ten plik realnie czyta.
interface PdfJsTextItem {
    str: string;
}
interface PdfJsTextContent {
    items: PdfJsTextItem[];
}
interface PdfJsPage {
    getTextContent(): Promise<PdfJsTextContent>;
}
interface PdfJsDocument {
    numPages: number;
    getPage(pageNumber: number): Promise<PdfJsPage>;
}
interface PdfJsLib {
    getDocument(opts: { data: ArrayBuffer }): { promise: Promise<PdfJsDocument> };
}
interface WindowWithPdfJs {
    pdfjsLib?: PdfJsLib;
}

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'];
const TEXT_EXTENSIONS = [
    'md', 'txt', 'js', 'ts', 'jsx', 'tsx', 'css', 'scss', 'html', 'htm',
    'json', 'yaml', 'yml', 'xml', 'csv', 'py', 'rb', 'java', 'c', 'cpp',
    'h', 'rs', 'go', 'sh', 'bat', 'ps1', 'sql', 'r', 'lua', 'toml', 'ini',
    'cfg', 'env', 'log', 'svg',
];
const PDF_EXTENSIONS = ['pdf'];

const MAX_IMAGE_SIZE = 10 * 1024 * 1024; // 10 MB
const MAX_TEXT_SIZE = 100 * 1024;         // 100 KB
const MAX_ATTACHMENTS = 10;

export class AttachmentManager {
    declare container: HTMLElement;
    declare plugin: PluginApi;
    declare onChange: (attachments: Attachment[]) => void;
    declare onReject: (message: string) => void;
    declare dropZone: HTMLElement;
    declare pasteTarget: HTMLElement | null;
    /** Dokument okna, na którym wiszą nasłuchy przeciągania (popout ma własny); ten sam do zdjęcia. */
    declare dragDoc: Document | null;
    declare attachments: Attachment[];
    declare mentionChips: AttachmentMentionChip[];
    declare onMentionRemove: ((index: number) => void) | null;
    declare chipBar: HTMLDivElement;
    declare attachButton: HTMLButtonElement;
    declare _onDragEnter: (e: DragEvent) => void;
    declare _onDragOver: (e: DragEvent) => void;
    declare _onDragLeave: (e: DragEvent) => void;
    declare _onDrop: (e: DragEvent) => void;
    declare _onPaste: ((e: ClipboardEvent) => void) | undefined;
    private readonly captureOwner: () => DeliverElsewhere;
    private readonly pdfJsLoader: () => Promise<PdfJsLib | null>;
    private destroyed = false;
    private attachmentMenu: Menu | null = null;
    private disposeFilePicker: (() => void) | null = null;

    /**
     * @param {HTMLElement} container - Where to render chip bar + attach button
     * @param {Object} plugin - PKM Assistant plugin instance
     * @param {Object} options
     * @param {Function} [options.onChange] - Called when attachments change
     * @param {HTMLElement} [options.dropZone] - Element for drag & drop (default: container)
     * @param {HTMLElement} [options.pasteTarget] - Element for paste events (default: null)
     */
    constructor(container: HTMLElement, plugin: PluginApi, options: AttachmentManagerOptions = {}) {
        this.container = container;
        this.plugin = plugin;
        this.onChange = options.onChange || (() => {});
        this.onReject = options.onReject || (() => {});
        this.dropZone = options.dropZone || container;
        this.pasteTarget = options.pasteTarget || null;
        this.captureOwner = options.captureOwner ?? (() => () => false);
        this.pdfJsLoader = options.loadPdfJs ?? (async () => {
            // Static namespace uses the host's CommonJS require; older hosts may lack this API.
            if (typeof obsidian.loadPdfJs !== 'function') return null;
            // Obsidian declares Promise<any>; validate the library entry point here.
            const library: unknown = await obsidian.loadPdfJs();
            if (library && typeof library === 'object' && 'getDocument' in library
                && typeof library.getDocument === 'function') return library as PdfJsLib;
            return null;
        });

        /** @type {Array<{type: string, name: string, content: string, mimeType: string, size: number}>} */
        this.attachments = [];

        /** @type {Array<{type: string, name: string, path: string, icon: string}>} */
        this.mentionChips = [];
        /** @type {Function|null} */
        this.onMentionRemove = null;

        // Build UI
        this._buildUI();
        this._setupDragDrop();
        this._setupPaste();
    }

    // ═══════════════════════════════════════════
    // UI
    // ═══════════════════════════════════════════

    _buildUI(): void {
        // Chip bar (above input, hidden when empty)
        this.chipBar = createDiv();
        this.chipBar.className = 'pkm-attachment-chips is-hidden';
        this.container.prepend(this.chipBar);

        // Attach button (📎)
        this.attachButton = createEl('button');
        this.attachButton.className = 'pkm-attach-button';
        setSvg(this.attachButton, UiIcons.paperclip(16));
        this.attachButton.title = t('attach.add_attachment');
        this.attachButton.addEventListener('click', event => {
            if (this.destroyed) return;
            if (!Platform.isPhone) {
                this._openFilePicker();
                return;
            }
            this.attachmentMenu?.hide();
            const menu = new Menu();
            this.attachmentMenu = menu;
            menu.addItem(item => item.setTitle(t('attach.take_photo')).setIcon('camera')
                .onClick(() => this._openFilePicker('camera')));
            menu.addItem(item => item.setTitle(t('attach.from_gallery')).setIcon('image')
                .onClick(() => this._openFilePicker('gallery')));
            menu.addItem(item => item.setTitle(t('attach.file')).setIcon('file')
                .onClick(() => this._openFilePicker()));
            menu.showAtMouseEvent(event);
        });
    }

    /**
     * Returns the 📎 button element for external placement.
     * @returns {HTMLElement}
     */
    getAttachButton(): HTMLButtonElement {
        return this.attachButton;
    }

    /**
     * Set mention chips to render alongside attachment chips.
     * @param {Array<{type: string, name: string, path: string, icon: string}>} mentions
     * @param {Function} onRemove - Called with (index) when user removes a mention chip
     */
    setMentionChips(mentions: AttachmentMentionChip[] | null | undefined, onRemove: ((index: number) => void) | null | undefined): void {
        this.mentionChips = mentions || [];
        this.onMentionRemove = onRemove || null;
        this._renderChips();
    }

    _renderChips(): void {
        this.chipBar.empty();

        const hasAny = this.attachments.length > 0 || this.mentionChips.length > 0;
        if (!hasAny) {
            this.chipBar.classList.add('is-hidden');
            return;
        }

        this.chipBar.classList.remove('is-hidden');

        // Render mention chips first (📄/📁 notes/folders)
        for (let i = 0; i < this.mentionChips.length; i++) {
            const m = this.mentionChips[i];
            const chip = createDiv();
            chip.className = 'pkm-attachment-chip pkm-mention-chip';

            const icon = createSpan();
            icon.className = 'attachment-chip-icon';
            setSvg(icon, m.icon);
            chip.appendChild(icon);

            const nameSpan = createSpan();
            nameSpan.className = 'attachment-chip-name';
            nameSpan.textContent = m.name;
            nameSpan.title = m.path;
            chip.appendChild(nameSpan);

            const removeBtn = createEl('button');
            removeBtn.className = 'attachment-chip-remove';
            removeBtn.textContent = '×';
            removeBtn.title = t('attach.remove');
            removeBtn.addEventListener('click', () => {
                if (this.onMentionRemove) this.onMentionRemove(i);
            });
            chip.appendChild(removeBtn);

            this.chipBar.appendChild(chip);
        }

        // Render attachment chips (📎 files/images)
        for (let i = 0; i < this.attachments.length; i++) {
            const att = this.attachments[i];
            const chip = createDiv();
            chip.className = 'pkm-attachment-chip';

            // Icon
            const icon = createSpan();
            icon.className = 'attachment-chip-icon';
            setSvg(icon, att.type === 'image' ? UiIcons.image(14) : att.type === 'pdf' ? UiIcons.pdf(14) : UiIcons.file(14));
            chip.appendChild(icon);

            // Thumbnail for images
            if (att.type === 'image' && att.content) {
                const thumb = createEl('img');
                thumb.className = 'attachment-chip-thumb';
                thumb.src = `data:${att.mimeType};base64,${att.content}`;
                thumb.alt = att.name;
                chip.appendChild(thumb);
            }

            // Name
            const nameSpan = createSpan();
            nameSpan.className = 'attachment-chip-name';
            nameSpan.textContent = att.name;
            nameSpan.title = att.name;
            chip.appendChild(nameSpan);

            // Size
            const sizeSpan = createSpan();
            sizeSpan.className = 'attachment-chip-size';
            sizeSpan.textContent = this._formatSize(att.size);
            chip.appendChild(sizeSpan);

            // Remove button
            const removeBtn = createEl('button');
            removeBtn.className = 'attachment-chip-remove';
            removeBtn.textContent = '×';
            removeBtn.title = t('attach.remove');
            removeBtn.addEventListener('click', () => {
                this.attachments.splice(i, 1);
                this._renderChips();
                this.onChange(this.attachments);
            });
            chip.appendChild(removeBtn);

            this.chipBar.appendChild(chip);
        }
    }

    _formatSize(bytes: number): string {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    // ═══════════════════════════════════════════
    // FILE PICKER
    // ═══════════════════════════════════════════

    _openFilePicker(source: 'file' | 'camera' | 'gallery' = 'file'): void {
        if (this.destroyed) return;
        this.disposeFilePicker?.();
        const input = createEl('input');
        input.type = 'file';
        input.multiple = source !== 'camera';
        input.accept = source === 'file' ? [
            ...IMAGE_EXTENSIONS.map(e => `.${e}`),
            ...TEXT_EXTENSIONS.map(e => `.${e}`),
            ...PDF_EXTENSIONS.map(e => `.${e}`),
        ].join(',') : 'image/*';
        if (source === 'camera') input.setAttribute('capture', 'environment');

        const cleanup = () => {
            input.removeEventListener('change', onChange);
            input.removeEventListener('cancel', cleanup);
            input.remove();
            if (this.disposeFilePicker === cleanup) this.disposeFilePicker = null;
        };
        const onChange = () => {
            if (this.destroyed) return;
            const files = input.files ? Array.from(input.files) : null;
            cleanup();
            if (files) void this._processFileList(files);
        };
        this.disposeFilePicker = cleanup;
        input.addEventListener('change', onChange);
        input.addEventListener('cancel', cleanup);

        // Detached input: cancellation never leaves a hidden field in the document.
        input.click();
    }

    // ═══════════════════════════════════════════
    // DRAG & DROP
    // ═══════════════════════════════════════════

    /**
     * Check if drag event target is within our drop zone or input container.
     */
    _isInDropZone(e: DragEvent): boolean {
        if (!this.dropZone) return false;
        const target = e.target as Node | null;
        return this.dropZone.contains(target) || this.container.contains(target);
    }

    _setupDragDrop(): void {
        this._onDragEnter = (e: DragEvent) => {
            if (!this._isInDropZone(e)) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            this.dropZone.classList.add('pkm-drag-over');
        };

        this._onDragOver = (e: DragEvent) => {
            if (!this._isInDropZone(e)) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            e.dataTransfer!.dropEffect = 'copy';
            this.dropZone.classList.add('pkm-drag-over');
        };

        this._onDragLeave = (e: DragEvent) => {
            if (!this.dropZone) return;
            // Only remove highlight if pointer left the drop zone entirely
            const related = e.relatedTarget as Node | null;
            if (!related || (!this.dropZone.contains(related) && !this.container.contains(related))) {
                this.dropZone.classList.remove('pkm-drag-over');
            }
        };

        this._onDrop = (e: DragEvent) => {
            if (!this._isInDropZone(e)) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            this.dropZone.classList.remove('pkm-drag-over');

            // `as number`: bez asercji TS18048, `?? 0` zmieniłoby bundle; `undefined > 0` daje
            // false jak w JS od zawsze.
            if ((e.dataTransfer?.files?.length as number) > 0) {
                void this._processFileList(e.dataTransfer!.files);
            }
        };

        // Register on DOCUMENT with capture: true — intercepts BEFORE Obsidian/Electron handlers
        const doc = docOf(this.container);
        this.dragDoc = doc;
        doc.addEventListener('dragenter', this._onDragEnter, true);
        doc.addEventListener('dragover', this._onDragOver, true);
        doc.addEventListener('dragleave', this._onDragLeave, true);
        doc.addEventListener('drop', this._onDrop, true);
    }

    // ═══════════════════════════════════════════
    // PASTE
    // ═══════════════════════════════════════════

    _setupPaste(): void {
        if (!this.pasteTarget) return;

        this._onPaste = (e: ClipboardEvent) => {
            const items = e.clipboardData?.items;
            if (!items) return;

            const files: File[] = [];
            for (const item of items) {
                if (item.kind === 'file') {
                    const file = item.getAsFile();
                    if (file) files.push(file);
                }
            }

            if (files.length > 0) {
                e.preventDefault();
                e.stopImmediatePropagation();
                void this._processFileList(files);
            }
            // If no files, let normal text paste through
        };

        // capture: true — fire BEFORE Obsidian's own paste handlers
        this.pasteTarget.addEventListener('paste', this._onPaste, true);
    }

    // ═══════════════════════════════════════════
    // FILE PROCESSING
    // ═══════════════════════════════════════════

    async _processFileList(files: FileList | File[]): Promise<void> {
        if (this.destroyed) return;
        const rejections: string[] = [];
        const deliverElsewhere = this.captureOwner();
        // Limit należy do rozmowy, która dostała pliki, także gdy pole pokazuje już inną.
        let own = this.attachments.length;
        let elsewhere = false;
        for (const file of files) {
            if (this.destroyed) return;
            if ((elsewhere ? own : this.attachments.length) >= MAX_ATTACHMENTS) {
                const message = t('attach.limit_reached', { max: MAX_ATTACHMENTS });
                log.warn('Attachments', message);
                rejections.push(message);
                break;
            }

            try {
                const result = await this._processFile(file, deliverElsewhere);
                if (result.kind === 'rejected') rejections.push(result.message);
                if (result.kind === 'added') {
                    own++;
                    elsewhere = result.elsewhere;
                }
            } catch (err) {
                log.error('Attachments', `Error processing ${file.name}:`, err);
                rejections.push(t('attach.processing_failed', { name: file.name }));
            }
        }

        if (this.destroyed) return;
        this._renderChips();
        this.onChange(this.attachments);
        for (const message of rejections) this.onReject(message);
    }

    private _accept(attachment: Attachment, deliverElsewhere: DeliverElsewhere): FileIntake {
        const elsewhere = deliverElsewhere(attachment);
        if (!elsewhere) this.attachments.push(attachment);
        return { kind: 'added', elsewhere };
    }

    async _processFile(file: File, deliverElsewhere: DeliverElsewhere = this.captureOwner()): Promise<FileIntake> {
        if (this.destroyed) return { kind: 'cancelled' };
        const ext = (file.name.split('.').pop() || '').toLowerCase();
        const name = file.name;
        const mime = (file.type || '').toLowerCase();

        // Android's picker can return HEIC/HEIF, which this WebView path cannot decode.
        // Keep the existing desktop/tablet intake contract unchanged.
        const supportedPhotoMime = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime);
        if (Platform.isPhone && (['image/heic', 'image/heif'].includes(mime)
            || (!supportedPhotoMime && ['heic', 'heif'].includes(ext)))) {
            const message = t('attach.unsupported_type', { name, ext, mime });
            log.warn('Attachments', message);
            return { kind: 'rejected', message };
        }

        // Detect type: extension first, MIME fallback (clipboard pastes may lack extension)
        const isImage = IMAGE_EXTENSIONS.includes(ext) || mime.startsWith('image/');
        const isPdf = PDF_EXTENSIONS.includes(ext) || mime === 'application/pdf';
        const isText = TEXT_EXTENSIONS.includes(ext) || mime.startsWith('text/');

        if (isImage) {
            if (file.size > MAX_IMAGE_SIZE) {
                log.warn('Attachments', t('attach.image_too_large', { name, size: this._formatSize(file.size) }));
                return { kind: 'rejected', message: t('attach.image_too_large', { name, size: this._formatSize(file.size) }) };
            }
            // Optimize large images (>1MB) before encoding — resize to max 1568px, compress as JPEG
            const optimized = await this._optimizeImage(file);
            const base64 = await this._fileToBase64(optimized.file);
            const mimeType = optimized.mimeType || mime || `image/${ext === 'jpg' ? 'jpeg' : ext}`;
            if (this.destroyed) return { kind: 'cancelled' };
            return this._accept({
                type: 'image',
                name: name || `image.${this._mimeToExt(mimeType)}`,
                content: base64,
                mimeType,
                size: optimized.file.size,
            }, deliverElsewhere);
        } else if (isPdf) {
            const text = await this._extractPdfText(file);
            if (this.destroyed) return { kind: 'cancelled' };
            return this._accept({
                type: 'pdf',
                name,
                content: text,
                mimeType: 'application/pdf',
                size: file.size,
            }, deliverElsewhere);
        } else if (isText) {
            if (file.size > MAX_TEXT_SIZE) {
                log.warn('Attachments', t('attach.file_too_large', { name, size: this._formatSize(file.size) }));
                return { kind: 'rejected', message: t('attach.file_too_large', { name, size: this._formatSize(file.size) }) };
            }
            const text = await file.text();
            if (this.destroyed) return { kind: 'cancelled' };
            return this._accept({
                type: 'text',
                name,
                content: text,
                mimeType: mime || 'text/plain',
                size: file.size,
            }, deliverElsewhere);
        } else {
            const message = t('attach.unsupported_type', { name, ext, mime });
            log.warn('Attachments', message);
            return { kind: 'rejected', message };
        }
    }

    _mimeToExt(mime: string): string {
        const map: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp' };
        return map[mime] || 'png';
    }

    /**
     * Optimize image if >1MB: resize to max 1568px longest side, compress as JPEG 0.85.
     * Returns { file: File|Blob, mimeType: string }.
     */
    async _optimizeImage(file: File): Promise<{ file: File | Blob; mimeType: string | null }> {
        const ONE_MB = 1024 * 1024;
        const MAX_DIM = 1568; // Claude's optimal image dimension
        if (file.size <= ONE_MB) return { file, mimeType: null }; // pass-through
        try {
            const bitmap = await createImageBitmap(file);
            const { width, height } = bitmap;
            // Calculate scale — fit longest side to MAX_DIM
            const scale = Math.min(1, MAX_DIM / Math.max(width, height));
            const newW = Math.round(width * scale);
            const newH = Math.round(height * scale);
            // Draw on canvas
            const canvas = createEl('canvas');
            canvas.width = newW;
            canvas.height = newH;
            const ctx = canvas.getContext('2d');
            ctx!.drawImage(bitmap, 0, 0, newW, newH);
            bitmap.close();
            // Export as JPEG, then release canvas pixel buffer
            const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value as Blob), 'image/jpeg', 0.85));
            canvas.width = 0;
            canvas.height = 0;
            log.debug('Attachments', t('attach.optimize_result', { oldW: width, oldH: height, newW, newH, oldSize: this._formatSize(file.size), newSize: this._formatSize(blob.size) }));
            if (blob.size > 10 * ONE_MB) {
                log.warn('Attachments', t('attach.still_large', { size: this._formatSize(blob.size) }));
            }
            return { file: blob, mimeType: 'image/jpeg' };
        } catch (e) {
            log.warn('Attachments', t('attach.optimize_failed'), e);
            return { file, mimeType: null };
        }
    }

    _fileToBase64(file: Blob): Promise<string> {
        return new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                // reader.result = "data:image/png;base64,ABC..." → extract just base64 part
                const result = reader.result as string;
                const base64 = result.split(',')[1] || result;
                resolve(base64);
            };
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
    }

    /**
     * Extract text from PDF using pdf.js (lazy-loaded).
     * Falls back to a placeholder message if pdf.js is not available.
     */
    async _extractPdfText(file: File): Promise<string> {
        try {
            // Try to use Obsidian's built-in PDF support or pdf.js
            const arrayBuffer = await file.arrayBuffer();

            // Attempt to load pdf.js from Obsidian's bundled copy
            const pdfjsLib = await this._loadPdfJs();

            if (!pdfjsLib) {
                return t('attach.pdf_attached', { name: file.name, size: this._formatSize(file.size) });
            }

            const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
            const pages: string[] = [];
            const maxPages = Math.min(pdf.numPages, 50); // limit to 50 pages

            for (let i = 1; i <= maxPages; i++) {
                const page = await pdf.getPage(i);
                const textContent = await page.getTextContent();
                const pageText = textContent.items.map((item) => item.str).join(' ');
                if (pageText.trim()) {
                    pages.push(`--- ${t('attach.pdf_page', { num: i })} ---\n${pageText}`);
                }
            }

            if (pdf.numPages > maxPages) {
                pages.push(`\n${t('attach.pdf_skipped', { count: pdf.numPages - maxPages })}`);
            }

            return pages.length > 0
                ? pages.join('\n\n')
                : t('attach.pdf_no_text', { name: file.name });
        } catch (err) {
            log.warn('Attachments', `PDF extraction failed for ${file.name}:`, err);
            return t('attach.pdf_extract_failed', { name: file.name, size: this._formatSize(file.size) });
        }
    }

    async _loadPdfJs(): Promise<PdfJsLib | null> {
        const existing = (window as WindowWithPdfJs).pdfjsLib;
        if (existing) return existing;
        try {
            return await this.pdfJsLoader();
        } catch (err) {
            log.warn('Attachments', 'PDF library loading failed:', err);
            return null;
        }
    }

    // ═══════════════════════════════════════════
    // PUBLIC API
    // ═══════════════════════════════════════════

    /**
     * Check if there are any attachments.
     * @returns {boolean}
     */
    /** Detached copies for editing a sent message in the current session. */
    snapshotAttachments(): Attachment[] {
        return this.attachments.map(attachment => ({ ...attachment }));
    }

    restoreAttachments(attachments: readonly Attachment[]): void {
        this.attachments = attachments.map(attachment => ({ ...attachment }));
        this._renderChips();
        this.onChange(this.attachments);
    }

    hasAttachments(): boolean {
        return this.attachments.length > 0;
    }

    /**
     * Dodaje załącznik tekstowy TĄ SAMĄ drogą co `_processFile` dla pliku tekstowego - sam
     * limit sztuk (`MAX_ATTACHMENTS`), sam limit rozmiaru (`MAX_TEXT_SIZE`), ten sam chip w
     * pasku (`att.type === 'text'` → ikona 📄). Bez `File`/`Blob` w sygnaturze celowo: wołacz
     * (menu na zaznaczeniu czatu, `modules/chat/chat/selectionMenu.ts`) ma gotowy tekst
     * zaznaczenia, nie plik z dysku, a testy AVA nie mają DOM-owego `File` do zbudowania.
     *
     * Rozmiar liczy się w BAJTACH (`TextEncoder`, tak jak `File.size` dla realnego pliku),
     * nie w znakach - tekst spoza ASCII (polskie znaki, emoji) miałby inaczej zaniżony rozmiar
     * względem tego, co faktycznie pójdzie do modelu.
     *
     * @returns `{added:true}` po sukcesie; `{added:false, message}` z literalnym komunikatem
     *   i18n (ten sam klucz co `_processFile`) przy odmowie - wołacz może go pokazać userowi.
     */
    addTextAttachment({ name, text }: AddTextAttachmentInput): AddTextAttachmentResult {
        if (this.attachments.length >= MAX_ATTACHMENTS) {
            const message = t('attach.limit_reached', { max: MAX_ATTACHMENTS });
            log.warn('Attachments', message);
            return { added: false, message };
        }
        const size = new TextEncoder().encode(text).length;
        if (size > MAX_TEXT_SIZE) {
            const message = t('attach.file_too_large', { name, size: this._formatSize(size) });
            log.warn('Attachments', message);
            return { added: false, message };
        }
        this.attachments.push({
            type: 'text',
            name,
            content: text,
            mimeType: 'text/plain',
            size,
        });
        this._renderChips();
        this.onChange(this.attachments);
        return { added: true };
    }

    /**
     * Build content blocks for API message (OpenAI format).
     * Text/PDF attachments → text context prepended.
     * Images → image_url content blocks.
     *
     * @param {string} userText - The user's text message
     * @returns {{ content: string|Array, displayText: string }}
     */
    buildMessageContent(userText: string, attachments: readonly Attachment[] = this.attachments): BuiltMessageContent {
        const textAttachments = attachments.filter((a) => a.type === 'text' || a.type === 'pdf');
        const imageAttachments = attachments.filter((a) => a.type === 'image');

        // Build text context from text/PDF attachments
        let contextParts: string[] = [];
        for (const att of textAttachments) {
            contextParts.push(`📎 ${t('attach.attachment_label')}: ${att.name}\n\`\`\`\n${att.content}\n\`\`\``);
        }

        // Display text (what user sees in chat)
        const chipLabels = attachments.map((a) => {
            const icon = a.type === 'image' ? '🖼️' : a.type === 'pdf' ? '📕' : '📄';
            return `${icon} ${a.name}`;
        });
        const displayText = chipLabels.length > 0
            ? `[${chipLabels.join(', ')}]\n${userText}`
            : userText;

        // If only text/PDF (no images) → return as string (works with ALL models)
        if (imageAttachments.length === 0) {
            const fullText = contextParts.length > 0
                ? contextParts.join('\n\n') + '\n\n' + userText
                : userText;
            return { content: fullText, displayText };
        }

        // Has images → build content blocks array (multimodal)
        const contentBlocks: MessageContentBlock[] = [];

        // Text context first
        if (contextParts.length > 0) {
            contentBlocks.push({ type: 'text', text: contextParts.join('\n\n') });
        }

        // User text
        contentBlocks.push({ type: 'text', text: userText });

        // Image blocks
        for (const img of imageAttachments) {
            contentBlocks.push({
                type: 'image_url',
                image_url: {
                    url: `data:${img.mimeType};base64,${img.content}`,
                },
            });
        }

        return { content: contentBlocks, displayText };
    }

    /**
     * Clear all attachments (call after send).
     */
    clear(): void {
        this.attachments = [];
        this._renderChips();
    }

    /**
     * Cleanup listeners and DOM.
     */
    destroy(): void {
        this.destroyed = true;
        this.attachmentMenu?.hide();
        this.attachmentMenu = null;
        this.disposeFilePicker?.();
        // Drag & drop — registered on document with capture: true
        const doc = this.dragDoc;
        this.dragDoc = null;
        doc?.removeEventListener('dragenter', this._onDragEnter, true);
        doc?.removeEventListener('dragover', this._onDragOver, true);
        doc?.removeEventListener('dragleave', this._onDragLeave, true);
        doc?.removeEventListener('drop', this._onDrop, true);

        // Paste (capture: true must match addEventListener)
        if (this.pasteTarget && this._onPaste) {
            this.pasteTarget.removeEventListener('paste', this._onPaste, true);
        }

        // DOM
        if (this.chipBar) {
            this.chipBar.remove();
            // `null!`: pole ma nieopcjonalny typ (zawsze przypisany w `_buildUI()` z konstruktora,
            // czytany bez asercji w `_renderChips()`) - destroy() jest terminalne, więc `!` na
            // literale `null` zamiast poszerzania typu z powrotem do `| null` w całej klasie.
            this.chipBar = null!;
        }
        if (this.attachButton) {
            this.attachButton.remove();
            this.attachButton = null!;
        }
    }
}
