'use strict';

/**
 * A real analysis session that follows the disk: the core's bootstrap, saved
 * files, watchers and refresh coordinator from out/, on a temporary project.
 * The backend is a real child process. By default it is a node script with the
 * parts of the Python one the watchers depend on (which files a folder
 * analysis takes, one entry per file, an entry in error for one that is gone, exit 1 when all are);
 * `python` runs the real backend with that interpreter.
 *
 *   await withLiveSession({ files: { 'a.py': 'x = 1\n' } }, async ({ write, settle, rows }) => {
 *       write('a.py', 'x = 1\ny = 2\n');
 *       await settle();
 *       assert.equal(rows()['a.py'], 2);
 *   });
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFakeVscode, withFakeVscode, fakeExtensionContext, ExtensionMode } = require('./fakeVscode.cjs');

const extensionRoot = path.resolve(__dirname, '..', '..');
/** On Windows a deleted folder stays until its watcher lets go of it, so it cannot be written again at once. */
const skipFolderReplacedAtOnce = process.platform === 'win32' && 'Windows keeps a deleted folder while it is watched';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const BACKEND = `
const fs = require('fs'), path = require('path');
const [script, ...args] = process.argv.slice(1);
const control = JSON.parse(fs.readFileSync(path.join(__dirname, 'control.json'), 'utf8'));
fs.appendFileSync(path.join(__dirname, 'runs.jsonl'), JSON.stringify(args) + '\\n');
const wait = (ms) => ms && Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const measured = /\\.(py|ts|js)$/i;
const entry = (file, relativePath) => {
    const text = fs.readFileSync(file, 'utf8');
    return { fileName: path.basename(file), filePath: file, relativePath, status: 'success', totalLines: text.split('\\n').length - 1 };
};
let result;
if (args.includes('--target') && args[args.indexOf('--type') + 1] === 'directory') {
    const root = args[args.indexOf('--target') + 1], files = [];
    (function walk(folder) {
        for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
            const full = path.join(folder, item.name);
            if (item.isDirectory()) { if (!item.name.startsWith('.')) walk(full); }
            else if (measured.test(item.name)) files.push(full);
        }
    })(root);
    result = files.sort().slice(0, control.limit || Infinity).map((file) => entry(file, path.relative(root, file)));
    wait(control.fullMs);
} else if (args.includes('--target')) {
    wait(control.beforeReadMs);
    result = control.noFunctions || !fs.existsSync(args[args.indexOf('--target') + 1]) ? [] : [entry(args[args.indexOf('--target') + 1], 'x')];
    wait(control.fullMs);
} else {
    const files = args[0] === '--files-from-stdin' ? JSON.parse(fs.readFileSync(0, 'utf8')) : args;
    wait(control.beforeReadMs);
    if (control.fail || !files.some((file) => fs.existsSync(file))) process.exit(1);
    result = files.map((file) => fs.existsSync(file) ? entry(file, path.basename(file))
        : { fileName: path.basename(file), filePath: file, relativePath: path.basename(file), status: 'error', totalLines: 0 });
    wait(control.partialMs);
}
process.stdout.write('=== JSON_START ===\\n' + JSON.stringify(result) + '\\n=== JSON_END ===\\n');
`;

/** One fresh copy of the core for this session: requireOut() would load another on every call. */
function freshModules() {
    const out = path.join(extensionRoot, 'out');
    for (const folder of ['analysis', 'server', 'python-env']) {
        const prefix = path.join(out, 'core', folder) + path.sep;
        Object.keys(require.cache).filter((file) => file.startsWith(prefix)).forEach((file) => delete require.cache[file]);
    }
    return (relativePath) => require(path.join(out, ...relativePath.split('/')));
}

function writeBackend(extensionPath) {
    const folder = path.join(extensionPath, 'dist', 'code_analysis', 'python');
    fs.mkdirSync(path.join(folder, 'summaryFiles'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'main.py'), BACKEND);
    fs.writeFileSync(path.join(folder, 'summaryFiles', 'file_reanalysis_coordinator.py'),
        "require('../main.py');");
    fs.symlinkSync(path.join(extensionRoot, 'templates'), path.join(extensionPath, 'templates'), 'junction');
    return folder;
}

function mute() {
    const methods = ['log', 'info', 'warn', 'error', 'debug'];
    const original = methods.map((method) => console[method]);
    methods.forEach((method) => { console[method] = () => {}; });
    return () => methods.forEach((method, index) => { console[method] = original[index]; });
}

/**
 * `target` (a file under the project) makes it a file session. `delayMs` is
 * the auto-analysis delay; `control` tunes the node backend and can be changed
 * later with `tune()`; `prepare` runs on the written project, `duringLaunch` runs while the first analysis does.
 */
