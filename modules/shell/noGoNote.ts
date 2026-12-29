/**
 * „Wyślij do asystenta" i „Komentarz do Asystenta" nie wynoszą niczego z notatki w strefie No-Go. Reguła jest ta sama, co
 * dla otwartego pliku (`mayShowOpenFile` w czacie): `AccessGuard.isNoGoFor`, z wyjątkiem dla agenta z `admin_access`.
 */
import { Notice } from 'obsidian';
import type { TFile } from 'obsidian';
import { AccessGuard } from '../../core/index.js';
import { t } from '../../core/i18n/index.js';

/** Żywy plik Obsidiana, a nie sama ścieżka: po przeniesieniu notatki przy otwartym oknie `path` jest już nowy. */
export type SelectionNote = Pick<TFile, 'path'>;

type Recipient = Parameters<typeof AccessGuard.isNoGoFor>[0];

/** Zaznaczenie z edytora bez pliku (okno innej wtyczki) nie ma ścieżki, więc przechodzi tylko tam, gdzie strefa nic nie zmienia. */
export function maySeeNote(note: SelectionNote | null, agent: Recipient): boolean {
    return note?.path ? !AccessGuard.isNoGoFor(agent, note.path) : !AccessGuard.mayBeNoGoFor(agent);
}

/** `true` = żaden z adresatów nie może dostać tej notatki, a użytkownik już wie dlaczego. */
export function refuseNoGoNote(note: SelectionNote | null, recipients: readonly Recipient[]): boolean {
    if ((recipients.length ? recipients : [null]).some(agent => maySeeNote(note, agent))) return false;
    new Notice(t(note?.path ? 'security.no_go_note' : 'security.no_go_unknown_note'), 8000);
    return true;
}
