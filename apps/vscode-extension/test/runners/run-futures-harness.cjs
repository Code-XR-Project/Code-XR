/**
 * Alternative futures harness runner (#1006): serves the extension folder,
 * opens test/manual/futures-harness.html in Playwright Chromium and checks
 * that the base city and one city per future build from the sample session
 * (test/manual/futures/buildSampleDataset.cjs): one shared ground plan, four
 * instanced meshes whatever the files, a plaque per city with the Suggested
 * badge, the hover card from a real pointer, the controller panel, the
 * two-press Adopt, the camera flight to a city (a cut under reduced motion),
 * a session still running and a repository without futures. Takes
 * screenshots on the way.
 *
 *   node test/runners/run-futures-harness.cjs           run the scenario
 *   node test/runners/run-futures-harness.cjs --serve   only serve the page
 *
 * Screenshots go to $FUTURES_SHOT_DIR when set, else output/futures-harness/screenshots.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launchHarnessChromium, VENDOR } = require('../helpers/harnessBrowser.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const samplePath = path.join(projectRoot, 'test', 'manual', 'futures', 'sample-dataset.json');
const outputRoot = path.join(projectRoot, 'output', 'futures-harness');
const screenshotRoot = process.env.FUTURES_SHOT_DIR ? path.resolve(process.env.FUTURES_SHOT_DIR) : path.join(outputRoot, 'screenshots');

const CONTENT_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };

function createServer() {
    return http.createServer((request, response) => {
        const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
        const filePath = path.normalize(path.join(projectRoot, decodeURIComponent(requestUrl.pathname)));
        if (!filePath.startsWith(projectRoot) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
            response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            response.end('not found');
            return;
        }
        response.writeHead(200, { 'content-type': CONTENT_TYPES[path.extname(filePath)] || 'application/octet-stream', 'cache-control': 'no-store' });
        fs.createReadStream(filePath).pipe(response);
    });
}

function listen(server) {
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function snapshot(page) {
    return page.evaluate(() => window.CodeXRFuturesHarness.snapshot());
}

async function waitFor(page, predicate, arg, timeout = 20000) {
    await page.waitForFunction(predicate, arg, { timeout, polling: 100 });
}

async function shot(page, name) {
    const file = path.join(screenshotRoot, `${name}.png`);
    await page.screenshot({ path: file });
    console.log(`[futures-harness] screenshot ${file}`);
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
    await page.goto(`http://127.0.0.1:${port}/test/manual/futures-harness.html?bust=${Date.now()}${query}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRFuturesRuntime?.getState?.().buildings > 0);
    await page.evaluate(() => window.CodeXRFuturesHarness.hideControls());
    return { page, context };
}

/** Screen position (CSS px) of a building's roof in a city, from the live view. */
async function buildingOnScreen(page, cityId, filePath) {
    return page.evaluate(([city, file]) => {
        const t = window.CodeXRFuturesRuntime.__testing;
        const view = t.getView();
        const c = view.dataset.cities.findIndex((entry) => entry.id === city);
        const f = view.dataset.paths.indexOf(file);
        const top = view.tops[c + ':' + f];
        const scene = document.querySelector('a-scene');
        const THREE = window.AFRAME.THREE;
        const point = new THREE.Vector3(top.x, (top.base + top.y) / 2, top.z);
        document.getElementById('codexrFuturesRoot').object3D.localToWorld(point);
        point.project(scene.camera);
        const rect = scene.canvas.getBoundingClientRect();
        return { x: rect.left + (point.x + 1) / 2 * rect.width, y: rect.top + (1 - point.y) / 2 * rect.height, city: c, file: f };
    }, [cityId, filePath]);
}

