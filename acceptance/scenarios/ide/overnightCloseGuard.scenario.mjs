// #534 (O31): the UI never freezes waiting on the sidecar and windows always
// close. A real IDE window whose sidecar is frozen (SIGSTOP: it neither reads
// its input nor answers): the core's writes pile up behind its writer thread
// while the page stays responsive, a close with the window's own button asks
// (and waits), a double click is one request, and a second close a little
// later closes the window anyway. Plus the unsaved-editors prompt on a live
// sidecar, and the core's and the sidecar's tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ideLayerUnavailable } from './ideSession.mjs';
import {
    assertUnitTests, cargoTestResults, coreProcess, dialogWindows, ideWindowId, isAlive, keyOnWindow, launchIsolated, raiseWindow,
    repoFile, requestWindowClose, rustTestsIn, sidecarProcess, sleep, waitAnalysisReady,
} from '../../lib/overnightHelpers.mjs';

const SETTINGS = { 'workbench.startupAnimation': false };

/** Round trip of a trivial script and the page's animation frames over `ms`: is the window's page alive? */
async function responsiveness(ide, ms = 1000) {
    const started = Date.now();
    await ide.exec(() => 1);
    const roundTrip = Date.now() - started;
    const frames = await ide.exec((duration) => new Promise((resolve) => {
        let count = 0;
        const end = performance.now() + duration;
        const tick = () => { count += 1; if (performance.now() < end) { requestAnimationFrame(tick); } else { resolve(count); } };
        requestAnimationFrame(tick);
    }), ms);
    return { roundTripMs: roundTrip, framesPerSecond: Math.round(frames * 1000 / ms) };
}

