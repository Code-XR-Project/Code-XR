// Helpers of the Tauri-migration scenarios (epic #477): running the repo's own
// probes (smoke run, unit tests, cargo), reading the IDE's processes, and
// reading the CI runs on the three OS through `gh` (read-only).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './project.mjs';

export const IDE_ROOT = path.join(REPO_ROOT, 'apps', 'ide');
export const TAURI_ROOT = path.join(IDE_ROOT, 'src-tauri');
export const RELEASE_DIR = path.join(TAURI_ROOT, 'target', 'release');

/** Runs a command to its end; resolves {code, stdout, stderr, ms}. Never rejects. */
export function runCommand(command, args, { cwd = REPO_ROOT, env = {}, timeout = 240000 } = {}) {
    return new Promise((resolve) => {
        const started = Date.now();
        const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        const timer = setTimeout(() => {
            try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
            stderr += `\n[killed after ${timeout} ms]`;
        }, timeout);
        child.on('close', (code) => {
            clearTimeout(timer);
            resolve({ code, stdout, stderr, ms: Date.now() - started });
        });
    });
}

/** The last `n` lines of a text, for a check's detail. */
export function tail(text, n = 8) {
    return String(text).trim().split(/\r?\n/).slice(-n).join('\n');
}

/** The IDE's own smoke run (apps/ide/scripts/smoke.mjs) on a virtual display with a D-Bus session of its own. */
export function runSmoke(extraArgs = [], { timeout = 280000 } = {}) {
    return runCommand('xvfb-run', ['-a', '-s', '-screen 0 1600x1000x24', 'dbus-run-session', '--', process.execPath, path.join(IDE_ROOT, 'scripts', 'smoke.mjs'), ...extraArgs], {
        cwd: REPO_ROOT, env: { CODEXR_NODE: process.execPath }, timeout,
    });
}

/** The smoke run's result line, parsed. */
export function smokeResult(stdout) {
    const line = stdout.split(/\r?\n/).find((l) => l.startsWith('CODEXR_SMOKE_RESULT '));
    return line ? JSON.parse(line.slice('CODEXR_SMOKE_RESULT '.length)) : null;
}

/** Runs IDE unit test files (apps/ide/test/<name>.test.ts) the way `npm run test:unit` does; resolves {code, pass, fail, out}. */
export async function runIdeUnitTests(names) {
    const files = names.map((name) => path.join('apps', 'ide', 'test', `${name}.test.ts`));
    const result = await runCommand(process.execPath, ['--import', './apps/ide/scripts/testCoreAlias.mjs', '--test', '--test-reporter=tap', '--experimental-strip-types', '--no-warnings', ...files], { timeout: 240000 });
    const count = (label) => Number(new RegExp(`^# ${label} (\\d+)`, 'm').exec(result.stdout)?.[1] ?? NaN);
    return { code: result.code, pass: count('pass'), fail: count('fail'), tests: count('tests'), out: tail(result.stdout + result.stderr, 12) };
}

/** `cargo test --release` filtered to some tests of the core; resolves {code, passed, failed, out}. */
export async function runCargoTests(filter = '', { timeout = 590000 } = {}) {
    const args = ['test', '--release', '--locked', ...(filter ? [filter] : [])];
    const result = await runCommand('cargo', args, { cwd: TAURI_ROOT, timeout });
    const totals = [...(result.stdout + result.stderr).matchAll(/test result: (\w+)\. (\d+) passed; (\d+) failed; (\d+) ignored/g)];
    const passed = totals.reduce((sum, m) => sum + Number(m[2]), 0);
    const failed = totals.reduce((sum, m) => sum + Number(m[3]), 0);
    return { code: result.code, passed, failed, ignored: totals.reduce((sum, m) => sum + Number(m[4]), 0), out: tail(result.stdout + result.stderr, 10), ms: result.ms };
}

/** Every process whose environment carries CODEXR_USER_DATA=<profile>: the IDE launched on that profile and its children. */
export function processesOfProfile(profile) {
    const found = [];
    for (const entry of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(entry)) { continue; }
        try {
            const environ = fs.readFileSync(`/proc/${entry}/environ`, 'latin1').split('\0');
            if (!environ.includes(`CODEXR_USER_DATA=${profile}`)) { continue; }
            const cmdline = fs.readFileSync(`/proc/${entry}/cmdline`, 'latin1').split('\0').filter(Boolean);
            const stat = fs.readFileSync(`/proc/${entry}/stat`, 'latin1');
            const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
            const comm = fs.readFileSync(`/proc/${entry}/comm`, 'latin1').trim();
            found.push({ pid: Number(entry), ppid, comm, cmdline, env: environ });
        } catch { /* gone or not ours */ }
    }
    return found;
}

