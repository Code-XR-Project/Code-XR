/**
 * Agent Flow harness runner: serves the extension folder, opens
 * test/manual/agent-flow-harness.html in Playwright Chromium and checks that
 * the scene builds from the sample session (one building per file, a
 * timeline, a playhead that advances while playing, follow-live appends),
 * taking screenshots on the way.
 *
 *   node test/runners/run-agent-flow-harness.cjs            run the scenario
 *   node test/runners/run-agent-flow-harness.cjs --serve    only serve the page
 *   node test/runners/run-agent-flow-harness.cjs --mcp      only the MCP planets section
 *   node test/runners/run-agent-flow-harness.cjs --director only the Director camera section
 *   node test/runners/run-agent-flow-harness.cjs --pointing only the "Claude points at a building" section (#1141)
 *   node test/runners/run-agent-flow-harness.cjs --districts only the districts and their legend (#1545)
 *   node test/runners/run-agent-flow-harness.cjs --metro    only the View row and the metro map (#1549, #1550)
 *   node test/runners/run-agent-flow-harness.cjs --city-data only the panel City data and the change of the city (#1573)
 *   node test/runners/run-agent-flow-harness.cjs --wake     only the turns in the air over the city (#1547)
 *   node test/runners/run-agent-flow-harness.cjs --forecast only the Code Forecast weather section
 *   node test/runners/run-agent-flow-harness.cjs --turn-summary only the turn summary card section
 *   node test/runners/run-agent-flow-harness.cjs --share    only the record and share section
 *   node test/runners/run-agent-flow-harness.cjs --live     only the live scene section: small sessions that grow while they are watched (#1251)
 *   node test/runners/run-agent-flow-harness.cjs --legend-approach only the building legend up close and behind taller neighbours (#1140)
 *
 * Screenshots go to $AGENT_FLOW_SHOT_DIR when set, else
 * output/agent-flow-harness/screenshots.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launchHarnessChromium, VENDOR } = require('../helpers/harnessBrowser.cjs');
const { runComingBackScene, runReadingCardScene, runLiveScene, runFunctionsKeptScene } = require('../helpers/agentFlowLiveScenario.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const samplePath = path.join(projectRoot, 'test', 'manual', 'agent-flow', 'sample-dataset.json');
const outputRoot = path.join(projectRoot, 'output', 'agent-flow-harness');
const screenshotRoot = process.env.AGENT_FLOW_SHOT_DIR
    ? path.resolve(process.env.AGENT_FLOW_SHOT_DIR)
    : path.join(outputRoot, 'screenshots');

const CONTENT_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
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

function listen(server, port = 0) {
    return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server.address().port)));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function snapshot(page) {
    return page.evaluate(() => window.CodeXRAgentFlowHarness.snapshot());
}

async function waitFor(page, predicate, arg, timeout = 15000) {
    await page.waitForFunction(predicate, arg, { timeout, polling: 100 });
}

async function shot(page, name) {
    const file = path.join(screenshotRoot, `${name}.png`);
    await page.screenshot({ path: file });
    console.log(`[agent-flow-harness] screenshot ${file}`);
}

/** A-Frame's text font comes from its CDN; the harness router aborts it, so answer it from the vendor copy. */
async function routeFonts(page) {
    await page.route(/cdn\.aframe\.io\/fonts\/Roboto-msdf\.(json|png)/, (route) => {
        const name = route.request().url().endsWith('.png') ? 'Roboto-msdf.png' : 'Roboto-msdf.json';
        return route.fulfill({ path: path.join(VENDOR, 'fonts', name) });
    });
}

