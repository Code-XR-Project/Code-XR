// The overnight start-up work (epic #502, for #500): the bench waits on DOM
// changes and frames and reports the editor's first line (#517), side chunks
// load only when used and unused Monaco contributions are gone (#518),
// start-up does not walk the folder or repeat reads, and Monaco's TypeScript
// worker stays idle under a language server (#519), the editor is warmed up
// at idle and the bench has --open-delay (#533), and Monaco's editor worker
// starts early (#539). Checked with the IDE's own bench on the release build,
// in a real window (performance marks and loaded chunks), and in the build.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from '../../lib/project.mjs';
import { ideLayerUnavailable } from './ideSession.mjs';
import { assertUnitTests, cargoTestResults, launchIsolated, repoFile, rustTestsIn, sleep, waitAnalysisReady } from '../../lib/overnightHelpers.mjs';

const IDE = path.join(REPO_ROOT, 'apps', 'ide');
const ASSETS = path.join(IDE, 'out', 'renderer', 'assets');

/** Runs scripts/bench.mjs once on its own X display and profile; returns { result, log }. */
async function runBench(args) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-acceptance-bench-'));
    const folder = path.join(dir, 'folder');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'package.json'), '{ "name": "bench-lab", "version": "1.0.0" }\n');
    let display = null;
    for (let i = 0; i < 20 && !display; i += 1) {
        const number = 500 + Math.floor(Math.random() * 400);
        if (fs.existsSync(`/tmp/.X${number}-lock`)) { continue; }
        const xvfb = spawn('Xvfb', [`:${number}`, '-screen', '0', '1600x1000x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
        await sleep(700);
        if (xvfb.exitCode === null) { display = { name: `:${number}`, xvfb }; }
    }
    if (!display) { throw new Error('no Xvfb'); }
    try {
        const out = path.join(dir, 'result.json');
        const env = {
            ...process.env, DISPLAY: display.name, HOME: path.join(dir, 'home'), CODEXR_USER_DATA: path.join(dir, 'profile'),
            XDG_DATA_HOME: path.join(dir, 'xdg-data'), XDG_CONFIG_HOME: path.join(dir, 'xdg-config'), XDG_CACHE_HOME: path.join(dir, 'xdg-cache'), NODE_OPTIONS: '',
        };
        const run = spawnSync('dbus-run-session', ['--', process.execPath, path.join(IDE, 'scripts', 'bench.mjs'), '--runs=1', '--idle-seconds=1', `--folder=${folder}`, `--out=${out}`, ...args],
            { cwd: IDE, env, encoding: 'utf8', timeout: 240000, maxBuffer: 32 * 1024 * 1024 });
        const log = `${run.stdout}\n${run.stderr}`;
        if (!fs.existsSync(out)) { throw new Error(`the bench wrote no result:\n${log.slice(-1500)}`); }
        return { result: JSON.parse(fs.readFileSync(out, 'utf8')), log };
    } finally {
        display.xvfb.kill();
    }
}

/** "name@ms" marks of the bench's timeline line. */
function timeline(log) {
    const line = log.split('\n').find((text) => /run 0 timeline:/.test(text)) ?? '';
    return Object.fromEntries([...line.matchAll(/([\w:+-]+)@(\d+)/g)].map((match) => [match[1], Number(match[2])]));
}

export default {
    id: 'ide-overnight-startup',
    title: 'IDE start-up: honest bench, less JavaScript, no needless work, warm editor, early editor worker',
    layer: 'ide',
    issues: [517, 518, 519, 533, 539],
    manual: [
        { name: 'macOS numbers (#500): ide-bench.yml on a macOS runner shows worker-created:editor long before editor-model-set and the first editor without the 0.5-1.4 s hitch', why: 'no macOS here; the run measures Linux only', issues: [517, 533, 539] },
        { name: 'Background throttling really off on macOS 14+ (a hidden window keeps its timers)', why: 'the policy is set in host.rs and compiles with the pinned Tauri; its effect is macOS-only', issues: [517] },
        { name: 'No start-up regression on Windows (smoke on Windows)', why: 'the run covers Linux only', issues: [539] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }

        // ---- The IDE's bench on the release build: a person who opens a file 3 s after the explorer.
        const bench = await evidence.check('The start-up bench runs on the release build with --open-delay=3000 --warm-editor', async () => {
            const run = await runBench(['--open-delay=3000', '--warm-editor']);
            fs.writeFileSync(path.join(evidence.dir, 'bench-open-delay.log'), run.log);
            return { median: run.result.median, marks: timeline(run.log), summary: run.log.split('\n').find((line) => /\[bench\] run 0:/.test(line)) };
        }, { issues: [517, 533, 539] });
        if (bench) {
            const { median, marks, summary } = bench;
            evidence.note(`Bench (Linux, 1 run): ${summary}`);
            await evidence.check('The bench reports the editor\'s first drawn line beside editorReadyMs', () => {
                assert.ok(median.editorFirstViewLineMs > 0 && median.editorReadyMs > 0, JSON.stringify(median));
                assert.ok('editor-first-view-line' in marks);
                return { editorReadyMs: median.editorReadyMs, editorFirstViewLineMs: median.editorFirstViewLineMs };
            }, { issues: [517] });
            await evidence.check('--open-delay: the file is clicked 3 s after the explorer, and click-to-editor is measured apart', () => {
                assert.ok(marks['editor-requested'] - marks['explorer-shown'] >= 2900, JSON.stringify(marks));
                assert.ok(median.editorOpenMs > 0 && median.editorOpenMs < 1500, `editorOpenMs ${median.editorOpenMs}`);
                assert.match(summary, /after a 3000 ms open delay/);
                return { editorOpenMs: median.editorOpenMs };
            }, { issues: [533] });
            await evidence.check('At idle, a throwaway editor is warmed up (and finished) before the person asks for a file', () => {
                assert.ok(marks['editor-warm-up-start'] < marks['editor-warm-up-done'] && marks['editor-warm-up-done'] < marks['editor-requested'], JSON.stringify(marks));
                return { start: marks['editor-warm-up-start'], done: marks['editor-warm-up-done'], requested: marks['editor-requested'] };
            }, { issues: [533] });
            await evidence.check('Monaco\'s editor worker is created at idle, before the first editor is asked for, and answers soon after Monaco asks', () => {
                assert.ok(marks['worker-created:editor'] < marks['editor-requested'], JSON.stringify(marks));
                assert.ok(marks['worker-first-message:editor'] - marks['worker-requested:editor'] < 300, 'answer took longer than 300 ms');
                return { created: marks['worker-created:editor'], requested: marks['worker-requested:editor'], firstMessage: marks['worker-first-message:editor'] };
            }, { issues: [539] });
        }

        // ---- A real window: what loads at start, and what loads only when used.
        const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-acceptance-xdg-'));
        const { ide, project } = await launchIsolated({ xdg, settings: { 'workbench.startupAnimation': false } });
        try {
            await waitAnalysisReady(ide);
            await ide.trustFolder();
            await sleep(6000);
            await ide.exec(() => document.querySelectorAll('.notification-close').forEach((button) => button.click()));
            // WebKitGTK records no resource-timing entries for the app's own protocol: a dynamically imported chunk is
            // seen through the <link rel="modulepreload"> / stylesheet tags Vite's preload helper adds for it and its deps.
            const chunks = () => ide.exec(() => [...document.querySelectorAll('link[rel="modulepreload"], link[rel="stylesheet"], script[src]')].map((node) => (node.getAttribute('href') || node.getAttribute('src') || '').split('/').pop()));
            const atStart = await chunks();
            const marks = await ide.exec(() => performance.getEntriesByType('mark').map((mark) => mark.name.replace(/^codexr:/, '')));
            evidence.note(`Chunks loaded once the window is idle: ${atStart.filter((name) => name.endsWith('.js')).join(', ')}`);
            await evidence.check('At start the Markdown preview, the QR encoder, the tour, the launch animation (off) and extension language support are not loaded', () => {
                const early = atStart.filter((name) => /^(markdownPreview|markdown|sceneQr|tourView|launchAnimation|monacoContributions)-/.test(name));
                assert.ok(atStart.filter((name) => name.endsWith('.js')).length >= 5, `chunk probe saw nothing: ${JSON.stringify(atStart)}`);
                assert.deepEqual(early, []);
                return atStart.filter((name) => name.endsWith('.js')).length;
            }, { issues: [518] });
            await evidence.check('In a normal window the editor is warmed up and the editor worker started at idle, with no file open', () => {
                assert.ok(marks.includes('editor-warm-up-done'), marks.join(', '));
                assert.ok(marks.includes('worker-created:editor'), marks.join(', '));
                assert.ok(!marks.includes('editor-requested'), 'an editor was asked for');
                return marks.filter((name) => /warm|worker/.test(name));
            }, { issues: [533, 539] });

            // The QR code needs a Cloudflare tunnel (no network here): its on-demand import is covered by startupLazyChunks.test.ts.
            // A Markdown file's preview loads the preview chunk then.
            await ide.exec(() => [...document.querySelectorAll('.activity-bar button')].find((b) => /explorer/i.test(`${b.title} ${b.getAttribute('aria-label')}`))?.click());
            await ide.waitFor(() => Boolean(document.querySelector('[role="treeitem"][data-path="README.md"]')), { timeout: 15000, what: 'README.md in the Explorer' });
            await ide.exec(() => document.querySelector('[role="treeitem"][data-path="README.md"]').click());
            await ide.waitFor(() => document.querySelector('[data-testid="editor-tabs"] .editor-tab[aria-selected="true"]')?.dataset.path === 'README.md', { timeout: 15000, what: 'README.md open' });
            await ide.exec(() => { document.querySelector('.monaco-editor textarea')?.focus(); return true; });
            await ide.keys('Control', 'Shift', 'v');
            await evidence.check('Ctrl+Shift+V on a Markdown file loads the preview chunk on demand and renders the preview', async () => {
                await ide.waitFor(() => Boolean(document.querySelector('[data-testid="markdown-preview-body"]')?.textContent?.includes('Demo lab')), { timeout: 15000, what: 'the preview' });
                const loaded = await chunks();
                assert.ok(loaded.some((name) => /^markdownPreview-/.test(name)), 'the preview chunk was not fetched');
                return true;
            }, { issues: [518] });
            await evidence.shot(ide.page(), 'markdown-preview', 'The Markdown preview, from a chunk loaded when it was first opened', { issues: [518] });

            // #519: a TypeScript file served by the language server leaves Monaco's TypeScript worker idle.
            const rel = spawnSync('git', ['ls-files', '*.ts'], { cwd: project.root, encoding: 'utf8' }).stdout.split('\n').find(Boolean);
            if (rel) {
                const parts = rel.split('/');
                for (let i = 1; i < parts.length; i += 1) {
                    const dir = parts.slice(0, i).join('/');
                    await ide.waitFor((d) => Boolean(document.querySelector(`[role="treeitem"][data-path="${d}"]`)), { timeout: 10000, what: dir, args: [dir] });
                    await ide.exec((d) => { const row = document.querySelector(`[role="treeitem"][data-path="${d}"]`); if (row.getAttribute('aria-expanded') !== 'true') { row.click(); } }, dir);
                }
                await ide.waitFor((r) => Boolean(document.querySelector(`[role="treeitem"][data-path="${r}"]`)), { timeout: 10000, what: rel, args: [rel] });
                await ide.exec((r) => document.querySelector(`[role="treeitem"][data-path="${r}"]`).click(), rel);
                await evidence.check(`A TypeScript file (${rel}) served by typescript-language-server does not start Monaco's TypeScript worker`, async () => {
                    const lines = await ide.waitFor(() => window.codexr.output.lines('lsp').then((all) => (all.some((line) => /typescript-language-server is running/.test(line)) ? all : null)), { timeout: 60000, interval: 1000, what: 'the TypeScript language server' });
                    await sleep(5000);
                    const workers = await ide.exec(() => performance.getEntriesByType('mark').map((mark) => mark.name.replace(/^codexr:/, '')).filter((name) => /^worker-created:/.test(name)));
                    assert.ok(!workers.includes('worker-created:typescript'), workers.join(', '));
                    assert.ok(!(await chunks()).some((name) => /^ts\.worker-/.test(name)), 'ts.worker was fetched');
                    return { workers, server: lines.filter((line) => /typescript/.test(line)).slice(-1)[0] };
                }, { issues: [519] });
            } else {
                evidence.needsHuman('TypeScript worker under a language server', 'the demo lab has no .ts file to open', { issues: [519] });
            }
        } finally {
            await ide.close();
        }

        // ---- Instruction files are found by name (#519): a window on a project with AGENTS.md and Copilot's file.
        const lab = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-acceptance-instr-'));
        const root = path.join(lab, 'instructions-lab');
        fs.mkdirSync(path.join(root, '.github'), { recursive: true });
        fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Agents\n');
        fs.writeFileSync(path.join(root, '.github', 'copilot-instructions.md'), '# Copilot\n');
        fs.writeFileSync(path.join(root, 'main.py'), 'print("hi")\n');
        const second = await launchIsolated({ project: { root }, settings: { 'workbench.startupAnimation': false } });
        try {
            await second.ide.trustFolder().catch(() => undefined);
            await evidence.check('The Instructions section finds AGENTS.md and .github/copilot-instructions.md by name (Open), and offers Create for a missing CLAUDE.md', async () => {
                const text = await second.ide.waitFor(() => { const node = document.querySelector('[data-testid="af-instructions"]'); const items = [...(node?.querySelectorAll('li') ?? [])].map((li) => li.textContent.replace(/\s+/g, ' ').trim()); const found = (re) => items.some((item) => re.test(item) && /Open$/.test(item)); return found(/^AGENTS\.md/) && found(/^Copilot instructions/) && items.some((item) => /^CLAUDE\.md.*Create$/.test(item)) ? items.join(' | ') : null; }, { timeout: 30000, what: 'the Instructions section' });
                return text.slice(0, 300);
            }, { issues: [519] });
            await second.ide.exec(() => { const details = document.querySelector('details.af-instructions'); if (details) { details.open = true; } document.querySelector('[data-testid="af-instructions"]')?.scrollIntoView({ block: 'center' }); return true; });
            await sleep(500);
            await evidence.shot(second.ide.page(), 'instructions', 'Instructions: the project\'s AGENTS.md and Copilot instructions, found by name', { issues: [519] });
        } finally {
            await second.ide.close();
        }

        // ---- The build and the code.
        await evidence.check('Monaco contributions the IDE never uses are not in the built renderer', () => {
            const monaco = fs.readdirSync(ASSETS).filter((name) => name.endsWith('.js')).map((name) => fs.readFileSync(path.join(ASSETS, name), 'utf8')).join('\n');
            // Ids registered only by the dropped side-effect modules (inline completions' own contribution, in-place
            // replace, Inspect Tokens, the high-contrast toggle, the GPU debug actions). inlineSuggest.showNext is not
            // one: part of the inline-completion model still comes in through suggest and hover (viteConfigs.mjs).
            const gone = ['editor.contrib.inlineCompletionsController', 'editor.action.inlineSuggest.commit', 'editor.action.inPlaceReplace.down', 'editor.action.inspectTokens', 'editor.action.toggleHighContrast', 'editor.action.debugEditorGpuRenderer'];
            const present = gone.filter((id) => monaco.includes(id));
            assert.deepEqual(present, []);
            assert.ok(monaco.includes('editor.action.showContextMenu') || monaco.length > 100000, 'the Monaco chunk is missing');
            return { checkedIds: gone };
        }, { issues: [518] });
        await evidence.check('Chunk sizes before/after are recorded in the PR (#529: monaco 1,197 -> 929 KB, entry 564 -> 525 KB)', () => {
            const result = spawnSync('gh', ['api', 'repos/Code-XR-Project/Code-XR/pulls/529', '--jq', '.body'], { encoding: 'utf8' });
            if (result.status !== 0) { throw new Error(`gh: ${result.stderr}`); }
            assert.match(result.stdout, /#518[^\n]*1,197 → 929 KB[^\n]*564 → 525 KB/);
            return true;
        }, { issues: [518] });
        await evidence.check('Bench numbers before/after for the early worker are in docs/ide/tauri-migration.md (section 20)', () => {
            const doc = repoFile('docs/ide/tauri-migration.md');
            assert.match(doc, /## 20\. Monaco's editor worker early/);
            assert.match(doc, /\| base \| after \|/);
            return true;
        }, { issues: [539] });
        await evidence.check('The main window\'s background throttling is disabled (host.rs, pinned Tauri)', () => {
            assert.match(repoFile('apps/ide/src-tauri/src/host.rs'), /background_throttling\(tauri::utils::config::BackgroundThrottlingPolicy::Disabled\)/);
            return true;
        }, { issues: [517] });
        await evidence.check('Unit tests: bench wait helper (#517), Monaco contributions and lazy chunks (#518), start-up work helpers (#519), warm-up and layout (#533), early worker (#539)', () =>
            assertUnitTests(['benchWait', 'monacoContributions', 'startupLazyChunks', 'startupWork', 'editorWarmUp', 'layout', 'earlyWorker']));
        const cargo = cargoTestResults();
        const childExit = rustTestsIn('child_exit.rs');
        if (cargo) {
            await evidence.check('sidecar.rs waits on the child\'s exit in a blocking thread (child_exit.rs cargo tests pass)', () => {
                assert.deepEqual(childExit.filter((name) => !cargo.passed.has(name)), []);
                return childExit;
            }, { issues: [533] });
        } else {
            evidence.needsHuman('child_exit.rs cargo tests', `run cargo test in apps/ide/src-tauri: ${childExit.join(', ')}`, { issues: [533] });
        }
        const smoke = process.env.CODEXR_ACCEPTANCE_SMOKE_LOG;
        if (smoke && fs.existsSync(smoke)) {
            await evidence.check('The IDE smoke run passes on Linux with this build', () => {
                const text = fs.readFileSync(smoke, 'utf8');
                assert.match(text, /\[smoke\] OK on linux/);
                assert.match(text, /CODEXR_SMOKE_RESULT \{"ok":true,"failures":\[\]/);
                return smoke;
            }, { issues: [539] });
        } else {
            evidence.needsHuman('Smoke green', 'run `node apps/ide/scripts/smoke.mjs apps/ide/src-tauri/target/release/codexr-ide` (or set CODEXR_ACCEPTANCE_SMOKE_LOG to its output)', { issues: [539] });
        }
    },
};
