import test from 'ava';
import { prepareUntrustedMarkdown } from './prepareUntrustedMarkdown.js';
import type { BlockedResource } from './prepareUntrustedMarkdown.js';

const fixtures: [string, string, string, BlockedResource[]][] = [
    ['image with title', '![a](https://x/a.png "tytuł")', '⟦pkm-zdalny-obraz:0⟧',
        [{ address: 'https://x/a.png', alt: 'a', image: true }]],
    ['angle destination', '![a](<https://x/a(b).png>)', '⟦pkm-zdalny-obraz:0⟧',
        [{ address: 'https://x/a(b).png', alt: 'a', image: true }]],
    ['balanced destination and nested alt', '![a [b]](https://x/a(b).png)', '⟦pkm-zdalny-obraz:0⟧',
        [{ address: 'https://x/a(b).png', alt: 'a [b]', image: true }]],
    ['reference forms', '![a][ReF] ![ref] ![REF][]\n\n[ref]: <https://x/i.png> "title"',
        '⟦pkm-zdalny-obraz:0⟧ ⟦pkm-zdalny-obraz:1⟧ ⟦pkm-zdalny-obraz:2⟧\n\n[ref]: <https://x/i.png> "title"', [
            { address: 'https://x/i.png', alt: 'a', image: true },
            { address: 'https://x/i.png', alt: 'ref', image: true },
            { address: 'https://x/i.png', alt: 'REF', image: true },
        ]],
    ['multiline reference', '> ![a][Foo   BAR]\n>\n> [foo bar]:\n>   <https://x/i.png>',
        '> ⟦pkm-zdalny-obraz:0⟧\n>\n> [foo bar]:\n>   <https://x/i.png>',
        [{ address: 'https://x/i.png', alt: 'a', image: true }]],
    ['multiline reference label', '![a][foo bar]\n\n[foo\nbar]: https://x/i.png',
        '⟦pkm-zdalny-obraz:0⟧\n\n[foo\nbar]: https://x/i.png',
        [{ address: 'https://x/i.png', alt: 'a', image: true }]],
    ['reference first definition wins', '![ref]\n\n[ref]: local.png\n[REF]: https://x/i.png',
        '![ref]\n\n[ref]: local.png\n[REF]: https://x/i.png', []],
    ['destination on following line after prose', 'prose\n[ref]: local.png\n\n[ref]:\n https://x/i.png\n\n![ref]',
        'prose\n[ref]: local.png\n\n[ref]:\n https://x/i.png\n\n⟦pkm-zdalny-obraz:0⟧',
        [{ address: 'https://x/i.png', alt: 'ref', image: true }]],
    ['Obsidian embed', '![[https://x/i.png|opis]]', '⟦pkm-zdalny-obraz:0⟧',
        [{ address: 'https://x/i.png', alt: 'opis', image: true }]],
    ['uppercase, tab and protocol-relative', '![A](HTTPS://X/i) ![B](ht\ttps://x/i) ![C](//x/i)',
        '⟦pkm-zdalny-obraz:0⟧ ⟦pkm-zdalny-obraz:1⟧ ⟦pkm-zdalny-obraz:2⟧', [
            { address: 'HTTPS://X/i', alt: 'A', image: true },
            { address: 'https://x/i', alt: 'B', image: true },
            { address: 'https://x/i', alt: 'C', image: true },
        ]],
    ['escaped punctuation and entities', '![a](&#104;ttps&colon;&sol;&sol;x/p?a=1&amp;b=2) ![b](https\\://x/i)',
        '⟦pkm-zdalny-obraz:0⟧ ⟦pkm-zdalny-obraz:1⟧', [
            { address: 'https://x/p?a=1&b=2', alt: 'a', image: true },
            { address: 'https://x/i', alt: 'b', image: true },
        ]],
    ['FTP and file', '![a](ftp://x/i) ![b](file:///x.png)', '⟦pkm-zdalny-obraz:0⟧ ⟦pkm-zdalny-obraz:1⟧', [
        { address: 'ftp://x/i', alt: 'a', image: true },
        { address: 'file:///x.png', alt: 'b', image: true },
    ]],
    ['image inside ordinary link', '[![a](https://x/i.png)](https://x)', '[⟦pkm-zdalny-obraz:0⟧](https://x)',
        [{ address: 'https://x/i.png', alt: 'a', image: true }]],
    ['plain raw image', '<IMG\nSRC="&#104;ttps&colon;//x/i" ALT="Pies &amp; kot">', '⟦pkm-zdalny-obraz:0⟧',
        [{ address: 'https://x/i', alt: 'Pies & kot', image: true }]],
    ['raw image with event', '<img src=https://x/i onload="f()">', '⟦pkm-zdalny-obraz:0⟧',
        [{ address: 'https://x/i', alt: '', image: false }]],
    ['raw image with srcset', '<img src="local.png" srcset="data:image/png;base64,aa 1x, https://x/i 2x">',
        '⟦pkm-zdalny-obraz:0⟧', [{ address: 'https://x/i', alt: '', image: false }]],
    ['picture and source', '<picture><source srcset="//x/i"></picture>', '&lt;picture>⟦pkm-zdalny-obraz:0⟧&lt;/picture>',
        [{ address: 'https://x/i', alt: '', image: false }]],
    ['video and track', '<video poster="https://x/p"><track src="https://x/t"></video>',
        '⟦pkm-zdalny-obraz:0⟧', [
            { address: 'https://x/p', alt: '', image: false },
        ]],
    ['CSS import and style URL', '<style>@import "https://x/s";</style><p style="background:URL(https://x/p)">',
        '⟦pkm-zdalny-obraz:0⟧⟦pkm-zdalny-obraz:1⟧', [
            { address: 'https://x/s', alt: '', image: false },
            { address: 'https://x/p', alt: '', image: false },
        ]],
    ['nested srcdoc', '<iframe srcdoc="<img src=https://x/i>"></iframe>',
        '⟦pkm-zdalny-obraz:0⟧', [{ address: 'https://x/i', alt: '', image: false }]],
    ['refresh', '<meta http-equiv=refresh content="0; URL=https://x/p">', '⟦pkm-zdalny-obraz:0⟧',
        [{ address: 'https://x/p', alt: '', image: false }]],
    ['SVG', '<svg><image href="https://x/i"/><use xlink:href="https://x/i.svg#p"/></svg>',
        '&lt;svg>⟦pkm-zdalny-obraz:0⟧⟦pkm-zdalny-obraz:1⟧&lt;/svg>', [
            { address: 'https://x/i', alt: '', image: false },
            { address: 'https://x/i.svg#p', alt: '', image: false },
        ]],
    ['incomplete HTML', '<img src="https://evil.example/x', '⟦pkm-zdalny-obraz:0⟧',
        [{ address: 'https://evil.example/x', alt: '', image: false }]],
    ['inline code', '`![a](https://x/i)` and `` <img src=https://x/i> ` ``',
        '`![a](https://x/i)` and `` <img src=https://x/i> ` ``', []],
    ['fenced and indented code', '```md\r\n![a](https://x/i)\r\n```\r\n\r\n~~~\n<img src=https://x/i>\n~~~\n\n    ![b](//x/i)\n\t<img src=//x/i>',
        '```md\r\n![a](https://x/i)\r\n```\r\n\r\n~~~\n<img src=https://x/i>\n~~~\n\n    ![b](//x/i)\n\t<img src=//x/i>', []],
    ['quoted and list fences', '> ```\n> ![a](https://x/i)\n> ```\n\n- ~~~\n  <img src=https://x/i>\n  ~~~',
        '> ```\n> ![a](https://x/i)\n> ```\n\n- ~~~\n  <img src=https://x/i>\n  ~~~', []],
    ['indent in a paragraph', 'tekst\n    ![a](https://x/i)', 'tekst\n    ⟦pkm-zdalny-obraz:0⟧',
        [{ address: 'https://x/i', alt: 'a', image: true }]],
    ['literal backticks in a raw HTML block', '<div>\n`<img src=https://x/i>`\n</div>',
        '<div>\n`⟦pkm-zdalny-obraz:0⟧`\n</div>', [{ address: 'https://x/i', alt: '', image: true }]],
    ['quote markers inside a raw block', '<div>\n> `<img src=https://x/i>`\n</div>',
        '<div>\n> `⟦pkm-zdalny-obraz:0⟧`\n</div>', [{ address: 'https://x/i', alt: '', image: true }]],
    ['container prefixes in Markdown and HTML', '> ![a](\n>   https://x/i)\n\n> <img\n> src="//x/j">',
        '> ⟦pkm-zdalny-obraz:0⟧\n\n> ⟦pkm-zdalny-obraz:1⟧', [
            { address: 'https://x/i', alt: 'a', image: true },
            { address: 'https://x/j', alt: '', image: true },
        ]],
    ['a backtick in an ordinary link cannot shield an image', '[link](https://x/`p) ![a](https://x/i) `',
        '[link](https://x/`p) ⟦pkm-zdalny-obraz:0⟧ `', [{ address: 'https://x/i', alt: 'a', image: true }]],
    ['a backtick in an autolink cannot shield an image', '<https://x/`p> ![a](https://x/i) `',
        '<https://x/`p> ⟦pkm-zdalny-obraz:0⟧ `', [{ address: 'https://x/i', alt: 'a', image: true }]],
    ['local images and ordinary links', '![[plik.png]] ![a](obraz.png) ![b](app://local/i) ![c](capacitor://localhost/i) ![d](data:image/png;base64,aa) ![e](blob:app://local/id) <img src="obraz.png"> [t](https://x)',
        '![[plik.png]] ![a](obraz.png) ![b](app://local/i) ![c](capacitor://localhost/i) ![d](data:image/png;base64,aa) ![e](blob:app://local/id) <img src="obraz.png"> [t](https://x)', []],
    ['local raw image with unsafe attribute', '<img src="obraz.png" onload="f()">',
        '&lt;img src="obraz.png" onload="f()">', []],
    ['no changes', '  Żółć &amp; i **tekst**.\r\n\r\n[t](https://x)\n',
        '  Żółć &amp; i **tekst**.\r\n\r\n[t](https://x)\n', []],
    ['forged literal and entity marker', '⟦pkm-zdalny-obraz:0⟧ &lobrk;pkm-zdalny-obraz:0⟧ ![a](https://x/i)',
        '〔pkm-zdalny-obraz:0⟧ 〔pkm-zdalny-obraz:0⟧ ⟦pkm-zdalny-obraz:0⟧',
        [{ address: 'https://x/i', alt: 'a', image: true }]],
    ['forged marker in an autolink label', '<https://x/⟦pkm-zdalny-obraz:0⟧> ![a](https://x/i)',
        '<https://x/〔pkm-zdalny-obraz:0⟧> ⟦pkm-zdalny-obraz:0⟧',
        [{ address: 'https://x/i', alt: 'a', image: true }]],
    ['same URL twice', '![a](https://x/i) ![b](https://x/i)', '⟦pkm-zdalny-obraz:0⟧ ⟦pkm-zdalny-obraz:1⟧', [
        { address: 'https://x/i', alt: 'a', image: true },
        { address: 'https://x/i', alt: 'b', image: true },
    ]],
    ['generic resource attributes',
        '<div background=//x/a><p poster=//x/p><span srcset=//x/s><b src=//x/b><i data=//x/d><em xlink:href=//x/e>',
        '⟦pkm-zdalny-obraz:0⟧⟦pkm-zdalny-obraz:1⟧⟦pkm-zdalny-obraz:2⟧⟦pkm-zdalny-obraz:3⟧⟦pkm-zdalny-obraz:4⟧⟦pkm-zdalny-obraz:5⟧', [
            { address: 'https://x/a', alt: '', image: false },
            { address: 'https://x/p', alt: '', image: false },
            { address: 'https://x/s', alt: '', image: false },
            { address: 'https://x/b', alt: '', image: false },
            { address: 'https://x/d', alt: '', image: false },
            { address: 'https://x/e', alt: '', image: false },
        ]],
    ['remaining raw resource tags',
        '<audio src=//x/a><frame src=//x/f><embed src=//x/e><object data=//x/d><link href=//x/l><script src=//x/s><input src=//x/i><body background=//x/b><table background=//x/t><td background=//x/c><th background=//x/h><base href=//x/z>',
        '⟦pkm-zdalny-obraz:0⟧⟦pkm-zdalny-obraz:1⟧⟦pkm-zdalny-obraz:2⟧⟦pkm-zdalny-obraz:3⟧⟦pkm-zdalny-obraz:4⟧⟦pkm-zdalny-obraz:5⟧⟦pkm-zdalny-obraz:6⟧⟦pkm-zdalny-obraz:7⟧⟦pkm-zdalny-obraz:8⟧⟦pkm-zdalny-obraz:9⟧⟦pkm-zdalny-obraz:10⟧⟦pkm-zdalny-obraz:11⟧', [
            { address: 'https://x/a', alt: '', image: false },
            { address: 'https://x/f', alt: '', image: false },
            { address: 'https://x/e', alt: '', image: false },
            { address: 'https://x/d', alt: '', image: false },
            { address: 'https://x/l', alt: '', image: false },
            { address: 'https://x/s', alt: '', image: false },
            { address: 'https://x/i', alt: '', image: false },
            { address: 'https://x/b', alt: '', image: false },
            { address: 'https://x/t', alt: '', image: false },
            { address: 'https://x/c', alt: '', image: false },
            { address: 'https://x/h', alt: '', image: false },
            { address: 'https://x/z', alt: '', image: false },
        ]],
];

