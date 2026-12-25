/**
 * Komunikat o uciętej odpowiedzi: co się stało i co z tym zrobić.
 * Trafia tylko na ekran. W rozmowie i w pliku sesji zostaje sam tekst modelu.
 */
import { PROVIDER_INFO, isLocalPlatform, resolveOutputLimit } from '../../models/index.js';
import type { ProviderId } from '../../models/index.js';
import { t } from '../../../core/i18n/index.js';
import type { RunAgentLoopResult } from '../../agent-loop/index.js';
import type { SettingsBag } from '../../../core/index.js';
import type { ChatError } from './errorTile.js';

interface CutOffTurn {
    platform: string;
    author?: { model: string };
    /** Tokeny ostatniej odpowiedzi według dostawcy; 0 = nie podał. */
    lastApiOutput: number;
}

export function cutOffNotice(cutOff: NonNullable<RunAgentLoopResult['cutOff']>, turn: CutOffTurn, settings: SettingsBag | null | undefined): ChatError {
    if (cutOff.cause === 'context') return { titleKey: 'chat.tile.cut_off', text: t('chat.cut_off.context') };
    const platform = PROVIDER_INFO[turn.platform as ProviderId]?.label ?? turn.platform;
    const limit = resolveOutputLimit({ settings, platform: turn.platform, modelId: turn.author?.model });
    // Lokalny serwer zgłasza ten sam powód, gdy skończyło się okno modelu. Większy limit nic by wtedy nie dał.
    const windowFull = limit !== undefined && isLocalPlatform(turn.platform) && turn.lastApiOutput > 0 && turn.lastApiOutput < limit;
    const own = Number(settings?.pkmAssistant?.maxTokens?.[turn.platform]) > 0;
    const field = own ? t('settings.max_tokens_platform', { platform }) : t('settings.max_tokens');
    const where = limit === undefined || windowFull
        ? t('chat.cut_off.where_server', { platform, field })
        : t('chat.cut_off.where', { limit, field });
    const what = cutOff.answer === 'partial' ? t('chat.cut_off.partial') : t('chat.cut_off.empty');
    return { titleKey: 'chat.tile.cut_off', text: `${what} ${where}` };
}
