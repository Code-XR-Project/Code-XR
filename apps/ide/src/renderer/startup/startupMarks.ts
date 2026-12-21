/**
 * #499: where the page's start-up goes, as `performance.mark`s the benchmark
 * driver reports (bench/benchDriver.ts, printed by scripts/bench.mjs). Imported
 * first by main.ts, so the first mark is the moment the entry chunk starts to
 * run; the navigation's own timings (index.html received, the entry script
 * received) come with them. Marks cost a few microseconds and are kept in every
 * run: nothing reads them outside a benchmark.
 *
 * In a benchmark page (`bench=1`) it also records what can hold a page back
 * without any code of ours running: the window losing or gaining the focus or
 * its visibility, fonts loading, and a 50 ms timer firing late (the main thread
 * blocked, or timers throttled). With `startupMarkFrame` (a frame against a
 * task after a step) they tell a page doing work from a page the engine is not
 * running or drawing (a macOS window that is not key, an app in the background).
 */
export const STARTUP_MARK_PREFIX = 'codexr:';

/** Steps with a time of their own (a stall starts before it is seen), merged into the timeline. */
const extraSteps: Array<readonly [string, number]> = [];
const markedOnce = new Set<string>();

export function startupMark(name: string): void {
    try {
        performance.mark(`${STARTUP_MARK_PREFIX}${name}`);
    } catch {
        // An engine without User Timing Level 3 marks still starts.
    }
}

/** A mark set the first time only (the first model, the first layout, each worker's first message). */
export function startupMarkOnce(name: string): void {
    if (!markedOnce.has(name)) {
        markedOnce.add(name);
        startupMark(name);
    }
}

/**
 * Marks the next animation frame (`<name>+frame`) and the next task (`<name>+task`) after a step,
 * the first time only. A frame far behind the task means the page is not being drawn (Monaco
 * renders its lines in an animation frame), not that it is busy.
 */
export function startupMarkFrame(name: string): void {
    if (markedOnce.has(`${name}+frame`)) {
        return;
    }
    markedOnce.add(`${name}+frame`);
    requestAnimationFrame(() => startupMark(`${name}+frame`));
    setTimeout(() => startupMark(`${name}+task`), 0);
}

/** #517: when a mark was first set (`performance.now()` clock), or undefined. */
export function startupMarkTime(name: string): number | undefined {
    return performance.getEntriesByName(`${STARTUP_MARK_PREFIX}${name}`, 'mark')[0]?.startTime;
}

/** A step at a time measured by the caller (`performance.now()` clock). */
export function startupStep(name: string, at: number): void {
    extraSteps.push([name, at]);
}

/** `name@ms` per mark and navigation step, in time order (ms since the navigation started). */
export function startupTimeline(): string {
    const steps: Array<readonly [string, number]> = [...extraSteps];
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

/** How late a 50 ms timer may fire before it is reported (the main thread blocked, or timers throttled). */
const STALL_MS = 150;
const WATCH_INTERVAL_MS = 50;
/** The watch ends on its own: the start-up is over by then, and an idle page keeps no timer. */
const WATCH_FOR_MS = 20_000;

/** Bench pages only: focus, visibility and main-thread stalls, as steps of the timeline. */
function watchBenchPage(): void {
    const focus = (): string => `${document.visibilityState}${document.hasFocus() ? '+focus' : ''}`;
    startupMark(`start:${focus()}`);
    document.addEventListener('visibilitychange', () => startupMark(`visibility:${document.visibilityState}`));
    window.addEventListener('focus', () => startupMark('window-focus'));
    window.addEventListener('blur', () => startupMark('window-blur'));
    // Monaco measures its font when the editor is created and again once fonts finish loading.
    document.fonts.addEventListener('loading', () => startupMark('fonts-loading'));
    document.fonts.addEventListener('loadingdone', (event) => {
        for (const face of (event as FontFaceSetLoadEvent).fontfaces) {
            startupMark(`font-loaded:${face.family.replace(/["'\s]/g, '')}`);
        }
    });
    const started = performance.now();
    let last = started;
    const tick = (): void => {
        const now = performance.now();
        const late = now - last - WATCH_INTERVAL_MS;
        if (late > STALL_MS) {
            startupStep(`timer-gap-${Math.round(now - last)}ms`, last);
        }
        last = now;
        if (now - started < WATCH_FOR_MS) {
            window.setTimeout(tick, WATCH_INTERVAL_MS);
        }
    };
    window.setTimeout(tick, WATCH_INTERVAL_MS);
}

startupMark('entry-start');
try {
    if (new URLSearchParams(window.location.search).get('bench') === '1') {
        watchBenchPage();
    }
} catch {
    // Not a window (a test importing the module): nothing to watch.
}
