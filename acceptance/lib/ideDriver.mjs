// The real Code-XR IDE (the Tauri build in apps/ide/src-tauri/target/release)
// driven like a person would, through W3C WebDriver: tauri-driver in front of
// WebKitWebDriver (Linux; `apt install webkit2gtk-driver`, `cargo install
// tauri-driver`). Each IdeDriver gets its own X display (Xvfb), WebDriver
// ports and profile folder (CODEXR_USER_DATA), so several can run at once and
// none touches a real profile.
//
// A small W3C client over fetch (no extra dependency): find, click, type,
// keys, run a script in the page, wait for a condition, screenshot.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from './project.mjs';

export const IDE_BINARY = process.env.CODEXR_IDE_BINARY
    || path.join(REPO_ROOT, 'apps', 'ide', 'src-tauri', 'target', 'release', process.platform === 'win32' ? 'codexr-ide.exe' : 'codexr-ide');
const TAURI_DRIVER = process.env.TAURI_DRIVER || path.join(os.homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'tauri-driver.exe' : 'tauri-driver');
const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf'; // the W3C WebDriver element key

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
        server.on('error', reject);
    });
}

/** Why the IDE layer cannot run here, or null when it can. */
export function ideLayerUnavailable() {
    if (process.platform !== 'linux') { return 'the IDE layer drives WebKitWebDriver, which exists on Linux only'; }
    if (!fs.existsSync(IDE_BINARY)) { return `no IDE build at ${IDE_BINARY} (run \`npm run ide:build\`)`; }
    if (!fs.existsSync(TAURI_DRIVER)) { return 'tauri-driver is missing (`cargo install tauri-driver --locked`)'; }
    if (spawnSync('which', ['WebKitWebDriver']).status !== 0) { return 'WebKitWebDriver is missing (`apt install webkit2gtk-driver`)'; }
    if (!process.env.DISPLAY && spawnSync('which', ['Xvfb']).status !== 0) { return 'no DISPLAY and no Xvfb'; }
    return null;
}

