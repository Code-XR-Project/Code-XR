/**
 * The desktop host (#480/#482): the windows, webviews, dialogs, menu,
 * clipboard, keyring and permissions the main-process code uses through
 * src/main/host/desktop.ts, implemented in the Node sidecar by asking the
 * Rust core over JSON-RPC. desktop.ts re-exports this module.
 *
 * Each Tauri webview gets a WebContents-like object (`id`, `send`,
 * `isDestroyed`, `getURL`, its events) and each window a BrowserWindow-like
 * one; the window key of the main-process code (`webContents.id`) keeps
 * working.
 *
 * The scene view (#483) is a second webview of the window in the core
 * (`WebContentsView` below, src-tauri/src/scene.rs), with its own bridge
 * (src/sceneBridge).
 *
 * Extensions' webviews (#484): webviews.ts answers the core's
 * `codexr-webview` scheme, or a loopback port on Windows.
 *
 * What Tauri cannot do yet degrades with one logged "not yet on Tauri (Rn)"
 * line and never throws at import or start-up.
 *
 * Importing this module has no side effect: the entry (index.ts) connects
 * it to the core with `attachCore`.
 */
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RpcPeer } from './rpc.ts';
import { decodeValue, encodeValue, type Base64 } from '../shared/jsonCodec.ts';
import { aboutPanel, menuNodes, type MenuTemplateItem } from './menuModel.ts';
import { messageBoxRequest, messageBoxResult, type MessageBoxOptions } from './messageBox.ts';
import { SCENE_NOTE_CHANNEL, SCENE_OPEN_IN_EDITOR_CHANNEL, SCENE_REFACTOR_CHANNEL, SCENE_SAVE_FILE_CHANNEL, sceneEvalScript, toSceneBridgeMessage } from '../shared/sceneBridge.ts';
import { bundleAppDir } from '../main/installRoot.ts';
import { SHUTDOWN_GRACE_MS, settleWithin } from '../main/shutdown.ts';
import { WEBVIEW_EVAL_RESULT_CHANNEL, toWebviewEvalResult, webviewEvalScript } from '../shared/webviewEval.ts';

// -- The core connection -------------------------------------------------------

let core: RpcPeer | null = null;
const notYetLogged = new Set<string>();

/** Connects the host to the Rust core. Called once by the sidecar's entry. */
export function attachCore(peer: RpcPeer): void {
    core = peer;
}

function hostRequest(op: string, params?: unknown): Promise<unknown> {
    if (!core) {
        return Promise.reject(new Error(`Not connected to the Tauri core (host.${op}).`));
    }
    return core.request(`host.${op}`, params);
}

function hostNotify(op: string, params?: unknown): void {
    core?.notify(`host.${op}`, params);
}

/** #485: a `host.<op>` request for the sidecar's own modules (the core's workspace copy, its terminals). */
export function coreRequest(op: string, params?: unknown): Promise<unknown> {
    return hostRequest(op, params);
}

/** #485: the webview of a window label, as the main-process code knows it (null once gone). */
export function contentsOfLabel(label: string): TauriWebContents | null {
    return contentsByLabel.get(label) ?? null;
}

/** Logs, once per feature, that something is not on Tauri yet and in which story it comes. */
export function notYetOnTauri(feature: string, story: string): void {
    if (!notYetLogged.has(feature)) {
        notYetLogged.add(feature);
        console.warn(`[code-xr-ide] ${feature}: not yet on Tauri (${story}).`);
    }
}

// -- Paths and app identity -------------------------------------------------------

/**
 * The folder holding out/ and package.json: apps/ide unpackaged, the installed IDE's
 * `app` folder (R12 #490, the layout of scripts/tauriBundle.mjs). Read lazily: the bundle is CommonJS.
 */
function appPath(): string {
    return bundleAppDir(__dirname);
}
/** The profile folder's name (package.json's name), the one the core's user_data_dir uses too. */
const APP_NAME = 'code-xr-ide';

function appDataDir(): string {
    if (process.platform === 'win32') {
        return process.env['APPDATA'] ?? path.join(os.homedir(), 'AppData', 'Roaming');
    }
    if (process.platform === 'darwin') {
        return path.join(os.homedir(), 'Library', 'Application Support');
    }
    return process.env['XDG_CONFIG_HOME'] || path.join(os.homedir(), '.config');
}

function readVersion(): string {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(appPath(), 'package.json'), 'utf8')) as { version?: unknown };
        return typeof parsed.version === 'string' ? parsed.version : '0.0.0';
    } catch {
        return '0.0.0';
    }
}

/** What `will-quit` handlers get: `waitUntil` delays the exit until the task settles (capped, O3 #505). */
export interface QuitEvent {
    preventDefault(): void;
    waitUntil(task: Promise<unknown>): void;
}

type PathName = 'userData' | 'appData' | 'temp' | 'home' | 'logs' | 'sessionData';

class TauriApp extends EventEmitter {
    /** An installed IDE: the core hands its resource folder over (CODEXR_RESOURCES, src-tauri/src/install.rs). */
    readonly isPackaged = Boolean(process.env['CODEXR_RESOURCES']);
    readonly commandLine = { hasSwitch: (_name: string): boolean => false, appendSwitch: (): void => {} };
    readonly dock = undefined;
    private version: string | null = null;
    private quitting = false;

    getName(): string {
        return APP_NAME;
    }

    getVersion(): string {
        this.version ??= readVersion();
        return this.version;
    }

    getAppPath(): string {
        return appPath();
    }

    getPath(name: PathName): string {
        switch (name) {
            case 'userData':
            case 'sessionData':
                return process.env['CODEXR_USER_DATA'] || path.join(appDataDir(), APP_NAME);
            case 'appData':
                return appDataDir();
            case 'temp':
                return os.tmpdir();
            case 'home':
                return os.homedir();
            case 'logs':
                return path.join(this.getPath('userData'), 'logs');
        }
        throw new Error(`Unknown path ${String(name)}.`);
    }

    getLocale(): string {
        return Intl.DateTimeFormat().resolvedOptions().locale;
    }

