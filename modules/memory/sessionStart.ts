/** Początek rozmowy z nazwy jej pliku (`<agent>_YYYY-MM-DD_HH-mm.md`). Nazwa trzyma czas UTC. */
export function sessionStartedAt(fileName: string | null | undefined): Date | null {
    const match = String(fileName ?? '').match(/_(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})/);
    const date = match ? new Date(`${match[1]}T${match[2]}:${match[3]}:00Z`) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
}
