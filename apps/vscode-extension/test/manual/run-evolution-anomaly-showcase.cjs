'use strict';

/**
 * Plays a real project-evolution movie, anomalies included, in the full
 * controller stack (xr-mode-cycle-harness.html: the real mapping UI, panel
 * and companion) and captures showcase screenshots (#622).
 *
 *   node test/manual/buildEvolutionAnomalyShowcase.cjs --repo <git dir>   # writes the movie
 *   node test/manual/run-evolution-anomaly-showcase.cjs [--movie <revision dir>] [--shots <dir>]
 *
 * The movie directory must live under apps/vscode-extension (the page is
 * served from there); the default is where the builder writes it. Besides the
 * screenshots it asserts what the panel shows: one marker per anomaly frame on
 * both timeline bars, the top-anomalies list, and that clicking a list row
 * lands on that frame with the responsible buildings highlighted.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startStaticServer } = require('../helpers/staticHttpServer.cjs');
const { buildAssembledRuntimes } = require('./buildAssembledRuntimes.cjs');
const { launchHarnessChromium } = require('../helpers/harnessBrowser.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');

function argument(name, fallback) {
    const index = process.argv.indexOf(`--${name}`);
    return index > 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

async function main() {
    const movie = path.resolve(argument('movie', path.join(projectRoot, 'output', 'evolution-anomaly-showcase', 'evolution', 'revision-1')));
    const shots = path.resolve(argument('shots', path.join(projectRoot, 'output', 'evolution-anomaly-showcase', 'screenshots')));
    assert.ok(movie.startsWith(projectRoot + path.sep), 'the movie must live under apps/vscode-extension');
    fs.mkdirSync(shots, { recursive: true });
    const manifest = JSON.parse(fs.readFileSync(path.join(movie, 'manifest.json'), 'utf8'));
    const served = `/${path.relative(projectRoot, movie).split(path.sep).join('/')}`;
    const result = {
        ...manifest,
        frames: manifest.frames.map((frame, index) => ({ ...frame, url: `${served}/data${index + 1}.json` })),
    };
    const anomalyFrames = [...new Set(result.anomalies.map((anomaly) => anomaly.frameIndex))].sort((a, b) => a - b);
    assert.ok(anomalyFrames.length > 0, 'the movie has anomalies to show');

    buildAssembledRuntimes();
    const server = await startStaticServer(projectRoot);
    const { chromium } = require('playwright');
    const browser = await launchHarnessChromium(chromium);
    try {
        const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
        page.on('pageerror', (error) => console.error('[page]', error.message));
        page.on('console', (message) => { if (message.type() === 'error') { console.error('[console]', message.text()); } });
        // The mode-cycle harness checks routing and loads no chart library;
        // this showcase needs real buildings, so BabiaXR goes in after A-Frame.
        // The panel text font is vendored next to the scene libraries.
        await page.route(/cdn\.aframe\.io\/fonts\/Roboto-msdf\.(json|png)/, (route) => route.fulfill({
            path: path.join(projectRoot, 'test', 'vendor', 'scene-libraries', 'fonts',
                route.request().url().endsWith('.png') ? 'Roboto-msdf.png' : 'Roboto-msdf.json'),
        }));
        await page.route('**/xr-mode-cycle-harness.html', async (route) => {
            const response = await route.fetch();
            const body = (await response.text()).replace(
                '<script src="https://aframe.io/releases/1.7.1/aframe.min.js"></script>',
                '<script src="https://aframe.io/releases/1.7.1/aframe.min.js"></script>\n  <script src="https://unpkg.com/aframe-babia-components@1.5.0/dist/aframe-babia-components.min.js"></script>',
            );
            await route.fulfill({ response, body });
        });
        await page.goto(server.url('test/manual/xr-mode-cycle-harness.html'), { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => !!document.querySelector('#codexrMappingUiView-visualization-mode'), null, { timeout: 15000 });
        await page.evaluate(() => { document.getElementById('test-status').style.display = 'none'; document.getElementById('test-controls').style.display = 'none'; });

        // Enter the mode the way a user does, then publish the movie the way
        // the server does once a generation completes.
        await page.evaluate(() => document.querySelector('#codexrMappingUiView-visualization-mode').dispatchEvent(new Event('click')));
        await page.waitForFunction(() => !!document.querySelector('[data-codexr-mode-option="project-evolution"]'), null, { timeout: 8000 });
        await page.evaluate(() => document.querySelector('[data-codexr-mode-option="project-evolution"]').dispatchEvent(new Event('click')));
        await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime.getState().mode === 'project-evolution', null, { timeout: 8000 });
        await page.evaluate((movieResult) => {
            const harness = window.CodeXRHarness;
            harness.apply('project-evolution', { entityKind: 'project-evolution', entityId: 'main', mode: 'project-evolution', result: movieResult });
            Object.assign(harness.analysisState, { mode: 'project-evolution', status: 'ready', hasUsableSnapshot: true, controllerView: 'project-evolution' });
            harness.apply('analysis-view', harness.analysisState);
        }, result);
        const waitForApplied = (frameIndex) => page.waitForFunction((index) => {
            const state = window.CodeXRProjectEvolutionRuntime.getState();
            return state.frameIndex === index && state.appliedFrameIndex === index;
        }, frameIndex, { timeout: 30000 }).catch(async (error) => {
            const state = await page.evaluate(() => {
                const { result, ...rest } = window.CodeXRProjectEvolutionRuntime.getState();
                return { ...rest, frames: result?.frames?.length, mode: window.CodeXRAnalysisModeRuntime.getState() };
            });
            throw new Error(`frame ${frameIndex} never applied: ${JSON.stringify(state)}\n${error.message}`);
        });
        await waitForApplied(0);
        await page.waitForTimeout(1500);

        // The selection panel: markers on the bar and the top-anomalies list.
        await page.evaluate(() => window.CodeXRMappingUiRuntime.showPanelView('project-evolution'));
        await page.waitForTimeout(800);
        let state = await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.getAnomalyState());
        assert.equal(state.count, result.anomalies.length);
        assert.equal(state.markers[0], anomalyFrames.length, 'one marker per anomaly frame on the panel bar');
        assert.equal(state.listed.length, Math.min(5, anomalyFrames.length), 'one row per anomaly frame, top five');
        await aimAt(page, 'panel');
        await page.screenshot({ path: path.join(shots, '01-panel-markers-and-list.png') });

        // Click the strongest anomaly in the list: it jumps there and lights up.
        const target = await page.evaluate(() => {
            const row = document.querySelector('[data-codexr-role="project-evolution anomaly-row"]');
            row.dispatchEvent(new Event('click'));
            return window.CodeXRProjectEvolutionRuntime.getAnomalyState().listed[0];
        });
        await waitForApplied(target);
        await page.waitForTimeout(2500);
        state = await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.getAnomalyState());
        assert.ok(state.atFrame.length > 0, 'the list row landed on an anomaly frame');
        console.log(`[showcase] list click -> frame ${target + 1}: ${state.atFrame.join(', ')}; highlighted ${state.highlightedFiles.length} buildings`);
        await aimAt(page, 'panel');
        await page.screenshot({ path: path.join(shots, '02-list-click-jumps.png') });
        await aimAt(page, 'city');
        await page.screenshot({ path: path.join(shots, '03-highlighted-buildings.png') });

        // The Field Mapping companion: markers and the anomaly jump buttons.
        await page.evaluate(() => window.CodeXRMappingUiRuntime.showPanelView('mapping'));
        await page.waitForTimeout(800);
        state = await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.getAnomalyState());
        assert.equal(state.markers[1], anomalyFrames.length, 'one marker per anomaly frame on the companion bar');
        const before = target;
        await page.evaluate(() => {
            const nav = [...document.querySelectorAll('.codexr-project-evolution-button')]
                .find((el) => el.querySelector('a-text')?.getAttribute('value') === 'Anomaly >' && el.object3D?.visible !== false
                    && el.closest('[visible="false"]') === null && el.parentNode?.parentNode && el.parentNode.parentNode !== document);
            (nav || null)?.dispatchEvent(new Event('click'));
        });
        await page.waitForTimeout(500);
        const next = anomalyFrames.find((index) => index > before);
        if (next !== undefined) {
            await waitForApplied(next);
            await page.waitForTimeout(2500);
        }
        await aimAt(page, 'overview');
        await page.screenshot({ path: path.join(shots, '04-companion-next-anomaly.png') });

        // Playback overlay on an anomaly frame.
        await page.evaluate(async (index) => {
            const runtime = window.CodeXRProjectEvolutionRuntime;
            await runtime.seek(Math.max(0, index - 1));
            runtime.play();
        }, anomalyFrames[anomalyFrames.length - 1]);
        await page.waitForFunction((index) => window.CodeXRProjectEvolutionRuntime.getState().appliedFrameIndex === index, anomalyFrames[anomalyFrames.length - 1], { timeout: 60000 });
        await page.waitForTimeout(2500);
        await aimAt(page, 'overlay');
        await page.screenshot({ path: path.join(shots, '05-playback-overlay.png') });
        await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.pause?.() ?? window.CodeXRProjectEvolutionRuntime.stop?.());
        console.log(`[showcase] screenshots in ${shots}`);
    } finally {
        await browser.close();
        await server.close();
    }
}