    getPreferredSystemLanguages(): string[] {
        const fromEnv = (process.env['LANGUAGE'] ?? process.env['LC_ALL'] ?? process.env['LANG'] ?? '')
            .split(':')
            .map((entry) => entry.split('.')[0]?.replace('_', '-') ?? '')
            .filter((entry) => entry && entry !== 'C' && entry !== 'POSIX');
        return fromEnv.length > 0 ? fromEnv : [this.getLocale()];
    }

    whenReady(): Promise<void> {
        return Promise.resolve();
    }

    isReady(): boolean {
        return true;
    }

    requestSingleInstanceLock(): boolean {
        // The Rust core holds the single-instance lock.
        return true;
    }

    enableSandbox(): void {
        // The webview sandboxes its content processes itself.
    }

    /** Quit: `will-quit` handlers run, then the core ends the app. */
    quit(): void {
        this.exit(0);
    }

    exit(code = 0): void {
        if (this.quitting) {
            return;
        }
        this.quitting = true;
        this.emit('before-quit');
        // O3 (#505): handlers hand their asynchronous shutdown over with `waitUntil`; the core is asked
        // to end the app once all of it has settled, or after SHUTDOWN_GRACE_MS. The other handlers
        // still get the moment they always had.
        const stopping: Promise<unknown>[] = [];
        const event: QuitEvent = { preventDefault: () => {}, waitUntil: (task) => { stopping.push(task); } };
        this.emit('will-quit', event);
        void Promise.all([settleWithin(stopping.map((task) => () => task), SHUTDOWN_GRACE_MS), new Promise((resolve) => setTimeout(resolve, 250))])
            .then(() => hostRequest('app.exit', { code }))
            .catch(() => undefined)
            .finally(() => process.exit(code));
        // Whatever happens to the request, the process ends.
        setTimeout(() => process.exit(code), SHUTDOWN_GRACE_MS + 2000).unref();
    }

    /** The about panel options: the About item of the macOS application menu shows them (menu.rs). */
    setAboutPanelOptions(options: Readonly<Record<string, unknown>>): void {
        aboutPanelOptions = { ...options };
        installMenu();
    }
}

export const app = new TauriApp();

// -- Webviews and windows ------------------------------------------------------------

let nextContentsId = 1;
const contentsByLabel = new Map<string, TauriWebContents>();
const windowsByLabel = new Map<string, TauriBrowserWindow>();
let focusedLabel: string | null = null;

interface IpcEvent {
    readonly sender: TauriWebContents;
    readonly senderFrame: WebFrameMain;
    readonly frameId: number;
    readonly processId: number;
}
/** What an IPC handler receives with the call: the webview it came from and its frame. */
export type IpcMainInvokeEvent = IpcEvent;
/** A frame of a webview, as the IPC checks read it. */
export interface WebFrameMain { readonly url: string }

/** A Tauri webview as the main-process code sees it: an id, send, its URL and its events. */
export class TauriWebContents extends EventEmitter {
    readonly id = nextContentsId++;
    readonly label: string;
    private url = '';
    private destroyed = false;
    protected loadWaiters: Array<() => void> = [];
    /** The main frame; the scene bridge compares it with the sender frame. */
    readonly mainFrame: { url: string };

    constructor(label: string) {
        super();
        this.label = label;
        this.mainFrame = { url: '' };
    }

    send(channel: string, ...args: unknown[]): void {
        if (this.destroyed) {
            return;
        }
        core?.notify('webview.send', { window: this.label, channel, payload: encodeForCore(args[0]) });
    }

    isDestroyed(): boolean {
        return this.destroyed;
    }

    getURL(): string {
        return this.url;
    }

    getTitle(): string {
        return 'Code-XR';
    }

    isLoading(): boolean {
        return this.loadWaiters.length > 0;
    }

    /** The window, then the keyboard into this webview (out of a scene view beside it). */
    focus(): void {
        hostNotify('webview.focus', { window: this.label });
    }

    /** Navigates the webview and resolves when the page finished loading. */
    loadURL(url: string): Promise<void> {
        const loaded = new Promise<void>((resolve) => this.loadWaiters.push(resolve));
        return hostRequest('window.navigate', { window: this.label, url }).then(() => loaded);
    }

    reload(): void {
        void this.loadURL(this.url);
    }

    /**
     * #489: runs the expression `code` in this app page and answers its value,
     * (the smoke run drives the window with it). A Tauri webview's eval answers nothing, so the core evaluates
     * a wrapper (shared/webviewEval.ts) whose answer comes back through the
     * page's bridge (`__codexrEvalReply`) on `WEBVIEW_EVAL_RESULT_CHANNEL`.
     * `userGesture` is ignored: a script run this way is no user activation.
     */
    executeJavaScript(code: string, _userGesture?: boolean): Promise<unknown> {
        return evaluateIn(this.label, PAGE_EVAL_TIMEOUT_MS, (id) => hostRequest('webview.eval', { window: this.label, script: webviewEvalScript(id, code) }));
    }

    setWindowOpenHandler(): void {
        // The Rust core refuses every new window (on_new_window).
    }

    getLastWebPreferences(): null {
        return null;
    }

    close(): void {
        hostNotify('window.close', { window: this.label });
    }

    /** Resolves once a page finished loading in this webview (at once if one already has). */
    whenLoaded(): Promise<void> {
        if (this.url !== '') {
            return Promise.resolve();
        }
        return new Promise<void>((resolve) => this.once('did-finish-load', () => resolve()));
    }

    /** @internal The core reported a finished load. */
    didLoad(url: string): void {
        const navigated = url !== this.url && this.url !== '';
        this.url = url;
        this.mainFrame.url = url;
        if (navigated) {
            this.emit('did-navigate', {}, url);
        }
        const waiters = this.loadWaiters;
        this.loadWaiters = [];
        for (const resolve of waiters) {
            resolve();
        }
        this.emit('did-finish-load');
    }

    /** @internal The webview is gone. */
    markDestroyed(): void {
        if (this.destroyed) {
            return;
        }
        this.destroyed = true;
        contentsByLabel.delete(this.label);
        this.emit('destroyed');
    }

