/**
 * Code Forecast harness runner (#618): serves the extension folder, opens
 * test/manual/forecast-harness.html in Playwright Chromium and checks that
 * the weather city builds from the sample forecast (the real forecast of the
 * Code-XR repository, trimmed): one building per file, storms with bolts
 * that flash, rain that falls, the top-10 plates, the hover card, the panel,
 * reduced motion, the Knowledge layer (#640), the pinned card never covering
 * the truck-factor banner on screen (#651, also from the close pose a fly-to
 * leaves), the Health card (#654), the Briefing tour (#646) and the error
 * path. FORECAST_FLY_TARGETS (default 8) sets how many fly-to poses the
 * close-range check flies to. Takes
 * screenshots on the way. FORECAST_DATASET=<file>.json (under
 * test/manual/forecast/) runs the Knowledge scenario on another dataset.
 *
 *   node test/runners/run-forecast-harness.cjs            run the scenario
 *   node test/runners/run-forecast-harness.cjs --serve    only serve the page
 *   node test/runners/run-forecast-harness.cjs --tour     only the Briefing tour
 *   node test/runners/run-forecast-harness.cjs --team     only the Team ghosts and the newcomer tour
 *   node test/runners/run-forecast-harness.cjs --lifecycle  only leaving / re-entering the mode
 *   node test/runners/run-forecast-harness.cjs --climate    only the City climate layer (#988)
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
const { emulateHeadset, exitHeadset, headsetStats } = require('../helpers/headsetEmulation.cjs');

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
// A flight eases frame by frame; a host rendering the 2x page in software runs
// at ~4 fps, where a 24-frame flight alone takes about 6 s.
const FLIGHT_TIMEOUT_MS = 30000;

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
    const landed = await waitForFlightEnd(page, flights, FLIGHT_TIMEOUT_MS);
    assertFramed(landed, 'forecast top-10 row');
    // The pinned building and its whole card are in the frame (#923: framing
    // the building alone left the card cut off at the top of the screen).
    await sleep(400);
    const framed = await page.evaluate((file) => {
        const T = window.AFRAME.THREE;
        const view = window.CodeXRForecastRuntime.__testing.getView();
        const index = view.files.findIndex((f) => f.path === file);
        const camera = document.querySelector('a-scene').camera;
        camera.updateMatrixWorld(true);
        const b = window.CodeXRForecastRuntime.__testing.buildingWorldBounds(index);
        const points = [new T.Vector3((b.minX + b.maxX) / 2, b.maxY, (b.minZ + b.maxZ) / 2)];
        const back = view.card.el.querySelector('a-plane').getObject3D('mesh');
        back.updateMatrixWorld(true);
        const { width, height } = back.geometry.parameters;
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([x, y]) => points.push(new T.Vector3(x * width / 2, y * height / 2, 0).applyMatrix4(back.matrixWorld)));
        const ndc = points.map((point) => point.project(camera));
        return { pinned: view.cardIndex === index, inside: ndc.every((p) => Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 && p.z < 1), ndc: ndc.map((p) => [p.x.toFixed(2), p.y.toFixed(2)]) };
    }, focused);
    assert.ok(framed.pinned && framed.inside, `the fly-to frames the pinned building and its whole card: ${JSON.stringify(framed)}`);
    await shot(page, '08-fly-after');
    await assertHandBack(page, () => clickRow(1), 'forecast row');
    // Unpinning a row (a second click on the row just pinned) does not fly anywhere.
    flights = (await readFlight(page)).flights;
    assert.equal(await clickRow(1), null, 'a second click unpins');
    assert.equal((await readFlight(page)).flights, flights, 'unpinning does not fly');
    // The voice / API entry point flies too.
    const viaApi = await page.evaluate((file) => window.CodeXRForecastRuntime.flyToFile(file), focused);
    assert.equal(viaApi.shown, true);
    assertFramed(await waitForFlightEnd(page, flights, FLIGHT_TIMEOUT_MS), 'forecast flyToFile');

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

/** Colour of building `index` as the instanced mesh holds it (hex). */
async function buildingColor(page, index) {
    return page.evaluate((i) => {
        const view = window.CodeXRForecastRuntime.__testing.getView();
        const color = view.color.clone();
        view.buildings.getColorAt(i, color);
        return '#' + color.getHexString();
    }, index);
}

/**
 * The Knowledge layer (#640): owner colours, the truck-factor banner, the
 * hover card with owners and shares, the panel, the author highlight, the
 * ghosts of orphaned files (synthetic: the Code-XR sample has none), and
 * the way back to the weather.
 */
async function runKnowledgeScenario(browser, port) {
    const sample = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
    const knowledge = sample.knowledge;
    assert.ok(knowledge && knowledge.authors.length > 0, 'the sample carries the Knowledge layer');
    const { page, context } = await openPage(browser, port, process.env.FORECAST_DATASET ? `&dataset=${process.env.FORECAST_DATASET}` : '');
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0);
    await page.evaluate(() => window.CodeXRForecastHarness.hideControls());
    await page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('knowledge'));
    await sleep(700);
    let state = await snapshot(page);
    assert.equal(state.layer, 'knowledge');
    assert.equal(state.knowledge.available, true);
    assert.equal(state.knowledge.weatherVisible, false, 'the weather is hidden');
    assert.equal(state.knowledge.ghostsVisible, true);
    const dataset = process.env.FORECAST_DATASET ? null : sample;
    if (dataset) {
        assert.equal(state.knowledge.ghosts, sample.files.filter((file) => file.knowledge.orphaned).length, 'one ghost per orphaned file');
        assert.ok(state.knowledge.legend.includes(knowledge.authors[0].initials), 'the legend names owners by initials');
        const first = sample.files.findIndex((file) => !file.knowledge.orphaned && file.knowledge.main === 0);
        assert.equal(await buildingColor(page, first), (await page.evaluate(() => window.CodeXRForecastRuntime.__testing.OWNER_PALETTE[0])).toLowerCase(), 'owner colour');
    }
    assert.match(state.knowledge.banner, /^Truck factor \d+ \| (If .+ left, \d+% of files would have no active owner\.|\d+% of files already have no active owner)/);
    assert.ok(!/@/.test(state.knowledge.banner), 'no email in the scene');
    await page.evaluate(() => {
        // Frame the city and the banner behind it.
        window.CodeXRForecastHarness.lookAt({ x: 0.2, y: 3.0, z: -12.9 }, { x: 0.15, y: 1.45, z: -18.2 });
    });
    await sleep(500);
    await shot(page, '09-knowledge-city');

    // Hover: owners and shares.
    const shared = (dataset || { files: [] }).files.find((file) => file.knowledge && file.knowledge.owners.length >= 2 && file.knowledge.owners[1].share >= 0.2 && file.loc > 120)
        || (dataset || { files: [] }).files.find((file) => file.knowledge && file.knowledge.owners.length >= 2);
    const hoverPath = shared ? shared.path : await page.evaluate(() => window.CodeXRForecastRuntime.__testing.getView().files.find((file) => file.knowledge && file.knowledge.owners.length >= 2)?.path);
    if (hoverPath) {
        await page.evaluate((file) => window.CodeXRForecastRuntime.hoverFile(file), hoverPath);
        await sleep(400);
        const card = await page.evaluate(() => {
            const view = window.CodeXRForecastRuntime.__testing.getView();
            return view.card.rows.filter((row) => String(row.value.getAttribute('visible')) !== 'false').map((row) => [row.label.getAttribute('value'), row.value.getAttribute('value')]);
        });
        assert.equal(card[0][0], 'Owners');
        assert.match(card[0][1], /^\S+\s+(\d+%|<1%) of recent commits|no recent commits/);
        assert.ok(card.some(([label]) => label === 'Knowledge'), 'the card says how concentrated the knowledge is');
        await page.evaluate(() => {
            const view = window.CodeXRForecastRuntime.__testing.getView();
            const pos = view.cardPosition;
            const target = { x: pos.x, y: 0.935 + pos.y - 0.25, z: -18 + pos.z };
            window.CodeXRForecastHarness.lookAt({ x: target.x + 0.3, y: target.y + 0.35, z: target.z + 2.3 }, target);
        });
        await sleep(500);
        await shot(page, '10-knowledge-hover');
        await page.evaluate(() => window.CodeXRForecastRuntime.hoverFile(null));
    }

    // The panel: owners by files, the truck factor, the method.
    await page.evaluate(() => window.CodeXRForecastHarness.camera('panel'));
    await sleep(600);
    const panelText = await page.evaluate(() => Array.from(document.querySelectorAll('#harnessControllerPanel a-text')).map((node) => node.getAttribute('value')).filter(Boolean));
    assert.ok(panelText.some((line) => /^Truck factor \d+: /.test(line)), 'the truck factor is in the panel');
    assert.ok(panelText.includes('One active owner') && panelText.includes('Orphaned files'));
    assert.ok(panelText.some((line) => /^Degree of authorship/.test(line)));
    await shot(page, '11-knowledge-panel');

    // Names on request; an author highlighted.
    await page.evaluate(() => window.CodeXRForecastRuntime.setShowNames(true));
    state = await snapshot(page);
    assert.equal(state.showNames, true);
    if (dataset) { assert.ok(state.knowledge.legend.includes(knowledge.authors[0].name.slice(0, 22))); }
    // #664: the scene's text font has the accents: "Adrián" is printed as written, in 3D.
    const accented = (dataset ? knowledge.authors : []).find((author) => /[^\x00-\x7f]/.test(author.name));
    if (accented) {
        assert.equal(await page.evaluate(() => window.CodeXRTextFont.isInstalled()), true, 'the text font is A-Frame\'s default');
        const drawn = await page.evaluate(() => [...document.querySelectorAll('a-text, [text]')].map((el) => (el.getAttribute('text') || {}).value || el.getAttribute('value')).filter(Boolean).join(' | '));
        assert.ok(drawn.includes(accented.name.split(' ')[0]), `an accented author name is drawn as written (${accented.name})`);
        await page.evaluate(() => window.CodeXRForecastHarness.lookAt({ x: 0.2, y: 3.0, z: -12.9 }, { x: 0.15, y: 1.45, z: -18.2 }));
        await sleep(500);
        await shot(page, '15-knowledge-names-accents');
    }
    await page.evaluate(() => window.CodeXRForecastRuntime.setShowNames(false));
    await page.evaluate(() => window.CodeXRForecastRuntime.focusAuthor(1));
    await page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    await sleep(500);
    if (dataset && knowledge.authors.length > 1) {
        const other = sample.files.findIndex((file) => !file.knowledge.owners.some((owner) => owner.author === 1 && owner.significant));
        assert.notEqual(await buildingColor(page, other), (await page.evaluate(() => window.CodeXRForecastRuntime.__testing.OWNER_PALETTE[0])).toLowerCase(), 'files the author does not know are dimmed');
    }
    await shot(page, '12-knowledge-focus-author');
    await page.evaluate(() => window.CodeXRForecastRuntime.focusAuthor(null));

    if (dataset && knowledge.authors.length > 1) {
        // Synthetic departure: the second author left, the files they own are orphaned.
        const orphaned = await page.evaluate((raw) => {
            const copy = JSON.parse(JSON.stringify(raw));
            copy.knowledge.authors[1].active = false;
            let count = 0;
            copy.files.forEach((file) => {
                if (file.knowledge.main === 1) { file.knowledge.orphaned = true; count += 1; }
            });
            copy.knowledge.truckFactor = { value: 0, authors: [], orphanedShare: count / copy.files.length, classic: { value: 1, authors: [0] } };
            window.CodeXRForecastRuntime.applyDataset(window.CodeXRForecastRuntime.__testing.normalizeDataset(copy));
            return count;
        }, sample);
        await sleep(600);
        state = await snapshot(page);
        assert.equal(state.layer, 'knowledge', 'a new dataset keeps the layer');
        assert.equal(state.knowledge.ghosts, orphaned);
        assert.ok(orphaned > 0);
        assert.match(state.knowledge.banner, /^Truck factor 0 \| \d+% of files already have no active owner/);
        await shot(page, '13-knowledge-ghosts-synthetic');
    }

    // Back to the weather: the sky returns, the ghosts and the banner go.
    await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('weather'));
    await sleep(400);
    state = await snapshot(page);
    assert.equal(state.knowledge.weatherVisible, true);
    assert.equal(state.knowledge.ghostsVisible, false);
    assert.equal(state.knowledge.banner, '');
    const before = await page.evaluate(() => Array.from(window.CodeXRForecastRuntime.__testing.getView().rainPositions.slice(0, 12)));
    await sleep(250);
    const after = await page.evaluate(() => Array.from(window.CodeXRForecastRuntime.__testing.getView().rainPositions.slice(0, 12)));
    assert.notDeepEqual(before, after, 'the rain falls again');
    await context.close();
}

