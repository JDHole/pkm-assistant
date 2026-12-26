import { maskSensitiveData, maskSensitiveDeep } from '../../../core/index.js';
import { t, tm } from '../../../core/i18n/index.js';
import type { AgentLoopPartialSnapshot } from '../../agent-loop/index.js';
import { sessionMessageId } from '../../memory/index.js';
import type { ActiveSessionEventInput } from '../../memory/index.js';
import { conversationFile } from './conversationFile.js';
import type { RollingMessage, RollingWindow } from './RollingWindow.js';

interface PartialOwner {
    readonly agentName: string;
    readonly ownerTabKey: string;
    readonly sessionPath: string;
    readonly turnId: number;
    readonly rw: RollingWindow;
    readonly memory: { appendSessionEvent(path: string, event: ActiveSessionEventInput): Promise<string> } | null;
    readonly onChange?: (receipt: RollingMessage) => void;
}

const isModelFailure = (kind: AgentLoopPartialSnapshot['stopReason']['kind']) => kind === 'model-error' || kind === 'transport-error' || kind === 'model-timeout' || kind === 'silence' || kind === 'hook-error';

/** One synchronous owner receipt and one observed, serialized event per revision. */
export class ChatTurnPartialState {
    readonly agentName: string;
    readonly ownerTabKey: string;
    readonly sessionPath: string;
    readonly turnId: number;
    private readonly owner: PartialOwner;
    private receipt: RollingMessage | undefined;
    private pending: Promise<void> = Promise.resolve();
    private queued = '';
    latest: AgentLoopPartialSnapshot | undefined;
    storageError = false;

    constructor(owner: PartialOwner) {
        this.owner = { ...owner };
        this.agentName = owner.agentName;
        this.ownerTabKey = owner.ownerTabKey;
        this.sessionPath = owner.sessionPath;
        this.turnId = owner.turnId;
    }

    publish(snapshot: AgentLoopPartialSnapshot): void {
        if (snapshot.revision <= (this.latest?.revision ?? 0)) return;
        snapshot = maskSensitiveDeep(snapshot, { redactUrlCredentials: true }) as AgentLoopPartialSnapshot;
        this.latest = snapshot;
        // Model padł, zanim cokolwiek powstało: mówi o tym kafelek błędu, a częściowego wyniku nie ma.
        if (!this.receipt && isModelFailure(snapshot.stopReason.kind) && !snapshot.lastText && !snapshot.toolOutcomes.length) return;
        const fullContent = maskSensitiveData(tm('chat.streaming.partial_header') + '\n\n' + snapshot.text);
        const content = fullContent.length > 12000 ? fullContent.slice(0, 11999) + '…' : fullContent;
        if (!this.receipt) {
            this.receipt = { role: 'system', content, _loopPartial: true };
            // Runda przed paragonem mogła nie zdążyć do pliku i ma stanąć przed nim.
            conversationFile(this.owner.rw).requireWritten();
            // No awaited addMessage/compression/model request in a partial observer.
            this.owner.rw.messages.push(this.receipt);
        }
        Object.assign(this.receipt, { content, _loopPartialRevision: snapshot.revision, _loopPartialSynthesis: snapshot.synthesis,
            _loopPartialHasToolResults: snapshot.toolOutcomes.some(outcome => outcome.resultPreview.length > 0) });
        this.owner.onChange?.(this.receipt);
        // Pętla po Stopie ogłasza ten sam paragon drugi raz, już z doliczonym zużyciem. Do pliku idzie raz.
        const { usage: _usage, revision: _revision, ...said } = snapshot;
        const signature = JSON.stringify(said);
        if (signature === this.queued) return;
        this.queued = signature;
        const event: ActiveSessionEventInput = {
            // Ten sam identyfikator co w oknie: usunięcie wiadomości obejmuje wtedy także jej paragon w pliku.
            message_id: sessionMessageId(this.receipt),
            type: 'agent_loop_partial', role: 'system', agentName: this.agentName, content,
            result: { owner: { agentName: this.agentName, tabKey: this.ownerTabKey, sessionPath: this.sessionPath }, run: this.turnId, revision: snapshot.revision, snapshot },
        };
        this.pending = this.pending.then(async () => {
            if (!this.owner.memory || !this.sessionPath) throw new Error('missing frozen session');
            await this.owner.memory.appendSessionEvent(this.sessionPath, event);
        }).catch(() => {
            this.storageError = true;
            if (this.receipt) {
                this.receipt._loopPartialStorageError = true;
                const text = typeof this.receipt.content === 'string' ? this.receipt.content : '';
                const notice = t('chat.streaming.partial_storage_error');
                if (!text.includes(notice)) this.receipt.content = text.slice(0, 12000 - notice.length - 2) + '\n\n' + notice;
                this.owner.onChange?.(this.receipt);
            }
        });
    }

    persisted(): Promise<void> { return this.pending; }
}