    /** @internal The event object a handler of `ipcMain.handle` receives. */
    ipcEvent(url: string): IpcEvent {
        return { sender: this, senderFrame: { url }, frameId: 0, processId: 0 };
    }
}

export interface TauriWindowOptions {
    readonly url: string;
    readonly title?: string;
    readonly width?: number;
    readonly height?: number;
    readonly minWidth?: number;
    readonly minHeight?: number;
    readonly show?: boolean;
    readonly backgroundColor?: string;
    /** The Content-Security-Policy header the core stamps on the app's pages. */
    readonly csp: string;
}

let nextWindowId = 1;

/** A Tauri window as the main-process code sees it, with its page's TauriWebContents. */
export class TauriBrowserWindow extends EventEmitter {
    readonly id = nextWindowId++;
    readonly label: string;
    readonly webContents: TauriWebContents;
    private destroyed = false;
    /** The window's content view: its child views are scene views (#483), webviews of this window in the core. */
    readonly contentView = {
        addChildView: (view: WebContentsView): void => view.attachTo(this.label),
        // The view's webview goes with webContents.close() (sceneView.ts closes it right after).
        removeChildView: (_view: WebContentsView): void => {},
    };

    constructor(label: string) {
        super();
        this.label = label;
        this.webContents = new TauriWebContents(label);
        contentsByLabel.set(label, this.webContents);
        windowsByLabel.set(label, this);
    }

    /** Opens a window with one webview on `url` in the core; resolves once the page loaded. */
    static async open(label: string, options: TauriWindowOptions): Promise<TauriBrowserWindow> {
        const win = new TauriBrowserWindow(label);
        const loaded = new Promise<void>((resolve) => {
            win.webContents.once('did-finish-load', () => resolve());
        });
        await hostRequest('window.create', { window: label, ...options });
        await loaded;
        return win;
    }

    /**
     * The window the core opened at launch (the main window), seen from here.
     * Called before anything awaits, so none of its load or focus events is missed.
     */
    static adopt(label: string): TauriBrowserWindow {
        return windowsByLabel.get(label) ?? new TauriBrowserWindow(label);
    }

    /** Hands the core the pages' policy (their requests wait for it); answers the URL the core loaded. */
    async attach(csp: string): Promise<string> {
        const url = await hostRequest('window.attach', { window: this.label, csp });
        return typeof url === 'string' ? url : '';
    }

    static getAllWindows(): TauriBrowserWindow[] {
        return [...windowsByLabel.values()].filter((win) => !win.destroyed);
    }

    static getFocusedWindow(): TauriBrowserWindow | null {
        return (focusedLabel && windowsByLabel.get(focusedLabel)) || null;
    }

    static fromWebContents(contents: unknown): TauriBrowserWindow | null {
        return contents instanceof TauriWebContents ? windowsByLabel.get(contents.label) ?? null : null;
    }

    static fromId(id: number): TauriBrowserWindow | null {
        return TauriBrowserWindow.getAllWindows().find((win) => win.id === id) ?? null;
    }

    isDestroyed(): boolean {
        return this.destroyed;
    }

    isMinimized(): boolean {
        return false;
    }

    isFocused(): boolean {
        return focusedLabel === this.label;
    }

    restore(): void {
        hostNotify('window.focus', { window: this.label });
    }

    focus(): void {
        hostNotify('window.focus', { window: this.label });
    }

    show(): void {
        hostNotify('window.show', { window: this.label });
    }

    setTitle(title: string): void {
        hostNotify('window.setTitle', { window: this.label, title });
    }

    /**
     * #523: a system notification (notifications.rs), and for `attention` the
     * window asks for the person's attention too (taskbar flash, Dock bounce,
     * urgency hint). A click on it emits `notification-click` on the app with
     * this window and `chat`.
     */
    showNotification(notice: { readonly title: string; readonly body: string; readonly chat?: string; readonly attention?: boolean }): Promise<void> {
        return hostRequest('notification.show', { window: this.label, ...notice }).then(() => undefined);
    }

    setDocumentEdited(_edited: boolean): void {
        // macOS only; nothing to do on Tauri yet.
    }

    loadURL(url: string): Promise<void> {
        return this.webContents.loadURL(url);
    }

    /** Close: `close` listeners may prevent it, then the window goes. */
    close(): void {
        let prevented = false;
        this.emit('close', { preventDefault: () => { prevented = true; } });
        if (!prevented) {
            this.destroy();
        }
    }

    destroy(): void {
        hostNotify('window.destroy', { window: this.label });
    }

    /** @internal The core destroyed the window. */
    markDestroyed(): void {
        if (this.destroyed) {
            return;
        }
        this.destroyed = true;
        windowsByLabel.delete(this.label);
        if (focusedLabel === this.label) {
            focusedLabel = null;
        }
        this.webContents.markDestroyed();
        this.emit('closed');
        if (windowsByLabel.size === 0) {
            app.emit('window-all-closed');
        }
    }
}

export const BrowserWindow = TauriBrowserWindow;
export type BrowserWindow = TauriBrowserWindow;
export type WebContents = TauriWebContents;

export const webContents = {
    fromId: (id: number): TauriWebContents | undefined => [...contentsByLabel.values()].find((contents) => contents.id === id),
    getAllWebContents: (): TauriWebContents[] => [...contentsByLabel.values()],
    getFocusedWebContents: (): TauriWebContents | null => (focusedLabel ? contentsByLabel.get(focusedLabel) ?? null : null),
};

/** A window event the core reported (`window.event`). */
export function handleWindowEvent(params: unknown): void {
    const { window: label, event, url } = (params ?? {}) as { window?: unknown; event?: unknown; url?: unknown };
    if (typeof label !== 'string') {
        return;
    }
    const win = windowsByLabel.get(label);
    switch (event) {
        case 'loaded':
            contentsByLabel.get(label)?.didLoad(typeof url === 'string' ? url : '');
            break;
        case 'focus':
            focusedLabel = label;
            if (win) {
                win.emit('focus');
                app.emit('browser-window-focus', {}, win);
            }
            break;
        case 'blur':
            if (focusedLabel === label) {
                focusedLabel = null;
            }
            win?.emit('blur');
            break;
        case 'close-requested':
            // The core prevented the close: main's listeners decide (unsaved editors, #14).
            win?.close();
            break;
        case 'destroyed':
            if (win) {
                win.markDestroyed();
            } else {
                contentsByLabel.get(label)?.markDestroyed();
            }
            break;
        default:
            break;
    }
}

