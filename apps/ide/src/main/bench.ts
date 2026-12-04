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

/** A benchmark run tells the renderer to start its driver (renderer/bench/benchDriver.ts). */
export function benchUrl(url: string, isBench: boolean): string {
    if (!isBench) {
        return url;
    }
    const parsed = new URL(url);
    parsed.searchParams.set(BENCH_QUERY_PARAMETER, '1');
    return parsed.toString();
}