async function runScenario(browser, port) {
    const sample = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    const logs = [];
    fs.mkdirSync(outputRoot, { recursive: true });
    const logFile = path.join(outputRoot, 'browser-console.log');
    fs.writeFileSync(logFile, '', 'utf8');
    const log = (line) => { logs.push(line); fs.appendFileSync(logFile, `${line}\n`, 'utf8'); };
    page.on('console', (message) => log(`${message.type()}: ${message.text()}`));
    page.on('pageerror', (error) => log(`pageerror: ${error.message}\n${error.stack || ''}`));
    await routeFonts(page);
    // The scene's render budget, stubbed so the harness can hand Agent Flow a
    // low-frame-rate verdict (see the smooth-flight check).
    await page.addInitScript(() => {
        const subscribers = new Set();
        let snapshot = { quality: 'full', averageFps: 60, frameTimeP95: 16.7, targetFps: 60, xrSession: false };
        window.CodeXRRenderBudgetRuntime = {
            getSnapshot: () => ({ ...snapshot }),
            subscribe: (fn) => { subscribers.add(fn); fn({ ...snapshot }); return () => subscribers.delete(fn); },
            start: () => {},
            __emit: (next) => { snapshot = { ...snapshot, ...next }; subscribers.forEach((fn) => fn({ ...snapshot })); },
        };
    });
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    await page.evaluate(() => window.CodeXRAgentFlowHarness.hideControls());
    await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('overview'));
    await sleep(800);

    // Idle: the table asks for a session; the controller lists them.
    let state = await snapshot(page);
    assert.equal(state.hint, 'Pick an agent session in the controller');
    assert.equal(state.sources, 5);
    assert.deepEqual(state.modeOptions.at(-1), { id: 'agent-flow', disabled: false, color: '#10b981' }, 'enabled once capabilities.agentFlow arrives');
    assert.ok(state.sent.includes('agent-flow-sources-request'), 'activation asks for the sources');
    assert.equal(state.panel, true, 'the controller view is registered');
    await shot(page, '01-idle-hint');

    // Open the sample session through the room protocol.
    await page.evaluate(() => window.CodeXRAgentFlowHarness.openSample());
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    await sleep(600);
    state = await snapshot(page);
    assert.ok(state.sent.includes('agent-flow-open'));
    assert.equal(state.files, sample.files.length);
    assert.equal(state.buildings, sample.files.length, 'one instanced building per file');
    assert.equal(state.steps, sample.steps.length);
    assert.equal(state.turns, sample.turns.length);
    assert.equal(state.stepIndex, sample.steps.length - 1, 'a session opens on its end state');
    assert.ok(state.timelineTicks >= sample.steps.length, 'one timeline tick per step');
    assert.equal(state.hint, '');
    assert.equal(state.actors, sample.actors.length, 'one worker lane per actor');
    assert.ok(state.workers.length >= 1, 'the main worker stands on the table');
    assert.ok(state.trailPoints > 2, 'the trail is drawn');
    // A file with no height at the opened step is hidden, not left at the
    // InstancedMesh default (identity: a 1 m box at the city's origin).
    const unbuiltScales = () => page.evaluate(() => {
        const T = window.AFRAME.THREE;
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const mesh = view.city.state.buildings;
        const matrix = new T.Matrix4();
        const scale = new T.Vector3();
        return view.files.map((file, index) => index).filter((index) => view.city.getHeight(index) <= 0.0005).map((index) => {
            mesh.getMatrixAt(index, matrix);
            matrix.decompose(new T.Vector3(), new T.Quaternion(), scale);
            return { path: view.files[index].path, scale: Math.max(scale.x, scale.y, scale.z) };
        });
    });
    let unbuilt = await unbuiltScales();
    assert.ok(unbuilt.some((entry) => entry.path.endsWith('livepanel/charts.js')), 'the file deleted by the session has no height at its end');
    unbuilt.forEach((entry) => assert.ok(entry.scale < 0.001, `${entry.path} is hidden at the end of the session (scale ${entry.scale})`));

    const lookAtLocal = (point, offset) => page.evaluate(([p, o]) => window.CodeXRAgentFlowHarness.lookAtLocal(p, o), [point, offset]);
    const stepTo = async (index, settleMs) => {
        await page.evaluate((i) => { window.CodeXRAgentFlowRuntime.seek(i - 1); }, index);
        await sleep(300);
        await page.evaluate(() => { window.CodeXRAgentFlowRuntime.stepForward(); });
        await waitFor(page, (i) => window.CodeXRAgentFlowRuntime.getState().stepIndex === i, index, 10000);
        // Software GL runs at a few frames a second and a frame advances the
        // tweens by at most 64 ms: wait for the hop and the growth to land.
        await waitFor(page, () => !window.CodeXRAgentFlowRuntime.getState().moving, undefined, 60000);
        await sleep(settleMs);
        return snapshot(page);
    };
    const fileTop = (suffix) => page.evaluate((s) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const index = view.files.findIndex((file) => file.path === s || file.path.endsWith('/' + s));
        return { index, ...view.city.getBuildingTop(index), h: view.city.getHeight(index) };
    }, suffix);

    // (a) Overview mid-session: the main worker and both subagents busy at once.
    state = await stepTo(7, 700);
    const busy = state.workers.filter((worker) => worker.active);
    assert.equal(busy.length, 3, 'three workers active at once');
    await shot(page, '02-overview-three-workers');

    // (a2) The agents fly UFOs: above the skyline, below the legends, and
    // each one hovering over a building beams down on it.
    const sky = await page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const workers = (view.workers || []).filter((worker) => worker && worker.group.visible);
        return {
            skyline: view.city ? skylineOf(view) : 0,
            // An opened accordion (#412) lifts the sky lane over its stack.
            skyExtra: Number(view.skyExtra) || 0,
            workers: workers.map((worker) => ({
                y: worker.group.position.y,
                x: worker.group.position.x,
                z: worker.group.position.z,
                beam: worker.beam.group.visible,
                file: worker.rest?.ground?.file ?? -1,
            })),
        };
        function skylineOf(v) {
            let top = 0;
            v.files.forEach((file, i) => { top = Math.max(top, (v.baseY?.[i] || 0) + Math.max(file.h || 0, v.heights?.[i] || 0)); });
            return top;
        }
    });
    assert.equal(sky.workers.length, 3, 'three UFOs in the air');
    const legColours = await page.evaluate(() => new Set(window.CodeXRAgentFlowRuntime.__testing.getView().trail.hops.map((hop) => String(hop.color).toLowerCase())).size);
    assert.ok(legColours >= 2, `trail legs take the colour of their action (${legColours} colours)`);
    // #1064: the hairline trail is light, not matter: the label placer never ray-tests its ~5,000 triangles.
    assert.equal(await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.getView().trail.mesh.userData.codexrLabelIgnore), true,
        'the trail tube is not a label occluder');
    sky.workers.forEach((ufo) => {
        assert.ok(ufo.y > sky.skyline + 0.05, `UFO above the skyline (${ufo.y.toFixed(3)} vs ${sky.skyline.toFixed(3)})`);
        assert.ok(ufo.y < sky.skyline + sky.skyExtra + 0.45, `UFO below the legend layer (${ufo.y.toFixed(3)} vs ${(sky.skyline + sky.skyExtra).toFixed(3)})`);
    });
    const beaming = sky.workers.filter((ufo) => ufo.file >= 0);
    assert.ok(beaming.length >= 1 && beaming.every((ufo) => ufo.beam), 'a UFO over a building beams down on it');
    const target = beaming[0];
    const roof = await page.evaluate((i) => window.CodeXRAgentFlowRuntime.__testing.getView().city.getBuildingTop(i), target.file);
    await lookAtLocal({ x: roof.x, y: (roof.y + target.y) / 2, z: roof.z }, { x: 0.55, y: 0.12, z: 0.75 });
    await sleep(900);
    await shot(page, '17-ufo-beam');
    await lookAtLocal({ x: roof.x, y: target.y * 0.6, z: roof.z }, { x: 0.15, y: 0.05, z: 2.1 });
    await sleep(900);
    await shot(page, '18-ufo-sky-layers');
    // Seen from a standing viewer's eyes (A-Frame's 1.6 m camera; the table
    // top is 0.935 m up): the main UFO cruises about at eye height.
    const EYE = 1.6 - 0.935;
    const mainUfo = sky.workers.reduce((top, ufo) => (ufo.y > top.y ? ufo : top), sky.workers[0]);
    // An opened accordion lifts the lane by skyExtra: the UFO stays over its stack (#412).
    assert.ok(Math.abs(mainUfo.y - sky.skyExtra - EYE) < 0.2, `the UFO flies near eye height (${mainUfo.y.toFixed(3)} - ${sky.skyExtra.toFixed(3)} vs ${EYE.toFixed(3)})`);
    await lookAtLocal({ x: 0, y: EYE, z: 0 }, { x: 0, y: 0, z: 2.4 });
    await sleep(900);
    await shot(page, '20-ufo-eye-level');

    // (a4) The UFO flies, it does not jump: a forward step moves it over
    // several frames, also after the render budget reports a low frame rate
    // (only reduced motion turns the flight off).
    const flight = (budget) => page.evaluate(async (quality) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        window.CodeXRRenderBudgetRuntime.__emit({ quality });
        const view = runtime.__testing.getView();
        // A step whose actor flies somewhere else than where it stands.
        const steps = view.timeline.steps;
        let index = -1;
        for (let i = 1; i < steps.length && index < 0; i += 1) {
            if (steps[i].actor !== 0 || steps[i].target.type === 'none') { continue; }
            runtime.seek(i - 1);
            const before = view.workers[0]?.group.position.clone();
            runtime.stepForward();
            const hop = view.workers[0]?.hop;
            if (hop && before && Math.hypot(hop.to.x - before.x, hop.to.z - before.z) > 0.05) { index = i; }
        }
        if (index < 0) { return { index, positions: [] }; }
        const worker = view.workers[0];
        const from = { x: worker.hop.from.x, z: worker.hop.from.z };
        const to = { x: worker.hop.to.x, z: worker.hop.to.z };
        const positions = [];
        for (let frame = 0; frame < 400 && worker.hop; frame += 1) {
            await new Promise((resolve) => window.requestAnimationFrame(resolve));
            positions.push({ x: worker.group.position.x, z: worker.group.position.z });
        }
        const span = Math.hypot(to.x - from.x, to.z - from.z);
        const between = positions.filter((p) => {
            const done = Math.hypot(p.x - from.x, p.z - from.z) / span;
            return done > 0.05 && done < 0.95;
        }).length;
        const largest = positions.reduce((max, p, i) => (i ? Math.max(max, Math.hypot(p.x - positions[i - 1].x, p.z - positions[i - 1].z) / span) : max), 0);
        return { index, frames: positions.length, between, largest, motion: runtime.getState().motion };
    }, budget);
    for (const quality of ['full', 'static']) {
        const result = await flight(quality);
        assert.ok(result.index > 0, `a step that flies the main UFO (${quality})`);
        assert.equal(result.motion, true, `motion stays on with the budget at ${quality}`);
        assert.ok(result.between >= 3, `the UFO flies through ${result.between} in-between positions (${quality}, ${result.frames} frames)`);
        assert.ok(result.largest < 0.6, `no frame jumps most of the way (${result.largest.toFixed(2)} of the leg, ${quality})`);
    }
    await page.evaluate(() => window.CodeXRRenderBudgetRuntime.__emit({ quality: 'full' }));
    state = await stepTo(7, 700);

    // (a3) Skins: the UFO dresses for each action (colour + accessory).
    // Shown on the main UFO, one action at a time, then put back.
    const main = await page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const p = view.workers[0].group.position;
        return { x: p.x, y: p.y, z: p.z };
    });
    const skins = [
        ['read', false], ['search', false], ['write', false], ['write-new', false],
        ['execute', false], ['execute', true], ['think', false], ['wait', false], ['delegate', false],
    ];
    for (const [kind, failed] of skins) {
        const dressed = await page.evaluate(([k, f]) => {
            const t = window.CodeXRAgentFlowRuntime.__testing;
            const view = t.getView();
            const worker = view.workers[0];
            const created = view.files.findIndex((file) => file.created);
            const step = { kind: k === 'write-new' ? 'write' : k, failed: f, files: k === 'write-new' ? [created] : [] };
            t.setWorkerSkin(view, worker, step);
            worker.skin.t = 0.999; // finish the colour blend on the next frame
            // A clean model shot: no floating labels in front of the saucer.
            if (view.label?.el?.object3D) { view.label.el.object3D.visible = false; }
            view.workers.forEach((w) => { if (w?.tag?.object3D) { w.tag.object3D.visible = false; } });
            const outfit = worker.skin.outfits[step.kind];
            return { kind: worker.skin.kind, color: worker.skin.color, outfit: !!outfit && outfit.group.visible && outfit.group.children.length > 0 };
        }, [kind, failed]);
        assert.ok(dressed.outfit, `the ${kind} skin wears its accessory`);
        await lookAtLocal({ x: main.x, y: main.y + 0.03, z: main.z }, { x: 0.13, y: 0.07, z: 0.3 });
        await sleep(700);
        const ring = await page.evaluate(() => {
            const worker = window.CodeXRAgentFlowRuntime.__testing.getView().workers[0];
            return { ring: '#' + worker.materials.ring.color.getHexString(), skin: String(worker.skin.color).toLowerCase() };
        });
        assert.equal(ring.ring, ring.skin, `the ${kind} skin also paints the rim ring`);
        await shot(page, `19-skin-${kind}${failed ? '-failed' : ''}`);
    }
    await page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        view.workers.forEach((worker) => { if (worker) { worker.propKey = 'reset'; } });
    });
    await stepTo(7, 400);
    await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('overview'));

    // Playing advances the playhead.
    await page.evaluate(() => { window.CodeXRAgentFlowRuntime.seek(-1); window.CodeXRAgentFlowRuntime.setSpeed(4); window.CodeXRAgentFlowRuntime.play(); });
    // Software WebGL renders a few frames a second at this size: wait on the
    // playhead rather than on the clock.
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().stepIndex >= 2, undefined, 20000);
    state = await snapshot(page);
    assert.equal(state.playing, true, 'still playing mid-session');
    await page.evaluate(() => { window.CodeXRAgentFlowRuntime.pause(); window.CodeXRAgentFlowRuntime.setSpeed(1); });

    // A search: radar ripple and violet beacons on the matches.
    state = await stepTo(24, 500);
    assert.equal(state.workers[0].kind, 'search');
    await shot(page, '03-search-radar');

    // (c) A write: scaffolding, a crane and new orange floors.
    const edited = await fileTop('tooltipsAndSelection.js');
    await lookAtLocal(edited, { x: 0.75, y: 0.75, z: 1.05 });
    state = await stepTo(15, 1400);
    assert.ok(state.scaffolds >= 1, 'scaffolding wraps the written building');
    assert.equal(state.workers[0].kind, 'write');
    await shot(page, '04-write-scaffold');

    // A created file rises from its foundation inside scaffolding.
    const created = await fileTop('test/analysis/dependencyGraphTooltip.test.cjs');
    // The created file stands in the right-hand strip: look from the open side.
    await lookAtLocal({ x: created.x, y: created.y + 0.15, z: created.z }, { x: 0.95, y: 0.55, z: 0.75 });
    state = await stepTo(18, 900);
    assert.ok(state.scaffolds >= 1);
    await shot(page, '05-create-foundation');
    // Every crane hangs the same cable geometry, and scaffolds put up again
    // and again (seek back, play the writes) add nothing the city keeps until
    // the session closes: one cable per scaffold stayed on the GPU before.
    const cityResources = () => page.evaluate(() => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const city = runtime.__testing.getView().city.state;
        const cables = new Set();
        Object.values(city.scaffolds).forEach((scaffold) => {
            scaffold.crane?.traverse((node) => { if (node.isLine) { cables.add(node.geometry); } });
        });
        return { tracked: city.disposables.length, cables: cables.size, cranes: Object.values(city.scaffolds).filter((scaffold) => scaffold.crane).length };
    });
    const cranesBefore = await cityResources();
    assert.ok(cranesBefore.cranes >= 1 && cranesBefore.cables === 1, `one shared crane cable (${JSON.stringify(cranesBefore)})`);
    await page.evaluate(() => {
        const runtime = window.CodeXRAgentFlowRuntime;
        [14, 15, 16, 17, 18, 14, 15, 16, 17, 18].forEach((index) => { runtime.seek(index); });
    });
    const cranesAfter = await cityResources();
    assert.equal(cranesAfter.tracked, cranesBefore.tracked, 'scaffolds rebuilt by seeking leak no resources into the city');

    // Permission wait: the worker holds up an amber "!".
    state = await stepTo(19, 700);
    assert.equal(state.workers[0].kind, 'wait');
    await shot(page, '06-permission-wait');

    // (e) Function floors: one floor per function, the floors a step works on lit.
    const floorsOf = (suffix) => page.evaluate((s) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const index = view.files.findIndex((file) => file.path.endsWith(s));
        const c = view.city.state;
        const lit = (c.floorOutlines || []).filter((outline) => outline.visible && outline.userData.target).map((outline) => outline.userData.target);
        return {
            index,
            total: c.floorTotal,
            names: (view.files[index].floors || []).map((floor) => floor.name),
            rects: view.city.getFloorRects(index).map((rect) => rect.floor),
            lit: lit.filter((entry) => entry.file === index).map((entry) => view.files[index].floors[entry.floor].name),
        };
    }, suffix);
    const expectedFloors = sample.files.reduce((sum, file) => sum + (file.floors?.length ?? 0), 0);
    const tooltips = 'tooltipsAndSelection.js';
    const tooltipsTop = await fileTop(tooltips);
    // The worked building opens (the accordion, below): frame the lifted stack.
    await lookAtLocal({ x: tooltipsTop.x, y: tooltipsTop.y + 0.5, z: tooltipsTop.z }, { x: 0.75, y: 0.2, z: 1.1 });
    // A read window lights the three functions it covered.
    state = await stepTo(6, 900);
    let floors = await floorsOf(tooltips);
    assert.equal(floors.total, expectedFloors, 'one floor instance per function');
    assert.deepEqual(floors.lit, ['releaseLegendCard', 'renderLegendCard', 'relayoutLegends']);
    assert.ok(!floors.rects.includes(floors.names.indexOf('fanInOutRows')), 'a function written later is not built yet');
    await shot(page, '13-floors-read-window');
    // The edit that writes fanInOutRows builds its floor and lights exactly that one.
    // Replayed (not live), the floor still grows in its step: sample its height every frame.
    await page.evaluate((s) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const index = view.files.findIndex((file) => file.path === s || file.path.endsWith('/' + s));
        const slot = view.city.floorInstances(index)[view.files[index].floors.findIndex((floor) => floor.name === 'fanInOutRows')];
        let mesh = null;
        view.rootEl.object3D.traverse((object) => { if (object.name === 'agentFlowFloors') { mesh = object; } });
        const matrix = new window.AFRAME.THREE.Matrix4();
        window.__floorGrowth = [];
        const sample = () => {
            mesh.getMatrixAt(slot, matrix);
            window.__floorGrowth.push(matrix.elements[5]);
            if (window.__floorGrowth.length < 400) { window.requestAnimationFrame(sample); }
        };
        window.requestAnimationFrame(sample);
    }, tooltips);
    state = await stepTo(15, 1600);
    const growth = await page.evaluate(() => window.__floorGrowth.slice());
    const grown = growth.at(-1);
    const between = new Set(growth.filter((value) => value > 0.0005 && Math.abs(value - grown) > 0.0005).map((value) => value.toFixed(4)));
    assert.ok(grown > 0 && between.size >= 2, `the new floor grows over several frames (${growth.length} frames, ${between.size} in between)`);
    floors = await floorsOf(tooltips);
    assert.deepEqual(floors.lit, ['fanInOutRows']);
    assert.ok(floors.rects.includes(floors.names.indexOf('fanInOutRows')), 'the new floor stands once built');
    await shot(page, '14-floors-new-function');
    // An edit inside an existing function lights that floor only.
    state = await stepTo(22, 1400);
    floors = await floorsOf(tooltips);
    assert.deepEqual(floors.lit, ['fanInOutRows']);
    await shot(page, '15-floors-edit-existing');
    // Legends (#419): hovering a floor shows the building card with the floor
    // card beside it, floating above the skyline with a leader down to the floor.
    const legendState = (role) => page.evaluate((r) => {
        const runtime = window.CodeXRAgentFlowRuntime.__testing;
        const view = runtime.getView();
        const legend = view.legends?.[r];
        if (!legend || legend.file < 0) { return null; }
        const position = legend.wrap.getAttribute('position');
        return {
            file: legend.file, floor: legend.floorIndex, height: legend.height,
            x: position.x, y: position.y, z: position.z,
            visible: legend.wrap.object3D.visible,
            floorCard: legend.floor.root.object3D.visible,
            cards: { building: legend.building.root.getAttribute('position'), floor: legend.floor.root.getAttribute('position'), buildingHeight: legend.building.height, floorHeight: legend.floor.height },
            width: legend.width,
            leader: legend.leader.line.object3D.visible,
            skyline: runtime.skylineY(view), band: runtime.legendAltitude(view), ufo: runtime.ufoAltitude(view),
            // The roof as it stands (the opened accordion's top): the card's home is just over it (#1140).
            roof: runtime.legendTarget(view, legend.file, -1).y,
        };
    }, role);
    // Screenshots step back so the sky band is in frame; the hover poll is
    // held meanwhile (the moved camera would put the pointer elsewhere).
    const skyShot = async (name) => {
        const band = await page.evaluate(() => {
            const runtime = window.CodeXRAgentFlowRuntime.__testing;
            runtime.getView().lastHoverPoll = Number.MAX_SAFE_INTEGER;
            return runtime.legendAltitude(runtime.getView());
        });
        await lookAtLocal({ x: tooltipsTop.x, y: band + 0.25, z: tooltipsTop.z }, { x: 1.0, y: 0.35, z: 2.6 });
        await sleep(900);
        await shot(page, name);
        await lookAtLocal({ x: tooltipsTop.x, y: tooltipsTop.y * 0.6, z: tooltipsTop.z }, { x: 0.42, y: 0.18, z: 0.62 });
        await sleep(400);
        await page.evaluate(() => { window.CodeXRAgentFlowRuntime.__testing.getView().lastHoverPoll = 0; });
    };
    const hover = await page.evaluate((s) => {
        const runtime = window.CodeXRAgentFlowRuntime.__testing;
        const view = runtime.getView();
        const index = view.files.findIndex((file) => file.path.endsWith(s));
        const floor = view.files[index].floors.findIndex((entry) => entry.name === 'fanInOutRows');
        return { index, floor, model: runtime.legendModel(view, index, floor, false) };
    }, tooltips);
    assert.equal(hover.model.floor.title, 'fanInOutRows()');
    assert.match(hover.model.floor.subtitle, /^Floor \d+ of \d+ {2}L\d+-\d+$/);
    assert.equal(hover.model.building.title, 'tooltipsAndSelection.js');
    assert.ok(hover.model.building.rows.some((row) => row.label === 'Functions'), 'the building card counts its functions');
    // The real pointer: move the mouse onto that floor (the hover poll picks it up).
    const floorScreen = () => page.evaluate(([i, f]) => {
        const runtime = window.CodeXRAgentFlowRuntime.__testing;
        const view = runtime.getView();
        const T = window.AFRAME.THREE;
        const rect = view.city.getFloorRects(i).find((entry) => entry.floor === f);
        const top = view.city.getBuildingTop(i);
        const foot = view.city.getFootprint(i);
        const camera = document.querySelector('a-scene').camera;
        // The worked building may be pulled out (the accordion): add the floor's lift.
        const lift = Number(view.city.state.floorOffsets?.[i]?.[f]) || 0;
        const local = new T.Vector3(top.x, (rect.y0 + rect.y1) / 2 + lift, top.z);
        const world = view.rootEl.object3D.localToWorld(local.clone());
        // Aim at the face toward the camera, not the hidden centre.
        const cameraLocal = view.rootEl.object3D.worldToLocal(camera.getWorldPosition(new T.Vector3()));
        const toward = new T.Vector3(cameraLocal.x - top.x, 0, cameraLocal.z - top.z).normalize();
        local.x += toward.x * foot.w * 0.45;
        local.z += toward.z * foot.d * 0.45;
        const aimed = view.rootEl.object3D.localToWorld(local).project(camera);
        void world;
        return { x: (aimed.x + 1) / 2 * window.innerWidth, y: (1 - aimed.y) / 2 * window.innerHeight };
    }, [hover.index, hover.floor]);
    let floorOnScreen = await floorScreen();
    await page.mouse.move(floorOnScreen.x, floorOnScreen.y);
    await waitFor(page, (i) => window.CodeXRAgentFlowRuntime.__testing.getView().legends?.hover?.file === i, hover.index, 10000);
    let legend = await legendState('hover');
    assert.ok(legend.floor >= 0, 'the pointer is on a floor');
    // The mouse hovered through the raycast budget (#621): gated checks and
    // the instanced filter. (Skips are not asserted: under SwiftShader a frame
    // takes longer than the idle interval, so every frame may check.)
    const mouseBudget = await page.evaluate(() => ({
        stats: window.CodeXRRaycastBudget?.stats?.() || [],
        filter: !!window.AFRAME.THREE.InstancedMesh.prototype.codexrRaycastFilter,
    }));
    const mouseGate = mouseBudget.stats.find((entry) => entry.id === 'mouseCursor');
    assert.ok(mouseBudget.filter && mouseGate && mouseGate.checks > 0,
        `mouse hover goes through the raycast budget: ${JSON.stringify(mouseBudget)}`);
    assert.ok(legend.visible && legend.floorCard && legend.leader, 'hover card, floor card and leader shown');
    // Side by side, not stacked: building on the left, floor on the right, bottoms level.
    assert.ok(legend.cards.floor.x > legend.cards.building.x + 1, 'the floor card stands to the right of the building card');
    assert.ok(Math.abs((legend.cards.building.y - legend.cards.buildingHeight / 2) - (legend.cards.floor.y - legend.cards.floorHeight / 2)) < 1e-6, 'both cards share the bottom edge');
    assert.ok(legend.width > legend.height, 'a legend with a floor is wider than tall');
    assert.ok(legend.skyline > 0.3, 'a skyline is measured');
    assert.ok(legend.ufo > legend.skyline && legend.band > legend.ufo, 'bands: skyline < UFO lane < legends');
    // #1140: the card stands on its own roof, like every object legend, not
    // in the band over the whole skyline (the placer may lift it by about its size).
    const objectGap = await page.evaluate(() => window.CodeXRCommonRuntime.OBJECT_LEGEND.gap);
    assert.ok(legend.y >= legend.roof + objectGap - 1e-6 && legend.y <= legend.roof + objectGap + 1.3 * legend.height,
        `the hover card stands on its building's roof (${legend.y.toFixed(3)} vs roof ${legend.roof.toFixed(3)})`);
    await skyShot('16-legend-hover-floor');
    hover.floor = legend.floor;

    // Click pins it; hovering another building adds a second card without
    // touching the pinned one, stacked so the two never overlap.
    await page.mouse.click(floorOnScreen.x, floorOnScreen.y);
    await waitFor(page, () => !!window.CodeXRAgentFlowRuntime.__testing.getView().pin, undefined, 5000);
    // Move the pointer off the city so the hover poll steps aside for the next check.
    await page.mouse.move(5, 5);
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.__testing.getView().hoverFile === -1, undefined, 5000);
    let pinned = await legendState('pinned');
    assert.ok(pinned && pinned.visible, 'click pins the legend');
    assert.equal(pinned.file, hover.index);
    assert.equal(pinned.floor, hover.floor, 'the pinned legend keeps the clicked floor');
    assert.equal(await legendState('hover'), null, 'no second card over the pinned building');
    // See-through keeps the pinned building in sight: it leads the focus, it never fades.
    await waitFor(page, (i) => window.CodeXRAgentFlowRuntime.__testing.getView().seeThrough?.focus?.[0] === i, hover.index, 5000);
    assert.equal(await page.evaluate((i) => window.CodeXRAgentFlowRuntime.__testing.getView().city.getFade(i), hover.index), 1, 'the pinned building is never ghosted');
    // Hover a neighbour with the real pointer: the nearest buildings, roof first.
    const candidates = await page.evaluate((i) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const T = window.AFRAME.THREE;
        const camera = document.querySelector('a-scene').camera;
        const me = view.city.getBuildingTop(i);
        return view.files.map((file, index) => {
            if (index === i || view.heights[index] <= 0.001) { return null; }
            // A building the see-through ghosts away (it hides the worked one) takes no pointer.
            if (view.city.getFade && view.city.getFade(index) < 0.999) { return null; }
            const top = view.city.getBuildingTop(index);
            const aimed = view.rootEl.object3D.localToWorld(new T.Vector3(top.x, top.y - 0.004, top.z)).project(camera);
            if (Math.abs(aimed.x) > 0.95 || Math.abs(aimed.y) > 0.95) { return null; }
            return { index, distance: Math.hypot(top.x - me.x, top.z - me.z), x: (aimed.x + 1) / 2 * window.innerWidth, y: (1 - aimed.y) / 2 * window.innerHeight };
        }).filter(Boolean).sort((p, q) => p.distance - q.distance).slice(0, 16);
    }, hover.index);
    let neighbour = -1;
    const hoverNow = () => page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.getView().legends?.hover?.file ?? -1);
    for (const candidate of candidates) {
        await page.mouse.move(candidate.x, candidate.y);
        // Software GL is slow: give the cursor and the poll time, then require a stable pick.
        const reached = await page.waitForFunction((i) => window.CodeXRAgentFlowRuntime.__testing.getView().legends?.hover?.file === i, candidate.index, { timeout: 4000, polling: 100 }).then(() => true, () => false);
        if (!reached) { continue; }
        await sleep(600);
        if (await hoverNow() === candidate.index) { neighbour = candidate.index; break; }
    }
    if (neighbour < 0) {
        // With see-through and the UFOs the software renderer is too slow for a
        // stable real-pointer pick here: hold the poll and hover the nearest one.
        neighbour = candidates[0].index;
        await page.evaluate((i) => {
            const runtime = window.CodeXRAgentFlowRuntime.__testing;
            const view = runtime.getView();
            view.lastHoverPoll = Number.MAX_SAFE_INTEGER;
            runtime.showTooltip(view, i, -1);
        }, neighbour);
    }
    legend = await legendState('hover');
    pinned = await legendState('pinned');
    assert.equal(legend.file, neighbour);
    assert.equal(legend.floorCard, legend.floor >= 0, 'the floor card only when a floor is pointed');
    assert.ok(pinned.visible, 'hovering elsewhere keeps the pin');
    assert.ok(legend.y >= pinned.y + pinned.height - 1e-6 || pinned.y >= legend.y + legend.height - 1e-6
        || Math.hypot(legend.x - pinned.x, legend.z - pinned.z) > 0.6, 'two nearby cards stack instead of overlapping');
    await skyShot('17-legend-pinned-and-hover');
    // The pin survives a seek; its values follow the playhead.
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.seek(8));
    await sleep(400);
    pinned = await legendState('pinned');
    assert.ok(pinned && pinned.visible, 'the pin survives a seek');
    // Its numbers are the history at the playhead: before the edits, no writes and no delta.
    const rowsAt = () => page.evaluate(() => {
        const runtime = window.CodeXRAgentFlowRuntime.__testing;
        const view = runtime.getView();
        return Object.fromEntries(runtime.legendModel(view, view.pin.file, -1, true).building.rows.map((row) => [row.label, row.value]));
    });
    const early = await rowsAt();
    assert.equal(early.Writes, '0');
    assert.equal(early.Delta, 'none');
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.seek(22));
    await sleep(400);
    const late = await rowsAt();
    assert.equal(late.Writes, '2', 'both edits counted by step 22');
    assert.notEqual(late.LOC, early.LOC, 'the lines of code follow the playhead');
    // A second click on the pinned building unpins it.
    // The cursor raycasts on its own tick: let it settle on the building before clicking.
    // The playhead moved, so the stack may have opened higher: frame the floor again.
    const liftedY = await page.evaluate(([i, f]) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const rect = view.city.getFloorRects(i).find((entry) => entry.floor === f);
        return (rect.y0 + rect.y1) / 2 + (Number(view.city.state.floorOffsets?.[i]?.[f]) || 0);
    }, [hover.index, hover.floor]);
    await lookAtLocal({ x: tooltipsTop.x, y: liftedY, z: tooltipsTop.z }, { x: 0.42, y: 0.18, z: 0.62 });
    await sleep(300);
    floorOnScreen = await floorScreen();
    await page.mouse.move(floorOnScreen.x, floorOnScreen.y);
    await waitFor(page, (i) => window.CodeXRAgentFlowRuntime.__testing.getView().hoverFile === i, hover.index, 5000);
    await sleep(300);
    await page.mouse.click(floorOnScreen.x, floorOnScreen.y);
    await waitFor(page, () => !window.CodeXRAgentFlowRuntime.__testing.getView().pin, undefined, 5000);
    assert.equal(await legendState('pinned'), null, 'a second click on the building unpins it');
    assert.equal((await legendState('hover'))?.file, hover.index, 'the pointer is still on it: the hover card takes over');
    // Off the city and off the card: up close the card on the roof fills the
    // top of the view, and a pointer resting on a card holds it (#1140).
    await page.mouse.move(5, 895);
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.__testing.getView().hoverFile === -1, undefined, 5000);

    // See-through: from low in front of the city, the blocks that hide the
    // written file fade to outlines; with the toggle off they are solid again.
    const hidden = await fileTop('datasetProjection.js');
    await lookAtLocal({ x: hidden.x, y: hidden.y * 0.6, z: hidden.z }, { x: 0.25, y: 0.4, z: 2.4 });
    state = await stepTo(16, 1200);
    assert.deepEqual(state.seeThrough.focus, [hidden.index], 'the written file is the focus');
    assert.ok(state.seeThrough.faded.length >= 1, 'the blocks in front of it fade');
    assert.ok(!state.seeThrough.faded.includes(hidden.index), 'the focus never fades');
    assert.equal(state.seeThrough.style, 'transparent');
    await shot(page, '17-see-through');
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.setToggle('seeThrough', false));
    // The fade back runs on frames (at most 64 ms each): software GL needs a few seconds.
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().seeThrough.faded.length === 0, undefined, 20000).catch(() => {});
    state = await snapshot(page);
    assert.deepEqual(state.seeThrough.faded, [], 'toggle off: every building solid again');
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.setToggle('seeThrough', true));

    // (f) The accordion: the worked building is pulled out above the city,
    // its floors spread and named; a command folds it back.
    state = await stepTo(15, 1800);
    const opened = state.accordion;
    assert.ok(opened, 'a write on a file with floors opens it');
    assert.equal(opened.file, (await floorsOf(tooltips)).index);
    assert.equal(opened.t, 1, 'fully open once settled');
    assert.ok(opened.lift > 0, 'lifted over the neighbours');
    assert.ok(opened.labels > 0, 'floors carry their function names');
    assert.ok(opened.top > tooltipsTop.y + 0.2, 'the opened stack stands above the folded building');
    const stack = await page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        return { ufo: view.workers[0].group.position.y, skyExtra: view.skyExtra || 0 };
    });
    assert.ok(stack.ufo > opened.top, 'the UFO flies above the opened stack');
    await lookAtLocal({ x: tooltipsTop.x, y: (opened.top + tooltipsTop.y) / 2, z: tooltipsTop.z }, { x: 1.2, y: 0.55, z: 1.7 });
    await shot(page, '17-accordion-open');
    await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('overview'));
    await sleep(600);
    await shot(page, '18-accordion-overview');
    state = await stepTo(20, 1200);
    assert.equal(state.accordion, null, 'a command folds the stack back');
    assert.equal(await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.getView().skyExtra || 0), 0, 'the sky bands come back down');

    // (b) The test tower: a failing run, red siren and warning tape.
    await lookAtLocal({ x: -2.78, y: 0.3, z: 1.2 }, { x: 1.0, y: 0.55, z: 1.25 });
    state = await stepTo(20, 1800);
    assert.equal(state.tower, 'failed');
    assert.ok(state.hazards.warning >= 1, 'red tape on the files written in the turn');
    await shot(page, '07-test-tower-failure');
    await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('overview'));
    await sleep(500);
    await shot(page, '08-test-tower-failure-overview');

    // End of session: Heat + Blast radius (unread dependents in amber tape).
    await page.evaluate(() => {
        window.CodeXRAgentFlowHarness.camera('overview');
        window.CodeXRAgentFlowRuntime.seek(1000);
        window.CodeXRAgentFlowRuntime.setToggle('heat', true);
        window.CodeXRAgentFlowRuntime.setToggle('blast', true);
    });
    await sleep(900);
    state = await snapshot(page);
    assert.equal(state.stepIndex, sample.steps.length - 1);
    assert.ok(state.deltaCaps > 0, 'delta caps on the written buildings');
    assert.equal(state.unreadDependents, sample.metrics.unreadDependents, 'unread dependents counted');
    assert.equal(state.hazards.unread, sample.metrics.unreadDependents, 'unread dependents taped');
    assert.equal(state.hazards.blind, sample.metrics.blindWrites, 'blind writes striped');
    await shot(page, '09-heat-blast-end');

    // Turn rings: one stacked ring per turn a file was touched in.
    await page.evaluate(() => {
        window.CodeXRAgentFlowRuntime.setToggle('heat', false);
        window.CodeXRAgentFlowRuntime.setToggle('blast', false);
        window.CodeXRAgentFlowRuntime.setToggle('rings', true);
        window.CodeXRAgentFlowHarness.camera('closeup');
    });
    await sleep(700);
    state = await snapshot(page);
    // A file gone at the end of the session (deleted, or moved away) carries no rings.
    const goneAtEnd = new Set();
    sample.steps.forEach((step) => {
        (step.deleted || []).forEach((index) => goneAtEnd.add(index));
        (step.created || []).forEach((index) => goneAtEnd.delete(index));
    });
    const expectedRings = sample.files.reduce((sum, file) => sum + (goneAtEnd.has(file.index) ? 0 : file.turns.length), 0);
    assert.equal(state.turnRings, expectedRings);
    await shot(page, '10-turn-rings');
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.setToggle('rings', false));

    // (d) The controller panel.
    await page.evaluate(() => { window.CodeXRAgentFlowRuntime.seek(7); window.CodeXRAgentFlowHarness.camera('panel'); });
    await sleep(700);
    await shot(page, '11-controller-panel');

    // (g) The airfield (#453): on a delegate the main UFO docks on the control
    // tower and its sub-agents wait in their hangar bays; each takes off on its
    // first step with a radio link home, and lands back in its bay when done.
    const airfieldAt = (index) => page.evaluate((i) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const t = runtime.__testing;
        runtime.seek(i);
        t.settleView();
        return { workers: t.sceneSnapshot().workers, airfield: t.airfieldSnapshot(), dock: t.towerDock() };
    }, index);
    let field = await airfieldAt(2);
    assert.deepEqual(field.workers[0].rest, [field.dock.x, field.dock.z], 'delegating, the main UFO docks on the control tower');
    assert.equal(field.workers[0].skin, 'control', 'in its control outfit');
    assert.deepEqual(field.workers.slice(1).map((worker) => [worker.docked, worker.shown, worker.present]), [[true, true, false], [true, true, false]], 'both sub-agents wait in their bays');
    assert.deepEqual(field.airfield, { doors: 1, bays: ['ready', 'ready'], controller: 0, links: [] });
    await page.evaluate(() => window.CodeXRAgentFlowHarness.lookAtLocal({ x: -2.66, y: 0.08, z: 0.8 }, { x: 0.75, y: 0.32, z: 0.42 }));
    await sleep(900);
    await shot(page, '21-hangar-docked');
    field = await airfieldAt(5);
    assert.deepEqual(field.airfield, { doors: 1, bays: ['out', 'out'], controller: 0, links: [1, 2] }, 'out working, each linked to the tower');
    await page.evaluate(() => window.CodeXRAgentFlowHarness.lookAtLocal({ x: -1.9, y: 0.25, z: 0.5 }, { x: 1.4, y: 1.1, z: 1.9 }));
    await sleep(900);
    await shot(page, '22-hangar-radio-links');
    field = await airfieldAt(9);
    assert.equal(field.workers[0].skin === 'control', false, 'working on its own again, the main UFO leaves the tower');
    assert.equal(field.workers[0].monitoring, true, 'working on, it keeps monitoring its sub-agents on the fly');
    assert.deepEqual([field.workers[1].shown, field.airfield.bays], [false, ['idle', 'out']], 'the first sub-agent is back in its bay');
    field = await airfieldAt(11);
    assert.deepEqual([field.workers[2].shown, field.airfield.doors], [false, 0], 'all back: the doors close');
    // settleView runs frames ahead of the scene's clock: the real frames that
    // follow must still poll the pointer (#905).
    const hoverPoll = await page.evaluate(async () => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const settled = view.lastHoverPoll;
        await new Promise((resolve) => setTimeout(resolve, 500));
        return { settled, later: view.lastHoverPoll };
    });
    assert.ok(hoverPoll.later > hoverPoll.settled, `the hover poll keeps running after settleView: ${JSON.stringify(hoverPoll)}`);
    // Legends: the pointer picks the stations through their hit boxes; cards pin like a building's.
    const legends = await page.evaluate(() => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const t = runtime.__testing;
        const view = t.getView();
        const T = window.AFRAME.THREE;
        runtime.seek(3);
        t.settleView();
        const pick = (x, z) => {
            const origin = view.rootEl.object3D.localToWorld(new T.Vector3(x, 1, z));
            const below = view.rootEl.object3D.localToWorld(new T.Vector3(x, 0, z));
            const ray = new T.Raycaster(origin, below.sub(origin).normalize());
            const hit = ray.intersectObject(view.buildingsEl.object3D, true)[0];
            return t.pickFromIntersection(hit);
        };
        const hangarPick = pick(t.HANGAR.x, t.HANGAR.frontZ - 0.1);
        const towerPick = pick(t.towerDock().x, t.towerDock().z);
        t.togglePin(view, hangarPick.file, hangarPick.floor, hangarPick.station);
        t.showTooltip(view, towerPick.file, towerPick.floor, towerPick.station);
        const card = (role) => ({ station: view.legends[role].station, shown: view.legends[role].wrap.object3D.visible });
        return {
            hangarPick, towerPick, pinned: card('pinned'), hover: card('hover'),
            hangar: t.stationCardModel(view, 'hangar', true), tower: t.stationCardModel(view, 'tower', false)
        };
    });
    assert.deepEqual([legends.hangarPick.station, legends.towerPick.station], ['hangar', 'tower']);
    assert.deepEqual([legends.pinned, legends.hover], [{ station: 'hangar', shown: true }, { station: 'tower', shown: true }]);
    assert.equal(legends.hangar.title, 'Hangar');
    assert.equal(legends.hangar.subtitle, 'Pinned  1 out  1 in bay  0 back');
    assert.deepEqual(legends.hangar.rows.map((row) => row.value), ['out  1 steps', 'in bay']);
    assert.equal(legends.tower.subtitle, 'Controlling 2 sub-agents');
    await page.evaluate(() => window.CodeXRAgentFlowHarness.lookAtLocal({ x: -2.6, y: 0.5, z: 0.8 }, { x: 0.9, y: 0.7, z: 1.9 }));
    await sleep(900);
    await shot(page, '23-hangar-legends');
    await page.evaluate(() => {
        const t = window.CodeXRAgentFlowRuntime.__testing;
        const view = t.getView();
        t.togglePin(view, -1, -1, 'hangar');
        t.showTooltip(view, -1, -1, null);
    });

    // (f) The timeline invariant: the city at a step is the same whether the
    // playhead jumped there, played into it from the step before, or stepped
    // back to it. Every building, floor, colour, fade, foundation, hazard,
    // scaffold, ghost and worker position is compared, step by step, with all
    // animations run to their end. Any action that draws something not
    // derived from the step's state breaks this.
    await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('overview'));
    const at = (mode, index) => page.evaluate(([m, i]) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const hooks = runtime.__testing;
        if (m === 'seek') { runtime.seek(i); }
        if (m === 'play') { runtime.seek(i - 1); hooks.settleView(); runtime.stepForward(); }
        if (m === 'back') { runtime.seek(Math.min(i + 2, runtime.getState().steps - 1)); hooks.settleView(); while (runtime.getState().stepIndex > i) { runtime.stepBack(); hooks.settleView(); } }
        hooks.settleView();
        return hooks.sceneSnapshot();
    }, [mode, index]);
    const firstDifference = (a, b, where = '') => {
        if (JSON.stringify(a) === JSON.stringify(b)) { return null; }
        if (a && b && typeof a === 'object' && typeof b === 'object') {
            for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
                const found = firstDifference(a[key], b[key], `${where}.${key}`);
                if (found) { return found; }
            }
        }
        return `${where}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`;
    };
    const timeline = [];
    for (let index = 0; index < sample.steps.length; index += 1) {
        const jumped = await at('seek', index);
        const played = await at('play', index);
        const back = await at('back', index);
        assert.equal(firstDifference(jumped, played), null, `step ${index}: playing into it draws what seeking draws`);
        assert.equal(firstDifference(jumped, back), null, `step ${index}: stepping back to it draws what seeking draws`);
        timeline.push(jumped);
    }
    // The lifecycle the sample's last turn exercises, read off the same snapshots.
    const fileIndex = (suffix) => sample.files.findIndex((file) => file.path.endsWith(suffix));
    const standing = (index, file) => timeline[index].heights[file] > 0.0005 && !timeline[index].demolished.includes(String(file));
    const lifecycleSteps = sample.steps.filter((step) => step.created || step.deleted);
    const createdTest = fileIndex('/dependencyGraphTooltip.test.cjs');
    const movedTest = fileIndex('/dependencyGraphFanTooltip.test.cjs');
    const removedModule = fileIndex('livepanel/charts.js');
    const createStep = lifecycleSteps.find((step) => step.created?.includes(createdTest)).seq;
    const moveStep = lifecycleSteps.find((step) => step.moves?.length).seq;
    const removeStep = lifecycleSteps.find((step) => step.deleted?.includes(removedModule)).seq;
    assert.ok(!standing(createStep - 1, createdTest) && standing(createStep, createdTest), 'a created file is not there before its step');
    assert.ok(standing(moveStep - 1, createdTest) && !standing(moveStep, createdTest), 'a moved file leaves its old path in the move');
    assert.ok(!standing(moveStep - 1, movedTest) && standing(moveStep, movedTest), 'and appears at its new path in the same step');
    assert.ok(standing(removeStep - 1, removedModule) && !standing(removeStep, removedModule), 'a deleted file stands until its step');
    // A deletion is torn down, not built (#594): no scaffold or crane on it,
    // it crumbles in slabs while the step plays and leaves nothing behind.
    assert.ok(!timeline[removeStep].scaffolds.includes(String(removedModule)), 'a deleted file gets no scaffold');
    await page.evaluate((i) => { const r = window.CodeXRAgentFlowRuntime; r.seek(i - 1); r.__testing.settleView(); r.stepForward(); }, removeStep);
    await waitFor(page, (file) => window.CodeXRAgentFlowRuntime.__testing.getView().city.rubbleIndexes().includes(file), removedModule, 60000);
    const midDemolition = await page.evaluate((file) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        return { scaffold: view.city.hasScaffold(file), colour: view.city.state.colorKeys[file] };
    }, removedModule);
    assert.equal(midDemolition.scaffold, false, 'no scaffold while it crumbles');
    assert.equal(midDemolition.colour, '#f87171', 'a crumbling building takes the removed red');
    const afterDemolition = await page.evaluate(() => { const hooks = window.CodeXRAgentFlowRuntime.__testing; hooks.settleView(); return hooks.getView().city.rubbleIndexes(); });
    assert.deepEqual(afterDemolition, [], 'the rubble is gone once the demolition has played');
    const projection = fileIndex('/datasetProjection.js');
    const notice = sample.files[projection].floors.findIndex((floor) => floor.name === 'renderBudgetNotice');
    const noticeDies = sample.files[projection].floors[notice].diedStep;
    assert.ok(timeline[noticeDies - 1].floors[projection][notice][0] > 0.5, 'a removed function has its floor before the step that removes it');
    assert.equal(timeline[noticeDies].floors[projection][notice][0], 0, 'and none from that step on');

    // Follow live: a newer revision with three more steps animates them in.
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.camera('overview'); window.CodeXRAgentFlowRuntime.seek(1000); });
    await sleep(300);
    await page.evaluate(() => window.CodeXRAgentFlowHarness.liveAppend());
    await waitFor(page, (count) => window.CodeXRAgentFlowRuntime.getState().stepIndex === count - 1, sample.steps.length + 3, 10000);
    state = await snapshot(page);
    assert.equal(state.steps, sample.steps.length + 3);
    assert.equal(state.live, true);
    assert.equal(state.buildings, sample.files.length, 'same layout: no rebuild');
    await sleep(500);
    await shot(page, '12-live-follow');

    // (h) A dataset refresh while playing (#465): a re-analysis or a live
    // append republishes the session on the same layout. The UFOs must stay
    // in the sky, the floors keep their two tones, and the transport keeps
    // stepping. Before the fix, every UFO was destroyed and never placed
    // again, the swapped-in floors stayed one flat tone and a hop that died
    // with its worker held the transport forever.
    const sceneHealth = () => page.evaluate(() => {
        const T = window.AFRAME.THREE;
        const runtime = window.CodeXRAgentFlowRuntime;
        const view = runtime.__testing.getView();
        const city = view.city.state;
        const matrix = new T.Matrix4();
        const scale = new T.Vector3();
        const color = new T.Color();
        let flat = 0;
        for (let i = 0; i < view.files.length; i += 1) {
            if (!view.city.hasFloors(i) || view.city.getHeight(i) <= 0.0005 || view.city.floorInstances(i).length < 2) { continue; }
            const tones = new Set();
            for (const slot of view.city.floorInstances(i)) {
                city.floors.getMatrixAt(slot, matrix);
                matrix.decompose(new T.Vector3(), new T.Quaternion(), scale);
                if (scale.y > 1e-4) { city.floors.getColorAt(slot, color); tones.add(color.getHexString()); }
            }
            if (tones.size === 1) { flat += 1; }
        }
        const state = runtime.getState();
        return {
            index: state.stepIndex,
            playing: state.playing,
            workers: (view.workers || []).filter((worker) => worker && worker.present && worker.group.visible && worker.group.parent).length,
            flat,
        };
    });
    const republish = () => page.evaluate(() => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const dataset = runtime.__testing.getView().dataset;
        return runtime.applyDataset(Object.assign({}, dataset, { revision: dataset.revision + 1 }));
    });
    // Refreshes rebuild the floors, the timeline and (with a new crew) the
    // workers and the hangar: none of it may pile up a copy each time.
    const footprint = () => page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        return { lectern: view.lectern.group.children.length, tracked: view.disposables.length, city: view.city.state.disposables.length };
    });
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.seek(1000));
    await republish();
    const footprintBefore = await footprint();
    for (let round = 0; round < 3; round += 1) { await republish(); }
    assert.deepEqual(await footprint(), footprintBefore, 'refreshes leak no meshes, geometries or materials');
    // A live session waiting at its end keeps "playing": a refresh with no new step.
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.seek(1000));
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.play());
    let health = await sceneHealth();
    assert.ok(health.playing && health.workers >= 1 && health.flat === 0, `live end before the refresh: ${JSON.stringify(health)}`);
    await republish();
    await sleep(400);
    health = await sceneHealth();
    assert.ok(health.workers >= 1, `a refresh at the live end keeps the UFO: ${JSON.stringify(health)}`);
    assert.equal(health.flat, 0, 'a refresh at the live end keeps the floors two-toned');
    // A replay in the middle of the session: refreshes land mid-hop and the playhead still advances.
    await page.evaluate(() => { const runtime = window.CodeXRAgentFlowRuntime; runtime.seek(3); runtime.setSpeed(4); runtime.play(); });
    for (let round = 0; round < 3; round += 1) {
        await sleep(350 + round * 130);
        await republish();
    }
    const before = await sceneHealth();
    await waitFor(page, (from) => window.CodeXRAgentFlowRuntime.getState().stepIndex >= from + 2, before.index, 30000);
    health = await sceneHealth();
    assert.ok(health.workers >= 1, `refreshes during a replay keep the UFO: ${JSON.stringify(health)}`);
    assert.equal(health.flat, 0, 'refreshes during a replay keep the floors two-toned');
    await page.evaluate(() => { const runtime = window.CodeXRAgentFlowRuntime; runtime.pause(); runtime.setSpeed(1); });
    // Overlays drawn as InstancedMeshes must not keep the bounds of their first (empty) frame.
    const ringsCulled = await page.evaluate(() => {
        const T = window.AFRAME.THREE;
        const runtime = window.CodeXRAgentFlowRuntime;
        runtime.seek(1000);
        const view = runtime.__testing.getView();
        const mesh = view.rings.mesh;
        const camera = document.querySelector('a-scene').camera;
        camera.updateMatrixWorld();
        const frustum = new T.Frustum().setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        frustum.intersectsObject(mesh);
        runtime.setToggle('rings', true);
        mesh.updateMatrixWorld(true);
        const seen = mesh.count > 0 && frustum.intersectsObject(mesh);
        runtime.setToggle('rings', false);
        return { count: mesh.count, seen };
    });
    assert.ok(ringsCulled.seen, `turn rings are drawn once switched on: ${JSON.stringify(ringsCulled)}`);

    // PRF-4: with multiviewStereo a headset draws every program under its own
    // multiview key, so the warm-up must run again once in VR, from a tick
    // (only an XR frame has the multiview target bound), never from renderAt.
    const warmup = await page.evaluate(async () => {
        const scene = document.querySelector('a-scene');
        const renderer = scene.renderer;
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const calls = [];
        let inTick = false;
        const compile = renderer.compile;
        const tick = scene.tick;
        renderer.compile = function () { calls.push(inTick ? 'tick' : 'outside'); return compile.apply(this, arguments); };
        scene.tick = function () { inTick = true; try { return tick.apply(this, arguments); } finally { inTick = false; } };
        const frame = () => new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
        try {
            await frame();
            const idle = calls.length;
            scene.addState('vr-mode');
            scene.emit('enter-vr');
            const armed = view.needsShaderWarmup === true;
            // A step drawn while presenting (a playback timer) leaves the warm-up to the next tick.
            const xr = renderer.xr;
            const presenting = Object.getOwnPropertyDescriptor(xr, 'isPresenting');
            Object.defineProperty(xr, 'isPresenting', { configurable: true, get: () => true });
            try { window.CodeXRAgentFlowRuntime.seek(2); } finally {
                if (presenting) { Object.defineProperty(xr, 'isPresenting', presenting); } else { delete xr.isPresenting; }
            }
            const afterRender = calls.length;
            const stillArmed = view.needsShaderWarmup === true;
            await frame();
            await frame();
            return { idle, armed, afterRender, stillArmed, calls: calls.slice(), cleared: view.needsShaderWarmup === false };
        } finally {
            renderer.compile = compile;
            scene.tick = tick;
            scene.removeState('vr-mode');
            scene.emit('exit-vr');
        }
    });
    assert.equal(warmup.idle, 0, `no warm-up while nothing changed: ${JSON.stringify(warmup)}`);
    assert.ok(warmup.armed, 'enter-vr re-arms the shader warm-up');
    assert.equal(warmup.afterRender, 0, 'a step drawn while presenting does not compile outside the XR frame');
    assert.ok(warmup.stillArmed, 'the warm-up stays armed for the next tick');
    assert.deepEqual(warmup.calls, ['tick'], `the warm-up runs once, from the next tick: ${JSON.stringify(warmup)}`);
    assert.ok(warmup.cleared, 'and is disarmed after it ran');

    // A-Frame's `line` component never disposes its geometry or material:
    // a view rebuild must free every leader line it drew (#902).
    const leaders = await page.evaluate(async () => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const frame = () => new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
        const view = runtime.__testing.getView();
        runtime.__testing.togglePin(view, 0, -1);
        await frame();
        const watched = [];
        view.rootEl.querySelectorAll('[line]').forEach((el) => {
            const line = el.getObject3D('line');
            if (!line) { return; }
            [line.geometry, line.material].forEach((resource) => {
                const entry = { disposed: false };
                const dispose = resource.dispose.bind(resource);
                resource.dispose = () => { entry.disposed = true; dispose(); };
                watched.push(entry);
            });
        });
        const dataset = view.dataset;
        runtime.applyDataset(Object.assign({}, dataset, { session: Object.assign({}, dataset.session, { id: `${dataset.session.id}-rebuilt` }) }));
        const rebuilt = runtime.__testing.getView() !== view;
        runtime.applyDataset(dataset);
        await frame();
        return { rebuilt, watched: watched.length, leaked: watched.filter((entry) => !entry.disposed).length };
    });
    assert.ok(leaders.rebuilt && leaders.watched >= 4, `the pinned card and the step label draw leader lines: ${JSON.stringify(leaders)}`);
    assert.equal(leaders.leaked, 0, `a view rebuild disposes every leader line: ${JSON.stringify(leaders)}`);

    const errors = logs.filter((line) => line.startsWith('pageerror') || (line.startsWith('error') && /AgentFlow|agentFlow/.test(line)));
    assert.deepEqual(errors, [], 'no page errors');
    console.log(`[agent-flow-harness] OK: ${state.buildings} buildings, ${state.steps} steps, screenshots in ${screenshotRoot}`);
}

