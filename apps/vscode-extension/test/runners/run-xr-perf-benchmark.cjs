/* global window, document, WebGL2RenderingContext -- evaluated inside the page by Playwright */
/**
 * XR performance benchmark (epic #470): opens the Agent Flow harness in
 * Playwright Chromium, plays the sample session and records the per-frame
 * cost of the scene, so a change can be measured before and after.
 *
 *   node test/runners/run-xr-perf-benchmark.cjs                  measure, write JSON + Markdown
 *   node test/runners/run-xr-perf-benchmark.cjs --runs 3         median of 3 runs per scenario
 *   node test/runners/run-xr-perf-benchmark.cjs --baseline a.json   also print a before/after table
 *   node test/runners/run-xr-perf-benchmark.cjs --scenarios replay,forecast-weather   only these scenarios
 *
 * The first three scenarios are the Agent Flow ones the XR performance epic
 * (#470, #621) measured; keep them unchanged so numbers stay comparable. The
 * others (#660) put the night-10dic layers under the same instrument: Agent
 * Flow with forecast weather and the Director, the Code Forecast city per
 * layer, and the dependency graph with and without the smells overlay.
 *
 * Output goes to $XR_PERF_OUT_DIR when set, else output/xr-perf/.
 *
 * What the numbers mean:
 * - drawCalls / triangles / textMeshes / materials / programs are exact counts
 *   from the renderer and the scene graph, independent of the machine.
 * - shaderCompiles counts WebGL programs linked WHILE PLAYING: each one is a
 *   stall of tens of milliseconds on a headset.
 * - allocKBPerFrame sums every rise of the JS heap between frames: garbage
 *   the collector must reclaim later (GC pauses).
 * - tickMs is the JavaScript of every A-Frame tick handler per frame. It is
 *   real CPU time on this machine; a Quest is roughly 3-4x slower.
 * - uploadKBPerFrame is buffer data sent to the GPU per frame.
 * - frameMs is tick + renderer.render + tock: the main-thread CPU of one
 *   frame (tock is where A-Frame runs the raycasters, after the render).
 * - raycastMs / raycastsPerFrame time every raycaster component check
 *   (object refresh, intersection test, hover events) per frame.
 * The headless browser renders with SwiftShader (on the CPU), so frame rate
 * and draw time are NOT reported: they would measure the emulator.
 */
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launchHarnessChromium, VENDOR } = require('../helpers/harnessBrowser.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const outputRoot = process.env.XR_PERF_OUT_DIR
    ? path.resolve(process.env.XR_PERF_OUT_DIR)
    : path.join(projectRoot, 'output', 'xr-perf');

const CONTENT_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png' };

function createServer() {
    return http.createServer((request, response) => {
        const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
        const filePath = path.normalize(path.join(projectRoot, decodeURIComponent(requestUrl.pathname)));
        if (!filePath.startsWith(projectRoot) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
            response.writeHead(404);
            response.end('not found');
            return;
        }
        response.writeHead(200, { 'content-type': CONTENT_TYPES[path.extname(filePath)] || 'application/octet-stream', 'cache-control': 'no-store' });
        fs.createReadStream(filePath).pipe(response);
    });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Installed before any page script: counts GL work and wraps the scene's tick and render. */
function instrument() {
    const gl = WebGL2RenderingContext.prototype;
    const counters = { programs: 0, uploadBytes: 0 };
    const linkProgram = gl.linkProgram;
    gl.linkProgram = function () { counters.programs += 1; return linkProgram.apply(this, arguments); };
    for (const name of ['bufferData', 'bufferSubData']) {
        const original = gl[name];
        gl[name] = function (target, data) {
            if (data && typeof data === 'object' && data.byteLength) { counters.uploadBytes += data.byteLength; }
            return original.apply(this, arguments);
        };
    }
    const bench = { counters, recording: false, frames: [], placerMs: 0, placerTicks: 0 };
    window.__xrPerf = bench;
    // The shared label placer (#611, #675): every placer a scene creates has
    // its tick timed, so one frame's placer cost (a whole overlap check, or
    // one slice of it) is measured on its own. The common runtime assigns
    // window.CodeXRCommonRuntime once; the setter wraps it as it lands.
    let commonRuntime;
    Object.defineProperty(window, 'CodeXRCommonRuntime', {
        configurable: true,
        get() { return commonRuntime; },
        set(api) {
            commonRuntime = api;
            const create = api?.createLabelPlacer;
            if (typeof create !== 'function' || create.__xrPerf) { return; }
            api.createLabelPlacer = function () {
                const placer = create.apply(this, arguments);
                const tick = placer.tick;
                placer.tick = function () {
                    const start = performance.now();
                    try { return tick.apply(this, arguments); } finally { bench.placerMs += performance.now() - start; bench.placerTicks += 1; }
                };
                return placer;
            };
            api.createLabelPlacer.__xrPerf = true;
        },
    });
    (function hook() {
        const scene = document.querySelector('a-scene');
        if (!scene || !scene.renderer || !scene.tick || !window.AFRAME) { setTimeout(hook, 30); return; }
        const renderer = scene.renderer;
        renderer.info.autoReset = false;
        // One frame is tick -> render -> tock (A-Frame runs the raycasters in
        // tock, after the render). The frame is pushed when the next tick starts.
        let frame = null;
        const flush = () => {
            if (frame && bench.recording) {
                frame.frameMs = frame.tickMs + frame.renderMs + frame.tockMs;
                frame.placerMs = bench.placerMs;
                bench.frames.push(frame);
            }
            bench.placerMs = 0;
            frame = { tickMs: 0, renderMs: 0, tockMs: 0, raycastMs: 0, raycasts: 0, drawCalls: 0, triangles: 0, allocBytes: 0, uploadBytes: 0 };
        };
        const tick = scene.tick.bind(scene);
        scene.tick = function (time, delta) {
            flush();
            const start = performance.now();
            tick(time, delta);
            frame.tickMs = performance.now() - start;
        };
        const tock = scene.tock.bind(scene);
        scene.tock = function (time, delta, camera) {
            const start = performance.now();
            tock(time, delta, camera);
            if (frame) { frame.tockMs += performance.now() - start; }
        };
        // Every raycaster component check (cursor, laser, gaze): refresh of
        // its object list, the intersection test and the hover events.
        const raycasterProto = window.AFRAME.components.raycaster?.Component?.prototype;
        if (raycasterProto?.checkIntersections) {
            const check = raycasterProto.checkIntersections;
            raycasterProto.checkIntersections = function () {
                const start = performance.now();
                const result = check.apply(this, arguments);
                if (frame) { frame.raycastMs += performance.now() - start; frame.raycasts += 1; }
                return result;
            };
        }
        const render = renderer.render.bind(renderer);
        let lastHeap = performance.memory ? performance.memory.usedJSHeapSize : 0;
        let lastUpload = 0;
        renderer.render = function (sceneObject, camera) {
            renderer.info.reset();
            const start = performance.now();
            render(sceneObject, camera);
            const heap = performance.memory ? performance.memory.usedJSHeapSize : 0;
            if (frame) {
                frame.renderMs += performance.now() - start;
                frame.drawCalls += renderer.info.render.calls;
                frame.triangles += renderer.info.render.triangles;
                frame.allocBytes += Math.max(0, heap - lastHeap);
                frame.uploadBytes += counters.uploadBytes - lastUpload;
            }
            lastHeap = heap;
            lastUpload = counters.uploadBytes;
        };
    })();
}

/** Scene-graph counts of what is visible now. */
function sceneCounts() {
    const scene = document.querySelector('a-scene');
    const materials = new Set();
    let drawables = 0;
    let transparent = 0;
    const visible = (object) => { for (let o = object; o; o = o.parent) { if (!o.visible) { return false; } } return true; };
    scene.object3D.traverse((object) => {
        if (!(object.isMesh || object.isLine || object.isSprite || object.isPoints) || !visible(object)) { return; }
        drawables += 1;
        [].concat(object.material).forEach((material) => {
            materials.add(material);
            if (material.transparent) { transparent += 1; }
        });
    });
    const textMeshes = [...document.querySelectorAll('[text]')].filter((el) => {
        const mesh = el.getObject3D?.('text');
        return mesh && visible(mesh);
    }).length;
    return { drawables, transparent, materials: materials.size, textMeshes, programsTotal: scene.renderer.info.programs.length };
}

function percentile(values, ratio) {
    if (!values.length) { return 0; }
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

function summarize(frames, counts, programsCompiled, seconds) {
    const avg = (key) => frames.reduce((sum, f) => sum + f[key], 0) / Math.max(1, frames.length);
    const ticks = frames.map((f) => f.tickMs);
    const frameTimes = frames.map((f) => f.frameMs || 0);
    const raycasts = frames.map((f) => f.raycastMs || 0);
    const placer = frames.map((f) => f.placerMs || 0);
    return {
        frames: frames.length,
        drawCallsAvg: round(avg('drawCalls'), 1),
        drawCallsMax: Math.max(0, ...frames.map((f) => f.drawCalls)),
        trianglesAvg: Math.round(avg('triangles')),
        textMeshes: counts.textMeshes,
        visibleDrawables: counts.drawables,
        transparentDrawables: counts.transparent,
        materials: counts.materials,
        programsTotal: counts.programsTotal,
        shaderCompiles: programsCompiled,
        tickMsP50: round(percentile(ticks, 0.5)),
        tickMsP95: round(percentile(ticks, 0.95)),
        tickMsMax: round(Math.max(0, ...ticks)),
        frameMsP50: round(percentile(frameTimes, 0.5)),
        frameMsP95: round(percentile(frameTimes, 0.95)),
        raycastMsAvg: round(avg('raycastMs'), 3),
        raycastMsP95: round(percentile(raycasts, 0.95), 3),
        raycastsPerFrame: round(avg('raycasts'), 2),
        placerMsAvg: round(placer.reduce((sum, value) => sum + value, 0) / Math.max(1, placer.length), 3),
        placerMsP99: round(percentile(placer, 0.99), 2),
        placerMsMax: round(Math.max(0, ...placer), 2),
        placerFramesOver2Ms: placer.filter((value) => value > 2).length,
        allocKBPerFrame: round(avg('allocBytes') / 1024, 1),
        allocMBPerSecond: round(frames.reduce((s, f) => s + f.allocBytes, 0) / 1e6 / seconds),
        uploadKBPerFrame: round(avg('uploadBytes') / 1024, 1),
    };
}

const SCENARIOS = [
    { id: 'paused', label: 'Session open, paused at its end', toggles: {}, play: false, seconds: 5 },
    { id: 'replay', label: 'Full replay from step 0', toggles: {}, play: true, seconds: 30 },
    { id: 'replay-all-layers', label: 'Full replay, heat + blast + rings on', toggles: { heat: true, blast: true, rings: true }, play: true, seconds: 30 },
    { id: 'replay-forecast', label: 'Agent Flow full replay, forecast weather on (#629)', query: 'dataset=forecast-dataset.json', toggles: {}, play: true, seconds: 30 },
    { id: 'replay-forecast-director', label: 'Agent Flow full replay, forecast weather + Director camera (#620)', query: 'dataset=forecast-dataset.json', toggles: {}, play: true, director: true, seconds: 30 },
    { id: 'forecast-weather', label: 'Code Forecast city, weather layer (clouds, rain, bolts)', page: 'forecast', layer: 'weather', seconds: 10 },
    { id: 'forecast-climate', label: 'Code Forecast city, climate layer: storm, fog and sun per district (#988)', page: 'forecast', layer: 'climate', seconds: 10 },
    { id: 'forecast-knowledge', label: 'Code Forecast city, knowledge layer (#640)', page: 'forecast', layer: 'knowledge', seconds: 10 },
    { id: 'forecast-tour', label: 'Code Forecast city, weather layer + Briefing tour flying (#646)', page: 'forecast', layer: 'weather', tour: true, seconds: 15 },
    { id: 'dependency', label: 'Dependency graph (smells fixture), overlay off', page: 'dependency', smells: false, seconds: 10 },
    { id: 'dependency-smells', label: 'Dependency graph, architecture smells overlay on (#624)', page: 'dependency', smells: true, seconds: 10 },
];

const SMELLS_DATASET = './xr-mode-dependency-smells.json';

/** Agent Flow harness: the sample session (or ?dataset=...), from the overview camera. */
async function openAgentFlow(page, port, scenario) {
    const query = scenario.query ? `${scenario.query}&` : '';
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?${query}bust=${Date.now()}`);
    await page.waitForFunction(() => window.CodeXRAgentFlowRuntime?.getState?.().sources > 0, null, { timeout: 60000 });
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.camera('overview'); });
    await page.evaluate(() => window.CodeXRAgentFlowHarness.openSample());
    await page.waitForFunction(() => window.CodeXRAgentFlowRuntime.getState().steps > 0, null, { timeout: 60000 });
    await page.evaluate((toggles) => {
        Object.entries(toggles).forEach(([key, value]) => window.CodeXRAgentFlowRuntime.setToggle(key, value));
        if (Object.keys(toggles).length) { window.CodeXRAgentFlowRuntime.seek(0); }
    }, scenario.toggles || {});
}

/** Code Forecast harness: the sample city on the requested layer, default camera (city and panel). */
async function openForecast(page, port, scenario) {
    await page.goto(`http://127.0.0.1:${port}/test/manual/forecast-harness.html?bust=${Date.now()}`);
    await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().buildings > 0, null, { timeout: 60000 });
    await page.evaluate((layer) => { window.CodeXRForecastHarness.hideControls(); window.CodeXRForecastRuntime.setLayer(layer); }, scenario.layer);
    await page.waitForFunction((layer) => window.CodeXRForecastRuntime.getState().layer === layer, scenario.layer, { timeout: 10000 });
    if (!scenario.tour) { return; }
    await page.waitForFunction(() => window.CodeXRForecastRuntime.getTourState().briefingItems > 0, null, { timeout: 20000 });
}

/** XR mode harness in the dependency graph, on the smells fixture, overlay on or off. */
async function openDependency(page, port, scenario) {
    await page.addInitScript((url) => { window.__DEP_STATE = { datasetUrl: url, projectDatasetUrl: url }; }, SMELLS_DATASET);
    await page.goto(`http://127.0.0.1:${port}/test/manual/xr-mode-cycle-harness.html?bust=${Date.now()}`);
    await page.waitForFunction(() => document.getElementById('scene')?.hasLoaded
        && window.CodeXRDependencyGraphRuntime?.getState?.().snapshot, null, { timeout: 60000 });
    await page.evaluate(() => window.CodeXRDependencyGraphRuntime.__testing.selectDependencyMode());
    await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime.getState().mode === 'dependency-graph'
        && !window.CodeXRAnalysisModeRuntime.getState().transitioning
        && Object.keys(document.getElementById('codexrDependencyGraph')?.components?.['codexr-dependency-graph']?.nodes || {}).length > 0, null, { timeout: 60000 });
    if (!scenario.smells) { return; }
    await page.evaluate(() => document.querySelector('[data-codexr-smells-toggle]').dispatchEvent(new Event('click')));
    await page.waitForFunction(() => document.getElementById('codexrDependencyGraph').components['codexr-dependency-graph']
        .getDebugSnapshot().smells.enabled, null, { timeout: 20000 });
}

const OPENERS = { 'agent-flow': openAgentFlow, forecast: openForecast, dependency: openDependency };

/** Starts what the scenario measures: the Agent Flow replay, and the Director over it. */
async function startScenario(page, scenario) {
    await page.evaluate(({ play, director, tour }) => {
        window.__xrPerf.frames = [];
        window.__xrPerf.recording = true;
        if (play) { window.CodeXRAgentFlowRuntime.seek(0); window.CodeXRAgentFlowRuntime.play(); }
        if (director) { window.CodeXRAgentFlowRuntime.setDirector(true); }
        if (tour) { window.CodeXRForecastRuntime.startTour(); }
    }, { play: !!scenario.play, director: !!scenario.director, tour: !!scenario.tour });
}

async function runScenario(browser, port, scenario) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route(/cdn\.aframe\.io\/fonts\/Roboto-msdf\.(json|png)/, (route) => {
        const name = route.request().url().endsWith('.png') ? 'Roboto-msdf.png' : 'Roboto-msdf.json';
        return route.fulfill({ path: path.join(VENDOR, 'fonts', name) });
    });
    await page.addInitScript(instrument);
    await OPENERS[scenario.page || 'agent-flow'](page, port, scenario);
    await sleep(2500);
    const compiledBefore = await page.evaluate(() => window.__xrPerf.counters.programs);
    await startScenario(page, scenario);
    const started = Date.now();
    let counts = null;
    while (Date.now() - started < scenario.seconds * 1000) {
        await sleep(500);
        const done = scenario.play && await page.evaluate(() => {
            const s = window.CodeXRAgentFlowRuntime.getState();
            return !s.playing && s.stepIndex >= s.steps - 1;
        });
        // Mid-replay, the scene is at its busiest: sample the counts there.
        if (!counts && Date.now() - started > scenario.seconds * 500) { counts = await page.evaluate(sceneCounts); }
        if (done) { break; }
    }
    if (!counts) { counts = await page.evaluate(sceneCounts); }
    const seconds = (Date.now() - started) / 1000;
    const { frames, compiled } = await page.evaluate(() => {
        window.__xrPerf.recording = false;
        return { frames: window.__xrPerf.frames, compiled: window.__xrPerf.counters.programs };
    });
    await page.close();
    if (errors.length) { throw new Error(`${scenario.id}: page errors\n${errors.join('\n')}`); }
    return summarize(frames, counts, compiled - compiledBefore, seconds);
}

