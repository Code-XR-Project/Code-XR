// #482 (R4: the Node sidecar), #486 (R8: Git, tasks, debug, settings... in the core) and
// #491 (R13: no Electron left). In a trusted window of the real Tauri build: Source Control
// stages and commits, a task runs, a Node program runs under the debugger, settings and
// keybindings are written in the shared formats. Then the sidecar is killed as a crash
// would: the core must notice, say so and end the app. Static checks close the story: the
// legacy-shell gate, no Electron package, file or environment variable, and which channels
// the Rust core answers itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import {
    IDE_ROOT, TAURI_ROOT, checkPluginGate, descendants, ghAvailable, ideProcess, isAlive, latestWorkflowJobs, pressXKeys, runCommand, runIdeUnitTests, sleep, tail,
} from '../../lib/tauriHelpers.mjs';

const REPO_ROOT = path.resolve(IDE_ROOT, '..', '..');

/** Every file under `dir` (relative paths), skipping build output and dependencies. */
function filesUnder(dir, base = dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', 'out', 'target', 'release', 'gen'].includes(entry.name)) { continue; }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { out.push(...filesUnder(full, base)); } else { out.push(path.relative(base, full)); }
    }
    return out;
}

export default {
    id: 'ide-tauri-sidecar-services',
    title: 'IDE on Tauri: the Node sidecar runs Git, tasks and the debugger, the core supervises it, no Electron left',
    layer: 'ide',
    issues: [482, 486, 491],
    manual: [
        { name: 'An agent chat on a real Claude Code session (and a Codex one) answers in the Tauri build', why: 'needs a signed-in Claude Code account; the container has none', issues: [482] },
        { name: 'Help > Check for Updates and installing an extension from Open VSX answer in the Tauri build', why: 'the container has no route to GitHub releases or open-vsx.org', issues: [486] },
        { name: 'Windows and macOS: Source Control, a task and a debug session behave as on Linux', why: 'Windows/macOS only (CI runs the smoke probes there, not these flows)', issues: [482, 486] },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const project = new DemoProject(scratchDir('tauri-services'));
        const profile = scratchDir('tauri-services-profile');
        // A task and a debug configuration of the folder, in the formats the IDE documents.
        project.write('.codexr/tasks.json', `${JSON.stringify({ tasks: [{ label: 'Acceptance: say hello', command: 'echo TASK-OK-$((6*7))', problemMatchers: [] }] }, null, 4)}\n`);
        project.write('dbg.js', 'const answer = 6 * 7;\nconsole.log(`DEBUG-OUT ${answer}`);\n');
        project.write('.codexr/launch.json', `${JSON.stringify({ version: '0.2.0', configurations: [{ name: 'Acceptance: dbg.js', type: 'node', request: 'launch', program: '${workspaceFolder}/dbg.js' }] }, null, 4)}\n`);
        project.git('add', '-A');
        project.git('commit', '-q', '-m', 'acceptance: task and launch files');

        const ide = await context.shared('ide:tauri-services', async () => {
            const launched = await IdeDriver.launch({ folder: project.root, profile });
            return { ide: launched, close: () => launched.close() };
        }).then((s) => s.ide);
        await ide.waitFor(() => document.querySelector('.workbench'), { timeout: 60000, what: 'the workbench' });
        await ide.trustFolder();
        await ide.waitFor(() => window.codexr.git.status().then((s) => s.state === 'ok'), { timeout: 30000, what: 'git in the trusted folder' });

        // Source Control: a change, staged, committed.
        project.write('README.md', `${project.read('README.md')}\nA line written for the acceptance run.\n`);
        project.write('notes-acceptance.txt', 'new file\n');
        const before = await ide.exec(() => window.codexr.git.status());
        const staged = await ide.exec(() => window.codexr.git.stage(['README.md', 'notes-acceptance.txt']));
        const commit = await ide.exec(() => window.codexr.git.commit('acceptance: commit from the Tauri IDE'));
        const after = await ide.exec(() => window.codexr.git.status());
        await evidence.check('Source Control in the trusted folder: the change and the new file are listed, staged, and committed with git', () => {
            assert.equal(before.state, 'ok');
            assert.ok(before.changes.some((c) => c.path === 'README.md' && c.letter === 'M'), JSON.stringify(before.changes));
            assert.ok(before.untracked.some((c) => c.path === 'notes-acceptance.txt'), JSON.stringify(before.untracked));
            assert.deepEqual(staged.staged.map((c) => c.path).sort(), ['README.md', 'notes-acceptance.txt']);
            assert.ok(commit.commit, 'a commit hash');
            assert.equal(project.git('log', '-1', '--format=%s'), 'acceptance: commit from the Tauri IDE');
            assert.ok(project.git('rev-parse', 'HEAD').startsWith(commit.commit), `${commit.commit} vs ${project.git('rev-parse', 'HEAD')}`);
            assert.deepEqual([after.staged.length, after.changes.length, after.untracked.length], [0, 0, 0]);
            return { branch: after.branch, commit: commit.commit, log: project.git('log', '-1', '--format=%h %s') };
        }, { issues: [486] });
        project.write('README.md', `${project.read('README.md')}One more line, left unstaged.\n`);
        await ide.exec(() => { document.querySelector('.activity-item[data-view="scm"]')?.click(); return true; });
        await ide.waitFor(() => document.querySelector('.side-pane[data-view="scm"]')?.textContent.includes('README.md'), { timeout: 15000, what: 'README.md in Source Control' }).catch(() => {});
        await sleep(800);
        await evidence.shot(ide.page(), 'source-control', 'Source Control in the Tauri build after the commit: README.md changed again and listed under Changes, on the folder\'s branch', { issues: [486] });

        // A task from .codexr/tasks.json, run on a core pty, its exit reported to the page.
        const task = await ide.exec(async () => {
            const list = await window.codexr.tasks.list();
            const def = list.tasks.find((t) => t.label === 'Acceptance: say hello');
            if (!def) { return { list }; }
            const finished = new Promise((resolve) => {
                const off = window.codexr.tasks.onFinished((event) => { off(); resolve(event); });
                setTimeout(() => resolve('timeout'), 20000);
            });
            const started = await window.codexr.tasks.run(def.id, 100, 30);
            return { trusted: list.trusted, source: def.source, started, finished: await finished };
        });
        await evidence.check('Tasks: the folder\'s task is listed and runs to exit code 0, its end reported to the page', () => {
            assert.ok(task.started, JSON.stringify(task));
            assert.equal(task.trusted, true);
            assert.notEqual(task.finished, 'timeout');
            assert.equal(task.finished.exitCode, 0);
            return task;
        }, { issues: [486] });

        // The debugger: a Node program under the built-in adapter, its output reaching the page.
        const debug = await ide.exec(async () => {
            const list = await window.codexr.debug.configurations();
            const events = [];
            const off = window.codexr.debug.onEvent((event) => events.push(event));
            const result = await window.codexr.debug.start('Acceptance: dbg.js', null);
            const end = Date.now() + 25000;
            while (Date.now() < end && !events.some((e) => e.kind === 'session' && e.session.state === 'terminated')) {
                await new Promise((r) => setTimeout(r, 200));
            }
            off();
            return {
                configurations: list.configurations.map((c) => c.name), result,
                output: events.filter((e) => e.kind === 'output').map((e) => e.text).join(''),
                states: [...new Set(events.filter((e) => e.kind === 'session').map((e) => e.session.state))],
            };
        });
        await evidence.check('Debug: the folder\'s launch configuration is listed, the Node program runs under the debugger and its output reaches the page', () => {
            assert.ok(debug.configurations.includes('Acceptance: dbg.js'), JSON.stringify(debug.configurations));
            assert.equal(debug.result.ok, true, JSON.stringify(debug.result));
            assert.match(debug.output, /DEBUG-OUT 42/);
            return debug;
        }, { issues: [486] });

        // Settings, trust and keybindings: written through the IDE, read back in the shared file formats.
        await ide.exec(async () => {
            await window.codexr.settings.update('user', 'editor.tabSize', 3);
            await window.codexr.keybindings.update([{ key: 'ctrl+alt+j', command: 'view.toggleZenMode' }]);
            return true;
        });
        await sleep(800);
        await evidence.check('Settings, trust and keybindings are plain JSON files in the profile, in the formats the earlier builds wrote (settings.json, workspace-trust.json, keybindings.json)', () => {
            const settings = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
            const keys = JSON.parse(fs.readFileSync(path.join(profile, 'keybindings.json'), 'utf8'));
            const trust = JSON.parse(fs.readFileSync(path.join(profile, 'workspace-trust.json'), 'utf8'));
            assert.equal(settings['editor.tabSize'], 3);
            assert.ok(JSON.stringify(keys).includes('ctrl+alt+j'), JSON.stringify(keys));
            assert.ok(JSON.stringify(trust).includes(project.root), JSON.stringify(trust));
            return { settings, keybindings: keys, trust };
        }, { issues: [486] });

        // Which services answer where: the core's own channels against the API's.
        const native = /NATIVE_CHANNELS: &\[&str\] = &\[([\s\S]*?)\];/.exec(fs.readFileSync(path.join(TAURI_ROOT, 'src', 'native.rs'), 'utf8'))[1].match(/"([^"]+)"/g).map((s) => s.slice(1, -1));
        const r8 = { git: 'codexr:git:', tasks: 'codexr:tasks:', debug: 'codexr:debug:', settings: 'codexr:settings:', trust: 'codexr:trust:', keybindings: 'codexr:keybindings:', extensions: 'codexr:extensions:' };
        const rustModules = fs.readdirSync(path.join(TAURI_ROOT, 'src')).map((f) => f.replace(/\.rs$/, ''));
        evidence.note(`Channels the Rust core answers itself (native.rs, ${native.length}): only workspace and terminal ones (${[...new Set(native.map((c) => c.split(':')[1]))].join(', ')}). Rust modules: ${rustModules.join(', ')}.`);
        await evidence.check('R8 port: Git, tasks, debug, settings, trust, keybindings and extension install are answered by the Rust core (sidecar routes removed)', () => {
            const inRust = Object.fromEntries(Object.entries(r8).map(([name, prefix]) => [name, native.some((c) => c.startsWith(prefix))]));
            assert.ok(Object.values(inRust).every(Boolean), `answered by the Rust core: ${JSON.stringify(inRust)}; the rest still go to the Node sidecar (src/main/git, tasks, debug, settings, updates), and docs/ide/tauri-migration.md has no R8 section`);
            return inRust;
        }, { issues: [486] });

        // The sidecar: Node with no Electron environment, under the core.
        const me = ideProcess(ide);
        const sidecar = descendants(me.pid).find((p) => p.cmdline.some((a) => a.endsWith(path.join('out', 'sidecar', 'index.cjs'))));
        const sidecarEnv = sidecar ? fs.readFileSync(`/proc/${sidecar.pid}/environ`, 'latin1').split('\0') : [];
        const children = sidecar ? descendants(sidecar.pid) : [];
        await evidence.check('The sidecar is plain Node (out/sidecar/index.cjs) started by the core over stdio, with no ELECTRON_RUN_AS_NODE (no ELECTRON_* variable of its own); the extension host and language servers run under it', () => {
            assert.ok(sidecar, 'the sidecar process');
            assert.equal(sidecar.ppid, me.pid);
            assert.match(fs.readlinkSync(`/proc/${sidecar.pid}/exe`), /node/);
            // Only what the launching environment already had (this container sets ELECTRON_GET_USE_PROXY for npm): nothing the core adds.
            const added = sidecarEnv.filter((v) => /^ELECTRON/i.test(v) && process.env[v.slice(0, v.indexOf('='))] !== v.slice(v.indexOf('=') + 1));
            assert.deepEqual(added, []);
            assert.ok(!sidecarEnv.some((v) => v.startsWith('ELECTRON_RUN_AS_NODE=')), 'no ELECTRON_RUN_AS_NODE');
            const fds = ['0', '1'].map((fd) => fs.readlinkSync(`/proc/${sidecar.pid}/fd/${fd}`));
            assert.ok(fds.every((t) => /^pipe:/.test(t)), JSON.stringify(fds));
            return { exe: fs.readlinkSync(`/proc/${sidecar.pid}/exe`), stdio: fds, children: children.map((p) => p.cmdline.slice(0, 2).join(' ').slice(-90)) };
        }, { issues: [482] });

        // A crash of the sidecar: the core notices, says so, and ends the app.
        const tree = [me.pid, ...descendants(me.pid).map((p) => p.pid)];
        process.kill(sidecar.pid, 'SIGKILL');
        await sleep(3000);
        const stillUp = isAlive(me.pid);
        await evidence.shot(ide.screenTarget(), 'sidecar-crash', 'The Node sidecar killed (SIGKILL) while the IDE runs: the Rust core shows its native message ("The Code-XR IDE\'s Node process stopped (signal: 9 (SIGKILL)). The IDE will close.") with the log file\'s path', { issues: [482] });
        pressXKeys(ide.screen.display, ['Return'], { pointer: [640, 400] });
        const until = Date.now() + 15000;
        while (tree.some(isAlive) && Date.now() < until) { await sleep(250); }
        await evidence.check('Supervision: the core notices the sidecar\'s death, waits on its message, then ends the app and every child (no orphan)', () => {
            assert.equal(stillUp, true, 'the core waits on its message before it exits');
            assert.deepEqual(tree.filter(isAlive), [], 'processes still alive');
            return { ended: tree.length };
        }, { issues: [482] });
        evidence.needsHuman('Decision: a crashed sidecar ends the app instead of being restarted (#482 says "restart")', 'sidecar.rs ends the app with a native message when the sidecar dies (confirmed above); nothing restarts it. Accept this as the supervision #482 asks for, or file the restart as follow-up work');
        await ide.close();

        // Static: no Electron in the IDE, the gate, the Node runtime.
        const gate = await runCommand(process.execPath, [path.join(IDE_ROOT, 'scripts', 'legacyShellGate.mjs')], { cwd: REPO_ROOT, timeout: 60000 });
        await evidence.check('The legacy-shell gate passes: no mention of Electron in apps/ide, .github or the root package.json outside its 7 allowlisted files; it is the first step of the IDE\'s npm test', () => {
            assert.equal(gate.code, 0, tail(gate.stdout + gate.stderr));
            const pkg = JSON.parse(fs.readFileSync(path.join(IDE_ROOT, 'package.json'), 'utf8'));
            assert.match(pkg.scripts.test, /^npm run gate:shell/);
            assert.match(pkg.scripts['gate:shell'], /legacyShellGate\.mjs/);
            return tail(gate.stdout + gate.stderr, 2);
        }, { issues: [491] });
        await evidence.check('No electron, electron-builder or Playwright _electron; no preload, electronBinary.mjs or electron-builder config; no ELECTRON_RUN_AS_NODE in the code', () => {
            const pkg = JSON.parse(fs.readFileSync(path.join(IDE_ROOT, 'package.json'), 'utf8'));
            const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies });
            assert.deepEqual(deps.filter((d) => /electron|playwright/i.test(d)), []);
            for (const gone of ['src/preload', 'src/scenePreload', 'scripts/electronBinary.mjs', 'electron-builder.config.cjs']) {
                assert.equal(fs.existsSync(path.join(IDE_ROOT, gone)), false, gone);
            }
            const files = filesUnder(path.join(IDE_ROOT, 'src')).concat(filesUnder(path.join(IDE_ROOT, 'scripts')).map((f) => `../scripts/${f}`), filesUnder(path.join(TAURI_ROOT, 'src')).map((f) => `../src-tauri/src/${f}`));
            const hits = files.filter((f) => /ELECTRON_RUN_AS_NODE|from 'electron'|require\('electron'\)|_electron/.test(fs.readFileSync(path.join(IDE_ROOT, 'src', f), 'utf8')) && !/legacyShellGate|migration\.rs$|profileMigration/.test(f));
            assert.deepEqual(hits, []);
            return { dependencies: deps.length, scanned: files.length };
        }, { issues: [482, 491] });
        await evidence.check('The desktop seam: the sidecar\'s host (src/sidecar/tauriHost.ts) asks the core for dialogs, windows, clipboard and secrets as host.<op> requests (host.dialog.*, host.window.*, host.clipboard.*, host.secrets.*)', () => {
            const host = fs.readFileSync(path.join(IDE_ROOT, 'src', 'sidecar', 'tauriHost.ts'), 'utf8');
            const ops = [...new Set([...host.matchAll(/'(dialog|window|clipboard|secrets|shell)\.[a-zA-Z]+'/g)].map((m) => m[1]))];
            for (const op of ['dialog', 'window', 'clipboard', 'secrets']) { assert.ok(ops.includes(op), `host.${op}.* in tauriHost.ts: ${ops.join(', ')}`); }
            return ops;
        }, { issues: [482] });
        await evidence.check('The official Node ships with the installers: pinned 24.x, SHA-256 checked, staged as node/ (a resource rather than externalBin, documented: a .deb would put it in /usr/bin)', () => {
            const node = fs.readFileSync(path.join(IDE_ROOT, 'scripts', 'bundledNode.mjs'), 'utf8');
            assert.match(node, /NODE_VERSION = '24\.\d+\.\d+'/);
            assert.match(node, /SHASUMS_SHA256 = '[0-9a-f]{64}'/);
            assert.match(fs.readFileSync(path.join(IDE_ROOT, 'scripts', 'tauriBundle.mjs'), 'utf8'), /ensureBundledNode/);
            assert.match(fs.readFileSync(path.join(REPO_ROOT, 'docs', 'ide', 'tauri-migration.md'), 'utf8'), /It is a resource, not a Tauri `externalBin`/);
            return /NODE_VERSION = '([^']+)'/.exec(node)[1];
        }, { issues: [482] });
        if (ghAvailable()) {
            await evidence.check('CI: the installers job built on the three OS and the smoke ran on the installed IDE (bundled Node, no CODEXR_NODE)', () => {
                const { jobs } = latestWorkflowJobs('ide-tauri.yml');
                for (const os of ['windows-latest', 'ubuntu-latest', 'macos-latest']) {
                    const job = jobs.find((j) => j.name === `installers (${os})`);
                    assert.ok(job, `installers (${os})`);
                    assert.equal(job.conclusion, 'success', job.name);
                }
                return jobs.filter((j) => /^installers/.test(j.name)).map((j) => `${j.name}: ${j.conclusion}`);
            }, { issues: [482] });
        }
        const docs = ['extensions.md', 'feature-audit.md', 'keybindings.md', 'localization.md'].map((f) => [f, fs.readFileSync(path.join(REPO_ROOT, 'docs', 'ide', f), 'utf8').split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /electron/i.test(l)).map(([n]) => n)]).filter(([, lines]) => lines.length);
        evidence.note(`docs/ide pages that still name Electron (outside the gate's scope by design): ${docs.map(([f, lines]) => `${f}:${lines.join(',')}`).join('; ')}. extensions.md:61 still says the extension host is forked with Electron's own Node (ELECTRON_RUN_AS_NODE).`);
        evidence.needsHuman('docs/ide still describes Electron as the runtime in places (#491: "docs/ide updated")', `read ${docs.map(([f, lines]) => `docs/ide/${f} lines ${lines.join(', ')}`).join('; ')} and decide which are history (fine) and which describe the current IDE (extensions.md:61, the extension host on ELECTRON_RUN_AS_NODE, does)`);

        await evidence.check('Unit tests of the sidecar and the ported services pass (scm, tasks, debug, settings, trust, keybindings, worktrees, checkpoints, update check, crash guard, gate, bundle)', async () => {
            const tests = await runIdeUnitTests(['tauriSidecar', 'sidecarCrashGuard', 'scm', 'tasks', 'debug', 'settings', 'trust', 'userKeybindings', 'worktrees', 'agentWorktrees', 'checkpoints', 'updateCheck', 'legacyShellGate', 'tauriBundle']);
            assert.equal(tests.code, 0, tests.out);
            return `${tests.pass}/${tests.tests}`;
        }, { issues: [482, 486, 491] });
        await checkPluginGate(evidence, [482, 486, 491]);
    },
};