/**
 * The repository's Playwright may be newer or older than the browsers
 * installed on the machine; when its own build is missing, fall back to the
 * newest headless shell under PLAYWRIGHT_BROWSERS_PATH.
 */
/**
 * MCP servers as planets (#601, docs/agent-flow/mcp-planets.md): the sample
 * with five MCP servers (one loaded mid-session) and MCP calls by the main
 * agent and a sub-agent.
 */
async function runMcpScenario(browser, port) {
    const mcp = JSON.parse(fs.readFileSync(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'mcp-dataset.json'), 'utf8'));
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') { errors.push(message.text()); } });
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?dataset=mcp-dataset.json&bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.openSample(); });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    const late = mcp.mcpServers.find((server) => server.since > 0);
    const calls = mcp.steps.filter((step) => step.kind === 'mcp');
    const main = calls.find((step) => step.actor === 0);
    const sub = calls.find((step) => step.actor > 0);
    assert.ok(late && main && sub, 'the MCP sample has a late server and calls by the main agent and a sub-agent');
    const sky = (index) => page.evaluate((i) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        runtime.seek(i);
        runtime.__testing.settleView();
        const view = runtime.__testing.getView();
        const snap = runtime.__testing.mcpSkySnapshot();
        const workers = runtime.__testing.sceneSnapshot().workers;
        const plates = (view.mcpSky?.planets || []).map((planet) => planet.label.querySelectorAll('a-text')[1]?.getAttribute('value'));
        const idlePlate = view.mcpSky?.idle?.label.querySelectorAll('a-text')[1]?.getAttribute('value') || null;
        return { snap, workers, plates, idlePlate };
    }, index);

    // Only the servers the session calls get a planet (#1112), in order of first call.
    const firstCall = new Map();
    calls.forEach((step) => { if (!firstCall.has(step.mcp)) { firstCall.set(step.mcp, step.seq); } });
    const called = [...firstCall.keys()];
    const planetOf = (snap, server) => snap.planets.find((planet) => planet.server === server);
    let state = await sky(main.seq);
    assert.deepEqual(state.snap.planets.map((planet) => planet.server), called, 'one planet per called server, by first call');
    assert.ok(mcp.mcpServers.some((server, index) => !firstCall.has(index)), 'the sample has a server that is never called');
    assert.deepEqual(state.snap.planets.map((planet) => planet.body), ['jupiter', 'saturn', 'mars', 'neptune']);
    assert.deepEqual(state.plates, called.map((index) => mcp.mcpServers[index].label), 'each planet carries its server name');
    assert.deepEqual(state.snap.planets.map((planet) => planet.shown), called.map((index) => firstCall.get(index) <= main.seq), 'a planet rises at its first call');
    const loadedAtMain = mcp.mcpServers.filter((server) => server.since <= main.seq).length;
    assert.equal(state.snap.idle.shown, true, 'the servers not called yet fold into the idle cluster');
    assert.equal(state.snap.idle.count, loadedAtMain - 1);
    assert.equal(state.idlePlate, `${loadedAtMain - 1} idle of ${loadedAtMain}`);
    assert.deepEqual(state.snap.links, [{ actor: 0, planet: main.mcp }], 'the main agent is linked to the planet it calls');
    assert.equal(state.workers[0].skin, 'mcp', 'the calling UFO wears the mcp skin');
    await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('overview'));
    await sleep(1500);
    await shot(page, '24-mcp-planets-overview');
    const planet = planetOf(state.snap, main.mcp).at;
    await page.evaluate((p) => window.CodeXRAgentFlowHarness.lookAtLocal({ x: p[0] - 0.2, y: p[1] - 0.15, z: p[2] + 0.4 }, { x: 0.35, y: 0.12, z: 1.5 }), planet);
    await sleep(1200);
    await shot(page, '25-mcp-call-main');

    state = await sky(sub.seq);
    assert.ok(state.snap.links.some((link) => link.actor === sub.actor && link.planet === sub.mcp), 'a sub-agent links to its planet too');
    assert.equal(state.workers[sub.actor].skin, 'mcp');
    await sleep(1200);
    await shot(page, '26-mcp-call-subagent');

    state = await sky(firstCall.get(late.index));
    assert.equal(planetOf(state.snap, late.index).shown, true, 'the late server rises at its first call');
    state = await sky(firstCall.get(late.index) - 1);
    assert.equal(planetOf(state.snap, late.index).shown, false, 'and seeking before it hides it again');

    // Seek = play: stepping into the call gives the same sky as landing on it.
    const played = await page.evaluate((i) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        runtime.seek(i - 1);
        runtime.__testing.settleView();
        runtime.stepForward();
        runtime.__testing.settleView();
        return runtime.__testing.mcpSkySnapshot();
    }, main.seq);
    const sought = (await sky(main.seq)).snap;
    assert.deepEqual(played.links, sought.links);
    assert.deepEqual(played.planets.map((p) => p.shown), sought.planets.map((p) => p.shown));

    const card = await page.evaluate((i) => {
        const t = window.CodeXRAgentFlowRuntime.__testing;
        return t.planetCardModel(t.getView(), 'planet:' + i, false);
    }, main.mcp);
    assert.equal(card.title, mcp.mcpServers[main.mcp].label);
    assert.match(card.subtitle, /MCP server/);

    // Readable labels (#611): a wall put between the eye and a planet's name
    // plate makes the shared placer move the plate to a spot in sight; taken
    // away, the plate goes back home.
    await sky(main.seq);
    await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('overview'));
    await sleep(1200);
    const plateId = 'planet-plate:' + main.mcp;
    const plateOf = () => page.evaluate((id) => window.CodeXRAgentFlowRuntime.__testing.labelPlacements().find((entry) => entry.id === id) || null, plateId);
    const homeBefore = await plateOf();
    assert.ok(homeBefore, 'the planet plate is registered with the label placer');
    await page.evaluate((i) => {
        const T = window.AFRAME.THREE;
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const plate = view.mcpSky.byServer[i].label.object3D;
        const camera = document.querySelector('a-scene').camera;
        const eye = camera.getWorldPosition(new T.Vector3());
        const at = plate.getWorldPosition(new T.Vector3());
        // Halfway to the plate, just big enough to hide it (its own sizes, seen from halfway).
        const wall = new T.Mesh(new T.BoxGeometry(0.2, 0.07, 0.01), new T.MeshBasicMaterial({ color: 0xff00ff }));
        wall.position.copy(eye.clone().lerp(at, 0.5));
        wall.lookAt(eye);
        wall.name = 'labelPlacementWall';
        view.rootEl.object3D.add(wall);
        view.rootEl.object3D.worldToLocal(wall.position);
        view.placer.refresh();
    }, main.mcp);
    await waitFor(page, (id) => {
        const entry = window.CodeXRAgentFlowRuntime.__testing.labelPlacements().find((e) => e.id === id);
        return entry && (entry.dx !== 0 || entry.dy !== 0) && entry.clear;
    }, plateId, 20000);
    await shot(page, '27-label-placement-moved');
    await page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        view.rootEl.object3D.remove(view.rootEl.object3D.getObjectByName('labelPlacementWall'));
        view.placer.refresh();
    });
    await waitFor(page, (id) => {
        const entry = window.CodeXRAgentFlowRuntime.__testing.labelPlacements().find((e) => e.id === id);
        return entry && entry.dx === 0 && entry.dy === 0;
    }, plateId, 20000);

    // Seen from the overview, the step label's home (the band over the worked
    // spot) lines up with the saucer under it: the small name tag, which may
    // only step a few centimetres, used to stay under the card (#611). It now
    // has a few spots further out, under and beside its saucer.
    for (const index of [1, 11, 22]) {
        await page.evaluate((i) => {
            const runtime = window.CodeXRAgentFlowRuntime;
            runtime.seek(i);
            runtime.__testing.settleView();
            window.CodeXRAgentFlowHarness.camera('overview');
            runtime.__testing.getView().placer.refresh();
        }, index);
        await sleep(1500);
        await waitFor(page, () => window.CodeXRAgentFlowRuntime.__testing.labelPlacements().some((entry) => entry.id.startsWith('ufo-tag:')), undefined, 20000);
        // A pass is sliced over frames (#675): give it time to settle, then read it.
        const crowdedNow = () => window.CodeXRAgentFlowRuntime.__testing.labelPlacements()
            .filter((entry) => (entry.id.startsWith('ufo-tag:') || entry.id === 'step-label') && entry.overlaps > 0);
        await page.waitForFunction(`(${crowdedNow})().length === 0`, undefined, { timeout: 20000, polling: 250 }).catch(() => {});
        const crowded = await page.evaluate(`(${crowdedNow})()`);
        assert.deepEqual(crowded, [], `step ${index} from the overview: no UFO tag or step label overlaps another label`);
    }
    await shot(page, '28-overview-ufo-tag-clear');

    // Thirty servers with long names (#904, #1112): only the four called get
    // a planet, the rest fold into one idle cluster. No plate edge may be
    // hidden by a planet, and no two sky plates overlap.
    await page.evaluate(() => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const dataset = runtime.__testing.getView().dataset.plain;
        const servers = dataset.mcpServers.slice();
        for (let k = servers.length; k < 30; k += 1) {
            servers.push({ index: k, name: `server-with-a-long-name-${k}`, label: `server-with-a-long-name-${k}`, since: 0, calls: 0, tools: [] });
        }
        runtime.applyDataset(Object.assign({}, dataset, { revision: dataset.revision + 1, mcpServers: servers }));
        runtime.seek(runtime.getState().steps - 1);
        runtime.__testing.settleView();
        window.CodeXRAgentFlowHarness.camera('overview');
    });
    await sleep(1200);
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.getView().placer.settle());
    await sleep(900);
    const hiddenPlates = await page.evaluate(() => {
        const T = window.AFRAME.THREE;
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const camera = document.querySelector('a-scene').camera;
        camera.updateMatrixWorld(true);
        const eye = camera.getWorldPosition(new T.Vector3());
        const raycaster = new T.Raycaster();
        const bodies = view.mcpSky.planets.filter((planet) => planet.model.group.visible).map((planet) => planet.model.group);
        const hidden = [];
        const labels = view.mcpSky.planets.map((planet) => [planet.serverIndex, planet.label]).concat([['idle', view.mcpSky.idle.label]]);
        labels.forEach(([index, label]) => {
            const mesh = label.querySelector('a-plane')?.getObject3D('mesh');
            if (!label.object3D.visible || !mesh) { return; }
            mesh.updateMatrixWorld(true);
            const w = mesh.geometry.parameters.width / 2 * 0.97;
            const h = mesh.geometry.parameters.height / 2 * 0.9;
            [[-w, 0], [w, 0], [-w, h], [w, h], [-w, -h], [w, -h]].forEach(([x, y]) => {
                const point = new T.Vector3(x, y, 0).applyMatrix4(mesh.matrixWorld);
                const distance = eye.distanceTo(point);
                raycaster.set(eye, point.clone().sub(eye).normalize());
                raycaster.far = distance - 1e-3;
                if (raycaster.intersectObjects(bodies, true).some((hit) => hit.object.isMesh && hit.object.visible)) { hidden.push(`${index}@${x > 0 ? 'right' : 'left'}`); }
            });
        });
        const overlaps = window.CodeXRAgentFlowRuntime.__testing.labelPlacements()
            .filter((entry) => entry.id.startsWith('planet-plate:') && entry.overlaps > 0).map((entry) => entry.id);
        return { plates: view.mcpSky.planets.length, idle: view.mcpSky.idle.count, hidden, overlaps };
    });
    assert.equal(hiddenPlates.plates, called.length, 'thirty servers loaded, a planet only for each called one');
    assert.equal(hiddenPlates.idle, 30 - called.length, 'the rest are counted in the idle cluster');
    assert.deepEqual(hiddenPlates.hidden, [], `no name plate slips behind a planet: ${JSON.stringify(hiddenPlates)}`);
    assert.deepEqual(hiddenPlates.overlaps, [], 'no sky plate overlaps another');
    await shot(page, '28b-mcp-thirty-servers');
    assert.deepEqual(errors.filter((line) => !/GL Driver|GPU stall/.test(line)), [], 'no errors while the planets run');
    await page.close();
}

