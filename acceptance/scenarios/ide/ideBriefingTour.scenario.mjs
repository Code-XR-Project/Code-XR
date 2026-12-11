// #646 / #654 in the Code-XR IDE (N31 port). With the IDE in Spanish, the
// Project Briefing opens in Spanish (its page, its tab title, its messages),
// and its "Recorrido en XR" (Tour in XR) starts the Briefing tour in the
// IDE's own scene: the briefing tab asks the window's scene through the shared
// reveal with `{ mode: 'forecast', tour: true }`. Around it, what the IDE's
// analysis server writes for the tour and the health timeline: the forecast
// with its health windows at /forecast/forecast.json (the project evolution's
// health strip reads it), and the tour's briefing beside it, in English and
// in Spanish. The forecast panel shows the Health card.
// The scene is also read in Chromium on the IDE's local server (a page on
// this machine, in Spanish, so it reacts to the IDE like the IDE's own pane;
// one local view drives the camera, #352, and the IDE's pane keeps it, so the
// browser view hands its tour over: 'followed').
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { closeToasts, runCommand, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { extendDemoHistory } from '../../fixtures/extendDemoHistory.mjs';

const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';

/** Runs `fn` inside the briefing's frame (WebDriver switches into it, then back to the workbench). */
async function inBriefing(ide, fn, ...args) {
    const frame = await ide.find('[data-testid="briefing-frame"]');
    await ide.request('POST', ide.session('/frame'), { id: { [ELEMENT]: frame } });
    try {
        return await ide.exec(fn, ...args);
    } finally {
        await ide.request('POST', ide.session('/frame/parent'), {}).catch(() => {});
    }
}

/** A real click on a button of the page inside the frame. */
async function pressInBriefing(ide, selector) {
    const frame = await ide.find('[data-testid="briefing-frame"]');
    await ide.request('POST', ide.session('/frame'), { id: { [ELEMENT]: frame } });
    try {
        const there = await ide.exec((sel) => { const node = document.querySelector(sel); node?.scrollIntoView({ block: 'center' }); return !!node; }, selector);
        assert.ok(there, `no ${selector} on the briefing page`);
        const found = await ide.request('POST', ide.session('/element'), { using: 'css selector', value: selector });
        await ide.request('POST', ide.session(`/element/${found[ELEMENT]}/click`), {});
    } finally {
        await ide.request('POST', ide.session('/frame/parent'), {}).catch(() => {});
    }
}

const pageOf = () => ({
    lang: document.documentElement.lang,
    heading: document.querySelector('h1')?.textContent?.trim() || '',
    tour: document.querySelector('[data-action="tour"]')?.textContent?.trim() || '',
    cards: document.querySelectorAll('.card').length,
});

export default {
    id: 'ide-briefing-tour',
    title: 'IDE in Spanish: the Project Briefing in Spanish, "Recorrido en XR" starts the Briefing tour in the IDE\'s scene, and the forecast\'s health timeline is served (Health card, /forecast/forecast.json)',
    layer: 'ide',
    issues: [646, 654],
    manual: [
        { name: 'The tour reads well in the IDE\'s own scene pane (the camera moves from stop to stop, the caption card is legible)', why: 'a judgement of motion and legibility; the run checks the tour through the scene runtime and takes the IDE\'s screen' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide } = await context.shared('ide:briefing-tour', async () => {
            const lab = new DemoProject(scratchDir('ide-briefing-tour'));
            extendDemoHistory(lab.root, { commits: 300 });
            // The IDE in Spanish (its `locale` setting).
            const driver = await IdeDriver.launch({
                folder: lab.root,
                settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark', locale: 'es' },
            });
            try {
                await driver.trustFolder('Confiar en la carpeta');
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
            const browserContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'es-ES' });
            const page = await browserContext.newPage();
            await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded && typeof window.CodeXRSceneReveal?.lastReveal === 'function', undefined, { timeout: 90000 });
            await closeToasts(ide).catch(() => undefined);

            const served = await evidence.check('The IDE\'s analysis server computes the Code forecast and serves its health timeline at /forecast/forecast.json and the tour\'s briefing beside it, in English and in Spanish', async () => {
                assert.equal((await ide.exec(() => window.codexr.codexr.switchSceneMode('forecast')))?.ok, true);
                await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().entity?.status === 'ready' && !!window.CodeXRForecastRuntime.getState().entity.briefingUrl, undefined, { timeout: 300000 });
                const briefingUrl = await page.evaluate(() => window.CodeXRForecastRuntime.getState().entity.briefingUrl);
                assert.match(briefingUrl, /\/forecast\/briefing-\d+\.json$/);
                const fetched = await page.evaluate(async (url) => {
                    const read = async (path) => { const response = await fetch(path, { cache: 'no-store' }); return { status: response.status, body: response.ok ? await response.json() : null }; };
                    const forecast = await read('/forecast/forecast.json');
                    const en = await read(url);
                    const es = await read(url.replace(/\.json$/, '.es.json'));
                    return {
                        forecast: { status: forecast.status, windows: forecast.body?.health?.windows?.length ?? 0, trend: forecast.body?.health?.trend ?? '' },
                        en: { status: en.status, locale: en.body?.locale, items: en.body?.items?.length ?? 0 },
                        es: { status: es.status, locale: es.body?.locale, items: es.body?.items?.length ?? 0 },
                    };
                }, briefingUrl);
                assert.equal(fetched.forecast.status, 200);
                assert.ok(fetched.forecast.windows > 0, 'the forecast carries health windows');
                assert.equal(fetched.en.status, 200);
                assert.equal(fetched.en.locale, 'en');
                assert.equal(fetched.es.status, 200);
                assert.equal(fetched.es.locale, 'es');
                assert.ok(fetched.es.items > 0 && fetched.es.items === fetched.en.items, JSON.stringify(fetched));
                return { briefingUrl, ...fetched };
            });
            if (!served) { return; }

            await evidence.check('The forecast panel shows the Health card: the trend of the project\'s health from the forecast\'s own mining', async () => {
                await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().buildings > 0, undefined, { timeout: 60000 });
                const card = await page.waitForFunction(() => {
                    const trend = document.querySelector('[data-codexr-role="forecast health-trend"]');
                    const value = trend?.getAttribute('text')?.value || trend?.getAttribute('value') || '';
                    return value && trend.object3D?.visible !== false ? value : null;
                }, undefined, { timeout: 30000 }).then((handle) => handle.jsonValue());
                assert.ok(card.length > 0);
                return { trend: card };
            });
            await page.waitForTimeout(1500);
            await evidence.shot(page, 'forecast-health-card', 'The Code forecast in the IDE\'s scene (opened in a browser): the panel\'s Health card under the top 10');

            const shown = await evidence.check('"Informe del proyecto" from the command palette opens the Project Briefing in Spanish: the tab\'s title, the page\'s language and its "Recorrido en XR" button', async () => {
                await runCommand(ide, 'Informe del proyecto');
                await ide.waitFor(() => !!document.querySelector('[data-testid="briefing-frame"]')?.srcdoc, { timeout: 30000, what: 'the briefing page' });
                let found = null;
                for (let i = 0; i < 20 && !found?.cards; i += 1) {
                    found = await inBriefing(ide, pageOf).catch(() => null);
                    if (!found?.cards) { await sleep(500); }
                }
                assert.equal(found?.lang, 'es', JSON.stringify(found));
                assert.equal(found.tour, 'Recorrido en XR');
                const tab = await ide.waitFor(() => [...document.querySelectorAll('[role="tab"]')].map((node) => node.textContent.trim()).find((text) => text.includes('Informe del proyecto')) || null, { timeout: 10000, what: 'the tab titled in Spanish' });
                return { ...found, tab };
            });
            if (!shown) { return; }
            await evidence.shot(ide.screenTarget(), 'informe-del-proyecto', 'The Project Briefing tab in the IDE in Spanish ("Informe del proyecto"), with "Recorrido en XR" in its toolbar and the scene pane on the Code forecast');

            await evidence.check('"Recorrido en XR" starts the Briefing tour in the IDE\'s scene: the IDE says so, every local view of the scene receives the tour reveal and starts it, and the IDE\'s own pane keeps the camera (the browser view follows it)', async () => {
                await pressInBriefing(ide, '[data-action="tour"]');
                const status = await ide.waitFor(() => document.body.innerText.match(/Empieza el recorrido del informe en la escena XR\./)?.[0] || null, { timeout: 15000, what: 'the status line' });
                await page.waitForFunction(() => window.CodeXRSceneReveal.lastReveal()?.tour === true, undefined, { timeout: 60000 });
                const reveal = await page.evaluate(() => window.CodeXRSceneReveal.lastReveal());
                assert.equal(reveal.mode, 'forecast');
                assert.equal(reveal.shown, true, 'the scene started the tour');
                // #352: one local view drives the camera. The IDE's pane runs the tour; the
                // browser view started it too and handed it over ('followed').
                await page.waitForFunction(() => { const t = window.CodeXRForecastRuntime.getTourState(); return t.active || t.endReason === 'followed'; }, undefined, { timeout: 30000 });
                const tour = await page.evaluate(() => window.CodeXRForecastRuntime.getTourState());
                assert.ok(tour.active || tour.endReason === 'followed', JSON.stringify(tour));
                assert.ok(tour.briefingItems > 0);
                assert.equal(tour.locale, 'es', 'the Spanish page reads the Spanish briefing');
                return { status, reveal, browserView: { active: tour.active, endReason: tour.endReason, locale: tour.locale, briefingItems: tour.briefingItems } };
            });
            // The IDE's own pane flew to the first stop too: let the flight land before its screen is taken.
            await sleep(9000);
            await evidence.shot(ide.screenTarget(), 'ide-tour-started', 'The IDE after "Recorrido en XR": its scene pane on the Briefing tour (the tour HUD "BRIEFING TOUR n / N" and the caption card), the status line in Spanish');

            await evidence.check('The project evolution\'s health strip reads the forecast the IDE serves: while the movie plays, the HUD shows the health line and the strip', async () => {
                assert.equal((await ide.exec(() => window.codexr.codexr.switchSceneMode('project-evolution')))?.ok, true);
                const hasMovie = () => (window.CodeXRProjectEvolutionRuntime?.getState?.().result?.frames?.length || 0) > 0;
                // The IDE makes a movie in the background; when the scene has none yet the
                // person presses Generate on the evolution panel (the same call).
                const ready = await page.waitForFunction(hasMovie, undefined, { timeout: 30000 }).then(() => true, () => false);
                if (!ready) { await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.start()); }
                await page.waitForFunction(hasMovie, undefined, { timeout: 480000 });
                await page.evaluate(() => { window.CodeXRProjectEvolutionRuntime.setSpeed?.(0.5); return window.CodeXRProjectEvolutionRuntime.play(); });
                await page.waitForFunction(() => document.querySelector('[data-codexr-role="project-evolution health-strip"]')?.object3D?.visible === true, undefined, { timeout: 60000 });
                const hud = await page.evaluate(() => {
                    const line = document.querySelector('[data-codexr-role="project-evolution health-line"]');
                    const strip = document.querySelector('[data-codexr-role="project-evolution health-strip"]');
                    const bars = strip ? [...strip.querySelectorAll('[data-codexr-health-bar]')].filter((bar) => bar.object3D?.visible === true) : [];
                    return { line: line?.getAttribute('value') || '', bars: bars.length, frames: window.CodeXRProjectEvolutionRuntime.getState().result?.frames?.length || 0 };
                });
                assert.ok(hud.line && !/open the Code forecast once/.test(hud.line), JSON.stringify(hud));
                assert.ok(hud.bars > 0, JSON.stringify(hud));
                return hud;
            });
            await page.waitForTimeout(1500);
            await evidence.shot(page, 'evolution-health-strip', 'The project evolution in the IDE\'s scene: the health strip under the frame line, from /forecast/forecast.json');
        } finally {
            await browser.close();
        }
    },
};