// ---- City climate (#988) ---------------------------------------------------------

/** Rows of the file card as [label, value] pairs. */
async function cardRows(page) {
    return page.evaluate(() => {
        const view = window.CodeXRForecastRuntime.__testing.getView();
        return view.card.rows.filter((row) => String(row.value.getAttribute('visible')) !== 'false').map((row) => [row.label.getAttribute('value'), row.value.getAttribute('value')]);
    });
}

/** Points the camera at a district of the Climate layer from the front of the table. */
async function lookAtDistrict(page, districtPath, distance = 1.7) {
    await page.evaluate(({ districtPath, distance }) => {
        const testing = window.CodeXRForecastRuntime.__testing;
        const cell = testing.getView().climateCells.find((entry) => entry.district.path === districtPath);
        const d = cell.district;
        const top = cell.deck ? cell.deck.y : (cell.tops ? cell.tops.max : 0.3);
        const target = { x: d.x, y: 0.935 + top * 0.6, z: -18 + testing.CITY.z + d.z };
        window.CodeXRForecastHarness.lookAt({ x: target.x + 0.35, y: target.y + distance * 0.45, z: target.z + distance }, target);
    }, { districtPath, distance });
}

async function runClimateScenario(browser, port) {
    const sample = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
    assert.ok(sample.climate && sample.climate.folders.length > 0, 'the sample carries the city climate');
    const { page, context } = await openPage(browser, port);
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0);
    await page.evaluate(() => window.CodeXRForecastHarness.hideControls());
    await page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('climate'));
    await sleep(800);
    let state = await snapshot(page);
    assert.equal(state.layer, 'climate');
    assert.equal(state.climate.available, true);
    assert.equal(state.climate.visible, true, 'the climate sky is shown');
    assert.equal(state.knowledge.weatherVisible, false, 'the forecast weather is hidden');
    assert.equal(state.knowledge.ghostsVisible, false);
    assert.ok(state.climate.cells >= 5 && state.climate.cells <= 64, `a readable number of districts (${state.climate.cells})`);
    const counts = state.climate.conditions;
    const stormy = counts.storm + counts['storm-fog'];
    assert.ok(stormy + counts.fog + counts.sun > 0, 'the sample has weather to show');
    assert.equal(state.climate.bolts, Math.min(4, stormy), 'one bolt per storm district, at most four');
    assert.ok(state.climate.fogPuffs > 0 === (counts.fog + counts['storm-fog'] > 0), 'fog banks only over foggy districts');
    assert.equal(state.climate.shafts, counts.sun, 'one light shaft per sunny district');
    assert.ok(state.labels.length > 0 && state.labels.every((label) => /\s-\s+(Storm in fog|Storm|Fog|Sun)$/.test(label)), `district plates name the sky: ${state.labels.join(' | ')}`);
    assert.equal(state.hint, '');

    // The fog never rises above the district's own skyline (comfort in a headset).
    const fogCheck = await page.evaluate(() => {
        const view = window.CodeXRForecastRuntime.__testing.getView();
        return view.climate.fogPuffs.every((puff) => puff.y <= puff.cell.tops.max + 1e-6);
    });
    assert.equal(fogCheck, true, 'fog stays under the skyline');
    // The district plates go through the shared label placer: none covers another as the viewer sees it (#1071).
    const plates = await page.evaluate(() => {
        const view = window.CodeXRForecastRuntime.__testing.getView();
        view.placer.settle();
        return view.placer.snapshot().filter((entry) => entry.id.startsWith('climate-plate-'));
    });
    assert.equal(plates.length, state.labels.length, `every plate shown is placed (${plates.length})`);
    assert.ok(plates.every((entry) => entry.overlaps === 0), `no district plate covers another: ${JSON.stringify(plates)}`);
    if (stormy) {
        // Polled every frame: a soft stroke lasts 260 ms, a few frames in a software renderer.
        await page.waitForFunction(() => {
            const view = window.CodeXRForecastRuntime.__testing.getView();
            return !!view.climate.flashCell && view.climate.flashCell.bolt.material.opacity > 0.5;
        }, null, { timeout: 20000, polling: 'raf' });
    }
    await shot(page, '50-climate-overview');

    // Lightning stays far under three flashes a second for the whole sky (WCAG 2.3.1).
    if (stormy) {
        const before = (await snapshot(page)).climate.flashes;
        await sleep(6000);
        const after = (await snapshot(page)).climate.flashes;
        assert.ok(after - before <= Math.ceil(6000 / 1400) + 1, `at most one flash every 1.4 s (${after - before} in 6 s)`);
        console.log(`[forecast-harness] climate flashes in 6 s: ${after - before}`);
    }

    // The layer's own script cost per frame (decks, rain, fog, lightning; flashes included).
    const cost = await page.evaluate(() => window.CodeXRForecastRuntime.__testing.profileClimate(1200));
    console.log(`[forecast-harness] climate script per frame: ${cost.msPerFrame.toFixed(3)} ms over ${cost.frames} frames, ${cost.flashes} flashes`);
    assert.ok(cost.flashes >= 5, 'the profile covers flashes');
    assert.ok(cost.msPerFrame < 1, `the climate layer costs under 1 ms of script a frame (${cost.msPerFrame.toFixed(3)} ms)`);

    // A close look and the hover card of a district of each kind.
    const picks = await page.evaluate(() => {
        const view = window.CodeXRForecastRuntime.__testing.getView();
        const sourceFile = (cell) => view.files.find((entry) => entry.path.startsWith(cell.district.path + '/') && entry.climate && !entry.climate.isTest);
        const pick = (kinds) => {
            const cell = view.climateCells.filter((entry) => entry.climate && kinds.includes(entry.condition) && sourceFile(entry))
                .sort((a, b) => b.district.w * b.district.d - a.district.w * a.district.d)[0];
            return cell ? { district: cell.district.path, file: sourceFile(cell).path, condition: cell.condition } : null;
        };
        return { storm: pick(['storm', 'storm-fog']), fog: pick(['fog']), sun: pick(['sun']) };
    });
    let n = 51;
    for (const kind of ['storm', 'fog', 'sun']) {
        const pick = picks[kind];
        if (!pick) { continue; }
        await page.evaluate((file) => window.CodeXRForecastRuntime.hoverFile(file), pick.file);
        await lookAtDistrict(page, pick.district);
        await sleep(700);
        const card = await cardRows(page);
        assert.equal(card[0][0], 'District');
        assert.ok(card[0][1].endsWith({ storm: 'Storm', 'storm-fog': 'Storm in fog', fog: 'Fog', sun: 'Sun' }[pick.condition]), card[0][1]);
        assert.equal(card[1][0], 'Why');
        assert.ok(card.some(([label]) => label === 'Failure risk') && card.some(([label]) => label === 'Knowledge') && card.some(([label]) => label === 'Tests'));
        assert.equal((await snapshot(page)).climate.labelsShown, 0, 'the district plates step back while a file card is up');
        await shot(page, `${n}-climate-${kind}`);
        n += 1;
        await page.evaluate(() => window.CodeXRForecastRuntime.hoverFile(null));
    }

    // The panel: districts by urgency, sources named.
    await page.evaluate(() => window.CodeXRForecastHarness.camera('panel'));
    await sleep(600);
    const panelText = await page.evaluate(() => Array.from(document.querySelectorAll('#harnessControllerPanel a-text')).map((node) => node.getAttribute('value')).filter(Boolean));
    assert.ok(panelText.some((line) => /^Project: (Storm in fog|Storm|Fog|Sun|Fair)/.test(line)), 'the project sky heads the panel');
    assert.ok(panelText.some((line) => /^Storms: /.test(line)) && panelText.some((line) => /^Sun: /.test(line)), 'the panel names both sources');
    assert.ok(panelText.includes('Storm districts') && panelText.includes('Fog districts') && panelText.includes('Sunny districts'));
    await shot(page, '54-climate-panel');

    // A district picked from the panel: the rest of the city dims.
    const focus = picks.storm || picks.fog || picks.sun;
    await page.evaluate((district) => window.CodeXRForecastRuntime.focusDistrict(district), focus.district);
    await page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    await sleep(500);
    state = await snapshot(page);
    assert.equal(state.climate.focusDistrict, focus.district);
    const dim = await page.evaluate((district) => {
        const view = window.CodeXRForecastRuntime.__testing.getView();
        const inside = view.files.findIndex((file) => file.path.startsWith(district + '/'));
        const outside = view.files.findIndex((file) => !file.path.startsWith(district + '/'));
        const color = (index) => { const c = new window.AFRAME.THREE.Color(); view.buildings.getColorAt(index, c); return c.r + c.g + c.b; };
        return { inside: color(inside), outside: color(outside) };
    }, focus.district);
    assert.ok(dim.outside < dim.inside, 'the rest of the city is dimmed');
    await shot(page, '55-climate-focus-district');
    await page.evaluate(() => window.CodeXRForecastRuntime.focusDistrict(null));

    // Reduced motion: the sky stands still, bolts steady and dim.
    await page.evaluate(() => window.CodeXRForecastRuntime.__testing.setMotion(false));
    const frozen = await page.evaluate(async () => {
        const view = window.CodeXRForecastRuntime.__testing.getView();
        const read = () => Array.from(view.climateRainPositions.slice(0, 12)).concat(Array.from(view.climateFog.instanceMatrix.array.slice(12, 15)));
        const a = read();
        await new Promise((resolve) => setTimeout(resolve, 400));
        const b = read();
        return { same: a.every((value, i) => value === b[i]), bolts: view.climate.storms.filter((cell) => cell.bolt).map((cell) => [cell.bolt.visible, cell.bolt.material.opacity]) };
    });
    assert.equal(frozen.same, true, 'rain and fog stand still with reduced motion');
    assert.ok(frozen.bolts.every(([visible, opacity]) => visible && opacity === 0.5), 'steady dim bolts');
    await shot(page, '56-climate-reduced-motion');
    await page.evaluate(() => window.CodeXRForecastRuntime.__testing.setMotion(true));

    // A dataset from before the climate: the layer explains itself instead of failing.
    await page.evaluate((raw) => {
        const copy = JSON.parse(raw);
        delete copy.climate;
        copy.files.forEach((file) => { delete file.climate; });
        copy.revision = 99;
        window.CodeXRForecastRuntime.applyDataset(window.CodeXRForecastRuntime.__testing.normalizeDataset(copy));
    }, JSON.stringify(sample));
    await sleep(400);
    state = await snapshot(page);
    assert.equal(state.layer, 'climate');
    assert.equal(state.climate.available, false);
    assert.equal(state.climate.cells > 0, true, 'the districts are still cut');
    const caption = await page.evaluate(() => window.CodeXRForecastRuntime.__testing.getView().captionSub.getAttribute('value'));
    assert.match(caption, /predates the city climate/);

    // Back to the weather: the climate goes.
    await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('weather'));
    await sleep(300);
    state = await snapshot(page);
    assert.equal(state.climate.visible, false);
    assert.equal(state.knowledge.weatherVisible, true);
    const held = await page.evaluate(() => window.CodeXRForecastRuntime.__testing.getView().placer.snapshot().filter((entry) => entry.id.startsWith('climate-plate-')).length);
    assert.equal(held, 0, 'the weather layer places its own plates again');
    await context.close();
    console.log('[forecast-harness] climate layer ok');
}

// ---- Mode lifecycle (night 11-dic) ------------------------------------------------