/**
 * Director follow-ups from the first manual test (11-Dec): the way home
 * (#679), panels out of the shot (#680) and the on-screen controls (#681).
 */
async function runDirectorFollowUps(page, director) {
    const eyePose = () => page.evaluate(() => {
        const T = window.AFRAME.THREE;
        const camera = document.querySelector('a-scene').camera;
        camera.updateMatrixWorld(true);
        const eye = camera.getWorldPosition(new T.Vector3());
        const look = camera.getWorldDirection(new T.Vector3());
        return { x: eye.x, y: eye.y, z: eye.z, lx: look.x, ly: look.y, lz: look.z };
    });
    const flightDone = () => waitFor(page, () => !window.CodeXRCommonRuntime.getCameraFlightState().active, undefined, 30000);
    const landed = () => waitFor(page, () => !window.CodeXRAgentFlowRuntime.getState().director.flying, undefined, 30000);

    await page.evaluate(() => { const r = window.CodeXRAgentFlowRuntime; r.pause(); r.seek(-1); r.__testing.settleView(); window.CodeXRAgentFlowHarness.camera('overview'); });
    await sleep(500);
    const home = await eyePose();
    await page.mouse.move(640, 360);
    await page.keyboard.press('c');
    assert.equal((await director()).enabled, true, 'C: on');
    await landed();
    await sleep(300);
    const away = await eyePose();
    assert.ok(Math.hypot(away.x - home.x, away.y - home.y, away.z - home.z) > 0.5, `the Director moved the camera away: ${JSON.stringify({ home, away })}`);

    // #681: the control bar is on screen while the Director runs.
    let d = await director();
    assert.equal(d.hud.controls, true, 'the control bar is shown');
    const bar = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="agent-flow-director-controls"]');
        const rect = el.getBoundingClientRect();
        return { shown: window.getComputedStyle(el).display !== 'none', top: rect.top, width: rect.width, labels: [...el.querySelectorAll('button')].map((b) => b.textContent) };
    });
    assert.ok(bar.shown && bar.top < 120 && bar.width > 200, `the bar sits at the top: ${JSON.stringify(bar)}`);
    for (const label of ['Play', 'Next', 'Real time', '2x', 'Heat', 'Exit Director (C)']) { assert.ok(bar.labels.includes(label), `the bar offers ${label}`); }
    await shot(page, '42-director-controls');
    const stepBefore = await page.evaluate(() => window.CodeXRAgentFlowRuntime.getState().stepIndex ?? window.CodeXRAgentFlowRuntime.__testing.getView().cityState.stepIndex);
    await page.click('[data-testid="agent-flow-director-controls"] button[aria-label="Step forward"]');
    await page.click('[data-testid="agent-flow-director-controls"] button[aria-label="Heat"]');
    await sleep(300);
    const after = await page.evaluate(() => ({
        step: window.CodeXRAgentFlowRuntime.getState().stepIndex ?? window.CodeXRAgentFlowRuntime.__testing.getView().cityState.stepIndex,
        heat: window.CodeXRAgentFlowRuntime.__testing.state.toggles.heat,
        pressed: document.querySelector('[data-testid="agent-flow-director-controls"] button[aria-label="Heat"]').getAttribute('aria-pressed')
    }));
    assert.equal(after.step, stepBefore + 1, 'Step forward on the bar steps the replay');
    assert.equal(String(after.heat), after.pressed, 'the Heat button follows the toggle');
    assert.equal((await director()).enabled, true, 'pressing the bar never hands the camera back');
    await page.click('[data-testid="agent-flow-director-controls"] button[aria-label="Heat"]');
    await landed();

    // #680: a panel moved right into the shot is ducked: not drawn, not clickable.
    await page.evaluate(() => {
        const T = window.AFRAME.THREE;
        const runtime = window.CodeXRAgentFlowRuntime;
        const d = runtime.getState().director;
        const camera = document.querySelector('a-scene').camera;
        camera.updateMatrixWorld(true);
        const eye = camera.getWorldPosition(new T.Vector3());
        const aim = runtime.__testing.getView().group.localToWorld(new T.Vector3(d.subject.x, d.subject.y, d.subject.z));
        const mid = eye.clone().lerp(aim, 0.4);
        const panel = document.getElementById('harnessControllerPanel');
        panel.object3D.position.copy(mid);
        panel.object3D.lookAt(eye);
        panel.object3D.updateMatrixWorld(true);
    });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().director.hud.ducked > 0, undefined, 5000).catch(() => {});
    d = await director();
    assert.ok(d.hud.duckedIds.includes('harnessControllerPanel'), `the panel in the shot is ducked: ${JSON.stringify(d.hud)}`);
    const ducked = await page.evaluate(() => {
        const panel = document.getElementById('harnessControllerPanel').object3D;
        let drawable = 0;
        panel.traverse((node) => { if (node.layers.test(document.querySelector('a-scene').camera.layers)) { drawable += 1; } });
        return { visible: panel.visible, drawable };
    });
    assert.deepEqual(ducked, { visible: false, drawable: 0 }, 'ducked: hidden and on a layer no camera or raycaster sees');

    // #679: turned off on purpose, the camera flies home and the panel comes back.
    await page.keyboard.press('c');
    d = await director();
    assert.equal(d.enabled, false, 'C: off');
    assert.equal(d.homing, 'flying', 'it flies back');
    assert.equal(d.hud.controls, false, 'the bar goes away');
    assert.equal(d.hud.ducked, 0, 'every panel is back');
    assert.equal(await page.evaluate(() => document.getElementById('harnessControllerPanel').object3D.visible), true, 'the panel is drawn again');
    await flightDone();
    const back = await eyePose();
    const gap = Math.hypot(back.x - home.x, back.y - home.y, back.z - home.z);
    const angle = Math.acos(Math.min(1, back.lx * home.lx + back.ly * home.ly + back.lz * home.lz)) * 180 / Math.PI;
    assert.ok(gap < 0.03 && angle < 1.5, `back where the viewer was: ${gap.toFixed(3)} m, ${angle.toFixed(2)} deg`);

    // Taken by hand (the wheel), the camera stays where the viewer grabbed it.
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.setDirector(true));
    await landed();
    await page.mouse.move(640, 360);
    await page.mouse.wheel(0, 120);
    await waitFor(page, () => !window.CodeXRAgentFlowRuntime.getState().director.enabled, undefined, 3000).catch(() => {});
    d = await director();
    assert.equal(d.reason, 'manual');
    assert.equal(d.homing, 'kept', 'a hand-back keeps the camera where it is');
    assert.equal(await page.evaluate(() => window.CodeXRCommonRuntime.getCameraFlightState().active), false, 'no flight home after a hand-back');
    console.log('[agent-flow-harness] OK: director way home, clear shot, on-screen controls');
}

/**
 * The Director camera (#620, docs/agent-flow/director.md): off by default,
 * the C key turns it on; during a replay the camera flies to the action and
 * ends up framing the shot's subject; any manual camera input (the wheel, a
 * drag, a movement key, the rig moved by someone else) hands it back at
 * once; it never runs in an immersive session; reduced motion cuts.
 */