function median(results) {
    const keys = Object.keys(results[0]);
    return Object.fromEntries(keys.map((key) => [key, percentile(results.map((r) => r[key]), 0.5)]));
}

const METRICS = [
    ['drawCallsAvg', 'Draw calls / frame (avg)'],
    ['drawCallsMax', 'Draw calls / frame (max)'],
    ['trianglesAvg', 'Triangles / frame (avg)'],
    ['textMeshes', 'Visible text meshes'],
    ['transparentDrawables', 'Visible transparent drawables'],
    ['materials', 'Unique visible materials'],
    ['programsTotal', 'Shader programs (total)'],
    ['shaderCompiles', 'Shader compiles while measuring'],
    ['tickMsP50', 'JS tick p50 (ms)'],
    ['tickMsP95', 'JS tick p95 (ms)'],
    ['tickMsMax', 'JS tick max (ms)'],
    ['frameMsP50', 'Frame CPU p50 (tick + render + tock, ms)'],
    ['frameMsP95', 'Frame CPU p95 (tick + render + tock, ms)'],
    ['raycastMsAvg', 'Raycast / frame (avg ms)'],
    ['raycastMsP95', 'Raycast / frame (p95 ms)'],
    ['raycastsPerFrame', 'Raycaster checks / frame'],
    ['placerMsAvg', 'Label placer / frame (avg ms)'],
    ['placerMsP99', 'Label placer / frame (p99 ms)'],
    ['placerMsMax', 'Label placer, worst frame (ms)'],
    ['placerFramesOver2Ms', 'Frames where the placer took > 2 ms'],
    ['allocKBPerFrame', 'JS garbage / frame (KB)'],
    ['allocMBPerSecond', 'JS garbage / second (MB)'],
    ['uploadKBPerFrame', 'GPU buffer upload / frame (KB)'],
];