async function withLiveSession(options, body) {
    const { files = {}, links = {}, target = '', mode = 'LivePanel', isDeep = true, delayMs = 60, control = {}, python, prepare, duringLaunch, launched } = options;
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-live-')));
    const extensionPath = python ? extensionRoot : fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-live-ext-')));
    const at = (name) => path.join(root, ...name.split('/'));
    const write = (name, text) => {
        fs.mkdirSync(path.dirname(at(name)), { recursive: true });
        fs.writeFileSync(at(name), text);
    };
    Object.entries(files).forEach(([name, text]) => write(name, text));
    Object.entries(links).forEach(([name, to]) => fs.symlinkSync(to, at(name)));
    prepare?.(root);
    const backendFolder = python ? null : writeBackend(extensionPath);
    const tune = (next) => {
        const file = path.join(backendFolder, 'control.json');
        fs.writeFileSync(`${file}.new`, JSON.stringify(next));
        fs.renameSync(`${file}.new`, file);
    };
    if (backendFolder) {
        tune(control);
    }

    const fake = createFakeVscode();
    const context = fakeExtensionContext({ extensionPath, extensionMode: python ? ExtensionMode.Development : ExtensionMode.Production });
    const unmute = mute();
    try {
        await sleep(60); // the files are older than the analysis
        return await withFakeVscode(fake, async () => {
            const load = freshModules();
            const { VenvManager } = load('core/python-env/venvManager.js');
            VenvManager.prototype.getPythonExecutablePath = () => python || process.execPath;
            const { AnalysisConfigurationStorage } = load('core/analysis/configuration/analysisConfigurationStorage.js');
            const storage = AnalysisConfigurationStorage.getInstance(context);
            await storage.updateConfiguration({ autoAnalysisDelay: { type: 'Custom', customMs: delayMs, autoAnalysisEnabled: true } });
            const { UnifiedSessionRegistry } = load('core/analysis/session/sessionRegistry.js');
            const { AnalysisBootstrap } = load('core/analysis/processors/analysisBootstrap.js');
            const { SaveFiles } = load('core/analysis/utils/saveFiles.js');
            const { SessionWatcherManager } = load('core/analysis/watchers/sessionWatcherManager.js');
            const { ExecutePython } = load('core/analysis/python/executePython.js');
            const { LaunchControl, runWithLaunchSignal } = load('core/analysis/launch/launchControl.js');
            const { analysisRefreshCoordinator: coordinator } = load('core/analysis/refresh/analysisRefreshCoordinator.js');

            const registry = UnifiedSessionRegistry.getInstance(context);
            const { session } = await registry.createSession({
                targetPath: target ? at(target) : root, analysisMode: mode, targetType: target ? 'file' : 'directory', isDeep, context,
            });
            // As the launch pipeline does: the watchers live under the signal of their launch.
            await runWithLaunchSignal(LaunchControl.getInstance().begin(session.id, 0), async () => {
                const bootstrap = new AnalysisBootstrap(context).bootstrap(session, 'Dark');
                await duringLaunch?.({ write, at });
                const { loadedFiles } = await bootstrap;
                session.savedFilesPath = await new SaveFiles().saveFilesToStorage(loadedFiles, 'analysis', session.outputDirectory, context);
                await launched?.({ write, at });
                await new SessionWatcherManager(context).startWatchingSession(session);
            });
            registry.updateSessionStatus(session.id, 'monitoring', 100);

            const data = () => JSON.parse(fs.readFileSync(path.join(session.savedFilesPath, 'data.json'), 'utf8'));
            const state = () => {
                const view = coordinator.getViewState(session.id);
                return `${view.sourceRevision}/${view.appliedRevision.single}/${view.status === 'updating'}/${fs.statSync(path.join(session.savedFilesPath, 'data.json')).mtimeMs}`;
            };
            /** Waits until nothing has moved for `quietMs`. */
            const settle = async (quietMs = Math.max(500, delayMs * 3)) => {
                let last = state();
                let since = Date.now();
                const deadline = Date.now() + 60_000;
                while (Date.now() - since < quietMs || last.includes('/true/')) {
                    await sleep(25);
                    const now = state();
                    if (now !== last) {
                        last = now;
                        since = Date.now();
                    }
                    if (Date.now() > deadline) {
                        throw new Error(`The session did not settle: ${last}`);
                    }
                }
            };
            /** Waits until `check` is true; when it never is, the assertion that follows says so. */
            const until = async (check) => {
                for (const deadline = Date.now() + 30_000; !check() && Date.now() < deadline;) {
                    await sleep(50);
                }
            };
            try {
                return await body({
                    root, at, write, tune, until, session, registry, coordinator, fake, context, load, settle, sleep, data, SessionWatcherManager, LaunchControl,
                    /** relativePath -> totalLines, in the order of data.json. */
                    rows: () => Object.fromEntries(data().map((entry) => [entry.relativePath.replaceAll('\\', '/'), entry.totalLines])),
                    fullAnalysis: () => new ExecutePython(context).executeAnalysis(session, { silent: true }),
                    /** The arguments of every backend run so far. */
                    runs: () => fs.readFileSync(path.join(backendFolder, 'runs.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)),
                });
            } finally {
                await SessionWatcherManager.stopSession(session.id);
                await LaunchControl.getInstance().close(session.id);
                await coordinator.disposeSession(session.id);
            }
        });
    } finally {
        unmute();
        context.cleanup();
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
        if (!python) {
            fs.rmSync(extensionPath, { recursive: true, force: true, maxRetries: 3 });
        }
    }
}

module.exports = { withLiveSession, skipFolderReplacedAtOnce, sleep };
