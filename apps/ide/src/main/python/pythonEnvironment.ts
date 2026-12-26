import { VenvManager } from '@codexr/core/python-env/venvManager';
import { CODEXR_PYTHON_PACKAGES } from '@codexr/core/python-env/pythonPackageManifest';
import { PythonEnvUtils } from '@codexr/core/python-env/pythonEnvUtils';
import { PythonEnvStorage } from '@codexr/core/python-env/pythonEnvStorage';
import { resolveBackendScriptPath } from '@codexr/core/host/backendScriptPath';
import { getHost } from '@codexr/core/host/hostRegistry';
import { execFile } from 'node:child_process';
import type { PythonEnvStatus, PythonPackageInfo } from '../../shared/api.ts';
import { parseParsersCheck, type ParsersStatus } from '../dependencies/dependencyReport.ts';
import { channelLog } from '../log.ts';
import { describePythonEnv, setUpDisclosure, type PythonFacts } from './pythonStatus.ts';
import { errorText } from '../../shared/errorText.ts';

const log = channelLog('python');

/** #180: the Python debug adapter, pinned like the analysis packages. */
export const DEBUGPY_REQUIREMENT = 'debugpy==1.8.22';

const PACKAGES: readonly PythonPackageInfo[] = CODEXR_PYTHON_PACKAGES.map((pkg) => ({ name: pkg.distribution, version: pkg.version, purpose: pkg.purpose }));

/**
 * The Python environment of the IDE (#15), run by the core's `VenvManager`
 * (the same code the extension uses) in the IDE's user-data folder.
 *
 * Checking runs Python only. Setting up and repairing download the pinned
 * packages and the language parsers. Adrián decided that the IDE installs its
 * own dependencies with no question (#154): `ensureReady` runs at start-up,
 * the Code-XR view's buttons run `setUp` directly, and every set-up writes
 * exactly what it fetches to the log. The VS Code extension still asks.
 */
export class PythonEnvironmentService {
    private readonly venv: VenvManager;
    private readonly venvFolder: string;
    private readonly onChange: (status: PythonEnvStatus) => void;
    private settingUp: Promise<PythonEnvStatus> | null = null;
    private busy: { message?: string | undefined; percent?: number | undefined } | null = null;
    private lastError: string | null = null;
    private last: PythonEnvStatus | null = null;
    private cached: PythonFacts | null = null;

    constructor(storageDir: string, onChange: (status: PythonEnvStatus) => void) {
        const context = { globalStorageUri: { fsPath: storageDir } };
        this.venv = new VenvManager(context);
        this.venvFolder = new PythonEnvStorage(context).getVenvPath();
        this.onChange = onChange;
    }

    /** Progress from the core while busy (the host's withProgress), forwarded to the views. */
    reportProgress(message: string | undefined, percent: number | undefined): void {
        if (!this.busy) {
            return;
        }
        this.busy = { message: message ?? this.busy.message, percent: percent ?? this.busy.percent };
        this.publish(describePythonEnv({ ...this.lastFacts(), busy: this.busy }));
    }

    async status(): Promise<PythonEnvStatus> {
        return this.publish(describePythonEnv(await this.facts()));
    }

    /**
     * At start-up (#154): sets the environment up, or repairs it, when it is
     * missing or incomplete. Does nothing when it is ready or when no Python
     * is installed (the renderer then explains what to install).
     */
    async ensureReady(): Promise<PythonEnvStatus> {
        const status = await this.status();
        if (status.state === 'not-installed' || status.state === 'broken') {
            log.info('Python environment missing or incomplete: setting it up.');
            return this.setUp();
        }
        return status;
    }

    /** One at a time: a second call (the button, while the start-up one still looks for Python) joins the first. */
    setUp(): Promise<PythonEnvStatus> {
        this.settingUp ??= this.runSetUp().finally(() => { this.settingUp = null; });
        return this.settingUp;
    }

