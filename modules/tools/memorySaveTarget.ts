import { makeMemoryNoteFilename } from '../memory/index.js';

export type MemorySaveTarget =
    | { kind: 'ephemeral'; path: string }
    | { kind: 'persistent'; path: string; filename: string };

function rawString(value: unknown): string {
    return String(value);
}

export function memorySaveTarget(args: Record<string, unknown>, memory: { paths: { brain: string; brainNotes: string } }): MemorySaveTarget {
    if (args.ephemeral === true || String(args.ephemeral).toLowerCase() === 'true') {
        return { kind: 'ephemeral', path: memory.paths.brain };
    }
    const fact = rawString(args.fact ?? '').trim().slice(0, 1000);
    const name = rawString(args.name || fact.split(/\s+/).slice(0, 8).join(' ')).trim().slice(0, 160);
    const type = rawString(args.type || (fact ? 'user' : '')).trim().slice(0, 80);
    const filename = makeMemoryNoteFilename(type, name);
    return { kind: 'persistent', path: `${memory.paths.brainNotes}/${filename}`, filename };
}
