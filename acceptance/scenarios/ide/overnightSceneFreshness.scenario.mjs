// #512 (O10): the scene header says whether the live scene is up to date
// ('Updating…', 'Updated 12 s ago', 'Paused: dependency graph shown', 'Not
// following changes' with a Follow changes button), and a scene that fails or
// takes too long to load leaves a placeholder with Reload and Run again.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ideLayerUnavailable } from './ideSession.mjs';
import { assertUnitTests, clickInWindow, focusWorkbench, dialogWindows, launchIsolated, raiseWindow, sidecarProcess, skipLaunchAnimation, sleep, waitAnalysisReady } from '../../lib/overnightHelpers.mjs';

const chip = () => {
    const status = document.querySelector('[data-testid="scene-status"]');
    const follow = document.querySelector('[data-testid="scene-follow"]');
    const placeholder = document.querySelector('[data-testid="scene-placeholder"]');
    return {
        text: status && !status.hidden ? status.textContent : null,
        state: status && !status.hidden ? status.dataset.state ?? null : null,
        follow: Boolean(follow && !follow.hidden && follow.offsetParent),
        files: document.querySelector('[data-testid="scene-files"]')?.textContent ?? '',
        placeholder: placeholder && !placeholder.hidden ? placeholder.querySelector('.scene-placeholder-text')?.textContent ?? '' : null,
        reload: Boolean(document.querySelector('[data-testid="scene-reload"]')?.offsetParent),
        rerun: Boolean(document.querySelector('[data-testid="scene-rerun"]')?.offsetParent),
        url: document.querySelector('[data-testid="scene-local-address"]')?.textContent ?? '',
    };
};