function markdown(report, baseline) {
    const lines = [`# XR performance benchmark`, '', `Commit ${report.commit}, ${report.runs} run(s) per scenario, ${report.date}.`, ''];
    for (const scenario of SCENARIOS.filter((entry) => report.scenarios[entry.id])) {
        const now = report.scenarios[scenario.id];
        const before = baseline?.scenarios?.[scenario.id];
        lines.push(`## ${scenario.label}`, '');
        if (before) {
            lines.push(`| Metric | Before (${baseline.commit}) | After (${report.commit}) | Change |`, '|---|---|---|---|');
        } else {
            lines.push('| Metric | Value |', '|---|---|');
        }
        for (const [key, label] of METRICS) {
            if (before) {
                const change = before[key] ? `${round(((now[key] - before[key]) / before[key]) * 100, 0)}%` : (now[key] ? 'new' : '0');
                lines.push(`| ${label} | ${before[key]} | ${now[key]} | ${change} |`);
            } else {
                lines.push(`| ${label} | ${now[key]} |`);
            }
        }
        lines.push('');
    }
    return lines.join('\n');
}

/**
 * Playwright's own build when it is installed, else the newest headless
 * shell under PLAYWRIGHT_BROWSERS_PATH (same fallback as the Agent Flow
 * harness). Compare runs made with the same browser only.
 */
