import test from 'ava';
import 'obsidian';
import { makeNoticeRoom } from './noticeRoom.js';

function screen(bar: { left: number; right: number; top: number; bottom: number }) {
    const classes = new Set<string>(), style = new Map<string, string>(), observers: Array<() => void> = [];
    class ResizeObserver { constructor(callback: () => void) { observers.push(callback); } observe() {} disconnect() { observers.length = 0; } }
    const before = globalThis.ResizeObserver;
    Object.assign(globalThis, { ResizeObserver });
    const doc = {
        body: { classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) },
            style: { setProperty: (name: string, value: string) => style.set(name, value), removeProperty: (name: string) => style.delete(name) } },
        defaultView: Object.assign(new EventTarget(), { innerWidth: 1440, innerHeight: 900 }),
    };
    const rect = { ...bar }, root = { ownerDocument: doc };
    const release = makeNoticeRoom(root as never, { getBoundingClientRect: () => ({ ...rect, width: rect.right - rect.left }) } as never);
    Object.assign(globalThis, { ResizeObserver: before });
    return { rect, release, resize: () => observers.forEach(call => call()), state: () => [[...classes], [...style.values()]] };
}

test.serial('dymki zaczynają się pod paskiem czatu, gdy ten stoi w ich rogu, a poza nim i po zamknięciu zostają na swoim miejscu', t => {
    const s = screen({ left: 1140, right: 1440, top: 40, bottom: 78 });
    s.resize();
    t.deepEqual(s.state(), [['pkm-notices-below-chat'], ['78px']]);
    Object.assign(s.rect, { left: 300, right: 700 });
    s.resize();
    t.deepEqual(s.state(), [[], []]);
    Object.assign(s.rect, { left: 1140, right: 1440 });
    s.resize();
    Object.assign(s.rect, { left: 0, right: 0, bottom: 0 }); // zwinięty panel boczny
    s.resize();
    t.deepEqual(s.state(), [[], []]);
    Object.assign(s.rect, { left: 1140, right: 1440, bottom: 78 });
    s.resize();
    s.release();
    t.deepEqual(s.state(), [[], []]);
});
