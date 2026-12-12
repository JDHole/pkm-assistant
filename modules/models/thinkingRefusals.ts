/**
 * `modules/models/thinkingRefusals.ts` - pamięć procesu: które modele odmówiły trybu myślenia.
 *
 * Dostawca (np. Ollama) odpowiada błędem, gdy żądanie niesie flagę myślenia, a model jej nie
 * obsługuje. `ChatModel` ponawia wtedy żądanie bez myślenia i zapisuje tu model, żeby kolejne
 * tury nie płaciły za odmowę. Wpis żyje do końca procesu; nie jest zapisywany na dysk.
 */
import type { ChatRequest } from './contracts.js';

const _odmowy = new Set<string>();

/** Klucz: dostawca + adres + model (ten sam model na innym hoście może mieć inne możliwości). */
export function kluczModelu(providerId: string, endpoint: string | undefined, modelId: string): string {
    return `${providerId}\n${endpoint ?? ''}\n${modelId}`;
}

export function modelOdmowilMyslenia(klucz: string): boolean {
    return _odmowy.has(klucz);
}

export function zapamietajOdmoweMyslenia(klucz: string): void {
    _odmowy.add(klucz);
}

/** Czy żądanie w ogóle prosi o myślenie (wtedy odmowa ma sens). */
export function zadaMyslenia(req: ChatRequest): boolean {
    return Boolean(req.thinking) || req.effort !== undefined;
}

/** Kopia żądania bez pól myślenia; oryginał zostaje nietknięty. */
export function bezMyslenia(req: ChatRequest): ChatRequest {
    const kopia: ChatRequest = { ...req };
    delete kopia.thinking;
    delete kopia.effort;
    return kopia;
}

export const __test__ = {
    reset(): void { _odmowy.clear(); },
};
