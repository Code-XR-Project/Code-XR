// Team ghosts (epic #1008) in the Code-XR IDE: on a demo lab with a long
// history by three people, the IDE's analysis server writes the team history
// next to the Code forecast (#1009, English and Spanish), and the three
// palette commands of #1013 drive the scene: "Show the Team Ghosts" opens the
// forecast on its Team layer from another analysis (#1010), "Replay the Team
// History" plays the history from its first commit, and "Newcomer Tour"
// starts the guided walk (#1011) on the Briefing tour's engine.
// The scene is also read in Chromium on the IDE's local server (one local
// view drives the camera, #352: the browser view may hand a tour over).
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { closeToasts, runCommand, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { extendDemoHistory } from '../../fixtures/extendDemoHistory.mjs';

/** The three people extendDemoHistory commits as (acceptance/fixtures/extendDemoHistory.mjs). */
const DEMO_PEOPLE = ['Code-XR Demo', 'Ada Demo', 'Linus Demo'];

const teamOf = () => window.CodeXRForecastRuntime?.getTeamState?.() ?? null;

export default {
    id: 'ide-team-ghosts',
    title: 'IDE: the team history is served next to the forecast, and "Show the Team Ghosts", "Replay the Team History" and "Newcomer Tour" drive the Team layer of the IDE\'s scene',
    layer: 'ide',
    issues: [1009, 1010, 1011, 1013, 1067],
    manual: [
        { name: 'The replay reads well (buildings rising, ghosts gliding, the timeline HUD) and the tour\'s stops are useful to someone new', why: 'motion and usefulness are a person\'s judgement; the run checks the state and takes stills' },
        { name: 'The Team layer and the three commands in VS Code', why: 'this scenario drives the IDE; the extension shares the runtime and the core but registers its own commands' },
        { name: 'A headset: the panel\'s Play button and voice ("replay the history", "visita guiada")', why: 'no headset in the cloud' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { project, ide } = await context.shared('ide:team-ghosts', async () => {
            const lab = new DemoProject(scratchDir('ide-team-ghosts'));
            extendDemoHistory(lab.root, { commits: 300 });
            const driver = await IdeDriver.launch({
                folder: lab.root,
                settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark' },
            });
            try {
                await driver.trustFolder();
                return { project: lab, ide: driver, close: () => driver.close() };
            } catch (error) {
                await driver.close();
                throw error;
            }
        });
        await setWindowSize(ide, 1280, 1000).catch(() => undefined);

        const address = await evidence.check('The IDE analyses the folder and serves its scene on a local address', async () => {
            await ide.waitFor(() => /\d+ (files|archivos)/.test(document.querySelector('[data-testid="scene-files"]')?.textContent || ''), { timeout: 180000, what: 'the scene header' });
            return ide.exec(() => document.querySelector('[data-testid="scene-local-address"]')?.textContent?.trim());
        });
        if (!address) { return; }

        const browser = await launchChromium();
        try {
            const browserContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
            const page = await browserContext.newPage();
            await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded && typeof window.CodeXRSceneReveal?.lastReveal === 'function', undefined, { timeout: 90000 });
            await closeToasts(ide).catch(() => undefined);
            // The page joins the room a moment after the scene loads; a reveal sent before that only reaches the IDE's pane.
            await page.waitForFunction(() => typeof window.CodeXRCollaborationRuntime?.getClient?.(window)?.onMessage === 'function', undefined, { timeout: 60000 });
            await page.waitForTimeout(3000);

            const shown = await evidence.check('"Show the Team Ghosts" from the palette, with the classic analysis on show, opens the Code forecast on its Team layer: one ghost per person, the whole history applied (today\'s city)', async () => {
                await runCommand(ide, 'Show the Team Ghosts');
                const status = await ide.waitFor(() => document.body.innerText.match(/team ghosts/i)?.[0] || 'none', { timeout: 10000, what: 'the status line' }).catch(() => 'none');
                const reveal = await page.waitForFunction(() => window.CodeXRSceneReveal.lastReveal()?.team === 'show', undefined, { timeout: 60000 }).catch(async () => {
                    const seen = await page.evaluate(() => ({ last: window.CodeXRSceneReveal.lastReveal(), mode: window.CodeXRForecastRuntime?.getState?.()?.active, team: window.CodeXRForecastRuntime?.getTeamState?.()?.available }));
                    const text = await ide.exec(() => document.querySelector('[data-testid="status-bar"]')?.innerText || document.body.innerText.slice(-600));
                    throw new Error(`no team reveal: ${JSON.stringify(seen)} / IDE: ${text}`);
                });
                void reveal;
                // The forecast learns the history first (a few minutes on a slow runner).
                await page.waitForFunction(() => {
                    const team = window.CodeXRForecastRuntime?.getTeamState?.();
                    return !!team?.layer && team.available && team.applied === team.events && team.ghosts.some((ghost) => ghost.visible);
                }, undefined, { timeout: 240000, polling: 500 }).catch(async (error) => {
                    const seen = await page.evaluate(() => ({ st: (({ active, buildings, status, layer, files, availability }) => ({ active, buildings, status, layer, files, availability }))(window.CodeXRForecastRuntime.getState()), mode: window.CodeXRAnalysisModeRuntime?.getState?.()?.activeMode ?? null, reveal: window.CodeXRSceneReveal.lastReveal(), entity: window.CodeXRForecastRuntime.getState().entity, team: (({ ghosts, ...rest }) => ({ ...rest, ghosts: ghosts.map((g) => [g.label, g.visible]) }))(window.CodeXRForecastRuntime.getTeamState()) }));
                    throw new Error(`${error.message}: ${JSON.stringify(seen)}`);
                });
                const team = await page.evaluate(teamOf);
                const people = team.ghosts.filter((ghost) => ghost.visible);
                assert.equal(people.length, DEMO_PEOPLE.length, `one ghost per person of the demo history: ${JSON.stringify(people.map((ghost) => ghost.label))}`);
                assert.equal(team.authorNames, 'initials', 'initials by default (#1013)');
                assert.ok(people.every((ghost) => !DEMO_PEOPLE.includes(ghost.label)), 'the labels are initials, not names');
                assert.equal(team.unborn, 0, 'every building stands today');
                assert.ok(team.tourStops > 2, 'the newcomer tour has stops');
                return { status, events: team.events, people: people.map((ghost) => ghost.label), tourStops: team.tourStops };
            });
            if (!shown) { return; }
            await page.waitForTimeout(2500);
            await evidence.shot(page, 'team-today', 'The IDE\'s scene (opened in a browser) on the Team layer: three ghosts over today\'s city, buildings tinted by who touched them last, the timeline under it');

            await evidence.check('The IDE\'s server writes the team history next to the forecast, in English and in Spanish, with the same people and events, and no email', async () => {
                const url = await page.evaluate(() => window.CodeXRForecastRuntime.getState().entity?.teamUrl);
                assert.match(url, /\/forecast\/team-\d+\.json$/);
                const read = await page.evaluate(async (address) => {
                    const fetchJson = async (path) => { const response = await fetch(path, { cache: 'no-store' }); return response.ok ? response.text() : null; };
                    return { en: await fetchJson(address), es: await fetchJson(address.replace(/\.json$/, '.es.json')) };
                }, url);
                const en = JSON.parse(read.en);
                const es = JSON.parse(read.es);
                assert.equal(en.tour.locale, 'en');
                assert.equal(es.tour.locale, 'es');
                assert.equal(es.events.length, en.events.length);
                assert.deepEqual(es.authors.map((author) => author.initials), en.authors.map((author) => author.initials));
                assert.ok(!/@code-xr\.invalid/.test(read.en + read.es), 'no email is written');
                assert.deepEqual([...en.authors.map((author) => author.name)].sort(), [...DEMO_PEOPLE].sort(), 'the people of the Git history');
                return { url, events: en.events.length, files: en.files.length, stops: en.tour.stops.map((stop) => stop.kind) };
            });

            await evidence.check('"Replay the Team History" plays the history from its first commit: the cursor moves, buildings are born and flash', async () => {
                await runCommand(ide, 'Replay the Team History');
                await page.waitForFunction(() => window.CodeXRSceneReveal.lastReveal()?.team === 'replay', undefined, { timeout: 30000 });
                const first = await page.waitForFunction(() => {
                    const team = window.CodeXRForecastRuntime.getTeamState();
                    return team.playing && team.applied < team.events ? team : null;
                }, undefined, { timeout: 30000 }).then((handle) => handle.jsonValue());
                // A software-rendered page draws a few frames a second, and each frame advances the replay by at most 100 ms: 4x keeps the wait short.
                await page.evaluate(() => window.CodeXRForecastRuntime.setTeamSpeed(4));
                await page.waitForFunction((applied) => window.CodeXRForecastRuntime.getTeamState().applied > applied, first.applied, { timeout: 120000 });
                const later = await page.evaluate(teamOf);
                assert.ok(later.clock > first.clock, 'the clock advances');
                return { from: first.applied, to: later.applied, events: later.events, unborn: later.unborn };
            });
            await evidence.shot(page, 'team-replay', 'The replay under way: the history\'s date on the timeline, buildings not yet born missing, the ghosts gliding to the files they touch');

            await evidence.check('"Newcomer Tour" starts the guided walk on the Team layer (the IDE\'s pane or this view runs it)', async () => {
                await runCommand(ide, 'Newcomer Tour');
                await page.waitForFunction(() => window.CodeXRSceneReveal.lastReveal()?.team === 'tour', undefined, { timeout: 30000 });
                await page.waitForFunction(() => { const tour = window.CodeXRForecastRuntime.getTourState(); return (tour.active && tour.source === 'team') || tour.endReason === 'followed'; }, undefined, { timeout: 60000 });
                const tour = await page.evaluate(() => window.CodeXRForecastRuntime.getTourState());
                assert.ok(tour.endReason === 'followed' || tour.source === 'team', JSON.stringify(tour));
                return { active: tour.active, source: tour.source, total: tour.total, endReason: tour.endReason ?? null };
            });
            await sleep(9000);
            await evidence.shot(ide.screenTarget(), 'ide-newcomer-tour', 'The IDE after "Newcomer Tour": its scene pane on the guided walk (the NEWCOMER TOUR HUD and the stop\'s caption card)');
            void project;
        } finally {
            await browser.close();
        }
    },
};