async function runDirectorScenario(browser, port) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') { errors.push(message.text()); } });
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.openSample(); });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    await page.evaluate(() => { const r = window.CodeXRAgentFlowRuntime; r.pause(); r.seek(-1); r.__testing.settleView(); window.CodeXRAgentFlowHarness.camera('overview'); });
    await sleep(600);
    const director = () => page.evaluate(() => window.CodeXRAgentFlowRuntime.getState().director);
    const rigPose = () => page.evaluate(() => {
        const rig = document.getElementById('rig').object3D;
        return { x: rig.position.x, y: rig.position.y, z: rig.position.z, pitch: rig.rotation.x, yaw: rig.rotation.y };
    });
    /** How well the camera frames the shot: metres from the goal spot, degrees off the subject. */
    const framing = () => page.evaluate(() => {
        const T = window.AFRAME.THREE;
        const runtime = window.CodeXRAgentFlowRuntime;
        const d = runtime.getState().director;
        const group = runtime.__testing.getView().group;
        const camera = document.querySelector('a-scene').camera;
        camera.updateMatrixWorld(true);
        const eye = camera.getWorldPosition(new T.Vector3());
        const goal = group.localToWorld(new T.Vector3(d.goal.px, d.goal.py, d.goal.pz));
        const aim = group.localToWorld(new T.Vector3(d.goal.tx, d.goal.ty, d.goal.tz));
        // A THREE camera's getWorldDirection is where it looks (-z).
        const forward = camera.getWorldDirection(new T.Vector3());
        const toAim = aim.clone().sub(eye).normalize();
        // flat: the same distance over the ground (x/z only), without the flight's arc.
        return { distance: eye.distanceTo(goal), flat: Math.hypot(eye.x - goal.x, eye.z - goal.z), degrees: Math.acos(Math.min(1, forward.dot(toAim))) * 180 / Math.PI, kind: d.shot?.kind, label: d.shot?.label };
    });

    let d = await director();
    assert.equal(d.enabled, false, 'the director is off by default');
    const before = await rigPose();
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.stepForward());
    await sleep(500);
    assert.deepEqual(await rigPose(), before, 'off, it never touches the camera');

    // The C key turns it on: the opening wide shot, the badge.
    await page.mouse.move(640, 360);
    await page.keyboard.press('c');
    d = await director();
    assert.equal(d.enabled, true, 'C turns the director on');
    await sleep(300);
    d = await director();
    assert.equal(d.shot.kind, 'establishing', 'it opens on the wide shot');
    const badge = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="agent-flow-director-badge"]');
        return el && window.getComputedStyle(el).display !== 'none' ? el.textContent : null;
    });
    assert.match(badge, /Director · Establishing shot/, 'the badge names the shot');
    // Flights advance per frame: on a slow software renderer they take longer in wall time.
    const landed = () => waitFor(page, () => !window.CodeXRAgentFlowRuntime.getState().director.flying, undefined, 30000);
    await landed();
    await sleep(600);
    let f = await framing();
    assert.ok(f.distance < 0.25 && f.degrees < 4, `the wide shot is framed: ${JSON.stringify(f)}`);
    await shot(page, '40-director-establishing');

    // Play: the camera cuts to the action and frames it.
    await page.evaluate(() => { const r = window.CodeXRAgentFlowRuntime; r.setRealTime(false); r.setSpeed(1); r.play(); });
    const seen = new Set();
    const t0 = Date.now();
    let approach = null;
    // 16 s of wall clock, longer (up to 40 s) until the third cut: the replay's
    // step timers and the director share the main thread with SwiftShader's
    // frames, and late in the full run they fell far enough behind that 16 s
    // held only two cuts (#660; the --director section alone passes). The cut
    // count asserted below is unchanged.
    while (Date.now() - t0 < 16000 || ((d?.cuts || 0) < 3 && Date.now() - t0 < 40000)) {
        d = await director();
        if (d.shot) { seen.add(d.shot.kind); }
        if (d.flying && d.shot.kind !== 'establishing' && !approach) {
            const a = await framing();
            await sleep(400);
            const b = await framing();
            if (a.kind === b.kind && a.label === b.label) { approach = { a, b }; }
        }
        await sleep(150);
    }
    assert.ok(approach, 'a flight to an action shot was observed');
    // Over the ground, not in 3D (#648): a flight is an eased path towards the
    // goal PLUS an arc that lifts the camera by sin(pi t) x arc (up to 0.6 m).
    // Early in a flight the ease-in has barely started while the lift is
    // rising fastest, so the 3D eye-to-goal distance first GROWS by a few
    // centimetres before it shrinks: the old 3D check failed whenever the
    // sample landed in that window (e.g. 4.835 -> 4.844 m while the ground
    // distance went 4.543 -> 4.502 m), which a slow software renderer makes
    // likely in the full run. The ground distance is monotonic for a goal that
    // holds still (the first action flight of this sample is the hangar
    // shot, whose goal is fixed), so it is the honest
    // "moves towards" measure; the 3D framing is still asserted at landing.
    assert.ok(approach.b.flat < approach.a.flat, `the camera moves towards the active target: ${JSON.stringify(approach)}`);
    assert.ok(d.cuts >= 3, `several cuts during the replay: ${d.cuts}`);
    for (const kind of ['hangar', 'follow']) { assert.ok(seen.has(kind), `a ${kind} shot during the replay (${[...seen]})`); }
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.pause());
    await landed();
    // The follow converges per frame: give a slow renderer the frames it needs.
    for (let tries = 0; tries < 40; tries += 1) {
        f = await framing();
        if (f.distance < 0.2 && f.degrees < 6) { break; }
        await sleep(500);
    }
    assert.ok(f.distance < 0.2 && f.degrees < 6, `paused, the camera settles on its shot: ${JSON.stringify(f)}`);
    await shot(page, '41-director-action');

    // Manual input: the wheel hands the camera back at once, and it stays where it was.
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.play());
    await sleep(500);
    await page.mouse.move(640, 360);
    await page.mouse.wheel(0, 120);
    await waitFor(page, () => !window.CodeXRAgentFlowRuntime.getState().director.enabled, undefined, 3000).catch(() => {});
    d = await director();
    assert.equal(d.enabled, false, 'the wheel hands the camera back');
    assert.equal(d.reason, 'manual');
    assert.match(await page.evaluate(() => document.querySelector('[data-testid="agent-flow-director-badge"]').textContent), /you have the camera/);
    const handed = await rigPose();
    await sleep(1500);
    assert.deepEqual(await rigPose(), handed, 'after the hand-back the director does not move the camera');

    // A drag on the canvas, a movement key, or the rig moved by anyone else: the same.
    for (const [name, act] of [
        ['drag', async () => { await page.mouse.move(600, 400); await page.mouse.down(); await page.mouse.move(660, 420, { steps: 4 }); await page.mouse.up(); }],
        ['key', async () => { await page.keyboard.press('w'); }],
        ['rig', async () => { await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('front')); }],
    ]) {
        await page.evaluate(() => window.CodeXRAgentFlowRuntime.setDirector(true));
        await sleep(600);
        assert.equal((await director()).enabled, true);
        await act();
        await waitFor(page, () => !window.CodeXRAgentFlowRuntime.getState().director.enabled, undefined, 3000).catch(() => {});
        d = await director();
        assert.equal(d.enabled, false, `${name}: hands the camera back`);
        assert.equal(d.reason, 'manual', name);
    }

    // Immersive: entering VR turns it off, puts the rig back where the
    // Director found it (#707: the last shot can sit over or inside the table,
    // and the immersive rig keeps the pose a session starts from as the one
    // to restore on exit), and it cannot be turned on there. A fake REAL
    // session (sceneEl.xrSession set before enter-vr, as A-Frame does), so
    // the rig also drops to the floor. Twice: the Director's enter-vr handler
    // first (this page binds it before the rig exists) and the rig's first
    // (the real scenes' order, the component is up before the runtime binds).
    await page.evaluate(() => document.getElementById('rig').setAttribute('codexr-immersive-rig', 'autoFly: false; verticalKeys: false'));
    const rigAdapter = () => page.evaluate(() => {
        const saved = document.getElementById('rig').components['codexr-immersive-rig'].savedPose;
        return saved ? { x: saved.position.x, y: saved.position.y, z: saved.position.z, pitch: saved.rotation.x, yaw: saved.rotation.y } : null;
    });
    for (const order of ['director-first', 'rig-first']) {
        await page.evaluate(() => { window.CodeXRAgentFlowRuntime.pause(); window.CodeXRAgentFlowHarness.camera('overview'); });
        await sleep(200);
        const preDirector = await rigPose();
        await page.evaluate(() => window.CodeXRAgentFlowRuntime.setDirector(true));
        await page.evaluate(() => { const r = window.CodeXRAgentFlowRuntime; r.seek(3); r.__testing.settleView(); });
        await sleep(300);
        await landed();
        assert.equal((await director()).enabled, true, `${order}: the Director has the camera`);
        const shotPose = await rigPose();
        assert.ok(Math.hypot(shotPose.x - preDirector.x, shotPose.z - preDirector.z) > 0.3 || Math.abs(shotPose.y - preDirector.y) > 0.3,
            `${order}: the Director moved the camera away (${JSON.stringify({ preDirector, shotPose })})`);
        await page.evaluate((rigFirst) => {
            const scene = document.querySelector('a-scene');
            scene.xrSession = { addEventListener() {}, removeEventListener() {}, requestReferenceSpace: () => new Promise(() => {}) };
            scene.addState('vr-mode');
            if (rigFirst) { document.getElementById('rig').components['codexr-immersive-rig'].onEnterVR(); }
            scene.emit('enter-vr');
        }, order === 'rig-first');
        await sleep(100);
        d = await director();
        assert.equal(d.enabled, false, `${order}: entering VR turns the director off`);
        assert.equal(d.reason, 'immersive');
        const inVr = await rigPose();
        const near = (a, b) => Math.abs(a - b) < 1e-6;
        assert.ok(near(inVr.x, preDirector.x) && near(inVr.z, preDirector.z) && near(inVr.pitch, preDirector.pitch) && near(inVr.yaw, preDirector.yaw),
            `${order}: in VR the rig stands at the pre-Director x / z / heading (${JSON.stringify({ preDirector, inVr })})`);
        assert.equal(inVr.y, 0, `${order}: a real session keeps the rig on the floor`);
        const saved = await rigAdapter();
        assert.ok(saved && near(saved.x, preDirector.x) && near(saved.y, preDirector.y) && near(saved.z, preDirector.z) && near(saved.pitch, preDirector.pitch) && near(saved.yaw, preDirector.yaw),
            `${order}: the pose restored on exit is the pre-Director one, not the shot (${JSON.stringify({ preDirector, saved })})`);
        assert.equal(d.homing, 'immersive', `${order}: the rig goes back to the pre-Director pose`);
        if (order === 'director-first') {
            assert.equal(await page.evaluate(() => window.CodeXRAgentFlowRuntime.setDirector(true)), false, 'it refuses to start in VR');
            await page.keyboard.press('c');
            await sleep(800);
            assert.equal((await director()).enabled, false, 'C does nothing in VR');
            assert.deepEqual(await rigPose(), inVr, 'the camera is untouched in VR');
        }
        await page.evaluate(() => { const scene = document.querySelector('a-scene'); scene.removeState('vr-mode'); scene.emit('exit-vr'); delete scene.xrSession; });
        const after = await rigPose();
        assert.ok(near(after.x, preDirector.x) && near(after.y, preDirector.y) && near(after.z, preDirector.z) && near(after.pitch, preDirector.pitch) && near(after.yaw, preDirector.yaw),
            `${order}: exiting VR returns to the pre-Director pose (${JSON.stringify({ preDirector, after })})`);
    }
    await page.evaluate(() => document.getElementById('rig').removeAttribute('codexr-immersive-rig'));

    // Reduced motion: cuts, no flights.
    await page.evaluate(() => { const r = window.CodeXRAgentFlowRuntime; r.pause(); r.__testing.settleView(); r.__testing.state.motion = false; r.setDirector(true); });
    await sleep(200);
    d = await director();
    assert.equal(d.flying, false, 'reduced motion: the first shot is a cut');
    f = await framing();
    assert.ok(f.distance < 0.01, `reduced motion: on the spot at once: ${JSON.stringify(f)}`);
    await page.evaluate(() => { const r = window.CodeXRAgentFlowRuntime; r.setDirector(false); r.__testing.state.motion = true; });

    await runDirectorFollowUps(page, director);

    const real = errors.filter((line) => !/GL Driver|GPU stall/.test(line));
    assert.deepEqual(real, [], `no errors while the director runs: ${real.join(' | ')}`);
    console.log(`[agent-flow-harness] OK: director, ${seen.size} shot kinds (${[...seen].join(', ')})`);
    await page.close();
}

/**
 * Agent Flow meets Code Forecast (#633, docs/agent-flow/forecast-weather.md):
 * the sample session with a forecast attached. Storm, rain and cloud cells
 * over the flagged buildings, in their own sky band; a write on a storm
 * building strikes it and shows the "Risky edit" card; the turn summary on
 * the controller; seeking equals playing; the Forecast toggle; reduced
 * motion; a dataset without a forecast, and one whose forecast lands later.
 */
async function runForecastScenario(browser, port) {
    const data = JSON.parse(fs.readFileSync(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'forecast-dataset.json'), 'utf8'));
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') { errors.push(message.text()); } });
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?dataset=forecast-dataset.json&bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.openSample(); });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    const indexOfSeq = (seq) => data.steps.findIndex((step) => step.seq === seq);
    const [firstRisky, secondRisky] = data.forecast.riskyEdits;
    const tooltips = firstRisky.file;
    const at = (index) => page.evaluate((i) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        runtime.seek(i);
        runtime.__testing.settleView();
        return { weather: runtime.__testing.forecastSnapshot(), state: runtime.getState() };
    }, index);

    // The city under the forecast, before the agent writes anything.
    let s = await at(indexOfSeq(firstRisky.seq) - 1);
    assert.equal(s.state.toggles.forecast, true, 'on by default');
    assert.equal(s.weather.status, 'ready');
    assert.deepEqual(s.weather.cells, { storm: 5, rain: 6, cloud: 5 });
    assert.equal(s.weather.visible, true);
    assert.ok(s.weather.puffs > 50 && s.weather.drops > 100, `clouds and rain are drawn: ${JSON.stringify(s.weather)}`);
    const bands = await page.evaluate(() => {
        const t = window.CodeXRAgentFlowRuntime.__testing;
        const view = t.getView();
        return { ufo: t.ufoAltitude(view), legend: t.legendAltitude(view) };
    });
    assert.ok(s.weather.altitude > bands.ufo && s.weather.altitude < bands.legend, `the clouds fly between the UFO lane and the legends: ${JSON.stringify({ ...bands, clouds: s.weather.altitude })}`);
    assert.equal(s.weather.card, null, 'no card before a risky edit');
    assert.equal(s.weather.charged, -1);
    assert.equal(s.weather.panelLine, 'Forecast: 5 storms  -  This turn touched 1 storm file');
    await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('overview'));
    await sleep(1600);
    await shot(page, '28-forecast-city-weather');

    // The first risky edit: a strike, the card, the summary.
    const strikesBefore = s.weather.strikes;
    // Framed on the storm building, wide enough for its cloud and the card above it.
    await page.evaluate((i) => {
        const file = window.CodeXRAgentFlowRuntime.__testing.getView().files[i];
        window.CodeXRAgentFlowHarness.lookAtLocal({ x: file.x + 0.3, y: 0.72, z: file.z }, { x: 0.55, y: 0.35, z: 2.3 });
    }, tooltips);
    await sleep(400);
    s = await at(indexOfSeq(firstRisky.seq));
    assert.equal(s.weather.charged, tooltips);
    assert.equal(s.weather.strikes, strikesBefore + 1, 'landing on a risky edit strikes once');
    assert.ok(s.weather.card, 'the Risky edit card shows');
    assert.equal(s.weather.card.title, 'tooltipsAndSelection.js');
    assert.equal(s.weather.card.subtitle, 'Risky edit: 46% bug-fix risk, 3 recent fixes');
    assert.equal(s.weather.card.file, tooltips);
    assert.equal(s.weather.summary.text, 'This turn touched 1 storm file (1 written)');
    // Placed with the other legends, readable, above the skyline.
    const placement = await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.labelPlacements().find((entry) => entry.id === 'legend:risk') || null);
    assert.ok(placement, 'the card goes through the shared label placer');
    // The same strike again, frozen at its brightest for the still: the
    // scene's ticks are paused first (the render loop goes on).
    await page.evaluate(() => {
        const runtime = window.CodeXRAgentFlowRuntime;
        document.querySelector('a-scene').pause();
        runtime.__testing.getView().forecastWeather.chargedSeq = -1;
        runtime.setToggle('trail', runtime.getState().toggles.trail);
    });
    await sleep(300);
    assert.equal((await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.forecastSnapshot())).boltVisible, true, 'the bolt is drawn');
    await shot(page, '29-forecast-risky-edit-strike');
    await page.evaluate(() => document.querySelector('a-scene').play());
    s = await at(indexOfSeq(firstRisky.seq));
    const strikes = s.weather.strikes;
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.setToggle('heat', false));
    s = await at(indexOfSeq(firstRisky.seq));
    assert.equal(s.weather.strikes, strikes, 'redrawing the same step does not strike again');

    // Seek = play: stepping into the risky edit gives the same card and charge.
    const played = await page.evaluate((i) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        runtime.seek(i - 1);
        runtime.__testing.settleView();
        runtime.stepForward();
        runtime.__testing.settleView();
        return runtime.__testing.forecastSnapshot();
    }, indexOfSeq(secondRisky.seq));
    // Playing on from a risky edit: the card goes when the hop starts, with the step label.
    const hopping = await page.evaluate(() => {
        const runtime = window.CodeXRAgentFlowRuntime;
        runtime.stepForward();
        return runtime.__testing.forecastSnapshot().card;
    });
    assert.equal(hopping, null, 'the card leaves as soon as the next step starts');
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.settleView());
    const sought = (await at(indexOfSeq(secondRisky.seq))).weather;
    assert.deepEqual({ charged: played.charged, card: played.card, summary: played.summary }, { charged: sought.charged, card: sought.card, summary: sought.summary });
    assert.equal(sought.card.title, 'datasetProjection.js');

    // The controller: the Forecast toggle and the turn line.
    await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('panel'));
    await sleep(900);
    await shot(page, '30-forecast-controller');

    // Off: no weather, no card, no urgent director shot; on again: all back.
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.setToggle('forecast', false));
    s = await at(indexOfSeq(secondRisky.seq));
    assert.equal(s.weather.visible, false);
    assert.equal(s.weather.card, null);
    assert.equal(s.weather.panelLine, 'Forecast hidden');
    const offStorms = await page.evaluate(() => {
        const t = window.CodeXRAgentFlowRuntime.__testing;
        return t.forecastStorms(t.getView().forecastWeather.forecast);
    });
    assert.equal(offStorms, null);
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.setToggle('forecast', true));
    s = await at(indexOfSeq(secondRisky.seq));
    assert.equal(s.weather.visible, true);
    assert.ok(s.weather.card);

    // A building the session deleted takes its cloud with it.
    const removed = data.steps.find((step) => step.title.startsWith('git rm'));
    const removedFile = removed.files[0];
    const hasCell = data.forecast.files.some((entry) => entry.file === removedFile);
    if (hasCell) {
        const before = (await at(indexOfSeq(removed.seq) - 1)).weather.shownCells;
        const after = (await at(indexOfSeq(removed.seq))).weather.shownCells;
        assert.equal(after, before - 1, 'the deleted file\'s cloud is gone, and back when seeking before it');
    }

    // Reduced motion: no strike animation, a steady bolt over the risky edit.
    s = await page.evaluate((i) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        runtime.seek(0);
        runtime.__testing.state.motion = false;
        const strikesNow = runtime.__testing.forecastSnapshot().strikes;
        runtime.seek(i);
        runtime.__testing.settleView();
        const snap = runtime.__testing.forecastSnapshot();
        runtime.__testing.state.motion = true;
        return { snap, strikesNow };
    }, indexOfSeq(firstRisky.seq));
    assert.equal(s.snap.strikes, s.strikesNow, 'reduced motion: no strike');
    assert.equal(s.snap.boltVisible, true, 'reduced motion: a steady bolt');

    // A forecast that lands later: the city first, the weather when it arrives.
    s = await page.evaluate((raw) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const loading = JSON.parse(JSON.stringify(raw));
        loading.revision += 1;
        loading.forecast = { status: 'loading', message: 'Reading the Git history...', revision: 0, generatedAt: 0, files: [], storms: 0, riskyEdits: [], turns: [] };
        runtime.applyDataset(loading);
        const first = runtime.__testing.forecastSnapshot();
        const ready = JSON.parse(JSON.stringify(raw));
        ready.revision += 2;
        runtime.applyDataset(ready);
        runtime.__testing.settleView();
        return { first, second: runtime.__testing.forecastSnapshot() };
    }, data);
    assert.equal(s.first.status, 'loading');
    assert.equal(s.first.puffs, 0);
    assert.equal(s.first.panelLine, 'Forecast: Reading the Git history...');
    assert.equal(s.second.status, 'ready');
    assert.equal(s.second.cells.storm, 5, 'the weather is drawn once the forecast lands');

    // No forecast on the server: no layer, no line, the toggle drawn disabled.
    s = await page.evaluate((raw) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const plain = JSON.parse(JSON.stringify(raw));
        delete plain.forecast;
        plain.revision += 3;
        runtime.applyDataset(plain);
        return runtime.__testing.forecastSnapshot();
    }, data);
    assert.equal(s.status, 'none');
    assert.equal(s.puffs, 0);
    assert.equal(s.panelLine, '');

    assert.deepEqual(errors.filter((line) => !/GL Driver|GPU stall/.test(line)), [], 'no errors while the forecast runs');
    console.log('[agent-flow-harness] OK: forecast weather');
    await page.close();
}

/**
 * Building legends up close (#1140, docs/agent-flow/legends.md): the card of a
 * hovered or pinned building is anchored on its own roof. The pointer moving
 * up from the building to its card keeps it (it used to land on the buildings
 * behind and swap or close it); walking the camera up to a pinned building
 * leaves the card where it is (no jitter) and makes it bigger on screen.
 * Screenshots at deviceScaleFactor 1: legend-approach-*.
 */