/**
 * The analysis surface shows a root's whole tree when it mounts it, so the
 * runtime must mount its root once: mounting it again on every entity update
 * re-showed the weather in the Knowledge layer. And a tour asked for while
 * the city loads is dropped when the viewer leaves the mode first.
 */
async function runLifecycleScenario(browser, port) {
    const { page, context } = await openPage(browser, port);
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0);
    await page.evaluate(() => window.CodeXRForecastHarness.hideControls());
    await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('knowledge'));
    await sleep(300);
    const mounts = await page.evaluate(() => window.CodeXRForecastHarnessStubs.mounts());
    // The server publishes the entity again (here: the same ready revision, as the briefing does).
    await page.evaluate(() => window.CodeXRForecastHarnessStubs.publishEntity({ status: 'ready', revision: 1, datasetUrl: 'forecast/sample-dataset.json', briefingUrl: 'forecast/sample-briefing.json' }));
    await sleep(400);
    let state = await snapshot(page);
    assert.equal(state.knowledge.weatherVisible, false, 'an entity update keeps the weather hidden in the Knowledge layer');
    assert.equal(await page.evaluate(() => window.CodeXRForecastHarnessStubs.mounts()), mounts, 'an entity update does not mount the root again');
    // Leave and come back: the Knowledge layer is restored without the sky.
    await page.evaluate(() => window.CodeXRAnalysisModeRuntime.changeAnalysis('selection'));
    await page.evaluate(() => window.CodeXRAnalysisModeRuntime.changeAnalysis('forecast'));
    await waitFor(page, () => window.CodeXRForecastRuntime.getState().buildings > 0);
    await sleep(400);
    state = await snapshot(page);
    assert.equal(state.layer, 'knowledge');
    assert.equal(state.knowledge.weatherVisible, false, 'back in the mode, the Knowledge layer shows no weather');
    await shot(page, '40-lifecycle-knowledge-reentry');
    await context.close();

    // A slow forecast: a tour asked for while it loads, then the viewer leaves.
    const slow = await openPage(browser, port, '&delay=2500');
    await waitFor(slow.page, () => window.CodeXRForecastRuntime?.getState?.().active === true);
    const asked = await slow.page.evaluate(() => window.CodeXRForecastRuntime.startTour());
    assert.equal(asked.pending, true, 'the tour waits for the city');
    await slow.page.evaluate(() => window.CodeXRAnalysisModeRuntime.changeAnalysis('selection'));
    assert.equal((await slow.page.evaluate(() => window.CodeXRForecastRuntime.getTourState())).pending, false, 'leaving drops the pending tour');
    await slow.page.evaluate(() => window.CodeXRAnalysisModeRuntime.changeAnalysis('forecast'));
    await waitFor(slow.page, () => window.CodeXRForecastRuntime.getState().buildings > 0 && window.CodeXRForecastRuntime.getTourState().briefingItems > 0);
    await sleep(600);
    assert.equal((await slow.page.evaluate(() => window.CodeXRForecastRuntime.getTourState())).active, false, 'no tour starts on a later visit');
    await slow.context.close();
    console.log('[forecast-harness] lifecycle: root mounted once, Knowledge layer kept on update and re-entry, pending tour dropped on leave');
}

// ---- Briefing tour (#646) --------------------------------------------------------

/** The tour state with what the camera sees: the stop's buildings and the card, projected (NDC). */
function readTour(page) {
    return page.evaluate(() => {
        const runtime = window.CodeXRForecastRuntime;
        const tour = runtime.getTourState();
        const view = runtime.__testing.getView();
        const THREE = window.AFRAME.THREE;
        const camera = document.querySelector('a-scene').camera;
        camera.updateMatrixWorld(true);
        const inView = (point) => {
            const ndc = point.clone().project(camera);
            return Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1 && ndc.z < 1;
        };
        const buildings = tour.indices.map((index) => {
            const b = runtime.__testing.buildingWorldBounds(index);
            return inView(new THREE.Vector3((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2));
        });
        const cardEl = view && view.tourCard ? view.tourCard.el.object3D : null;
        const card = cardEl ? inView(cardEl.getWorldPosition(new THREE.Vector3())) : false;
        // The card's lower edge against the highest cloud top, both in world y (N24: no puff covers its footer).
        let cardBottom = null;
        let cloudTop = null;
        if (cardEl && cardEl.visible) {
            cardEl.updateMatrixWorld(true);
            const half = (view.tourCard.height * cardEl.scale.y) / 2;
            cardBottom = cardEl.parent.localToWorld(cardEl.position.clone().setY(cardEl.position.y - half)).y;
        }
        if (view && view.clouds && view.clouds.count && view.clouds.visible) {
            const m = new THREE.Matrix4();
            const p = new THREE.Vector3();
            const q = new THREE.Quaternion();
            const sc = new THREE.Vector3();
            view.clouds.updateMatrixWorld(true);
            cloudTop = -Infinity;
            for (let i = 0; i < view.clouds.count; i += 1) {
                view.clouds.getMatrixAt(i, m);
                m.decompose(p, q, sc);
                cloudTop = Math.max(cloudTop, view.clouds.localToWorld(p.clone().setY(p.y + sc.y)).y);
            }
        }
        const hud = document.querySelector('[data-codexr-tour="hud"]');
        const button = document.querySelector('[data-codexr-tour="button"]');
        const narrate = document.querySelector('[data-tour-action="narrate"]');
        return {
            ...tour,
            cardBottom,
            cloudTop,
            narrateButton: narrate ? { shown: narrate.style.display !== 'none', pressed: narrate.getAttribute('aria-pressed') === 'true', label: narrate.textContent } : null,
            buildingsInView: buildings,
            cardInView: card,
            lit: view && view.tourHighlight ? Object.keys(view.tourHighlight).length : 0,
            hud: hud ? { shown: hud.getAttribute('data-shown') === 'true', text: hud.textContent } : null,
            button: button ? { visible: button.object3D.visible, label: button.querySelector('a-text').getAttribute('value') } : null,
        };
    });
}

async function waitForStop(page, index, timeout = 15000) {
    await waitFor(page, (i) => {
        const tour = window.CodeXRForecastRuntime.getTourState();
        return tour.active && tour.index === i && tour.phase === 'dwell';
    }, index, timeout);
    return readTour(page);
}

function assertStopInView(tour, label) {
    assert.equal(tour.card, true, `${label}: the caption card is shown`);
    assert.equal(tour.cardInView, true, `${label}: the caption card is in the picture`);
    assert.ok(tour.buildingsInView.every(Boolean), `${label}: every building of the stop is in the picture (${JSON.stringify(tour.buildingsInView)})`);
    assert.equal(tour.lit, tour.highlighted, `${label}: the stop's files are lit`);
    if (tour.cloudTop !== null) {
        assert.ok(tour.cardBottom > tour.cloudTop, `${label}: the card sits above every cloud (bottom ${tour.cardBottom?.toFixed(3)} vs cloud top ${tour.cloudTop.toFixed(3)})`);
    }
}

/** N24: the next card is not up before the camera arrives; it fades in once it has landed. */
async function assertCardWaitsForLanding(page, index, label) {
    await waitFor(page, (i) => {
        const tour = window.CodeXRForecastRuntime.getTourState();
        return tour.active && tour.index === i && tour.phase === 'flying';
    }, index, 15000);
    const flying = await readTour(page);
    assert.equal(flying.card, false, `${label}: no card while the camera is still on its way`);
    await waitForStop(page, index);
    await waitFor(page, () => window.CodeXRForecastRuntime.getTourState().cardAlpha >= 1, null, 3000);
    const landed = await readTour(page);
    assert.equal(landed.card, true, `${label}: the card is up once the camera has landed`);
    assert.equal(landed.cardAlpha, 1, `${label}: and fully faded in`);
}

async function runTourScenario(browser, port) {
    const briefing = JSON.parse(fs.readFileSync(path.join(projectRoot, 'test', 'manual', 'forecast', 'sample-briefing.json'), 'utf8'));
    const { page, context } = await openPage(browser, port);
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0 && window.CodeXRForecastRuntime.getTourState().briefingItems > 0);
    await page.evaluate(() => window.CodeXRForecastHarness.hideControls());
    await page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    await sleep(600);
    let tour = await readTour(page);
    assert.equal(tour.briefingItems, briefing.items.length, 'the briefing the server attached reached the scene');
    assert.deepEqual(tour.button, { visible: true, label: 'Briefing tour' }, 'the panel offers the tour once a briefing is there');
    assert.equal(tour.active, false);

    // Start: the opening wide shot with the headline.
    let flights = (await readFlight(page)).flights;
    const started = await page.evaluate(() => window.CodeXRForecastRuntime.startTour());
    assert.equal(started.started, true);
    assert.equal(started.stops, 9, 'the intro and the eight briefing items (every file of the sample is in the city)');
    assert.equal((await readTour(page)).card, false, 'the intro card waits for the camera');
    assertFramed(await waitForFlightEnd(page, flights, FLIGHT_TIMEOUT_MS), 'tour intro');
    tour = await waitForStop(page, 0);
    await waitFor(page, () => window.CodeXRForecastRuntime.getTourState().cardAlpha >= 1, null, 3000);
    tour = await readTour(page);
    assert.equal(tour.kind, 'intro');
    assert.equal(tour.framing, 'wide');
    assertStopInView(tour, 'intro');
    assert.equal(tour.hud.shown, true, 'the desktop HUD is up');
    assert.match(tour.hud.text, /BRIEFING TOUR\s*1 \/ 9/);
    assert.deepEqual(tour.button, { visible: true, label: 'Stop tour' });
    await sleep(500);
    await shot(page, '20-tour-intro');

    // Auto-advance (a short dwell so the harness does not wait 6 s a stop): the cycle frames its files.
    await page.evaluate(() => { window.CodeXRForecastRuntime.__testing.TOUR.dwellMs = 1200; });
    await assertCardWaitsForLanding(page, 1, 'cycle');
    tour = await readTour(page);
    assert.equal(tour.kind, 'cycle');
    assert.equal(tour.framing, 'group');
    assert.equal(tour.indices.length, 3, 'the cycle frames its three files');
    assertStopInView(tour, 'cycle');
    assertFramed(await readFlight(page), 'tour cycle');
    await page.evaluate(() => window.CodeXRForecastRuntime.pauseTour());
    await sleep(400);
    await shot(page, '21-tour-cycle');

    // Pause holds the stop; resume goes on.
    await sleep(1600);
    tour = await readTour(page);
    assert.equal(tour.index, 1, 'paused: no auto-advance');
    assert.equal(tour.paused, true);
    assert.match(tour.hud.text, /Resume/);
    await page.evaluate(() => window.CodeXRForecastRuntime.resumeTour());
    tour = await waitForStop(page, 2);
    assert.equal(tour.kind, 'file');
    assert.equal(tour.framing, 'building');
    assert.equal(tour.itemId, briefing.items[1].id, 'items come in rank order');
    assertStopInView(tour, 'file');
    await page.evaluate(() => window.CodeXRForecastRuntime.pauseTour());
    await sleep(400);
    await shot(page, '22-tour-file');

    // Next / previous by hand (the HUD buttons call the same functions).
    await page.click('[data-tour-action="next"]');
    tour = await waitForStop(page, 3);
    assert.equal(tour.itemId, briefing.items[2].id);
    await page.click('[data-tour-action="previous"]');
    tour = await waitForStop(page, 2);
    // The truck factor: a wide shot with its files lit.
    await page.evaluate(() => window.CodeXRForecastRuntime.__testing.TOUR.dwellMs = 60000);
    for (let i = 3; i <= 7; i += 1) { await page.evaluate(() => window.CodeXRForecastRuntime.nextStop()); }
    tour = await waitForStop(page, 7);
    assert.equal(tour.kind, 'author');
    assert.equal(tour.framing, 'wide');
    assert.ok(tour.highlighted > 0, 'the truck factor lights the busiest files its owner holds');
    assertStopInView(tour, 'truck factor');
    await sleep(400);
    await shot(page, '23-tour-truck-factor');
    await page.evaluate(() => window.CodeXRForecastRuntime.nextStop());
    tour = await waitForStop(page, 8);
    assert.equal(tour.kind, 'event');
    assertStopInView(tour, 'history event');
    // Past the last stop the tour ends by itself.
    await page.evaluate(() => window.CodeXRForecastRuntime.nextStop());
    tour = await readTour(page);
    assert.equal(tour.active, false);
    assert.equal(tour.endReason, 'finished');
    assert.equal(tour.lit, 0, 'the city lights return');
    assert.equal(tour.hud.shown, false, 'the HUD goes');

    // Hand-back mid-flight: W stops the flight AND the tour.
    await page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    await assertHandBack(page, () => page.evaluate(() => window.CodeXRForecastRuntime.startTour()), 'tour flight');
    tour = await readTour(page);
    assert.equal(tour.active, false, 'W mid-flight ends the tour');
    assert.equal(tour.endReason, 'manual');
    assert.equal(tour.card, false);

    // Hand-back during a stop: any move of the viewer's own ends it, and nothing moves the camera after.
    flights = (await readFlight(page)).flights;
    await page.evaluate(() => window.CodeXRForecastRuntime.startTour());
    await waitForFlightEnd(page, flights, FLIGHT_TIMEOUT_MS);
    await waitForStop(page, 0);
    await page.keyboard.down('d');
    await page.keyboard.up('d');
    tour = await readTour(page);
    assert.equal(tour.active, false, 'a key during a stop ends the tour');
    assert.equal(tour.endReason, 'manual');
    const moves = (await readFlight(page)).moves;
    await sleep(400);
    assert.equal((await readFlight(page)).moves, moves, 'nothing moves the camera after the hand-back');

    // The panel button starts and stops it.
    await page.evaluate(() => document.querySelector('[data-codexr-tour="button"]').emit('click'));
    assert.equal((await readTour(page)).active, true, 'the panel button starts the tour');
    await page.evaluate(() => document.querySelector('[data-codexr-tour="button"]').emit('click'));
    tour = await readTour(page);
    assert.equal(tour.active, false, 'pressed again it stops the tour');
    assert.equal(tour.endReason, 'stopped');

    // Reduced motion: every stop is a cut.
    await page.evaluate(() => window.CodeXRForecastRuntime.__testing.setMotion(false));
    flights = (await readFlight(page)).flights;
    await page.evaluate(() => window.CodeXRForecastRuntime.startTour());
    let cut = await readFlight(page);
    assert.equal(cut.flights, flights + 1);
    assert.equal(cut.reason, 'cut', 'reduced motion: the intro is a cut');
    tour = await readTour(page);
    assert.equal(tour.phase, 'dwell', 'a cut lands at once');
    assert.equal(tour.card, true, 'reduced motion: the card is up with the cut');
    assert.equal(tour.cardAlpha, 1, 'reduced motion: no fade');
    await page.evaluate(() => window.CodeXRForecastRuntime.nextStop());
    cut = await readFlight(page);
    assert.equal(cut.reason, 'cut', 'reduced motion: the next stop is a cut too');
    assertStopInView(await readTour(page), 'reduced-motion cycle');
    await page.evaluate(() => window.CodeXRForecastRuntime.stopTour());
    await context.close();

    // A forecast without a briefing offers no tour.
    const bare = await openPage(browser, port, '&briefing=none');
    await waitFor(bare.page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0);
    await sleep(300);
    const none = await readTour(bare.page);
    assert.equal(none.button.visible, false, 'no briefing: no tour button');
    const refused = await bare.page.evaluate(() => window.CodeXRForecastRuntime.startTour());
    assert.equal(refused.started, false);
    assert.equal(refused.reason, 'no-briefing');
    await bare.context.close();

    await runTourBannerScenario(browser, port);
    await runTourImmersiveScenario(browser, port);
    await runTourCommandBoxScenario(browser, port);
    await runNarrationScenario(browser, port);
    await runSpanishTourScenario(browser, port);
}

