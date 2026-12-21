import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { benchOptions, MAX_OPEN_DELAY_MS } from '../src/renderer/bench/benchOptions.ts';
import { benchPageOptions, benchUrl } from '../src/main/bench.ts';
import { editorWarmUpWanted } from '../src/renderer/startup/editorWarmUpPolicy.ts';

describe('benchmark page options (O30, #533)', () => {
    it('are all off outside a benchmark run, whatever the query says', () => {
        assert.deepEqual(benchOptions('?locale=en&bench-open-delay=3000&bench-warm-editor=1'), { bench: false, openDelayMs: 0, warmEditor: false });
        assert.deepEqual(benchOptions(''), { bench: false, openDelayMs: 0, warmEditor: false });
    });

    it('reads the open delay and the warm-up flag the core passes on', () => {
        assert.deepEqual(benchOptions('?locale=en&bench=1'), { bench: true, openDelayMs: 0, warmEditor: false });
        assert.deepEqual(benchOptions('?bench=1&bench-open-delay=3000&bench-warm-editor=1'), { bench: true, openDelayMs: 3000, warmEditor: true });
        assert.equal(benchOptions('?bench=1&bench-warm-editor=0').warmEditor, false);
        assert.equal(benchOptions('?bench=1&bench-warm-editor=false').warmEditor, false);
    });

    it('takes no negative, broken or endless delay', () => {
        assert.equal(benchOptions('?bench=1&bench-open-delay=-5').openDelayMs, 0);
        assert.equal(benchOptions('?bench=1&bench-open-delay=soon').openDelayMs, 0);
        assert.equal(benchOptions('?bench=1&bench-open-delay=12.6').openDelayMs, 13);
        assert.equal(benchOptions('?bench=1&bench-open-delay=99999999').openDelayMs, MAX_OPEN_DELAY_MS);
    });
});

describe('editor warm-up policy (O30, #533)', () => {
    const person = { bench: false, warmEditor: false };
    it('warms the editor up in a normal window until an editor is asked for', () => {
        assert.equal(editorWarmUpWanted(person, false), true);
        assert.equal(editorWarmUpWanted(person, true), false, 'a file already opened: the real editor does the work');
    });

    it('skips it in a benchmark run unless --warm-editor asks', () => {
        assert.equal(editorWarmUpWanted({ bench: true, warmEditor: false }, false), false);
        assert.equal(editorWarmUpWanted({ bench: true, warmEditor: true }, false), true);
        assert.equal(editorWarmUpWanted({ bench: true, warmEditor: true }, true), false);
    });
});

describe('the benchmark URL the sidecar loads (O30, #533)', () => {
    const argv = ['node', 'index.cjs', '--codexr-bench', '--codexr-bench-open-delay=3000', '--codexr-bench-warm-editor', '--codexr-bench-=x', '--codexr-bench-a b', '--folder=/x'];
    it('carries the page options as the Rust core does, so the page is not loaded twice', () => {
        assert.deepEqual(benchPageOptions(argv), [['bench-open-delay', '3000'], ['bench-warm-editor', '1']]);
        // The same query, in the same order, as host.rs main_window_url (its unit test).
        assert.equal(new URL(benchUrl('codexr://app/index.html?locale=en', true, argv)).search, '?locale=en&bench=1&bench-open-delay=3000&bench-warm-editor=1');
        assert.equal(benchUrl('codexr://app/index.html?locale=en', false, argv), 'codexr://app/index.html?locale=en');
    });
});