/** An Xvfb display of our own (or the existing DISPLAY when there is one and CODEXR_ACCEPTANCE_XVFB is not set). */
async function startDisplay() {
    if (process.env.DISPLAY && !process.env.CODEXR_ACCEPTANCE_XVFB) { return { display: process.env.DISPLAY, stop() {} }; }
    for (let attempt = 0; attempt < 20; attempt += 1) {
        const number = 90 + Math.floor(Math.random() * 400);
        if (fs.existsSync(`/tmp/.X${number}-lock`)) { continue; }
        const xvfb = spawn('Xvfb', [`:${number}`, '-screen', '0', '1600x1000x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
        await sleep(700);
        if (xvfb.exitCode === null) { return { display: `:${number}`, stop() { xvfb.kill(); } }; }
    }
    throw new Error('could not start Xvfb');
}

export class IdeDriver {
    /**
     * Launches the IDE on `folder` with a fresh profile.
     * @param {{ folder: string, profile?: string, env?: Record<string, string>, args?: string[], settings?: object }} options
     */
    static async launch({ folder, profile, env = {}, args = [], settings } = {}) {
        const why = ideLayerUnavailable();
        if (why) { throw new Error(why); }
        const userData = profile ?? fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-acceptance-profile-'));
        if (settings) {
            fs.mkdirSync(userData, { recursive: true });
            fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(settings, null, 2));
        }
        const screen = await startDisplay();
        const port = await freePort();
        // The kernel may hand the same free port out twice in a row: tauri-driver then spins on it.
        let nativePort = await freePort();
        while (nativePort === port) { nativePort = await freePort(); }
        const log = [];
        const driverEnv = {
            ...process.env, ...env, DISPLAY: screen.display,
            CODEXR_NODE: process.env.CODEXR_NODE || process.execPath, CODEXR_USER_DATA: userData,
        };
        // A D-Bus session of its own, as the smoke run uses (the keyring and portals expect one).
        const command = spawnSync('which', ['dbus-run-session']).status === 0 ? 'dbus-run-session' : TAURI_DRIVER;
        const commandArgs = command === TAURI_DRIVER ? [] : ['--', TAURI_DRIVER];
        const driver = spawn(command, [...commandArgs, '--port', String(port), '--native-port', String(nativePort)], { env: driverEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
        driver.stdout.on('data', (chunk) => log.push(String(chunk)));
        driver.stderr.on('data', (chunk) => log.push(String(chunk)));
        const ide = new IdeDriver({ port, nativePort, driver, screen, userData, folder, log });
        await ide.waitForDriver();
        const session = await ide.request('POST', '/session', {
            capabilities: { alwaysMatch: { 'tauri:options': { application: IDE_BINARY, args: [`--folder=${folder}`, ...args] } } },
        });
        ide.sessionId = session.sessionId;
        await ide.waitFor(() => typeof window.codexr === 'object' && document.readyState === 'complete', { timeout: 60000, what: 'the IDE window' });
        return ide;
    }

    constructor({ port, nativePort, driver, screen, userData, folder, log }) {
        Object.assign(this, { port, nativePort, driver, screen, userData, folder, log });
        this.sessionId = null;
    }

    async waitForDriver() {
        for (let i = 0; i < 60; i += 1) {
            try { await fetch(`http://127.0.0.1:${this.port}/status`); return; } catch { await sleep(250); }
        }
        throw new Error(`tauri-driver did not start: ${this.log.join('').slice(-500)}`);
    }

    async request(method, route, body) {
        const response = await fetch(`http://127.0.0.1:${this.port}${route}`, {
            method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
        });
        const json = await response.json().catch(() => ({}));
        if (!response.ok) { throw new Error(`WebDriver ${method} ${route}: ${json?.value?.message ?? response.status}`); }
        return json.value;
    }

    session(route) { return `/session/${this.sessionId}${route}`; }

    /** Runs `fn` (a function, serialized) in the IDE page with `args`; returns its JSON result. Promises are awaited. */
    async exec(fn, ...args) {
        const source = `const done = arguments[arguments.length - 1];
            Promise.resolve((${fn.toString()}).apply(null, ${JSON.stringify(args)}))
                .then((value) => done({ ok: true, value }), (error) => done({ ok: false, error: String(error && error.stack || error) }));`;
        const result = await this.request('POST', this.session('/execute/async'), { script: source, args: [] });
        if (!result?.ok) { throw new Error(`in the IDE page: ${result?.error}`); }
        return result.value;
    }

    /** Polls `fn` in the page until it returns something truthy. */
    async waitFor(fn, { timeout = 20000, interval = 250, what = 'a condition', args = [] } = {}) {
        const end = Date.now() + timeout;
        let last;
        while (Date.now() < end) {
            try {
                last = await this.exec(fn, ...args);
                if (last) { return last; }
            } catch (error) {
                last = error.message;
            }
            await sleep(interval);
        }
        throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)?.slice(0, 200)})`);
    }

    async find(selector) {
        const found = await this.request('POST', this.session('/element'), { using: 'css selector', value: selector });
        return found[ELEMENT];
    }

    async click(selector) {
        const id = await this.find(selector);
        await this.request('POST', this.session(`/element/${id}/click`), {});
    }

    /** Clicks the first visible element matching `selector` whose text is `text` (exact, trimmed) or matches a RegExp source. */
    async clickText(text, selector = 'button') {
        const clicked = await this.exec((sel, wanted, isRegex) => {
            const match = (value) => (isRegex ? new RegExp(wanted).test(value) : value === wanted);
            const target = [...document.querySelectorAll(sel)].find((node) => node.offsetParent !== null && match((node.textContent || '').trim()));
            if (!target) { return false; }
            target.scrollIntoView({ block: 'center' });
            target.click();
            return true;
        }, selector, text instanceof RegExp ? text.source : text, text instanceof RegExp);
        if (!clicked) { throw new Error(`no visible ${selector} with text ${text}`); }
    }

    /** Answers the workspace trust prompt with "Trust Folder" (Git, tasks, the Python language server need it). */
    /** Trusts the folder through its prompt; `label` is the button's text in the IDE's language. */
    async trustFolder(label = 'Trust Folder') {
        await this.waitFor((wanted) => [...document.querySelectorAll('button')].some((b) => b.offsetParent && b.textContent.trim() === wanted), { timeout: 30000, what: 'the trust prompt', args: [label] });
        await this.clickText(label);
        await this.waitFor(() => document.querySelector('[data-testid="trust-status"]')?.dataset.state === 'trusted', { timeout: 15000, what: 'trusted status' });
    }

    async type(selector, text) {
        const id = await this.find(selector);
        await this.request('POST', this.session(`/element/${id}/value`), { text });
    }

    /** Presses keys on the focused element: `keys('Control', 'p')` (WebDriver key names). */
    async keys(...names) {
        const map = { Control: '', Shift: '', Alt: '', Meta: '', Enter: '', Escape: '', Tab: '', ArrowDown: '', ArrowUp: '', ArrowLeft: '', ArrowRight: '', F1: '', F2: '', Backspace: '', Delete: '' };
        const codes = names.map((name) => map[name] ?? name);
        const down = codes.map((value) => ({ type: 'keyDown', value }));
        const up = [...codes].reverse().map((value) => ({ type: 'keyUp', value }));
        await this.request('POST', this.session('/actions'), { actions: [{ type: 'key', id: 'keyboard', actions: [...down, ...up] }] });
        await this.request('DELETE', this.session('/actions')).catch(() => {});
    }

    /** Saves a PNG of the window. */
    async screenshot(file) {
        const png = await this.request('GET', this.session('/screenshot'));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(png, 'base64'));
        return file;
    }

    /**
     * Saves a PNG of the whole X display: unlike the WebDriver screenshot it
     * includes the native child webviews (the scene pane). Needs ImageMagick's
     * `import` or ffmpeg; falls back to the WebDriver screenshot.
     */
    async screenshotScreen(file) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const env = { ...process.env, DISPLAY: this.screen.display };
        if (spawnSync('which', ['import']).status === 0 && spawnSync('import', ['-window', 'root', file], { env }).status === 0) { return file; }
        if (spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'x11grab', '-i', this.screen.display, '-frames:v', '1', file], { env }).status === 0) { return file; }
        return this.screenshot(file);
    }

    /** Evidence-compatible targets: `evidence.shot(ide.page(), ...)` (WebDriver) or `ide.screen()` (whole display). */
    page() {
        return { screenshot: ({ path: file }) => this.screenshot(file) };
    }

    screenTarget() {
        return { screenshot: ({ path: file }) => this.screenshotScreen(file) };
    }

    async close() {
        // Close the window first, as a person would: the IDE then flushes its state
        // (a SIGTERM to the process loses the last localStorage writes).
        if (this.sessionId) {
            await this.request('DELETE', this.session('/window')).catch(() => {});
            await sleep(1500);
            await this.request('DELETE', this.session('')).catch(() => {});
        }
        // The whole group: dbus-run-session, tauri-driver, WebKitWebDriver, the IDE and its sidecar.
        try { process.kill(-this.driver.pid, 'SIGTERM'); } catch { this.driver.kill(); }
        this.driver.stdout?.destroy();
        this.driver.stderr?.destroy();
        await sleep(500);
        try { process.kill(-this.driver.pid, 'SIGKILL'); } catch { /* already gone */ }
        // tauri-driver starts WebKitWebDriver in a session of its own: stop it by its port.
        spawnSync('pkill', ['-f', `WebKitWebDriver.*${this.nativePort}`]);
        this.screen.stop();
    }
}