/**
 * #707: a headset session started mid-tour. The tour ends and the rig goes
 * back to where the tour found it (a stop's shot hangs over the city, and the
 * immersive rig keeps the pose a session starts from as the one to restore
 * on exit), at floor height for a real session (sceneEl.xrSession set before
 * enter-vr, as A-Frame does). In the session the panel's tour button says
 * why it does nothing, and a refused tour is never left pending to start by
 * itself after exit.
 */
async function runTourImmersiveScenario(browser, port) {
    const { page, context } = await openPage(browser, port);
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0 && window.CodeXRForecastRuntime.getTourState().briefingItems > 0);
    await page.evaluate(() => {
        window.CodeXRForecastHarness.hideControls();
        window.CodeXRForecastHarness.camera('overview');
        window.CodeXRForecastRuntime.__testing.setMotion(false);
        // The real scenes' order: the rig's enter-vr handler is bound before the runtime's.
        document.getElementById('rig').setAttribute('codexr-immersive-rig', 'autoFly: false; verticalKeys: false');
    });
    await sleep(400);
    const rigPose = () => page.evaluate(() => {
        const rig = document.getElementById('rig');
        const o = rig.object3D;
        const saved = rig.components['codexr-immersive-rig'].savedPose;
        return {
            pose: { x: o.position.x, y: o.position.y, z: o.position.z, pitch: o.rotation.x, yaw: o.rotation.y },
            saved: saved ? { x: saved.position.x, y: saved.position.y, z: saved.position.z, pitch: saved.rotation.x, yaw: saved.rotation.y } : null,
        };
    });
    const same = (a, b) => !!a && !!b && ['x', 'y', 'z', 'pitch', 'yaw'].every((key) => Math.abs(a[key] - b[key]) < 1e-6);
    const before = (await rigPose()).pose;
    const started = await page.evaluate(() => window.CodeXRForecastRuntime.startTour());
    assert.equal(started.started, true);
    await page.evaluate(() => { window.CodeXRForecastRuntime.nextStop(); window.CodeXRForecastRuntime.nextStop(); });
    let tour = await waitForStop(page, 2);
    const shotPose = (await rigPose()).pose;
    assert.ok(!same(shotPose, before), `the tour moved the camera (${JSON.stringify({ before, shotPose })})`);

    await page.evaluate(() => {
        const scene = document.querySelector('a-scene');
        scene.xrSession = { addEventListener() {}, removeEventListener() {} };
        scene.addState('vr-mode');
        scene.emit('enter-vr');
    });
    await sleep(100);
    tour = await readTour(page);
    assert.equal(tour.active, false, 'entering VR ends the tour');
    assert.equal(tour.endReason, 'immersive');
    let rig = await rigPose();
    assert.ok(Math.abs(rig.pose.x - before.x) < 1e-6 && Math.abs(rig.pose.z - before.z) < 1e-6 && Math.abs(rig.pose.yaw - before.yaw) < 1e-6,
        `in VR the rig stands where the tour found it, not at the stop (${JSON.stringify({ before, inVr: rig.pose })})`);
    assert.equal(rig.pose.y, 0, 'a real session keeps the rig on the floor');
    assert.ok(same(rig.saved, before), `the pose restored on exit is the pre-tour one (${JSON.stringify({ before, saved: rig.saved })})`);

    // The panel button in the headset: refused, and it says why.
    await page.evaluate(() => document.querySelector('[data-codexr-tour="button"]').emit('click'));
    tour = await readTour(page);
    assert.equal(tour.active, false, 'the button cannot start a tour in VR');
    assert.equal(await page.evaluate(() => window.CodeXRForecastRuntime.getState().status),
        'The briefing tour is a desktop view: leave the headset first.', 'the panel says why');
    // A tour asked for before the session (still waiting for its city) is dropped, not deferred past exit.
    await page.evaluate(() => { window.CodeXRForecastRuntime.__testing.state.tourPending = true; });
    const refused = await page.evaluate(() => window.CodeXRForecastRuntime.startTour());
    assert.equal(refused.reason, 'immersive');
    assert.equal((await readTour(page)).pending, false, 'a refused tour is not left pending');

    await page.evaluate(() => { const scene = document.querySelector('a-scene'); scene.removeState('vr-mode'); scene.emit('exit-vr'); delete scene.xrSession; });
    rig = await rigPose();
    assert.ok(same(rig.pose, before), `exiting VR returns to the pre-tour pose (${JSON.stringify({ before, after: rig.pose })})`);
    await sleep(600);
    tour = await readTour(page);
    assert.equal(tour.active, false, 'no tour starts by itself after exit');
    assert.equal(tour.pending, false);
    console.log('[forecast-harness] OK: briefing tour meets a headset session');
    await context.close();
}

/**
 * N29: a Spanish page (navigator.language es-ES) fetches the Spanish twin of
 * the briefing (sample-briefing.es.json, as the server writes
 * briefing-<rev>.es.json), and the cards, the HUD and the narration speak
 * Spanish, accents included on the 3D card too (#664: the scene's text font
 * has Latin-1 and Latin Extended-A).
 */
/**
 * The voice command box ("/") and the tour HUD both sit at the bottom centre;
 * the box stays open after "start the briefing", so the HUD must step up over
 * it instead of hiding its buttons underneath (night 11-dic).
 */