/** #523: the person clicked a system notification (`notification.click`): the core already focused its window. */
export function handleNotificationClick(params: unknown): void {
    const { window: label, chat } = (params ?? {}) as { window?: unknown; chat?: unknown };
    const win = typeof label === 'string' ? windowsByLabel.get(label) : undefined;
    if (win && !win.isDestroyed()) {
        app.emit('notification-click', {}, win, typeof chat === 'string' ? chat : null);
    }
}

// -- IPC --------------------------------------------------------------------------------

type InvokeHandler = (event: IpcEvent, ...args: unknown[]) => unknown;
const invokeHandlers = new Map<string, InvokeHandler>();

/**
 * The page loads while the services boot (the core opens the window at
 * launch), so its first calls can arrive before their handlers exist: they
 * wait here until the entry opens IPC, and run then, in order.
 */
let openIpcGate: () => void = () => {};
const ipcOpen = new Promise<void>((resolve) => {
    openIpcGate = resolve;
});

/**
 * Every handler is registered: calls that waited run, later ones run at once.
 * #499: the core holds the page's calls to its own channels (workspace,
 * terminal) until now too; this follows the `host.workspace.set` of the
 * folder the window opened with, and the core applies both in order.
 */
export function openIpc(): void {
    openIpcGate();
    hostNotify('ipc.open');
}

type OneWayListener = (event: { readonly sender: TauriWebContents; readonly senderFrame: { readonly url: string } }, ...args: unknown[]) => void;
const oneWayListeners = new Map<string, OneWayListener[]>();

export const ipcMain = {
    handle(channel: string, handler: InvokeHandler): void {
        if (invokeHandlers.has(channel)) {
            throw new Error(`Attempted to register a second handler for '${channel}'.`);
        }
        invokeHandlers.set(channel, handler);
    },
    removeHandler(channel: string): void {
        invokeHandlers.delete(channel);
    },
    /** One-way messages: only the scene view's bridge sends one (#16, #483: `scene.message`). */
    on(channel: string, listener: OneWayListener): void {
        oneWayListeners.set(channel, [...(oneWayListeners.get(channel) ?? []), listener]);
    },
};

/**
 * `ipc.invoke` from the core: a call of `window.codexr` from the webview
 * `window` showing `url`. The handlers registered by ipc.ts run, with their
 * own trusted-origin check on `url`.
 */
export async function handleInvoke(params: unknown): Promise<unknown> {
    const { window: label, url, channel, args } = (params ?? {}) as { window?: unknown; url?: unknown; channel?: unknown; args?: unknown };
    if (typeof label !== 'string' || typeof channel !== 'string') {
        throw new Error('Malformed IPC call.');
    }
    // #489: the answer of a script this side ran in the page (executeJavaScript), never an ipcMain handler's.
    if (channel === WEBVIEW_EVAL_RESULT_CHANNEL) {
        const answer = toWebviewEvalResult(Array.isArray(args) ? decodeFromCore(args[0]) : null);
        const contents = contentsByLabel.get(label);
        if (!answer || !contents || contents instanceof TauriSceneContents) {
            throw new Error('Malformed evaluation result.');
        }
        settleEvaluation(label, answer.id, answer.ok, answer.value);
        return null;
    }
    await ipcOpen;
    const handler = invokeHandlers.get(channel);
    if (!handler) {
        throw new Error(`No handler registered for '${channel}'`);
    }
    const contents = contentsByLabel.get(label);
    if (!contents) {
        throw new Error(`No webview ${label}.`);
    }
    const decoded = Array.isArray(args) ? (decodeFromCore(args) as unknown[]) : [];
    const result = await handler(contents.ipcEvent(typeof url === 'string' ? url : ''), ...decoded);
    return encodeForCore(result);
}

// -- Scripts run in a webview (#483 scene, #489 app pages) -----------------------------------

/**
 * How long a script run in an app page may take: the smoke run's probes take
 * a minute or two on a cold runner. The limit only keeps a page that reloaded under the script from leaking its promise.
 */
const PAGE_EVAL_TIMEOUT_MS = 5 * 60_000;

interface PendingEval {
    readonly label: string;
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: Error) => void;
    readonly timer: NodeJS.Timeout;
}

const pendingEvals = new Map<string, PendingEval>();

/** Starts an evaluation under a fresh id (`start` asks the core to run the wrapper) and waits for its answer. */
function evaluateIn(label: string, timeoutMs: number, start: (id: string) => Promise<unknown>): Promise<unknown> {
    const id = crypto.randomUUID();
    return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
            pendingEvals.delete(id);
            reject(new Error(label.startsWith('scene-') ? 'The scene did not answer.' : `The page of ${label} did not answer.`));
        }, timeoutMs);
        timer.unref();
        pendingEvals.set(id, { label, resolve, reject, timer });
        start(id).catch((error: unknown) => {
            clearTimeout(timer);
            pendingEvals.delete(id);
            reject(error instanceof Error ? error : new Error(String(error)));
        });
    });
}

/** An evaluation's answer from the webview `label`; ids it did not start there are ignored. */
function settleEvaluation(label: string, id: string, ok: boolean, value: unknown): void {
    const pending = pendingEvals.get(id);
    if (!pending || pending.label !== label) {
        return;
    }
    pendingEvals.delete(id);
    clearTimeout(pending.timer);
    if (ok) {
        pending.resolve(value);
    } else {
        pending.reject(new Error(String(value)));
    }
}

// -- JSON codec (bytes) ---------------------------------------------------------------------

