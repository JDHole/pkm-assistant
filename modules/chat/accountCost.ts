/**
 * Czy model działa na abonamencie (logowanie zamiast klucza). Taki nie kosztuje za token, choć
 * nazywa się tak samo jak płatny z API, więc dziennik i linia kosztu nie mogą iść po samej nazwie.
 */
import { usesAccount } from '../models/index.js';

export function isOnAccount(model: unknown): boolean {
    const providerId = (model as { providerId?: unknown } | null | undefined)?.providerId;
    return typeof providerId === 'string' && usesAccount(providerId);
}