async function runTourCommandBoxScenario(browser, port) {
    const { page, context } = await openPage(browser, port, '', { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0 && window.CodeXRForecastRuntime.getTourState().briefingItems > 0);
    await page.evaluate(() => window.CodeXRForecastHarness.hideControls());
    await page.addScriptTag({ url: '/test/manual/assembled/codexrVoiceRuntime.js' });
    await waitFor(page, () => window.CodeXRVoiceRuntime?.getState().mounted === true);
    await page.keyboard.press('/');
    await page.waitForSelector('[data-codexr-voice="command-box"][data-shown="true"]');
    await page.keyboard.type('start the briefing');
    await page.keyboard.press('Enter');
    await waitFor(page, () => window.CodeXRForecastRuntime.getTourState().active === true);
    await page.waitForSelector('[data-codexr-tour="hud"][data-shown="true"]');
    const rects = () => page.evaluate(() => {
        const box = document.querySelector('[data-codexr-voice="command-box"]').getBoundingClientRect();
        const hud = document.querySelector('[data-codexr-tour="hud"]').getBoundingClientRect();
        return { box: { top: box.top, bottom: box.bottom, shown: box.height > 0 }, hud: { top: hud.top, bottom: hud.bottom } };
    });
    let r = await rects();
    assert.equal(r.box.shown, true, 'the command box is still open');
    assert.ok(r.hud.bottom <= r.box.top, `the tour HUD clears the open command box (HUD bottom ${r.hud.bottom}, box top ${r.box.top})`);
    // The voice answers to the command ("Briefing tour: 9 stops", the typed line)
    // stack above the HUD instead of covering its buttons for their 4 s (#924).
    const answersOverHud = () => page.evaluate(() => {
        const hud = document.querySelector('[data-codexr-tour="hud"]').getBoundingClientRect();
        return [...document.querySelectorAll('[data-codexr-voice="hud"] > :not(.cxv-row)')]
            .map((el) => ({ cls: el.className, rect: el.getBoundingClientRect(), shown: window.getComputedStyle(el).display !== 'none' }))
            .filter((answer) => answer.shown && answer.rect.height > 0)
            .map((answer) => ({ cls: answer.cls, covers: answer.rect.right > hud.left && answer.rect.left < hud.right && answer.rect.bottom > hud.top && answer.rect.top < hud.bottom, top: answer.rect.top }));
    });
    let answers = await answersOverHud();
    assert.ok(answers.length >= 1, `the command was answered: ${JSON.stringify(answers)}`);
    assert.deepEqual(answers.filter((answer) => answer.covers), [], `no voice answer covers the tour HUD: ${JSON.stringify(answers)}`);
    // Its buttons answer a real click (nothing on top of them).
    await page.click('[data-codexr-tour="hud"] [data-tour-action="pause"]');
    assert.equal((await page.evaluate(() => window.CodeXRForecastRuntime.getTourState())).paused, true, 'Pause is clickable over the open box');
    await shot(page, '30-tour-command-box');
    await page.keyboard.press('Escape');
    r = await rects();
    assert.equal(r.box.shown, false);
    assert.ok(720 - r.hud.bottom < 40, 'with the box closed the HUD is back at the bottom');
    // Narrower scenes (the IDE's pane beside the editor): the HUD never covers the
    // bottom corners, the microphone row on the left and the enter-VR button on the right.
    // 531x700 is the IDE's scene pane beside the editor: narrow but tall enough for both.
    for (const [width, height] of [[1024], [800], [640], [531], [531, 700], [320], [320, 568]]) {
        await page.setViewportSize({ width, height: height || Math.round(width * 9 / 16) });
        await sleep(300);
        const fit = await page.evaluate(() => {
            const rect = (el) => el.getBoundingClientRect();
            const hud = rect(document.querySelector('[data-codexr-tour="hud"]'));
            const mic = rect(document.querySelector('[data-codexr-voice="hud"] .cxv-row'));
            const buttons = [...document.querySelectorAll('[data-codexr-tour="hud"] button')].filter((b) => b.offsetParent).map(rect);
            return {
                hud: { left: hud.left, right: hud.right, bottom: hud.bottom },
                micRight: mic.right, micTop: mic.top,
                width: window.innerWidth, height: window.innerHeight,
                buttonsInside: buttons.every((b) => b.left >= hud.left - 0.5 && b.right <= hud.right + 0.5),
                title: Math.round(rect(document.querySelector('[data-codexr-tour="hud"] .cxt-title')).width),
                titleText: document.querySelector('[data-codexr-tour="hud"] .cxt-title').textContent,
            };
        });
        // Night audit r2: below 720 px the title was squeezed to "#." beside the tag;
        // it must keep enough room to name the stop.
        assert.ok(fit.titleText.length > 0 && fit.title >= Math.min(160, (fit.hud.right - fit.hud.left) - 40), `${width} px: the stop's title keeps a readable width ${JSON.stringify(fit)}`);
        // A-Frame's enter-VR button: 20 px from the right and the bottom, about 60 px square.
        const clearOfCorners = (fit.hud.left >= fit.micRight && fit.hud.right <= fit.width - 80) || fit.hud.bottom <= Math.min(fit.micTop, fit.height - 80);
        assert.ok(clearOfCorners, `${width} px: the tour HUD clears the corner buttons ${JSON.stringify(fit)}`);
        assert.ok(fit.buttonsInside, `${width} px: every HUD button inside the HUD`);
        if (width === 800) { await shot(page, '31-tour-hud-800'); }
        // A landscape window under 360 px tall (531x299, 320x180) has no room for the
        // HUD, the open box and the microphone row at once; the IDE's narrow pane is tall.
        if (height === undefined && width < 640) {
            if (width === 320) { await shot(page, '32-tour-hud-320'); }
            continue;
        }
        // The open command box clears the microphone row too (#924: at 800 px it covered the language chip).
        await page.keyboard.press('/');
        await page.waitForSelector('[data-codexr-voice="command-box"][data-shown="true"]');
        await page.keyboard.type(width === 800 ? 'next' : 'pause');
        await page.keyboard.press('Enter');
        await sleep(300);
        const open = await page.evaluate(() => {
            const rect = (el) => el.getBoundingClientRect();
            const box = rect(document.querySelector('[data-codexr-voice="command-box"]'));
            const mic = rect(document.querySelector('[data-codexr-voice="hud"] .cxv-row'));
            const hud = rect(document.querySelector('[data-codexr-tour="hud"]'));
            return { box: { left: box.left, top: box.top, bottom: box.bottom }, micRight: mic.right, micTop: mic.top, hudBottom: hud.bottom };
        });
        assert.ok(open.box.left >= open.micRight + 8 || open.box.bottom <= open.micTop - 8, `${width} px: the open command box clears the microphone row ${JSON.stringify(open)}`);
        assert.ok(open.hudBottom <= open.box.top, `${width} px: the tour HUD stays above the open command box ${JSON.stringify(open)}`);
        answers = await answersOverHud();
        // briefingTour.js keeps the answers on screen when the window is too short
        // for both (margin capped at 100vh - 216px): only a window with room for
        // the HUD and the answers must keep them apart.
        const room = await page.evaluate(() => {
            const top = parseFloat(window.getComputedStyle(document.documentElement).getPropertyValue('--codexr-tour-hud-top')) || 0;
            return top - 68 <= window.innerHeight - 216;
        });
        if (room) {
            assert.deepEqual(answers.filter((answer) => answer.covers), [], `${width} px: no voice answer covers the tour HUD ${JSON.stringify(answers)}`);
        }
        assert.ok(answers.every((answer) => answer.top >= 0), `${width} px: the answers stay on screen ${JSON.stringify(answers)}`);
        if (width === 800) { await shot(page, '31b-tour-hud-800-box-open'); }
        await page.keyboard.press('Escape');
        if (width === 320) { await shot(page, '32-tour-hud-320'); }
    }
    await page.evaluate(() => window.CodeXRForecastRuntime.stopTour());
    await context.close();
    console.log('[forecast-harness] tour HUD clears the open voice command box and the corner buttons');
}

async function runSpanishTourScenario(browser, port) {
    const spanish = JSON.parse(fs.readFileSync(path.join(projectRoot, 'test', 'manual', 'forecast', 'sample-briefing.es.json'), 'utf8'));
    const voices = [{ name: 'Local English', lang: 'en-US', localService: true }, { name: 'Local Spanish', lang: 'es-ES', localService: true }];
    const { page, context } = await openWithVoices(browser, port, voices, { 'codexr:tour-narrate': '1' }, { locale: 'es-ES' });
    await page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    let tour = await readTour(page);
    assert.equal(tour.locale, 'es', 'a Spanish page reads the Spanish briefing');
    const started = await page.evaluate(() => window.CodeXRForecastRuntime.startTour());
    assert.equal(started.started, true);
    tour = await waitForStop(page, 0);
    await waitFor(page, () => window.CodeXRForecastRuntime.getTourState().cardAlpha >= 1, null, 3000);
    tour = await readTour(page);
    assert.match(tour.hud.text, /RECORRIDO DEL INFORME\s*1 \/ 9/);
    assert.ok(tour.hud.text.includes(spanish.headline.title), 'the HUD title is the Spanish headline, accents included');
    assert.match(tour.hud.text, /Atrás.*Pausa.*Siguiente.*Parar.*Narrando/s);
    const card = await page.evaluate(() => window.CodeXRForecastRuntime.__testing.getView().tourCard.model);
    assert.equal(card.footer, 'Parada 1 de 9  -  toda la ciudad');
    assert.deepEqual(card.rows.map((row) => row.label), ['Hoy', 'Tendencia', 'Recorrido'], 'the opening card carries the health trend');
    const drawn = await page.evaluate(() => [...document.querySelectorAll('[data-codexr-tour="card"] a-text')].map((el) => el.getAttribute('text')?.value ?? el.getAttribute('value')).filter(Boolean));
    assert.ok(drawn.some((value) => /^Parada 1 de 9/.test(value)), `the 3D card prints the Spanish footer (${drawn.join(' | ')})`);
    // #664: the scene's text font has the accents, so the 3D card prints the Spanish as written.
    assert.ok(drawn.includes(spanish.headline.title), `the 3D card prints the accented headline (${drawn.join(' | ')})`);
    assert.equal(await page.evaluate(() => window.CodeXRTextFont.isInstalled()), true, 'the text font is A-Frame\'s default');
    await waitFor(page, () => window.__spoken.length >= 1, null, 5000);
    const spoken = await page.evaluate(() => window.__spoken[0]);
    assert.equal(spoken.voice, 'Local Spanish');
    assert.ok(spoken.text.startsWith('Parada 1 de 9. '), spoken.text);
    await page.evaluate(() => window.CodeXRForecastRuntime.pauseTour());
    await sleep(500);
    await shot(page, '28-tour-es-intro');
    await page.evaluate(() => window.CodeXRForecastRuntime.nextStop());
    await page.evaluate(() => window.CodeXRForecastRuntime.nextStop());
    tour = await waitForStop(page, 2);
    await waitFor(page, () => window.CodeXRForecastRuntime.getTourState().cardAlpha >= 1, null, 3000);
    const fileCard = await page.evaluate(() => window.CodeXRForecastRuntime.__testing.getView().tourCard.model);
    assert.equal(fileCard.title, 'agent-context/riskReports.ts', 'file paths are never translated');
    assert.equal(fileCard.chips[0].text, 'ALTO  6.0');
    assertStopInView(await readTour(page), 'Spanish file stop');
    await page.evaluate(() => window.CodeXRForecastRuntime.pauseTour());
    await sleep(500);
    await shot(page, '29-tour-es-file');
    await page.evaluate(() => window.CodeXRForecastRuntime.stopTour());
    await context.close();
}

/**
 * N24 narration. speechSynthesis is replaced before the page loads by a stub
 * that records what it is asked to say: headless Chromium has no voices, and
 * the point is which voice and which words, not the audio.
 */
async function openWithVoices(browser, port, voices, storage = {}, contextOptions = {}) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, ...contextOptions });
    await context.addInitScript(({ list, stored }) => {
        for (const [key, value] of Object.entries(stored)) { window.localStorage.setItem(key, value); }
        window.__spoken = [];
        window.__cancelled = 0;
        const synth = {
            getVoices: () => list.map((voice) => ({ ...voice })),
            speak(utterance) {
                window.__spoken.push({ text: utterance.text, voice: utterance.voice ? utterance.voice.name : null, lang: utterance.lang });
                setTimeout(() => utterance.onend && utterance.onend(), window.__speakMs || 300);
            },
            cancel() { window.__cancelled += 1; },
            pause() {},
            resume() {},
            addEventListener() {},
        };
        Object.defineProperty(window, 'speechSynthesis', { configurable: true, get: () => synth });
        window.SpeechSynthesisUtterance = function SpeechSynthesisUtterance(text) { this.text = text; };
    }, { list: voices, stored: storage });
    const page = await context.newPage();
    page.on('pageerror', (error) => fs.appendFileSync(path.join(outputRoot, 'browser-console.log'), `pageerror: ${error.message}\n`, 'utf8'));
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/forecast-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0 && window.CodeXRForecastRuntime.getTourState().briefingItems > 0);
    await page.evaluate(() => window.CodeXRForecastHarness.hideControls());
    return { page, context };
}