    private async runSetUp(): Promise<PythonEnvStatus> {
        if (this.busy) {
            return this.last ?? this.status();
        }
        const before = await this.status();
        if (before.state === 'ready' || before.state === 'missing-python') {
            return before;
        }
        const python = await this.venv.findSystemPython();
        const disclosure = setUpDisclosure(before, python ? PythonEnvUtils.formatCommand(python.command) : 'the system Python');
        log.info(`${disclosure.message}\n${disclosure.detail}`);

        this.busy = { message: 'Starting…', percent: 0 };
        this.lastError = null;
        this.publish(describePythonEnv({ ...(await this.facts()), busy: this.busy }));
        try {
            // A valid venv only lacks packages: initializeEnvironment installs what is missing.
            // Anything else is created from scratch (createEnvironment clears a damaged folder).
            if (this.venv.getEnvironmentStatus().isValid) {
                await this.venv.initializeEnvironment();
            } else {
                await this.venv.createEnvironment();
            }
        } catch (error) {
            this.lastError = errorText(error);
            log.error('Python environment set-up failed.', error);
        } finally {
            this.busy = null;
        }
        return this.status();
    }

    /**
     * Which tree-sitter parsers the venv holds (#161), from the backend's
     * `download_parsers.py --check`: runs the venv's Python, never the network.
     */
    async parsersStatus(): Promise<ParsersStatus> {
        if (this.busy || !this.venv.getEnvironmentStatus().isValid) {
            return { state: 'unknown', total: 0, missing: [] };
        }
        const script = resolveBackendScriptPath(getHost().paths, 'tools/download_parsers.py');
        const command = PythonEnvUtils.getVenvPythonCommand(this.venvFolder, [script, '--check']);
        return new Promise((resolve) => {
            execFile(command.executable, command.args, { timeout: 30_000, windowsHide: true }, (error, stdout) => {
                if (error) {
                    log.warn(`Could not check the language parsers: ${error.message}`);
                    resolve({ state: 'unknown', total: 0, missing: [] });
                    return;
                }
                resolve(parseParsersCheck(stdout));
            });
        });
    }

    /**
     * #173: per-function metrics from the backend's functions mode, for a
     * folder (every analysable file under it) or one file of it. Runs the
     * venv's Python only; resolves with the parsed JSON, or rejects.
     * `signal` stops a run a newer one replaced. #946: `files` (absolute,
     * under the `directory` target) measures exactly those files instead of
     * scanning the folder.
     */
    async functionMetrics(target: string, kind: 'directory' | 'file', root: string, signal?: AbortSignal, files?: readonly string[]): Promise<unknown> {
        const args = ['--mode', 'functions', '--type', kind, '--target', target, ...(kind === 'directory' ? ['--deep'] : ['--project-root', root])];
        if (kind === 'directory' && files && files.length > 0) {
            args.push('--files', ...files);
        }
        return this.runBackend(args, kind === 'directory' ? 10 * 60_000 : 60_000, signal);
    }

    /**
     * #950: the dependency graph of a folder (every analysable file under it),
     * as the backend's dependencies mode reports it (`nodes`, `edges`): the
     * input of the core's architecture smells, for the "new dependency cycle"
     * automation.
     */
    async dependencyGraph(root: string, signal?: AbortSignal): Promise<unknown> {
        return this.runBackend(['--mode', 'dependencies', '--type', 'directory', '--target', root, '--deep', '--project-root', root], 10 * 60_000, signal);
    }

    /** Runs the backend's main.py with the venv's Python only; resolves with its JSON, or rejects. */
    private runBackend(args: readonly string[], timeout: number, signal?: AbortSignal): Promise<unknown> {
        if (this.busy || !this.venv.getEnvironmentStatus().isValid) {
            return Promise.reject(new Error('The Python environment is not ready.'));
        }
        const script = resolveBackendScriptPath(getHost().paths, 'main.py');
        const command = PythonEnvUtils.getVenvPythonCommand(this.venvFolder, [script, ...args]);
        return new Promise((resolve, reject) => {
            execFile(command.executable, command.args, {
                timeout,
                maxBuffer: 64 * 1024 * 1024,
                windowsHide: true,
                env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
                ...(signal ? { signal } : {}),
            }, (error, stdout) => {
                const json = /=== JSON_START ===\r?\n([\s\S]*)\r?\n=== JSON_END ===/.exec(stdout)?.[1];
                if (error && !json) {
                    reject(error);
                    return;
                }
                try {
                    const payload: unknown = JSON.parse(json ?? 'null');
                    if (payload && typeof payload === 'object' && !Array.isArray(payload) && (payload as { error?: unknown }).error) {
                        reject(new Error(String((payload as { message?: unknown }).message ?? 'The analysis failed.')));
                        return;
                    }
                    resolve(payload);
                } catch {
                    reject(new Error('The backend answered with no metrics.'));
                }
            });
        });
    }