const NODE_BASE64: Base64 = {
    encode: (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'),
    decode: (text) => new Uint8Array(Buffer.from(text, 'base64')),
};

export function encodeForCore(value: unknown): unknown {
    return value === undefined ? null : encodeValue(value, NODE_BASE64);
}

export function decodeFromCore(value: unknown): unknown {
    return decodeValue(value, NODE_BASE64);
}

// -- Dialogs -----------------------------------------------------------------------------------

interface FileFilter {
    readonly name: string;
    readonly extensions: readonly string[];
}

interface OpenDialogOptions {
    readonly title?: string;
    readonly defaultPath?: string;
    readonly filters?: readonly FileFilter[];
    readonly properties?: readonly string[];
}

interface SaveDialogOptions {
    readonly title?: string;
    readonly defaultPath?: string;
    readonly filters?: readonly FileFilter[];
}

/**
 * O22 (#524): the commands coding agents run (agentTerminals.ts), reported to
 * the core so they die with the app even if this process crashes: the core
 * kills their process groups on exit (Unix) or holds them in a kill-on-close
 * Job Object (Windows). Notifications, applied in order by the core.
 */
export const agentProcesses = {
    track(pid: number): void {
        hostNotify('agentProcess.track', { pid });
    },
    untrack(pid: number): void {
        hostNotify('agentProcess.untrack', { pid });
    },
};

/** The dialog calls take an optional parent window first. */
function splitParent<T>(first: unknown, second: T | undefined): { window: string | null; options: T } {
    if (first instanceof TauriBrowserWindow) {
        return { window: first.label, options: second as T };
    }
    return { window: null, options: first as T };
}

export const dialog = {
    async showOpenDialog(first: unknown, second?: OpenDialogOptions): Promise<{ canceled: boolean; filePaths: string[] }> {
        const { window, options } = splitParent(first, second);
        const properties = options.properties ?? [];
        const picked = await hostRequest('dialog.open', {
            window,
            title: options.title ?? null,
            defaultPath: options.defaultPath ?? null,
            filters: options.filters ?? [],
            directory: properties.includes('openDirectory'),
            multiple: properties.includes('multiSelections'),
        });
        const filePaths = Array.isArray(picked) ? picked.filter((entry): entry is string => typeof entry === 'string') : [];
        return { canceled: filePaths.length === 0, filePaths };
    },
    async showSaveDialog(first: unknown, second?: SaveDialogOptions): Promise<{ canceled: boolean; filePath: string }> {
        const { window, options } = splitParent(first, second);
        const picked = await hostRequest('dialog.save', {
            window,
            title: options.title ?? null,
            defaultPath: options.defaultPath ?? null,
            filters: options.filters ?? [],
        });
        return typeof picked === 'string' && picked ? { canceled: false, filePath: picked } : { canceled: true, filePath: '' };
    },
    /** #487: the OS's own message box, any number of buttons, with the defaults of messageBox.ts. */
    async showMessageBox(first: unknown, second?: MessageBoxOptions): Promise<{ response: number; checkboxChecked: boolean }> {
        const { window, options } = splitParent(first, second);
        const request = messageBoxRequest(window, options);
        return messageBoxResult(request, await hostRequest('dialog.message', request));
    },
    showErrorBox(title: string, content: string): void {
        void hostRequest('dialog.message', messageBoxRequest(null, { type: 'error', title, message: title, detail: content })).catch(() => undefined);
    },
};

// -- Clipboard, shell, network -------------------------------------------------------------------

export const clipboard = {
    writeText(text: string): void {
        hostRequest('clipboard.writeText', { text: String(text) }).catch((error: unknown) => console.warn(`[code-xr-ide] Clipboard write failed: ${String(error)}`));
    },
    /** Every caller awaits or returns it, so it answers a promise. */
    readText(): Promise<string> {
        return hostRequest('clipboard.readText').then((text) => (typeof text === 'string' ? text : ''));
    },
};

export const shell = {
    async openExternal(url: string): Promise<void> {
        await hostRequest('shell.openExternal', { url });
    },
    async trashItem(fullPath: string): Promise<void> {
        await hostRequest('shell.trashItem', { path: fullPath });
    },
    showItemInFolder(fullPath: string): void {
        hostRequest('shell.showItemInFolder', { path: fullPath }).catch((error: unknown) => console.warn(`[code-xr-ide] Reveal failed: ${String(error)}`));
    },
    async openPath(fullPath: string): Promise<string> {
        try {
            await hostRequest('shell.openPath', { path: fullPath });
            return '';
        } catch (error) {
            return String(error);
        }
    },
};

/** Node's fetch: it loses Chromium's system-proxy handling (noted in the migration plan). */
export const net = {
    fetch: (input: string | URL | Request, init?: RequestInit): Promise<Response> => fetch(input, init),
};

// -- Theme --------------------------------------------------------------------------------------

class TauriNativeTheme extends EventEmitter {
    private source: 'system' | 'light' | 'dark' = 'system';
    shouldUseDarkColors = false;

    get themeSource(): 'system' | 'light' | 'dark' {
        return this.source;
    }

    set themeSource(value: 'system' | 'light' | 'dark') {
        this.source = value;
        if (value !== 'system') {
            this.shouldUseDarkColors = value === 'dark';
        }
        hostRequest('theme.set', { theme: value === 'system' ? null : value })
            .then((dark) => {
                if (typeof dark === 'boolean' && dark !== this.shouldUseDarkColors) {
                    this.shouldUseDarkColors = dark;
                    this.emit('updated');
                }
            })
            .catch((error: unknown) => console.warn(`[code-xr-ide] Theme not applied: ${String(error)}`));
    }
}

export const nativeTheme = new TauriNativeTheme();

// -- Secrets ----------------------------------------------------------------------------------------

/**
 * Secret storage over the OS keyring (#482): the Rust core keeps one
 * random 256-bit key in the keyring (keyring crate: Keychain, Credential
 * Manager, Secret Service), handed to the sidecar once; strings are sealed
 * with AES-256-GCM. Secrets of the earlier builds are sealed again once
 * (profileMigration.ts, #488).
 *
 * #498: the key is asked for off the start-up path. A Secret Service that
 * does not answer (D-Bus waits 25 s) used to hold the whole sidecar back, so
 * the window's folder was not set and Search, Quick Open, the tab session and
 * terminal links failed for that session. Now the services start at once and
 * the secret store becomes ready later (`startSecrets`): until then the
 * vaults read nothing and hold every write (KeyVault waits on `whenReady`).
 */
const CIPHER_PREFIX = Buffer.from('cxr1');
let masterKey: Buffer | null = null;
let keyringBackend = 'basic_text';
let keyringError = 'the core did not answer';
let keyLoading: Promise<void> | null = null;
let secretsReady: Promise<void> | null = null;
let secretsSettled = false;

/** Why there is no secret store (the keyring's error), for the profile migration's message. */
export function keyringProblem(): string {
    return keyringError;
}

/** Asks the core for the keyring key, once. Never throws. */
function loadMasterKey(): Promise<void> {
    keyLoading ??= (async () => {
        try {
            const answer = (await hostRequest('secrets.masterKey')) as { key?: unknown; backend?: unknown } | null;
            if (answer && typeof answer.key === 'string') {
                const key = Buffer.from(answer.key, 'base64');
                if (key.length === 32) {
                    masterKey = key;
                    keyringBackend = typeof answer.backend === 'string' ? answer.backend : 'keyring';
                }
            }
        } catch (error) {
            keyringError = error instanceof Error ? error.message : String(error);
            console.warn(`[code-xr-ide] No OS keyring, so no secret store: ${keyringError}`);
        }
    })();
    return keyLoading;
}

/**
 * Starts making the secret store ready, in the background: the keyring key, then
 * `afterKey` (the profile migration's secrets step, which must finish before any
 * vault is read or written). Returns when the store is ready; never throws. The
 * first call decides `afterKey`; a vault that asks first gets the key alone.
 */
export function startSecrets(afterKey: () => Promise<void> = async () => undefined): Promise<void> {
    secretsReady ??= loadMasterKey()
        .then(afterKey)
        .catch((error: unknown) => console.warn(`[code-xr-ide] The secret store's start-up work failed: ${String(error)}`))
        .then(() => {
            secretsSettled = true;
        });
    return secretsReady;
}

export const safeStorage = {
    isEncryptionAvailable: (): boolean => masterKey !== null,
    getSelectedStorageBackend: (): string => keyringBackend,
    /** #498: whether the keyring answered (or failed) and the start-up migration ran. */
    isReady: (): boolean => secretsSettled,
    /** #498: resolves once `isReady()`; asks for the key if nothing did yet. */
    whenReady: (): Promise<void> => startSecrets(),
    encryptString(plain: string): Buffer {
        if (!masterKey) {
            throw new Error('Encryption is not available: no OS keyring.');
        }
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
        const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
        return Buffer.concat([CIPHER_PREFIX, iv, cipher.getAuthTag(), body]);
    },
    decryptString(sealed: Buffer): string {
        if (!masterKey) {
            throw new Error('Decryption is not available: no OS keyring.');
        }
        if (sealed.length < 32 || !sealed.subarray(0, 4).equals(CIPHER_PREFIX)) {
            throw new Error('Not a Code-XR ciphertext: secrets saved by an earlier build are sealed again at the first start (#488).');
        }
        const iv = sealed.subarray(4, 16);
        const tag = sealed.subarray(16, 32);
        const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(sealed.subarray(32)), decipher.final()]).toString('utf8');
    },
};

