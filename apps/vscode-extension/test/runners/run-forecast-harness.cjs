/**
 * Code Forecast harness runner (#618): serves the extension folder, opens
 * test/manual/forecast-harness.html in Playwright Chromium and checks that
 * the weather city builds from the sample forecast (the real forecast of the
 * Code-XR repository, trimmed): one building per file, storms with bolts
 * that flash, rain that falls, the top-10 plates, the hover card, the panel,
 * reduced motion and the error path. Takes screenshots on the way.
 *
 *   node test/runners/run-forecast-harness.cjs            run the scenario
 *   node test/runners/run-forecast-harness.cjs --serve    only serve the page
 *   node test/runners/run-forecast-harness.cjs --video    also record a short webm of the storm
 *
 * Screenshots go to $FORECAST_SHOT_DIR when set, else
 * output/forecast-harness/screenshots.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launchHarnessChromium, VENDOR } = require('../helpers/harnessBrowser.cjs');
const { readFlight, waitForFlightEnd, assertFramed, assertHandBack } = require('../helpers/cameraFlightHarness.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const samplePath = path.join(projectRoot, 'test', 'manual', 'forecast', 'sample-dataset.json');
const outputRoot = path.join(projectRoot, 'output', 'forecast-harness');
const screenshotRoot = process.env.FORECAST_SHOT_DIR
    ? path.resolve(process.env.FORECAST_SHOT_DIR)
    : path.join(outputRoot, 'screenshots');

const CONTENT_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
};

function createServer() {
    return http.createServer((request, response) => {
        const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
        const filePath = path.normalize(path.join(projectRoot, decodeURIComponent(requestUrl.pathname)));
        if (!filePath.startsWith(projectRoot) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
            response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            response.end('not found');
            return;
        }
        response.writeHead(200, {
            'content-type': CONTENT_TYPES[path.extname(filePath)] || 'application/octet-stream',
            'cache-control': 'no-store',
        });
        fs.createReadStream(filePath).pipe(response);
    });
}

function listen(server) {
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function snapshot(page) {
    return page.evaluate(() => window.CodeXRForecastHarness.snapshot());
}

async function waitFor(page, predicate, arg, timeout = 20000) {
    await page.waitForFunction(predicate, arg, { timeout, polling: 100 });
}

async function shot(page, name) {
    const file = path.join(screenshotRoot, `${name}.png`);
    await page.screenshot({ path: file });
    console.log(`[forecast-harness] screenshot ${file}`);
}

async function routeFonts(page) {
    await page.route(/cdn\.aframe\.io\/fonts\/Roboto-msdf\.(json|png)/, (route) => {
        const name = route.request().url().endsWith('.png') ? 'Roboto-msdf.png' : 'Roboto-msdf.json';
        return route.fulfill({ path: path.join(VENDOR, 'fonts', name) });
    });
}

async function openPage(browser, port, query = '', contextOptions = {}) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, ...contextOptions });
    const page = await context.newPage();
    const logFile = path.join(outputRoot, 'browser-console.log');
    page.on('console', (message) => fs.appendFileSync(logFile, `${message.type()}: ${message.text()}\n`, 'utf8'));
    page.on('pageerror', (error) => fs.appendFileSync(logFile, `pageerror: ${error.message}\n${error.stack || ''}\n`, 'utf8'));
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/forecast-harness.html?bust=${Date.now()}${query}`, { waitUntil: 'domcontentloaded' });
    return { page, context };
}

/** Waits for a storm to be mid-flash (the bolt lit), then lets the frame land. */
async function waitForFlash(page) {
    await waitFor(page, () => {
        const view = window.CodeXRForecastRuntime.__testing.getView();
        return !!view && view.weather.cells.some((cell) => cell.kind === 'storm' && cell.bolt && cell.bolt.visible && cell.bolt.material.opacity > 0.8);
    }, null, 15000);
}