async function runNarrationScenario(browser, port) {
    const LOCAL = { name: 'Local English', lang: 'en-US', localService: true, default: true, voiceURI: 'local-en' };
    const REMOTE = { name: 'Cloud English', lang: 'en-US', localService: false, default: false, voiceURI: 'cloud-en' };

    // A local voice: the toggle is offered, off by default, and nothing is said until it is pressed.
    let { page, context } = await openWithVoices(browser, port, [REMOTE, LOCAL]);
    await page.evaluate(() => window.CodeXRForecastRuntime.startTour());
    await waitForStop(page, 0);
    let tour = await readTour(page);
    assert.equal(tour.narrationAvailable, true);
    assert.deepEqual(tour.narrateButton, { shown: true, pressed: false, label: 'Narrate' }, 'the Narrate toggle is offered, off');
    assert.equal(tour.narrate, false, 'narration is off by default');
    assert.deepEqual(await page.evaluate(() => window.__spoken), [], 'off: nothing is spoken');
    await page.evaluate(() => { window.__speakMs = 60000; }); // a long sentence: still speaking when the tour stops
    await page.click('[data-tour-action="narrate"]');
    tour = await readTour(page);
    assert.equal(tour.speaking, true);
    assert.deepEqual(tour.narrateButton, { shown: true, pressed: true, label: 'Narrating' });
    assert.equal(await page.evaluate(() => window.localStorage.getItem('codexr:tour-narrate')), '1', 'the choice is remembered');
    let spoken = await page.evaluate(() => window.__spoken);
    assert.equal(spoken.length, 1, 'switching it on reads the stop the tour is on');
    assert.equal(spoken[0].voice, 'Local English', 'only a voice of this machine, never the network one');
    assert.match(spoken[0].text, /^Stop 1 of 9\. /);
    // The next stop is read on landing, not before.
    await page.evaluate(() => window.CodeXRForecastRuntime.nextStop());
    assert.equal((await page.evaluate(() => window.__spoken)).length, 1, 'nothing is read while the camera flies');
    await waitForStop(page, 1);
    spoken = await page.evaluate(() => window.__spoken);
    assert.equal(spoken.length, 2);
    assert.match(spoken[1].text, /^Stop 2 of 9\. Number 1: /, 'the stop title');
    assert.ok(spoken[1].text.split('. ').length >= 3, 'and its first reason');
    assert.equal((await readTour(page)).speaking, true);
    const cancelled = await page.evaluate(() => window.__cancelled);
    await page.evaluate(() => window.CodeXRForecastRuntime.stopTour());
    assert.ok(await page.evaluate(() => window.__cancelled) > cancelled, 'stopping the tour silences it');
    await context.close();

    // Remembered: on the next visit the tour narrates from its first stop.
    ({ page, context } = await openWithVoices(browser, port, [LOCAL], { 'codexr:tour-narrate': '1' }));
    await page.evaluate(() => window.CodeXRForecastRuntime.startTour());
    await waitForStop(page, 0);
    spoken = await page.evaluate(() => window.__spoken);
    assert.equal(spoken.length, 1, 'the stored choice narrates from the first stop');
    assert.equal((await readTour(page)).narrateButton.pressed, true);
    await page.evaluate(() => window.CodeXRForecastRuntime.stopTour());
    await context.close();

    // Only network voices: no toggle at all, and nothing is ever spoken, whatever was stored.
    ({ page, context } = await openWithVoices(browser, port, [REMOTE], { 'codexr:tour-narrate': '1' }));
    await page.evaluate(() => window.CodeXRForecastRuntime.startTour());
    await waitForStop(page, 0);
    tour = await readTour(page);
    assert.equal(tour.narrationAvailable, false);
    assert.equal(tour.narrateButton.shown, false, 'no local voice: the toggle is hidden');
    assert.equal(tour.narrate, false);
    assert.deepEqual(await page.evaluate(() => window.__spoken), [], 'a network voice is never used');
    await page.evaluate(() => window.CodeXRForecastRuntime.stopTour());
    await context.close();
    console.log('[forecast-harness] narration: local voice only, off by default, remembered, hidden without a local voice');
}

/**
 * #646 x #651: in the Knowledge layer the truck-factor banner stands down for
 * the tour (its card is the caption, and the truck factor is one of its
 * stops), the caption card goes through the overlay placer and keeps the spot
 * the camera framed, and a file card pinned from outside during a stop steps
 * aside from it rather than covering it. The banner is back when the tour ends.
 */
async function runTourBannerScenario(browser, port) {
    const { page, context } = await openPage(browser, port);
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0 && window.CodeXRForecastRuntime.getTourState().briefingItems > 0);
    await page.evaluate(() => window.CodeXRForecastHarness.hideControls());
    await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('knowledge'));
    const bannerUp = () => page.evaluate(() => window.CodeXRForecastRuntime.__testing.getView().banner.object3D.visible);
    assert.equal(await bannerUp(), true, 'the Knowledge layer shows its banner');
    await page.evaluate(() => { window.CodeXRForecastRuntime.__testing.TOUR.dwellMs = 60000; });
    await page.evaluate(() => window.CodeXRForecastRuntime.startTour());
    const total = (await readTour(page)).total;
    let stepped = 0;
    for (let i = 0; i < total; i += 1) {
        if (i > 0) { await page.evaluate(() => window.CodeXRForecastRuntime.nextStop()); }
        await waitForStop(page, i);
        assert.equal(await bannerUp(), false, `stop ${i + 1}: the banner stands down during the tour`);
        const result = await page.evaluate(() => {
            const T = window.AFRAME.THREE;
            const runtime = window.CodeXRForecastRuntime;
            const v = runtime.__testing.getView();
            // Pin the file of the stop (or the first file) as "Show in XR" would.
            const stop = runtime.getTourState();
            const file = v.files[stop.indices[0] ?? 0];
            runtime.reveal(file.path);
            const snapshot = runtime.__testing.settleOverlays();
            const camera = document.querySelector('a-scene').camera;
            camera.parent.updateMatrixWorld(true);
            camera.updateMatrixWorld(true);
            function project(object3D, halfWidth, halfHeight) {
                object3D.updateWorldMatrix(true, false);
                const rect = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
                [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([u, w]) => {
                    const p = object3D.localToWorld(new T.Vector3(u * halfWidth, w * halfHeight, 0)).project(camera);
                    rect.x0 = Math.min(rect.x0, p.x); rect.x1 = Math.max(rect.x1, p.x);
                    rect.y0 = Math.min(rect.y0, p.y); rect.y1 = Math.max(rect.y1, p.y);
                });
                return rect;
            }
            // Local units: each card entity carries its own scale, which localToWorld applies.
            const tourRect = project(v.tourCard.el.object3D, runtime.__testing.TOUR_CARD.width / 2, v.tourCard.height / 2);
            const pinned = project(v.card.el.object3D, (runtime.__testing.CARD.width + 0.02) / 2, (v.card.height + 0.02) / 2);
            const across = Math.min(tourRect.x1, pinned.x1) - Math.max(tourRect.x0, pinned.x0);
            const up = Math.min(tourRect.y1, pinned.y1) - Math.max(tourRect.y0, pinned.y0);
            const tour = snapshot.find((entry) => entry.id === 'tour');
            const card = snapshot.find((entry) => entry.id === 'card');
            return {
                tour: tour ? [tour.dx, tour.dy] : null,
                cardMoved: !!(card && (card.dx || card.dy)),
                pinnedShown: v.card.el.object3D.visible,
                area: across > 0 && up > 0 ? across * up : 0,
            };
        });
        assert.deepEqual(result.tour, [0, 0], `stop ${i + 1}: the caption card is in the placer and keeps the framed spot`);
        assert.equal(result.pinnedShown, true, `stop ${i + 1}: the pinned file card is up`);
        assert.equal(result.area, 0, `stop ${i + 1}: the pinned file card covers the caption card (${result.area})`);
        if (result.cardMoved) { stepped += 1; }
        assert.equal((await readTour(page)).cardInView, true, `stop ${i + 1}: the caption card is in the picture`);
        if (i === 2) {
            await sleep(450); // the placer eases the pinned card aside
            await shot(page, '24-tour-knowledge-pinned');
        }
        await page.evaluate(() => { window.CodeXRForecastRuntime.reveal(null); window.CodeXRForecastRuntime.focusFile(null); });
    }
    assert.ok(stepped > 0, 'the pinned card stepped aside from the caption card at least once (the check is not vacuous)');
    await page.evaluate(() => window.CodeXRForecastRuntime.stopTour());
    assert.equal(await page.evaluate(() => window.CodeXRForecastRuntime.__testing.overlaySnapshot().some((entry) => entry.id === 'tour')), false, 'the tour leaves the placer when it ends');
    assert.equal(await bannerUp(), true, 'the banner is back when the tour ends');
    console.log(`[forecast-harness] #646 x #651: ${total} tour stops in the Knowledge layer; the banner stood down, the pinned card stepped aside from the caption card ${stepped} times`);
    await context.close();
}

/**
 * #654: the Health card at the foot of the panel: the title, the trend
 * sentence the host wrote, one bar per window and series in the shared
 * health strip, the last window highlighted. With FORECAST_DATASET the card
 * shows that dataset's own health (the real-data screenshots).
 */
async function runHealthScenario(browser, port) {
    const datasetFile = process.env.FORECAST_DATASET ? path.join(projectRoot, 'test', 'manual', 'forecast', process.env.FORECAST_DATASET) : samplePath;
    const dataset = JSON.parse(fs.readFileSync(datasetFile, 'utf8'));
    const health = dataset.health;
    assert.ok(health && health.windows.length >= 2, 'the dataset carries a health timeline');
    const { page, context } = await openPage(browser, port, process.env.FORECAST_DATASET ? `&dataset=${process.env.FORECAST_DATASET}` : '');
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0);
    await page.evaluate(() => window.CodeXRForecastHarness.hideControls());
    await page.evaluate(() => window.CodeXRForecastHarness.camera('panel'));
    await sleep(600);
    const card = await page.evaluate(() => {
        const panel = document.getElementById('harnessControllerPanel');
        const strip = panel.querySelector('[data-codexr-role="forecast health-strip"]');
        // The bars are one mesh (#668); the strip lists what it draws.
        const bars = (strip.getAttribute('data-codexr-health-bars') || '').split(' ').filter(Boolean);
        let drawables = 0;
        strip.object3D.traverse((object) => { if (object.isMesh) { drawables += 1; } });
        return {
            texts: Array.from(panel.querySelectorAll('a-text')).map((node) => node.getAttribute('value')).filter(Boolean),
            trend: panel.querySelector('[data-codexr-role="forecast health-trend"]').getAttribute('value'),
            stripVisible: strip.object3D?.visible === true,
            bars: bars.length,
            drawables,
            current: bars.filter((bar) => bar.endsWith('*')).map((bar) => bar.slice(0, -1)),
            values: Object.fromEntries(Array.from(strip.querySelectorAll('[data-codexr-health-value]')).map((node) => [node.getAttribute('data-codexr-health-value'), node.getAttribute('value')])),
        };
    });
    const windows = health.windows.length;
    const last = health.windows[windows - 1];
    assert.ok(card.texts.includes(`Health over ${windows} windows of ${dataset.history.windowSize} commits`), 'the card title');
    assert.equal(card.trend, health.trend, 'the host\'s trend sentence');
    assert.equal(card.stripVisible, true);
    assert.equal(card.bars, windows * 3, 'one bar per window and series');
    // Six words (labels, values) and ONE mesh for every bar and track (#668):
    // as a-planes the strip cost up to 33 draw calls when the panel was in view.
    assert.equal(card.drawables, 7, `the strip draws its bars as one mesh: ${card.drawables} meshes`);
    assert.deepEqual(card.current, ['truckFactor', 'orphaned', 'storms'], 'the last window is highlighted in each row');
    assert.match(card.values.truckFactor, new RegExp(`^${last.truckFactor}( |$)`));
    assert.match(card.values.orphaned, new RegExp(`^${last.orphaned}( |$)`));
    console.log(`[forecast-harness] #654: ${windows} windows, trend "${health.trend}"`);
    await shot(page, '20-health-card');
    await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('knowledge'));
    await sleep(500);
    assert.equal(await page.evaluate(() => document.querySelector('[data-codexr-role="forecast health-trend"]').getAttribute('value')), health.trend, 'the card stays in the Knowledge layer');
    await shot(page, '21-health-card-knowledge');
    await context.close();
}

/**
 * #651: the file card pinned from outside (editor "Show in XR", the risk
 * lens, the project briefing) and the truck-factor banner of the Knowledge
 * layer never overlap on screen. Every file of the sample is revealed in
 * turn from four cameras (overview, wide and oblique, top, the Knowledge
 * framing); after the overlay placer settles, the card's and the banner's
 * projected rectangles must not intersect. The card's rectangle comes from
 * its known size (its border plane updates its geometry a frame later).
 */
