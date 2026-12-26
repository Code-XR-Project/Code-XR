import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FunctionMetricsTracker } from '@codexr/core/metrics/functionMetricsTracker';
import type { FunctionMetricsSnapshot } from '@codexr/core/metrics/functionMetrics';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import type { WebContents } from '../src/main/host/desktop.ts';
import { FunctionMetricsService } from '../src/main/problems/functionMetricsService.ts';
import type { PythonEnvironmentService } from '../src/main/python/pythonEnvironment.ts';

const fn = (name: string, complexity: number) => ({ functionName: name, lineStart: 1, lineEnd: 4, lineCount: 4, complexity, parameters: 1 });
const settle = (ms = 0) => new Promise((done) => setTimeout(done, ms));

describe('the shared function metrics tracker (#173, #178)', () => {
    it('measures a folder, re-measures a changed file and drops an old folder', async () => {
        const calls: string[] = [];
        const answers = new Map<string, unknown>([
            ['/p:directory', [{ relativePath: 'a.py', functions: [fn('run', 12)] }, { relativePath: 'b.py', functions: [fn('x', 1)] }]],
            ['/p/a.py:file', [{ relativePath: 'a.py', functions: [fn('run', 3)] }]],
        ]);
        const seen: (FunctionMetricsSnapshot | null)[] = [];
        const tracker = new FunctionMetricsTracker(async (target, kind) => {
            calls.push(`${target}:${kind}`);
            return answers.get(`${target}:${kind}`) ?? [];
        }, { onChange: (snapshot) => seen.push(snapshot) });

        tracker.analyse('/p');
        await settle();
        assert.deepEqual(tracker.snapshot?.files.map((file) => file.path), ['a.py', 'b.py']);
        assert.ok(tracker.knows('/p', 'a.py') && !tracker.knows('/q', 'a.py'));

        tracker.fileChanged('/q', 'a.py', '/q/a.py');
        tracker.fileChanged('/p', 'a.py', '/p/a.py');
        tracker.fileChanged('/p', 'a.py', '/p/a.py');
        await settle(450);
        assert.deepEqual(calls, ['/p:directory', '/p/a.py:file']);
        assert.equal(tracker.snapshot?.files[0]?.functions[0]?.complexity, 3);

        tracker.clear();
        assert.equal(tracker.snapshot, null);
        assert.equal(seen.length, 3);
        assert.equal(seen.at(-1), null);
    });

    it('ignores the answer of a run the folder outlived', async () => {
        let release: (value: unknown) => void = () => undefined;
        const seen: (FunctionMetricsSnapshot | null)[] = [];
        const tracker = new FunctionMetricsTracker(() => new Promise((done) => { release = done; }), { onChange: (snapshot) => seen.push(snapshot) });
        tracker.analyse('/old');
        tracker.clear();
        release([{ relativePath: 'a.py', functions: [fn('run', 1)] }]);
        await settle();
        assert.equal(tracker.snapshot, null);
        assert.deepEqual(seen, [null]);
    });

    it('in the IDE, a folder that is moved and a new file keep their metrics, and what is gone loses them', async () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'codexr-moved-')));
        const write = (path: string): void => {
            mkdirSync(dirname(join(root, path)), { recursive: true });
            writeFileSync(join(root, path), 'def run(): pass\n');
        };
        const calls: string[] = [];
        let whole = ['lib/a.py', 'lib/b.py', 'c.py'];
        const python = {
            functionMetrics: async (target: string, kind: string) => {
                calls.push(kind === 'file' ? relative(root, target).split(sep).join('/') : kind);
                return (kind === 'file' ? [relative(root, target).split(sep).join('/')] : whole).map((relativePath) => ({ relativePath, functions: [fn('run', 1)] }));
            },
        } as unknown as PythonEnvironmentService;
        const service = new FunctionMetricsService(python);
        const contents = { id: 1, isDestroyed: () => false, send: () => undefined } as unknown as WebContents;
        const measured = (): string[] => (service.snapshot(contents)?.files ?? []).map((file) => file.path).sort();
        try {
            whole.forEach(write);
            write('docs/conf.py');
            service.analyse(contents, root);
            await settle();
            calls.length = 0;

            // Moved to a folder that the explorer shows: both names are told, each with the folder that lists it.
            renameSync(join(root, 'lib'), join(root, 'docs', 'lib'));
            whole = ['c.py', 'docs/lib/a.py', 'docs/lib/b.py'];
            service.pathsChanged(contents, root, ['', 'docs', 'docs/lib', 'lib']);
            await settle(700);
            assert.deepEqual(measured(), whole);
            assert.ok(!calls.includes('docs/conf.py'), 'the folder that lists a new one is not new');

            // To one that it does not show: only the old name is told.
            calls.length = 0;
            renameSync(join(root, 'docs', 'lib'), join(root, 'hidden'));
            whole = ['c.py', 'hidden/a.py', 'hidden/b.py'];
            service.pathsChanged(contents, root, ['docs', 'docs/lib']);
            await settle(700);
            assert.deepEqual([measured(), calls], [whole, ['directory']]);

            calls.length = 0;
            write('new.py');
            write('notes.txt');
            rmSync(join(root, 'c.py'));
            service.pathsChanged(contents, root, ['', 'c.py', 'new.py', 'notes.txt', 'node_modules']);
            await settle(700);
            assert.deepEqual([measured(), calls], [['hidden/a.py', 'hidden/b.py', 'new.py'], ['new.py']]);

            // The save of a file in a folder that no analysis reads.
            write('bin/tool.py');
            service.fileSaved(contents, root, 'bin/tool.py', join(root, 'bin', 'tool.py'));
            service.fileSaved(contents, root, 'new.py', join(root, 'new.py'));
            await settle(700);
            assert.deepEqual([measured(), calls], [['hidden/a.py', 'hidden/b.py', 'new.py'], ['new.py', 'new.py']]);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('measures the saved files also when the changes on disk cannot be read', async () => {
        const calls: string[] = [];
        const warned: string[] = [];
        const tracker = new FunctionMetricsTracker(async (target, kind) => {
            calls.push(`${target}:${kind}`);
            return [{ relativePath: 'a.py', functions: [fn('run', 1)] }];
        }, { onChange() {}, readChanges: () => Promise.reject(new Error('gone')), onLog: (level, message) => { if (level === 'warn') { warned.push(message); } } });
        tracker.analyse('/p');
        await settle();
        tracker.pathChanged('/p', 'lib');
        tracker.fileChanged('/p', 'a.py', '/p/a.py');
        await settle(450);
        assert.deepEqual([calls, warned.length], [['/p:directory', '/p/a.py:file'], 1]);
    });

    it('measures a folder once at a time when many files change again and again', async () => {
        let running = 0;
        let most = 0;
        let runs = 0;
        const tracker = new FunctionMetricsTracker(async () => {
            runs += 1;
            running += 1;
            most = Math.max(most, running);
            await settle(900);
            running -= 1;
            return [{ relativePath: 'a.py', functions: [fn('run', runs)] }];
        }, { onChange: () => undefined });
        tracker.analyse('/p');
        for (const _burst of [1, 2, 3]) {
            for (let index = 0; index < 30; index += 1) {
                tracker.fileChanged('/p', `f${index}.py`, `/p/f${index}.py`);
            }
            await settle(450);
        }
        await settle(2500);
        assert.equal(most, 1, `${most} runs over the folder at once`);
        assert.equal(running, 0);
        assert.equal(tracker.snapshot?.files[0]?.functions[0]?.complexity, runs, 'the last run saw every change');
    });
});
