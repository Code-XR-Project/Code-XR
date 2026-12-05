// #499: start-up loading. The idle wait the editor's and the terminal's chunks load after.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterIdle, IDLE_TIMEOUT_MS, type IdleHost } from '../src/renderer/startup/idle.ts';

const IDE_ROOT = path.resolve(import.meta.dirname, '..');
const read = (file: string): string => fs.readFileSync(path.join(IDE_ROOT, file), 'utf8');

function fakeHost(idle: boolean): IdleHost & { timers: Array<{ ms: number; run: () => void }>; idleCalls: Array<{ timeout: number | undefined; run: () => void }> } {
    const timers: Array<{ ms: number; run: () => void }> = [];
    const idleCalls: Array<{ timeout: number | undefined; run: () => void }> = [];
    return {
        timers,
        idleCalls,
        setTimeout: (run, ms) => timers.push({ ms, run }),
        ...(idle ? { requestIdleCallback: (run: () => void, options?: { timeout: number }) => idleCalls.push({ timeout: options?.timeout, run }) } : {}),
    };
}

describe('Start-up loading (#499)', () => {
    it('waits for the delay, then for an idle period where the engine has one', async () => {
        const host = fakeHost(true);
        let done = false;
        const waiting = afterIdle(200, host).then(() => { done = true; });
        assert.deepEqual(host.timers.map((timer) => timer.ms), [200]);
        host.timers[0]?.run();
        await Promise.resolve();
        assert.equal(done, false, 'not before the idle callback');
        assert.equal(host.idleCalls[0]?.timeout, IDLE_TIMEOUT_MS, 'never put off for long');
        host.idleCalls[0]?.run();
        await waiting;
        assert.equal(done, true);
    });

    it('goes on after the delay on WebKit, which has no requestIdleCallback', async () => {
        const host = fakeHost(false);
        const waiting = afterIdle(50, host);
        host.timers[0]?.run();
        await waiting;
        assert.equal(host.idleCalls.length, 0);
    });

    it('loads the editor and the terminal ahead without creating either', () => {
        const main = read('src/renderer/main.ts');
        const warmUp = main.slice(main.indexOf('// #499: what the first file and the first terminal need'), main.indexOf('// scripts/bench.mjs'));
        assert.ok(warmUp.length > 0 && warmUp.length < 2000);
        assert.match(warmUp, /editorModules\(\)/);
        assert.match(warmUp, /terminal\.preload\(\)/);
        assert.doesNotMatch(warmUp, /editorGroup\(\)|newTerminal|toggle\(\)/, 'modules only: no editor, model, worker or shell');
    });
});
