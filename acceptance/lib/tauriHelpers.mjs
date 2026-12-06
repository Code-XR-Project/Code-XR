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
    const result = await runCommand(process.execPath, ['--import', './apps/ide/scripts/testCoreAlias.mjs', '--test', '--experimental-strip-types', '--no-warnings', ...files], { timeout: 240000 });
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
    const jobs = JSON.parse(gh(['api', `repos/Code-XR-Project/Code-XR/actions/runs/${run.databaseId}/jobs`, '--jq', '[.jobs[] | {id, name, conclusion, steps: [.steps[] | {name, conclusion}]}]']));
    return { run: { id: run.databaseId, sha: run.headSha, url: run.url, conclusion: run.conclusion, createdAt: run.createdAt }, jobs };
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
    const run = runs.find((r) => isAncestor(r.sha));
    if (!run) { throw new Error('no ci.yml run on a commit of this history'); }
    const jobs = JSON.parse(gh(['api', `repos/Code-XR-Project/Code-XR/actions/runs/${run.id}/jobs`, '--jq', '[.jobs[] | {name, conclusion}]']));
    return { run, jobs };
}

/** A check every Tauri story needs: "the VS Code plugin is untouched or keeps passing its gate". */
export async function checkPluginGate(evidence, issues) {
    if (!ghAvailable()) {
        evidence.needsHuman('The VS Code plugin keeps passing its gate', '`gh` cannot read the repository here: check the last ci.yml run on `ide` (npm test on the three OS) is green', { issues });
        return;
    }
    await evidence.check('The VS Code plugin keeps passing its gate: the last ci.yml run in this history is green (npm test on every OS: the extension\'s typecheck, lint and tests)', () => {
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
    const id = await findElement(ide, selector);
    await ide.request('POST', ide.session(`/element/${id}/click`), {});
}
