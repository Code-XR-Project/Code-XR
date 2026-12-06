import type { BenchReport, CodeXRApi } from '../../shared/api.ts';
import { startupMarkTime, startupStep, startupTimeline } from '../startup/startupMarks.ts';
import { waitFor, type WaitHost } from './waitFor.ts';
import { benchOptions } from './benchOptions.ts';

/**
 * The renderer half of a benchmark run (`--codexr-bench`, query `bench=1`).
 * It drives the window the way a person starts a session: wait for the
 * explorer to list the folder, open a file in Monaco, open the terminal,
 * then hands its timings to the host. It lives in the renderer, not in the
 * host, so the same steps are timed whatever the desktop shell is.
 */
export interface BenchHooks {
    readonly api: Pick<CodeXRApi, 'app'>;
    toggleTerminal(): void;
}

const STEP_TIMEOUT_MS = 60_000;
/** A file every folder the bench opens has at its root (scripts/bench.mjs opens a Node project). */
const BENCH_FILE = 'package.json';

export function startBenchIfRequested(hooks: BenchHooks): void {
    const options = benchOptions(window.location.search);
    if (!options.bench) {
        return;
    }
    void runBench(hooks, options.openDelayMs);
}

async function runBench(hooks: BenchHooks, openDelayMs: number): Promise<void> {
    const failures: string[] = [];
    const visibility = (): string => `${document.visibilityState}${document.hasFocus() ? '+focus' : ''}`;
    const visibleAtStart = visibility();
    const step = async (name: string, ready: () => boolean): Promise<number> => {
        if (await waitFor(ready, STEP_TIMEOUT_MS, browserWaitHost())) {
            return performance.now();
        }
        failures.push(`${name} not ready after ${STEP_TIMEOUT_MS / 1000}s`);
        // On the shell's log at once: a run that never reports still says where it stopped.
        const explorer = document.querySelector('[data-testid="explorer-tree"]');
        console.error(`[codexr bench] ${name} not ready after ${STEP_TIMEOUT_MS / 1000}s; explorer: ${explorer ? `${explorer.childElementCount} children, rows ${[...explorer.querySelectorAll<HTMLElement>('[data-path]')].map((row) => row.dataset['path']).slice(0, 15).join(', ')}` : 'absent'}; page: ${(document.body.innerText ?? '').replace(/\s+/g, ' ').slice(0, 600)}`);
        return -1;
    };
    const explorerRow = (): HTMLElement | null => document.querySelector(`[data-testid="explorer-tree"] [data-path="${BENCH_FILE}"]`);
    probeJsSpeed();
    const workbenchReadyMs = await step('explorer', () => explorerRow() !== null);
    probeJsSpeed();
    // O30 (#533) `--open-delay`: a person who opens the file a while after the explorer appears.
    if (openDelayMs > 0) {
        await new Promise((resolve) => window.setTimeout(resolve, openDelayMs));
    }
    const clickedAt = performance.now();
    explorerRow()?.click();
    const editorReadyMs = await step('editor', () => !!document.querySelector(`.editor-tab[data-path="${BENCH_FILE}"]`) && !!document.querySelector('.monaco-editor .view-line'));
    probeJsSpeed();
    hooks.toggleTerminal();
    const terminalReadyMs = await step('terminal', () => [...document.querySelectorAll('.terminal-host:not([hidden]) .xterm-rows > div')]
        .some((row) => (row.textContent ?? '').trim().length > 0));
    probeJsSpeed();
    // #499: taken before the diagnostics below add marks or resources of their own.
    const startup = startupTimeline();
    const diagnosticsStarted = performance.now();
    const framesPerSecond = await countFrames(1000);
    const timerDelayMs = await timerDelay(20);
    const ipcRoundTripMs = await meanMs(20, () => hooks.api.app.getInfo());
    const assetFetchMs = await meanMs(10, () => fetch(new URL('index.html', window.location.href)).then((response) => response.text()));
    // #517: when Monaco drew its first line, whatever the step's own wait added (editorGroup.ts).
    const editorFirstViewLineMs = startupMarkTime('editor-first-view-line') ?? -1;
    const editorOpenMs = editorReadyMs < 0 ? -1 : editorReadyMs - clickedAt;
    const report: BenchReport = { workbenchReadyMs, editorReadyMs, editorFirstViewLineMs, openDelayMs, editorOpenMs, terminalReadyMs, failures, visibility: `${visibleAtStart} -> ${visibility()}`, resources: slowestResources(), jsLoopMs: timeJsLoop(), framesPerSecond, timerDelayMs, ipcRoundTripMs, assetFetchMs, diagnosticsMs: 0, startup };
    const withDiagnostics: BenchReport = { ...report, diagnosticsMs: Math.round(performance.now() - diagnosticsStarted) };
    await hooks.api.app.benchReport(withDiagnostics);
}

