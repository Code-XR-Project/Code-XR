// The real Agent Flow scene runtime (templates/components/codexr/agent-flow,
// assembled exactly as the scenes load it) in headless Chromium, through the
// extension's harness page: A-Frame and BabiaXR come from the vendored copies,
// the room protocol is a stub that serves the dataset the replay built.
//
// SceneDriver wraps what scenarios need: seek to a step and let it settle,
// read the scene graph (workers, beacons, accordion, airfield, labels) and
// take screenshots.
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { REPO_ROOT } from './project.mjs';

const require = createRequire(import.meta.url);
const EXT_ROOT = path.join(REPO_ROOT, 'apps', 'vscode-extension');
const { launchHarnessChromium, VENDOR } = require(path.join(EXT_ROOT, 'test', 'helpers', 'harnessBrowser.cjs'));
const { buildAssembledRuntimes } = require(path.join(EXT_ROOT, 'test', 'manual', 'buildAssembledRuntimes.cjs'));

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png' };
const DATA_PREFIX = '/__acceptance__/';

function serve(dataDir) {
    const server = http.createServer((request, response) => {
        const url = new URL(request.url || '/', 'http://127.0.0.1');
        const pathname = decodeURIComponent(url.pathname);
        const [base, rel] = pathname.startsWith(DATA_PREFIX) ? [dataDir, pathname.slice(DATA_PREFIX.length)] : [EXT_ROOT, pathname];
        const file = path.normalize(path.join(base, rel));
        if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            response.writeHead(404); response.end('not found'); return;
        }
        response.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
        fs.createReadStream(file).pipe(response);
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

/** Headless Chromium with the scene libraries served from the vendored copies and the rest of the internet blocked. */
export async function launchChromium() {
    const { chromium } = await import('playwright');
    return launch(chromium);
}

async function launch(chromium) {
    try {
        return await launchHarnessChromium(chromium);
    } catch (error) {
        // A preinstalled headless shell when the bundled browser is missing (the CI image, cloud sessions).
        const root = process.env.PLAYWRIGHT_BROWSERS_PATH;
        if (!root || !fs.existsSync(root)) { throw error; }
        const shell = [process.env.CODEXR_ACCEPTANCE_CHROMIUM, '/opt/pw-browsers/chromium/chrome-linux/chrome'].filter((file) => file && fs.existsSync(file))[0] ?? fs.readdirSync(root).filter((name) => /^chromium_headless_shell-\d+$/.test(name)).sort().reverse()
            .map((name) => path.join(root, name, 'chrome-headless-shell-linux64', 'chrome-headless-shell')).find((file) => fs.existsSync(file));
        if (!shell) { throw error; }
        return launchHarnessChromium(chromium, { executablePath: shell });
    }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class SceneDriver {
    /**
     * Opens the scene on a dataset file.
     * @param {{ datasetFile: string, toolIds?: string[], sessionLabel?: string, sources?: object[], viewport?: { width: number, height: number } }} options
     */
    static async open({ datasetFile, toolIds = [], sessionLabel = 'Live demo', sources = null, viewport = { width: 1440, height: 900 } }) {
        buildAssembledRuntimes();
        const { chromium } = await import('playwright');
        const dataDir = path.dirname(datasetFile);
        const { server, port } = await serve(dataDir);
        const browser = await launch(chromium);
        const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
        const logs = [];
        page.on('console', (msg) => logs.push(`${msg.type()}: ${msg.text()}`));
        page.on('pageerror', (error) => logs.push(`pageerror: ${error.message}`));
        await page.route(/cdn\.aframe\.io\/fonts\/Roboto-msdf\.(json|png)/, (route) => route.fulfill({
            path: path.join(VENDOR, 'fonts', route.request().url().endsWith('.png') ? 'Roboto-msdf.png' : 'Roboto-msdf.json'),
        }));
        const dataset = JSON.parse(fs.readFileSync(datasetFile, 'utf8'));
        const config = {
            datasetUrl: `${DATA_PREFIX}${path.basename(datasetFile)}`,
            openSourceId: dataset.session.id,
            // The session list the host would send; by default only the opened session.
            sources: sources ?? [{ id: dataset.session.id, kind: dataset.session.source, agent: dataset.session.agent, label: sessionLabel, updatedAt: Date.now(), live: false }],
        };
        await page.addInitScript((value) => { window.CodeXRAgentFlowHarnessConfig = value; }, config);
        await page.goto(`http://127.0.0.1:${port}/test/manual/agent-flow-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.CodeXRAgentFlowRuntime?.getState?.().active === true, undefined, { timeout: 60000 });
        await page.evaluate(() => { window.CodeXRAgentFlowHarness.hideControls(); window.CodeXRAgentFlowHarness.camera('overview'); });
        await page.evaluate(() => window.CodeXRAgentFlowHarness.openSample());
        await page.waitForFunction((n) => window.CodeXRAgentFlowRuntime.getState().steps === n, dataset.steps.length, { timeout: 60000 });
        const driver = new SceneDriver(browser, page, server, dataset, logs);
        driver.toolIds = toolIds;
        await driver.seek(-1);
        return driver;
    }

    constructor(browser, page, server, dataset, logs) {
        this.browser = browser;
        this.page = page;
        this.server = server;
        this.dataset = dataset;
        this.logs = logs;
    }

    async close() {
        await this.browser.close().catch(() => {});
        await new Promise((resolve) => this.server.close(resolve));
    }

    /** Index of the file whose path ends with `suffix`. */
    fileIndex(suffix) {
        const index = this.dataset.files.findIndex((file) => file.path === suffix || file.path.endsWith(`/${suffix}`));
        if (index < 0) { throw new Error(`no building for ${suffix}`); }
        return index;
    }

    /** The step a fixture tool id became (steps keep the tool call id). */
    stepOf(toolId) {
        const step = this.dataset.steps[this.toolIds.indexOf(toolId)];
        if (!step) { throw new Error(`no step for tool ${toolId}`); }
        return step;
    }

    /** Puts the playhead on step `index` and settles every tween (no waiting on software GL). */
    async seek(index) {
        await this.page.evaluate((i) => {
            const runtime = window.CodeXRAgentFlowRuntime;
            runtime.pause();
            runtime.seek(i);
            runtime.__testing.settleView();
        }, index);
        await sleep(250);
    }

    /** Plays into step `index` from the one before, as a person pressing "step" sees it, then settles. */
    async stepInto(index) {
        await this.seek(index - 1);
        await this.page.evaluate(() => window.CodeXRAgentFlowRuntime.stepForward());
        await this.page.waitForFunction((i) => window.CodeXRAgentFlowRuntime.getState().stepIndex === i, index, { timeout: 20000 });
        await this.page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.settleView());
        await sleep(400);
    }

    state() {
        return this.page.evaluate(() => window.CodeXRAgentFlowRuntime.getState());
    }

    /** Everything a scenario usually asserts on, read from the live scene graph. */
    graph() {
        return this.page.evaluate(() => {
            const runtime = window.CodeXRAgentFlowRuntime;
            const t = runtime.__testing;
            const view = t.getView();
            const T = window.AFRAME.THREE;
            const value = (el) => (el && el.getAttribute ? el.getAttribute('value') : null);
            const workers = (view.workers || []).map((worker, actor) => worker && ({
                actor,
                kind: view.timeline.actors[actor]?.kind,
                visible: !!worker.group.visible,
                y: worker.group.position.y, x: worker.group.position.x, z: worker.group.position.z,
                monitoring: !!worker.monitoring,
                skin: worker.skin?.kind || null,
                restFile: worker.rest?.ground?.file ?? -1,
                beacons: (worker.props || []).filter((prop) => prop.object.type === 'Group' && prop.object.children.length === 3 && prop.object.children[2].type === 'Sprite').length,
                props: (worker.props || []).length,
            })).filter(Boolean);
            const scene = t.sceneSnapshot();
            const hidden = view.files.map((file, index) => index).filter((index) => view.city.getHeight(index) <= 0.0005).map((index) => {
                const m = new T.Matrix4(); const s = new T.Vector3();
                view.city.state.buildings.getMatrixAt(index, m);
                m.decompose(new T.Vector3(), new T.Quaternion(), s);
                return { path: view.files[index].path, scale: Math.max(s.x, s.y, s.z) };
            });
            return {
                stepIndex: runtime.getState().stepIndex,
                label: { title: value(view.label?.title), verb: value(view.label?.verb), shown: !!view.label?.el?.object3D?.visible },
                workers,
                sceneWorkers: scene.workers,
                airfield: t.airfieldSnapshot(),
                towerDock: t.towerDock(),
                accordion: runtime.getState().accordion,
                skyExtra: Number(view.skyExtra) || 0,
                tower: view.tower ? view.tower.mode : 'idle',
                heights: Array.from(view.heights || []),
                hidden,
            };
        });
    }

    /** A station card's model (hangar / tower) as the legend draws it. */
    stationCard(station) {
        return this.page.evaluate((name) => {
            const t = window.CodeXRAgentFlowRuntime.__testing;
            return t.stationCardModel(t.getView(), name, false);
        }, station);
    }

    /** Roof centres (table metres) of buildings, and their centroid. */
    buildingTops(indexes) {
        return this.page.evaluate((list) => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            const tops = list.map((i) => view.city.getBuildingTop(i));
            const n = tops.length || 1;
            return { tops, centroid: { x: tops.reduce((s, t) => s + t.x, 0) / n, z: tops.reduce((s, t) => s + t.z, 0) / n } };
        }, indexes);
    }

    camera(name) { return this.page.evaluate((n) => window.CodeXRAgentFlowHarness.camera(n), name); }

    /** Looks at a building's roof from an offset (table metres). */
    async lookAtFile(index, offset = { x: 0.9, y: 0.8, z: 1.2 }, lift = 0) {
        await this.page.evaluate(([i, o, l]) => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            const top = view.city.getBuildingTop(i);
            window.CodeXRAgentFlowHarness.lookAtLocal({ x: top.x, y: top.y + l, z: top.z }, o);
        }, [index, offset, lift]);
        await sleep(500);
    }

    async lookAtLocal(point, offset) {
        await this.page.evaluate(([p, o]) => window.CodeXRAgentFlowHarness.lookAtLocal(p, o), [point, offset]);
        await sleep(500);
    }

    /**
     * Where a city-local point (table coordinates, as getBuildingTop returns
     * them) lands on the page, in CSS pixels; null when behind the camera.
     */
    async screenOfLocal(point) {
        return this.page.evaluate((p) => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            const scene = document.querySelector('a-scene');
            const v = new window.THREE.Vector3(p.x, p.y, p.z);
            view.rootEl.object3D.updateMatrixWorld(true);
            view.rootEl.object3D.localToWorld(v);
            v.project(scene.camera);
            if (v.z > 1) { return null; }
            const rect = scene.canvas.getBoundingClientRect();
            return { x: rect.left + (v.x + 1) / 2 * rect.width, y: rect.top + (1 - v.y) / 2 * rect.height };
        }, point);
    }

    /** Screen point of a building's body, `below` metres under its roof (so the ray hits its side, not a neighbour). */
    async screenOfFile(index, below = 0.02) {
        const top = await this.page.evaluate((i) => window.CodeXRAgentFlowRuntime.__testing.getView().city.getBuildingTop(i), index);
        return this.screenOfLocal({ x: top.x, y: top.y - below, z: top.z });
    }

    /** Screen point of an airfield station ('hangar' or 'tower'): the centre of its pickable mesh. */
    async screenOfStation(name) {
        return this.page.evaluate((station) => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            const scene = document.querySelector('a-scene');
            let mesh = null;
            view.rootEl.object3D.traverse((o) => { if (!mesh && o.userData?.station === station && o.visible !== false) { mesh = o; } });
            if (!mesh) { return null; }
            const box = new window.THREE.Box3().setFromObject(mesh);
            const v = box.getCenter(new window.THREE.Vector3()).project(scene.camera);
            const rect = scene.canvas.getBoundingClientRect();
            return { x: rect.left + (v.x + 1) / 2 * rect.width, y: rect.top + (1 - v.y) / 2 * rect.height };
        }, name);
    }

    /** Moves the real mouse there (the page's `cursor="rayOrigin: mouse"` raycaster), then waits for the hover poll. */
    async hover(point) {
        // settleView ticks the view on a fake clock far ahead of the scene's; the hover
        // poll (every 90 ms of tick time) would wait for the real clock to catch up.
        await this.page.evaluate(() => { const view = window.CodeXRAgentFlowRuntime.__testing.getView(); if (view) { view.lastHoverPoll = 0; } });
        await this.page.mouse.move(point.x, point.y, { steps: 4 });
        await sleep(450);
    }

    /** A real mouse click there. */
    async click(point) {
        await this.hover(point);
        await this.page.mouse.click(point.x, point.y);
        await sleep(450);
    }

    /** The hover and pinned legends: which building (or station) each shows and the text on its cards. */
    async legends() {
        return this.page.evaluate(() => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            const texts = (el) => el ? [...el.querySelectorAll('[text]')].filter((t) => t.object3D?.visible !== false)
                .map((t) => t.getAttribute('text')?.value).filter(Boolean) : [];
            const describe = (legend) => legend ? {
                file: legend.file, floor: legend.floorIndex, station: legend.station,
                shown: legend.wrap?.object3D?.visible === true,
                path: legend.file >= 0 ? view.files[legend.file]?.path ?? null : null,
                text: legend.wrap?.object3D?.visible ? texts(legend.wrap) : [],
            } : null;
            return { hover: describe(view.legends?.hover), pinned: describe(view.legends?.pinned) };
        });
    }

    /** Replaces the dataset with a newer revision while the scene is playing (a live re-analysis). */
    applyDataset(dataset) {
        return this.page.evaluate((d) => window.CodeXRAgentFlowRuntime.applyDataset(d), dataset);
    }

    errors() {
        return this.logs.filter((line) => line.startsWith('pageerror') || line.startsWith('error'));
    }
}
