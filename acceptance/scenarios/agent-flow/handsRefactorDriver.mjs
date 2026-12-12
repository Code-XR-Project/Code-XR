// Shared by the hands-refactor scenarios (#1015): the demo city at its last
// step, a source and a target building, the real mouse gestures and the host's
// preview computed by the real core.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { REPO_ROOT } from '../../lib/project.mjs';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Two buildings with floors, same language, close to each other: the one with most floors first. */
export async function pickPair(scene) {
    return scene.page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const withFloors = view.files.map((file, i) => ({ i, path: file.path, rects: view.city.getFloorRects(i) }))
            .filter((entry) => entry.rects.length >= 2 && /\.py$/.test(entry.path));
        withFloors.sort((a, b) => b.rects.length - a.rects.length);
        const source = withFloors[0];
        const at = (i) => view.city.getBuildingBase(i);
        const s = at(source.i);
        const others = withFloors.slice(1).map((entry) => ({ ...entry, d: Math.hypot(at(entry.i).x - s.x, at(entry.i).z - s.z) })).sort((a, b) => a.d - b.d);
        const target = others[0];
        return { source: source.i, sourcePath: source.path, target: target.i, targetPath: target.path };
    });
}

/** Screen point on the camera-facing (+z) side of floor `floor` of building `file`. */
export async function screenOfFloor(scene, file, floor) {
    const local = await scene.page.evaluate(({ file, floor }) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const rect = view.city.getFloorRects(file).find((r) => r.floor === floor);
        const base = view.city.getBuildingBase(file);
        const foot = view.city.getFootprint(file);
        return { x: base.x, y: (rect.y0 + rect.y1) / 2, z: base.z + foot.d / 2 - 0.001 };
    }, { file, floor });
    return scene.screenOfLocal(local);
}

/** A camera offset that keeps both buildings in frame (city units grow with the distance between them). */
export function framing(s, t, top) {
    const d = Math.hypot(s.x - t.x, s.z - t.z) + top.y;
    return { x: 0.2 + d * 0.3, y: 0.3 + d * 0.7, z: 0.6 + d * 1.3 };
}

/** Fails with the point when it is off the canvas (a bad framing, not a bad gesture). */
export function onScreen(point, label) {
    assert.ok(point && point.x > 0 && point.x < 1440 && point.y > 0 && point.y < 900, `${label} off screen: ${JSON.stringify(point)}`);
    return point;
}

/**
 * What the host answers to a preview request: the real core module
 * (checkSceneRefactor) run on the demo project. It reaches the server's
 * registry and logging, which Node cannot load from the TypeScript sources,
 * so it comes from the extension's compiled out/ (built here when missing).
 */
export async function hostPreview(proposal, root) {
    const ext = path.join(REPO_ROOT, 'apps', 'vscode-extension');
    const compiled = path.join(ext, 'out', 'core', 'server', 'analysis', 'handsRefactor.js');
    if (!fs.existsSync(compiled)) {
        execFileSync(process.execPath, [path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', '.', '--outDir', 'out'], { cwd: ext, stdio: 'ignore' });
    }
    const { checkSceneRefactor } = createRequire(import.meta.url)(compiled);
    return checkSceneRefactor(true, proposal, root, [root]);
}

export const snapshot = (page) => page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot());
export const sent = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.CodeXRAgentFlowHarnessStubs.sent)));


/** The city at its last step, the room log emptied, the camera on a source and its nearest same-language target. */
export async function setUpPair(scene) {
    const page = scene.page;
    await scene.seek(scene.dataset.steps.length - 1);
    await page.evaluate(() => { window.CodeXRAgentFlowHarnessStubs.sent.length = 0; });
    const pair = await pickPair(scene);
    const rects = await page.evaluate((i) => window.CodeXRAgentFlowRuntime.__testing.getView().city.getFloorRects(i), pair.source);
    const floor = rects.slice().sort((a, b) => (b.y1 - b.y0) - (a.y1 - a.y0))[0].floor;
    const fnName = scene.dataset.files[pair.source].floors[floor].name;
    const at = (fn, i) => page.evaluate(([f, n]) => window.CodeXRAgentFlowRuntime.__testing.getView().city[f](n), [fn, i]);
    const s = await at('getBuildingBase', pair.source);
    const t = await at('getBuildingBase', pair.target);
    const tTop = await at('getBuildingTop', pair.target);
    await scene.lookAtLocal({ x: (s.x + t.x) / 2, y: tTop.y / 2, z: (s.z + t.z) / 2 }, framing(s, t, tTop));
    return { pair, floor, fnName };
}

/** Presses and holds the mouse on the floor until the scene says it is carried. */
export async function holdToPickUp(scene, file, floor) {
    const page = scene.page;
    const from = onScreen(await screenOfFloor(scene, file, floor), 'source floor');
    await page.mouse.move(from.x, from.y);
    await sleep(200);
    await page.mouse.down();
    await page.waitForFunction(() => window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().gesture === 'carrying', undefined, { timeout: 15000, polling: 50 });
    return from;
}

/**
 * Moves the carried floor over building `target`: tries points on its visible
 * faces until the scene takes it as the target. Returns the target the scene
 * took last and whether the ray was ever on that building.
 */
export async function carryOver(scene, target) {
    const page = scene.page;
    const candidates = await page.evaluate((i) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const base = view.city.getBuildingBase(i);
        const top = view.city.getBuildingTop(i);
        const foot = view.city.getFootprint(i);
        const out = [];
        [0.5, 0.75, 0.25, 0.9].forEach((f) => {
            const y = base.y + (top.y - base.y) * f;
            out.push({ x: base.x, y, z: base.z + foot.d / 2 - 0.001 }, { x: base.x + foot.w / 2 - 0.001, y, z: base.z });
        });
        out.push({ x: base.x, y: top.y - 0.001, z: base.z });
        return out;
    }, target);
    let over = -1;
    let hitSeen = false;
    for (const local of candidates) {
        const to = await scene.screenOfLocal(local);
        if (!to || to.x <= 0 || to.y <= 0 || to.x >= 1440 || to.y >= 900) { continue; }
        await page.mouse.move(to.x, to.y, { steps: 8 });
        await sleep(500);
        const carrying = await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().carrying);
        over = carrying?.target ?? -1;
        hitSeen = hitSeen || carrying?.hit === target;
        if (over === target) { break; }
    }
    return { over, hitSeen };
}

/** The refusal sentence the host sends with a reason (the real core's text). */
export function refusalText(reason) {
    const compiled = path.join(REPO_ROOT, 'apps', 'vscode-extension', 'out', 'core', 'agent-prompts', 'handsRefactor.js');
    return createRequire(import.meta.url)(compiled).refactorRefusalText(reason);
}

/** World position (as a THREE.Vector3 in the page) of a table-local point, for the hand events. */
export function worldOf(page, local) {
    return page.evaluate((p) => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        const object = view.buildingsEl.object3D;
        object.updateMatrixWorld(true);
        const v = object.localToWorld(new window.THREE.Vector3(p.x, p.y, p.z));
        return { x: v.x, y: v.y, z: v.z };
    }, local);
}

/** Emits a hand-tracking event on #rightHand with its world `position`, as hand-tracking-controls does. */
export function pinch(page, type, world) {
    return page.evaluate(([t, w]) => {
        const hand = document.querySelector('#rightHand');
        hand.emit(t, w ? { position: new window.THREE.Vector3(w.x, w.y, w.z) } : {});
    }, [type, world]);
}