// -- Sessions: permissions and screen capture (#487) ------------------------------------------------

type PermissionCallback = (granted: boolean) => void;
type PermissionRequestHandler = (contents: TauriWebContents, permission: string, callback: PermissionCallback, details: { requestingUrl: string; mediaTypes?: string[] }) => void;

/** How long the core waits for an answer before it denies (src-tauri/src/permissions.rs waits a little longer). */
const PERMISSION_TIMEOUT_MS = 4000;

/**
 * A permission session as the IDE uses it. The webviews ask the core for every
 * permission (camera, microphone, geolocation, notifications, clipboard
 * read, XR, display capture...); the core asks here (`permission.request`)
 * and the session's handler decides: the scene's session
 * grants XR right after Enter XR (sceneXrPolicy.ts) and nothing else; the
 * app's windows have no handler and are denied everything.
 *
 * Screen capture cannot be answered with a source picked here: a system
 * webview takes no stream from outside. The display-media handler's presence
 * says the session may capture; the core then lets the engine run its own
 * picker for a scene on its own origin (allowScreenShareRequest's rule).
 *
 * A system webview gives no hook on a page's subresource requests: the scene
 * view is kept to the core's navigation rule (only its own server) and to the
 * local copies of the libraries the scene loads (localSceneLibraries), so it
 * needs no CDN.
 */
export class TauriSession {
    private permissionHandler: PermissionRequestHandler | null = null;
    private displayMedia = false;

    setPermissionRequestHandler(handler: PermissionRequestHandler | null): void {
        this.permissionHandler = handler;
    }

    setDisplayMediaRequestHandler(handler: unknown): void {
        this.displayMedia = typeof handler === 'function';
    }

    /** @internal Whether a capture request may reach the engine's own picker. */
    allowsDisplayMedia(): boolean {
        return this.displayMedia;
    }

    /** @internal The session's answer to one request, false without a handler or an answer in time. */
    decide(contents: TauriWebContents, permission: string, details: { requestingUrl: string; mediaTypes?: string[] }): Promise<boolean> {
        const handler = this.permissionHandler;
        if (!handler) {
            console.warn(`[code-xr-ide] Denied permission request: ${permission}`);
            return Promise.resolve(false);
        }
        return new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => resolve(false), PERMISSION_TIMEOUT_MS);
            timer.unref();
            try {
                handler(contents, permission, (granted) => {
                    clearTimeout(timer);
                    resolve(granted === true);
                }, details);
            } catch (error) {
                clearTimeout(timer);
                console.warn(`[code-xr-ide] A permission handler failed: ${String(error)}`);
                resolve(false);
            }
        });
    }
}

