import type { BenchReport, CodeXRApi } from '../../shared/api.ts';
import { startupStep, startupTimeline } from '../startup/startupMarks.ts';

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

const BENCH_QUERY_PARAMETER = 'bench';
const STEP_TIMEOUT_MS = 60_000;
/** A file every folder the bench opens has at its root (scripts/bench.mjs opens a Node project). */
const BENCH_FILE = 'package.json';

export function startBenchIfRequested(hooks: BenchHooks): void {
    if (new URLSearchParams(window.location.search).get(BENCH_QUERY_PARAMETER) !== '1') {
        return;
    }
    void runBench(hooks);
}

async function runBench(hooks: BenchHooks): Promise<void> {
    const failures: string[] = [];
    const visibility = (): string => `${document.visibilityState}${document.hasFocus() ? '+focus' : ''}`;
    const visibleAtStart = visibility();
    const step = async (name: string, ready: () => boolean): Promise<number> => {
        if (await waitFor(ready)) {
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
    const report: BenchReport = { workbenchReadyMs, editorReadyMs, terminalReadyMs, failures, visibility: `${visibleAtStart} -> ${visibility()}`, resources: slowestResources(), jsLoopMs: timeJsLoop(), framesPerSecond, timerDelayMs, ipcRoundTripMs, assetFetchMs, diagnosticsMs: 0, startup };
    const withDiagnostics: BenchReport = { ...report, diagnosticsMs: Math.round(performance.now() - diagnosticsStarted) };
    await hooks.api.app.benchReport(withDiagnostics);
}

function waitFor(ready: () => boolean): Promise<boolean> {
    const started = performance.now();
    return new Promise((resolve) => {
        const poll = (): void => {
            if (ready()) {
                resolve(true);
            } else if (performance.now() - started > STEP_TIMEOUT_MS) {
                resolve(false);
            } else {
                window.setTimeout(poll, 16);
            }
        };
        poll();
    });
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
