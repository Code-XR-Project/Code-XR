// #1015, the edges of refactor with your hands: Escape while carrying, a drop
// on open ground, a building of another language, a source file that changed
// since the scene was drawn, and the hand-tracking path (pinch events as
// hand-tracking-controls emits them). None of them may send a proposal.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { demoSession } from './demoSession.mjs';
import { carryOver, framing, holdToPickUp, hostPreview, pinch, refusalText, sent, setUpPair, sleep, snapshot, worldOf } from './handsRefactorDriver.mjs';

const proposals = async (page) => (await sent(page)).filter((m) => m.type === 'scene-refactor');
const lookEnabled = (page) => page.evaluate(() => document.querySelector('[look-controls]').getAttribute('look-controls').enabled);

export default {
    id: 'agent-flow-hands-refactor-edges',
    title: 'Agent Flow: hands refactor edges: Escape, a drop on nothing, another language, a changed file, a hand pinch (#1015)',
    layer: 'agent-flow',
    issues: [1017, 1018, 1019],
    manual: [
        { name: 'A real pinch with the headset: reach and timing feel right', why: 'the events are emitted here as the component emits them; the feel of the reach needs a person', issues: [1019] },
    ],
    async run({ evidence, ...context }) {
        const { scene, project } = await demoSession(context);
        const page = scene.page;
        const { pair, floor, fnName } = await setUpPair(scene);
        const lookBefore = await lookEnabled(page);

        // 1. Escape while carrying.
        await holdToPickUp(scene, pair.source, floor);
        await carryOver(scene, pair.target);
        await page.keyboard.press('Escape');
        await page.mouse.up();
        await sleep(300);
        const escaped = await snapshot(page);
        await evidence.check('Escape while carrying puts the floor back: no card, no ghost, nothing sent, the camera as it was', async () => {
            assert.equal(escaped.gesture, 'idle');
            assert.equal(escaped.card, null);
            assert.equal(escaped.ghost, false);
            assert.equal(escaped.targetFrame, false);
            assert.deepEqual(await proposals(page), []);
            assert.equal(await lookEnabled(page), lookBefore, 'look-controls back to what the page had');
            return { gesture: escaped.gesture, lookControls: lookBefore };
        }, { issues: [1017] });

        // 2. A drop on open ground.
        await holdToPickUp(scene, pair.source, floor);
        await page.mouse.move(30, 880, { steps: 8 });
        await sleep(500);
        const overGround = await snapshot(page);
        await page.mouse.up();
        await sleep(300);
        const dropped = await snapshot(page);
        await evidence.check('Dropped on open ground nothing happens: no card, no preview asked', async () => {
            assert.equal(overGround.carrying.target, -1);
            assert.equal(dropped.card, null);
            assert.equal(dropped.gesture, 'idle');
            assert.ok(!(await sent(page)).some((m) => m.type === 'scene-refactor-preview'));
            return { targetWhileOverGround: overGround.carrying.target };
        }, { issues: [1017] });

        // 3. A building of another language.
        const other = scene.fileIndex('web/src/board.ts');
        const at = (fn, i) => page.evaluate(([f, n]) => window.CodeXRAgentFlowRuntime.__testing.getView().city[f](n), [fn, i]);
        const s = await at('getBuildingBase', pair.source);
        const o = await at('getBuildingBase', other);
        const oTop = await at('getBuildingTop', other);
        await scene.lookAtLocal({ x: (s.x + o.x) / 2, y: oTop.y / 2, z: (s.z + o.z) / 2 }, framing(s, o, oTop));
        await holdToPickUp(scene, pair.source, floor);
        const cross = await carryOver(scene, other);
        const crossSnap = await snapshot(page);
        await evidence.check('Over a TypeScript building a Python function finds no target: the ray is on it, nothing is framed', () => {
            assert.equal(cross.hitSeen, true, 'the ray never reached board.ts');
            assert.equal(cross.over, -1);
            assert.equal(crossSnap.targetFrame, false);
            assert.equal(crossSnap.bar, false);
            return { hit: 'web/src/board.ts', target: cross.over };
        }, { issues: [1017] });
        await evidence.shot(page, 'cross-language', `${fnName}() (Python) over board.ts (TypeScript): only the ghost, no frame`, { issues: [1017] });
        await page.keyboard.press('Escape');
        await page.mouse.up();
        await sleep(300);

        // 4. A hand pinch: grab within reach, move, open the hand over the target.
        await setUpPair(scene);
        const sourceLocal = await page.evaluate(([file, f]) => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            const rect = view.city.getFloorRects(file).find((r) => r.floor === f);
            const base = view.city.getBuildingBase(file);
            const foot = view.city.getFootprint(file);
            return { x: base.x, y: (rect.y0 + rect.y1) / 2, z: base.z + foot.d / 2 + 0.005 };
        }, [pair.source, floor]);
        await pinch(page, 'pinchstarted', await worldOf(page, sourceLocal));
        await sleep(200);
        const pinched = await snapshot(page);
        const targetLocal = await page.evaluate((i) => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            const base = view.city.getBuildingBase(i);
            const top = view.city.getBuildingTop(i);
            return { x: base.x, y: (base.y + top.y) / 2, z: base.z };
        }, pair.target);
        await pinch(page, 'pinchmoved', await worldOf(page, targetLocal));
        await page.waitForFunction((t) => window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().carrying?.target === t, pair.target, { timeout: 15000, polling: 50 });
        const handCarry = await snapshot(page);
        await evidence.shot(page, 'hand-carry', `A pinch carries ${fnName}() over ${pair.targetPath}`, { issues: [1019] });
        await pinch(page, 'pinchended', null);
        await page.waitForFunction(() => !!window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().card, undefined, { timeout: 10000 });
        const handCard = await snapshot(page);
        await evidence.check('A pinch half a centimetre off the floor grabs it at once, moving the hand carries it, opening it over the target opens the card', () => {
            assert.equal(pinched.gesture, 'carrying');
            assert.equal(pinched.carrying.file, pair.source);
            assert.equal(pinched.carrying.floor, floor);
            assert.equal(handCarry.targetFrame, true);
            assert.equal(handCard.card.proposal.target.path, pair.targetPath);
            return { picked: pinched.carrying, card: handCard.card.proposal.target };
        }, { issues: [1019] });
        await page.keyboard.press('Escape');
        await sleep(200);
        const far = { ...sourceLocal, y: sourceLocal.y + 3 }; // well above every roof
        await pinch(page, 'pinchstarted', await worldOf(page, far));
        await sleep(200);
        const missed = await snapshot(page);
        await pinch(page, 'pinchended', null);
        await evidence.check('A pinch far from every floor grabs nothing', () => {
            assert.equal(missed.gesture, 'idle');
            return { gesture: missed.gesture };
        }, { issues: [1019] });

        // 5. The source file changed since the scene was drawn.
        await holdToPickUp(scene, pair.source, floor);
        await carryOver(scene, pair.target);
        await page.mouse.up();
        await page.waitForFunction(() => !!window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().card, undefined, { timeout: 10000 });
        const request = (await sent(page)).filter((m) => m.type === 'scene-refactor-preview').at(-1);
        const file = project.abs(pair.sourcePath);
        const original = fs.readFileSync(file, 'utf8');
        let stale;
        try {
            fs.writeFileSync(file, '\n'.repeat(12) + original);
            stale = await hostPreview(request.payload.proposal, project.root);
        } finally {
            fs.writeFileSync(file, original);
        }
        await page.evaluate(([requestId, message]) => window.CodeXRAgentFlowRuntime.__testing.handleRefactorPreviewResult({ payload: { requestId, ok: false, message } }), [request.payload.requestId, refusalText(stale.reason)]);
        await sleep(300);
        const blocked = await snapshot(page);
        const sendShown = await page.evaluate(() => document.querySelector('[data-codexr-role="agent-flow refactor send to agent"]').object3D.visible);
        await evidence.check('After the source file changed, the host refuses (stale) and the card says why, with no Send', () => {
            assert.equal(stale.ok, false);
            assert.equal(stale.reason, 'stale');
            assert.equal(blocked.card.model.blocked, true);
            assert.equal(sendShown, false);
            return { reason: stale.reason, note: blocked.card.model.note };
        }, { issues: [1018] });
        await evidence.shot(page, 'stale', 'The file changed since the scene was drawn: the card refuses, only Cancel', { issues: [1018] });
        await page.keyboard.press('Escape');
        await sleep(200);
        await evidence.check('Nothing in this scenario sent a proposal', async () => {
            assert.deepEqual(await proposals(page), []);
            assert.equal((await snapshot(page)).card, null);
        }, { issues: [1017, 1018, 1019] });
    },
};
