// #480 (R2: the Tauri shell) and #481 (R3: window.codexr over Tauri IPC).
// The real IDE window, opened from the Rust core: where the page comes from,
// the security baseline a page script runs into (CSP, navigation and new
// window guards, no Node in the page), the frozen window.codexr with every
// namespace of the contract answering, the native menu bar, single instance,
// and the window's lifecycle (closing it ends the app, its sidecar and its
// web processes).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable, ideOnDemoLab } from './ideSession.mjs';
import {
    IDE_ROOT, TAURI_ROOT, checkPluginGate, descendants, ghAvailable, ideProcess, isAlive, latestWorkflowJobs, processesOfProfile, runIdeUnitTests, sleep,
} from '../../lib/tauriHelpers.mjs';

/** The top-level members of CodeXRApi in src/shared/api.ts: what window.codexr must offer. */
function contractNamespaces() {
    const source = fs.readFileSync(path.join(IDE_ROOT, 'src', 'shared', 'api.ts'), 'utf8');
    const block = /export interface CodeXRApi \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
    return [...block.matchAll(/^ {4}readonly (\w+):/gm)].map((m) => m[1]);
}

export default {
    id: 'ide-tauri-shell',
    title: 'IDE on Tauri: the window comes from the Rust core, locked down, with the same window.codexr',
    layer: 'ide',
    issues: [480, 481],
    manual: [
        { name: 'A second launch from the Start menu / Dock brings the open window to the front (Windows, macOS)', why: 'Linux run only: the second process exits at once here, but window focus under Xvfb without a window manager says nothing about a desktop' },
        { name: 'macOS: the Dock icon and the app menu (About, Hide, Quit) behave as a Mac app (closing the window, reopening from the Dock)', why: 'macOS only' },
        { name: 'Dev workflow: `npm run ide:dev` rebuilds the bundles and restarts the app on a change in src/renderer', why: 'a developer loop, not part of the built app this run drives' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project } = await ideOnDemoLab(context, { key: 'ide:tauri-shell' });
        await ide.waitFor(() => document.querySelector('[data-testid="explorer-tree"] [role="treeitem"]') || document.querySelector('[data-testid="welcome"][data-ready="true"]'), { timeout: 60000, what: 'the workbench' });

        await evidence.check('The page is served by the core from codexr://app/ (no file://, no dev server)', async () => {
            const where = await ide.exec(() => ({ href: location.href, origin: location.origin }));
            assert.equal(where.origin, 'codexr://app');
            assert.match(where.href, /^codexr:\/\/app\/index\.html/);
            return where;
        }, { issues: [480] });

        await evidence.check('The status bar names the shell: Tauri on Linux, no Electron', async () => {
            const text = await ide.waitFor(() => { const t = document.querySelector('.status-bar')?.textContent || ''; return /Tauri \d/.test(t) ? t : null; }, { what: 'the shell in the status bar' });
            assert.doesNotMatch(text, /electron|chromium/i);
            return /linux · Tauri [\d.]+/.exec(text)?.[0];
        }, { issues: [480] });

        const security = await ide.exec(async () => {
            const out = {};
            const res = await fetch('codexr://app/index.html');
            out.csp = res.headers.get('content-security-policy');
            try { out.eval = String(eval('1 + 1')); } catch (e) { out.eval = `refused: ${e.message.split('\n')[0]}`; }
            window.__acceptanceInline = 0;
            const script = document.createElement('script');
            script.textContent = 'window.__acceptanceInline = 1';
            document.head.append(script);
            await new Promise((r) => setTimeout(r, 300));
            out.inlineScriptRan = window.__acceptanceInline === 1;
            script.remove();
            const style = document.createElement('style');
            style.textContent = '#acceptance-probe { color: rgb(1, 2, 3) }';
            document.head.append(style);
            const probe = Object.assign(document.createElement('div'), { id: 'acceptance-probe' });
            document.body.append(probe);
            out.inlineStyleApplied = getComputedStyle(probe).color === 'rgb(1, 2, 3)';
            probe.remove(); style.remove();
            out.windowOpen = String(window.open('https://example.com/'));
            try { out.remoteFetch = (await fetch('https://example.com/')).status; } catch (e) { out.remoteFetch = `refused: ${e.message}`; }
            out.nodeGlobals = { require: typeof require, process: typeof process, module: typeof module, Buffer: typeof Buffer };
            out.tauriGlobal = typeof window.__TAURI__;
            return out;
        });
        await evidence.check('The CSP header is served with the page: no eval, Monaco\'s inline styles allowed, frames only for extension webviews', () => {
            assert.ok(security.csp, 'a content-security-policy header');
            // #646: the Project Briefing's inline scripts are allowed by their exact 'sha256-…' hashes, never 'unsafe-inline'.
            assert.match(security.csp, /script-src 'self'( 'wasm-unsafe-eval')?( 'sha256-[A-Za-z0-9+/=]+')*;/);
            assert.doesNotMatch(security.csp, /'unsafe-eval'/);
            assert.match(security.csp, /style-src 'self' 'unsafe-inline'/);
            assert.match(security.csp, /default-src 'none'/);
            assert.match(security.csp, /frame-ancestors 'none'/);
            return security.csp;
        }, { issues: [480] });
        await evidence.check('A page script cannot eval, inject an inline <script> or reach the internet', () => {
            assert.match(security.eval, /^refused/);
            assert.equal(security.inlineScriptRan, false);
            assert.match(String(security.remoteFetch), /^refused/);
            return { eval: security.eval, remoteFetch: security.remoteFetch };
        }, { issues: [480] });
        await evidence.check('Inline styles still apply (Monaco needs them)', () => assert.equal(security.inlineStyleApplied, true), { issues: [480] });
        await evidence.check('window.open() opens no window (new-window guard)', () => assert.equal(security.windowOpen, 'null'), { issues: [480] });
        await evidence.check('The page has no Node and no global Tauri object', () => {
            assert.deepEqual(security.nodeGlobals, { require: 'undefined', process: 'undefined', module: 'undefined', Buffer: 'undefined' });
            assert.equal(security.tauriGlobal, 'undefined');
            return security.nodeGlobals;
        }, { issues: [480, 481] });

        await ide.exec(() => { location.href = 'https://example.com/'; return true; }).catch(() => {});
        await sleep(2500);
        await evidence.check('Navigating the window away is refused: it stays on the app (navigation guard)', async () => {
            const href = await ide.exec(() => location.href);
            assert.match(href, /^codexr:\/\/app\//);
            assert.ok(await ide.exec(() => typeof window.codexr === 'object' && !!document.querySelector('.workbench')), 'the workbench is still there');
            return href;
        }, { issues: [480] });

        // #481: the bridge.
        const expected = contractNamespaces();
        const bridge = await ide.exec(() => ({
            keys: Object.keys(window.codexr),
            frozen: Object.isFrozen(window.codexr),
            nestedFrozen: Object.values(window.codexr).every((v) => typeof v !== 'object' || Object.isFrozen(v)),
            writable: Object.getOwnPropertyDescriptor(window, 'codexr')?.writable ?? null,
        }));
        await evidence.check('window.codexr offers every namespace of src/shared/api.ts (CodeXRApi), frozen and not writable', () => {
            assert.ok(expected.length >= 15, `the contract lists its namespaces (${expected.length})`);
            assert.deepEqual([...bridge.keys].sort(), [...expected].sort());
            assert.equal(bridge.frozen, true);
            assert.equal(bridge.nestedFrozen, true);
            assert.equal(bridge.writable, false);
            return expected;
        }, { issues: [481] });
        await evidence.check('Calls answered by the sidecar (Node) and by the Rust core both come back through window.codexr', async () => {
            const answers = await ide.exec(async () => {
                const info = await window.codexr.app.getInfo();
                const current = await window.codexr.workspace.current();
                const listing = await window.codexr.workspace.listDirectory('');
                const settings = await window.codexr.settings.get();
                return { name: info.name, runtime: info.runtime, root: current?.root, entries: listing.map((e) => e.name), settingsKeys: Object.keys(settings ?? {}).length };
            });
            assert.equal(answers.root, project.root);
            assert.ok(answers.entries.includes('backend') && answers.entries.includes('README.md'), JSON.stringify(answers.entries));
            assert.ok(answers.runtime.some(([name]) => /Tauri/.test(name)), JSON.stringify(answers.runtime));
            return answers;
        }, { issues: [481] });
        await evidence.check('Streams arrive over the event channel: terminal output and search results', async () => {
            const streamed = await ide.exec(async () => {
                const api = window.codexr;
                let data = '';
                const offData = api.terminal.onData((event) => { data += event.data; });
                const term = await api.terminal.create(null, 80, 24);
                await new Promise((r) => setTimeout(r, 1200));
                await api.terminal.input(term.id, 'echo stream-$((6*7))\r');
                const until = Date.now() + 10000;
                while (!data.includes('stream-42') && Date.now() < until) { await new Promise((r) => setTimeout(r, 100)); }
                offData();
                await api.terminal.kill(term.id);
                const files = [];
                const done = new Promise((resolve) => {
                    const offDone = api.workspace.onSearchDone((event) => { if (event.searchId === 4242) { offDone(); resolve(event); } });
                });
                const offResult = api.workspace.onSearchResult((event) => { if (event.searchId === 4242) { files.push(event.path); } });
                await api.workspace.search(4242, { pattern: 'def ', isRegex: false, matchCase: true, wholeWord: false, include: '', exclude: '' });
                const summary = await done;
                offResult();
                return { terminalEcho: data.includes('stream-42'), files: files.sort(), summary };
            });
            assert.equal(streamed.terminalEcho, true, 'the terminal\'s echo came back as data events');
            const expectedFiles = project.filesContaining('def ').map((f) => path.relative(project.root, f)).sort();
            assert.deepEqual(streamed.files, expectedFiles);
            return { terminalEcho: true, searchFiles: streamed.files.length, done: streamed.summary };
        }, { issues: [481] });
        evidence.needsHuman('PDF bytes travel as base64 JSON, not a raw ipc::Response', 'R3 asks for raw `ipc::Response` for PDF bytes; the core has no ipc::Response anywhere and `workspace:read-document` answers `{"$bytes": base64}` (src-tauri/src/workspace.rs read_document, src/shared/jsonCodec.ts). PDFs still open. Decide whether to accept the deviation or ask for the raw response.', { issues: [481] });
        await evidence.check('A unit test pins the channel contract: every native channel is in api.ts and has a Rust arm; ipc.ts refuses to boot with a channel nobody serves', async () => {
            const ipcSource = fs.readFileSync(path.join(IDE_ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
            assert.match(ipcSource, /for \(const channel of ALLOWED_IPC_CHANNELS\)[\s\S]{0,120}has no handler/);
            const result = await runIdeUnitTests(['tauriNative', 'ipcCalls', 'tauriSidecar']);
            assert.equal(result.code, 0, result.out);
            return { tests: result.tests, pass: result.pass };
        }, { issues: [481] });

        await evidence.check('Capabilities: only the app\'s own pages in the main window may call the IDE commands', () => {
            const app = JSON.parse(fs.readFileSync(path.join(TAURI_ROOT, 'capabilities', 'app.json'), 'utf8'));
            const scene = JSON.parse(fs.readFileSync(path.join(TAURI_ROOT, 'capabilities', 'scene.json'), 'utf8'));
            assert.deepEqual(app.windows, ['main']);
            assert.deepEqual([...app.permissions].sort(), ['allow-codexr-events', 'allow-codexr-ipc', 'allow-codexr-log']);
            assert.deepEqual(app.remote.urls, ['http://codexr.localhost/*']);
            assert.deepEqual(scene.permissions, ['allow-codexr-scene']);
            const main = fs.readFileSync(path.join(TAURI_ROOT, 'src', 'main.rs'), 'utf8');
            assert.match(main, /if !assets::is_app_url\(&url\) \{[\s\S]{0,120}Refused/, 'codexr_ipc refuses any page that is not the app');
            return { app: app.permissions, scene: scene.permissions };
        }, { issues: [480] });

        await ide.waitFor(() => !!document.querySelector('[data-testid="explorer-tree"] [data-path="README.md"]') || (document.querySelector('.activity-item[data-view="explorer"]')?.click(), false), { timeout: 20000, what: 'the explorer' });
        await ide.exec(() => document.querySelector('[data-testid="explorer-tree"] [data-path="README.md"]')?.click());
        await ide.waitFor(() => document.querySelector('.monaco-editor .view-line'), { timeout: 30000, what: 'Monaco' });
        await evidence.check('Monaco draws a file under that CSP (its inline styles apply)', async () => {
            const editor = await ide.exec(() => ({ lines: document.querySelectorAll('.monaco-editor .view-line').length, font: getComputedStyle(document.querySelector('.monaco-editor .view-lines')).fontFamily }));
            assert.ok(editor.lines > 3);
            return editor;
        }, { issues: [480] });
        await evidence.shot(ide.screenTarget(), 'tauri-window', 'The whole X display: the IDE window built by the Rust core, with the GTK menu bar (File, Edit, View, Go, Window, Help), a file in Monaco and "linux · Tauri" in the status bar', { issues: [480, 481] });

        const me = ideProcess(ide);
        await evidence.check('The process tree is codexr-ide, one Node sidecar and WebKit\'s processes: no Electron', () => {
            assert.ok(me, 'the codexr-ide process');
            const children = descendants(me.pid);
            const names = children.map((p) => p.comm);
            // By its command line: Node 24 names its main thread "MainThread", so `comm` no longer says node.
            assert.ok(children.some((p) => p.cmdline.some((a) => a.endsWith(path.join('out', 'sidecar', 'index.cjs')))), JSON.stringify(names));
            assert.ok(names.some((n) => /^WebKitWebProces/.test(n)), JSON.stringify(names));
            assert.ok(!children.some((p) => /electron/i.test(p.cmdline.join(' '))), 'no electron process');
            return [me.comm, ...names];
        }, { issues: [480] });

        await evidence.check('Single instance: launching the IDE again exits at once and leaves the one window', async () => {
            const env = Object.fromEntries(me.env.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
            const second = spawn(me.cmdline[0], [`--folder=${project.root}`], { env, stdio: 'ignore' });
            const exit = await new Promise((resolve) => { second.on('exit', (code) => resolve(code)); setTimeout(() => resolve('still running'), 20000); });
            if (exit === 'still running') { second.kill('SIGKILL'); }
            assert.equal(exit, 0);
            const ides = processesOfProfile(ide.userData).filter((p) => p.comm === 'codexr-ide');
            assert.equal(ides.length, 1);
            assert.ok(await ide.exec(() => !!document.querySelector('.workbench')), 'the first window still answers');
            return { secondExit: exit, ideProcesses: ides.length };
        }, { issues: [480] });

        // Window lifecycle: closing the last window ends the app, the sidecar and the web processes.
        const tree = [me.pid, ...descendants(me.pid).map((p) => p.pid)];
        await evidence.check('Closing the window ends the app: codexr-ide, its sidecar and WebKit\'s processes are gone', async () => {
            await ide.request('DELETE', ide.session('/window')).catch(() => {});
            const until = Date.now() + 15000;
            while (tree.some(isAlive) && Date.now() < until) { await sleep(250); }
            const left = tree.filter(isAlive);
            assert.deepEqual(left, [], 'processes still alive');
            return { ended: tree.length };
        }, { issues: [480] });

        if (ghAvailable()) {
            await evidence.check('CI on the three OS: the last ide-tauri.yml run on `ide` passed build, clippy, cargo test and the smoke runs on Windows, Ubuntu and macOS', () => {
                const { run, jobs } = latestWorkflowJobs('ide-tauri.yml');
                for (const os of ['windows-latest', 'ubuntu-latest', 'macos-latest']) {
                    const job = jobs.find((j) => j.name === `tauri (${os})`);
                    assert.ok(job, `job tauri (${os})`);
                    assert.equal(job.conclusion, 'success', `${job.name}`);
                    for (const step of [/^Build/, /^cargo clippy/, /^cargo test/, /^Smoke/]) {
                        assert.ok(job.steps.some((s) => step.test(s.name) && s.conclusion === 'success'), `${job.name}: ${step}`);
                    }
                }
                return { run: run.url, sha: run.sha };
            });
        } else {
            evidence.needsHuman('CI on the three OS', '`gh` cannot read the repository here: check the last ide-tauri.yml run on `ide` is green on Windows, Ubuntu and macOS');
        }
        await checkPluginGate(evidence, [480, 481]);
    },
};