async function runLegendApproachScenario(browser, port) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.openSample(); });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    await waitFor(page, () => !window.CodeXRAgentFlowRuntime.getState().moving, undefined, 60000);
    // Standing at the table, as in the room.
    await page.evaluate(() => window.CodeXRAgentFlowHarness.lookAt({ x: 0, y: 1.75, z: -14.2 }, { x: 0, y: 1.2, z: -18 }));
    await sleep(1500);
    // Hover the building under the middle of the view with the real pointer.
    const aim = await page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const T = window.AFRAME.THREE;
        const camera = document.querySelector('a-scene').camera;
        let best = null;
        view.files.forEach((file, index) => {
            if (view.city.getHeight(index) < 0.05) { return; }
            const top = view.city.getBuildingTop(index);
            const p = view.rootEl.object3D.localToWorld(new T.Vector3(top.x, top.y * 0.6, top.z)).project(camera);
            const score = Math.hypot(p.x, p.y + 0.15);
            if (!best || score < best.score) { best = { score, x: (p.x + 1) / 2 * window.innerWidth, y: (1 - p.y) / 2 * window.innerHeight }; }
        });
        return best;
    });
    await page.mouse.move(aim.x, aim.y);
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.__testing.getView().legends?.hover?.file >= 0, undefined, 15000);
    await sleep(800);
    const hovered = await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.getView().legends.hover.file);
    const card = await page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const T = window.AFRAME.THREE;
        const legend = view.legends.hover;
        const at = legend.wrap.object3D.getWorldPosition(new T.Vector3());
        at.y += legend.height / 2;
        const p = at.project(document.querySelector('a-scene').camera);
        return { x: (p.x + 1) / 2 * window.innerWidth, y: (1 - p.y) / 2 * window.innerHeight };
    });
    assert.ok(card.x > 0 && card.x < 1280 && card.y > 0 && card.y < 800, `the card is in view (${JSON.stringify(card)})`);
    await shot(page, 'legend-approach-01-hover');
    for (let k = 1; k <= 4; k += 1) {
        await page.mouse.move(aim.x + (card.x - aim.x) * k / 4, aim.y + (card.y - aim.y) * k / 4);
        await sleep(600);
        const now = await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.getView().legends.hover.file);
        assert.equal(now, hovered, `reaching for the card (${k}/4) keeps it on its building`);
    }
    await shot(page, 'legend-approach-02-pointer-on-card');
    // Pin it, then walk up to the building at eye height.
    await page.mouse.move(5, 5);
    const roof = await page.evaluate((index) => {
        const t = window.CodeXRAgentFlowRuntime.__testing;
        const view = t.getView();
        view.lastHoverPoll = Number.MAX_SAFE_INTEGER;
        t.showTooltip(view, -1, -1);
        t.togglePin(view, index, -1);
        const top = view.city.getBuildingTop(index);
        const world = view.rootEl.object3D.localToWorld(new window.AFRAME.THREE.Vector3(top.x, top.y, top.z));
        return { x: world.x, y: world.y, z: world.z };
    }, hovered);
    await sleep(600);
    // The camera glides from 6 m to 1.2 m in front of the roof; the card is sampled every frame.
    const glide = await page.evaluate((r) => new Promise((resolve) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const T = window.AFRAME.THREE;
        const samples = [];
        let frame = 0;
        const frames = 90;
        const step = () => {
            const d = 6 - (6 - 1.2) * frame / frames;
            window.CodeXRAgentFlowHarness.lookAt({ x: r.x + 0.15, y: 1.6, z: r.z + d }, { x: r.x, y: r.y + 0.25, z: r.z });
            const at = view.legends.pinned.wrap.object3D.getWorldPosition(new T.Vector3());
            samples.push([at.x, at.y, at.z]);
            frame += 1;
            if (frame <= frames) { window.requestAnimationFrame(step); } else { resolve(samples); }
        };
        window.requestAnimationFrame(step);
    }), roof);
    const first = glide[0];
    const drift = Math.max(...glide.map((p) => Math.hypot(p[0] - first[0], p[1] - first[1], p[2] - first[2])));
    let jump = 0;
    for (let i = 1; i < glide.length; i += 1) { jump = Math.max(jump, Math.hypot(glide[i][0] - glide[i - 1][0], glide[i][1] - glide[i - 1][1], glide[i][2] - glide[i - 1][2])); }
    assert.ok(drift < 0.01 && jump < 0.005, `the pinned card stays put while the camera moves (drift ${drift.toFixed(4)} m, largest frame step ${jump.toFixed(4)} m)`);
    assert.ok(first[1] > roof.y && first[1] < roof.y + 0.3, `anchored on its roof (${first[1].toFixed(3)} vs roof ${roof.y.toFixed(3)})`);
    // Walking round it: the card used to slide across the line of sight to
    // clear the step label, jumping most of a metre in one frame.
    const orbit = await page.evaluate((r) => new Promise((resolve) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const T = window.AFRAME.THREE;
        const samples = [];
        let frame = 0;
        const step = () => {
            const angle = -1.2 + 2.4 * frame / 120;
            window.CodeXRAgentFlowHarness.lookAt({ x: r.x + 3.5 * Math.sin(angle), y: 1.9, z: r.z + 3.5 * Math.cos(angle) }, { x: r.x, y: r.y + 0.25, z: r.z });
            const at = view.legends.pinned.wrap.object3D.getWorldPosition(new T.Vector3());
            samples.push([at.x, at.y, at.z]);
            frame += 1;
            if (frame <= 120) { window.requestAnimationFrame(step); } else { resolve(samples); }
        };
        window.requestAnimationFrame(step);
    }), roof);
    const orbitDrift = Math.max(...orbit.map((p) => Math.hypot(p[0] - orbit[0][0], p[1] - orbit[0][1], p[2] - orbit[0][2])));
    assert.ok(orbitDrift < 0.01, `walking round the building leaves the card where it is (moved ${orbitDrift.toFixed(4)} m)`);
    // At a few distances: on screen it grows as the camera comes closer.
    const sizes = [];
    for (const distance of [6, 4, 2.5, 1.5]) {
        await page.evaluate(([r, d]) => window.CodeXRAgentFlowHarness.lookAt({ x: r.x + 0.15, y: 1.6, z: r.z + d }, { x: r.x, y: r.y + 0.25, z: r.z }), [roof, distance]);
        await sleep(900);
        const size = await page.evaluate(() => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            const T = window.AFRAME.THREE;
            const camera = document.querySelector('a-scene').camera;
            const legend = view.legends.pinned;
            const bottom = legend.wrap.object3D.getWorldPosition(new T.Vector3());
            const top = bottom.clone();
            top.y += legend.height;
            const eye = camera.getWorldPosition(new T.Vector3());
            const px = (v) => (1 - v.clone().project(camera).y) / 2 * window.innerHeight;
            return { px: px(bottom) - px(top), metres: +bottom.distanceTo(eye).toFixed(2) };
        });
        sizes.push({ distance, ...size });
        await shot(page, `legend-approach-03-pinned-${String(distance).replace('.', '_')}m`);
    }
    console.log(`[agent-flow-harness] legend approach: ${JSON.stringify(sizes)}`);
    for (let i = 1; i < sizes.length; i += 1) {
        assert.ok(sizes[i].px > sizes[i - 1].px, `bigger on screen at ${sizes[i].distance} m (${sizes[i].px.toFixed(0)} px) than at ${sizes[i - 1].distance} m (${sizes[i - 1].px.toFixed(0)} px)`);
        assert.ok(sizes[i].metres < sizes[i - 1].metres, 'and nearer the eye');
    }
    assert.deepEqual(errors, [], 'no page errors');
    await page.close();
}

/**
 * Building legends behind taller neighbours (#1140 follow-up, Adrian's test
 * of 2026-12-21): on its roof, a card had the tall buildings between the
 * viewer and it cut through its lower half and its "Open in editor" button.
 * The camera stands so a taller neighbour is between it and a pinned card
 * (a ray from the eye meets the neighbour before the card); the card must
 * still show whole (rendered with and without it, every sample inside it
 * changes), be drawn over the city (no depth test, after it), stay anchored,
 * and its button must take a real click (the host bridge opens the file;
 * the neighbour gets neither the hover nor the pin).
 * Screenshots at deviceScaleFactor 1: neighbours-*.
 */
async function runLegendNeighboursScenario(browser, port) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    await page.evaluate(() => {
        window.CodeXRAgentFlowHarness.hideControls();
        // The Code-XR IDE's bridge: "Open in editor" shows, and a press is recorded.
        window.__opened = [];
        window.CodeXRHostBridge = { openInEditor: (request) => window.__opened.push(request) };
        window.CodeXRAgentFlowHarness.openSample();
    });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    await waitFor(page, () => !window.CodeXRAgentFlowRuntime.getState().moving, undefined, 60000);
    // See-through off: it ghosts only what hides the building itself, and a
    // card is several buildings wide, so the neighbours beside that sight
    // line stay solid in front of it; the classic city has no see-through at
    // all. Off, every neighbour in the way is solid: the worst case.
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.setToggle('seeThrough', false));
    await sleep(800);
    // A short building with a much taller neighbour, and the eye placed beyond
    // the neighbour at the height of the card: the neighbour stands in front.
    // The card's height in the world (about the same for every building): one pinned first.
    await page.evaluate(() => {
        const t = window.CodeXRAgentFlowRuntime.__testing;
        const view = t.getView();
        view.lastHoverPoll = Number.MAX_SAFE_INTEGER;
        t.showTooltip(view, -1, -1);
        t.togglePin(view, view.files.findIndex((file, index) => !file.deleted && view.city.getHeight(index) >= 0.02), -1);
    });
    await sleep(600);
    const setup = await page.evaluate(() => {
        const t = window.CodeXRAgentFlowRuntime.__testing;
        const view = t.getView();
        const T = window.AFRAME.THREE;
        const world = (p) => view.rootEl.object3D.localToWorld(new T.Vector3(p.x, p.y, p.z));
        const tops = view.files.map((file, index) => (file.deleted || view.city.getHeight(index) < 0.02 ? null : world(view.city.getBuildingTop(index))));
        const first = view.pin.file;
        const panel = view.legends.pinned.building.background.getObject3D('mesh');
        panel.updateWorldMatrix(true, false);
        const size = new T.Box3().setFromObject(panel).getSize(new T.Vector3());
        t.togglePin(view, first, -1);
        let best = null;
        tops.forEach((low, i) => {
            tops.forEach((high, j) => {
                if (!low || !high || i === j) { return; }
                const rise = high.y - low.y;
                const apart = Math.hypot(high.x - low.x, high.z - low.z);
                // Tall enough to hide most of the card, near enough to stand in front of it.
                if (rise < 0.7 * size.y || apart < 0.15 || apart > 2.5) { return; }
                const score = apart - 2 * Math.min(rise, size.y);
                if (!best || score < best.score) { best = { score, low: i, high: j }; }
            });
        });
        if (!best) { return { size: size.y }; }
        t.togglePin(view, best.low, -1);
        return { low: best.low, high: best.high, roof: tops[best.low], tall: tops[best.high], path: view.files[best.low].path, size: size.y };
    });
    assert.ok(setup.low >= 0, `the sample city has a short building with a much taller neighbour (card ${setup.size} m tall)`);
    await sleep(600);
    const panelBox = await page.evaluate(() => {
        const T = window.AFRAME.THREE;
        const panel = window.CodeXRAgentFlowRuntime.__testing.getView().legends.pinned.building.background.getObject3D('mesh');
        panel.updateWorldMatrix(true, false);
        const box = new T.Box3().setFromObject(panel);
        const c = box.getCenter(new T.Vector3());
        return { x: c.x, y: c.y, z: c.z, bottom: box.min.y, top: box.max.y };
    });
    const centre = { x: panelBox.x, y: panelBox.y, z: panelBox.z };
    const away = { x: setup.tall.x - setup.roof.x, z: setup.tall.z - setup.roof.z };
    const length = Math.hypot(away.x, away.z);
    // Beyond the neighbour, low enough that the sight line over its roof
    // meets the card at 55% of its height: the lower half (the button
    // included) is behind the neighbour.
    const behind = 1.4;
    const toTall = behind;
    const toCard = behind + length;
    const graze = panelBox.bottom + 0.55 * (panelBox.top - panelBox.bottom);
    const eyeY = (setup.tall.y * toCard - graze * toTall) / (toCard - toTall);
    const eye = { x: setup.tall.x + away.x / length * behind, y: Math.max(setup.roof.y, Math.min(eyeY, graze)), z: setup.tall.z + away.z / length * behind };
    await page.evaluate(([e, c]) => window.CodeXRAgentFlowHarness.lookAt(e, c), [eye, centre]);
    await sleep(1500);

    // What the eye sees: the card's samples, the neighbour in front, the render state.
    const measure = () => page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const T = window.AFRAME.THREE;
        const sceneEl = document.querySelector('a-scene');
        const camera = sceneEl.camera;
        const renderer = sceneEl.renderer;
        const legend = view.legends.pinned;
        const card = legend.building;
        const cardMesh = card.background.getObject3D('mesh');
        cardMesh.updateWorldMatrix(true, false);
        const box = new T.Box3().setFromObject(cardMesh);
        const points = [];
        // A 5 x 3 grid inside the card's panel (its plane, in its own frame), then the button.
        for (let gy = 0; gy < 3; gy += 1) {
            for (let gx = 0; gx < 5; gx += 1) {
                const geometry = cardMesh.geometry.parameters;
                const local = new T.Vector3((-0.42 + 0.21 * gx) * geometry.width, (-0.4 + 0.4 * gy) * geometry.height, 0);
                points.push(cardMesh.localToWorld(local));
            }
        }
        const buttonMesh = card.editorButton?.el?.getObject3D('mesh') || null;
        if (buttonMesh) { points.push(buttonMesh.getWorldPosition(new T.Vector3())); }
        const eye = camera.getWorldPosition(new T.Vector3());
        // Rays from the eye: is a building nearer than the card at that point?
        const raycaster = new T.Raycaster();
        const covered = points.map((point) => {
            const direction = point.clone().sub(eye);
            const distance = direction.length();
            raycaster.set(eye, direction.normalize());
            raycaster.far = distance - 0.01;
            return raycaster.intersectObject(view.buildingsEl.object3D, true).length > 0;
        });
        const canvas = renderer.domElement;
        const screen = points.map((point) => {
            const p = point.clone().project(camera);
            return { x: Math.round((p.x + 1) / 2 * canvas.width), y: Math.round((1 - p.y) / 2 * canvas.height) };
        });
        const gl = renderer.getContext();
        const pixel = new Uint8Array(4);
        const read = () => {
            renderer.render(sceneEl.object3D, camera);
            return screen.map((s) => { gl.readPixels(s.x, canvas.height - 1 - s.y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel); return Array.from(pixel.slice(0, 3)); });
        };
        const shown = read();
        legend.wrap.object3D.visible = false;
        const hidden = read();
        legend.wrap.object3D.visible = true;
        const seen = shown.map((rgb, i) => Math.abs(rgb[0] - hidden[i][0]) + Math.abs(rgb[1] - hidden[i][1]) + Math.abs(rgb[2] - hidden[i][2]) > 12);
        let cityOrder = -Infinity;
        view.buildingsEl.object3D.traverse((node) => { if (node.isMesh) { cityOrder = Math.max(cityOrder, node.renderOrder); } });
        const cardMeshes = [];
        legend.wrap.object3D.traverse((node) => { if (node.isMesh && node.material) { cardMeshes.push(node); } });
        const at = legend.wrap.object3D.getWorldPosition(new T.Vector3());
        return {
            covered, seen, buttonScreen: buttonMesh ? screen[screen.length - 1] : null,
            overScene: cardMeshes.every((mesh) => mesh.material.depthTest === false && mesh.renderOrder > cityOrder),
            cardMeshes: cardMeshes.length, cityOrder, cardTop: box.max.y, at: [at.x, at.y, at.z],
        };
    });
    // A sample a building stands in front of and that does not change when the card is hidden: the city covers the card there.
    const coveredUnseen = (m) => m.seen.filter((seen, i) => m.covered[i] && !seen).length;
    const before = await measure();
    await shot(page, 'neighbours-01-pinned-behind-taller');
    console.log(`[agent-flow-harness] neighbours: building ${setup.low} behind ${setup.high}; a building in front of ${before.covered.filter(Boolean).length}/${before.covered.length} samples; card seen ${before.seen.filter(Boolean).length}/${before.seen.length} (hidden by the city ${coveredUnseen(before)}); button seen ${before.seen[before.seen.length - 1]}; over the scene ${before.overScene} (${before.cardMeshes} meshes, city renderOrder ${before.cityOrder})`);
    assert.ok(before.covered.filter(Boolean).length >= 3, 'the scenario really has a taller neighbour between the eye and the card');
    assert.ok(before.covered[before.covered.length - 1], 'and between the eye and its button');
    assert.equal(before.overScene, true, 'every mesh of the card is drawn after the city with no depth test');
    assert.equal(coveredUnseen(before), 0, `no building covers the card (seen ${before.seen.map((x) => (x ? 1 : 0)).join('')})`);
    assert.equal(before.seen.every(Boolean), true, `the whole card shows over the neighbour, its button included (${before.seen.map((x) => (x ? 1 : 0)).join('')})`);

    // Anchored: a sidestep of the eye leaves the card where it is.
    const drift = await page.evaluate(([e, c]) => new Promise((resolve) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const T = window.AFRAME.THREE;
        const samples = [];
        let frame = 0;
        const step = () => {
            const side = 0.3 * Math.sin(frame / 60 * Math.PI * 2);
            window.CodeXRAgentFlowHarness.lookAt({ x: e.x + side, y: e.y + side / 3, z: e.z }, c);
            const at = view.legends.pinned.wrap.object3D.getWorldPosition(new T.Vector3());
            samples.push([at.x, at.y, at.z]);
            frame += 1;
            if (frame <= 60) { window.requestAnimationFrame(step); } else { resolve(samples); }
        };
        window.requestAnimationFrame(step);
    }), [eye, centre]);
    const moved = Math.max(...drift.map((p) => Math.hypot(p[0] - drift[0][0], p[1] - drift[0][1], p[2] - drift[0][2])));
    console.log(`[agent-flow-harness] neighbours: drift while the eye sidesteps ${moved.toFixed(4)} m`);
    assert.ok(moved < 0.001, `the card stays anchored behind the neighbour (moved ${moved.toFixed(4)} m)`);
    await page.evaluate(([e, c]) => window.CodeXRAgentFlowHarness.lookAt(e, c), [eye, centre]);
    await sleep(700);

    // The button takes a real click, through the neighbour standing in front of it.
    const after = await measure();
    assert.ok(after.buttonScreen, 'the pinned card has its Open in editor button');
    await page.mouse.move(after.buttonScreen.x, after.buttonScreen.y);
    await sleep(700);
    const hover = await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.getView().legends.hover?.file ?? -1);
    assert.notEqual(hover, setup.high, 'the pointer on the button does not hover the neighbour in front of it');
    await shot(page, 'neighbours-02-pointer-on-button');
    await page.mouse.click(after.buttonScreen.x, after.buttonScreen.y);
    await sleep(400);
    const clicked = await page.evaluate(() => ({ opened: window.__opened.slice(), pin: window.CodeXRAgentFlowRuntime.__testing.getView().pin }));
    console.log(`[agent-flow-harness] neighbours: button click opened ${JSON.stringify(clicked.opened)}; pin ${JSON.stringify(clicked.pin)}`);
    assert.deepEqual(clicked.opened, [{ path: setup.path }], 'the click on the button opens the card\'s file');
    assert.equal(clicked.pin?.file, setup.low, 'and pins nothing else: the neighbour in front does not take the click');
    // Whole card, from further back too (the overview of the street).
    await page.evaluate(([e, c]) => window.CodeXRAgentFlowHarness.lookAt({ x: e.x + (e.x - c.x) * 0.8, y: e.y + 0.4, z: e.z + (e.z - c.z) * 0.8 }, c), [eye, centre]);
    await sleep(900);
    const far = await measure();
    await shot(page, 'neighbours-03-further-back');
    // From further back the card is small and its panel nearly the sky's colour: only what a building stands in front of is checked.
    assert.equal(coveredUnseen(far), 0, `from further back no building covers it either (covered ${far.covered.map((x) => (x ? 1 : 0)).join('')}, seen ${far.seen.map((x) => (x ? 1 : 0)).join('')})`);
    assert.deepEqual(errors, [], 'no page errors');
    await page.close();
}

/**
 * Turn summary card (#1127, docs/agent-flow/turn-summary.md): stepping onto
 * the last step of a turn opens its card over the table, a file row flies the
 * camera to its building and pins its legend, the next step closes it, a
 * timeline label reopens it, and the controller panel carries the compact block.
 */
async function runTurnSummaryScenario(browser, port) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') { errors.push(message.text()); } });
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.openSample(); });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    await page.evaluate(() => {
        const r = window.CodeXRAgentFlowRuntime;
        r.pause();
        r.setRealTime(false);
        r.seek(22);
        r.__testing.settleView();
        window.CodeXRAgentFlowHarness.camera('overview');
    });
    await sleep(400);
    const card = () => page.evaluate(() => window.CodeXRAgentFlowRuntime.getState().turnSummary);
    assert.equal(await card(), null, 'a seek opens no card');

    // Next onto the last step of T2: its card opens by itself.
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.stepForward());
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().turnSummary?.visible === true);
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.settleView());
    await sleep(900);
    let c = await card();
    assert.equal(c.turn, 1);
    assert.equal(c.how, 'auto');
    assert.equal(c.title, 'Turn 2 summary');
    assert.deepEqual(c.rows.map((row) => row.badge), ['new', 'edit', 'edit']);
    assert.ok(c.lines.some((line) => line.startsWith('Tests: passed')), JSON.stringify(c.lines));
    const placement = await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.labelPlacements().find((entry) => entry.id === 'turn-summary') || null);
    assert.ok(placement, 'the card goes through the shared label placer');
    await shot(page, '60-turn-summary-card');

    // A file row: the camera flies to the building and its legend is pinned.
    const target = c.rows[1].file;
    await page.evaluate(() => {
        const rows = document.querySelectorAll('[data-codexr-role="agent-flow turn summary"] a-plane.codexr-agent-flow-button');
        // rows[0] is the close button; the file rows follow.
        rows[2].dispatchEvent(new CustomEvent('click', { bubbles: false }));
    });
    c = await card();
    assert.equal(c.lastFocus.file, target, 'the second row focuses its own file');
    assert.ok(['flying', 'cut'].includes(c.lastFocus.flight.reason), JSON.stringify(c.lastFocus));
    await waitFor(page, () => !window.CodeXRCommonRuntime.getCameraFlightState().active, undefined, 30000);
    await sleep(700);
    const pinned = await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.getView().pin);
    assert.equal(pinned.file, target, 'its legend is pinned');
    await shot(page, '61-turn-summary-fly-to-file');

    // The next step closes it; the timeline label reopens it, without moving the playhead.
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.camera('overview'); window.CodeXRAgentFlowRuntime.stepForward(); });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().turnSummary === null);
    const step = await page.evaluate(() => window.CodeXRAgentFlowRuntime.getState().stepIndex);
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.toggleTurnSummary(1));
    c = await card();
    assert.equal(c.how, 'manual');
    assert.equal(await page.evaluate(() => window.CodeXRAgentFlowRuntime.getState().stepIndex), step, 'opening a card never seeks');

    // The controller block: the last turn finished at the playhead.
    await page.evaluate(() => { const r = window.CodeXRAgentFlowRuntime; r.__testing.toggleTurnSummary(1); r.seek(32); window.CodeXRAgentFlowHarness.camera('panel'); });
    await sleep(900);
    await shot(page, '62-turn-summary-panel-block');
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.camera('overview'); window.CodeXRAgentFlowRuntime.showTurnSummary(3); });
    await sleep(900);
    c = await card();
    assert.deepEqual(c.rows.map((row) => row.badge), ['move', 'edit', 'del']);
    await shot(page, '63-turn-summary-tidy-turn');
    assert.deepEqual(errors, [], 'no page errors');
    await page.close();
}

