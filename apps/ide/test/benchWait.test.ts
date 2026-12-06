// #517: the benchmark's wait for a step: DOM mutations and animation frames, one timeout timer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { waitFor, type WaitHost } from '../src/renderer/bench/waitFor.ts';

const IDE_ROOT = path.resolve(import.meta.dirname, '..');

function fakeHost(): WaitHost & { mutate(): void; frame(): void; fireTimeout(): void; timers: number[]; observers: number; frames: Map<number, () => void>; cleared: number[] } {
    let observer: (() => void) | null = null;
    let next = 1;
    const frames = new Map<number, () => void>();
    const timeouts = new Map<number, () => void>();
    const host = {
        timers: [] as number[],
        observers: 0,
        frames,
        cleared: [] as number[],
        observe(onChange: () => void) {
            observer = onChange;
            host.observers += 1;
            return () => { observer = null; host.observers -= 1; };
        },
        requestAnimationFrame(run: () => void) { const id = next++; frames.set(id, run); return id; },
        cancelAnimationFrame(id: number) { frames.delete(id); },
        setTimeout(run: () => void, ms: number) { const id = next++; timeouts.set(id, run); host.timers.push(ms); return id; },
        clearTimeout(id: number) { timeouts.delete(id); host.cleared.push(id); },
        mutate() { observer?.(); },
        frame() { const pending = [...frames.entries()]; frames.clear(); for (const [, run] of pending) {run();} },
        fireTimeout() { for (const [id, run] of [...timeouts]) { timeouts.delete(id); run(); } },
    };
    return host;
}

describe('Benchmark wait (#517)', () => {
    it('answers at once when the step is already done, with no observer or timer', async () => {
        const host = fakeHost();
        assert.equal(await waitFor(() => true, 1000, host), true);
        assert.equal(host.observers, 0);
        assert.deepEqual(host.timers, []);
    });

    it('answers on the DOM change that makes the step ready, and cleans up', async () => {
        const host = fakeHost();
        let ready = false;
        const waiting = waitFor(() => ready, 60_000, host);
        assert.deepEqual(host.timers, [60_000], 'one timer: the timeout, never a polling loop');
        host.mutate();
        ready = true;
        host.mutate();
        assert.equal(await waiting, true);
        assert.equal(host.observers, 0, 'observer disconnected');
        assert.equal(host.frames.size, 0, 'no frame left pending');
        assert.equal(host.cleared.length, 1, 'timeout cleared');
    });

    it('answers on an animation frame when nothing in the DOM changed', async () => {
        const host = fakeHost();
        let ready = false;
        const waiting = waitFor(() => ready, 60_000, host);
        host.frame();
        host.frame();
        assert.equal(host.frames.size, 1, 'checks again on every frame');
        ready = true;
        host.frame();
        assert.equal(await waiting, true);
        assert.equal(host.timers.length, 1);
    });

    it('gives up at the timeout, and never answers twice', async () => {
        const host = fakeHost();
        let ready = false;
        let answers = 0;
        const waiting = waitFor(() => ready, 500, host).then((result) => { answers += 1; return result; });
        host.fireTimeout();
        ready = true;
        host.mutate();
        host.frame();
        assert.equal(await waiting, false);
        assert.equal(answers, 1);
        assert.equal(host.observers, 0);
    });

    it('is what the bench driver waits with, and reports the first line Monaco drew', () => {
        const driver = fs.readFileSync(path.join(IDE_ROOT, 'src/renderer/bench/benchDriver.ts'), 'utf8').replace(/\r\n/g, '\n');
        assert.doesNotMatch(driver, /setTimeout\(poll/);
        assert.match(driver, /waitFor\(ready, STEP_TIMEOUT_MS, browserWaitHost\(\)\)/);
        assert.match(driver, /editorFirstViewLineMs = startupMarkTime\('editor-first-view-line'\)/);
        assert.match(fs.readFileSync(path.join(IDE_ROOT, 'src-tauri/src/host.rs'), 'utf8').replace(/\r\n/g, '\n'), /spec\.label == MAIN_WINDOW \{\s*builder = builder\.background_throttling\(tauri::utils::config::BackgroundThrottlingPolicy::Disabled\)/);
    });
});