/** The IDE process itself (the codexr-ide binary) of a launched IdeDriver. */
export function ideProcess(ide) {
    return processesOfProfile(ide.userData).find((p) => p.comm === 'codexr-ide' || /codexr-ide$/.test(p.cmdline[0] ?? ''));
}

/** The descendants of `pid` among all processes (pid, comm, cmdline). */
export function descendants(pid) {
    const all = [];
    for (const entry of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(entry)) { continue; }
        try {
            const stat = fs.readFileSync(`/proc/${entry}/stat`, 'latin1');
            const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
            const comm = fs.readFileSync(`/proc/${entry}/comm`, 'latin1').trim();
            const cmdline = fs.readFileSync(`/proc/${entry}/cmdline`, 'latin1').split('\0').filter(Boolean);
            all.push({ pid: Number(entry), ppid, comm, cmdline });
        } catch { /* gone */ }
    }
    const out = [];
    const walk = (parent) => {
        for (const p of all.filter((x) => x.ppid === parent)) { out.push(p); walk(p.pid); }
    };
    walk(pid);
    return out;
}

export function isAlive(pid) {
    try { process.kill(pid, 0); return true; } catch { return false; }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether `gh` can read the repository (signed in, network). */
export function ghAvailable() {
    return spawnSync('gh', ['api', 'repos/Code-XR-Project/Code-XR', '--jq', '.full_name'], { encoding: 'utf8', timeout: 20000 }).status === 0;
}

function gh(args) {
    const result = spawnSync('gh', args, { encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) { throw new Error(`gh ${args.join(' ')}: ${result.stderr.trim().slice(0, 300)}`); }
    return result.stdout;
}

/**
 * The jobs of the latest completed run of a workflow on a branch:
 * { run: {id, sha, url, conclusion}, jobs: [{name, conclusion, steps: [{name, conclusion}]}] }.
 */
export function latestWorkflowJobs(workflow, branch = 'ide') {
    const runs = JSON.parse(gh(['run', 'list', '-R', 'Code-XR-Project/Code-XR', '--workflow', workflow, '--branch', branch, '--status', 'completed', '-L', '1', '--json', 'databaseId,headSha,url,conclusion,createdAt']));
    if (!runs.length) { throw new Error(`no completed ${workflow} run on ${branch}`); }
    const run = runs[0];
    const jobs = workflowJobs(run.databaseId);
    if (workflow === 'ide-tauri.yml' && !jobs.some((job) => /macos/.test(job.name))) { jobs.push(...latestMacIdeJobs(branch)); }
    return { run: { id: run.databaseId, sha: run.headSha, url: run.url, conclusion: run.conclusion, createdAt: run.createdAt }, jobs };
}

function workflowJobs(runId) {
    return JSON.parse(gh(['api', `repos/Code-XR-Project/Code-XR/actions/runs/${runId}/jobs?per_page=100`, '--jq', '[.jobs[] | {id, name, conclusion, steps: [.steps[] | {name, conclusion}]}]']));
}

/**
 * ide-tauri.yml's macOS jobs, which macos.yml runs after each merge (#1206), under the names
 * they have in ide-tauri.yml: from the newest run where they got a machine (a job without one has no steps).
 */
function latestMacIdeJobs(branch) {
    const runs = JSON.parse(gh(['run', 'list', '-R', 'Code-XR-Project/Code-XR', '--workflow', 'macos.yml', '--branch', branch, '--status', 'completed', '-L', '10', '--json', 'databaseId']));
    for (const run of runs) {
        const jobs = workflowJobs(run.databaseId).filter((job) => job.name.startsWith('ide / ') && /macos/.test(job.name) && job.steps.length > 0);
        if (jobs.length) { return jobs.map((job) => ({ ...job, name: job.name.slice('ide / '.length) })); }
    }
    return [];
}

/** The latest successful ide-bench.yml run (any branch) and its compare tables per OS, parsed from the job logs. */
export function latestBenchCompare() {
    const runs = JSON.parse(gh(['run', 'list', '-R', 'Code-XR-Project/Code-XR', '--workflow', 'ide-bench.yml', '--status', 'success', '-L', '1', '--json', 'databaseId,headSha,url,createdAt,headBranch']));
    if (!runs.length) { throw new Error('no successful ide-bench.yml run'); }
    const run = runs[0];
    const jobs = JSON.parse(gh(['api', `repos/Code-XR-Project/Code-XR/actions/runs/${run.databaseId}/jobs`, '--jq', '[.jobs[] | {id, name}]']));
    const tables = {};
    for (const job of jobs.filter((j) => /^compare/.test(j.name))) {
        const os = /macos/i.test(job.name) ? 'macOS' : /windows/i.test(job.name) ? 'Windows' : 'Linux';
        const log = gh(['api', `repos/Code-XR-Project/Code-XR/actions/jobs/${job.id}/logs`]);
        const rows = {};
        for (const line of log.split(/\r?\n/)) {
            const m = /\| (.+?) \| (-?[\d.]+) \| (-?[\d.]+) \| (.+?) \|\s*$/.exec(line);
            if (m && !(m[1] in rows)) { rows[m[1]] = { electron: Number(m[2]), tauri: Number(m[3]), change: m[4] }; }
        }
        tables[os] = rows;
    }
    return { run: { id: run.databaseId, sha: run.headSha, url: run.url, createdAt: run.createdAt, branch: run.headBranch }, tables };
}

/** Whether `sha` is in the history of the checked-out commit. */
export function isAncestor(sha) {
    return spawnSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { cwd: REPO_ROOT }).status === 0;
}

/** Total size in bytes of a file or folder. */
export function sizeOf(target) {
    const stat = fs.statSync(target);
    if (!stat.isDirectory()) { return stat.size; }
    return fs.readdirSync(target).reduce((sum, name) => sum + sizeOf(path.join(target, name)), 0);
}

/** The vsix of the Code-XR extension to install, if one is around (CODEXR_ACCEPTANCE_VSIX, the repo, the project files). */
export function codeXrVsix() {
    const candidates = [
        process.env.CODEXR_ACCEPTANCE_VSIX,
        ...fs.readdirSync(path.join(REPO_ROOT, 'apps', 'vscode-extension')).filter((f) => f.endsWith('.vsix')).map((f) => path.join(REPO_ROOT, 'apps', 'vscode-extension', f)),
        '/mnt/attach/project-files/release-1.2.1/code-xr-1.2.1.vsix',
    ].filter(Boolean);
    return candidates.find((file) => fs.existsSync(file)) ?? null;
}

/**
 * The VS Code plugin's gate: the latest completed ci.yml run on a commit in the
 * checked-out history, with its `npm test (<os>)` jobs (the root `npm test`:
 * the extension's typecheck, lint and tests, then the IDE's).
 */
export function latestPluginGate() {
    const runs = JSON.parse(gh(['api', 'repos/Code-XR-Project/Code-XR/actions/workflows/ci.yml/runs?status=completed&per_page=40', '--jq', '[.workflow_runs[] | {id, conclusion, sha: .head_sha, url: .html_url, branch: .head_branch}]']));
    const run = runs.find((r) => !['cancelled', 'skipped'].includes(r.conclusion) && isAncestor(r.sha));
    if (!run) { throw new Error('no ci.yml run on a commit of this history'); }
    const jobs = JSON.parse(gh(['api', `repos/Code-XR-Project/Code-XR/actions/runs/${run.id}/jobs`, '--jq', '[.jobs[] | {name, conclusion}]']));
    return { run, jobs };
}

/** A check every Tauri story needs: "the VS Code plugin is untouched or keeps passing its gate". */
export async function checkPluginGate(evidence, issues) {
    if (!ghAvailable()) {
        evidence.needsHuman('The VS Code plugin keeps passing its gate', '`gh` cannot read the repository here: check the last ci.yml run on `ide` (npm test on Windows and Linux) is green', { issues });
        return;
    }
    await evidence.check('The VS Code plugin keeps passing its gate: the last ci.yml run in this history is green (npm test on Windows and Linux: the extension\'s typecheck, lint and tests)', () => {
        const { run, jobs } = latestPluginGate();
        const gates = jobs.filter((j) => /^npm test/.test(j.name));
        if (gates.length === 0) { throw new Error(`no npm test job in ${run.url}`); }
        const failed = gates.filter((j) => j.conclusion !== 'success');
        if (run.conclusion !== 'success' || failed.length) { throw new Error(`${run.url}: ${run.conclusion}; ${failed.map((j) => j.name).join(', ')}`); }
        return { run: run.url, sha: run.sha, jobs: gates.map((j) => j.name) };
    }, { issues });
}

/**
 * WebDriver element helpers. IdeDriver.find reads the element id under
 * 'element-6066-11e4-a52e-4f735466cecc', but the W3C key (what WebKitWebDriver
 * answers) ends in "cecf", so IdeDriver.type/click get `undefined`. These read
 * whichever `element-6066-...` key comes back.
 */
export async function findElement(ide, selector) {
    const found = await ide.request('POST', ide.session('/element'), { using: 'css selector', value: selector });
    const key = Object.keys(found ?? {}).find((name) => name.startsWith('element-6066-11e4-a52e-4f735466cec')) ?? 'ELEMENT';
    if (!found?.[key]) { throw new Error(`no element ${selector}`); }
    return found[key];
}

/** Types into an element as a person would (WebDriver Element Send Keys; "" is Enter). */
export async function typeInto(ide, selector, text) {
    const id = await findElement(ide, selector);
    await ide.request('POST', ide.session(`/element/${id}/value`), { text });
}

/** Clicks an element through WebDriver (a real pointer click). */
export async function clickElement(ide, selector) {
    await ide.waitFor((sel) => { const node = document.querySelector(sel); if (!node || !node.offsetParent) { return false; } node.scrollIntoView({ block: 'center' }); return true; }, { args: [selector], timeout: 15000, what: `${selector} on screen` });
    const id = await findElement(ide, selector);
    try {
        await ide.request('POST', ide.session(`/element/${id}/click`), {});
    } catch (error) {
        // WebKitWebDriver sometimes refuses a pointer click on an element it calls obscured (a toast over it): click it in the page.
        const clicked = await ide.exec((sel) => { const node = document.querySelector(sel); node?.click(); return !!node; }, selector);
        if (!clicked) { throw error; }
    }
}

/**
 * Presses keys on an X display through the XTEST extension (libXtst via Python
 * ctypes: no xdotool needed). For native GTK dialogs the WebDriver cannot reach
 * (message boxes, About). `keys` are X keysym names, e.g. ['Return'], ['Escape'], or chords like ['Control_L+grave'];
 * `pointer: [x, y]` moves the pointer there first (without a window manager, X focus follows the pointer).
 */
export function pressXKeys(display, keys, { pointer } = {}) {
    const script = `
import ctypes, sys, time
x11 = ctypes.CDLL('libX11.so.6'); xtst = ctypes.CDLL('libXtst.so.6')
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XStringToKeysym.restype = ctypes.c_ulong
x11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
xtst.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
xtst.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
x11.XFlush.argtypes = [ctypes.c_void_p]
d = x11.XOpenDisplay(sys.argv[1].encode())
if not d: sys.exit('no display')
if sys.argv[2] != '-':
    px, py = sys.argv[2].split(',')
    xtst.XTestFakeMotionEvent(d, -1, int(px), int(py), 0); x11.XFlush(d); time.sleep(0.1)
for combo in sys.argv[3:]:
    codes = [x11.XKeysymToKeycode(d, x11.XStringToKeysym(name.encode())) for name in combo.split('+')]
    for code in codes:
        xtst.XTestFakeKeyEvent(d, code, 1, 0); x11.XFlush(d); time.sleep(0.03)
    for code in reversed(codes):
        xtst.XTestFakeKeyEvent(d, code, 0, 0); x11.XFlush(d); time.sleep(0.03)
    time.sleep(0.15)
`;
    const where = pointer ? `${pointer[0]},${pointer[1]}` : '-';
    const result = spawnSync('python3', ['-I', '-c', script, display, where, ...keys], { encoding: 'utf8', timeout: 20000 });
    if (result.status !== 0) { throw new Error(`XTEST: ${result.stderr || result.stdout}`); }
}

/** Clicks at (x, y) on an X display through XTEST. */
export function clickX(display, x, y) {
    const script = `
import ctypes, sys, time
x11 = ctypes.CDLL('libX11.so.6'); xtst = ctypes.CDLL('libXtst.so.6')
x11.XOpenDisplay.restype = ctypes.c_void_p
xtst.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
xtst.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
x11.XFlush.argtypes = [ctypes.c_void_p]
d = x11.XOpenDisplay(sys.argv[1].encode())
xtst.XTestFakeMotionEvent(d, -1, int(sys.argv[2]), int(sys.argv[3]), 0); x11.XFlush(d); time.sleep(0.1)
xtst.XTestFakeButtonEvent(d, 1, 1, 0); x11.XFlush(d); time.sleep(0.05)
xtst.XTestFakeButtonEvent(d, 1, 0, 0); x11.XFlush(d)
`;
    const result = spawnSync('python3', ['-I', '-c', script, display, String(x), String(y)], { encoding: 'utf8', timeout: 20000 });
    if (result.status !== 0) { throw new Error(`XTEST: ${result.stderr || result.stdout}`); }
}

/**
 * Installs small VS Code extensions into a profile folder (as the IDE's
 * extension store keeps them: <profile>/extensions/<folder> + extensions.json),
 * for the webview (#484) and native dialog (#487) scenarios. Each extension
 * `acceptance.<name>` contributes:
 *  - `<name>.open`: a webview panel whose page reports its origin, whether it
 *    can reach its parent, window.codexr or Tauri's internals, then does a
 *    postMessage round trip; the extension shows each report as a notification
 *    ("WEBVIEW <name> {...}", "ROUNDTRIP <name> ...").
 *  - `<name>.ask`: a modal message with four items (five buttons with Cancel);
 *    the answer comes back as "PICKED <name> <item>".
 */
export function installTestExtensions(profile, names) {
    const root = path.join(profile, 'extensions');
    fs.mkdirSync(root, { recursive: true });
    const installed = {};
    for (const name of names) {
        const folder = `acceptance.${name}-0.0.1`;
        const dir = path.join(root, folder);
        fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
            name, publisher: 'acceptance', displayName: `Acceptance ${name}`, version: '0.0.1', engines: { vscode: '^1.80.0' }, main: './extension.js',
            activationEvents: [`onCommand:${name}.open`, `onCommand:${name}.ask`],
            capabilities: { untrustedWorkspaces: { supported: true } },
            contributes: { commands: [{ command: `${name}.open`, title: `Acceptance: open ${name} webview` }, { command: `${name}.ask`, title: `Acceptance: ask ${name}` }] },
        }, null, 2));
        fs.writeFileSync(path.join(dir, 'media', 'page.js'), `
const vscode = acquireVsCodeApi();
let parentDoc = 'blocked';
try { parentDoc = 'READABLE ' + window.parent.document.title; } catch (error) { parentDoc = 'blocked'; }
let topNav = 'blocked';
try { void window.top.location.href; topNav = 'READABLE'; } catch (error) { topNav = 'blocked'; }
document.getElementById('origin').textContent = location.origin;
window.addEventListener('message', (event) => {
    document.getElementById('pong').textContent = 'reply from the extension: ' + event.data.text;
    vscode.postMessage({ kind: 'roundtrip', text: event.data.text });
});
vscode.postMessage({ kind: 'report', origin: location.origin, parent: parentDoc, top: topNav, codexr: typeof window.codexr, tauri: typeof window.__TAURI_INTERNALS__ });
`);
        fs.writeFileSync(path.join(dir, 'extension.js'), `
const vscode = require('vscode');
exports.activate = (context) => {
    context.subscriptions.push(vscode.commands.registerCommand('${name}.open', () => {
        const panel = vscode.window.createWebviewPanel('${name}.view', 'Webview ${name}', vscode.ViewColumn.One, { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')] });
        const script = panel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'media', 'page.js'));
        const csp = panel.webview.cspSource;
        panel.webview.html = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \\'none\\'; script-src ' + csp + '; style-src \\'unsafe-inline\\'">'
            + '<style>body{font:20px sans-serif;padding:24px;background:#eef6ff;color:#123}</style></head><body>'
            + '<h1>Webview ${name}</h1><p>origin: <b id="origin">?</b></p><p id="pong">waiting for the extension...</p>'
            + '<script src="' + script + '"></script></body></html>';
        panel.webview.onDidReceiveMessage((message) => {
            if (message.kind === 'report') {
                vscode.window.showInformationMessage('WEBVIEW ${name} ' + JSON.stringify(message));
                panel.webview.postMessage({ text: 'pong-${name}' });
            } else if (message.kind === 'roundtrip') {
                vscode.window.showInformationMessage('ROUNDTRIP ${name} ' + message.text);
            }
        });
    }));
    context.subscriptions.push(vscode.commands.registerCommand('${name}.ask', async () => {
        const pick = await vscode.window.showInformationMessage('Pick a letter (${name})', { modal: true, detail: 'Four items and Cancel: five buttons in one native dialog.' }, 'Alpha', 'Beta', 'Gamma', 'Delta');
        vscode.window.showInformationMessage('PICKED ${name} ' + String(pick));
        return pick;
    }));
};
exports.deactivate = () => {};
`);
        installed[`acceptance.${name}`] = { version: '0.0.1', folder, source: 'vsix', installedAt: Date.now() };
    }
    fs.writeFileSync(path.join(root, 'extensions.json'), JSON.stringify({ version: 1, installed, disabled: [] }, null, 2));
    return root;
}