    /**
     * #180: the command that starts the Python debug adapter (debugpy) from
     * the IDE's environment: `missing-env` when the environment is not set
     * up, `missing-debugpy` when debugpy is not in it yet (installed only
     * after the person agrees, see `installDebugpy`).
     */
    async debugAdapterCommand(): Promise<{ executable: string; args: string[] } | 'missing-env' | 'missing-debugpy'> {
        if (this.busy || !this.venv.getEnvironmentStatus().isValid) {
            return 'missing-env';
        }
        const probe = PythonEnvUtils.getVenvPythonCommand(this.venvFolder, ['-c', 'import debugpy']);
        const present = await new Promise<boolean>((resolve) => {
            execFile(probe.executable, probe.args, { timeout: 30_000, windowsHide: true }, (error) => resolve(!error));
        });
        if (!present) {
            return 'missing-debugpy';
        }
        const command = PythonEnvUtils.getVenvPythonCommand(this.venvFolder, ['-m', 'debugpy.adapter']);
        return { executable: command.executable, args: [...command.args] };
    }

    /** #180: installs the pinned debugpy into the IDE's environment (the window asked first); true when it is there after. */
    async installDebugpy(): Promise<boolean> {
        if (this.busy || !this.venv.getEnvironmentStatus().isValid) {
            return false;
        }
        log.info(`Installing ${DEBUGPY_REQUIREMENT} into the IDE's Python environment (${this.venvFolder}) for the debugger.`);
        this.busy = { message: `Installing ${DEBUGPY_REQUIREMENT}…`, percent: 0 };
        this.publish(describePythonEnv({ ...this.lastFacts(), busy: this.busy }));
        try {
            await this.venv.installPackage(DEBUGPY_REQUIREMENT);
        } finally {
            this.busy = null;
            await this.status();
        }
        return typeof (await this.debugAdapterCommand()) === 'object';
    }

    async remove(): Promise<PythonEnvStatus> {
        if (this.busy || this.settingUp) {
            return this.last ?? this.status();
        }
        // The core asks for confirmation itself (a native dialog through the host).
        await this.venv.deleteEnvironment();
        this.lastError = null;
        return this.status();
    }

    private async facts(): Promise<PythonFacts> {
        const env = this.venv.getEnvironmentStatus();
        const packagesOk = env.isValid ? await this.venv.areRequiredPackagesInstalled() : null;
        const python = env.isValid && packagesOk ? null : await this.venv.findSystemPython();
        this.cached = {
            busy: this.busy,
            venvValid: env.isValid,
            venvRecorded: env.exists,
            packagesOk,
            venvPythonVersion: env.metadata?.pythonVersion ?? null,
            systemPython: python ? { version: python.version, launcher: PythonEnvUtils.formatCommand(python.command) } : null,
            lastError: this.lastError,
            venvPath: this.venvPath(),
            packages: PACKAGES,
            platform: process.platform,
        };
        return this.cached;
    }

    private lastFacts(): PythonFacts {
        return this.cached ?? {
            busy: null, venvValid: false, venvRecorded: false, packagesOk: null, venvPythonVersion: null,
            systemPython: null, lastError: null, venvPath: this.venvPath(), packages: PACKAGES, platform: process.platform,
        };
    }

    private venvPath(): string {
        return this.venvFolder;
    }

    private publish(status: PythonEnvStatus): PythonEnvStatus {
        this.last = status;
        this.onChange(status);
        return status;
    }
}
