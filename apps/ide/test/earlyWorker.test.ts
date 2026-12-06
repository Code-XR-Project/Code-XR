// O36 (#539): Monaco's editor worker, started ahead of its first request.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { earlyWorker, STOP_UNUSED_MS, type EarlyWorkerHost } from '../src/renderer/editor/earlyWorker.ts';

const IDE_ROOT = path.resolve(import.meta.dirname, '..');
const read = (file: string): string => fs.readFileSync(path.join(IDE_ROOT, file), 'utf8').replace(/\r\n/g, '\n');

interface FakeWorker { id: number; terminated: boolean }

function fakeHost(): EarlyWorkerHost<FakeWorker> & { created: FakeWorker[]; timers: { run: () => void; ms: number; cleared: boolean }[] } {
    const created: FakeWorker[] = [];
    const timers: { run: () => void; ms: number; cleared: boolean }[] = [];
    return {
        created,
        timers,
        create: () => {
            const worker = { id: created.length + 1, terminated: false };
            created.push(worker);
            return worker;
        },
        terminate: (worker) => { worker.terminated = true; },
        setTimeout: (run, ms) => { const timer = { run, ms, cleared: false }; timers.push(timer); return timer; },
        clearTimeout: (handle) => { (handle as { cleared: boolean }).cleared = true; },
    };
}

describe('The editor worker started early (#539)', () => {
    it('hands the worker started ahead to Monaco once, then creates new ones', () => {
        const host = fakeHost();
        const slot = earlyWorker(host);
        slot.start();
        assert.equal(host.created.length, 1);
        assert.equal(slot.waiting, true);
        assert.equal(slot.take(), host.created[0]);
        assert.equal(slot.waiting, false);
        assert.equal(host.timers[0]?.cleared, true, 'a worker handed over is never terminated here');
        // Monaco stops its worker after a while and asks again: a new one.
        assert.equal(slot.take().id, 2);
    });

    it('starts at most one, and none once Monaco has its worker', () => {
        const host = fakeHost();
        const slot = earlyWorker(host);
        slot.start();
        slot.start();
        assert.equal(host.created.length, 1);
        slot.take();
        slot.start();
        assert.equal(host.created.length, 1, 'idle and the first editor group may both ask');
    });

    it('creates the worker on demand when nothing started it', () => {
        const host = fakeHost();
        const slot = earlyWorker(host);
        assert.equal(slot.take().id, 1);
        assert.equal(host.timers.length, 0);
    });

    it('terminates a worker nobody took after Monaco\'s own idle time, and may start again', () => {
        const host = fakeHost();
        const slot = earlyWorker(host);
        slot.start();
        assert.equal(host.timers[0]?.ms, STOP_UNUSED_MS);
        host.timers[0]?.run();
        assert.equal(host.created[0]?.terminated, true);
        assert.equal(slot.waiting, false);
        assert.equal(slot.take().id, 2, 'never the terminated one');
    });

    it('is what MonacoEnvironment.getWorker returns, started at idle once Monaco is loaded and before the first editor is built', () => {
        const monaco = read('src/renderer/editor/monaco.ts');
        assert.match(monaco, /default:\s*\n\s*startupMarkOnce\('worker-requested:editor'\);\s*\n\s*return editorWorkerSlot\.take\(\);/);
        assert.doesNotMatch(monaco, /new EditorWorker\(/, 'no second path creating the editor worker');
        // The slot module stays tiny and free of Monaco itself, since the entry chunk imports it.
        const slot = read('src/renderer/editor/editorWorkerSlot.ts');
        assert.doesNotMatch(slot, /from 'monaco-editor'|from '\.\/monaco\.ts'/);
        const main = read('src/renderer/main.ts');
        const idle = main.slice(main.indexOf('void explorerListed'), main.indexOf('async function warmUpEditorIfWanted'));
        // After Monaco's chunks: started before them, its loading competed with theirs on WebKit.
        assert.ok(idle.indexOf('editorModules()') > 0 && idle.indexOf('startEditorWorkerEarly()') > idle.indexOf('editorModules()'), 'at idle, after Monaco\'s chunks');
        assert.ok(idle.indexOf('startEditorWorkerEarly()') < idle.indexOf('warmUpEditorIfWanted()'), 'before the throwaway editor');
        const group = main.slice(main.indexOf('editorsLoading ??= editorModules()'), main.indexOf('editors = createEditorGroup('));
        assert.match(group, /startEditorWorkerEarly\(\)/, 'and before the first editor group is built');
    });
});
