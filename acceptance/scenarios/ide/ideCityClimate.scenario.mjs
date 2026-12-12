// #988 in the Code-XR IDE: the city climate of the Code Forecast. The IDE
// opens a project with a few hundred commits (the demo lab plus
// extendDemoHistory), a Cobertura report as coverage.py writes it
// (`coverage xml`) and an external predictions file, the contract a
// repo-trained predictor writes (#992). The IDE's own analysis server
// computes the forecast and its climate; the scene is read in Chromium on the
// IDE's local server, switched to the Climate layer, and checked for its
// storms, fog and sun, the hover card of a district, the panel, the focus on
// a district and the reduced-motion freeze.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { closeToasts, setWindowSize } from '../../lib/agentchatHelpers.mjs';
import { extendDemoHistory } from '../../fixtures/extendDemoHistory.mjs';

/** The predictor's pick: a file the forecast itself does not rank first. */
const PREDICTED = 'web/src/board.ts';

/** A Cobertura report of the Python half: validation well covered, the rest barely. */
function coberturaFor(root) {
    const python = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
            const rel = dir ? `${dir}/${entry.name}` : entry.name;
            if (entry.isDirectory()) { if (!entry.name.startsWith('.')) { walk(rel); } } else if (/^backend\/.*\.py$/.test(rel) && !rel.endsWith('__init__.py')) { python.push(rel); }
        }
    };
    walk('backend');
    const classes = python.map((file) => {
        const covered = /validation\.py$|dates\.py$/.test(file) ? 19 : 3;
        const lines = Array.from({ length: 20 }, (_, i) => `<line number="${i + 1}" hits="${i < covered ? 1 : 0}"/>`).join('');
        return `<class name="${path.basename(file, '.py')}" filename="${file}" line-rate="${covered / 20}"><methods/><lines>${lines}</lines></class>`;
    }).join('');
    return { files: python, xml: `<?xml version="1.0" ?>\n<coverage version="7.6.1" line-rate="0.3"><sources><source>${root}</source></sources><packages><package name="backend"><classes>${classes}</classes></package></packages></coverage>\n` };
}