export type Session = TauriSession;

const sessions = new Map<string, TauriSession>();

export const session = {
    defaultSession: new TauriSession(),
    fromPartition(partition: string): TauriSession {
        let found = sessions.get(partition);
        if (!found) {
            found = new TauriSession();
            sessions.set(partition, found);
        }
        return found;
    },
};

/** Tauri's permission names (wry's PermissionKind) as the session's handlers name them (sceneView.ts, security.ts). */
export function sessionPermission(kind: string): { permission: string; mediaTypes?: string[] } {
    switch (kind) {
        case 'microphone':
            return { permission: 'media', mediaTypes: ['audio'] };
        case 'camera':
            return { permission: 'media', mediaTypes: ['video'] };
        case 'midi':
            return { permission: 'midiSysex' };
        case 'pointer-lock':
            return { permission: 'pointerLock' };
        case 'file-system-access':
            return { permission: 'fileSystem' };
        case 'other':
            // A request with no name of its own, an immersive XR session among them.
            return { permission: 'unknown' };
        default:
            return { permission: kind };
    }
}

function sameOrigin(url: string, other: string): boolean {
    try {
        return new URL(url).origin === new URL(other).origin && new URL(url).origin !== 'null';
    } catch {
        return false;
    }
}

/**
 * `permission.request {webview, kind, url}` from the core: whether the
 * webview `webview` showing `url` may have `kind`. Answers a boolean.
 */
export async function handlePermissionRequest(params: unknown): Promise<boolean> {
    const { webview: label, kind, url } = (params ?? {}) as { webview?: unknown; kind?: unknown; url?: unknown };
    const contents = typeof label === 'string' ? contentsByLabel.get(label) : undefined;
    if (!contents || typeof kind !== 'string' || typeof url !== 'string') {
        return false;
    }
    const owner = contents instanceof TauriSceneContents ? contents.session() : session.defaultSession;
    if (kind === 'display-capture') {
        // COLLAB-IDE-1's rule (sceneScreenShare.ts allowScreenShareRequest): the scene's own origin only.
        const allowed = owner.allowsDisplayMedia() && contents instanceof TauriSceneContents && sameOrigin(url, contents.getURL());
        console.warn(`[code-xr-ide] ${allowed ? 'Scene view: screen capture goes to the system picker' : 'Refused a screen capture request'} from ${url}`);
        return allowed;
    }
    const { permission, mediaTypes } = sessionPermission(kind);
    return owner.decide(contents, permission, { requestingUrl: url, ...(mediaTypes ? { mediaTypes } : {}) });
}

// -- The scene view (#483) ---------------------------------------------------------------------

/** How long a script run in the scene may take to answer. */
const SCENE_EVAL_TIMEOUT_MS = 10_000;
let nextSceneId = 1;

interface SceneRect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

/** A scene view's webview: created in the core on its first load. */
class TauriSceneContents extends TauriWebContents {
    private created = false;
    private readonly view: WebContentsView;
    private readonly owner: TauriSession;

    constructor(label: string, view: WebContentsView, owner: TauriSession) {
        super(label);
        this.view = view;
        this.owner = owner;
        contentsByLabel.set(label, this);
    }

    /** The session it was made with (webPreferences.session): its handlers answer its permissions. */
    session(): TauriSession {
        return this.owner;
    }

    /** Whether the core has the webview yet. */
    isCreated(): boolean {
        return this.created;
    }

    override loadURL(url: string): Promise<void> {
        const window = this.view.parentLabel();
        if (!window) {
            return Promise.reject(new Error('The scene view is in no window.'));
        }
        const loaded = new Promise<void>((resolve) => this.loadWaiters.push(resolve));
        if (this.created) {
            return hostRequest('scene.navigate', { webview: this.label, url }).then(() => loaded);
        }
        return hostRequest('scene.create', { window, webview: this.label, url, ...this.view.placement() }).then(() => {
            this.created = true;
            // Bounds the renderer sent while the webview was being made.
            this.view.place();
            return loaded;
        });
    }

    /**
     * Runs the expression `code` in the scene and answers its value. A Tauri
     * webview's eval answers nothing and cannot count as the person's gesture
     * (`userGesture`, ignored): the scene bridge answers instead (sceneBridge.ts).
     */
    override executeJavaScript(code: string, _userGesture?: boolean): Promise<unknown> {
        return evaluateIn(this.label, SCENE_EVAL_TIMEOUT_MS, (id) => hostRequest('scene.eval', { webview: this.label, script: sceneEvalScript(id, code) }));
    }

    override close(): void {
        if (this.created) {
            hostNotify('scene.close', { webview: this.label });
        } else {
            this.markDestroyed();
        }
    }
}

/**
 * The scene view (src/main/analysis/sceneView.ts): a second webview of its window in the core (src-tauri/src/
 * scene.rs), placed over the renderer's slot, hidden and shown. It is made
 * on its first `loadURL`, with the bounds and visibility set before.
 */
export class WebContentsView {
    readonly webContents: TauriSceneContents;
    private parent: string | null = null;
    private bounds: SceneRect | null = null;
    private visible = true;

    constructor(options?: { webPreferences?: { session?: unknown } }) {
        const chosen = options?.webPreferences?.session;
        this.webContents = new TauriSceneContents(`scene-${nextSceneId++}`, this, chosen instanceof TauriSession ? chosen : session.defaultSession);
    }

    setBounds(bounds: SceneRect): void {
        this.bounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
        this.place();
    }

    setVisible(visible: boolean): void {
        this.visible = visible;
        this.place();
    }

    /** @internal The window's contentView.addChildView. */
    attachTo(window: string): void {
        this.parent = window;
    }

    /** @internal */
    parentLabel(): string | null {
        return this.parent;
    }

    /** @internal Where the webview goes: its bounds, or null while hidden. */
    placement(): { bounds: SceneRect | null; visible: boolean } {
        return { bounds: this.visible ? this.bounds : null, visible: this.visible && this.bounds !== null };
    }