/** The Duration (ms) a WebM's Segment Info declares, or null: the 0x4489 float in its first bytes. */
function webmDurationMs(bytes) {
    const head = bytes.subarray(0, Math.min(bytes.length, 4096));
    let scale = 1e6;
    for (let i = 0; i + 4 < head.length; i += 1) {
        if (head[i] === 0x2a && head[i + 1] === 0xd7 && head[i + 2] === 0xb1) {
            const size = head[i + 3] & 0x7f;
            let value = 0;
            for (let k = 0; k < size; k += 1) { value = value * 256 + head[i + 4 + k]; }
            if (value > 0) { scale = value; }
            break;
        }
    }
    for (let i = 0; i + 11 <= head.length; i += 1) {
        if (head[i] === 0x44 && head[i + 1] === 0x89 && head[i + 2] === 0x88) {
            return Buffer.from(head.subarray(i + 3, i + 11)).readDoubleBE(0) * scale / 1e6;
        }
    }
    return null;
}

/**
 * Record and share (#1128, docs/agent-flow/record-and-share.md), driven as a
 * person would: the Share group's states, a real MediaRecorder video (twice,
 * stopped early, stopped in the lead-in), replay files exported with and
 * without privacy and opened back, a bad file, a session picked over a
 * replay, Export metrics from the menu, the keyboard, and a narrow window
 * with the Director's HUD.
 */
/** True when the Share group's box and the Director HUD's overlap. */
function shareMeetsHud(page) {
    return page.evaluate(() => {
        const a = document.querySelector('[data-testid="agent-flow-share"]').getBoundingClientRect();
        const b = document.querySelector('[data-testid="agent-flow-director-hud"]').getBoundingClientRect();
        return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    });
}

async function runShareScenario(browser, port) {
    const shareDir = path.join(outputRoot, 'share');
    fs.mkdirSync(shareDir, { recursive: true });
    const sample = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
    const open = async (viewport) => {
        const page = await browser.newPage({ viewport, acceptDownloads: true });
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('console', (message) => { if (message.type() === 'error') { errors.push(message.text()); } });
        await routeFonts(page);
        await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
        await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
        await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.openSample(); });
        await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
        await page.evaluate(() => { const r = window.CodeXRAgentFlowRuntime; r.setRealTime(false); r.setSpeed(8); });
        await sleep(600);
        return { page, errors };
    };
    const share = (page) => page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.share.snapshot());
    const download = async (page, action) => {
        const pending = page.waitForEvent('download', { timeout: 180000 });
        pending.catch(() => {});
        await action();
        const file = await pending;
        const target = path.join(shareDir, file.suggestedFilename());
        await file.saveAs(target);
        return { name: file.suggestedFilename(), bytes: fs.readFileSync(target) };
    };
    const { page, errors } = await open({ width: 1280, height: 720 });

    // Idle: one primary action and the Share menu; the menu by keyboard.
    let s = await share(page);
    assert.equal(s.visible, true);
    assert.equal(s.buttons.record, 'Record video');
    assert.equal(s.buttons.menu, true);
    assert.equal(await page.locator('[data-testid="agent-flow-share-menu"]').isVisible(), false, 'the options are folded away');
    await page.focus('[data-testid="agent-flow-share-menu-button"]');
    await page.keyboard.press('Enter');
    assert.equal((await share(page)).menuOpen, true);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.option), 'fromStart', 'focus goes into the menu');
    assert.equal(await page.getAttribute('[data-testid="agent-flow-share-menu-button"]', 'aria-expanded'), 'true');
    await shot(page, '70-share-menu');
    await page.keyboard.press('Escape');
    assert.equal((await share(page)).menuOpen, false, 'Escape closes the menu');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.testid), 'agent-flow-share-menu-button', 'and focus returns to its button');

    // 1. A whole replay, from the start with the Director: it stops by itself and saves a WebM with a duration.
    let video = await download(page, async () => {
        await page.click('[data-testid="agent-flow-record"]');
        await sleep(1500);
        s = await share(page);
        assert.equal(s.buttons.record, 'Stop');
        assert.match(s.buttons.rec, /^REC \d:\d\d$/);
        assert.equal(s.buttons.menu, false, 'no menu while recording');
        assert.equal(await page.evaluate(() => window.CodeXRAgentFlowRuntime.getState().director.enabled), true, 'the Director films it');
        assert.equal(await shareMeetsHud(page), false, 'the Share group never covers the Director HUD');
        await shot(page, '71-share-recording');
    });
    assert.match(video.name, /^agent-flow-vscode-extension-\d{4}-\d{2}-\d{2}\.webm$/);
    assert.deepEqual([...video.bytes.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3], 'a WebM (EBML) file');
    assert.ok(video.bytes.length > 20000, `a real video: ${video.bytes.length} bytes`);
    let duration = webmDurationMs(video.bytes);
    assert.ok(duration > 3000, `its duration is written in: ${duration} ms`);
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.__testing.share.snapshot().notice?.kind === 'success');
    s = await share(page);
    assert.equal(s.recording.reason, 'end', 'it stopped at the end of the replay');
    assert.ok(s.notice.text.includes(video.name), s.notice.text);
    assert.equal(s.buttons.record, 'Record video');
    assert.equal(await page.evaluate(() => window.CodeXRAgentFlowRuntime.getState().director.enabled), false, 'the camera is handed back');
    await shot(page, '72-share-saved');

    // 2. Again right away, from here without the Director, stopped early with the button.
    await page.evaluate(() => { const o = window.CodeXRAgentFlowRuntime.__testing.share.options; o.fromStart = false; o.director = false; });
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.seek(3));
    video = await download(page, async () => {
        await page.click('[data-testid="agent-flow-record"]');
        await page.evaluate(() => window.CodeXRAgentFlowRuntime.togglePlay());
        await sleep(2500);
        await page.click('[data-testid="agent-flow-record"]');
    });
    duration = webmDurationMs(video.bytes);
    assert.ok(duration > 1500 && duration < 8000, `a short video: ${duration} ms`);
    s = await share(page);
    assert.equal(s.recording.reason, 'user');
    assert.equal(await page.evaluate(() => window.CodeXRAgentFlowRuntime.getState().director.enabled), false, 'the Director stays off');

    // 3. Stopped in the lead-in, before the replay starts: still a playable file.
    await page.evaluate(() => { const o = window.CodeXRAgentFlowRuntime.__testing.share.options; o.fromStart = true; o.director = true; });
    // (In the page: SwiftShader makes a click take longer than the 1.2 s lead-in.)
    video = await download(page, () => page.evaluate(() => new Promise((resolve) => {
        const api = window.CodeXRAgentFlowRuntime.__testing.share;
        api.startRecording();
        setTimeout(() => { api.stopRecording('user'); resolve(); }, 800);
    })));
    assert.deepEqual([...video.bytes.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3]);
    assert.equal(await page.evaluate(() => window.CodeXRAgentFlowRuntime.getState().playing), false, 'the lead-in never starts the replay');
    assert.equal(await page.evaluate(() => window.CodeXRAgentFlowRuntime.getState().director.enabled), false);

    // 4. Another session taking the table ends the recording.
    await page.evaluate(() => { const o = window.CodeXRAgentFlowRuntime.__testing.share.options; o.fromStart = false; o.director = false; });
    video = await download(page, async () => {
        await page.click('[data-testid="agent-flow-record"]');
        await sleep(1200);
        await page.evaluate(() => window.CodeXRAgentFlowRuntime.openSource('codex-1'));
    });
    assert.equal((await share(page)).recording.reason, 'session');

    // 5. Export replay, privacy on and off; reopen it here: same steps and turns, no prompts.
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0 && !window.CodeXRAgentFlowRuntime.__testing.share.snapshot().saving);
    await page.click('[data-testid="agent-flow-share-menu-button"]');
    const redacted = await download(page, () => page.click('[data-testid="agent-flow-export-replay"]'));
    assert.match(redacted.name, /\.codexr-replay\.json$/);
    const replay = JSON.parse(redacted.bytes.toString('utf8'));
    assert.equal(replay.kind, 'codexr-agent-flow-replay');
    assert.equal(replay.privacy.redacted, true);
    assert.equal(replay.dataset.steps.length, sample.steps.length);
    assert.equal(replay.dataset.turns.length, sample.turns.length);
    assert.ok(replay.dataset.turns.every((turn) => turn.prompt === ''), 'no prompts');
    assert.ok(sample.turns.some((turn) => turn.prompt), 'the sample has prompts to remove');
    await page.click('[data-testid="agent-flow-share-menu-button"]');
    await page.click('[data-testid="agent-flow-share-menu"] [data-option="privacy"]');
    const open1 = await download(page, () => page.click('[data-testid="agent-flow-export-replay"]'));
    const withPrompts = JSON.parse(open1.bytes.toString('utf8'));
    assert.equal(withPrompts.privacy.redacted, false);
    assert.deepEqual(withPrompts.dataset.turns.map((turn) => turn.prompt), sample.turns.map((turn) => turn.prompt));
    const redactedFile = path.join(shareDir, 'reopen.codexr-replay.json');
    fs.writeFileSync(redactedFile, redacted.bytes);
    await page.setInputFiles('[data-testid="agent-flow-replay-file"]', redactedFile);
    await waitFor(page, () => !!window.CodeXRAgentFlowRuntime.__testing.share.snapshot().localReplay);
    await sleep(400);
    let state = await page.evaluate(() => window.CodeXRAgentFlowRuntime.getState());
    assert.equal(state.steps, sample.steps.length, 'the replay reopens with every step');
    assert.equal(state.turns, sample.turns.length, 'and every turn');
    assert.equal(state.live, false);
    assert.equal(await page.locator('[data-testid="agent-flow-replay-chip"]').isVisible(), true);
    assert.match((await share(page)).notice.text, /33 steps, 4 turns/);
    await shot(page, '73-share-replay-open');

    // 6. A bad file: refused, said on the status line, the replay stays.
    const badFile = path.join(shareDir, 'not-a-replay.json');
    fs.writeFileSync(badFile, '{"kind":"something-else"}');
    await page.setInputFiles('[data-testid="agent-flow-replay-file"]', badFile);
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.__testing.share.snapshot().notice?.kind === 'error');
    s = await share(page);
    assert.match(s.notice.text, /not a Code-XR Agent Flow replay/);
    assert.equal(s.localReplay.name, 'reopen.codexr-replay.json', 'the open replay stays');
    assert.equal(await page.getAttribute('[data-testid="agent-flow-share-status"]', 'role'), 'status');
    await shot(page, '74-share-bad-file');
    await page.click('[data-testid="agent-flow-share-dismiss"]');
    assert.equal((await share(page)).notice, null);

    // 7. Picking a session leaves the replay.
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.openSource('sample'));
    await waitFor(page, () => !window.CodeXRAgentFlowRuntime.__testing.share.snapshot().localReplay && window.CodeXRAgentFlowRuntime.getState().sessionId === 'sample');
    assert.equal(await page.locator('[data-testid="agent-flow-replay-chip"]').isVisible(), false);

    // 8. Export metrics from the Share menu: the controller's request, the same status line.
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    await page.click('[data-testid="agent-flow-share-menu-button"]');
    const zip = await download(page, () => page.click('[data-testid="agent-flow-share-export-metrics"]'));
    assert.equal(zip.name, 'agent-flow-metrics-sample.zip');
    await waitFor(page, () => /Exported agent-flow-metrics-sample\.zip/.test(window.CodeXRAgentFlowRuntime.__testing.share.snapshot().notice?.text || ''));
    assert.deepEqual(errors, [], 'no page errors');
    await page.close();

    // 9. A narrow window with the Director on: the group moves under its HUD, nothing overlaps or overflows.
    const narrow = await open({ width: 420, height: 760 });
    await narrow.page.keyboard.press('c');
    await sleep(600);
    await narrow.page.click('[data-testid="agent-flow-share-menu-button"]');
    await sleep(200);
    const boxes = await narrow.page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
        return { hud: rect('[data-testid="agent-flow-director-controls"]'), share: rect('[data-testid="agent-flow-share"]'),
            overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
    });
    assert.ok(boxes.share.top >= boxes.hud.bottom, `the Share group is under the HUD: ${JSON.stringify(boxes)}`);
    assert.equal(await shareMeetsHud(narrow.page), false);
    assert.ok(boxes.share.right <= 420 && boxes.share.left >= 0, 'inside the window');
    assert.equal(boxes.overflow, false, 'no horizontal scroll');
    await shot(narrow.page, '75-share-narrow-director');
    assert.deepEqual(narrow.errors, [], 'no page errors (narrow)');
    await narrow.page.close();
}

/** #1141: the chat's agent points at a file (docs/agent-flow/pointing.md). */
/** #1545: the ground answers to a real mouse, a click keeps its card, and a building in front of it wins. */
async function runDistrictsScenario(browser, port) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') { errors.push(message.text()); } });
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.openSample(); });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    await page.evaluate(() => {
        window.CodeXRAgentFlowRuntime.pause();
        window.CodeXRAgentFlowRuntime.__testing.settleView();
        window.CodeXRAgentFlowHarness.lookAt({ x: 0.4, y: 2.3, z: -15.6 }, { x: 0.4, y: 0.95, z: -17.7 });
    });
    await sleep(500);
    await shot(page, '80-districts');
    // Where a point of the city falls on the screen: the front strip of a district, or a roof.
    const screenOf = (target) => page.evaluate((wanted) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const mesh = view.city.state.plates;
        const plate = view.city.state.ground.find((entry) => entry.station === wanted.station);
        const point = plate
            ? new window.THREE.Vector3(plate.x + plate.w * 0.2, plate.y1, plate.z + plate.d / 2 - 0.02)
            : new window.THREE.Vector3(view.files[wanted.file].x, view.city.state.baseY[wanted.file] + view.heights[wanted.file], view.files[wanted.file].z);
        mesh.updateWorldMatrix(true, false);
        const camera = document.querySelector('a-scene').camera;
        point.applyMatrix4(mesh.matrixWorld).project(camera);
        const box = document.querySelector('canvas.a-canvas').getBoundingClientRect();
        return { x: box.left + (point.x + 1) / 2 * box.width, y: box.top + (1 - point.y) / 2 * box.height };
    }, target);
    const state = () => page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const lit = (role) => !!view.districtGlows?.[role]?.visible;
        return { pin: view.pin?.station || null, hover: view.hoverStation || null, hoverFile: view.hoverFile, lit: { hover: lit('hover'), pinned: lit('pinned') } };
    });
    const until = async (check, what) => {
        for (let i = 0; i < 60; i += 1) { if (check(await state())) { return; } await sleep(100); }
        assert.fail(`${what}: ${JSON.stringify(await state())}`);
    };
    const station = 'district:templates/components/codexr';
    const ground = await screenOf({ station });
    await page.mouse.move(ground.x - 4, ground.y);
    await page.mouse.move(ground.x, ground.y);
    await until((s) => s.hover === station && s.lit.hover, 'resting on the ground shows its district');
    await shot(page, '81-district-hover');

    await page.mouse.click(ground.x, ground.y);
    await until((s) => s.pin === station && s.lit.pinned, 'a click keeps it');
    await page.mouse.move(640, 30);
    await until((s) => s.hover === null && !s.lit.hover, 'the pointer leaves');
    assert.equal((await state()).pin, station, 'the card stays when the pointer leaves');
    await shot(page, '82-district-pinned');

    // Looking round starts and ends on the ground: that is no click on it.
    const other = await screenOf({ station: 'district:templates/components' });
    await page.mouse.move(other.x, other.y);
    await until((s) => s.hover === 'district:templates/components', 'another district under the pointer');
    await page.mouse.down();
    await page.mouse.move(other.x + 40, other.y, { steps: 4 });
    await page.mouse.move(other.x, other.y, { steps: 4 });
    await page.mouse.up();
    await sleep(400);
    assert.equal((await state()).pin, station, 'a drag pins nothing');

    await page.mouse.move(ground.x, ground.y);
    await sleep(600);
    await page.mouse.click(ground.x, ground.y);
    await until((s) => s.pin === null && !s.lit.pinned, 'a second click lets it go');

    // A building stands on the ground and wins over it.
    const file = await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.getView().files.findIndex((entry) => entry.path.endsWith('common/codexrCommonRuntime.js') || entry.path.startsWith('templates/components/common/')));
    const roof = await screenOf({ file });
    await page.mouse.move(roof.x, roof.y);
    await until((s) => s.hoverFile >= 0 && s.hover === null, 'a building in front of the ground');
    // A folder this city does not have, pinned by the room, is no pin.
    assert.equal(await page.evaluate(() => { const t = window.CodeXRAgentFlowRuntime.__testing; return t.togglePin(t.getView(), -1, -1, 'district:not/there'); }), null);

    assert.deepEqual(errors.filter((line) => !/favicon|404/.test(line)), []);
    await page.close();
    console.log('[agent-flow-harness] districts: passed');
}

async function runPointingScenario(browser, port) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') { errors.push(message.text()); } });
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    // Asked while the session still loads: it points once the city stands.
    const early = await page.evaluate(() => {
        window.CodeXRAgentFlowHarness.hideControls();
        window.CodeXRAgentFlowHarness.camera('overview');
        return window.CodeXRAgentFlowRuntime.pointAt({ path: 'not/there.ts', by: 'Claude' });
    });
    assert.equal(early.reason, 'pending');
    await page.evaluate(() => { window.CodeXRAgentFlowRuntime.clearPointer(); window.CodeXRAgentFlowHarness.openSample(); });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    await page.evaluate(() => { window.CodeXRAgentFlowRuntime.pause(); window.CodeXRAgentFlowRuntime.__testing.settleView(); });
    const target = await page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const index = view.files.findIndex((file, i) => (file.floors || []).filter((floor) => !(floor.diedStep >= 0)).length > 1 && view.heights[i] > 0.05);
        const other = view.files.findIndex((file, i) => i !== index && view.heights[i] > 0.05);
        return { index, path: view.files[index].path, floor: view.files[index].floors.findIndex((floor) => !(floor.diedStep >= 0)), name: view.files[index].floors.find((floor) => !(floor.diedStep >= 0)).name, other: view.files[other].path };
    });
    await shot(page, '70-pointing-before');
    const state = () => page.evaluate(() => {
        const s = window.CodeXRAgentFlowRuntime.getState();
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        return { pointer: s.pointer, status: s.status, pin: view.pin && { file: view.pin.file, floor: view.pin.floor }, director: s.director.enabled, badge: s.director.badge, flight: window.CodeXRCommonRuntime.getCameraFlightState() };
    });
    const point = (request) => page.evaluate((value) => window.CodeXRAgentFlowRuntime.pointAt(value), request);
    const cameraPose = () => page.evaluate(() => {
        const camera = document.querySelector('a-scene').camera;
        camera.updateMatrixWorld(true);
        return camera.matrixWorld.elements.map((n) => Math.round(n * 1000) / 1000);
    });
    const before = await cameraPose();

    let answer = await point({ path: target.path, functionName: target.name, by: 'Claude' });
    assert.equal(answer.shown, true);
    await sleep(500);
    let s = await state();
    assert.deepEqual(s.pin, { file: target.index, floor: target.floor }, 'the legend of the function\'s floor is pinned');
    assert.equal(s.pointer.lit, true, 'the beacon is lit');
    assert.match(s.status, /^Claude points at /);
    assert.equal(s.flight.flights || 0, 0, 'no camera flight');
    assert.deepEqual(await cameraPose(), before, 'the viewer keeps their camera');
    await shot(page, '71-pointing-function');

    // Another file: one beacon, the new one.
    answer = await point({ path: target.other, by: 'Claude' });
    assert.equal(answer.shown, true);
    await sleep(400);
    await shot(page, '72-pointing-file');
    assert.equal(await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.getView().group.children.filter((child) => child.name === 'agentFlowPointer').length), 1);

    assert.deepEqual(await cameraPose(), before, 'nor for another file');
    await point({ path: target.path, by: 'Claude' });

    // A live refresh of the same session keeps it; a new prompt ends it.
    await page.evaluate(() => {
        const runtime = window.CodeXRAgentFlowRuntime;
        runtime.applyDataset(JSON.parse(JSON.stringify(runtime.__testing.state.rawDataset || runtime.__testing.state.dataset)));
        runtime.__testing.settleView();
    });
    s = await state();
    assert.equal(s.pointer?.lit, true, 'a refresh keeps the mark');
    assert.equal(s.pin.file, target.index);
    await page.evaluate(() => {
        const t = window.CodeXRAgentFlowRuntime.__testing;
        // The turn it points from can reach the page late: that is no new prompt.
        t.state.dataset.turns.push({ ...t.state.dataset.turns.at(-1), index: t.state.dataset.turns.length, startedAt: t.state.pointer.epoch - 9000 });
        t.settleView(20);
        window.__pointerAfterLateTurn = !!t.state.pointer;
        t.state.dataset.turns.at(-1).startedAt = t.state.pointer.epoch + 9000;
        t.settleView(20);
        t.state.dataset.turns.pop();
    });
    s = await state();
    assert.equal(await page.evaluate(() => window.__pointerAfterLateTurn), true, 'the turn it was asked in arriving late does not');
    assert.equal(s.pointer, null, 'the next prompt ends it');
    assert.equal(s.pin, null, 'and takes its legend');
    assert.equal(s.status, '');

    // Escape; the person's own unpin; a file the city does not have; the editor's mark, which goes by itself.
    await point({ path: target.path, by: 'Claude' });
    await page.keyboard.press('Escape');
    assert.equal((await state()).pointer, null, 'Escape');
    await point({ path: target.path, by: 'Claude' });
    await page.evaluate((index) => { const t = window.CodeXRAgentFlowRuntime.__testing; t.togglePin(t.getView(), index, -1); t.settleView(20); }, target.index);
    assert.equal((await state()).pointer, null, 'a click on the building');
    assert.equal((await point({ path: 'not/there.ts', by: 'Claude' })).reason, 'no-target');
    assert.equal((await state()).pointer, null);
    await point({ path: target.path });
    await page.evaluate(() => { const t = window.CodeXRAgentFlowRuntime.__testing; t.state.pointer.at -= t.POINTER.editorMs; t.settleView(20); });
    assert.equal((await state()).pointer, null, 'the editor\'s mark ends by itself');

    // #1148: only the person's own `/code-xr focus` takes the camera there.
    assert.deepEqual(await cameraPose(), before);
    await point({ path: target.path, moveCamera: true });
    await sleep(2500);
    assert.equal((await state()).flight.flights, 1);
    assert.notDeepEqual(await cameraPose(), before);

    assert.deepEqual(errors.filter((line) => !/favicon|404/.test(line)), []);
    await page.close();
    console.log('[agent-flow-harness] pointing: passed');
}