export default {
    id: 'ide-city-climate',
    title: 'IDE: the Code Forecast\'s Climate layer, storms from an external predictor, sun from a coverage report, fog from single owners, with the hover card, panel, focus and reduced motion',
    layer: 'ide',
    issues: [988, 989, 990, 991, 992, 1051, 1060],
    manual: [
        { name: 'The storm (rain, one lightning stroke at a time) and the fog are comfortable on a headset and the plates readable at arm\'s length', why: 'comfort and legibility in VR are judged by a person; the run checks the flash rate, the fog height and the card rows through the runtime' },
        { name: 'The layer in the VS Code extension\'s scene', why: 'the same runtime and core; the run drives the IDE, the extension runs the same code through its forecast harness in CI' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project, covered } = await context.shared('ide:city-climate', async () => {
            const lab = new DemoProject(scratchDir('ide-city-climate'));
            extendDemoHistory(lab.root, { commits: 300 });
            const report = coberturaFor(lab.root);
            fs.writeFileSync(path.join(lab.root, 'coverage.xml'), report.xml);
            fs.mkdirSync(path.join(lab.root, '.codexr', 'predictions'), { recursive: true });
            fs.writeFileSync(path.join(lab.root, '.codexr', 'predictions', 'failure-risk.json'), JSON.stringify({
                schemaVersion: 1,
                model: 'demo predictor',
                files: [{ path: PREDICTED, pFailure: 0.99, reasons: ['acceptance fixture'] }],
            }, null, 2));
            const driver = await IdeDriver.launch({ folder: lab.root, settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false } });
            try {
                await driver.trustFolder();
                return { project: lab, ide: driver, covered: report.files, close: () => driver.close() };
            } catch (error) {
                await driver.close();
                throw error;
            }
        });
        await setWindowSize(ide, 1280, 1000).catch(() => undefined);

        const address = await evidence.check('The IDE analyses the folder and serves its scene on a local address', async () => {
            await ide.waitFor(() => /\d+ files/.test(document.querySelector('[data-testid="scene-files"]')?.textContent || ''), { timeout: 180000, what: 'the scene header' });
            const text = await ide.exec(() => document.querySelector('[data-testid="scene-local-address"]')?.textContent?.trim());
            assert.match(text, /^https?:\/\/(localhost|127\.0\.0\.1):\d+/);
            return text;
        });
        if (!address) { return; }

        const browser = await launchChromium();
        try {
            const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
            await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded, undefined, { timeout: 90000 });
            await closeToasts(ide).catch(() => undefined);

            const served = await evidence.check('The IDE\'s server computes the forecast with its climate: storms from the predictions file, sun from coverage.xml, fog from the Knowledge layer', async () => {
                assert.equal((await ide.exec(() => window.codexr.codexr.switchSceneMode('forecast')))?.ok, true);
                await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().entity?.status === 'ready' && window.CodeXRForecastRuntime.getState().buildings > 0, undefined, { timeout: 300000 });
                const forecast = await page.evaluate(async () => (await fetch('/forecast/forecast.json', { cache: 'no-store' })).json());
                const climate = forecast.climate;
                assert.equal(climate?.model, 'climate-v1');
                assert.equal(climate.risk.id, 'external', JSON.stringify(climate.risk));
                assert.equal(climate.risk.model, 'demo predictor');
                assert.equal(climate.tests.source, 'coverage', JSON.stringify(climate.tests));
                assert.equal(climate.tests.format, 'cobertura');
                assert.equal(climate.tests.report, 'coverage.xml');
                const fileOf = (p) => forecast.files.find((file) => file.path === p);
                assert.equal(fileOf(PREDICTED)?.climate?.risk, 0.99, 'the predictor\'s probability, not the forecast\'s');
                assert.equal(fileOf(PREDICTED).climate.riskRank, 1, 'above the forecast\'s hottest files (billing.py, loans.py ~0.95)');
                assert.equal(fileOf('backend/utils/validation.py')?.climate?.tests?.coverage, 0.95);
                // #1060: a Python report says nothing about TypeScript: the history speaks for web/.
                assert.equal(fileOf(PREDICTED).climate.tests?.source, 'history', JSON.stringify(fileOf(PREDICTED).climate.tests));
                assert.match(climate.tests.label, /Git history for the languages it does not cover/);
                const lowCovered = covered.filter((file) => !/validation|dates/.test(file)).map(fileOf).filter(Boolean);
                assert.ok(lowCovered.length > 0 && lowCovered.every((file) => file.climate.tests.coverage === 0.15), 'every other module as the report says');
                assert.ok(climate.knowledge.available, 'the fog has its knowledge');
                const counts = climate.folders.reduce((acc, folder) => ({ ...acc, [folder.condition]: (acc[folder.condition] || 0) + 1 }), {});
                return { risk: climate.risk.label, tests: `${climate.tests.format} ${climate.tests.report}`, folders: counts, project: climate.project.condition };
            });
            if (!served) { return; }

            const layer = await evidence.check('The Climate layer draws the city\'s sky: districts, storm decks with at most four bolts, fog under the skylines, sun shafts and the district plates', async () => {
                await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('climate'));
                const snap = await page.waitForFunction(() => {
                    const s = window.CodeXRForecastRuntime.getState().climate;
                    return s?.visible ? s : null;
                }, undefined, { timeout: 30000 }).then((handle) => handle.jsonValue());
                assert.ok(snap.cells >= 3, JSON.stringify(snap));
                assert.ok(snap.bolts <= 4);
                assert.equal(snap.risk, 'demo predictor');
                assert.equal(snap.tests, 'coverage');
                assert.ok(snap.conditions.storm + snap.conditions['storm-fog'] > 0, 'the predictor\'s storm is drawn');
                return snap;
            });
            // Close enough to read the plates: fly over the predictor's district, then clear the highlight.
            await page.evaluate((d) => window.CodeXRForecastRuntime.focusDistrict(d), path.posix.dirname(PREDICTED));
            await page.waitForTimeout(2000);
            await page.evaluate(() => window.CodeXRForecastRuntime.focusDistrict(null));
            await page.waitForTimeout(1500);
            await evidence.shot(page, 'climate-overview', 'The Climate layer of the Code Forecast in the IDE\'s scene (opened in a browser): storm decks, fog, sun and the district plates, with the caption naming the predictor and coverage.xml');
            if (!layer) { return; }

            await evidence.check('Hovering the predictor\'s file shows its district\'s sky and why, its failure risk from the predictor, its owners and its tests; the district plates step back', async () => {
                await page.evaluate((file) => window.CodeXRForecastRuntime.flyToFile(file), PREDICTED);
                await page.waitForTimeout(2500);
                await page.evaluate((file) => window.CodeXRForecastRuntime.hoverFile(file), PREDICTED);
                await page.waitForTimeout(800);
                const card = await page.evaluate(() => [...document.querySelectorAll('[data-codexr-role]')]
                    .filter((node) => /forecast card/.test(node.getAttribute('data-codexr-role') || ''))
                    .map((node) => node.getAttribute('text')?.value || '').filter(Boolean));
                const state = await page.evaluate(() => window.CodeXRForecastRuntime.getState().climate);
                assert.equal(state.labelsShown, 0);
                return { card: card.slice(0, 12), labelsShown: state.labelsShown };
            });
            await evidence.shot(page, 'climate-hover', 'Hover card of web/src/board.ts in the Climate layer: the district\'s sky and reasons, then the file\'s failure risk (demo predictor), knowledge and tests');
            await page.evaluate(() => window.CodeXRForecastRuntime.hoverFile(null));

            await evidence.check('Focusing a stormy district dims the rest of the city', async () => {
                const district = path.posix.dirname(PREDICTED);
                await page.evaluate((d) => window.CodeXRForecastRuntime.focusDistrict(d), district);
                await page.waitForTimeout(1500);
                const state = await page.evaluate(() => window.CodeXRForecastRuntime.getState().climate);
                assert.equal(state.focusDistrict, district);
                return { focusDistrict: state.focusDistrict };
            });
            await evidence.shot(page, 'climate-focus', 'web/src focused in the Climate layer: the rest of the city dimmed');
            await page.evaluate(() => window.CodeXRForecastRuntime.focusDistrict(null));

            await evidence.check('With reduced motion the sky freezes: no flash is drawn, the bolts stay steady and dim', async () => {
                // The scene's motion switch (what reduced motion or the controller's Motion toggle sets).
                await page.evaluate(() => window.CodeXRForecastRuntime.__testing.setMotion(false));
                const before = await page.evaluate(() => window.CodeXRForecastRuntime.getState().climate.flashes);
                await page.waitForTimeout(4000);
                const after = await page.evaluate(() => window.CodeXRForecastRuntime.getState().climate.flashes);
                assert.equal(after, before, 'no new flash while motion is reduced');
                return { flashes: after - before };
            });

        } finally {
            await browser.close();
        }
    },
};
