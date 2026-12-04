/**
 * How a child process runs the IDE's own executable as Node.js (#482).
 *
 * On Electron, `process.execPath` is the Electron binary, which behaves as
 * Node only with `ELECTRON_RUN_AS_NODE=1`. In the Tauri build the same code
 * runs in the Node sidecar, where `process.execPath` is a real Node and the
 * variable is not needed: the sidecar calls `useRealNodeRuntime()` before it
 * starts anything. Electron is the default so the Electron build (and the
 * unit tests) see exactly what they saw before.
 */
let runAsNodeEnv: Readonly<Record<string, string>> = Object.freeze({ ELECTRON_RUN_AS_NODE: '1' });

/** The variables a child started as `process.execPath <script>` needs to run as Node. */
export function nodeModeEnv(): Readonly<Record<string, string>> {
    return runAsNodeEnv;
}

/** The sidecar runs on a real Node: its children need no extra variable. */
export function useRealNodeRuntime(): void {
    runAsNodeEnv = Object.freeze({});
}
