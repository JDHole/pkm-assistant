import { openInBrowser } from '../../../core/index.js';

/** Zużycie i limity planu; adres podaje dokumentacja OpenAI. */
export const CHATGPT_USAGE_URL = 'https://chatgpt.com/settings/usage';

export function openChatGptUsage(): void {
    openInBrowser(CHATGPT_USAGE_URL);
}