test('K5-01: preprocessing preserves literal Markdown and records blocked resources', t => {
    for (const [label, input, markdown, blocked] of fixtures) {
        t.deepEqual(prepareUntrustedMarkdown(input), { markdown, blocked }, label);
    }
});

test('K5-01: prepared Markdown is idempotent and keeps its resource table', t => {
    const prepared = prepareUntrustedMarkdown('![a](https://x/i)');
    t.deepEqual(prepareUntrustedMarkdown(prepared), {
        markdown: '⟦pkm-zdalny-obraz:0⟧',
        blocked: [{ address: 'https://x/i', alt: 'a', image: true }],
    });
});

const pairedCases: [string, string, string, BlockedResource[]][] = [
    ['fallback and following text', '<video src="https://x/v.mp4">tekst zastępczy</video> dalej',
        '⟦pkm-zdalny-obraz:0⟧ dalej', [{ address: 'https://x/v.mp4', alt: '', image: false }]],
    ['uppercase closing with space', '<VIDEO src="https://x/v">a</VIDEO > koniec',
        '⟦pkm-zdalny-obraz:0⟧ koniec', [{ address: 'https://x/v', alt: '', image: false }]],
    ['audio with source', '<audio src="https://x/a"><source src="https://x/s"></audio>',
        '⟦pkm-zdalny-obraz:0⟧', [{ address: 'https://x/a', alt: '', image: false }]],
    ['nested video', '<video src="https://x/a">a<video src="https://x/b">b</video>c</video> dalej',
        '⟦pkm-zdalny-obraz:0⟧ dalej', [{ address: 'https://x/a', alt: '', image: false }]],
    ['blank line stops search', '<video src="https://x/v">a\n\n</video>',
        '⟦pkm-zdalny-obraz:0⟧a\n\n&lt;/video>', [{ address: 'https://x/v', alt: '', image: false }]],
    ['quoted video', '> <video src="https://x">a</video>',
        '> ⟦pkm-zdalny-obraz:0⟧', [{ address: 'https://x', alt: '', image: false }]],
    ['orphan close', '</video>', '&lt;/video>', []],
    ['fenced video', '```\n<video src="https://x">a</video>\n```',
        '```\n<video src="https://x">a</video>\n```', []],
    ['multiline quoted video', '> <video src="https://x">\n> a\n> </video> dalej',
        '> ⟦pkm-zdalny-obraz:0⟧ dalej', [{ address: 'https://x', alt: '', image: false }]],
    ['list video', '- <video src="https://x">a</video> dalej',
        '- ⟦pkm-zdalny-obraz:0⟧ dalej', [{ address: 'https://x', alt: '', image: false }]],
];

for (const [label, input, markdown, blocked] of pairedCases) {
    test(`B1: ${label}`, t => {
        t.deepEqual(prepareUntrustedMarkdown(input), { markdown, blocked });
    });
}
