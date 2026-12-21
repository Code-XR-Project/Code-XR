// #532 (O29): the live analysis column is never lost (hidden state remembered
// across restarts, a slim reopen tab with a tooltip, a default key for "Toggle
// Live Analysis Column"), and on a first run the guided tour waits until the
// getting-started guide is skipped (and never starts when it is dismissed with
// "Don't show again"). Real windows, real clicks and real X keys.
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { assertUnitTests, focusWorkbench, launchIsolated, repoFile, sleep, xkey } from '../../lib/overnightHelpers.mjs';

const SETTINGS = { 'workbench.startupAnimation': false };

const state = () => {
    // Not offsetParent: the tour layer is position: fixed, whose offsetParent is always null.
    const visible = (selector) => { const node = document.querySelector(selector); if (!node) { return false; } const box = node.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(node).visibility !== 'hidden'; };
    const reopen = document.querySelector('[data-testid="af-dock-reopen"]');
    const dock = document.querySelector('[data-testid="af-dock-hide"]')?.closest('header')?.parentElement;
    return {
        hidden: Boolean(dock?.parentElement?.classList.contains('dock-hidden')),
        dockVisible: Boolean(dock && dock.getBoundingClientRect().width > 50 && dock.offsetParent),
        reopen: Boolean(reopen?.offsetParent),
        reopenTitle: reopen?.title ?? null,
        reopenLabel: reopen?.getAttribute('aria-label') ?? null,
        reopenBox: reopen ? (({ left, top, width, height }) => [left, top, width, height].map(Math.round))(reopen.getBoundingClientRect()) : null,
        windowWidth: window.innerWidth,
        guide: visible('[data-testid="af-guide"]'),
        tour: visible('[data-testid="tour-card"]'),
        scene: Boolean(document.querySelector('.workbench')?.classList.contains('has-scene')),
        stored: localStorage.getItem('codexr.layout.dockHidden'),
    };
};

/** Watches for `ms` and reports whether the tour card was ever shown meanwhile. */
async function tourDuring(ide, ms) {
    const end = Date.now() + ms;
    const samples = [];
    while (Date.now() < end) {
        samples.push(await ide.exec(state));
        await sleep(400);
    }
    return { everTour: samples.some((s) => s.tour), guideAll: samples.every((s) => s.guide), samples: samples.length };
}

