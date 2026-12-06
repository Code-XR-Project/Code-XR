// The overnight IDE robustness work (epic #502, 5-dic-2026), checked in the
// real window: an error nobody catches in the sidecar no longer closes the
// IDE (#503), a malformed or externally edited settings.json is never
// overwritten (#504), closing the IDE stops every service and child process
// (#505), the sidecar keeps a log file and a dying sidecar shows a dialog that
// names it (#506), and editor saves replace the file atomically without
// breaking symlinks or hard links (#507).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import {
    CRASH_HOOK, assertUnitTests, cargoTestResults, coreProcess, descendantsOf, isAlive, launchIsolated, requestWindowClose,
    rustTestsIn, sidecarProcess, skipLaunchAnimation, sleep, waitAnalysisReady, windowNames, xkey,
} from '../../lib/overnightHelpers.mjs';

const visibleNotifications = () => [...document.querySelectorAll('[data-testid="notification"]')].filter((n) => n.offsetParent).map((n) => n.innerText.trim());

/** cargo tests of the core: pass when the log of a `cargo test` run has them all ok, needs-human without a log. */
async function cargoChecks(evidence, label, entries, issues) {
    const results = cargoTestResults();
    const names = entries.flatMap(([file, filter]) => rustTestsIn(file).filter((name) => !filter || filter.test(name)).map((name) => `${file}: ${name}`));
    if (!results) {
        evidence.needsHuman(`${label} (cargo tests)`, `run \`cargo test --release\` in apps/ide/src-tauri and check these pass: ${names.join('; ')} (or set CODEXR_ACCEPTANCE_CARGO_LOG to its output)`, { issues });
        return;
    }
    await evidence.check(`${label}: the core's cargo tests pass (${names.length})`, () => {
        assert.ok(names.length > 0, 'no test found');
        const missing = names.filter((entry) => !results.passed.has(entry.split(': ')[1]));
        assert.deepEqual(missing, [], `not passing in ${results.file}`);
        return names;
    }, { issues });
}

