// #489 (R11: tests and CI for the Tauri IDE), #497 (IPC calls from one page
// keep their order) and #498 (a slow OS keyring must not delay the workspace).
//
// The IDE's own smoke run is the parity probe every story of the epic leans
// on ("the existing smoke probes still pass"): it runs here against the
// release build, once normally and once with a keyring that never answers.
// The Code-XR extension is installed from its .vsix into the built IDE and
// the compat probe runs on the built extension host. In a real window, a
// burst of settings changes sent back to back must land in send order.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable, ideOnDemoLab } from './ideSession.mjs';
import {
    IDE_ROOT, checkPluginGate, codeXrVsix, ghAvailable, latestBenchCompare, latestWorkflowJobs, runCommand, runIdeUnitTests, runSmoke, smokeResult, tail,
} from '../../lib/tauriHelpers.mjs';
import { REPO_ROOT } from '../../lib/project.mjs';

export default {
    id: 'ide-tauri-probes',
    title: 'IDE on Tauri: the smoke probes, the extension from its .vsix, call order and a hung keyring',
    layer: 'ide',
    issues: [489, 497, 498],
    manual: [
        { name: 'Windows: a slow or refused Credential Manager does not delay the folder (Search, Quick Open work at once)', why: 'the hung keyring is simulated on Linux only here; CI runs the same probe on Windows and macOS', issues: [498] },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }

        // The smoke run: the probes run inside the real page (src/main/smoke.ts through src/sidecar/smokeRun.ts).
        const smoke = await runSmoke();
        const result = smokeResult(smoke.stdout);
        await evidence.check('The smoke probes pass on the release build: window, CSP, IPC, explorer, Monaco, palette, quick open, search, terminal, menu, message box', () => {
            assert.equal(smoke.code, 0, tail(smoke.stdout + smoke.stderr, 6));
            assert.ok(result?.ok, 'the result line says ok');
            assert.equal(result.shell, 'tauri');
            assert.deepEqual(result.failures, []);
            return { ms: smoke.ms, platform: result.platform, shell: result.shell, menu: result.native?.menu, verdict: tail(smoke.stdout, 1).slice(0, 400) };
        }, { issues: [489] });
        await evidence.check('The probes run from inside the renderer (no WebDriver needed, so they also run on macOS)', () => {
            const smokeScript = fs.readFileSync(path.join(IDE_ROOT, 'scripts', 'smoke.mjs'), 'utf8');
            assert.doesNotMatch(smokeScript, /tauri-driver|webdriver|playwright/i);
            assert.ok(fs.existsSync(path.join(IDE_ROOT, 'src', 'sidecar', 'smokeRun.ts')));
            assert.ok(result?.renderer || result?.terminal, 'the page answered the probes');
            return 'scripts/smoke.mjs launches the binary with --codexr-smoke and reads one CODEXR_SMOKE_RESULT line';
        }, { issues: [489] });

        const hung = await runSmoke(['--hung-keyring']);
        const hungResult = smokeResult(hung.stdout);
        await evidence.check('With a keyring that never answers, the folder is set at once: explorer, Search, Quick Open, tab session and terminal links all pass', () => {
            assert.equal(hung.code, 0, tail(hung.stdout + hung.stderr, 6));
            assert.ok(hungResult?.ok);
            assert.ok(hungResult.native?.keyring?.held >= 1, `the keyring was held (${JSON.stringify(hungResult.native?.keyring)})`);
            assert.deepEqual(hungResult.failures, []);
            return { ms: hung.ms, keyringHeld: hungResult.native.keyring.held, normalRunMs: smoke.ms };
        }, { issues: [498] });
        await evidence.check('The keyring is off the start-up path: a hung keyring costs the smoke run no more than 20 s over a normal one (D-Bus would wait 25 s)', () => {
            assert.ok(hung.ms - smoke.ms < 20000, `${hung.ms} ms vs ${smoke.ms} ms`);
            return { hungMs: hung.ms, normalMs: smoke.ms };
        }, { issues: [498] });

        // The Code-XR extension from its .vsix in the built IDE, and the compat probe on the built host.
        const vsix = codeXrVsix();
        if (vsix) {
            const e2e = await runCommand('xvfb-run', ['-a', 'dbus-run-session', '--', process.execPath, path.join(IDE_ROOT, 'scripts', 'vsixE2e.mjs'), vsix], { env: { CODEXR_NODE: process.execPath }, timeout: 280000 });
            await evidence.check('vsix-in-ide on the Tauri build: the Code-XR extension installs from its .vsix, activates and shows its tree', () => {
                assert.equal(e2e.code, 0, tail(e2e.stdout + e2e.stderr, 6));
                assert.match(e2e.stdout, /\[vsix-e2e\] OK on linux/);
                return { vsix: path.basename(vsix), tree: /\[vsix-e2e\] tree: (.{0,160})/.exec(e2e.stdout)?.[1] };
            }, { issues: [489] });
            const compat = await runCommand(process.execPath, ['--experimental-strip-types', '--no-warnings', path.join(IDE_ROOT, 'scripts', 'extensionCompat.mjs'), '--built', vsix], { cwd: IDE_ROOT, timeout: 120000 });
            await evidence.check('The compat run on the built extension host (as the sidecar runs it) activates the extension', () => {
                assert.equal(compat.code, 0, tail(compat.stdout + compat.stderr, 6));
                assert.match(compat.stdout + compat.stderr, /activated/);
                return tail(compat.stdout + compat.stderr, 2);
            }, { issues: [489] });
        } else {
            evidence.needsHuman('vsix-in-ide and compat on the Tauri build', 'no Code-XR .vsix here (set CODEXR_ACCEPTANCE_VSIX): run `node apps/ide/scripts/vsixE2e.mjs <vsix>` and `npm run compat:built --workspace=code-xr-ide -- <vsix>`', { issues: [489] });
        }

        await evidence.check('CI wiring: ide-tauri.yml runs clippy -D warnings, cargo test, both smoke runs, vsix-in-ide and compat on Windows and Ubuntu, and on macOS through macos.yml; ide-bench.yml measures the Electron baseline and Tauri', () => {
            const tauri = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ide-tauri.yml'), 'utf8');
            const bench = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ide-bench.yml'), 'utf8');
            const macos = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'macos.yml'), 'utf8');
            assert.match(tauri, /inputs\.os \|\| '\["windows-latest", "ubuntu-latest"\]'/);
            assert.match(macos, /uses: \.\/\.github\/workflows\/ide-tauri\.yml\s+with:\s+os: '\["macos-latest"\]'/);
            assert.match(tauri, /cargo clippy --release --locked --all-targets -- -D warnings/);
            assert.match(tauri, /cargo test --release --locked/);
            assert.match(tauri, /smoke\.mjs --hung-keyring/);
            assert.match(tauri, /vsixE2e\.mjs/);
            assert.match(tauri, /extensionCompat\.mjs|compat:built/);
            assert.match(bench, /BASELINE_SHA/);
            assert.match(bench, /benchCompare\.mjs/);
            return 'ide-tauri.yml + ide-bench.yml';
        }, { issues: [489, 498] });
        if (ghAvailable()) {
            await evidence.check('The last ide-tauri.yml run on `ide` is green on the three OS, every step: smoke, hung-keyring smoke, vsix-in-ide, compat, clippy, cargo test', () => {
                const { run, jobs } = latestWorkflowJobs('ide-tauri.yml');
                const wanted = [/^cargo clippy/, /^cargo test/, /^Smoke(?!,)/, /^Smoke, keyring that never answers/, /^Code-XR extension in the IDE/, /^Compatibility probe/];
                for (const os of ['windows-latest', 'ubuntu-latest', 'macos-latest']) {
                    const job = jobs.find((j) => j.name === `tauri (${os})`);
                    assert.equal(job?.conclusion, 'success', `tauri (${os})`);
                    for (const step of wanted) { assert.ok(job.steps.some((s) => step.test(s.name) && s.conclusion === 'success'), `${job.name}: ${step}`); }
                }
                return { run: run.url, sha: run.sha, at: run.createdAt };
            }, { issues: [489, 498] });
        } else {
            evidence.needsHuman('CI on the three OS', '`gh` cannot read the repository here: check the last ide-tauri.yml run on `ide` is green on Windows, Ubuntu and macOS', { issues: [489, 498] });
        }

        // #497: a real window; a burst of calls sent back to back, without waiting.
        const { ide, project: ideProject } = await ideOnDemoLab(context, { key: 'ide:tauri-probes' });
        const { userData } = ide;
        await ide.waitFor(() => document.querySelector('.workbench'), { timeout: 60000, what: 'the workbench' });
        const burst = await ide.exec(async () => {
            const sizes = Array.from({ length: 40 }, (_, i) => 10 + (i % 13) + (i === 39 ? 7 : 0));
            const calls = sizes.map((size) => window.codexr.settings.update('user', 'editor.fontSize', size));
            await Promise.all(calls);
            const after = await window.codexr.settings.get();
            return { sent: sizes, last: sizes.at(-1), stored: after.user['editor.fontSize'], effective: after.effective['editor.fontSize'] };
        });
        await evidence.check('40 settings changes sent back to back from the page: the last one sent is the one that stays (calls reached the sidecar in send order)', () => {
            const stored = burst.stored;
            assert.equal(stored, burst.last);
            assert.equal(burst.effective, burst.last);
            const file = path.join(userData, 'settings.json');
            const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
            assert.equal(onDisk['editor.fontSize'], burst.last, 'settings.json holds the last value sent');
            return { last: burst.last, stored: Number(stored), onDisk: onDisk['editor.fontSize'] };
        }, { issues: [497] });
        const saves = await ide.exec(async () => {
            // Saves of one file sent back to back (as autosave plus Ctrl+S, or Save All, may do): the last one sent must be what stays.
            const api = window.codexr.workspace;
            const rounds = [];
            for (let round = 0; round < 5; round += 1) {
                const file = `order-probe-${round}.txt`;
                await api.createEntry('', file, 'file').catch(() => {});
                const settled = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => api.writeFile(file, `save ${i}`)));
                const final = await api.readFile(file);
                rounds.push({ file, rejected: settled.filter((s) => s.status === 'rejected').length, final: final.text });
            }
            return rounds;
        });
        // Recorded, not asserted: the Rust core hands each call on in send order but runs native handlers on
        // parallel blocking threads (src-tauri/src/main.rs codexr_ipc: `drop(turn)` before `native.handle`), so they
        // may finish out of order (docs/ide/tauri-migration.md section 17 says so). The editor serialises its own saves
        // (editorGroup.ts `doc.saving`, expected mtime), so a person typing does not send overlapping saves.
        const wrongSaves = saves.filter((round) => round.final !== 'save 29' || fs.readFileSync(path.join(ideProject.root, round.file), 'utf8') !== 'save 29');
        evidence.note(`30 back-to-back saves of one file through window.codexr.workspace.writeFile (answered by the Rust core), 5 rounds: final contents ${JSON.stringify(saves.map((r) => r.final))}.`);
        if (wrongSaves.length > 0) {
            evidence.needsHuman('Decide: overlapping calls to a Rust-answered channel may finish out of order', `In ${wrongSaves.length} of 5 rounds an earlier save of the same file ended on disk (${wrongSaves.map((r) => r.final).join(', ')} instead of "save 29"). Calls reach the core in send order (the criterion), but native handlers run in parallel. The editor never sends overlapping saves, so this is reachable only by code that does not wait; decide whether #497's "a late answer never undoes a newer change" must cover Rust-answered channels too.`, { issues: [497] });
        }
        await evidence.check('Unit tests show two calls sent back to back are delivered in order (bridge stamps page + sequence; core queue per webview)', async () => {
            const tests = await runIdeUnitTests(['ipcCalls', 'orderedInput']);
            assert.equal(tests.code, 0, tests.out);
            const callOrder = fs.readFileSync(path.join(IDE_ROOT, 'src-tauri', 'src', 'call_order.rs'), 'utf8');
            const rustTests = [...callOrder.matchAll(/#\[(?:tokio::)?test[^\]]*\]\s*(?:async )?fn (\w+)/g)].map((m) => m[1]);
            assert.ok(rustTests.length >= 5, 'call_order.rs has its tests');
            assert.ok(rustTests.some((name) => /webview|page|other|independ|parallel/i.test(name)), `a test for different webviews not serialised: ${rustTests.join(', ')}`);
            return { unit: `${tests.pass}/${tests.tests}`, rust: rustTests };
        }, { issues: [497] });
        if (ghAvailable()) {
            await evidence.check('ide-bench.yml measures both shells: its last run has an Electron-vs-Tauri table on Windows, Linux and macOS', () => {
                const bench = latestBenchCompare();
                for (const os of ['Windows', 'Linux', 'macOS']) {
                    const row = bench.tables[os]?.['Spawn to usable (ms)'];
                    assert.ok(row && row.electron > 0 && row.tauri > 0, `${os}: ${JSON.stringify(row)}`);
                }
                return { run: bench.run.url, spawnToUsable: Object.fromEntries(Object.entries(bench.tables).map(([os, t]) => [os, t['Spawn to usable (ms)']])) };
            }, { issues: [489] });
        }
        await checkPluginGate(evidence, [489, 497, 498]);
    },
};
