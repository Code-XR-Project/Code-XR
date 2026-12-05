/**
 * `--codexr-bench`: the window opens as it would for a person, with a folder
 * given by `--folder=`, but with no launch animation, no welcome tour, no
 * dependency install and no update check, so two runs do the same work. The
 * renderer's driver (renderer/bench/benchDriver.ts) opens a file and a
 * terminal and reports its timings; scripts/bench.mjs measures the rest
 * (time to that line, memory and CPU of the whole process tree) from outside,
 * so the numbers mean the same for any desktop shell.
 */
export const BENCH_FLAG = '--codexr-bench';
export const BENCH_RESULT_PREFIX = 'CODEXR_BENCH_RESULT ';
export const BENCH_QUERY_PARAMETER = 'bench';

/** The prefix of a benchmark run's options for its page (scripts/bench.mjs `--open-delay`, `--warm-editor`). */
export const BENCH_OPTION_PREFIX = '--codexr-bench-';

/**
 * O30 (#533): each `--codexr-bench-<name>[=<value>]` argument as `bench-<name>` and its value
 * (`1` with none), as the Rust core adds them to the URL it opens first (host.rs `bench_options`):
 * the two URLs must match, or the sidecar loads the page a second time.
 */
export function benchPageOptions(argv: readonly string[]): [string, string][] {
    return argv.flatMap((arg): [string, string][] => {
        if (!arg.startsWith(BENCH_OPTION_PREFIX)) {
            return [];
        }
        const option = arg.slice(BENCH_OPTION_PREFIX.length);
        const equals = option.indexOf('=');
        const name = equals === -1 ? option : option.slice(0, equals);
        const value = equals === -1 ? '1' : option.slice(equals + 1);
        return /^[A-Za-z0-9-]+$/.test(name) ? [[`bench-${name}`, value]] : [];
    });
}

/** A benchmark run tells the renderer to start its driver (renderer/bench/benchDriver.ts), with its options. */
export function benchUrl(url: string, isBench: boolean, argv: readonly string[] = []): string {
    if (!isBench) {
        return url;
    }
    const parsed = new URL(url);
    parsed.searchParams.set(BENCH_QUERY_PARAMETER, '1');
    for (const [name, value] of benchPageOptions(argv)) {
        parsed.searchParams.append(name, value);
    }
    return parsed.toString();
}