/** The text of every notification the IDE shows (toasts and the notification centre's rows). */
export function notificationTexts(ide) {
    return ide.exec(() => [...document.querySelectorAll('[data-testid="notification"]')].map((node) => node.textContent));
}

/** Reads the X CLIPBOARD selection (UTF8_STRING) on a display, as another program pasting would (libX11 via ctypes). */
export function readXClipboard(display) {
    const script = `
import ctypes, sys, time
x = ctypes.CDLL('libX11.so.6')
V, U, L, I = ctypes.c_void_p, ctypes.c_ulong, ctypes.c_long, ctypes.c_int
x.XOpenDisplay.restype = V
x.XDefaultRootWindow.restype = U; x.XDefaultRootWindow.argtypes = [V]
x.XCreateSimpleWindow.restype = U; x.XCreateSimpleWindow.argtypes = [V, U, I, I, ctypes.c_uint, ctypes.c_uint, ctypes.c_uint, U, U]
x.XInternAtom.restype = U; x.XInternAtom.argtypes = [V, ctypes.c_char_p, I]
x.XConvertSelection.argtypes = [V, U, U, U, U, U]
x.XFlush.argtypes = [V]; x.XPending.argtypes = [V]; x.XNextEvent.argtypes = [V, V]
x.XGetWindowProperty.argtypes = [V, U, U, L, L, I, U, ctypes.POINTER(U), ctypes.POINTER(I), ctypes.POINTER(U), ctypes.POINTER(U), ctypes.POINTER(V)]
d = x.XOpenDisplay(sys.argv[1].encode())
if not d: sys.exit('no display')
w = x.XCreateSimpleWindow(d, x.XDefaultRootWindow(d), 0, 0, 1, 1, 0, 0, 0)
clip, utf8, prop = (x.XInternAtom(d, name, 0) for name in (b'CLIPBOARD', b'UTF8_STRING', b'CODEXR_ACCEPTANCE'))
x.XConvertSelection(d, clip, utf8, prop, w, 0); x.XFlush(d)
ev = (ctypes.c_char * 192)()
end = time.time() + 5
while True:
    if time.time() > end: sys.exit('no answer from the clipboard owner')
    if x.XPending(d):
        x.XNextEvent(d, ev)
        if ctypes.c_int.from_buffer(ev).value == 31: break
    else:
        time.sleep(0.05)
t, f, n, a, data = U(), I(), U(), U(), V()
x.XGetWindowProperty(d, w, prop, 0, 1 << 20, 0, 0, ctypes.byref(t), ctypes.byref(f), ctypes.byref(n), ctypes.byref(a), ctypes.byref(data))
if not data.value: sys.exit('the clipboard is empty')
sys.stdout.write(ctypes.string_at(data.value, n.value).decode('utf8', 'replace'))
`;
    const result = spawnSync('python3', ['-I', '-c', script, display], { encoding: 'utf8', timeout: 20000 });
    if (result.status !== 0) { throw new Error(`clipboard: ${result.stderr || result.stdout}`); }
    return result.stdout;
}
