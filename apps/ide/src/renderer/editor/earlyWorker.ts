/**
 * O36 (#539): Monaco's editor worker, started before Monaco asks for it.
 *
 * Monaco creates its editor worker lazily, the first time a feature needs it (links, Unicode
 * highlights, word-based suggestions...), which is a moment after the first model is set. The
 * worker then fetches, parses and compiles its ~300 KB module graph before it answers, which
 * the audit of #500 measured at ~1.4 s on macOS (JavaScriptCore keeps no code cache across
 * launches) between `editor-model-set` and `worker-created:editor`. Started here, earlier (at
 * idle once Monaco's modules are loaded, or as the first editor group is made), that work runs
 * on the worker's own thread while the page builds the editor, and the first request finds it
 * ready.
 *
 * The worker waits for its first message before it initialises (monaco-editor's
 * editor.worker.js), and posts nothing until then, so one created ahead loses no message. It
 * is handed over once; Monaco owns it from then on (it stops and recreates its worker on its
 * own). One never handed over is terminated after STOP_UNUSED_MS, Monaco's own idle time for
 * its worker, so a window where no file is ever opened does not keep a thread for nothing.
 *
 * Pure: the worker factory and the timers are injected, so the tests need no DOM.
 */
export interface EarlyWorkerHost<W> {
    create(): W;
    terminate(worker: W): void;
    setTimeout(run: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

export interface EarlyWorker<W> {
    /** Creates the worker now unless one is waiting or was already handed over. */
    start(): void;
    /** The worker started ahead (once), else a new one: what `MonacoEnvironment.getWorker` returns. */
    take(): W;
    /** Whether a started worker is waiting to be taken. */
    readonly waiting: boolean;
}

/** Monaco's editor worker service stops an unused worker after 5 minutes (STOP_WORKER_DELTA_TIME_MS). */
export const STOP_UNUSED_MS = 5 * 60 * 1000;

export function earlyWorker<W>(host: EarlyWorkerHost<W>): EarlyWorker<W> {
    let pending: W | null = null;
    let timer: unknown = null;
    let handedOver = false;
    return {
        start() {
            if (pending !== null || handedOver) {
                return;
            }
            const worker = host.create();
            pending = worker;
            timer = host.setTimeout(() => {
                if (pending === worker) {
                    pending = null;
                    timer = null;
                    host.terminate(worker);
                }
            }, STOP_UNUSED_MS);
        },
        take() {
            const worker = pending;
            if (worker === null) {
                return host.create();
            }
            pending = null;
            handedOver = true;
            if (timer !== null) {
                host.clearTimeout(timer);
                timer = null;
            }
            return worker;
        },
        get waiting() {
            return pending !== null;
        },
    };
}