async function launchChromium(chromium, options) {
    try {
        return await launchHarnessChromium(chromium, options);
    } catch (error) {
        const browsersRoot = process.env.PLAYWRIGHT_BROWSERS_PATH;
        if (!/Executable doesn't exist/.test(String(error?.message)) || !browsersRoot || !fs.existsSync(browsersRoot)) { throw error; }
        const candidates = fs.readdirSync(browsersRoot)
            .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
            .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
            .map((name) => path.join(browsersRoot, name, 'chrome-headless-shell-linux64', 'chrome-headless-shell'))
            .filter((file) => fs.existsSync(file));
        if (!candidates.length) { throw error; }
        return launchHarnessChromium(chromium, { ...options, executablePath: candidates[0] });
    }
}

async function main() {
    const runsArg = process.argv.indexOf('--runs');
    const runs = runsArg > 0 ? Math.max(1, Number(process.argv[runsArg + 1]) || 1) : 1;
    const baselineArg = process.argv.indexOf('--baseline');
    const baseline = baselineArg > 0 ? JSON.parse(fs.readFileSync(process.argv[baselineArg + 1], 'utf8')) : null;
    const scenariosArg = process.argv.indexOf('--scenarios');
    const wanted = scenariosArg > 0 ? process.argv[scenariosArg + 1].split(',') : null;
    const selected = SCENARIOS.filter((scenario) => !wanted || wanted.includes(scenario.id));
    if (!selected.length) { throw new Error(`no scenario matches --scenarios ${wanted}`); }
    require('../manual/buildAssembledRuntimes.cjs').buildAssembledRuntimes();
    const server = createServer();
    const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
    const { chromium } = require('playwright');
    const browser = await launchChromium(chromium, { args: ['--enable-precise-memory-info'] });
    let commit = 'working tree';
    try { commit = require('node:child_process').execSync('git rev-parse --short HEAD', { cwd: projectRoot }).toString().trim(); } catch { /* not a checkout */ }
    const report = { commit, runs, date: new Date().toISOString(), scenarios: {} };
    try {
        for (const scenario of selected) {
            const results = [];
            for (let run = 0; run < runs; run += 1) {
                results.push(await runScenario(browser, port, scenario));
                console.log(`[xr-perf] ${scenario.id} run ${run + 1}/${runs}: ${JSON.stringify(results.at(-1))}`);
            }
            report.scenarios[scenario.id] = median(results);
        }
    } finally {
        await browser.close();
        server.close();
    }
    fs.mkdirSync(outputRoot, { recursive: true });
    fs.writeFileSync(path.join(outputRoot, 'xr-perf.json'), JSON.stringify(report, null, 2));
    const table = markdown(report, baseline);
    fs.writeFileSync(path.join(outputRoot, 'xr-perf.md'), table);
    console.log(table);
}

module.exports = { SCENARIOS, OPENERS, METRICS, summarize, percentile };

if (require.main === module) {
    main().catch((error) => { console.error(error); process.exit(1); });
}
