// #935: the IDE page's console stays clean: no unhandled rejection at start-up
// (the notification plugin's page script called a command no capability
// grants) and none while editors are clicked (Monaco's clipboard workaround
// cancels its own writes: "Canceled"). Read from the core's log, where the
// bridge forwards every unhandled rejection and console error of the page.
// #934: Settings > Appearance > Reduce motion reaches the XR scene, live and on
// reload. The scene the IDE serves is opened in Chromium on the IDE's local
// address (a second local viewer of the same room, as the scene pane is).
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { launchIsolated, sleep } from '../../lib/overnightHelpers.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { closeToasts, openFile, setWindowSize } from '../../lib/agentchatHelpers.mjs';

const ISSUES = [934, 935];

/** The page errors the core logged (the bridge forwards them as "page error: ..."). */
function pageErrors(ide) {
    return ide.log.join('').split('\n').filter((line) => line.includes('page error:'));
}

function motionState(page) {
    return page.evaluate(() => ({
        reduced: window.CodeXRCommonRuntime?.prefersReducedMotion?.() === true,
        marked: document.documentElement.hasAttribute('data-codexr-reduce-motion'),
        budget: window.CodeXRRenderBudgetRuntime?.getSnapshot?.().quality ?? null,
        os: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    }));
}

export default {
    id: 'ide-console-scene-motion',
    title: 'IDE: no unhandled rejection in the page console (start-up, editor clicks); Reduce motion reaches the XR scene live and on reload',
    layer: 'ide',
    issues: ISSUES,
    manual: [
        { name: 'With Reduce motion On, the scene pane in the IDE is still (no pulsing rings, no camera glides, the logo does not assemble)', why: 'the run reads the scene runtimes\' state in a second local viewer; seeing the motion stop is a person\'s check' },
        { name: 'An agent that finishes in the background shows its system notification', why: 'needs a signed-in agent and the desktop\'s notification server' },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why, { issues: ISSUES }); return; }
        const { ide, project } = await launchIsolated({ settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark' } });
        let browser = null;
        try {
            await setWindowSize(ide, 1440, 900).catch(() => undefined);
            const address = await evidence.check('the IDE analyses the folder and serves its scene on a local address', async () => {
                await ide.waitFor(() => /\d+ (files|archivos)/.test(document.querySelector('[data-testid="scene-files"]')?.textContent || ''), { timeout: 240000, what: 'the scene header' });
                const value = await ide.exec(() => document.querySelector('[data-testid="scene-local-address"]')?.textContent?.trim());
                assert.match(value || '', /^https?:\/\/(localhost|127\.0\.0\.1):\d+/);
                return value;
            }, { issues: ISSUES });

            await evidence.check('start-up: the page logged no unhandled rejection and no ACL refusal (#935)', async () => {
                const errors = pageErrors(ide);
                assert.deepEqual(errors.filter((line) => /Unhandled rejection|not allowed by ACL/.test(line)), []);
                return { pageErrors: errors.length };
            }, { issues: [935] });

            await evidence.check('opening and clicking in four editors leaves no "Unhandled rejection: Canceled" (#935)', async () => {
                const before = pageErrors(ide).length;
                const files = ['backend/api/routes.py', 'backend/models/book.py', 'backend/models/member.py', 'backend/api/__init__.py'];
                for (const file of files) {
                    await openFile(ide, file, { backToChats: false });
                    await ide.exec(() => {
                        const lines = document.querySelector('.monaco-editor .view-lines');
                        for (let i = 0; i < 3; i += 1) { lines?.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
                        return true;
                    });
                    await sleep(400);
                }
                await sleep(1500);
                const added = pageErrors(ide).slice(before);
                assert.deepEqual(added.filter((line) => /Unhandled rejection/.test(line)), []);
                return { opened: files.length, otherPageErrors: added };
            }, { issues: [935] });

            if (!address) { return; }
            browser = await launchChromium();
            const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
            await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded && typeof window.CodeXRCommonRuntime?.prefersReducedMotion === 'function', undefined, { timeout: 120000 });

            await evidence.check('Reduce motion Auto: the scene follows the OS (no reduced motion here)', async () => {
                const state = await motionState(page);
                assert.deepEqual({ reduced: state.reduced, marked: state.marked, os: state.os }, { reduced: false, marked: false, os: false });
                return state;
            }, { issues: [934] });

            await evidence.check('Reduce motion On in the IDE reaches the open scene at once: reduced, <html> marked, render budget static (#934)', async () => {
                await ide.exec(() => window.codexr.settings.update('user', 'workbench.reduceMotion', 'on'));
                await page.waitForFunction(() => window.CodeXRCommonRuntime.prefersReducedMotion() === true, undefined, { timeout: 15000 });
                const state = await motionState(page);
                assert.equal(state.marked, true);
                assert.equal(state.budget, 'static');
                assert.equal(await ide.exec(() => document.documentElement.hasAttribute('data-reduce-motion')), true, 'the workbench too');
                return state;
            }, { issues: [934] });

            await evidence.check('a reloaded scene keeps it: the page is served with the preference in force (#934)', async () => {
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded && typeof window.CodeXRCommonRuntime?.prefersReducedMotion === 'function', undefined, { timeout: 120000 });
                const embedded = await page.evaluate(() => JSON.parse(document.getElementById('codexr-scene-preferences').textContent));
                assert.deepEqual(embedded.motion, { reduce: true });
                const state = await motionState(page);
                assert.deepEqual({ reduced: state.reduced, marked: state.marked, budget: state.budget }, { reduced: true, marked: true, budget: 'static' });
                return { embedded, state };
            }, { issues: [934] });

            await closeToasts(ide).catch(() => undefined);
            await sleep(600);
            await evidence.shot(ide.screenTarget(), '934-ide-reduce-motion-on', 'The IDE with Reduce motion On and its scene open', { issues: ISSUES });
            await evidence.shot(page, '934-scene-reduce-motion-on', 'The scene the IDE serves, after a reload with Reduce motion On', { issues: [934] });

            await evidence.check('back to Auto: the open scene follows the OS again, live (#934)', async () => {
                await ide.exec(() => window.codexr.settings.update('user', 'workbench.reduceMotion', 'auto'));
                await page.waitForFunction(() => window.CodeXRCommonRuntime.prefersReducedMotion() === false, undefined, { timeout: 15000 });
                const state = await motionState(page);
                assert.equal(state.marked, false);
                assert.equal(state.budget, 'full');
                return state;
            }, { issues: [934] });

            await evidence.check('the whole run: no unhandled rejection in the IDE page (#935)', async () => {
                const errors = pageErrors(ide);
                assert.deepEqual(errors.filter((line) => /Unhandled rejection|not allowed by ACL/.test(line)), []);
                return { pageErrors: errors };
            }, { issues: [935] });
            void project;
        } finally {
            await browser?.close().catch(() => undefined);
            await ide.close();
        }
    },
};