async function runScenario(browser, port) {
    const sample = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
    const { page, context } = await openPage(browser, port);
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0);
    await page.evaluate(() => window.CodeXRForecastHarness.hideControls());
    await page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    await sleep(900);

    let state = await snapshot(page);
    assert.ok(state.sent.includes('forecast-run'), 'activation asks the server for a forecast');
    assert.deepEqual(state.modeOptions.at(-1), { id: 'forecast', disabled: false, color: '#38bdf8' }, 'enabled once capabilities.forecast arrives');
    assert.equal(state.panel, true, 'the controller view is registered');
    assert.equal(state.files, sample.files.length);
    assert.equal(state.buildings, sample.files.length, 'one instanced building per file');
    assert.ok(state.districts > 5, 'folders become district plates');
    const storms = sample.files.filter((file) => file.weather === 'storm').length;
    assert.ok(storms > 0, 'the sample has storms');
    assert.equal(state.weather.cells.storm, storms, 'one storm cell per storm file');
    assert.equal(state.weather.bolts, storms, 'one bolt per storm');
    assert.ok(state.weather.drops > 100, 'rain falls under rain and storm cells');
    assert.equal(state.weather.sun, true);
    assert.equal(state.labels.length, 6, 'the top six carry name plates');
    assert.match(state.labels[0], /^#1 /);
    assert.equal(state.hint, '');
    assert.equal(state.target, 'fix');
    await waitForFlash(page);
    await shot(page, '01-overview-fix-risk');

    // Rain moves: the drop positions change between two frames.
    const before = await page.evaluate(() => Array.from(window.CodeXRForecastRuntime.__testing.getView().rainPositions.slice(0, 12)));
    await sleep(250);
    const after = await page.evaluate(() => Array.from(window.CodeXRForecastRuntime.__testing.getView().rainPositions.slice(0, 12)));
    assert.notDeepEqual(before, after, 'the rain falls');
    state = await snapshot(page);
    assert.ok(state.weather.flashes > 0, 'lightning flashed');

    // Change risk: the colours and plates follow the other question.
    await page.evaluate(() => window.CodeXRForecastRuntime.setTarget('change'));
    await sleep(500);
    state = await snapshot(page);
    assert.equal(state.target, 'change');
    const topChange = sample.files.slice().sort((a, b) => a.rankChange - b.rankChange)[0];
    assert.ok(state.labels[0].includes(topChange.path.split('/').pop().slice(0, 12)), 'plate #1 is the top change risk');
    await shot(page, '02-overview-change-risk');
    await page.evaluate(() => window.CodeXRForecastRuntime.setTarget('fix'));

    // Storm close-up, mid-flash.
    const stormPath = await page.evaluate(() => window.CodeXRForecastHarness.storm(0));
    assert.ok(stormPath, 'a storm to look at');
    await sleep(400);
    await waitForFlash(page);
    await shot(page, '03-storm-closeup');

    // Hover card with the reasons.
    await page.evaluate((file) => window.CodeXRForecastRuntime.hoverFile(file), stormPath);
    await sleep(500);
    state = await snapshot(page);
    assert.ok(state.hoverIndex >= 0, 'the stormy building is hovered');
    const card = await page.evaluate(() => {
      const view = window.CodeXRForecastRuntime.__testing.getView();
      return { visible: view.card.el.getAttribute('visible'), title: view.card.title.getAttribute('value'), rows: view.card.rows.filter((row) => String(row.value.getAttribute('visible')) !== 'false').map((row) => row.value.getAttribute('value')) };
    });
    assert.notEqual(String(card.visible), 'false');
    assert.equal(card.title, stormPath.split('/').pop());
    assert.ok(card.rows.some((row) => /^\+\d/.test(row)), 'the card lists the reasons');
    await page.evaluate(() => {
      const view = window.CodeXRForecastRuntime.__testing.getView();
      const card = view.cardPosition;
      const target = { x: card.x, y: 0.935 + card.y - 0.25, z: -18 + card.z };
      window.CodeXRForecastHarness.lookAt({ x: target.x + 0.3, y: target.y + 0.35, z: target.z + 2.3 }, target);
    });
    await sleep(500);
    await shot(page, '04-hover-tooltip');
    await page.evaluate(() => window.CodeXRForecastRuntime.hoverFile(null));

    // The controller panel: top-10, back-test, training.
    await page.evaluate(() => window.CodeXRForecastHarness.camera('panel'));
    await sleep(600);
    const panelText = await page.evaluate(() => Array.from(document.querySelectorAll('#harnessControllerPanel a-text')).map((node) => node.getAttribute('value')).filter(Boolean));
    assert.ok(panelText.some((line) => /^Back-test: last \d windows held out/.test(line)), 'the back-test is shown');
    assert.ok(panelText.some((line) => /^Trained on \d+ commits/.test(line)), 'what it was trained on is shown');
    assert.ok(panelText.includes('Precision@10') && panelText.includes('AUC'), 'precision@10 and AUC are shown');
    await shot(page, '05-panel');

    // #635: a row of the top 10 flies the desktop camera to its building.
    const clickRow = (index) => page.evaluate((i) => {
        const rows = Array.from(document.querySelectorAll('.codexr-forecast-button')).filter((el) => Number(el.getAttribute('width')) === 5.9);
        rows[i].emit('click');
        return window.CodeXRForecastRuntime.getState().focusPath;
    }, index);
    await page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    await sleep(300);
    await shot(page, '07-fly-before');
    let flights = (await readFlight(page)).flights;
    const focused = await clickRow(0);
    assert.ok(focused, 'the row pins its file');
    const landed = await waitForFlightEnd(page, flights);
    assertFramed(landed, 'forecast top-10 row');
    const expected = await page.evaluate((file) => {
        const index = window.CodeXRForecastRuntime.__testing.getView().files.findIndex((f) => f.path === file);
        const b = window.CodeXRForecastRuntime.__testing.buildingWorldBounds(index);
        return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, z: (b.minZ + b.maxZ) / 2 };
    }, focused);
    assert.ok(Math.hypot(landed.target.x - expected.x, landed.target.y - expected.y, landed.target.z - expected.z) < 1e-6, 'the target is the pinned building');
    await sleep(400);
    await shot(page, '08-fly-after');
    await assertHandBack(page, () => clickRow(1), 'forecast row');
    // Unpinning a row (a second click on the row just pinned) does not fly anywhere.
    flights = (await readFlight(page)).flights;
    assert.equal(await clickRow(1), null, 'a second click unpins');
    assert.equal((await readFlight(page)).flights, flights, 'unpinning does not fly');
    // The voice / API entry point flies too.
    const viaApi = await page.evaluate((file) => window.CodeXRForecastRuntime.flyToFile(file), focused);
    assert.equal(viaApi.shown, true);
    assertFramed(await waitForFlightEnd(page, flights), 'forecast flyToFile');

    // Reduced motion: still rain, steady dim bolts.
    await page.evaluate(() => window.CodeXRForecastRuntime.__testing.setMotion(false));
    await page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    const still1 = await page.evaluate(() => Array.from(window.CodeXRForecastRuntime.__testing.getView().rainPositions.slice(0, 12)));
    await sleep(300);
    const still2 = await page.evaluate(() => Array.from(window.CodeXRForecastRuntime.__testing.getView().rainPositions.slice(0, 12)));
    assert.deepEqual(still1, still2, 'reduced motion: the rain stands still');
    const bolts = await page.evaluate(() => window.CodeXRForecastRuntime.__testing.getView().weather.cells.filter((cell) => cell.bolt).every((cell) => cell.bolt.visible && cell.bolt.material.opacity < 0.6));
    assert.ok(bolts, 'reduced motion: every bolt stays lit, dim');
    await sleep(300);
    await shot(page, '06-reduced-motion');
    // Reduced motion: a row click cuts straight to the building.
    const cutFlights = (await readFlight(page)).flights;
    await clickRow(2);
    const cut = await readFlight(page);
    assert.equal(cut.flights, cutFlights + 1);
    assert.equal(cut.reason, 'cut', 'reduced motion: a cut, not a flight');
    assert.ok(Math.hypot(cut.eye.x - cut.goal.px, cut.eye.y - cut.goal.py, cut.eye.z - cut.goal.pz) < 0.02, 'already there');
    await context.close();
}

