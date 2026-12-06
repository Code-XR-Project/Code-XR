// Helpers of the `overnight` IDE scenarios (issues #503-#539, the IDE
// robustness and start-up work of 5-dic-2026). Nothing here changes the
// product: it finds the IDE's processes, sends the window the close request a
// window manager would send, runs the IDE's own unit tests and reads the
// files the IDE writes.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DemoProject, REPO_ROOT, scratchDir } from './project.mjs';
import { IdeDriver } from './ideDriver.mjs';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The preload that lets a scenario make the sidecar hit an error nobody catches (#503). */
export const CRASH_HOOK = path.join(REPO_ROOT, 'acceptance', 'lib', 'overnightCrashHook.cjs');

/**
 * The IDE on a fresh demo lab, with its own XDG data folder as well as its own
 * profile: the platform log folder (`<XDG_DATA_HOME>/org.codexr.ide/logs`) and
 * the webview's local storage (first-run state) are then this window's alone.
 * `profile` / `xdg` reuse the folders of an earlier window (a restart).
 */
export async function launchIsolated({ project, profile, xdg, env = {}, settings, args } = {}) {
    const lab = project ?? new DemoProject(scratchDir('overnight'));
    const dataHome = xdg ?? fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-acceptance-xdg-'));
    const ide = await IdeDriver.launch({ folder: lab.root, profile, settings, args, env: { XDG_DATA_HOME: dataHome, ...env } });
    return { ide, project: lab, xdg: dataHome, logDir: path.join(dataHome, 'org.codexr.ide', 'logs') };
}

/** Shared per run (one window per `key`), like `ideOnDemoLab`. */
export function isolatedIde(context, key, options = {}) {
    return context.shared(key, async () => {
        const session = await launchIsolated(options);
        return { ...session, close: () => session.ide.close() };
    });
}

/** Dismisses the "Entering XR" launch animation (it holds the scene pane back until it ends). */
export async function skipLaunchAnimation(ide) {
    const shown = await ide.exec(() => Boolean(document.querySelector('[data-testid="launch-hint"]')?.offsetParent));
    if (shown) {
        await ide.keys('Escape');
        await ide.waitFor(() => !document.querySelector('[data-testid="launch-hint"]')?.offsetParent, { timeout: 10000, what: 'the launch animation to end' });
    }
}

export function waitAnalysisReady(ide, timeout = 150000) {
    return ide.waitFor(() => /Analysis ready/.test(document.body.innerText), { timeout, what: '"Analysis ready"' });
}

function readProc(pid, file) {
    try { return fs.readFileSync(`/proc/${pid}/${file}`, 'utf8'); } catch { return ''; }
}

function allPids() {
    return fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map(Number);
}

/** Processes started with `CODEXR_USER_DATA=<profile>`: the IDE of that window and everything it started. */
export function processesOf(ide) {
    const marker = `CODEXR_USER_DATA=${ide.userData}`;
    return allPids().map((pid) => ({ pid, cmd: readProc(pid, 'cmdline').split('\0').join(' ').trim(), env: readProc(pid, 'environ') }))
        .filter((proc) => proc.cmd && proc.env.split('\0').includes(marker))
        .map(({ pid, cmd }) => ({ pid, cmd }));
}

/** The window's Node sidecar (out/sidecar/index.cjs), or null. */
export function sidecarProcess(ide) {
    const core = coreProcess(ide);
    return processesOf(ide).find((proc) => /sidecar[\\/]index\.cjs/.test(proc.cmd) && (!core || parentOf(proc.pid) === core.pid)) ?? null;
}

export function isAlive(pid) {
    try { process.kill(pid, 0); } catch { return false; }
    const state = readProc(pid, 'stat').split(') ')[1]?.[0];
    return state !== 'Z' && state !== undefined;
}

/** The X id of the IDE's main window on its display (xdotool), or null. */
export function ideWindowId(ide) {
    const env = { ...process.env, DISPLAY: ide.screen.display };
    const found = spawnSync('xdotool', ['search', '--onlyvisible', '--name', 'Code-XR|codexr'], { env, encoding: 'utf8' });
    const ids = (found.stdout || '').split(/\s+/).filter(Boolean);
    let best = null;
    for (const id of ids) {
        const geometry = spawnSync('xdotool', ['getwindowgeometry', id], { env, encoding: 'utf8' }).stdout || '';
        const size = /Geometry: (\d+)x(\d+)/.exec(geometry);
        const area = size ? Number(size[1]) * Number(size[2]) : 0;
        if (!best || area > best.area) { best = { id, area }; }
    }
    return best?.id ?? null;
}

/** The window titles on the IDE's display (native dialogs included). */
export function windowNames(ide) {
    const env = { ...process.env, DISPLAY: ide.screen.display };
    const ids = (spawnSync('xdotool', ['search', '--onlyvisible', '--name', '.'], { env, encoding: 'utf8' }).stdout || '').split(/\s+/).filter(Boolean);
    return ids.map((id) => (spawnSync('xdotool', ['getwindowname', id], { env, encoding: 'utf8' }).stdout || '').trim()).filter(Boolean);
}

/**
 * Sends WM_DELETE_WINDOW to the IDE's window, as the window manager does when
 * a person clicks the title bar's X (Xvfb has no window manager to do it).
 */
export function requestWindowClose(ide, windowId = ideWindowId(ide)) {
    if (!windowId) { throw new Error('no IDE window on the display'); }
    const script = `
import ctypes, sys
x = ctypes.cdll.LoadLibrary('libX11.so.6')
x.XOpenDisplay.restype = ctypes.c_void_p
x.XInternAtom.restype = ctypes.c_ulong
x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
x.XSendEvent.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long, ctypes.c_void_p]
x.XFlush.argtypes = [ctypes.c_void_p]
d = x.XOpenDisplay(None)
if not d: sys.exit(2)
class Ev(ctypes.Structure):
    _fields_ = [('type', ctypes.c_int), ('serial', ctypes.c_ulong), ('send_event', ctypes.c_int), ('display', ctypes.c_void_p),
                ('window', ctypes.c_ulong), ('message_type', ctypes.c_ulong), ('format', ctypes.c_int), ('l', ctypes.c_long * 5)]
class XEvent(ctypes.Union):
    _fields_ = [('xclient', Ev), ('pad', ctypes.c_long * 24)]
e = XEvent()
w = int(sys.argv[1])
e.xclient.type = 33
e.xclient.window = w
e.xclient.message_type = x.XInternAtom(d, b'WM_PROTOCOLS', 0)
e.xclient.format = 32
e.xclient.l[0] = x.XInternAtom(d, b'WM_DELETE_WINDOW', 0)
e.xclient.l[1] = 0
x.XSendEvent(d, w, 0, 0, ctypes.byref(e))
x.XFlush(d)
`;
    const result = spawnSync('python3', ['-I', '-c', script, String(windowId)], { env: { ...process.env, DISPLAY: ide.screen.display }, encoding: 'utf8' });
    if (result.status !== 0) { throw new Error(`could not send the close request: ${result.stderr}`); }
}

/**
 * Runs IDE unit test files (apps/ide/test/<name>.test.ts) with the loader the
 * IDE's own `npm test` uses; returns { pass, fail, output }.
 */
export function runIdeUnitTests(names) {
    const files = names.map((name) => path.join('apps', 'ide', 'test', `${name}.test.ts`));
    const result = spawnSync(process.execPath, [
        '--import', pathToFileURL(path.join(REPO_ROOT, 'apps', 'ide', 'scripts', 'testCoreAlias.mjs')).href,
        '--test', '--experimental-strip-types', '--no-warnings', ...files,
    ], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NODE_OPTIONS: '' } });
    const output = `${result.stdout}\n${result.stderr}`;
    const count = (label) => Number(new RegExp(`^# ${label} (\\d+)`, 'm').exec(output)?.[1] ?? NaN);
    return { pass: count('pass'), fail: count('fail'), status: result.status, output };
}

