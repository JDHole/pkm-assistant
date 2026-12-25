/**
 * Modele domyślne - JEDYNE miejsce z ich nazwami. Czytają je resolver (krok 4 drabinki), registry,
 * dostawcy i kreator pierwszego uruchomienia.
 *
 * Model domyślny musi być dostępny u dostawcy, przyjmować narzędzia i działać z dzisiejszym
 * kształtem żądania tej wtyczki. Lista wycofanych: `defaultModels.test.ts`.
 *
 * `ollama`: pusto, bo nie wiemy, co user ma zainstalowane i czy to przyjmuje narzędzia;
 * bez wyboru modelu resolver zwraca `null`.
 */
import type { ProviderId } from './contracts.js';

export const DEFAULT_MODELS: Readonly<Record<ProviderId, string>> = {
    anthropic: 'claude-sonnet-5-5',
    // Wyłączenie 2027-01-14; następca wymaga innego żądania (wydanie 2.7.2).
    openai: 'gpt-4o',
    // Nasze `thinkingBudget` tam działa: serwer mapuje je na `thinkingLevel` i dokłada ostrzeżenie
    // (https://aistudio.google.com/docs/whats-new-gemini-4-hydrogen).
    gemini: 'gemini-4-hydrogen',
    groq: 'openai/gpt-oss-120b',
    deepseek: 'deepseek-flash',
    open_router: '~anthropic/claude-sonnet-latest',
    ollama: '',
    lm_studio: 'default',
    xai: 'grok-4.7',
    chatgpt: 'gpt-6.2-sol',
};
