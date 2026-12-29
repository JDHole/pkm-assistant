/**
 * InlineCommentModal
 * Mini-modal for sending inline edit comments to the active agent.
 * User selects text → right-click → "Komentarz do Asystenta" → writes what to change.
 * Agent receives formatted message and edits the file directly via vault_write.
 */
import { Modal, Notice } from 'obsidian';
import type { App } from 'obsidian';
import { UiIcons, setSvgLabel } from '../../modules/crystal-soul/index.js';
import { truncatePreview } from '../../modules/ui-components/index.js';
import { t } from '../../core/i18n/index.js';
import { maySeeNote, refuseNoGoNote } from './noGoNote.js';
import type { SelectionNote } from './noGoNote.js';

interface InlineCommentPluginLike {
    openChatView(): Promise<void>;
    /** Agent rozmowy, do której pójdzie komentarz; `undefined` = czat jeszcze nie stoi. */
    commentRecipient(): { admin_access?: boolean } | null | undefined;
    /** `false` = komentarz nie poszedł, a użytkownik już wie dlaczego. */
    sendInlineComment(filePath: string, selectedText: string, comment: string, note: SelectionNote | null): Promise<boolean>;
}

export class InlineCommentModal extends Modal {
    declare private plugin: InlineCommentPluginLike;
    declare private selectedText: string;
    declare private filePath: string;
    declare private note: SelectionNote | null;
    /**
     * @param {App} app
     * @param {Object} plugin
     * @param {string} selectedText - The text user selected in the editor
     * @param {string} filePath - Path of the file where text was selected
     * @param note - live file that decides about the No-Go zone (for a canvas card: the canvas)
     */
    constructor(app: App, plugin: InlineCommentPluginLike, selectedText: string, filePath: string, note: SelectionNote | null) {
        super(app);
        this.plugin = plugin;
        this.selectedText = selectedText;
        this.filePath = filePath;
        this.note = note;
    }

    open() {
        // Zwykłą notatkę dostanie każdy agent. O No-Go rozstrzyga agent rozmowy z wierzchu, a zna go dopiero otwarty czat.
        if (maySeeNote(this.note, null) || this.plugin.commentRecipient() !== undefined) this.openIfAllowed();
        else void this.plugin.openChatView().then(() => {
            if (this.plugin.commentRecipient() === undefined) new Notice(t('chat.comment_not_ready'), 8000);
            else this.openIfAllowed();
        });
    }

    private openIfAllowed(): void {
        if (!refuseNoGoNote(this.note, [this.plugin.commentRecipient()])) super.open();
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('inline-comment-modal');
        // Klasy okna i kontenera zastępują w CSS `:has(.inline-comment-modal)` (src/styles.css, telefon).
        this.modalEl.addClass('inline-comment-modal-host');
        this.containerEl.addClass('pkm-phone-dialog-container');

        const h3 = contentEl.createEl('h3');
        setSvgLabel(h3, UiIcons.edit(18), t('modal.inline_comment.title'));

        // Selection preview (read-only)
        const preview = contentEl.createDiv({ cls: 'pkm-selection-preview' });
        preview.textContent = truncatePreview(this.selectedText);

        // File path hint
        if (this.filePath) {
            contentEl.createEl('p', {
                cls: 'pkm-selection-path-hint',
                text: t('modal.inline_comment.file_path', { path: this.filePath })
            });
        }

        // Comment textarea
        contentEl.createEl('label', { text: t('modal.inline_comment.what_to_change'), cls: 'inline-comment-label' });

        const commentArea = contentEl.createEl('textarea', {
            cls: 'inline-comment-area',
            placeholder: t('modal.inline_comment.placeholder')
        });
        commentArea.rows = 3;

        // Buttons
        const buttons = contentEl.createDiv({ cls: 'inline-comment-buttons' });

        const cancelBtn = buttons.createEl('button', { text: t('generic.cancel') });
        cancelBtn.addEventListener('click', () => this.close());

        const sendBtn = buttons.createEl('button', {
            cls: 'mod-cta'
        });
        setSvgLabel(sendBtn, UiIcons.edit(14), t('generic.edit'));

        const send = async () => {
            const comment = commentArea.value.trim();
            if (!comment) {
                new Notice(t('modal.inline_comment.empty_comment'));
                return;
            }
            // Wysyłka pyta o strefę jeszcze raz i trwa chwilę, bo bywa, że czat trzeba dopiero otworzyć.
            // Na ten czas całe okno stoi: „Anuluj" już by jej nie cofnęło, a poprawka tekstu by przepadła.
            const lock = (locked: boolean) => { for (const el of [sendBtn, cancelBtn, commentArea]) el.disabled = locked; };
            let sent = false;
            lock(true);
            try {
                sent = await this.plugin.sendInlineComment(this.filePath, this.selectedText, comment, this.note);
            } finally { if (!sent) lock(false); }
            // Po wysłaniu zostaje zablokowane: na telefonie okno zjeżdża jeszcze chwilę i drugie stuknięcie wysłałoby to samo.
            if (sent) this.close();
        };
        sendBtn.addEventListener('click', () => { void send(); });

        // Focus textarea
        window.setTimeout(() => commentArea.focus(), 50);
    }

    onClose() {
        this.contentEl.empty();
    }
}