async function runScenario(browser, port) {
    const sample = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
    const { page, context } = await openPage(browser, port);
    await page.evaluate(() => window.CodeXRFuturesHarness.camera('overview'));
    await sleep(900);
    let state = await snapshot(page);
    assert.ok(state.sent.includes('futures-state-request'), 'activation asks the server for the futures');
    assert.deepEqual(state.modeOptions.at(-1), { id: 'futures', disabled: false, color: '#e879f9' }, 'enabled once capabilities.futures arrives');
    assert.equal(state.panel, true, 'the controller view is registered');
    assert.deepEqual(state.cities, ['base', 'A', 'B', 'C']);
    assert.equal(state.files, sample.paths.length);
    const solids = sample.cities.reduce((total, city) => total + city.buildings.filter((b) => b && !b.ghost).length, 0);
    assert.equal(state.buildings, solids, 'one instanced building per file per city');
    assert.equal(state.plates, sample.districts.length * sample.cities.length, 'the same district plates under every city');
    assert.equal(state.meshes, 4, 'grounds, plates, buildings, ghosts: four meshes whatever the files or futures');
    assert.equal(state.plaques, 4);
    assert.equal(state.hint, '');
    const badges = await page.evaluate(() => Array.from(document.querySelectorAll('[data-codexr-futures-badge]')).map((el) => el.getAttribute('data-codexr-futures-badge')));
    assert.deepEqual(badges, ['SUGGESTED']);
    await shot(page, '01-overview-all-cities');

    // A real pointer over A's pricing.ts: the hover card names the city and its numbers.
    await page.evaluate(() => window.CodeXRFuturesHarness.closeUp(1));
    await sleep(700);
    const target = await buildingOnScreen(page, 'A', 'src/pricing.ts');
    await page.mouse.move(target.x, target.y);
    await waitFor(page, ([c, f]) => {
        const hover = window.CodeXRFuturesRuntime.getState().hover;
        return !!hover && hover.city === c && hover.file === f;
    }, [target.city, target.file], 10000);
    const cardVisible = await page.evaluate(() => document.querySelector('[data-codexr-futures-card]').object3D.visible);
    assert.equal(cardVisible, true, 'the hover card shows');
    await sleep(300);
    await shot(page, '02-closeup-hover-card');
    await page.mouse.move(5, 5);

    // The controller panel, then the two-press Adopt.
    await page.evaluate(() => window.CodeXRFuturesHarness.camera('panel'));
    await sleep(800);
    await shot(page, '03-controller-panel');
    await page.evaluate(() => window.CodeXRFuturesRuntime.adopt('A'));
    state = await snapshot(page);
    assert.deepEqual(state.confirm, { action: 'adopt', id: 'A' });
    assert.ok(!state.sent.includes('futures-adopt'), 'the first press only arms');
    await sleep(300);
    await shot(page, '04-adopt-confirm');
    await page.evaluate(() => window.CodeXRFuturesRuntime.adopt('A'));
    await waitFor(page, () => /Adopted future A into main/.test(window.CodeXRFuturesRuntime.getState().status));
    assert.ok((await snapshot(page)).sent.includes('futures-adopt'));

    // Focus flies the desktop camera to the city.
    await page.evaluate(() => window.CodeXRFuturesHarness.camera('overview'));
    const flight = await page.evaluate(() => window.CodeXRFuturesRuntime.focusCity('B'));
    assert.equal(flight.shown, true);
    assert.equal(flight.flight.flown, true);
    await sleep(3500);
    await shot(page, '05-focus-city-B');
    await context.close();
}

async function runReducedMotionScenario(browser, port) {
    const { page, context } = await openPage(browser, port, '', { reducedMotion: 'reduce' });
    const flight = await page.evaluate(() => window.CodeXRFuturesRuntime.focusCity('C'));
    assert.equal(flight.flight.reason, 'cut', 'reduced motion: the camera cuts, it does not fly');
    assert.equal((await snapshot(page)).motion, false);
    await context.close();
}

async function runRunningScenario(browser, port) {
    const { page, context } = await openPage(browser, port, '&dataset=sample-dataset-running.json');
    await page.evaluate(() => window.CodeXRFuturesHarness.camera('overview'));
    await sleep(900);
    const state = await snapshot(page);
    assert.deepEqual(state.cities, ['base', 'A', 'B', 'C']);
    const statuses = await page.evaluate(() => window.CodeXRFuturesRuntime.__testing.getView().dataset.cities.map((city) => city.status));
    assert.deepEqual(statuses, ['base', 'ready', 'measuring', 'running']);
    await shot(page, '06-futures-running');
    await context.close();
}

/**
 * A large project (#1006 performance): the sample session over 2,000 more
 * files, written next to the samples for the page to fetch and removed
 * afterwards. Untouched files travel as the 'unchanged' shorthand.
 */
const LARGE_EXTRA_FILES = 2000;
const largePath = path.join(projectRoot, 'test', 'manual', 'futures', 'sample-dataset-large.json');

function writeLargeDataset() {
    const sample = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
    const side = Math.ceil(Math.sqrt(LARGE_EXTRA_FILES));
    const cell = 1 / side;
    const scale = 0.5;
    const shrunk = sample.lots.map((lot) => ({ ...lot, x: lot.x * scale - 0.25, z: lot.z * scale - 0.25, w: lot.w * scale, d: lot.d * scale }));
    const extraLots = Array.from({ length: LARGE_EXTRA_FILES }, (_, i) => ({ x: -0.5 + cell * ((i % side) + 0.5), z: -0.5 + cell * (Math.floor(i / side) + 0.5), w: cell * 0.8, d: cell * 0.8, depth: 1 }));
    const base = sample.cities.find((city) => city.kind === 'base').buildings.find(Boolean);
    const extraBase = Array.from({ length: LARGE_EXTRA_FILES }, (_, i) => ({ ...base, height: Math.round(((i * 37) % 100) / 100 * 1e4) / 1e4 }));
    const large = {
        ...sample,
        paths: [...sample.paths, ...Array.from({ length: LARGE_EXTRA_FILES }, (_, i) => `big/d${i % 40}/f${i}.ts`)],
        lots: [...shrunk, ...extraLots.map((lot) => ({ ...lot, x: lot.x * 0.45 + 0.27, z: lot.z * 0.45 + 0.27, w: lot.w * 0.45, d: lot.d * 0.45 }))],
        cities: sample.cities.map((city) => ({ ...city, buildings: [...city.buildings, ...(city.kind === 'base' ? extraBase : extraBase.map(() => 'unchanged'))] })),
    };
    fs.writeFileSync(largePath, JSON.stringify(large));
    return { bytes: fs.statSync(largePath).size, files: large.paths.length, solids: large.cities.length * large.paths.length - large.cities.reduce((n, city) => n + city.buildings.filter((b) => !b || b.ghost).length, 0) };
}

