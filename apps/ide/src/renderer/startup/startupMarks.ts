/**
 * #499: where the page's start-up goes, as `performance.mark`s the benchmark
 * driver reports (bench/benchDriver.ts, printed by scripts/bench.mjs). Imported
 * first by main.ts, so the first mark is the moment the entry chunk starts to
 * run; the navigation's own timings (index.html received, the entry script
 * received) come with them. Marks cost a few microseconds and are kept in every
 * run: nothing reads them outside a benchmark.
 */
export const STARTUP_MARK_PREFIX = 'codexr:';

export function startupMark(name: string): void {
    try {
        performance.mark(`${STARTUP_MARK_PREFIX}${name}`);
    } catch {
        // An engine without User Timing Level 3 marks still starts.
    }
}

/** `name@ms` per mark and navigation step, in time order (ms since the navigation started). */
export function startupTimeline(): string {
    const steps: Array<readonly [string, number]> = [];
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (navigation) {
        steps.push(['html-request', navigation.requestStart], ['html-received', navigation.responseEnd], ['dom-interactive', navigation.domInteractive]);
    }
    const entryScript = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
        .find((entry) => entry.initiatorType === 'script' && /\/assets\/index-[^/]*\.js$/.test(entry.name));
    if (entryScript) {
        steps.push(['entry-received', entryScript.responseEnd]);
    }
    for (const mark of performance.getEntriesByType('mark')) {
        if (mark.name.startsWith(STARTUP_MARK_PREFIX)) {
            steps.push([mark.name.slice(STARTUP_MARK_PREFIX.length), mark.startTime]);
        }
    }
    return steps
        .filter(([, at]) => at > 0)
        .sort((a, b) => a[1] - b[1])
        .map(([name, at]) => `${name}@${Math.round(at)}`)
        .join(' ');
}

startupMark('entry-start');
