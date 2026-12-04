/**
 * The desktop seam's Tauri implementation (#480/#482): the subset of the
 * Electron API the main-process code uses (src/main/host/desktop.ts),
 * implemented in the Node sidecar by asking the Rust core over JSON-RPC.
 *
 * The sidecar build (scripts/viteConfigs.mjs) resolves every import of
 * `src/main/host/desktop.ts` to this file, so the services run unchanged.
 * Each Tauri webview gets a WebContents-like object (`id`, `send`,
 * `isDestroyed`, `getURL`, its events) and each window a BrowserWindow-like
 * one; the window key of the main-process code (`webContents.id`) keeps
 * working.
 *
 * What Tauri cannot do yet degrades with one logged "not yet on Tauri (Rn)"
 * line and never throws at import or start-up: the scene view (R5),
 * extension webviews (R6), menus and the About box (R9), the screen picker
 * and dialogs with more than three buttons (R9).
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

export const DESKTOP_SHELL: 'electron' | 'tauri' = 'tauri';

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

/** Logs, once per feature, that something is not on Tauri yet and in which story it comes. */
export function notYetOnTauri(feature: string, story: string): void {
    if (!notYetLogged.has(feature)) {
        notYetLogged.add(feature);
        console.warn(`[code-xr-ide] ${feature}: not yet on Tauri (${story}).`);
    }
}

// -- Paths and app identity -------------------------------------------------------

/** out/sidecar/index.cjs lives in apps/ide (unpackaged; packaging is R12). Read lazily: the bundle is CommonJS. */
function appPath(): string {
    return path.resolve(__dirname, '..', '..');
}
/** The same folder name Electron derives from package.json, so both shells share the profile until R10. */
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

type PathName = 'userData' | 'appData' | 'temp' | 'home' | 'logs' | 'sessionData';

class TauriApp extends EventEmitter {
    readonly isPackaged = false;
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

    /** Electron's quit: `will-quit` handlers run, then the core ends the app. */
    quit(): void {
        this.exit(0);
    }

    exit(code = 0): void {
        if (this.quitting) {
            return;
        }
        this.quitting = true;
        this.emit('before-quit');
        this.emit('will-quit', { preventDefault: () => {} });
        // The services stop their children asynchronously: give them a moment, as Electron's quit does.
        setTimeout(() => {
            void hostRequest('app.exit', { code }).catch(() => undefined).finally(() => process.exit(code));
        }, 250).unref();
        setTimeout(() => process.exit(code), 3000).unref();
    }

    setAboutPanelOptions(): void {
        notYetOnTauri('About panel', 'R9');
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
    readonly senderFrame: { readonly url: string };
    readonly frameId: number;
    readonly processId: number;
}

/** A Tauri webview seen as Electron's WebContents (the subset main uses). */
export class TauriWebContents extends EventEmitter {
    readonly id = nextContentsId++;
    readonly label: string;
    private url = '';
    private destroyed = false;
    private loadWaiters: Array<() => void> = [];
    /** Electron's main frame; the scene bridge compares it with the sender frame. */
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

    focus(): void {
        hostNotify('window.focus', { window: this.label });
    }

    /** Navigates the webview and resolves when the page finished loading. */
    loadURL(url: string): Promise<void> {
        const loaded = new Promise<void>((resolve) => this.loadWaiters.push(resolve));
        return hostRequest('window.navigate', { window: this.label, url }).then(() => loaded);
    }

    reload(): void {
        void this.loadURL(this.url);
    }