/** #517: the page's own wait host (bench/waitFor.ts): a MutationObserver over the whole document. */
function browserWaitHost(): WaitHost {
    return {
        observe(onChange) {
            const observer = new MutationObserver(onChange);
            observer.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
            return () => observer.disconnect();
        },
        requestAnimationFrame: (run) => window.requestAnimationFrame(run),
        cancelAnimationFrame: (handle) => window.cancelAnimationFrame(handle),
        setTimeout: (run, ms) => window.setTimeout(run, ms),
        clearTimeout: (handle) => window.clearTimeout(handle),
    };
}

function slowestResources(): string {
    return (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
        .sort((a, b) => b.duration - a.duration)
        .slice(0, 6)
        .map((entry) => `${entry.name.split('/').pop() ?? entry.name} @${Math.round(entry.startTime)} ttfb ${Math.round(entry.responseStart - entry.startTime)} total ${Math.round(entry.duration)}`)
        .join('; ');
}

/**
 * #499: the same small loop at each step (`js-probe-<ms>ms` in the timeline, a few ms each). A
 * page whose process runs slower at start-up than at the end (a background app's lower priority,
 * efficiency cores) shows it here, apart from the work each step does.
 */
function probeJsSpeed(): void {
    const started = performance.now();
    let total = 0;
    for (let index = 0; index < 1_000_000; index += 1) {
        total = (total + index * 7) % 1_000_003;
    }
    startupStep(`js-probe-${total < 0 ? -1 : Math.round((performance.now() - started) * 10) / 10}ms`, started);
}

function timeJsLoop(): number {
    const started = performance.now();
    let total = 0;
    for (let index = 0; index < 20_000_000; index += 1) {
        total = (total + index * 7) % 1_000_003;
    }
    const elapsed = performance.now() - started;
    return total < 0 ? -1 : Math.round(elapsed);
}

function countFrames(windowMs: number): Promise<number> {
    return new Promise((resolve) => {
        let frames = 0;
        const started = performance.now();
        const tick = (now: number): void => {
            if (now - started >= windowMs) {
                resolve(Math.round((frames * 1000) / (now - started)));
                return;
            }
            frames += 1;
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        // A page that gets no frame at all still answers.
        window.setTimeout(() => resolve(Math.round((frames * 1000) / windowMs)), windowMs * 3);
    });
}

async function timerDelay(samples: number): Promise<number> {
    let total = 0;
    for (let index = 0; index < samples; index += 1) {
        const started = performance.now();
        await new Promise((resolve) => window.setTimeout(resolve, 0));
        total += performance.now() - started;
    }
    return Math.round((total / samples) * 10) / 10;
}

async function meanMs(samples: number, call: () => Promise<unknown>): Promise<number> {
    let total = 0;
    for (let index = 0; index < samples; index += 1) {
        const started = performance.now();
        try {
            await call();
        } catch {
            return -1;
        }
        total += performance.now() - started;
    }
    return Math.round((total / samples) * 10) / 10;
}
