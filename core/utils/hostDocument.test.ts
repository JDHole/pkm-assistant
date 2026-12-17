import test from 'ava';
import { activeDoc, docOf, mainWindowDoc } from './hostDocument.js';

type Dyn = Record<string, unknown>;
const globals = globalThis as unknown as Dyn;

test.serial('docOf: węzeł z prawdziwym dokumentem oddaje ten dokument (okno popout)', t => {
    const popout = { marker: 'popout' } as unknown as Document;
    t.is(docOf({ ownerDocument: popout } as unknown as Node), popout);
});

/** Podstawia dokument okna głównego (goły AVA go nie ma) i oddaje przywrócenie. */
function withMainDocument(main: unknown): () => void {
    const had = Object.prototype.hasOwnProperty.call(globals, 'document');
    const previous = globals.document;
    globals.document = main;
    return () => { if (had) globals.document = previous; else delete globals.document; };
}

test.serial('docOf: atrapa zwracająca funkcję zamiast dokumentu i brak węzła schodzą do dokumentu okna', t => {
    const main = { marker: 'main' } as unknown as Document;
    const restore = withMainDocument(main);
    try {
        t.is(docOf({ ownerDocument: () => 'proxy' } as unknown as Node), main);
        t.is(docOf(null), main);
        t.is(docOf(undefined), main);
    } finally { restore(); }
});

test.serial('activeDoc: używa activeDocument, gdy host go udostępnia; bez niego dokument okna głównego', t => {
    const had = Object.prototype.hasOwnProperty.call(globals, 'activeDocument');
    const previous = globals.activeDocument;
    const focused = { marker: 'focused' } as unknown as Document;
    const main = { marker: 'main' } as unknown as Document;
    const restore = withMainDocument(main);
    try {
        delete globals.activeDocument;
        t.is(activeDoc(), main);
        globals.activeDocument = focused;
        t.is(activeDoc(), focused);
        t.is(mainWindowDoc(), main);
    } finally {
        restore();
        if (had) globals.activeDocument = previous; else delete globals.activeDocument;
    }
});
