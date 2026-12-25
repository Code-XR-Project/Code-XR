import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { replaceFile } from '@codexr/core/common/replaceFile';
import { SerialQueue } from '@codexr/core/common/serialTasks';
import type {
    CodeXRHost,
    HostDisposable,
    HostKeyValueStore,
    HostMode,
    HostSeverity,
    HostStatusIndicator,
} from '@codexr/core/host/codeXRHost';

/**
 * The third host of the Code-XR core (#1102, epic #1100), after the VS Code
 * extension and the IDE: a terminal, or an agent's MCP stdio process, with no
 * window at all. Notifications and progress become lines on stderr (stdout
 * belongs to the command's answer, or to the MCP protocol), the key/value
 * store is a JSON file, and the browser is the system's.
 *
 * Consent (project rule: no download without the person's explicit yes): a
 * `confirm` is answered with its first action only when the person said yes
 * beforehand (`--yes`, or an agent passing `setup_python: true` after asking
 * them) or answers "y" at an interactive terminal prompt. Otherwise it is
 * refused, never answered on their behalf.
 */

export interface HeadlessHostOptions {
    readonly installRoot: string;
    readonly mode: HostMode;
    /** Per-user storage (the Python environment, settings): `~/.codexr` by default. */
    readonly storageDir: string;
    /** Per-project storage (analysis folders, the live state file). */
    readonly workspaceStorageDir: string;
    /** The project folder. */
    readonly root: string;
    /** Where human-readable lines go (stderr). */
    readonly log: (line: string) => void;
    /** Whether a prompt may be asked on this terminal (stdin and stderr are TTYs, not an MCP pipe). */
    readonly interactive: boolean;
    /** Opens a URL; the default spawns the system opener. */
    readonly openUrl?: (url: string) => Promise<boolean>;
}

/** A JSON file as the core's key/value store; written on every update, one after the other. */
export class JsonFileStore implements HostKeyValueStore {
    private readonly file: string;
    private values: Record<string, unknown>;
    private readonly writes = new SerialQueue();

    public constructor(file: string) {
        this.file = file;
        this.values = JsonFileStore.load(file) ?? {};
    }

    private static load(file: string): Record<string, unknown> | null {
        try {
            const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
        } catch {
            return null;
        }
    }

    public get<T>(key: string): T | undefined;
    public get<T>(key: string, defaultValue: T): T;
    public get<T>(key: string, defaultValue?: T): T | undefined {
        return Object.prototype.hasOwnProperty.call(this.values, key) ? this.values[key] as T : defaultValue;
    }

    public update(key: string, value: unknown): Promise<void> {
        if (value === undefined) {
            delete this.values[key];
        } else {
            this.values[key] = value;
        }
        return this.writes.run(() => {
            // Another process may have saved something since (#1280): only this key is ours.
            const { [key]: _replaced, ...saved } = JsonFileStore.load(this.file) ?? this.values;
            const all = value === undefined ? saved : { ...saved, [key]: value };
            return replaceFile(this.file, JSON.stringify(all, null, 2));
        });
    }
}

/** The command that opens a URL on this platform. */
export function openerFor(platform: NodeJS.Platform, url: string): { command: string; args: string[] } {
    if (platform === 'darwin') {
        return { command: 'open', args: [url] };
    }
    if (platform === 'win32') {
        // Not `cmd /c start "" <url>`: Node re-quotes the empty title as "\"\"", and
        // start then takes the URL for the title and opens nothing (#1110). The
        // URL protocol handler takes the URL as one argument, with no shell.
        return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
    }
    return { command: 'xdg-open', args: [url] };
}

export function openWithSystem(url: string): Promise<boolean> {
    if (!/^https?:\/\//i.test(url)) {
        return Promise.resolve(false);
    }
    const { command, args } = openerFor(process.platform, url);
    return new Promise((resolve) => {
        try {
            const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
            child.once('error', () => resolve(false));
            child.once('spawn', () => {
                child.unref();
                resolve(true);
            });
        } catch {
            resolve(false);
        }
    });
}

const NO_OP: HostDisposable = { dispose: () => undefined };

/** Asks one yes/no question on the terminal; anything but y/yes is a no. */
export function askYesNo(question: string, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stderr): Promise<boolean> {
    const rl = readline.createInterface({ input, output });
    return new Promise((resolve) => {
        rl.question(`${question} [y/N] `, (answer) => {
            // Before closing: "close" comes at once, and it means nobody answered.
            resolve(/^\s*y(es)?\s*$/i.test(answer));
            rl.close();
        });
        rl.once('close', () => resolve(false));
    });
}

export class HeadlessHost implements CodeXRHost {
    public readonly paths;
    public readonly globalState: JsonFileStore;
    public readonly notifier;
    private readonly options: HeadlessHostOptions;
    /** Set for the duration of an action the person already agreed to (see `withConsent`). */
    private consentGiven = false;

    public constructor(options: HeadlessHostOptions, ask: (question: string) => Promise<boolean> = (question) => askYesNo(question)) {
        this.options = options;
        this.paths = {
            installRoot: options.installRoot,
            globalStorageDir: options.storageDir,
            workspaceStorageDir: options.workspaceStorageDir,
            mode: options.mode,
        };
        this.globalState = new JsonFileStore(path.join(options.storageDir, 'state.json'));
        const log = options.log;
        this.notifier = {
            notify: async (severity: HostSeverity, message: string): Promise<string | undefined> => {
                log(`${severity === 'info' ? '' : `${severity}: `}${message}`);
                return undefined;
            },
            confirm: async (message: string, confirmOptions: { detail?: string; actions: readonly string[] }): Promise<string | undefined> => {
                const first = confirmOptions.actions[0];
                if (!first) {
                    log(confirmOptions.detail ? `${message}\n${confirmOptions.detail}` : message);
                    return undefined;
                }
                if (this.consentGiven) {
                    return first;
                }
                if (this.options.interactive && await ask(`${message}${confirmOptions.detail ? `\n${confirmOptions.detail}` : ''}\n${first}?`)) {
                    return first;
                }
                log(`Not confirmed: ${message}`);
                return undefined;
            },
            status: (message: string): HostDisposable => {
                log(message);
                return NO_OP;
            },
            createStatusIndicator: (): HostStatusIndicator => ({ text: '', show: () => undefined, hide: () => undefined, dispose: () => undefined }),
        };
    }

    /** Runs `task` with the person's prior yes: confirmations inside it are accepted. */
    public async withConsent<T>(task: () => Promise<T>): Promise<T> {
        const before = this.consentGiven;
        this.consentGiven = true;
        try {
            return await task();
        } finally {
            this.consentGiven = before;
        }
    }

    public async withProgress<T>(
        options: { title: string },
        task: (progress: { report(value: { message?: string }): void }, cancellation: { isCancellationRequested: boolean; onCancellationRequested: () => HostDisposable }) => Promise<T>,
    ): Promise<T> {
        this.options.log(`${options.title}…`);
        return task(
            { report: (value) => { if (value.message) { this.options.log(`  ${value.message}`); } } },
            { isCancellationRequested: false, onCancellationRequested: () => NO_OP },
        );
    }

    public async prompt(): Promise<string | undefined> {
        return undefined;
    }

    public async clipboardWrite(): Promise<void> {
        return undefined;
    }

    public openExternal(url: string): Promise<boolean> {
        return (this.options.openUrl ?? openWithSystem)(url);
    }

    public workspaceFolders(): readonly string[] {
        return [this.options.root];
    }

    public signal(): void {
        return undefined;
    }
}
