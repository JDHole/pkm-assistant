import test from 'ava';
import { AudioRecorder } from './index.js';

interface FakeTrack {
    stopCalls: number;
    stop(): void;
}

interface FakeStream {
    tracks: FakeTrack[];
    getTracks(): FakeTrack[];
}

function createFakeStream(trackCount = 2): FakeStream {
    const tracks: FakeTrack[] = Array.from({ length: trackCount }, () => ({
        stopCalls: 0,
        stop() { this.stopCalls += 1; },
    }));
    return {
        tracks,
        getTracks() { return tracks; },
    };
}

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

interface EnvHandle {
    mediaRecorderCalls: number;
    lastRecorder: FakeMediaRecorderInstance | null;
    activeTimers: Set<number>;
    createdTimers: number;
}

interface FakeMediaRecorderInstance {
    stream: FakeStream;
    mimeType: string;
    state: 'inactive' | 'recording';
    ondataavailable: ((e: { data: Blob }) => void) | null;
    onstop: (() => void | Promise<void>) | null;
    onerror: ((e: unknown) => void) | null;
    startCalls: number;
    stopCalls: number;
    start(): void;
    stop(): void;
}

function setupAudioEnv(
    t: { teardown: (fn: () => void) => void },
    getUserMedia: () => Promise<FakeStream>,
): EnvHandle {
    const env: EnvHandle = {
        mediaRecorderCalls: 0,
        lastRecorder: null,
        activeTimers: new Set<number>(),
        createdTimers: 0,
    };

    const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const prevMediaRecorderDesc = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
    const prevSetInterval = window.setInterval;
    const prevClearInterval = window.clearInterval;

    let nextTimerId = 1;
    window.setInterval = ((() => {
        const id = nextTimerId++;
        env.createdTimers += 1;
        env.activeTimers.add(id);
        return id;
    }) as unknown) as typeof window.setInterval;

    window.clearInterval = ((id?: number) => {
        if (typeof id === 'number') env.activeTimers.delete(id);
    }) as typeof window.clearInterval;

    class FakeMediaRecorder implements FakeMediaRecorderInstance {
        static isTypeSupported(mime: string): boolean {
            return mime === 'audio/webm;codecs=opus';
        }
        stream: FakeStream;
        mimeType = 'audio/webm;codecs=opus';
        state: 'inactive' | 'recording' = 'inactive';
        ondataavailable: ((e: { data: Blob }) => void) | null = null;
        onstop: (() => void | Promise<void>) | null = null;
        onerror: ((e: unknown) => void) | null = null;
        startCalls = 0;
        stopCalls = 0;

        constructor(stream: FakeStream) {
            env.mediaRecorderCalls += 1;
            env.lastRecorder = this;
            this.stream = stream;
        }
        start() {
            this.startCalls += 1;
            this.state = 'recording';
        }
        stop() {
            this.stopCalls += 1;
            this.state = 'inactive';
            const handler = this.onstop;
            if (handler) queueMicrotask(() => { void handler(); });
        }
    }

    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: { mediaDevices: { getUserMedia } },
    });
    Object.defineProperty(globalThis, 'MediaRecorder', {
        configurable: true,
        writable: true,
        value: FakeMediaRecorder,
    });

    t.teardown(() => {
        window.setInterval = prevSetInterval;
        window.clearInterval = prevClearInterval;
        if (prevNavigatorDesc) Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
        else Reflect.deleteProperty(globalThis, 'navigator');
        if (prevMediaRecorderDesc) Object.defineProperty(globalThis, 'MediaRecorder', prevMediaRecorderDesc);
        else Reflect.deleteProperty(globalThis, 'MediaRecorder');
    });

    return env;
}

test.serial('POP-UI-02: cancel() before getUserMedia resolves stops tracks, leaves no timer, and creates no MediaRecorder', async t => {
    const gum = createDeferred<FakeStream>();
    const env = setupAudioEnv(t, () => gum.promise);
    let onCompleteCalls = 0;
    const errors: unknown[] = [];

    const recorder = new AudioRecorder({
        onComplete: () => { onCompleteCalls += 1; },
        onError: (e) => { errors.push(e); },
    });

    const startPromise = recorder.start();
    recorder.cancel();

    const stream = createFakeStream(2);
    gum.resolve(stream);
    await startPromise;

    t.deepEqual(stream.tracks.map(track => track.stopCalls), [1, 1]);
    t.is(env.activeTimers.size, 0);
    t.is(env.createdTimers, 0);
    t.is(recorder.recording, false);
    t.is(env.mediaRecorderCalls, 0);
    t.is(onCompleteCalls, 0);
    t.deepEqual(errors, []);
});