export default {
    id: 'ide-overnight-live-column',
    title: 'IDE: the live analysis column is never lost (remembered, reopen tab, Ctrl+Alt+B) and the tour waits for the first-run guide',
    layer: 'ide',
    issues: [532],
    manual: [
        { name: 'Ctrl+Alt+B (Cmd+Alt+B on macOS) is not taken by the OS or a common app on Windows, macOS and GNOME/KDE', why: 'the run uses Xvfb with no window manager, so no OS shortcut can interfere here' },
        { name: 'The reopen tab is easy to find at the right edge on a real screen, in both themes', why: 'a visual judgement; the run proves it is drawn at the right edge with its tooltip' },
        { name: 'The Spanish strings read well in the running IDE (language set to Spanish)', why: 'the run checks the es keys exist; their wording is a judgement' },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }

        // ---- First run: the guide is up, the tour waits; Skip lets it start.
        const first = await launchIsolated({ settings: SETTINGS });
        const { profile, xdg, project } = { profile: first.ide.userData, xdg: first.xdg, project: first.project };
        try {
            const { ide } = first;
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-guide"]')?.offsetParent), { timeout: 60000, what: 'the getting-started guide' });
            await evidence.check('First run: while the getting-started guide is open, the guided tour does not start (watched for 10 s)', async () => {
                const seen = await tourDuring(ide, 10000);
                assert.equal(seen.everTour, false, 'the tour appeared over the guide');
                assert.ok(seen.guideAll, 'the guide closed on its own');
                return seen;
            });
            await evidence.shot(ide.page(), 'first-run-guide', 'First run: the getting-started guide, no tour on top of it');
            await ide.exec(() => { document.querySelector('[data-testid="af-guide-skip"]').click(); return true; });
            await evidence.check('Pressing Skip on the guide closes it and then the guided tour starts', async () => {
                await ide.waitFor(() => { const card = document.querySelector('[data-testid="tour-card"]'); return Boolean(card && card.getBoundingClientRect().width > 0); }, { timeout: 15000, what: 'the tour' });
                const now = await ide.exec(state);
                assert.equal(now.guide, false);
                return now;
            });
            await evidence.shot(ide.page(), 'tour-after-skip', 'After Skip on the guide: the guided tour starts');
            await ide.exec(() => { document.querySelector('[data-testid="tour-skip"]')?.click(); return true; });
            await ide.waitFor(() => !(document.querySelector('[data-testid="tour-card"]')?.getBoundingClientRect().width > 0), { timeout: 10000, what: 'the tour to close' });
            await ide.trustFolder().catch(() => undefined);

            // The column hides only while no scene fills it (.dock-hidden:not(.has-scene)): with the scene up, the
            // toggle is recorded here as an observation. Then the person turns off "Analyse a folder when it opens"
            // (Code-XR view) so that a restart shows the column itself, and closes the scene.
            await ide.waitFor(() => document.querySelector('.workbench')?.classList.contains('has-scene'), { timeout: 150000, what: 'the scene in the column' });
            focusWorkbench(ide);
            await sleep(300);
            xkey(ide, 'ctrl+alt+b');
            await sleep(600);
            const withScene = await ide.exec(state);
            await evidence.shot(ide.page(), 'toggle-with-scene', 'Ctrl+Alt+B while a scene fills the column: the scene stays (the hidden state applies only without a scene)');
            evidence.note(`Ctrl+Alt+B with a scene in the column: nothing visible changes (scene still shown: ${withScene.scene}, reopen tab: ${withScene.reopen}), but the remembered state became ${withScene.stored}`);
            focusWorkbench(ide);
            await sleep(300);
            xkey(ide, 'ctrl+alt+b');
            await sleep(400);
            await ide.exec(() => {
                [...document.querySelectorAll('.activity-bar button')].find((button) => /code-xr|xr/i.test(`${button.title} ${button.getAttribute('aria-label')}`))?.click();
                const auto = document.querySelector('[data-testid="analysis-auto-start"]');
                if (auto.checked) { auto.click(); }
                return true;
            });
            await ide.waitFor(() => window.codexr.analysis.autoStart().then((mode) => mode === 'off'), { timeout: 10000, what: 'auto start off' }).catch(() => undefined);
            await ide.exec(() => { document.querySelector('[data-testid="scene-header"] button[aria-label="Close the scene"]').click(); return true; });
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-dock-hide"]')?.offsetParent), { timeout: 20000, what: 'the live analysis column without a scene' });
            await ide.exec(() => [...document.querySelectorAll('.activity-bar button')][0]?.click());

            // ---- Hide the column: the reopen tab and its tooltip.
            await ide.exec(() => { document.querySelector('[data-testid="af-dock-hide"]').click(); return true; });
            await sleep(500);
            await evidence.check('Hiding the column leaves a slim "Live analysis" tab at the right edge whose tooltip names Ctrl+Alt+B', async () => {
                const now = await ide.exec(state);
                assert.ok(now.hidden && !now.dockVisible, JSON.stringify(now));
                assert.ok(now.reopen, 'no reopen tab');
                assert.equal(now.reopenTitle, 'Show the live analysis column (Ctrl+Alt+B)');
                assert.equal(now.reopenLabel, now.reopenTitle);
                const [left, , width] = now.reopenBox;
                assert.ok(width <= 48 && left + width >= now.windowWidth - 2, `tab box ${now.reopenBox} in ${now.windowWidth}`);
                assert.equal(now.stored, 'true');
                return now;
            });
            await evidence.shot(ide.page(), 'column-hidden', 'The live analysis column hidden: the reopen tab at the right edge');

            // ---- The default key, pressed as a person would (real X key events).
            focusWorkbench(ide);
            await sleep(300);
            xkey(ide, 'ctrl+alt+b');
            await evidence.check('Ctrl+Alt+B shows the column again', async () => {
                const now = await ide.waitFor(() => !document.querySelector('[data-testid="af-dock-reopen"]')?.offsetParent, { timeout: 5000, what: 'the column' }).then(() => ide.exec(state));
                assert.ok(!now.hidden && now.dockVisible, JSON.stringify(now));
                return now;
            });
            focusWorkbench(ide);
            await sleep(300);
            xkey(ide, 'ctrl+alt+b');
            await evidence.check('Ctrl+Alt+B again hides it', async () => {
                const now = await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-dock-reopen"]')?.offsetParent), { timeout: 5000, what: 'the reopen tab' }).then(() => ide.exec(state));
                assert.ok(now.hidden && now.stored === 'true', JSON.stringify(now));
                return now;
            });
        } finally {
            await first.ide.close();
        }

        // ---- A restart with the same profile and data folder.
        const second = await launchIsolated({ project, profile, xdg, settings: SETTINGS });
        try {
            const { ide } = second;
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="side-bar"]')?.offsetParent), { timeout: 60000, what: 'the workbench' });
            await sleep(4000);
            await evidence.check('After a restart the column is still hidden and the reopen tab is there', async () => {
                const now = await ide.exec(state);
                assert.ok(now.hidden && now.reopen, JSON.stringify(now));
                return now;
            });
            await evidence.check('After the restart neither the guide nor the tour comes back (watched for 6 s)', async () => {
                const seen = await tourDuring(ide, 6000);
                const now = await ide.exec(state);
                assert.equal(seen.everTour, false);
                assert.equal(now.guide, false);
                return seen;
            });
            await evidence.shot(ide.page(), 'restart-hidden', 'After a restart: the column stays hidden, the reopen tab at the right edge');
            await ide.exec(() => { document.querySelector('[data-testid="af-dock-reopen"]').click(); return true; });
            await evidence.check('Clicking the reopen tab shows the column', async () => {
                await sleep(500);
                const now = await ide.exec(state);
                assert.ok(!now.hidden && now.dockVisible && !now.reopen && now.stored === 'false', JSON.stringify(now));
                return now;
            });
            await evidence.shot(ide.page(), 'reopened', 'The column shown again from the reopen tab');
        } finally {
            await second.ide.close();
        }

        // ---- "Don't show again": the tour never starts.
        const third = await launchIsolated({ settings: SETTINGS });
        try {
            const { ide } = third;
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-guide-dont-show"]')?.offsetParent), { timeout: 60000, what: 'the getting-started guide' });
            await ide.exec(() => { document.querySelector('[data-testid="af-guide-dont-show"]').click(); return true; });
            await evidence.check('First run dismissed with "Don\'t show again": the guide closes and the tour never starts (watched for 10 s)', async () => {
                const seen = await tourDuring(ide, 10000);
                const now = await ide.exec(state);
                assert.equal(seen.everTour, false);
                assert.equal(now.guide, false);
                return { ...seen, tourDone: await ide.exec(() => localStorage.getItem('codexr.tour.done')) };
            });
            await evidence.shot(ide.page(), 'dismissed-no-tour', '"Don\'t show again" on the guide: no tour afterwards');
        } finally {
            await third.ide.close();
        }

        await evidence.check('Strings in English and Spanish (reopen tab, its tooltip, the command)', () => {
            const en = repoFile('apps/ide/src/shared/i18n/messages.en.ts');
            const es = repoFile('apps/ide/src/shared/i18n/messages.es.ts');
            const keys = ['dock.reopen', 'dock.reopenTitle', 'dock.reopenTitleKey', 'command.layout.toggleLiveAnalysis'];
            const line = (source, key) => new RegExp(`'${key.replace(/\./g, '\\.')}':\\s*'([^']+)'`).exec(source)?.[1];
            const table = keys.map((key) => ({ key, en: line(en, key), es: line(es, key) }));
            assert.ok(table.every((row) => row.en && row.es && row.en !== row.es), JSON.stringify(table));
            return table;
        });
        await evidence.check('The default keybinding is CmdOrCtrl+Alt+B (defaultKeybindings.ts)', () => {
            assert.match(repoFile('apps/ide/src/shared/defaultKeybindings.ts'), /'layout\.toggleLiveAnalysis':\s*\{\s*keys:\s*\['CmdOrCtrl\+Alt\+B'\]/);
            return true;
        });
        await evidence.check('Unit tests: the first-run gate and dock helpers (liveAnalysisFirstRun), keybinding defaults without conflicts (keybindingDefaults), the tour (tour)', () =>
            assertUnitTests(['liveAnalysisFirstRun', 'keybindingDefaults', 'tour']));
    },
};