    /** @internal Tells the core where the webview is (in order: the core applies these as they come). */
    place(): void {
        if (this.webContents.isCreated() && !this.webContents.isDestroyed()) {
            hostNotify('scene.setBounds', { webview: this.webContents.label, bounds: this.placement().bounds });
        }
    }
}

/**
 * A message of a scene view's bridge (`scene.message`, src-tauri `codexr_scene`):
 * the core checked it comes from a scene view on its own server; what it asks
 * for is checked again here and by the listeners.
 */
export function handleSceneMessage(params: unknown): void {
    const { webview: label, url, message } = (params ?? {}) as { webview?: unknown; url?: unknown; message?: unknown };
    const contents = typeof label === 'string' ? contentsByLabel.get(label) : undefined;
    const checked = toSceneBridgeMessage(message);
    if (!(contents instanceof TauriSceneContents) || !checked || typeof url !== 'string') {
        return;
    }
    if (checked.type === 'eval-result') {
        settleEvaluation(contents.label, checked.id, checked.ok, checked.value);
        return;
    }
    // The sender frame is the scene's main frame: the bridge runs in the top frame only.
    const event = { sender: contents, senderFrame: contents.mainFrame };
    const [channel, value] = checked.type === 'scene-note' ? [SCENE_NOTE_CHANNEL, checked.note]
        : checked.type === 'scene-refactor' ? [SCENE_REFACTOR_CHANNEL, checked.proposal]
            : checked.type === 'save-file' ? [SCENE_SAVE_FILE_CHANNEL, checked.file]
                : [SCENE_OPEN_IN_EDITOR_CHANNEL, checked.target];
    for (const listener of oneWayListeners.get(channel) ?? []) {
        listener(event, value);
    }
}

/** The system webview's name on this OS, for Help > About. */
function webviewName(): string {
    return process.platform === 'win32' ? 'WebView2' : process.platform === 'darwin' ? 'WKWebView (WebKit)' : 'WebKitGTK';
}

/** #487: Help > About's and the status bar's versions: Tauri and the system webview (the core's `app.info`). */
export async function shellVersionList(): Promise<Array<[string, string]>> {
    try {
        const info = (await hostRequest('app.info')) as { tauri?: unknown; webview?: unknown } | null;
        return [['Tauri', typeof info?.tauri === 'string' ? info.tauri : ''], [webviewName(), typeof info?.webview === 'string' ? info.webview : '']];
    } catch {
        return [['Tauri', ''], [webviewName(), '']];
    }
}

// -- The application menu (#487) -----------------------------------------------------------------

/** What Menu.buildFromTemplate gives back, as the IDE uses it. */
class TauriMenu {
    readonly items: readonly MenuTemplateItem[];
    constructor(template: readonly MenuTemplateItem[]) {
        this.items = template;
    }
}

let applicationMenu: TauriMenu | null = null;
let menuClicks = new Map<string, MenuTemplateItem>();
let aboutPanelOptions: Readonly<Record<string, unknown>> = {};
let lastMenuSent = '';

function installMenu(): void {
    if (!applicationMenu) {
        return;
    }
    const clicks = new Map<string, MenuTemplateItem>();
    const items = menuNodes(applicationMenu.items, (item) => {
        const id = `js:${clicks.size + 1}`;
        clicks.set(id, item);
        return id;
    });
    menuClicks = clicks;
    const params = { items, about: aboutPanel(aboutPanelOptions, 'Code-XR IDE', app.getVersion()) };
    // The IDE sets the menu again whenever a setting it shows may have moved; an unchanged one is not redrawn.
    const sent = JSON.stringify(params);
    if (sent === lastMenuSent) {
        return;
    }
    lastMenuSent = sent;
    hostRequest('menu.set', params)
        .catch((error: unknown) => console.warn(`[code-xr-ide] The application menu was not set: ${String(error)}`));
}

/**
 * The application menu, drawn by the core with tauri::menu (src-tauri/src/menu.rs):
 * a menu bar on every window on Linux and Windows, the application menu on
 * macOS. Setting it again (keybindings, checkboxes, the display language)
 * replaces the whole menu.
 */
export const Menu = {
    buildFromTemplate: (template: readonly MenuTemplateItem[]): TauriMenu => new TauriMenu(template),
    setApplicationMenu: (menu: TauriMenu | null): void => {
        applicationMenu = menu;
        if (menu) {
            installMenu();
        } else {
            menuClicks = new Map();
            lastMenuSent = '';
            void hostRequest('menu.set', { items: [], about: null }).catch(() => undefined);
        }
    },
    getApplicationMenu: (): TauriMenu | null => applicationMenu,
};

/**
 * A click in the native menu (`menu.click {id, window}`): the item's own click
 * with the arguments (item, window, event): a checkbox already flipped, the focused window,
 * or the roles the sidecar owns: Close and Quit go through the windows' close
 * handlers (unsaved editors).
 */
export function handleMenuClick(params: unknown): void {
    const { id, window: label } = (params ?? {}) as { id?: unknown; window?: unknown };
    const win = (typeof label === 'string' ? windowsByLabel.get(label) : undefined) ?? TauriBrowserWindow.getFocusedWindow() ?? TauriBrowserWindow.getAllWindows()[0] ?? null;
    if (id === 'role:close') {
        win?.close();
        return;
    }
    if (id === 'role:quit') {
        const open = TauriBrowserWindow.getAllWindows();
        if (open.length === 0) {
            app.quit();
        }
        for (const each of open) {
            each.close();
        }
        return;
    }
    const item = typeof id === 'string' ? menuClicks.get(id) : undefined;
    if (!item?.click) {
        return;
    }
    const clicked = item.type === 'checkbox' ? { ...item, checked: item.checked !== true } : item;
    item.click(clicked, win ?? undefined, {});
}
interface StubImage {
    readonly path: string;
    isEmpty(): boolean;
    resize(size: { width?: number; height?: number }): StubImage;
}

export const nativeImage = {
    createFromPath(file: string): StubImage {
        const image: StubImage = { path: file, isEmpty: () => false, resize: () => image };
        return image;
    },
};
