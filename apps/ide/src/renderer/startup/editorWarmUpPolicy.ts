import type { BenchOptions } from '../bench/benchOptions.ts';

/**
 * O30 (#533): whether the page warms the editor up at idle (editor/editorWarmUp.ts): a hidden
 * throwaway editor, drawn once and disposed, so JavaScriptCore (macOS), which keeps no code
 * cache across launches, has compiled the editor's widget and first render before the first
 * file opens instead of while it opens (about 250 ms + 400 ms on the audit's Mac).
 *
 * Never once an editor was asked for (a file opened, a session restored, a chat tab): the real
 * editor does the same work then, and a second one would only compete with it. A benchmark run
 * skips it unless `--warm-editor` asks, so its numbers stay comparable with earlier builds.
 */
export function editorWarmUpWanted(bench: Pick<BenchOptions, 'bench' | 'warmEditor'>, editorRequested: boolean): boolean {
    if (editorRequested) {
        return false;
    }
    return !bench.bench || bench.warmEditor;
}
