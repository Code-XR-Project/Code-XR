// #1015: refactor with your hands. Hold the mouse on a function floor, carry
// it to another building, drop it: a proposal card asks the host for a
// preview (callers, line counts, warnings) and only "Send to agent" hands it
// on. The gesture never changes code: the room message is a proposal.
import assert from 'node:assert/strict';
import { demoSession } from './demoSession.mjs';
import { carryOver, framing, hostPreview, onScreen, pickPair, screenOfFloor, sent, sleep, snapshot } from './handsRefactorDriver.mjs';

const ISSUES = [1017, 1018, 1022];

export default {
    id: 'agent-flow-hands-refactor',
    title: 'Agent Flow: hold a function floor, carry it to another building, drop it, preview and send a move-function proposal (#1015)',
    layer: 'agent-flow',
    issues: ISSUES,
    manual: [
        { name: 'With controllers: grip on a floor picks it up at once, the ghost follows the laser, releasing over another building opens the card', why: 'controller input exists only on a headset', issues: [1017] },
        { name: 'With hand tracking: a pinch within a few centimetres of a floor picks it up and opening the hand drops it', why: 'hand tracking exists only on a headset; the 6 cm reach is a first guess to tune', issues: [1019] },
        { name: 'The card text is readable from where you stand and the two buttons are easy to hit', why: 'legibility and reach at VR scale are judged by a person', issues: [1018] },
    ],
    async run({ evidence, ...context }) {
        const { scene, project } = await demoSession(context);
        const page = scene.page;
        const issues = { issues: ISSUES };
        const last = scene.dataset.steps.length - 1;
        await scene.seek(last);
        await page.evaluate(() => { window.CodeXRAgentFlowHarnessStubs.sent.length = 0; });

        const pair = await pickPair(scene);
        const rects = await page.evaluate((i) => window.CodeXRAgentFlowRuntime.__testing.getView().city.getFloorRects(i), pair.source);
        const floor = rects.slice().sort((a, b) => (b.y1 - b.y0) - (a.y1 - a.y0))[0].floor;
        const fnName = scene.dataset.files[pair.source].floors[floor].name;
        await evidence.check('A source with floors and a nearby target of the same language stand in the city', () => {
            assert.ok(pair.source >= 0 && pair.target >= 0 && pair.source !== pair.target);
            return { source: pair.sourcePath, function: fnName, target: pair.targetPath };
        }, issues);

        const s = await page.evaluate((i) => window.CodeXRAgentFlowRuntime.__testing.getView().city.getBuildingBase(i), pair.source);
        const t = await page.evaluate((i) => window.CodeXRAgentFlowRuntime.__testing.getView().city.getBuildingBase(i), pair.target);
        const tTop = await page.evaluate((i) => window.CodeXRAgentFlowRuntime.__testing.getView().city.getBuildingTop(i), pair.target);
        await scene.lookAtLocal({ x: (s.x + t.x) / 2, y: tTop.y / 2, z: (s.z + t.z) / 2 }, framing(s, t, tTop));

        // 1. A quick click is not a pick-up.
        const from = await screenOfFloor(scene, pair.source, floor);
        onScreen(from, 'source floor');
        await page.mouse.move(from.x, from.y);
        await sleep(250);
        await page.mouse.down();
        await sleep(80);
        await page.mouse.up();
        await sleep(300);
        const afterClick = await snapshot(page);
        const pinned = (await scene.legends()).pinned;
        await evidence.check('A short click on a floor picks nothing up and still pins its legend, as before', () => {
            assert.equal(afterClick.gesture, 'idle');
            assert.equal(afterClick.carrying, null);
            assert.equal(afterClick.card, null);
            assert.equal(pinned?.file, pair.source);
            return { gesture: afterClick.gesture, sink: afterClick.sink, pinned: pinned?.path };
        }, issues);
        // A second click unpins it, so the legend does not hide the card below.
        await page.mouse.down();
        await sleep(80);
        await page.mouse.up();
        await sleep(300);

        // 2. Hold, then carry.
        await page.mouse.move(from.x, from.y);
        await sleep(200);
        await page.mouse.down();
        await page.waitForFunction(() => window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().gesture === 'carrying', undefined, { timeout: 15000, polling: 50 });
        const picked = await snapshot(page);
        await evidence.check('Holding the mouse ~0.45 s on the floor picks the function up', () => {
            assert.equal(picked.carrying.file, pair.source);
            assert.equal(picked.carrying.floor, floor);
            return picked.carrying;
        }, issues);
        const { over } = await carryOver(scene, pair.target);
        assert.equal(over, pair.target, 'no visible point of the target building under the mouse');
        const carrying = await snapshot(page);
        await evidence.check('Over the target the ghost, the target outline and the yellow insertion bar show where it lands', () => {
            assert.equal(carrying.ghost, true);
            assert.equal(carrying.targetFrame, true);
            assert.equal(carrying.bar, true);
            assert.ok(carrying.carrying.slot, 'a slot between floors');
            return carrying.carrying;
        }, issues);
        await evidence.shot(page, 'carrying', `Carrying ${fnName}() over ${pair.targetPath}: ghost, target outline, insertion bar`, issues);

        // 3. Drop: the card asks the host for a preview, nothing else is sent.
        await page.mouse.up();
        await page.waitForFunction(() => !!window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().card, undefined, { timeout: 10000 });
        const dropped = await snapshot(page);
        const messages = await sent(page);
        const previewRequest = messages.find((m) => m.type === 'scene-refactor-preview');
        await evidence.check('Dropping opens the proposal card and only asks the host for a preview (no refactor sent yet)', () => {
            assert.equal(dropped.card.status, 'pending');
            assert.equal(dropped.card.proposal.op, 'move-function');
            assert.equal(dropped.card.proposal.source.name, fnName);
            assert.equal(dropped.card.proposal.target.path, pair.targetPath);
            assert.ok(previewRequest, JSON.stringify(messages.map((m) => m.type)));
            assert.ok(!messages.some((m) => m.type === 'scene-refactor'));
            return { proposal: dropped.card.proposal };
        }, issues);

        // 4. The host's preview, computed by the real core on the demo project.
        const checked = await hostPreview(previewRequest.payload.proposal, project.root);
        await evidence.check('The core checks the proposal against the files on disk and previews it', () => {
            assert.equal(checked.ok, true, JSON.stringify(checked));
            return { lines: checked.preview.lines, callers: checked.preview.callerCount, warnings: checked.preview.warnings.map((w) => w.kind), source: `${checked.preview.sourceLinesBefore}→${checked.preview.sourceLinesAfter}`, target: `${checked.preview.targetLinesBefore}→${checked.preview.targetLinesAfter}` };
        }, issues);
        await page.evaluate(({ requestId, preview }) => window.CodeXRAgentFlowRuntime.__testing.handleRefactorPreviewResult({ payload: { requestId, ok: true, preview } }), { requestId: previewRequest.payload.requestId, preview: checked.preview });
        await sleep(300);
        const ready = await snapshot(page);
        await evidence.check('The card shows the preview and offers Send to agent', () => {
            assert.equal(ready.card.status, 'ready');
            assert.ok(!ready.card.model.blocked);
            return { title: ready.card.model.title, rows: ready.card.model.rows, note: ready.card.model.note };
        }, issues);
        await evidence.shot(page, 'card', `The proposal card for ${fnName}() with its preview`, issues);

        // 5. Send: the proposal goes to the host as a room message.
        const sendButton = await page.evaluate(() => {
            const el = document.querySelector('[data-codexr-role="agent-flow refactor send to agent"]');
            const scene = document.querySelector('a-scene');
            const v = new window.THREE.Vector3();
            el.object3D.updateMatrixWorld(true);
            el.object3D.getWorldPosition(v);
            v.project(scene.camera);
            const rect = scene.canvas.getBoundingClientRect();
            return { x: rect.left + (v.x + 1) / 2 * rect.width, y: rect.top + (1 - v.y) / 2 * rect.height, z: v.z };
        });
        let clicked = false;
        if (sendButton.z < 1) {
            await scene.click(sendButton);
            await sleep(400);
            clicked = (await sent(page)).some((m) => m.type === 'scene-refactor');
        }
        if (!clicked) {
            await page.evaluate(() => document.querySelector('[data-codexr-role="agent-flow refactor send to agent"]').emit('click'));
            await sleep(200);
        }
        const afterSend = await sent(page);
        const proposeMessage = afterSend.find((m) => m.type === 'scene-refactor');
        await evidence.check('Send to agent hands the proposal to the host (status sending until it answers)', () => {
            assert.ok(proposeMessage, JSON.stringify(afterSend.map((m) => m.type)));
            assert.equal(proposeMessage.payload.proposal.source.name, fnName);
            return { clickedWithMouse: clicked };
        }, issues);
        await evidence.check('Until the host takes it the card says it is sending and offers no second Send', async () => {
            const sending = await snapshot(page);
            assert.equal(sending.card.status, 'sending');
            return { status: sending.card.status };
        }, issues);
        await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.handleRefactorAdded({ payload: {} }));
        await sleep(300);
        const sentCard = await snapshot(page);
        await evidence.check('When the host takes it the card says Sent and that the agent asks before editing', () => {
            assert.equal(sentCard.card.status, 'sent');
            assert.match(sentCard.card.model.note, /asks before/);
            return { rows: sentCard.card.model.rows, note: sentCard.card.model.note };
        }, issues);
        await evidence.shot(page, 'sent', `${fnName}() sent: the card confirms and closes by itself`, issues);
        await page.waitForFunction(() => window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().card === null, undefined, { timeout: 10000, polling: 100 });
        await page.evaluate(({ items }) => {
            const t = window.CodeXRAgentFlowRuntime.__testing;
            t.handleRefactorMarkers({ payload: { items } });
        }, { items: [{ source: pair.sourcePath, name: fnName, target: pair.targetPath }] });
        await sleep(300);
        const marked = await snapshot(page);
        await evidence.check('Queued proposals are marked on the source floor until the host clears them', () => {
            assert.equal(marked.markers.length, 1);
            assert.ok(marked.markersShown >= 1, JSON.stringify(marked));
            return { markers: marked.markers, shown: marked.markersShown };
        }, issues);
        await evidence.shot(page, 'marker', `${fnName}() marked as queued for the agent`, issues);
        await page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.handleRefactorMarkers({ payload: { items: [] } }));
        await page.keyboard.press('Escape');
        evidence.needsHuman('The real agent applies the move after the person accepts its permission prompt', 'the agent run is outside the scene; checked in the IDE and VS Code by hand', { issues: [1020, 1021] });
    },
};