/** Asserts the named unit tests ran and passed; returns how many ran. */
export function assertUnitTests(names) {
    const run = runIdeUnitTests(names);
    if (!(run.pass > 0) || run.fail !== 0 || run.status !== 0) {
        throw new Error(`unit tests ${names.join(', ')}: pass ${run.pass}, fail ${run.fail}\n${run.output.slice(-1500)}`);
    }
    return { tests: run.pass, files: names.map((name) => `apps/ide/test/${name}.test.ts`) };
}

/** Test names (`fn name()` after `#[test]`) found in a Rust source of the core. */
export function rustTestsIn(file) {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'apps', 'ide', 'src-tauri', 'src', file), 'utf8');
    return [...source.matchAll(/#\[test\]\s*(?:#\[[^\]]*\]\s*)*fn\s+(\w+)/g)].map((match) => match[1]);
}

/**
 * The result of `cargo test` for the core, when a run of it left its log at
 * $CODEXR_ACCEPTANCE_CARGO_LOG: { passed: Set<name>, failed: Set<name> } or null.
 * Compiling the core's tests takes minutes, so the scenario reads a log made
 * once per checkout instead of building in every run.
 */
export function cargoTestResults() {
    const file = process.env.CODEXR_ACCEPTANCE_CARGO_LOG;
    if (!file || !fs.existsSync(file)) { return null; }
    const text = fs.readFileSync(file, 'utf8');
    const passed = new Set();
    const failed = new Set();
    for (const match of text.matchAll(/^test (\S+) \.\.\. (ok|FAILED|ignored)$/gm)) {
        const name = match[1].split('::').at(-1);
        if (match[2] === 'ok') { passed.add(name); } else if (match[2] === 'FAILED') { failed.add(name); }
    }
    return { passed, failed, file };
}

/** Reads a repository file (LF). */
export function repoFile(relative) {
    return fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8').replace(/\r\n/g, '\n');
}

/**
 * Types real X key events on the IDE's display (XTEST, through xdotool), so
 * the native menu's accelerators (Ctrl+S, Ctrl+, ...) fire as they do for a
 * person; WebDriver's key actions only reach the web page. `combo` in
 * xdotool's names: 'ctrl+s', 'ctrl+comma'.
 */
export function xkey(ide, ...combos) {
    const env = { ...process.env, DISPLAY: ide.screen.display };
    const id = ideWindowId(ide);
    if (id) { spawnSync('xdotool', ['windowfocus', '--sync', id], { env }); }
    const result = spawnSync('xdotool', ['key', '--delay', '60', ...combos], { env, encoding: 'utf8' });
    if (result.status !== 0) { throw new Error(`xdotool key ${combos.join(' ')}: ${result.stderr}`); }
}

/** Types text with real X key events on the IDE's display (xdotool type). */
export function xtype(ide, text) {
    const env = { ...process.env, DISPLAY: ide.screen.display };
    const id = ideWindowId(ide);
    if (id) { spawnSync('xdotool', ['windowfocus', '--sync', id], { env }); }
    const result = spawnSync('xdotool', ['type', '--delay', '40', text], { env, encoding: 'utf8' });
    if (result.status !== 0) { throw new Error(`xdotool type: ${result.stderr}`); }
}

/** The parent pid of `pid` (/proc), or null. */
export function parentOf(pid) {
    const stat = readProc(pid, 'stat');
    const ppid = Number(stat.split(') ')[1]?.split(' ')[1]);
    return Number.isFinite(ppid) ? ppid : null;
}

/** `pid` and every process below it. */
export function descendantsOf(pid) {
    const children = new Map();
    for (const candidate of allPids()) {
        const parent = parentOf(candidate);
        if (parent !== null) { children.set(parent, [...(children.get(parent) ?? []), candidate]); }
    }
    const out = [];
    const walk = (id) => { for (const child of children.get(id) ?? []) { out.push(child); walk(child); } };
    walk(pid);
    return out.map((id) => ({ pid: id, cmd: readProc(id, 'cmdline').split('\0').join(' ').trim() }));
}

/** The IDE's core process (codexr-ide) of this window, or null. */
export function coreProcess(ide) {
    return processesOf(ide).find((proc) => /codexr-ide(\s|$)/.test(proc.cmd) && !/WebKit|tauri-driver/.test(proc.cmd)) ?? null;
}