async function runOverlayScenario(browser, port) {
    const { page, context } = await openPage(browser, port, process.env.FORECAST_DATASET ? `&dataset=${process.env.FORECAST_DATASET}` : '');
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0);
    await page.evaluate(() => window.CodeXRForecastHarness.hideControls());
    await page.evaluate(() => window.CodeXRForecastRuntime.setLayer('knowledge'));
    await page.evaluate(() => {
        window.__overlayCheck = function (mode) {
            const T = window.AFRAME.THREE;
            const v = window.CodeXRForecastRuntime.__testing.getView();
            const camera = document.querySelector('a-scene').camera;
            camera.parent.updateMatrixWorld(true);
            camera.updateMatrixWorld(true);
            function project(object3D, halfWidth, halfHeight) {
                object3D.updateWorldMatrix(true, false);
                const rect = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
                [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([u, w]) => {
                    const p = object3D.localToWorld(new T.Vector3(u * halfWidth, w * halfHeight, 0)).project(camera);
                    rect.x0 = Math.min(rect.x0, p.x); rect.x1 = Math.max(rect.x1, p.x);
                    rect.y0 = Math.min(rect.y0, p.y); rect.y1 = Math.max(rect.y1, p.y);
                });
                return rect;
            }
            // What the viewer sees (#651, close range): corners behind the camera
            // project mirrored, so the plain bounding rectangles above are only
            // trusted while the whole plane is in front and seen head-on enough.
            // Convex polygons in NDC: what the viewer sees of a plane is its four
            // corners, clipped at the camera's near plane, projected, and cut to the
            // viewport; two planes overlap when those polygons intersect.
            function clipPolygon(subject, clip) {
                const sign = Math.sign(clip.reduce((sum, p, i) => { const q = clip[(i + 1) % clip.length]; return sum + p.x * q.y - q.x * p.y; }, 0)) || 1;
                let out = subject;
                clip.forEach((a, i) => {
                    const b = clip[(i + 1) % clip.length];
                    const inside = (p) => sign * ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) >= 0;
                    const cross = (p, q) => {
                        const d = (b.x - a.x) * (q.y - p.y) - (b.y - a.y) * (q.x - p.x);
                        const t = ((b.x - a.x) * (a.y - p.y) - (b.y - a.y) * (a.x - p.x)) / d;
                        return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
                    };
                    const input = out;
                    out = [];
                    input.forEach((p, j) => {
                        const q = input[(j + 1) % input.length];
                        if (inside(q)) { if (!inside(p)) { out.push(cross(p, q)); } out.push(q); } else if (inside(p)) { out.push(cross(p, q)); }
                    });
                });
                return out;
            }
            function polygonArea(poly) {
                return Math.abs(poly.reduce((sum, p, i) => { const q = poly[(i + 1) % poly.length]; return sum + p.x * q.y - q.x * p.y; }, 0)) / 2;
            }
            function seenPolygon(object3D, halfWidth, halfHeight) {
                object3D.updateWorldMatrix(true, false);
                camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
                const local = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, w]) => object3D.localToWorld(new T.Vector3(u * halfWidth, w * halfHeight, 0)).applyMatrix4(camera.matrixWorldInverse));
                const near = -camera.near;
                const front = [];
                local.forEach((a, i) => {
                    const b = local[(i + 1) % local.length];
                    if (a.z <= near) { front.push(a); }
                    if ((a.z <= near) !== (b.z <= near)) { const t = (near - a.z) / (b.z - a.z); front.push(new T.Vector3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, near)); }
                });
                if (front.length < 3) { return []; }
                const ndc = front.map((p) => { const q = p.clone().applyMatrix4(camera.projectionMatrix); return { x: q.x, y: q.y }; });
                return clipPolygon(ndc, [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }]);
            }
            function seenOverlap(a, b) {
                if (a.length < 3 || b.length < 3) { return 0; }
                const both = clipPolygon(a, b);
                return both.length >= 3 ? polygonArea(both) : 0;
            }
            const cardHalf = [(window.CodeXRForecastRuntime.__testing.CARD.width + 0.02) / 2, (v.card.height + 0.02) / 2];
            if (mode === 'card-in-sight') {
                return polygonArea(seenPolygon(v.card.el.object3D, ...cardHalf)) / 4;
            }
            const banner = v.banner.children[0];
            // A banner whose text stepped back for the card (no clear spot in
            // sight, close range) is not covered; the scenarios count those.
            if (!banner.object3D.visible) { return 0; }
            const bannerHalf = [banner.getAttribute('width') / 2, banner.getAttribute('height') / 2];
            if (mode === 'seen') {
                const area = seenOverlap(seenPolygon(v.card.el.object3D, ...cardHalf), seenPolygon(banner.object3D, ...bannerHalf));
                return area > 1e-6 ? area : 0;
            }
            const card = project(v.card.el.object3D, ...cardHalf);
            const back = project(banner.object3D, ...bannerHalf);
            const across = Math.min(card.x1, back.x1) - Math.max(card.x0, back.x0);
            const up = Math.min(card.y1, back.y1) - Math.max(card.y0, back.y0);
            return across > 0 && up > 0 ? across * up : 0;
        };
    });
    const cameras = {
        overview: () => window.CodeXRForecastHarness.camera('overview'),
        wide: () => window.CodeXRForecastHarness.camera('wide'),
        top: () => window.CodeXRForecastHarness.camera('top'),
        knowledge: () => window.CodeXRForecastHarness.lookAt({ x: 0.2, y: 3.0, z: -12.9 }, { x: 0.15, y: 1.45, z: -18.2 }),
    };
    let checked = 0;
    let moved = 0;
    for (const [name, look] of Object.entries(cameras)) {
        await page.evaluate(look);
        await sleep(250);
        const result = await page.evaluate(() => {
            const runtime = window.CodeXRForecastRuntime;
            const overlaps = [];
            const yielded = [];
            let shifted = 0;
            const files = runtime.__testing.getView().files;
            files.forEach((file) => {
                runtime.reveal(file.path);
                const placed = runtime.__testing.settleOverlays();
                if (placed.some((entry) => entry.id === 'card' && (entry.dx || entry.dy))) { shifted += 1; }
                if (placed.some((entry) => entry.id === 'banner' && entry.yielded)) { yielded.push(file.path); }
                const area = window.__overlayCheck();
                if (area > 0) { overlaps.push(`${file.path} (${area.toFixed(4)})`); }
            });
            runtime.reveal(null);
            runtime.focusFile(null);
            return { files: files.length, overlaps, shifted, yielded };
        });
        assert.deepEqual(result.overlaps, [], `camera ${name}: the pinned card covers the truck-factor banner`);
        assert.deepEqual(result.yielded, [], `camera ${name}: from a normal distance the card always finds a clear spot (the banner never has to step back)`);
        checked += result.files;
        moved += result.shifted;
    }
    assert.ok(moved > 0, 'the placer moved the card away from the banner at least once (the check is not vacuous)');
    console.log(`[forecast-harness] #651: ${checked} (camera, file) pairs, card and banner apart; the card stepped aside ${moved} times`);

    // The case of the bug report: an oblique view, a tall file at the back pinned by "Show in XR".
    await page.evaluate(cameras.wide);
    const pinned = await page.evaluate(() => {
        const runtime = window.CodeXRForecastRuntime;
        const files = runtime.__testing.getView().files;
        // The file whose card had to move furthest from home in this view.
        let best = null;
        files.forEach((file) => {
            runtime.reveal(file.path);
            const card = runtime.__testing.settleOverlays().find((entry) => entry.id === 'card');
            const shift = Math.abs(card?.dx || 0) + Math.abs(card?.dy || 0);
            if (!best || shift > best.shift) { best = { path: file.path, shift }; }
        });
        runtime.reveal(best.path);
        return best.path;
    });
    await sleep(900);
    assert.equal(await page.evaluate(() => window.__overlayCheck()), 0);
    await shot(page, '14-knowledge-pinned-card-beside-banner');
    console.log(`[forecast-harness] #651: pinned ${pinned}`);

    // Close range (#651 follow-up): "Show in XR" with fly leaves the camera
    // about a metre from the building, where the card can cross the camera's
    // near plane and fill much of the view. From the pose of each flight, the
    // file just flown to and then every file of the city are pinned in turn;
    // what the viewer sees of the card must never cover the banner.
    const targets = await page.evaluate((count) => {
        const files = window.CodeXRForecastRuntime.__testing.getView().files;
        const step = Math.max(1, Math.floor(files.length / count));
        return files.filter((file, i) => i % step === 0).slice(0, count).map((file) => file.path);
    }, Number(process.env.FORECAST_FLY_TARGETS || 8));
    let closeChecks = 0;
    let closeMoved = 0;
    let rawOnly = 0;
    let closeYields = 0;
    for (const target of targets) {
        await page.evaluate(cameras.overview);
        const before = (await readFlight(page)).flights;
        await page.evaluate((file) => window.CodeXRForecastRuntime.reveal(file, { fly: true }), target);
        const landed = await waitForFlightEnd(page, before, FLIGHT_TIMEOUT_MS);
        assert.equal(landed.reason, 'landed', `the flight to ${target} landed`);
        const result = await page.evaluate((flown) => {
            const runtime = window.CodeXRForecastRuntime;
            const files = runtime.__testing.getView().files;
            const overlaps = [];
            let shifted = 0;
            let raw = 0;
            let yielded = 0;
            runtime.reveal(flown);
            runtime.__testing.settleOverlays();
            // The file just flown to: its card is what the viewer asked for, so it stays in sight.
            const flownInSight = window.__overlayCheck('card-in-sight');
            [flown].concat(files.map((file) => file.path)).forEach((file) => {
                runtime.reveal(file);
                const placed = runtime.__testing.settleOverlays();
                if (placed.some((entry) => entry.id === 'card' && (entry.dx || entry.dy))) { shifted += 1; }
                if (placed.some((entry) => entry.id === 'banner' && entry.yielded)) { yielded += 1; }
                const area = window.__overlayCheck('seen');
                if (area > 0) { overlaps.push(`${file} (${area.toFixed(4)})`); }
                if (!area && window.__overlayCheck() > 0) { raw += 1; }
            });
            return { checked: files.length + 1, overlaps, shifted, raw, yielded, flownInSight };
        }, target);
        assert.deepEqual(result.overlaps, [], `after the fly-to ${target}: the pinned card covers the truck-factor banner`);
        assert.ok(result.flownInSight > 0.05, `after the fly-to ${target}: the flown file's card is in sight (${(result.flownInSight * 100).toFixed(0)}% of the view)`);
        closeChecks += result.checked;
        closeMoved += result.shifted;
        rawOnly += result.raw;
        closeYields += result.yielded;
    }
    assert.ok(closeMoved > 0, 'close up the placer moved the card at least once (the check is not vacuous)');
    console.log(`[forecast-harness] #651 close range: ${targets.length} fly-to poses, ${closeChecks} pinned cards, none over the banner; the card stepped aside ${closeMoved} times, the banner text stepped back ${closeYields} times (${rawOnly} more met it only as plain bounding boxes: off screen, behind the camera or slanted)`);
    // The shot: the last pose, its own file pinned.
    await page.evaluate((file) => { window.CodeXRForecastRuntime.reveal(file); window.CodeXRForecastRuntime.__testing.settleOverlays(); }, targets[targets.length - 1]);
    await sleep(900);
    assert.equal(await page.evaluate(() => window.__overlayCheck('seen')), 0);
    await shot(page, '15-knowledge-card-after-fly-to');
    await context.close();
}

/**
 * #707 (VR review, frameloop): "Show in XR" with a fly asked for while the
 * user is in a headset. The flight is desktop-only, so it is dropped (the
 * file stays focused); it used to wait on window animation frames, which a
 * headset does not fire during an immersive session, and then fly the
 * camera after exit-vr. test/helpers/headsetEmulation.cjs holds the window's
 * frames for the session and answers them on exit, as a headset does.
 */
/**
 * Team ghosts (#1010, #1011): the Team layer replays who touched what over the
 * sample city (sample-team.json, the history the server writes as
 * team-<rev>.json), the ghosts move, buildings rise as files are born, the
 * timeline seeks and plays, one ghost can be followed, and the newcomer tour
 * runs on the Briefing tour engine with the guide ghost presenting each stop.
 */
function readTeam(page) {
    return page.evaluate(() => {
        const runtime = window.CodeXRForecastRuntime;
        const team = runtime.getTeamState();
        const hud = document.querySelector('.cxg-hud');
        const play = document.querySelector('[data-codexr-team="play"]');
        return {
            ...team,
            hudText: hud ? hud.textContent : '',
            playButton: play ? { visible: play.object3D.visible, label: play.querySelector('a-text')?.getAttribute('value') } : null,
        };
    });
}

