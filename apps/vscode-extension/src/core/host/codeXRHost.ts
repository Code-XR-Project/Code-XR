/**
 * The host seam of the Code-XR core (#13).
 *
 * The core (analysis, Python runner, local servers, history) talks to the
 * application it runs in only through this interface, so the same core can
 * run inside the VS Code extension (`app/host/vscodeHost.ts`) and inside the
 * Code-XR IDE (an Electron host, epic #11).
 *
 * This file must never import `vscode`, directly or through another module:
 * `test/host/codeXRHost.test.cjs` checks it. The groups below come from the
 * inventory in docs/ide/vscode-api-inventory.md (§4.1); only what a core
 * module actually needs belongs here. UI that only the extension has (tree
 * views, webviews, quick picks, editors) stays out on purpose.
 */

/** Same shape as `vscode.Disposable`, so a VS Code subscription fits as it is. */
export interface HostDisposable {
    dispose(): void;
}

/** Same call shape as `vscode.Event<T>` (and `RegistryChangeEvent` in activeServerRegistry.ts). */
export type HostEvent<T> = (
    listener: (event: T) => unknown,
    thisArgs?: unknown,
    disposables?: HostDisposable[],
) => HostDisposable;

/** How the host was started. Decides, for example, where the Python backend is found. */
export type HostMode = 'production' | 'development' | 'test';

/** The paths the core needs, as plain file-system strings (never `vscode.Uri`). */
export interface HostPaths {
    /** Folder holding `templates/`, `resources/` and `dist/code_analysis/python` (the extension: `extensionPath`). */
    readonly installRoot: string;
    /** Per-user private storage (the extension: `globalStorageUri.fsPath`). */
    readonly globalStorageDir: string;
    /** Per-workspace private storage; undefined with no folder open (the extension: `storageUri?.fsPath`). */
    readonly workspaceStorageDir: string | undefined;
    readonly mode: HostMode;
}

/** The subset of `vscode.Memento` the core uses. */
export interface HostKeyValueStore {
    get<T>(key: string): T | undefined;
    get<T>(key: string, defaultValue: T): T;
    update(key: string, value: unknown): PromiseLike<void>;
}

export interface HostProgress {
    report(value: { message?: string; increment?: number }): void;
}

export interface HostCancellation {
    readonly isCancellationRequested: boolean;
    readonly onCancellationRequested: HostEvent<unknown>;
}

export type HostSeverity = 'info' | 'warning' | 'error';

export interface HostStatusIndicator {
    text: string;
    tooltip?: string | undefined;
    show(): void;
    hide(): void;
    dispose(): void;
}

export interface HostNotifier {
    /** Non-blocking notification; resolves with the action the person clicked, or undefined. */
    notify(severity: HostSeverity, message: string, ...actions: string[]): Promise<string | undefined>;
    /**
     * A question a person must answer (download consent, deleting an
     * environment). Project rule: no network access or download without
     * explicit consent, so no host and no test double may answer this on the
     * person's behalf by default. `severity` sets the dialog's icon only
     * (default `warning`); with no `actions` it is a blocking message that
     * the person dismisses, such as instructions.
     */
    confirm(
        message: string,
        options: { modal?: boolean; detail?: string; severity?: HostSeverity; actions: readonly string[] },
    ): Promise<string | undefined>;
    /** Transient status-line text. */
    status(message: string, timeoutMs?: number): HostDisposable;
    /** A long-lived status-line item; a higher `priority` sits further toward the start of the line. */
    createStatusIndicator(options?: { priority?: number }): HostStatusIndicator;
}

/** UI updates the core asks for, by meaning rather than by VS Code command id. */
export type HostSignal =
    | { readonly kind: 'refresh'; readonly view: 'servers' | 'activeServers' }
    | { readonly kind: 'state'; readonly key: 'pythonEnv.uiLocked' | 'pythonEnv.retryAvailable'; readonly value: boolean }
    | { readonly kind: 'revealSidebar' }
    /** Show the page of a server that is already running. */
    | { readonly kind: 'openServer'; readonly serverId: string }
    | { readonly kind: 'openServerSettings' };

export interface HostPromptOptions {
    readonly prompt: string;
    readonly title?: string;
    readonly placeHolder?: string;
    readonly password?: boolean;
    readonly value?: string;
    readonly validate?: (input: string) => string | undefined;
    readonly keepOpen?: boolean;
}

/**
 * One request to the AI the host can reach (Claude Code, or the editor's
 * language model API), first built for voice (#682) and now used by the
 * building talk's AI answers, the team narrator and the futures.
 * The core validates the answer; the host only returns the model's text.
 */
export interface HostAiRequest {
    readonly system: string;
    readonly prompt: string;
    /** JSON Schema of the answer, for providers that can enforce one. */
    readonly schema: Readonly<Record<string, unknown>>;
    readonly timeoutMs: number;
}

export type HostAiAnswer =
    | { readonly ok: true; readonly text: string; readonly provider: string }
    | { readonly ok: false; readonly reason: 'unavailable' | 'failed' | 'timeout'; readonly detail: string };

export interface CodeXRHost {
    readonly paths: HostPaths;
    readonly globalState: HostKeyValueStore;
    readonly notifier: HostNotifier;
    withProgress<T>(
        options: { title: string; cancellable?: boolean },
        task: (progress: HostProgress, cancellation: HostCancellation) => Promise<T>,
    ): Promise<T>;
    /**
     * Asks for one line of text; undefined when the person cancels. `validate`
     * returns an error to show (or undefined when the input is fine);
     * `keepOpen` keeps the box open when focus moves elsewhere.
     */
    prompt(options: HostPromptOptions): Promise<string | undefined>;
    clipboardWrite(text: string): Promise<void>;
    /** Opens a URL in the system browser. Callers ask for consent first where the project rules require it. */
    openExternal(url: string): Promise<boolean>;
    /** Absolute paths of the open workspace folders. */
    workspaceFolders(): readonly string[];
    /**
     * Opens a file in the host's editor, at a 1-based line when given (#16:
     * "Open in editor" from an analysis scene). The core only passes an
     * existing file inside the analysed folder and an open workspace folder.
     * Optional: a host without an editor leaves it out.
     */
    openInEditor?(absolutePath: string, line?: number): Promise<boolean>;
    /**
     * #682: asks the host's AI to interpret a scene command. Only called for a
     * request from a scene on this machine whose person consented in the
     * scene. Optional: without it the scene says no AI is available.
     */
    interpretWithAi?(request: HostAiRequest): Promise<HostAiAnswer>;
    signal(signal: HostSignal): void;
}