async function runLargeScenario(browser, port) {
    const written = writeLargeDataset();
    try {
        const started = Date.now();
        const { page, context } = await openPage(browser, port, '&dataset=sample-dataset-large.json');
        const loadMs = Date.now() - started;
        await page.evaluate(() => window.CodeXRFuturesHarness.camera('overview'));
        const state = await snapshot(page);
        assert.equal(state.files, written.files);
        const drawn = await page.evaluate(() => window.CodeXRFuturesRuntime.getState().buildings);
        assert.equal(drawn, written.solids, 'one instance per file per city, the shorthand included');
        // JavaScript per frame (scene tick and the pointer's raycast over every
        // instance). Frame times themselves are not asserted: headless Chromium
        // rasterises in software, so they measure the CPU, not a GPU.
        const perFrame = await page.evaluate(() => new Promise((resolve) => {
            const scene = document.querySelector('a-scene');
            const total = { tick: 0, ray: 0, frames: 0 };
            const tick = scene.tick.bind(scene);
            scene.tick = (...args) => { const t = performance.now(); tick(...args); total.tick += performance.now() - t; total.frames += 1; };
            document.querySelectorAll('[raycaster]').forEach((el) => {
                const component = el.components.raycaster;
                const check = component.checkIntersections.bind(component);
                component.checkIntersections = (...args) => { const t = performance.now(); check(...args); total.ray += performance.now() - t; };
            });
            setTimeout(() => resolve({ tick: total.tick / Math.max(1, total.frames), ray: total.ray / Math.max(1, total.frames) }), 2500);
        }));
        console.log(`[futures-harness] large project: ${written.files} files x ${state.cities.length} cities, ${drawn} instances, dataset ${Math.round(written.bytes / 1024)} KB, ready in ${loadMs} ms, per frame ${perFrame.tick.toFixed(2)} ms tick + ${perFrame.ray.toFixed(2)} ms raycast`);
        assert.ok(perFrame.tick + perFrame.ray < 8, 'the scene JavaScript leaves the frame budget to the GPU');
        assert.ok(loadMs < 15000, `ready in ${loadMs} ms`);
        await shot(page, '08-large-project');
        await context.close();
    } finally {
        fs.rmSync(largePath, { force: true });
    }
}

async function runNoneScenario(browser, port) {
    const { page, context } = await openPage(browser, port, '&dataset=sample-dataset-none.json');
    await page.evaluate(() => window.CodeXRFuturesHarness.camera('overview'));
    await sleep(600);
    const state = await snapshot(page);
    assert.deepEqual(state.cities, ['base']);
    assert.equal(state.hint, 'No alternative futures yet');
    await shot(page, '07-no-futures');
    await context.close();
}

async function main() {
    const serveOnly = process.argv.includes('--serve');
    require('../manual/buildAssembledRuntimes.cjs').buildAssembledRuntimes();
    fs.mkdirSync(screenshotRoot, { recursive: true });
    fs.mkdirSync(outputRoot, { recursive: true });
    fs.writeFileSync(path.join(outputRoot, 'browser-console.log'), '', 'utf8');
    const server = createServer();
    const port = await listen(server);
    const url = `http://127.0.0.1:${port}/test/manual/futures-harness.html`;
    try {
        if (serveOnly) {
            console.log(`[futures-harness] serving ${url}`);
            await new Promise((resolve) => { process.on('SIGINT', resolve); process.on('SIGTERM', resolve); });
            return;
        }
        let chromium;
        try {
            ({ chromium } = require('playwright'));
        } catch {
            console.log(`[futures-harness] Playwright is not installed; open ${url} with --serve.`);
            return;
        }
        // HARNESS_CHROMIUM: a Chromium build other than the one this Playwright expects (a preinstalled one).
        const browser = await launchHarnessChromium(chromium, process.env.HARNESS_CHROMIUM ? { executablePath: process.env.HARNESS_CHROMIUM } : {});
        try {
            await runScenario(browser, port);
            await runReducedMotionScenario(browser, port);
            await runRunningScenario(browser, port);
            await runNoneScenario(browser, port);
            await runLargeScenario(browser, port);
            console.log('[futures-harness] all scenarios passed');
        } catch (error) {
            console.error(`[futures-harness] failed; browser console in ${path.join(outputRoot, 'browser-console.log')}`);
            throw error;
        } finally {
            await browser.close();
        }
    } finally {
        server.close();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
