// O36 (#539): Monaco's editor worker, startable before Monaco's own chunks are loaded. Only the
// worker's constructor (a few lines Vite writes for `?worker`) is in this module, so the entry
// chunk can import it: the worker's ~300 KB are fetched and compiled by the worker itself.
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { earlyWorker } from './earlyWorker.ts';
import { startupMarkOnce } from '../startup/startupMarks.ts';

/** The editor worker started ahead (editor/earlyWorker.ts); `MonacoEnvironment.getWorker` takes it (editor/monaco.ts). */
export const editorWorkerSlot = earlyWorker<Worker>({
    create: () => {
        startupMarkOnce('worker-created:editor');
        const worker = new EditorWorker();
        worker.addEventListener('message', () => startupMarkOnce('worker-first-message:editor'), { once: true });
        return worker;
    },
    terminate: (worker) => worker.terminate(),
    setTimeout: (run, ms) => window.setTimeout(run, ms),
    clearTimeout: (handle) => window.clearTimeout(handle as number),
});

/**
 * Starts Monaco's editor worker now, so it has loaded its modules on its own thread by the time
 * the first editor asks for it. main.ts calls it at idle once Monaco's chunks are loaded, and
 * just before the first editor group is built. Never throws: it is only an optimisation,
 * and Monaco creates its worker itself otherwise.
 */
export function startEditorWorkerEarly(): void {
    try {
        editorWorkerSlot.start();
    } catch (error: unknown) {
        console.warn(`[code-xr-ide] Starting the editor worker early failed: ${String(error)}`);
    }
}