// Camera poses for the shots: a fixed pose, or `frame` = put the camera in
// front of an element so its visible bounds fill `fill` of the view height.
const POSES = {
    panel: { frame: '.codexr-mapping-ui-panel', fill: 0.94 },
    city: { rig: '0 3.6 -13.4', rotation: { x: -32, y: 0 } },
    overview: { frame: '.codexr-mapping-ui-panel', fill: 0.62, shift: { x: -2.2, y: -0.6 } },
    overlay: { rig: '0 3.3 -11.2', rotation: { x: -10, y: 0 } },
};

async function aimAt(page, name) {
    const pose = POSES[name];
    await page.evaluate((target) => {
        const THREE = window.THREE;
        const rig = document.getElementById('rig');
        const head = document.getElementById('head');
        const controls = head.components['look-controls'];
        let position = target.rig;
        let pitch = target.rotation?.x || 0;
        let yaw = target.rotation?.y || 0;
        if (target.frame) {
            const element = document.querySelector(target.frame);
            const box = new THREE.Box3();
            element.object3D.updateMatrixWorld(true);
            element.object3D.traverse((node) => {
                let visible = true;
                for (let up = node; up; up = up.parent) { if (!up.visible) { visible = false; break; } }
                if (visible && node.isMesh && node.geometry) {
                    node.geometry.computeBoundingBox();
                    box.union(node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld));
                }
            });
            const center = box.getCenter(new THREE.Vector3());
            const size = box.getSize(new THREE.Vector3());
            const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(element.object3D.getWorldQuaternion(new THREE.Quaternion()));
            const camera = head.getObject3D('camera');
            const fov = (camera.fov * Math.PI) / 180;
            const height = Math.max(size.y, Math.hypot(size.x, size.z) / camera.aspect);
            const distance = (height / target.fill) / (2 * Math.tan(fov / 2));
            const eye = center.clone().add(normal.clone().multiplyScalar(distance));
            if (target.shift) {
                const right = new THREE.Vector3(normal.z, 0, -normal.x).normalize();
                eye.add(right.multiplyScalar(target.shift.x)).add(new THREE.Vector3(0, target.shift.y, 0));
            }
            const head0 = head.object3D.position;
            position = `${eye.x - head0.x} ${eye.y - head0.y} ${eye.z - head0.z}`;
            const look = center.clone().sub(eye);
            yaw = (Math.atan2(-look.x, -look.z) * 180) / Math.PI;
            pitch = (Math.atan2(look.y, Math.hypot(look.x, look.z)) * 180) / Math.PI;
        }
        rig.setAttribute('position', position);
        if (controls) {
            controls.pitchObject.rotation.x = pitch * Math.PI / 180;
            controls.yawObject.rotation.y = yaw * Math.PI / 180;
        }
    }, pose);
    await page.waitForTimeout(700);
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
