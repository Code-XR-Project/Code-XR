/**
 * What a benchmark run asks of the page (scripts/bench.mjs). The core opens the window with
 * `bench=1` and turns each `--codexr-bench-<name>=<value>` argument into `bench-<name>=<value>`
 * in the query (host.rs `bench_options`). Pure: unit-tested in Node.
 */
export interface BenchOptions {
    /** A benchmark run (`--codexr-bench`). */
    readonly bench: boolean;
    /**
     * O30 (#533) `--open-delay=<ms>`: how long after the explorer lists the folder the driver
     * clicks the file, as a person who looks around first would (0: at once).
     */
    readonly openDelayMs: number;
    /**
     * O30 (#533) `--warm-editor`: the page warms the editor up at idle (startup/editorWarmUp),
     * which a benchmark run skips otherwise so its numbers stay comparable with earlier builds.
     */
    readonly warmEditor: boolean;
}

/** The longest open delay taken: the driver's own step timeout is a minute. */
export const MAX_OPEN_DELAY_MS = 30_000;

/** Reads the options from the page's query string (`window.location.search`). */
export function benchOptions(search: string): BenchOptions {
    const query = new URLSearchParams(search);
    const bench = query.get('bench') === '1';
    if (!bench) {
        return { bench: false, openDelayMs: 0, warmEditor: false };
    }
    const delay = Number(query.get('bench-open-delay') ?? 0);
    const flag = query.get('bench-warm-editor');
    return {
        bench,
        openDelayMs: Number.isFinite(delay) && delay > 0 ? Math.min(Math.round(delay), MAX_OPEN_DELAY_MS) : 0,
        warmEditor: flag !== null && flag !== '0' && flag !== 'false',
    };
}