export default {
    id: 'ide-overnight-close-guard',
    title: 'IDE: a frozen sidecar does not freeze the window, and a second close closes it anyway',
    layer: 'ide',
    issues: [534],
    manual: [
        { name: 'The close prompt failing (on the window, then as a standalone dialog) keeps the window open and asks again', why: 'a failing native dialog cannot be provoked from outside the product; askToClose is covered by closePrompt.test.ts' },
        { name: 'A second click on the close button of a hung window on Windows and macOS', why: 'the run covers Linux (X11 WM_DELETE_WINDOW) only' },
        { name: 'An agent producing a lot of output while the IDE stays smooth, on a real desktop', why: 'the run freezes the sidecar to fill its input pipe, which is the worst case of the same path' },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }

        // ---- A: the sidecar frozen.
        const a = await launchIsolated({ settings: SETTINGS });
        let frozen = null;
        try {
            const { ide } = a;
            await waitAnalysisReady(ide);
            await sleep(2000);
            const sidecar = sidecarProcess(ide);
            const core = coreProcess(ide);
            assert.ok(sidecar && core, 'no sidecar / core process');
            const before = await responsiveness(ide);
            process.kill(sidecar.pid, 'SIGSTOP');
            frozen = sidecar.pid;
            // ~1.2 MB of requests the frozen sidecar never reads (its stdin pipe holds 64 KiB): read-only lookups of
            // chats that do not exist (agentSessions goes to the sidecar; workspace and terminal channels are the core's own).
            const queued = await ide.exec(() => {
                window.__acceptancePending = 0;
                const long = `missing-${'x'.repeat(4000)}`;
                for (let i = 0; i < 300; i += 1) {
                    window.__acceptancePending += 1;
                    window.codexr.agentSessions.get(`${long}-${i}`).catch(() => undefined).finally(() => { window.__acceptancePending -= 1; });
                }
                return window.__acceptancePending;
            });
            await sleep(1500);
            await evidence.check('With the sidecar frozen and ~1.2 MB of requests to it queued, the window\'s page still answers at once and keeps drawing frames', async () => {
                const during = await responsiveness(ide);
                assert.ok(during.roundTripMs < 1000, `round trip ${during.roundTripMs} ms`);
                assert.ok(during.framesPerSecond >= 20, `${during.framesPerSecond} frames/s`);
                const stillWaiting = await ide.exec(() => window.__acceptancePending);
                assert.ok(stillWaiting > 0, 'the requests were answered: the sidecar was not frozen');
                return { queued, stillWaiting, before, during };
            });
            await evidence.check('The window\'s own UI still reacts while the sidecar is frozen (a click opens the Explorer view)', async () => {
                await ide.exec(() => { [...document.querySelectorAll('.activity-bar button')].find((b) => /explorer/i.test(`${b.title} ${b.getAttribute('aria-label')}`))?.click(); return true; });
                await ide.waitFor(() => Boolean(document.querySelector('[role="tree"], [data-testid="explorer"]')?.offsetParent), { timeout: 3000, what: 'the Explorer view' });
                return true;
            });
            await evidence.shot(ide.page(), 'frozen-sidecar', 'The sidecar frozen (SIGSTOP) with requests queued: the window still draws and reacts');

            // Close as a person does (the window manager's close: WM_DELETE_WINDOW).
            const windowId = ideWindowId(ide);
            const t0 = Date.now();
            requestWindowClose(ide, windowId);
            await sleep(300);
            requestWindowClose(ide, windowId);
            await sleep(1500);
            await evidence.check('First close (and a double click 0.3 s later) with the sidecar frozen: the window waits for its answer and stays open', () => {
                assert.ok(ideWindowId(ide), 'the window closed on the first request');
                assert.ok(isAlive(core.pid), 'the core exited');
                return { secondsSinceFirstClose: (Date.now() - t0) / 1000 };
            });
            await evidence.shot(ide.screenTarget(), 'after-first-close', 'After the first close (and a double click): the window waits, still open');
            requestWindowClose(ide, windowId);
            const t2 = Date.now();
            await evidence.check('A second close about 2 s after the first, still unanswered, closes the window and the IDE exits', async () => {
                const end = Date.now() + 8000;
                while (Date.now() < end && (ideWindowId(ide) || isAlive(core.pid))) { await sleep(100); }
                assert.equal(ideWindowId(ide), null, 'the window is still there');
                assert.ok(!isAlive(core.pid), 'the core is still running');
                return { closedAfterMs: Date.now() - t2, secondsAfterFirst: (t2 - t0) / 1000 };
            });
            const log = ide.log.join('');
            await evidence.check('The core says why it closed without the sidecar (its log line)', () => {
                assert.match(log, /The sidecar did not answer the close request of main: closing it anyway\./);
                return log.match(/\[codexr-ide\] The sidecar did not answer[^\n]*/)[0];
            });
            await sleep(1000);
            evidence.note(`After the forced close the frozen sidecar (pid ${sidecar.pid}) is ${isAlive(sidecar.pid) ? 'still alive (stopped)' : 'gone'}`);
        } finally {
            if (frozen && isAlive(frozen)) { try { process.kill(frozen, 'SIGKILL'); } catch { /* gone */ } }
            await a.ide.close();
        }

        // ---- B: a live sidecar and an unsaved editor: the close prompt asks, Escape keeps the window.
        const b = await launchIsolated({ settings: { ...SETTINGS, 'files.autoSave': 'off' } });
        try {
            const { ide, project } = b;
            await waitAnalysisReady(ide);
            await ide.trustFolder().catch(() => undefined);
            await ide.exec(() => { [...document.querySelectorAll('.activity-bar button')].find((x) => /explorer/i.test(`${x.title} ${x.getAttribute('aria-label')}`))?.click(); return true; });
            await ide.waitFor(() => Boolean(document.querySelector('[role="treeitem"][data-path="README.md"]')), { timeout: 15000, what: 'README.md in the Explorer' });
            await ide.exec(() => document.querySelector('[role="treeitem"][data-path="README.md"]').click());
            await ide.waitFor(() => { const area = document.querySelector('.monaco-editor textarea'); area?.focus(); return document.activeElement === area; }, { timeout: 15000, what: 'the editor focus' });
            await sleep(800);
            const original = fs.readFileSync(project.abs('README.md'), 'utf8');
            await ide.exec(() => document.execCommand('insertText', false, 'UNSAVED\n'));
            await sleep(500);
            // Auto Save is off for this window (settings.json), so the edit stays unsaved.
            const dirty = await ide.exec(() => Boolean(document.querySelector('[data-testid="editor-tabs"] .editor-tab.is-dirty')));
            if (!dirty) {
                evidence.note('The editor tab was not marked unsaved after the edit: B could not exercise the prompt.');
                evidence.needsHuman('Closing a window with an unsaved editor shows Save All / Don\'t Save / Cancel', 'turn Auto Save off, edit a file, close the window: the prompt appears; Cancel keeps the window open with the edit');
            } else {
                await sleep(1000);
                await evidence.shot(ide.page(), 'unsaved-before-close', 'README.md edited, not saved (Auto Save off): the tab is marked unsaved, about to close the window');
                requestWindowClose(ide);
                let dialog;
                const asked = Date.now();
                for (let i = 0; i < 40 && !(dialog = dialogWindows(ide)[0]) && ideWindowId(ide); i += 1) { await sleep(250); }
                const outcome = { prompt: Boolean(dialog), windowOpen: Boolean(ideWindowId(ide)), afterMs: Date.now() - asked, fileKeptEdit: fs.readFileSync(project.abs('README.md'), 'utf8') !== original };
                await evidence.check('With a live sidecar and an unsaved editor, closing the window asks first (native dialog)', () => {
                    assert.ok(dialog, `no prompt: ${outcome.windowOpen ? 'the window stayed open without asking' : `the window closed after ${outcome.afterMs} ms and the edit was ${outcome.fileKeptEdit ? 'saved' : 'lost'}`}`);
                    return dialog;
                });
                evidence.note(`Unsaved close: ${JSON.stringify(outcome)}`);
                if (dialog) {
                    raiseWindow(ide, dialog.id);
                    await sleep(400);
                    await evidence.shot(ide.screenTarget(), 'unsaved-prompt', 'Closing with an unsaved editor: the prompt');
                    keyOnWindow(ide, dialog.id, 'Escape');
                    await sleep(1500);
                    await evidence.check('Escape (Cancel) keeps the window open and the edit unsaved', () => {
                        assert.ok(ideWindowId(ide), 'the window closed');
                        assert.equal(fs.readFileSync(project.abs('README.md'), 'utf8'), original);
                        return true;
                    });
                }
            }
        } finally {
            await b.ide.close();
        }

        // ---- The tests.
        await evidence.check('Unit tests: askToClose falls back to a standalone dialog, then keeps the window (closePrompt.test.ts)', () => assertUnitTests(['closePrompt']));
        const results = cargoTestResults();
        const names = [...rustTestsIn('close_guard.rs').map((name) => `close_guard.rs: ${name}`),
            ...rustTestsIn('sidecar.rs').filter((name) => /notify|order|gone/.test(name)).map((name) => `sidecar.rs: ${name}`)];
        if (!results) {
            evidence.needsHuman('cargo tests', `run \`cargo test --release\` in apps/ide/src-tauri: ${names.join('; ')}`);
        } else {
            await evidence.check(`The core's cargo tests: close guard and the sidecar's writer thread (${names.length})`, () => {
                const missing = names.filter((entry) => !results.passed.has(entry.split(': ')[1]));
                assert.deepEqual(missing, [], `not passing in ${results.file}`);
                return names;
            });
        }
        await evidence.check('sidecar.rs writes stdin through one writer thread fed by a channel', () => {
            const source = repoFile('apps/ide/src-tauri/src/sidecar.rs');
            assert.match(source, /fn spawn_writer\(mut stdin: impl Write \+ Send \+ 'static\) -> mpsc::Sender<Vec<u8>>/);
            assert.match(source, /sender\.send\(line\.into_bytes\(\)\)/);
            return true;
        });
    },
};