export default {
    id: 'ide-overnight-robustness',
    title: 'IDE: sidecar errors, settings.json, shutdown, the log file and crash-safe saves',
    layer: 'ide',
    issues: [503, 504, 505, 506, 507],
    manual: [
        { name: 'File > Open Recent / Clear Recently Opened failures are reported', why: 'the native menu cannot be driven here; the catch is code-reviewed (menu.ts) only', issues: [503] },
        { name: 'The fatal dialog on Windows and macOS', why: 'the run covers Linux (GTK) only', issues: [506] },
        { name: 'Atomic saves and folder switches on Windows (NTFS, rename over an open file)', why: 'the run covers Linux only', issues: [507] },
        { name: 'Shutdown on Windows and macOS', why: 'the run covers Linux only', issues: [505] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }

        // ---- Window A: the main checks, then a graceful close (#505).
        const a = await launchIsolated({ env: { NODE_OPTIONS: `--require ${CRASH_HOOK}` } });
        const { ide, project, logDir } = a;
        try {
            await waitAnalysisReady(ide);
            await skipLaunchAnimation(ide);
            // The first notifications (trust prompt, port note) cover the views; close them.
            await ide.exec(() => document.querySelectorAll('[data-testid="notification"] button[aria-label*="lose" i], [data-testid="notification"] .notification-close').forEach((b) => b.click()));

            // #504: a settings.json that does not parse is never written over.
            const settingsFile = path.join(ide.userData, 'settings.json');
            const malformed = '{\n  "editor.fontSize": 15,\n  "editor.wordWrap": "on"\n  "terminal.integrated.fontSize": 13\n}\n';
            fs.writeFileSync(settingsFile, malformed);
            xkey(ide, 'ctrl+comma');
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="settings-view"]')?.offsetParent), { timeout: 10000, what: 'the Settings view (Ctrl+,)' });
            const minimap = () => ide.exec((checked) => {
                const box = document.querySelector('[data-testid="settings-row"][data-key="editor.minimap.enabled"] input[type=checkbox]');
                box.scrollIntoView({ block: 'center' });
                box.checked = checked;
                box.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            }, false);
            await minimap();
            await evidence.check('Changing a setting while settings.json has a syntax error is refused with a clear message', async () => {
                const shown = await ide.waitFor(() => [...document.querySelectorAll('[data-testid="notification"]')].filter((n) => n.offsetParent).map((n) => n.innerText).find((text) => /Could not change/.test(text)), { timeout: 10000, what: 'the error notification' });
                assert.match(shown, /settings\.json/);
                assert.match(shown, /not changed/i);
                return shown.trim();
            }, { issues: [504] });
            await evidence.check('The malformed settings.json is left byte for byte as it was', () => {
                assert.equal(fs.readFileSync(settingsFile, 'utf8'), malformed);
            }, { issues: [504] });
            await evidence.shot(ide.page(), 'settings-refused', 'Settings: unticking Minimap while settings.json has a missing comma; the IDE refuses and says why, the file is untouched', { issues: [504] });

            // The person fixes the file by hand, outside the IDE, then changes a setting in the UI.
            fs.writeFileSync(settingsFile, JSON.stringify({ 'editor.fontSize': 17, 'acceptance.outsideEdit': 'kept' }, null, 2));
            await minimap();
            await evidence.check('A change made in the UI after an outside edit keeps that edit (the file is re-read before writing)', async () => {
                let written;
                for (let i = 0; i < 40; i += 1) {
                    written = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
                    if (written['editor.minimap.enabled'] === false) { break; }
                    await sleep(250);
                }
                assert.equal(written['editor.minimap.enabled'], false, 'the new value is written');
                assert.equal(written['editor.fontSize'], 17, 'the outside edit is kept');
                assert.equal(written['acceptance.outsideEdit'], 'kept', 'an unknown key from the outside edit is kept');
                return written;
            }, { issues: [504] });
            await evidence.check('Unit test with a malformed settings.json passes', () => assertUnitTests(['settings']), { issues: [504] });

            // #503: an unhandled rejection and an uncaught exception in the sidecar.
            const sidecar = sidecarProcess(ide);
            await evidence.check('The window has its Node sidecar', () => { assert.ok(sidecar, 'no sidecar process'); return sidecar; }, { issues: [503, 506] });
            if (sidecar) {
                process.kill(sidecar.pid, 'SIGUSR2');
                await sleep(2500);
                await evidence.check('After an unhandled rejection and an uncaught exception in the sidecar, the same sidecar is still running', () => {
                    assert.ok(isAlive(sidecar.pid), `sidecar ${sidecar.pid} is gone`);
                    assert.equal(sidecarProcess(ide)?.pid, sidecar.pid);
                }, { issues: [503] });
                await evidence.check('The IDE still answers (settings read through the sidecar) and the window is open', async () => {
                    const report = await ide.exec(() => window.codexr.settings.get());
                    assert.ok(report && typeof report === 'object');
                    assert.ok(windowNames(ide).length > 0);
                }, { issues: [503] });
                await evidence.check('Both errors are reported in the Output panel (Code-XR IDE channel)', async () => {
                    const lines = (await ide.exec(() => window.codexr.output.lines('ide'))).join('\n');
                    assert.match(lines, /A background task failed and nothing handled it; the IDE keeps running\./);
                    assert.match(lines, /acceptance: a background task failed \(unhandled rejection\)/);
                    assert.match(lines, /An unexpected error was not caught; the IDE keeps running\./);
                    assert.match(lines, /acceptance: a timer threw \(uncaught exception\)/);
                }, { issues: [503] });
                // The status bar's problems item opens the panel; then its Output tab.
                await ide.exec(() => document.querySelector('[data-testid="problems-status"]').click());
                await ide.waitFor(() => Boolean(document.querySelector('[data-testid="panel-tab-output"]')?.offsetParent), { timeout: 10000, what: 'the panel' });
                await ide.exec(() => document.querySelector('[data-testid="panel-tab-output"]').click());
                await ide.waitFor(() => Boolean(document.querySelector('[data-testid="output-lines"]')?.offsetParent), { timeout: 10000, what: 'the Output panel' });
                await ide.exec(() => {
                    document.querySelectorAll('.notification-close').forEach((button) => button.click());
                    document.querySelector('[data-testid="terminal-maximize"]')?.click();
                });
                await sleep(800);
                await ide.exec(() => {
                    const lines = document.querySelector('[data-testid="output-lines"]');
                    const first = [...lines.querySelectorAll('.output-line')].find((n) => /nothing handled it/.test(n.textContent || ''));
                    if (first) { lines.scrollTop = first.offsetTop - lines.offsetTop - 40; }
                });
                await sleep(300);
                await evidence.shot(ide.page(), 'output-errors', 'The Output panel after the sidecar hit an unhandled rejection and an uncaught exception: both logged, the IDE still open', { issues: [503] });
            }
            await evidence.check('Crash guard unit tests (async notification path, the handler) pass', () => assertUnitTests(['sidecarCrashGuard']), { issues: [503] });

            // #506: the rotating log file in the platform log folder.
            await evidence.check('The sidecar writes its log to <platform log folder>/sidecar.log, errors included', () => {
                const file = path.join(logDir, 'sidecar.log');
                assert.ok(fs.existsSync(file), `${file} is missing`);
                const text = fs.readFileSync(file, 'utf8');
                assert.match(text, /XR Directory Analysis completed/);
                assert.match(text, /ERROR \[ide\] A background task failed/);
                return { file, bytes: text.length };
            }, { issues: [506] });
            await evidence.check('Log rotation and the exit decision tests pass', () => assertUnitTests(['logFile']), { issues: [506] });

            // #507: saves from the editor.
            const readme = project.abs('README.md');
            await ide.exec(() => document.querySelector('[data-testid="terminal-close-panel"]')?.click());
            const before = fs.statSync(readme).ino;
            const saveThrough = async (rel, text) => {
                const name = rel.split('/').pop();
                xkey(ide, 'ctrl+p');
                await ide.waitFor(() => document.activeElement?.classList.contains('quick-input-field'), { timeout: 10000, what: 'Quick Open (Ctrl+P)' });
                await ide.type('.quick-input-field', name.replace(/\.[^.]+$/, ''));
                await sleep(1200);
                await ide.type('.quick-input-field', '\uE007');
                await ide.waitFor((wanted) => document.querySelector('[data-testid="editor-tabs"] .editor-tab[aria-selected="true"]')?.dataset.path === wanted, { timeout: 15000, what: `the ${rel} tab`, args: [rel] })
                    .catch(async (error) => {
                        await ide.screenshot(path.join(evidence.dir, `debug-open-${name}.png`));
                        evidence.note(`active tab: ${await ide.exec(() => document.querySelector('[data-testid="editor-tabs"]')?.outerHTML.slice(0, 400))}; focus: ${await ide.exec(() => document.activeElement?.outerHTML.slice(0, 200))}`);
                        throw error;
                    });
                await sleep(1200);
                await ide.type('textarea.inputarea', `\uE011${text}\uE007`);
                await sleep(400);
                xkey(ide, 'ctrl+s');
                await sleep(1500);
            };
            await saveThrough('README.md', 'Saved atomically');
            await evidence.check('Ctrl+S writes the new text and replaces the file (new inode: temp file + rename)', () => {
                const text = fs.readFileSync(readme, 'utf8');
                assert.ok(text.startsWith('Saved atomically\n'), text.slice(0, 80));
                assert.notEqual(fs.statSync(readme).ino, before, 'same inode: written in place');
                assert.deepEqual(fs.readdirSync(project.root).filter((name) => /\.tmp|codexr-save/i.test(name)), [], 'no temp file left behind');
            }, { issues: [507] });
            await evidence.shot(ide.page(), 'saved-readme', 'README.md edited and saved with Ctrl+S', { issues: [507] });
            fs.symlinkSync('README.md', project.abs('README-link.md'));
            fs.linkSync(project.abs('tools/run_tests.py'), project.abs('tools/run_tests_hardlink.py'));
            await sleep(1500);
            await saveThrough('README-link.md', 'Through the link');
            await evidence.check('Saving through a symlink keeps the symlink and updates its target', () => {
                assert.ok(fs.lstatSync(project.abs('README-link.md')).isSymbolicLink(), 'the link was replaced by a file');
                assert.ok(fs.readFileSync(readme, 'utf8').startsWith('Through the link\n'));
            }, { issues: [507] });
            await saveThrough('tools/run_tests_hardlink.py', '# through the hard link');
            await evidence.check('Saving a hard-linked file keeps the link (both names see the change)', () => {
                const other = fs.readFileSync(project.abs('tools/run_tests.py'), 'utf8');
                assert.ok(other.startsWith('# through the hard link\n'), other.slice(0, 60));
                assert.equal(fs.statSync(project.abs('tools/run_tests.py')).nlink, 2);
            }, { issues: [507] });
            await evidence.check('Atomic write unit tests pass', () => assertUnitTests(['atomicWrite']), { issues: [507] });

            // #505: closing the window (the title bar's X) stops every service before the process ends.
            const core = coreProcess(ide);
            const children = core ? descendantsOf(core.pid) : [];
            evidence.note(`Processes under the IDE core before closing: ${children.map((proc) => proc.cmd.split(' ').slice(0, 2).join(' ')).join(' | ')}`);
            await evidence.check('Closing the IDE ends it and every process it started, within the 2.5 s grace and a margin', async () => {
                assert.ok(core, 'no core process');
                const started = Date.now();
                requestWindowClose(ide);
                const all = [core, ...children];
                while (Date.now() - started < 15000 && all.some((proc) => isAlive(proc.pid))) { await sleep(200); }
                const left = all.filter((proc) => isAlive(proc.pid));
                assert.deepEqual(left.map((proc) => proc.cmd), [], 'still running');
                const ms = Date.now() - started;
                assert.ok(ms < 8000, `took ${ms} ms`);
                return { ms, stopped: all.length };
            }, { issues: [505] });
            await evidence.check('The log shows no service that failed to stop or ran past the grace period', () => {
                const text = fs.readFileSync(path.join(logDir, 'sidecar.log'), 'utf8');
                assert.doesNotMatch(text, /did not stop within|Stopping the .* failed/);
            }, { issues: [505] });
            await evidence.check('Shutdown unit test (slow fake service, the cap) passes', () => assertUnitTests(['shutdown']), { issues: [505] });
        } finally {
            await ide.close();
        }

        // ---- Window B: the sidecar dies while the IDE runs (#506).
        const b = await launchIsolated();
        try {
            await b.ide.waitFor(() => Boolean(document.querySelector('[data-testid="side-bar"]')), { timeout: 60000, what: 'the workbench' });
            await sleep(3000);
            const sidecar = sidecarProcess(b.ide);
            const core = coreProcess(b.ide);
            process.kill(sidecar.pid, 'SIGKILL');
            const dialog = await evidence.check('When the Node process dies, a "Code-XR" error dialog opens', async () => {
                for (let i = 0; i < 40; i += 1) {
                    if (windowNames(b.ide).includes('Code-XR')) { return windowNames(b.ide); }
                    await sleep(250);
                }
                throw new Error(`no dialog; windows: ${windowNames(b.ide).join(', ')}`);
            }, { issues: [506] });
            await sleep(800);
            await evidence.shot(b.ide.screenTarget(), 'fatal-dialog', 'The sidecar was killed: the dialog says the Node process stopped and names the log file to attach to a report', { issues: [506] });
            await evidence.check('The log file records how the sidecar ended', () => {
                const text = fs.readFileSync(path.join(b.logDir, 'sidecar.log'), 'utf8');
                assert.match(text, /signal: 9|SIGKILL|exit status/);
            }, { issues: [506] });
            if (dialog) {
                xkey(b.ide, 'Return');
                await evidence.check('After OK the IDE closes', async () => {
                    for (let i = 0; i < 40 && isAlive(core.pid); i += 1) { await sleep(250); }
                    assert.ok(!isAlive(core.pid));
                }, { issues: [506] });
            }
        } finally {
            await b.ide.close();
        }

        await cargoChecks(evidence, 'Fatal dialog decision and log tail', [['sidecar.rs', /exit|log|nobody/]], [506]);
        await cargoChecks(evidence, 'Atomic saves, recent list, folder switch, terminal start', [
            ['atomic_file.rs', /^(?!.*windows)/], ['recent.rs'], ['native.rs', /folder/], ['terminal.rs', /limit|cannot_be_opened|caps/],
        ], [507]);
    },
};