async function runTeamScenario(browser, port) {
    const sampleTeam = JSON.parse(fs.readFileSync(path.join(projectRoot, 'test', 'manual', 'forecast', 'sample-team.json'), 'utf8'));
    const { page, context } = await openPage(browser, port);
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0 && window.CodeXRForecastRuntime.getTeamState().available);
    await page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    let team = await readTeam(page);
    assert.equal(team.layer, false, 'the city opens on the Weather layer');
    assert.equal(team.events > 0, true, 'the team history reached the scene');

    // Today's city: the Team layer opens at the end of the history (#1013: the hosts' "Show the Team Ghosts").
    assert.deepEqual(await page.evaluate(() => window.CodeXRForecastRuntime.showTeam()), { shown: true, replaying: false });
    await sleep(800);
    team = await readTeam(page);
    assert.equal(team.layer, true);
    assert.equal(team.clock, team.end, 'entering the layer shows today');
    assert.equal(team.unborn, 0, 'every building stands today');
    assert.equal(team.applied, team.events, 'the whole history is applied');
    const visible = team.ghosts.filter((ghost) => ghost.visible);
    assert.equal(visible.length, sampleTeam.authors.length, 'one ghost per person (the sample has two)');
    assert.ok(visible.every((ghost) => /^[A-Z]/.test(ghost.label)), `ghosts carry initials (${visible.map((g) => g.label).join(', ')})`);
    assert.equal(team.hud, true, 'the desktop timeline is shown');
    assert.match(team.hudText, /Newcomer tour/);
    assert.equal(team.playButton.visible, true, 'the panel offers Play in the Team layer');
    const colours = await page.evaluate(() => {
        const t = window.CodeXRForecastRuntime.__testing;
        const view = t.getView();
        return view.files.map((_, index) => t.teamColor(index));
    });
    assert.ok(new Set(colours).size >= 2, 'buildings take the colour of whoever touched them last');
    await shot(page, '40-team-today');

    // Halfway through the history: files born later are not up yet.
    await page.evaluate(() => window.CodeXRForecastRuntime.seekTeam(0.5, true));
    await sleep(900);
    const half = await readTeam(page);
    assert.ok(half.clock > half.start && half.clock < half.end);
    assert.ok(half.applied < half.events, 'only the commits before the cursor are applied');
    assert.ok(half.unborn > 0, 'files born after the cursor are not standing yet');
    await shot(page, '41-team-halfway');

    // Play from the start at 4x: commits land, buildings flash in the ghost's colour.
    await page.evaluate(() => { window.CodeXRForecastRuntime.seekTeam(0, true); window.CodeXRForecastRuntime.setTeamSpeed(4); window.CodeXRForecastRuntime.playTeam(); });
    await waitFor(page, () => {
        const state = window.CodeXRForecastRuntime.getTeamState();
        return state.playing && state.applied > 5 && state.flashing > 0;
    }, null, 30000);
    const playing = await readTeam(page);
    assert.equal(playing.speed, 4);
    assert.match(playing.playButton.label, /Pause/);
    await shot(page, '42-team-replay');
    await page.evaluate(() => window.CodeXRForecastRuntime.pauseTeam());
    const paused = await readTeam(page);
    await sleep(600);
    assert.equal((await readTeam(page)).applied, paused.applied, 'paused: the cursor holds');

    // Follow one ghost: the others and the buildings it never touched step back.
    await page.evaluate(() => window.CodeXRForecastRuntime.seekTeam(1, true));
    const followed = await page.evaluate((initials) => window.CodeXRForecastRuntime.followGhost(initials), sampleTeam.authors[1].initials);
    assert.equal(followed, true, 'a ghost is followed by its initials');
    await sleep(700);
    team = await readTeam(page);
    assert.equal(team.follow, 1);
    const dimmed = team.ghosts.filter((ghost) => ghost.visible && ghost.index !== 1);
    assert.ok(dimmed.every((ghost) => ghost.opacity < team.ghosts[1].opacity), 'the other ghosts fade');
    await shot(page, '43-team-follow');
    await page.evaluate(() => window.CodeXRForecastRuntime.followGhost(null));

    // The newcomer tour: the briefing tour's engine over the team script.
    const started = await page.evaluate(() => window.CodeXRForecastRuntime.startNewcomerTour());
    assert.equal(started.started, true, JSON.stringify(started));
    assert.equal(started.stops, sampleTeam.tour.stops.length);
    let tour = await waitForStop(page, 0);
    assert.equal(tour.source, 'team');
    await waitFor(page, () => window.CodeXRForecastRuntime.getTourState().cardAlpha >= 1, null, 5000);
    tour = await readTour(page);
    assert.match(tour.hud.text, new RegExp(`NEWCOMER TOUR\\s*1 / ${sampleTeam.tour.stops.length}`));
    const intro = await page.evaluate(() => window.CodeXRForecastRuntime.__testing.getView().tourCard.model);
    assert.equal(intro.title, sampleTeam.tour.stops[0].title);
    assert.ok(intro.footer.startsWith(`Stop 1 of ${sampleTeam.tour.stops.length}`));
    await page.evaluate(() => window.CodeXRForecastRuntime.pauseTour());
    await sleep(400);
    await shot(page, '44-team-tour-intro');
    const area = sampleTeam.tour.stops.findIndex((stop) => stop.kind === 'area');
    for (let i = 0; i < area; i += 1) { await page.evaluate(() => window.CodeXRForecastRuntime.nextStop()); }
    tour = await waitForStop(page, area);
    await waitFor(page, () => window.CodeXRForecastRuntime.getTourState().cardAlpha >= 1, null, 5000);
    tour = await readTour(page);
    assertStopInView(tour, 'team area stop');
    assert.equal(tour.guide, sampleTeam.tour.stops[area].guide, 'the stop names its guide');
    team = await readTeam(page);
    assert.equal(team.follow, tour.guide, 'the guide ghost presents the stop');
    const card = await page.evaluate(() => window.CodeXRForecastRuntime.__testing.getView().tourCard.model);
    assert.doesNotMatch(JSON.stringify(card), /\{@\d+\}/, 'people are filled in on the card');
    await page.evaluate(() => window.CodeXRForecastRuntime.pauseTour());
    await sleep(700);
    await shot(page, '45-team-tour-area');
    const hotspot = sampleTeam.tour.stops.findIndex((stop) => stop.kind === 'hotspot');
    if (hotspot > area) {
        for (let i = area; i < hotspot; i += 1) { await page.evaluate(() => window.CodeXRForecastRuntime.nextStop()); }
        tour = await waitForStop(page, hotspot);
        await waitFor(page, () => window.CodeXRForecastRuntime.getTourState().cardAlpha >= 1, null, 5000);
        assertStopInView(await readTour(page), 'team hotspot stop');
        await page.evaluate(() => window.CodeXRForecastRuntime.pauseTour());
        await sleep(700);
        await shot(page, '46-team-tour-hotspot');
    }
    await page.evaluate(() => window.CodeXRForecastRuntime.stopTour());
    await waitFor(page, () => !window.CodeXRForecastRuntime.getTourState().active, null, 15000);
    team = await readTeam(page);
    assert.equal(team.layer, true, 'the tour leaves the city in the Team layer');
    assert.equal(team.follow, null, 'and follows nobody');
    await context.close();

    // A Spanish page reads the Spanish twin (team-<rev>.es.json).
    const es = await openPage(browser, port, '', { locale: 'es-ES' });
    await waitFor(es.page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0 && window.CodeXRForecastRuntime.getTeamState().available);
    await es.page.evaluate(() => window.CodeXRForecastHarness.camera('overview'));
    assert.equal((await readTeam(es.page)).locale, 'es');
    assert.equal((await es.page.evaluate(() => window.CodeXRForecastRuntime.startNewcomerTour())).started, true);
    await waitForStop(es.page, 0);
    await waitFor(es.page, () => window.CodeXRForecastRuntime.getTourState().cardAlpha >= 1, null, 5000);
    const esTour = await readTour(es.page);
    assert.match(esTour.hud.text, /VISITA GUIADA/);
    const esCard = await es.page.evaluate(() => window.CodeXRForecastRuntime.__testing.getView().tourCard.model);
    assert.ok(esCard.footer.startsWith('Parada 1 de'), esCard.footer);
    await es.page.evaluate(() => window.CodeXRForecastRuntime.pauseTour());
    await sleep(400);
    await shot(es.page, '47-team-tour-es');
    await es.context.close();

    // "Replay the Team History" asked before the forecast is there: it waits, then plays from the first commit.
    const slow = await openPage(browser, port, '&delay=1500');
    await waitFor(slow.page, () => !!window.CodeXRForecastRuntime?.showTeam);
    const pending = await slow.page.evaluate(() => window.CodeXRForecastRuntime.showTeam({ replay: true }));
    assert.equal(pending.shown, false);
    assert.equal(pending.pending, true, JSON.stringify(pending));
    await waitFor(slow.page, () => {
        const state = window.CodeXRForecastRuntime.getTeamState();
        return state.layer && state.playing;
    }, null, 30000);
    assert.ok((await readTeam(slow.page)).clock < (await readTeam(slow.page)).end, 'the replay starts from the beginning');
    await slow.context.close();

    // No team history: no Team layer, and the tour waits for one instead of starting empty.
    const bare = await openPage(browser, port, '&team=none');
    await waitFor(bare.page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0);
    await sleep(300);
    assert.equal((await readTeam(bare.page)).available, false);
    const refused = await bare.page.evaluate(() => window.CodeXRForecastRuntime.startNewcomerTour());
    assert.equal(refused.started, false);
    assert.equal(refused.reason, 'no-team');
    const layerShown = await bare.page.evaluate(() => {
        const button = window.CodeXRForecastRuntime.__testing.getView() && document.querySelector('[data-codexr-forecast-layer="team"]');
        return button ? button.object3D.visible : null;
    });
    assert.notEqual(layerShown, true, 'no Team button without a team history');
    await bare.context.close();
    console.log('[forecast-harness] OK: team ghosts, replay and newcomer tour');
}

async function runHeadsetScenario(browser, port) {
    const { page, context } = await openPage(browser, port);
    await waitFor(page, () => window.CodeXRForecastRuntime?.getState?.().buildings > 0);
    const target = await page.evaluate(() => window.CodeXRForecastRuntime.__testing.getView().files[0].path);
    await page.evaluate(() => window.CodeXRAnalysisModeRuntime.changeAnalysis('selection'));
    await waitFor(page, () => window.CodeXRAnalysisModeRuntime.getState().mode === 'selection');
    await emulateHeadset(page);
    const flightsBefore = (await readFlight(page)).flights;
    await page.evaluate((file) => window.CodeXRForecastRuntime.reveal(file, { fly: true }), target);
    await waitFor(page, () => window.CodeXRForecastRuntime.getState().buildings > 0
        && window.CodeXRAnalysisModeRuntime.getState().mode === 'forecast');
    await sleep(1500);
    assert.equal(await page.evaluate(() => window.CodeXRForecastRuntime.getState().focusPath), target, 'the file stays focused in the headset');
    assert.equal((await readFlight(page)).flights, flightsBefore, 'no flight inside the headset');
    assert.ok((await headsetStats(page)).sessionFrames > 0);
    await exitHeadset(page);
    // The old poll needed five more steady frames after exit before flying;
    // a software-rendered page runs a few frames a second.
    await sleep(6000);
    const after = await readFlight(page);
    assert.equal(after.flights, flightsBefore, `the dropped flight is not replayed after exit-vr: ${JSON.stringify({ flights: after.flights, label: after.label })}`);
    await context.close();
    console.log('[forecast-harness] headset: a fly asked for in VR is dropped, not replayed after exit.');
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
            if (process.argv.includes('--tour-vr')) {
                await runTourImmersiveScenario(browser, port);
            } else if (process.argv.includes('--tour')) {
                await runTourScenario(browser, port);
            } else if (process.argv.includes('--team')) {
                await runTeamScenario(browser, port);
            } else if (process.argv.includes('--lifecycle')) {
                await runLifecycleScenario(browser, port);
            } else if (process.argv.includes('--climate')) {
                await runClimateScenario(browser, port);
            } else {
                await runScenario(browser, port);
                await runKnowledgeScenario(browser, port);
                await runClimateScenario(browser, port);
                await runLifecycleScenario(browser, port);
                await runHealthScenario(browser, port);
                await runOverlayScenario(browser, port);
                await runTourScenario(browser, port);
                await runTeamScenario(browser, port);
                await runErrorScenario(browser, port);
                await runHeadsetScenario(browser, port);
            }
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