export default {
    id: 'ide-overnight-scene-freshness',
    title: 'IDE: the scene header says how fresh the live scene is; a scene that does not load offers Reload and Run again',
    layer: 'ide',
    issues: [512, 576, 578],
    manual: [
        { name: 'The chip and the placeholder in the Tauri scene view on Windows (WebView2) and macOS (WKWebView)', why: 'the run covers Linux WebKitGTK only' },
        { name: 'Turning "follow changes" off from the UI', why: 'the IDE window has no control for it (it is the core\'s auto-analysis setting); the run turns it off through the IDE API and uses the real Follow changes button to turn it back on' },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project } = await launchIsolated();
        let stopped = null;
        try {
            await waitAnalysisReady(ide);
            await skipLaunchAnimation(ide);
            await ide.exec(() => document.querySelectorAll('.notification-close').forEach((button) => button.click()));
            const read = () => ide.exec(chip);

            await evidence.check('Once the scene is shown, the chip says how fresh it is ("Updated … ago") before anything changes', async () => {
                const end = Date.now() + 15000;
                let last;
                await sleep(0);
                while (Date.now() < end) {
                    last = await read();
                    if (last.state === 'updated') { return last; }
                    await sleep(500);
                }
                throw new Error(`no chip 15 s after the scene was shown: ${JSON.stringify(last)}`);
            }, { issues: [512, 576] });
            await evidence.shot(ide.page(), 'chip-after-open', 'The scene header right after the scene opened');

            // A file changes on disk: "Updating…", then "Updated 0 s ago" with the new file count.
            const filesBefore = (await read()).files;
            fs.writeFileSync(project.abs('backend/added_module.py'), 'def added(value):\n    if value:\n        return 1\n    return 0\n');
            const seen = [];
            await evidence.check('A change on disk shows "Updating…" and then "Updated 0 s ago"', async () => {
                const end = Date.now() + 30000;
                while (Date.now() < end) {
                    const now = await read();
                    if (now.text && seen.at(-1) !== now.text) { seen.push(now.text); }
                    if (seen.includes('Updating…') && now.state === 'updated') { return seen; }
                    await sleep(120);
                }
                throw new Error(`states seen: ${JSON.stringify(seen)}`);
            });
            await evidence.check('The header\'s file count follows the refresh (one more file)', async () => {
                const files = await ide.waitFor((before) => { const text = document.querySelector('[data-testid="scene-files"]')?.textContent; return text && text !== before ? text : null; }, { timeout: 15000, what: 'a new file count', args: [filesBefore] });
                assert.equal(Number.parseInt(files, 10), Number.parseInt(filesBefore, 10) + 1, `${filesBefore} -> ${files}`);
                return `${filesBefore} -> ${files}`;
            });
            const aged = await evidence.check('With nothing changing, the elapsed time moves on ("Updated N s ago" grows)', async () => {
                // The label ticks on a timer; a refresh in between starts it again at 0: watch up to 45 s for N >= 10.
                const seconds = (text) => Number(/^Updated (\d+) s ago$/.exec(text ?? '')?.[1] ?? NaN);
                const seen = [];
                const end = Date.now() + 45000;
                while (Date.now() < end) {
                    const text = (await read()).text;
                    if (seen.at(-1)?.text !== text) { seen.push({ at: Math.round((45000 - (end - Date.now())) / 1000), text }); }
                    if (seconds(text) >= 10) { return { text, seen }; }
                    await sleep(1000);
                }
                throw new Error(`labels seen (s since start: label): ${JSON.stringify(seen)}`);
            });
            await evidence.shot(ide.page(), 'chip-updated', `The chip ${aged ? `"${aged.text}"` : ''} after the refresh, with the new file count`);

            // Another analysis shown in the scene: the classic view's refresh is paused.
            await ide.exec(() => window.codexr.codexr.switchSceneMode('dependency-graph'));
            await evidence.check('Switching the scene to the dependency graph shows "Paused: dependency graph shown"', () =>
                ide.waitFor(() => document.querySelector('[data-testid="scene-status"]')?.textContent === 'Paused: dependency graph shown', { timeout: 30000, what: 'the paused chip' }).then(() => true));
            await evidence.shot(ide.page(), 'chip-paused', 'Dependency graph shown: the chip says the classic view is paused');
            await ide.exec(() => window.codexr.codexr.switchSceneMode('single'));
            await evidence.check('Back to the classic analysis, the chip says "Updated …" again', () =>
                ide.waitFor(() => document.querySelector('[data-testid="scene-status"]')?.dataset.state === 'updated', { timeout: 30000, what: 'the updated chip' }).then(() => true));

            // Not following changes, and the Follow changes button.
            await ide.exec(() => window.codexr.analysis.setFollowsChanges(false));
            await evidence.check('When the scene does not follow changes, the chip says so and offers "Follow changes"', async () => {
                const now = await ide.waitFor(() => document.querySelector('[data-testid="scene-status"]')?.dataset.state === 'not-following', { timeout: 10000, what: 'the not-following chip' }).then(read);
                assert.equal(now.text, 'Not following changes');
                assert.ok(now.follow, 'no Follow changes button');
                return now;
            });
            await evidence.shot(ide.page(), 'chip-not-following', '"Not following changes" with its Follow changes button');
            await ide.exec(() => document.querySelector('[data-testid="scene-follow"]').click());
            await evidence.check('Pressing "Follow changes" makes the scene follow again (chip back to "Updated …", button gone)', async () => {
                const now = await ide.waitFor(() => document.querySelector('[data-testid="scene-status"]')?.dataset.state === 'updated', { timeout: 10000, what: 'the updated chip' }).then(read);
                assert.ok(!now.follow);
                assert.equal(await ide.exec(() => window.codexr.analysis.setFollowsChanges !== undefined), true);
                return now;
            });

            // A scene that never reports its load: the placeholder's timeout, then Reload / Run again.
            const sidecar = sidecarProcess(ide);
            const stallNewScene = async () => {
                await ide.exec(() => {
                    if (window.__acceptanceOpened === undefined) {
                        window.__acceptanceOpened = 0;
                        window.codexr.analysis.onDidOpenScene(() => { window.__acceptanceOpened += 1; });
                    }
                    window.__acceptanceBefore = window.__acceptanceOpened;
                    document.querySelector('[data-testid="scene-header"] button[aria-label="Close the scene"]').click();
                    return true;
                });
                // The person closes the scene and opens it again with "Analyse this project", its server
                // still up (#576: that used to open the core's "Analysis already complete" dialog instead).
                await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-dock-analyse"]')?.offsetParent), { timeout: 20000, what: '"Analyse this project"' });
                await sleep(1500);
                await ide.exec(() => document.querySelector('[data-testid="af-dock-analyse"]').click());
                // The new scene shows "Loading the scene…" until its load is reported; the sidecar is paused then, so it never is.
                for (let i = 0; i < 2400; i += 1) {
                    const now = await ide.exec(() => {
                        const placeholder = document.querySelector('[data-testid="scene-placeholder"]');
                        return window.__acceptanceOpened > window.__acceptanceBefore && !placeholder.hidden ? { placeholder: placeholder.querySelector('.scene-placeholder-text')?.textContent ?? '' } : null;
                    });
                    if (now) {
                        process.kill(sidecar.pid, 'SIGSTOP');
                        stopped = sidecar.pid;
                        return now;
                    }
                    if (i % 100 === 99 && dialogWindows(ide)[0]) {
                        const dialog = dialogWindows(ide)[0];
                        raiseWindow(ide, dialog.id);
                        await sleep(500);
                        await evidence.shot(ide.screenTarget(), 'analyse-dialog', '"Analyse this project" with the server still up: a dialog instead of a new analysis');
                        clickInWindow(ide, dialog.id, 0.75, 16);
                        throw new Error(`"Analyse this project" did not analyse: a "${dialog.name}" dialog opened instead (#576)`);
                    }
                    await sleep(10);
                }
                throw new Error('the new scene never showed its loading placeholder');
            };
            const failed = async (label) => evidence.check(`${label}: after the timeout the placeholder says the scene took too long and offers Reload and Run again`, async () => {
                const now = await ide.waitFor(() => /took too long/.test(document.querySelector('[data-testid="scene-placeholder"] .scene-placeholder-text')?.textContent || ''), { timeout: 75000, interval: 1000, what: 'the timeout placeholder' }).then(read);
                assert.ok(now.reload && now.rerun, `buttons: ${JSON.stringify(now)}`);
                return now;
            });
            const loading = await evidence.check('"Analyse this project" with the scene\'s server still up analyses again; the new scene shows "Loading the scene…" until it loads', async () => {
                const now = await stallNewScene();
                assert.equal(now.placeholder, 'Loading the scene…');
                return now;
            }, { issues: [512, 576] });
            if (loading) {
                if (await failed('Scene stalled (1)')) {
                    await evidence.check('A scene that did not load shows no "Updated … ago" in its header', async () => {
                        const now = await read();
                        assert.doesNotMatch(now.text ?? '', /Updated/, `header chip: ${JSON.stringify(now)}`);
                        return now;
                    }, { issues: [576] });
                    await evidence.shot(ide.page(), 'placeholder-timeout', 'The scene slot after the load timed out: "Scene did not load: it took too long." with Reload and Run again (the native scene view, revealed on top in the real window, is not part of this capture)');
                    process.kill(sidecar.pid, 'SIGCONT');
                    stopped = null;
                    await ide.exec(() => document.querySelector('[data-testid="scene-reload"]').click());
                    await evidence.check('Reload loads the scene again and the placeholder goes away', () =>
                        ide.waitFor(() => document.querySelector('[data-testid="scene-placeholder"]')?.hidden === true, { timeout: 60000, what: 'the scene to load' }).then(() => true));
                }
                await stallNewScene();
                if (await failed('Scene stalled (2)')) {
                    process.kill(sidecar.pid, 'SIGCONT');
                    stopped = null;
                    focusWorkbench(ide);
                    await sleep(500);
                    await ide.exec(() => { window.__acceptanceBefore = window.__acceptanceOpened; document.querySelector('[data-testid="scene-rerun"]').click(); return true; });
                    const rerun = await evidence.check('Run again analyses the project again and opens a new scene that loads (no core dialog)', async () => {
                        const end = Date.now() + 120000;
                        while (Date.now() < end) {
                            const dialog = dialogWindows(ide)[0];
                            if (dialog) {
                                raiseWindow(ide, dialog.id);
                                await sleep(500);
                                await evidence.shot(ide.screenTarget(), 'run-again-dialog', 'Run again on the failed scene: instead of analysing again, the IDE says the analysis is already complete');
                                clickInWindow(ide, dialog.id, 0.75, 16);
                                throw new Error(`Run again did not analyse: a "${dialog.name}" dialog opened instead (see the screenshot)`);
                            }
                            if (await ide.exec(() => window.__acceptanceOpened > window.__acceptanceBefore && document.querySelector('[data-testid="scene-placeholder"]')?.hidden === true)) {
                                return (await read()).url;
                            }
                            await sleep(500);
                        }
                        throw new Error('no new scene within 2 minutes');
                    }, { issues: [512, 576] });
                    if (rerun) {
                        await evidence.shot(ide.page(), 'after-run-again', 'After Run again: a new scene, loaded, no placeholder');
                        await sleep(2000);
                        await evidence.check('The re-opened scene leaves the keyboard focus in the workbench (#578)', async () => {
                            assert.equal(await ide.exec(() => document.hasFocus()), true, 'document.hasFocus() in the workbench');
                            return true;
                        }, { issues: [578] });
                    }
                }
            }
            await evidence.check('The label function and the refresh wiring are unit-tested (sceneHeaderModel, sceneRefresh, ipcCalls)', () => assertUnitTests(['sceneHeaderModel', 'sceneRefresh', 'ipcCalls']));
        } finally {
            if (stopped) { try { process.kill(stopped, 'SIGCONT'); } catch { /* gone */ } }
            await ide.close();
        }
    },
};