test.serial('POP-UI-02: cancel() after normal start stops tracks, clears timer, and skips onComplete', async t => {
    const gum = createDeferred<FakeStream>();
    const env = setupAudioEnv(t, () => gum.promise);
    let onCompleteCalls = 0;

    const recorder = new AudioRecorder({
        onComplete: () => { onCompleteCalls += 1; },
    });

    const startPromise = recorder.start();
    const stream = createFakeStream(2);
    gum.resolve(stream);
    await startPromise;

    t.is(recorder.recording, true);
    t.is(env.mediaRecorderCalls, 1);
    t.is(env.activeTimers.size, 1);

    recorder.cancel();
    await new Promise<void>(resolve => queueMicrotask(resolve));

    t.deepEqual(stream.tracks.map(track => track.stopCalls), [1, 1]);
    t.is(env.activeTimers.size, 0);
    t.is(recorder.recording, false);
    t.is(onCompleteCalls, 0);
});

test.serial('POP-UI-02: two rapid start() calls stop first pending stream and leave only second active', async t => {
    const firstGum = createDeferred<FakeStream>();
    const secondGum = createDeferred<FakeStream>();
    const queue = [firstGum.promise, secondGum.promise];
    const env = setupAudioEnv(t, () => queue.shift()!);

    const recorder = new AudioRecorder();
    const firstStart = recorder.start();
    const secondStart = recorder.start();

    const firstStream = createFakeStream(2);
    const secondStream = createFakeStream(2);

    firstGum.resolve(firstStream);
    await firstStart;

    t.deepEqual(firstStream.tracks.map(track => track.stopCalls), [1, 1]);
    t.is(env.mediaRecorderCalls, 0);
    t.is(recorder.recording, false);

    secondGum.resolve(secondStream);
    await secondStart;

    t.is(env.mediaRecorderCalls, 1);
    t.is(recorder.recording, true);
    t.is(env.activeTimers.size, 1);
    t.deepEqual(secondStream.tracks.map(track => track.stopCalls), [0, 0]);

    recorder.cancel();
    t.deepEqual(secondStream.tracks.map(track => track.stopCalls), [1, 1]);
    t.is(env.activeTimers.size, 0);
    t.is(recorder.recording, false);
});

test.serial('POP-UI-02: second start() after first resolved stops first stream before starting second', async t => {
    const firstGum = createDeferred<FakeStream>();
    const secondGum = createDeferred<FakeStream>();
    const queue = [firstGum.promise, secondGum.promise];
    const env = setupAudioEnv(t, () => queue.shift()!);
    let onCompleteCalls = 0;

    const recorder = new AudioRecorder({
        onComplete: () => { onCompleteCalls += 1; },
    });

    const firstStart = recorder.start();
    const firstStream = createFakeStream(2);
    firstGum.resolve(firstStream);
    await firstStart;

    t.is(recorder.recording, true);
    t.is(env.activeTimers.size, 1);

    const secondStart = recorder.start();
    t.deepEqual(firstStream.tracks.map(track => track.stopCalls), [1, 1]);
    t.is(env.activeTimers.size, 0);

    const secondStream = createFakeStream(2);
    secondGum.resolve(secondStream);
    await secondStart;
    await new Promise<void>(resolve => queueMicrotask(resolve));

    t.is(env.mediaRecorderCalls, 2);
    t.is(recorder.recording, true);
    t.is(env.activeTimers.size, 1);
    t.is(onCompleteCalls, 0);

    recorder.cancel();
    t.deepEqual(secondStream.tracks.map(track => track.stopCalls), [1, 1]);
    t.is(env.activeTimers.size, 0);
    t.is(recorder.recording, false);
});

test.serial('POP-UI-02: stop() during pending getUserMedia invalidates start, stops tracks, leaves no timer/MediaRecorder, and signals caller via onError', async t => {
    const gum = createDeferred<FakeStream>();
    const env = setupAudioEnv(t, () => gum.promise);
    let onCompleteCalls = 0;
    const errors: unknown[] = [];

    const recorder = new AudioRecorder({
        onComplete: () => { onCompleteCalls += 1; },
        onError: (e) => { errors.push(e); },
    });

    const startPromise = recorder.start();
    recorder.stop();

    // Caller UI receives immediate completion/error signal without waiting for getUserMedia.
    t.is(errors.length, 1);
    t.true(errors[0] instanceof Error);
    t.is(recorder.recording, false);

    // Second stop() while still idle/cancelled is a no-op (no duplicate error).
    recorder.stop();
    t.is(errors.length, 1);

    const stream = createFakeStream(2);
    gum.resolve(stream);
    await startPromise;

    t.deepEqual(stream.tracks.map(track => track.stopCalls), [1, 1]);
    t.is(env.activeTimers.size, 0);
    t.is(env.createdTimers, 0);
    t.is(recorder.recording, false);
    t.is(env.mediaRecorderCalls, 0);
    t.is(onCompleteCalls, 0);
    t.is(errors.length, 1);
});