    executeJavaScript(_code: string, _userGesture?: boolean): Promise<unknown> {
        notYetOnTauri('Running a script in a webview (smoke probes, scene XR)', 'R5/R11');
        return Promise.reject(new Error('Running a script in a webview is not yet on Tauri.'));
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

/** A Tauri window seen as Electron's BrowserWindow (the subset main uses). */
export class TauriBrowserWindow extends EventEmitter {
    readonly id = nextWindowId++;
    readonly label: string;
    readonly webContents: TauriWebContents;
    private destroyed = false;
    /** Electron's contentView: child views are the scene view, not yet on Tauri (R5). */
    readonly contentView = {
        addChildView: (): void => notYetOnTauri('Child views of a window (the scene view)', 'R5'),
        removeChildView: (): void => {},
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

    setDocumentEdited(_edited: boolean): void {
        // macOS only; nothing to do on Tauri yet.
    }

    loadURL(url: string): Promise<void> {
        return this.webContents.loadURL(url);
    }

    /** Electron's close: `close` listeners may prevent it, then the window goes. */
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

/** Every handler is registered: calls that waited run, later ones run at once. */
export function openIpc(): void {
    openIpcGate();
}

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
    on(channel: string, _listener: (...args: unknown[]) => void): void {
        // Only the scene view's preload sends one-way messages (#16): it comes with the scene view (R5).
        notYetOnTauri(`One-way IPC ${channel} (the scene bridge)`, 'R5');
    },
};

/**
 * `ipc.invoke` from the core: a call of `window.codexr` from the webview
 * `window` showing `url`. The handlers registered by ipc.ts run as on
 * Electron, including their own trusted-origin check on `url`.
 */
export async function handleInvoke(params: unknown): Promise<unknown> {
    const { window: label, url, channel, args } = (params ?? {}) as { window?: unknown; url?: unknown; channel?: unknown; args?: unknown };
    if (typeof label !== 'string' || typeof channel !== 'string') {
        throw new Error('Malformed IPC call.');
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

interface MessageBoxOptions {
    readonly type?: string;
    readonly buttons?: readonly string[];
    readonly defaultId?: number;
    readonly cancelId?: number;
    readonly title?: string;
    readonly message: string;
    readonly detail?: string;
    readonly checkboxLabel?: string;
}

/** Electron's dialog calls take an optional parent window first. */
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
    async showMessageBox(first: unknown, second?: MessageBoxOptions): Promise<{ response: number; checkboxChecked: boolean }> {
        const { window, options } = splitParent(first, second);
        const buttons = options.buttons && options.buttons.length > 0 ? [...options.buttons] : ['OK'];
        const cancelId = options.cancelId ?? (buttons.length > 1 ? buttons.length - 1 : 0);
        if (buttons.length > 3) {
            notYetOnTauri('Native dialogs with more than three buttons', 'R9');
            console.warn(`[code-xr-ide] Answered "${buttons[cancelId] ?? ''}" to: ${options.message}`);
            return { response: cancelId, checkboxChecked: false };
        }
        const response = await hostRequest('dialog.message', {
            window,
            kind: options.type ?? 'none',
            title: options.title ?? 'Code-XR',
            message: options.message,
            detail: options.detail ?? null,
            buttons,
            cancelId,
        });
        return { response: typeof response === 'number' ? response : cancelId, checkboxChecked: false };
    },
    showErrorBox(title: string, content: string): void {
        void hostRequest('dialog.message', { window: null, kind: 'error', title, message: title, detail: content, buttons: ['OK'], cancelId: 0 }).catch(() => undefined);
    },
};

// -- Clipboard, shell, network -------------------------------------------------------------------

export const clipboard = {
    writeText(text: string): void {
        hostRequest('clipboard.writeText', { text: String(text) }).catch((error: unknown) => console.warn(`[code-xr-ide] Clipboard write failed: ${String(error)}`));
    },
    /** Electron's is synchronous; every caller here awaits or returns it, so a promise does. */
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
 * Electron's safeStorage over the OS keyring (#482): the Rust core keeps one
 * random 256-bit key in the keyring (keyring crate: Keychain, Credential
 * Manager, Secret Service), handed to the sidecar once at start-up; strings
 * are sealed with AES-256-GCM. Electron's own ciphertexts (Chromium OSCrypt)
 * are not readable here: R10 migrates them.
 */
const CIPHER_PREFIX = Buffer.from('cxr1');
let masterKey: Buffer | null = null;
let keyringBackend = 'basic_text';

export const safeStorage = {
    isEncryptionAvailable: (): boolean => masterKey !== null,
    getSelectedStorageBackend: (): string => keyringBackend,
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
            throw new Error('Not a Code-XR (Tauri) ciphertext: secrets saved by the Electron build are migrated in R10.');
        }
        const iv = sealed.subarray(4, 16);
        const tag = sealed.subarray(16, 32);
        const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(sealed.subarray(32)), decipher.final()]).toString('utf8');
    },
};

/** Fetches what the host needs before the services start (the keyring key). Never throws. */
export async function initTauriHost(): Promise<void> {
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
        console.warn(`[code-xr-ide] No OS keyring, so no secret store: ${error instanceof Error ? error.message : String(error)}`);
    }
}

// -- Not yet on Tauri ---------------------------------------------------------------------------------

class StubSession {
    readonly protocol = {
        handle: (): void => notYetOnTauri('A webview session protocol handler (scene libraries)', 'R5'),
        unhandle: (): void => {},
    };
    readonly webRequest = {
        onBeforeRequest: (): void => notYetOnTauri('Request filtering of a webview session', 'R5'),
        onHeadersReceived: (): void => {},
    };
    setPermissionRequestHandler(): void {
        notYetOnTauri('Webview permission handlers', 'R9');
    }
    setPermissionCheckHandler(): void {}
    setDisplayMediaRequestHandler(): void {
        notYetOnTauri('Screen sharing from the scene', 'R9');
    }
}

export const session = {
    defaultSession: new StubSession(),
    fromPartition: (_partition: string): StubSession => new StubSession(),
};

export const protocol = {
    registerSchemesAsPrivileged: (): void => {},
    handle: (scheme: string): void => notYetOnTauri(`The ${scheme}: protocol (extension webviews)`, 'R6'),
};

export class WebContentsView {
    constructor() {
        notYetOnTauri('The scene view beside the code', 'R5');
        throw new Error('The scene view is not yet on Tauri (R5): use "Open in browser" for this scene.');
    }
}

export const desktopCapturer = {
    getSources: (): Promise<never> => {
        notYetOnTauri('The screen picker', 'R9');
        return Promise.reject(new Error('The screen picker is not yet on Tauri (R9).'));
    },
};

export const Menu = {
    buildFromTemplate: (template: readonly unknown[]): { items: readonly unknown[] } => ({ items: template }),
    setApplicationMenu: (_menu: unknown): void => notYetOnTauri('The application menu', 'R9'),
    getApplicationMenu: (): null => null,
};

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