async function runLiveScenario(browser, port) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.camera('overview'); });
    await runLiveScene(page, shot);
    await runFunctionsKeptScene(page, shot);
    await runReadingCardScene(page);
    await runComingBackScene(page);
    assert.deepEqual(errors, [], 'no page errors');
    await page.close();
    console.log('[agent-flow-harness] live scene section passed');
}

/** The View row and the metro map (#1549, #1550): the city away and back, the pointer, a step played, the way back to a file. */
/** The panel City data (#1573): the buildings go to their new place inside the table, and come back as they were. */
async function runCityDataScenario(browser, port) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') { errors.push(message.text()); } });
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.openSample(); });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    await page.evaluate(() => {
        window.CodeXRAgentFlowRuntime.pause();
        window.CodeXRAgentFlowRuntime.seek(9);
        window.CodeXRAgentFlowHarness.camera('overview');
        window.CodeXRAgentFlowRuntime.__testing.settleView();
    });
    const drawn = () => page.evaluate(() => {
        const v = window.CodeXRAgentFlowRuntime.__testing.getView();
        return {
            rects: v.files.map((file, i) => [file.x, file.z, file.w, file.d, v.baseY[i]]),
            scene: window.CodeXRAgentFlowRuntime.__testing.sceneSnapshot(),
        };
    });
    // Every moment of the change, frame by frame on the view's own clock: how far a building gets from the middle of the table.
    const change = (dimension, variable) => page.evaluate(([name, value]) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const step = runtime.getState().stepIndex;
        runtime.setCityVariable(name, value);
        const v = runtime.__testing.getView();
        const seen = { frames: 0, x: 0, z: 0, top: 0 };
        while (v.cityChange && seen.frames < 200) {
            v.files.forEach((file, i) => {
                seen.x = Math.max(seen.x, Math.abs(file.x) + file.w / 2);
                seen.z = Math.max(seen.z, Math.abs(file.z) + file.d / 2);
                seen.top = Math.max(seen.top, v.heights[i]);
            });
            runtime.__testing.settleView(1);
            seen.frames += 1;
        }
        runtime.__testing.settleView();
        return { ...seen, kept: runtime.getState().stepIndex === step, city: runtime.getState().city };
    }, [dimension, variable]);
    const first = await drawn();
    const halfWidth = Math.max(...first.rects.map((rect) => Math.abs(rect[0]) + rect[2] / 2), 2.35);
    for (const [dimension, variable] of [['color', 'complexity'], ['area', 'complexity'], ['height', 'dependents'], ['area', 'same']]) {
        const seen = await change(dimension, variable);
        assert.ok(seen.frames > 5 && seen.kept && seen.city[dimension] === variable, `${dimension} is ${variable}: ${JSON.stringify(seen)}`);
        assert.ok(seen.x <= halfWidth + 1e-3 && seen.z <= 1.176 && seen.top <= 0.7, `${dimension} ${variable} never leaves the table: ${JSON.stringify(seen)}`);
        await sleep(300);
        await shot(page, `95-city-${dimension}-${variable}`);
    }
    // A step played meanwhile lands on the heights and the colours a jump gives.
    await page.evaluate(() => { const r = window.CodeXRAgentFlowRuntime; r.setCityVariable('height', 'functions'); r.stepForward(); r.__testing.settleView(); });
    const played = (await drawn()).scene;
    await page.evaluate(() => { const r = window.CodeXRAgentFlowRuntime; r.seek(3); r.seek(10); r.__testing.settleView(); });
    const jumped = (await drawn()).scene;
    assert.deepEqual([played.step, played.heights, played.colors, played.floors], [jumped.step, jumped.heights, jumped.colors, jumped.floors]);
    await page.evaluate(() => {
        const r = window.CodeXRAgentFlowRuntime;
        r.seek(9);
        r.setCityVariable('area', 'lines'); r.setCityVariable('height', 'lines'); r.setCityVariable('color', 'activity');
        r.__testing.settleView();
    });
    const back = await drawn();
    assert.deepEqual(back.rects, first.rects, 'the city is where it was');
    assert.deepEqual([back.scene.heights, back.scene.colors, back.scene.lights, back.scene.floors], [first.scene.heights, first.scene.colors, first.scene.lights, first.scene.floors]);
    await page.evaluate(() => {
        window.CodeXRAgentFlowRuntime.toggleCityPanel();
        window.CodeXRAgentFlowHarness.lookAt({ x: 5.6, y: 1.9, z: -14 }, { x: 6.9, y: 1.95, z: -15.6 });
    });
    await sleep(900);
    await shot(page, '96-city-data-panel');
    assert.deepEqual(errors.filter((message) => !/ERR_BLOCKED_BY_CLIENT/.test(message)), []);
    await page.close();
    console.log('[agent-flow-harness] city data: every variable drawn inside the table, and back.');
}

async function runMetroScenario(browser, port) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') { errors.push(message.text()); } });
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.openSample(); });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    const state = () => page.evaluate(() => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const view = runtime.__testing.getView();
        const shown = (object) => { for (let node = object; node; node = node.parent) { if (!node.visible) { return false; } } return true; };
        return {
            view: runtime.getState().sceneView, step: runtime.getState().stepIndex, metro: runtime.__testing.metroSnapshot(view),
            city: shown(view.city.state.buildings), workers: shown(view.group), label: shown(view.label.el.object3D),
            target: view.buildingsEl.classList.contains('babiaxraycasterclass'), pin: view.pin?.file ?? null,
        };
    });
    const until = async (check, what) => {
        for (let i = 0; i < 60; i += 1) { if (check(await state())) { return; } await sleep(100); }
        assert.fail(`${what}: ${JSON.stringify(await state())}`);
    };
    await page.evaluate(() => {
        window.CodeXRAgentFlowRuntime.pause();
        window.CodeXRAgentFlowRuntime.seek(9);
        window.CodeXRAgentFlowRuntime.setSceneView('metro');
        window.CodeXRAgentFlowHarness.lookAt({ x: 0, y: 2.2, z: -14.4 }, { x: 0, y: 2, z: -18 });
    });
    await until((s) => s.metro?.turn === 0 && !s.city && !s.workers && !s.label && !s.target, 'the city makes way for the map');
    assert.equal((await state()).metro.trains.length, 2, 'the main agent and the sub-agent still out');
    await shot(page, '90-metro-branches');

    await page.evaluate(() => window.CodeXRAgentFlowRuntime.seek(22));
    await until((s) => s.metro.turn === 1 && s.metro.at === 'Edit', 'the turn of the playhead is the one in the middle');
    await sleep(300);
    await shot(page, '91-metro-detour');
    // A step played: the train goes along the line, the road behind it lights up.
    const before = await state();
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.stepForward());
    await until((s) => s.metro.at === 'Tests pass' && !s.metro.trains[0].moving && s.metro.trains[0].x > before.metro.trains[0].x, 'the train arrives');
    assert.ok((await state()).metro.drawn.every((line) => line.slices === line.of), 'the whole turn has been travelled');

    const screenOf = (order) => page.evaluate((at) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const stop = view.metro.stops.filter((entry) => entry.band.current)[at];
        const point = new window.THREE.Vector3(stop.x, stop.y, 0);
        view.metro.board.object3D.localToWorld(point).project(document.querySelector('a-scene').camera);
        const box = document.querySelector('canvas.a-canvas').getBoundingClientRect();
        return { x: box.left + (point.x + 1) / 2 * box.width, y: box.top + (1 - point.y) / 2 * box.height };
    }, order);
    const second = await screenOf(1);
    await page.mouse.move(second.x - 3, second.y);
    await page.mouse.move(second.x, second.y);
    await until((s) => s.metro.card === 'Edit', 'pointing at a station shows its card');
    await shot(page, '92-metro-card');
    await page.mouse.click(second.x, second.y);
    await until((s) => s.step === 15, 'a click takes the playhead there');
    await page.mouse.move(640, 5);

    // Somebody points at a file: only the city can show it.
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.pointAt({ path: window.CodeXRAgentFlowRuntime.__testing.getView().files.find((file) => file.path.endsWith('tooltipsAndSelection.js')).path, by: 'Claude' }));
    await until((s) => s.view === 'city' && s.city && s.workers && s.label && s.target && s.pin !== null && !s.metro, 'the city is back, as it was');
    await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('overview'));
    await sleep(500);
    await shot(page, '93-city-again');
    await page.evaluate(() => { window.CodeXRAgentFlowRuntime.setSceneView('metro'); window.CodeXRAgentFlowHarness.camera('panel'); });
    await sleep(700);
    await shot(page, '94-view-row');
    assert.deepEqual(errors, [], 'no errors in the page');
    await page.close();
    console.log('[agent-flow-harness] metro map: OK');
}

/** The wake (#1547): played and sought alike, room for the cards and the planets, gone with the switch and in the metro map. */
async function runWakeScenario(browser, port) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') { errors.push(message.text()); } });
    await routeFonts(page);
    await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?dataset=mcp-dataset.json&bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime?.getState?.().active === true && window.CodeXRAgentFlowRuntime.getState().sources > 0);
    await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.openSample(); });
    await waitFor(page, () => window.CodeXRAgentFlowRuntime.getState().steps > 0);
    /** Runs `act` in the page, lets everything settle and tells what is in the air. */
    const after = (act, arg) => page.evaluate(([body, value]) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const T = runtime.__testing;
        new Function('runtime', 'arg', body)(runtime, value);
        T.settleView();
        const v = T.getView();
        const top = T.ufoAltitude(v) + T.WAKE.turnHeight + T.WAKE.turnGap * T.WAKE.past;
        return {
            wake: T.wakeSnapshot(), snapshot: JSON.stringify(T.sceneSnapshot()), top, now: T.ufoAltitude(v) + T.WAKE.turnHeight,
            groups: v.group.children.filter((child) => child.name.startsWith('agentFlowWake-')).length,
            labels: document.querySelectorAll('[data-codexr-role="agent-flow wake-label"]').length,
            tracked: v.disposables.length, trail: v.trail.mesh.visible,
            step: v.label.anchor?.y, planets: T.mcpSkySnapshot().planets.map((planet) => planet.at[1]),
            ufo: v.workers[0].group.position.toArray(), last: v.timeline.count - 1, turns: v.timeline.turns.length,
        };
    }, [act, arg]);

    const start = await after("runtime.pause(); runtime.setRealTime(false); runtime.seek(20);");
    assert.ok(start.wake?.length > 0, 'there from the start');
    const blast = await after("runtime.setToggle('blast', true);");
    assert.equal(blast.wake, null, 'the blast radius needs the air for itself');
    const back20 = await after("runtime.setToggle('blast', false);");
    assert.deepEqual(back20.wake, start.wake, 'and gives it back');
    const off = await after("runtime.setToggle('wake', false);");
    assert.equal(off.wake, null, 'gone when somebody switches it off');
    const on = await after("runtime.setToggle('wake', true);");
    assert.ok(on.wake.length > 0 && on.groups === on.wake.length && on.labels === on.wake.length, 'the turns are in the air, each with its name');
    assert.equal(on.trail, false, 'the wake takes the place of the comet tail');
    assert.ok(on.step > on.now, `the step label is above the turn being played: ${JSON.stringify([on.now, on.step])}`);
    assert.ok(Math.min(...on.planets) > on.top && Math.min(...on.planets) - on.step > 0.3, `the planets are above it all, and clear of the step label (#611): ${JSON.stringify([on.top, on.step, on.planets])}`);
    // It bobs a little where it hovers.
    assert.ok(Math.abs(on.ufo[1] - off.ufo[1]) < 0.02, 'the UFO keeps its lane');

    // Every turn change, played one step at a time, leaves what a seek to the same step shows.
    let most = 0;
    await after('runtime.seek(18);');
    for (let index = 19; index <= on.last; index += 1) {
        const played = await after('runtime.stepForward();');
        const sought = await after('runtime.seek(arg);', index);
        assert.deepEqual(played.wake, sought.wake, `step ${index}: played and sought alike`);
        assert.ok(sought.wake.length <= 3 && sought.groups === sought.wake.length, 'three turns at most');
        const heights = sought.wake.map((layer) => layer.y);
        assert.deepEqual(heights, [...heights].sort((a, b) => b - a), 'the older, the higher');
        most = Math.max(most, sought.wake.length);
    }
    assert.equal(most, Math.min(3, on.turns), 'two past turns stay in sight');

    // Half way of a flight, on the page's own clock: the line ends at the UFO.
    await after('runtime.seek(18);');
    const gap = await page.evaluate(() => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const T = runtime.__testing;
        const v = T.getView();
        const next = v.timeline.steps.findIndex((step, i) => i > 18 && step.actor === 0 && step.target.type === 'file' && v.timeline.steps[i - 1].turn === step.turn
            && v.timeline.steps[step.actorPrev]?.target.type === 'file' && v.timeline.steps[step.actorPrev].target.primary !== step.target.primary && step.actorPrev === i - 1);
        runtime.seek(next - 1);
        T.settleView();
        runtime.stepForward();
        let best = null;
        for (let frame = 0; frame < 60 && v.wake.hop; frame += 1) {
            document.querySelector('#codexrAgentFlowRoot').components['codexr-agent-flow'].tick((v.clockAt || 0) - (v.clockOffset || 0) + 16, 16);
            const layer = v.wake.layers.find((entry) => entry.order === Math.round(v.wake.turn));
            const { mesh } = layer.lines;
            const end = mesh.geometry.drawRange.count;
            if (!v.workers[0].hop || v.workers[0].hop.eased < 0.4 || v.workers[0].hop.eased > 0.6) { continue; }
            const at = mesh.geometry.index.array[end - 1];
            const p = mesh.geometry.attributes.position;
            const ufo = v.workers[0].group.position;
            const { from, to } = v.workers[0].hop;
            // The tube ends at the last whole piece of the flight: an eighth of it at most.
            const piece = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) / T.WAKE.samples;
            best = Math.max(best ?? 0, Math.hypot(p.getX(at) - ufo.x, p.getY(at) + layer.group.position.y - ufo.y, p.getZ(at) - ufo.z) - 2 * piece);
        }
        return best;
    });
    assert.ok(gap !== null && gap < 0.05, `the line follows the UFO (${gap} m behind)`);

    await after('runtime.seek(arg);', on.last);
    await page.evaluate(() => window.CodeXRAgentFlowHarness.camera('overview'));
    await sleep(300);
    await shot(page, '95-wake');
    const metro = await after("runtime.setSceneView('metro');");
    assert.equal(metro.wake, null, 'only over the city');
    assert.equal(metro.labels, 0);
    const back = await after("runtime.setSceneView('city');");
    assert.equal(back.wake.length, most, 'and back with it');
    // On and off again: nothing is left behind.
    const first = await after("runtime.setToggle('wake', false);");
    for (let i = 0; i < 3; i += 1) { await after("runtime.setToggle('wake', true);"); await after("runtime.setToggle('wake', false);"); }
    const end = await after('');
    assert.deepEqual([end.wake, end.groups, end.labels, end.tracked], [null, 0, 0, first.tracked]);
    assert.ok(Math.min(...end.planets) < end.top, 'the planets come back down');
    assert.deepEqual(errors, [], 'no errors in the page');
    await page.close();
    console.log('[agent-flow-harness] wake: OK');
}

async function launchChromium(chromium) {
    try {
        return await launchHarnessChromium(chromium);
    } catch (error) {
        const browsersRoot = process.env.PLAYWRIGHT_BROWSERS_PATH;
        if (!/Executable doesn't exist/.test(String(error?.message)) || !browsersRoot || !fs.existsSync(browsersRoot)) {
            throw error;
        }
        const candidates = fs.readdirSync(browsersRoot)
            .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
            .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
            .map((name) => path.join(browsersRoot, name, 'chrome-headless-shell-linux64', 'chrome-headless-shell'))
            .filter((file) => fs.existsSync(file));
        if (!candidates.length) { throw error; }
        console.log(`[agent-flow-harness] using ${candidates[0]}`);
        return launchHarnessChromium(chromium, { executablePath: candidates[0] });
    }
}

async function main() {
    const serveOnly = process.argv.includes('--serve');
    require('../manual/buildAssembledRuntimes.cjs').buildAssembledRuntimes();
    fs.mkdirSync(screenshotRoot, { recursive: true });
    const server = createServer();
    const port = await listen(server);
    const url = `http://127.0.0.1:${port}/test/manual/agent-flow-harness.html`;
    try {
        if (serveOnly) {
            console.log(`[agent-flow-harness] serving ${url}`);
            await new Promise((resolve) => { process.on('SIGINT', resolve); process.on('SIGTERM', resolve); });
            return;
        }
        let chromium;
        try {
            ({ chromium } = require('playwright'));
        } catch {
            console.log(`[agent-flow-harness] Playwright is not installed; open ${url} with --serve.`);
            return;
        }
        const browser = await launchChromium(chromium);
        if (process.argv.includes('--legend-approach')) {
            try {
                await runLegendApproachScenario(browser, port);
                await runLegendNeighboursScenario(browser, port);
            } finally { await browser.close(); }
            return;
        }
        try {
            // --mcp runs only the MCP planets section (#601); --director only the Director camera (#620);
            // --forecast only the Code Forecast weather (#633).
            const only = ['--mcp', '--director', '--forecast', '--turn-summary', '--share', '--pointing', '--live', '--districts', '--metro', '--wake', '--city-data'].find((flag) => process.argv.includes(flag));
            if (!only) { await runScenario(browser, port); }
            if (!only || only === '--mcp') { await runMcpScenario(browser, port); }
            if (!only || only === '--director') { await runDirectorScenario(browser, port); }
            if (!only || only === '--pointing') { await runPointingScenario(browser, port); }
            if (!only || only === '--districts') { await runDistrictsScenario(browser, port); }
            if (!only || only === '--metro') { await runMetroScenario(browser, port); }
            if (!only || only === '--city-data') { await runCityDataScenario(browser, port); }
            if (!only || only === '--wake') { await runWakeScenario(browser, port); }
            if (!only || only === '--live') { await runLiveScenario(browser, port); }
            if (!only || only === '--forecast') { await runForecastScenario(browser, port); }
            if (!only || only === '--turn-summary') { await runTurnSummaryScenario(browser, port); }
            if (!only || only === '--share') { await runShareScenario(browser, port); }

            // #1140: also alone with --legend-approach (handled before the other flags).
            if (!only) {
                await runLegendApproachScenario(browser, port);
                await runLegendNeighboursScenario(browser, port);
            }
        } catch (error) {
            const logFile = path.join(outputRoot, 'browser-console.log');
            console.error(`[agent-flow-harness] failed; browser console in ${logFile}`);
            throw error;
        } finally {
            await browser.close();
        }
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