test.serial('AudioRecorder: normal start() -> stop() invokes onComplete once with recorded Blob and releases resources', async t => {
    const gum = createDeferred<FakeStream>();
    const env = setupAudioEnv(t, () => gum.promise);
    const completed: Blob[] = [];
    const errors: unknown[] = [];

    const recorder = new AudioRecorder({
        onComplete: (blob) => { completed.push(blob); },
        onError: (e) => { errors.push(e); },
    });

    const startPromise = recorder.start();
    const stream = createFakeStream(2);
    gum.resolve(stream);
    await startPromise;

    t.is(recorder.recording, true);
    t.is(env.mediaRecorderCalls, 1);
    t.is(env.activeTimers.size, 1);

    env.lastRecorder!.ondataavailable?.({ data: new Blob(['audio-payload'], { type: 'audio/webm;codecs=opus' }) });
    recorder.stop();
    await new Promise<void>(resolve => queueMicrotask(resolve));

    t.is(completed.length, 1);
    t.true(completed[0] instanceof Blob);
    t.is(await completed[0].text(), 'audio-payload');
    t.is(completed[0].type, 'audio/webm;codecs=opus');
    t.deepEqual(stream.tracks.map(track => track.stopCalls), [1, 1]);
    t.is(env.activeTimers.size, 0);
    t.is(recorder.recording, false);
    t.deepEqual(errors, []);
});

test.serial('AudioRecorder: second start() after completed recording produces a second independent recording', async t => {
    const firstGum = createDeferred<FakeStream>();
    const secondGum = createDeferred<FakeStream>();
    const queue = [firstGum.promise, secondGum.promise];
    const env = setupAudioEnv(t, () => queue.shift()!);
    const completed: Blob[] = [];
    const errors: unknown[] = [];

    const recorder = new AudioRecorder({
        onComplete: (blob) => { completed.push(blob); },
        onError: (e) => { errors.push(e); },
    });

    // First recording
    const firstStart = recorder.start();
    const firstStream = createFakeStream(2);
    firstGum.resolve(firstStream);
    await firstStart;
    env.lastRecorder!.ondataavailable?.({ data: new Blob(['take-1']) });
    recorder.stop();
    await new Promise<void>(resolve => queueMicrotask(resolve));

    t.is(completed.length, 1);
    t.is(await completed[0].text(), 'take-1');
    t.deepEqual(firstStream.tracks.map(track => track.stopCalls), [1, 1]);
    t.is(env.activeTimers.size, 0);
    t.is(recorder.recording, false);

    // Second recording on the same recorder instance
    const secondStart = recorder.start();
    const secondStream = createFakeStream(2);
    secondGum.resolve(secondStream);
    await secondStart;
    env.lastRecorder!.ondataavailable?.({ data: new Blob(['take-2']) });
    recorder.stop();
    await new Promise<void>(resolve => queueMicrotask(resolve));

    t.is(completed.length, 2);
    t.is(await completed[1].text(), 'take-2');
    t.is(env.mediaRecorderCalls, 2);
    t.deepEqual(secondStream.tracks.map(track => track.stopCalls), [1, 1]);
    t.is(env.activeTimers.size, 0);
    t.is(recorder.recording, false);
    t.deepEqual(errors, []);
});

test.serial('POP-UI-02: getUserMedia rejection after cancel() does not invoke onError', async t => {
    const gum = createDeferred<FakeStream>();
    const env = setupAudioEnv(t, () => gum.promise);
    const errors: unknown[] = [];
    let onCompleteCalls = 0;

    const recorder = new AudioRecorder({
        onComplete: () => { onCompleteCalls += 1; },
        onError: (e) => { errors.push(e); },
    });

    const startPromise = recorder.start();
    recorder.cancel();

    gum.reject(new Error('Permission denied'));
    await startPromise;

    t.deepEqual(errors, []);
    t.is(onCompleteCalls, 0);
    t.is(env.mediaRecorderCalls, 0);
    t.is(env.activeTimers.size, 0);
    t.is(recorder.recording, false);
});