async function runErrorScenario(browser, port) {
    const { page, context } = await openPage(browser, port, '&fail=' + encodeURIComponent('Code forecast learns from Git history, and this folder is not inside a Git repository.'));
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().hint === 'No forecast');
    const state = await snapshot(page);
    assert.equal(state.buildings, 0);
    assert.match(state.status, /not inside a Git repository/);
    await page.evaluate(() => window.CodeXRForecastHarness.hideControls());
    await page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    await sleep(500);
    await shot(page, '07-no-git');
    await context.close();
}

async function recordVideo(browser, port) {
    const videoDir = path.join(outputRoot, 'video');
    fs.rmSync(videoDir, { recursive: true, force: true });
    const { page, context } = await openPage(browser, port, '', { deviceScaleFactor: 1, viewport: { width: 1280, height: 720 }, recordVideo: { dir: videoDir, size: { width: 1280, height: 720 } } });
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0);
    await page.evaluate(() => window.CodeXRForecastHarness.hideControls());
    await page.evaluate(() => window.CodeXRForecastHarness.camera('wide'));
    await sleep(7000);
    await context.close();
    const file = fs.readdirSync(videoDir).find((name) => name.endsWith('.webm'));
    if (file) {
        const target = path.join(screenshotRoot, '08-weather.webm');
        fs.copyFileSync(path.join(videoDir, file), target);
        console.log(`[forecast-harness] video ${target}`);
    }
}

async function main() {
    const serveOnly = process.argv.includes('--serve');
    require('../manual/buildAssembledRuntimes.cjs').buildAssembledRuntimes();
    fs.mkdirSync(screenshotRoot, { recursive: true });
    fs.mkdirSync(outputRoot, { recursive: true });
    fs.writeFileSync(path.join(outputRoot, 'browser-console.log'), '', 'utf8');
    const server = createServer();
    const port = await listen(server);
    const url = `http://127.0.0.1:${port}/test/manual/forecast-harness.html`;
    try {
        if (serveOnly) {
            console.log(`[forecast-harness] serving ${url}`);
            await new Promise((resolve) => { process.on('SIGINT', resolve); process.on('SIGTERM', resolve); });
            return;
        }
        let chromium;
        try {
            ({ chromium } = require('playwright'));
        } catch {
            console.log(`[forecast-harness] Playwright is not installed; open ${url} with --serve.`);
            return;
        }
        const browser = await launchHarnessChromium(chromium);
        try {
            await runScenario(browser, port);
            await runErrorScenario(browser, port);
            if (process.argv.includes('--video')) { await recordVideo(browser, port); }
        } catch (error) {
            console.error(`[forecast-harness] failed; browser console in ${path.join(outputRoot, 'browser-console.log')}`);
            throw error;
        } finally {
            await browser.close();
        }
        console.log('[forecast-harness] all checks passed');
    } finally {
        server.close();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
