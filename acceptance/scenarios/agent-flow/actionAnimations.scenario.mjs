// #594: the build, demolish and read animations. A file the agent deletes is
// torn down in red (slabs falling off the top, no scaffold), a read scans the
// building with a moving band (also on an opened accordion), and every
// animation ends in the same state a seek shows.
import assert from 'node:assert/strict';
import { demoSession } from './demoSession.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default {
    id: 'agent-flow-action-animations',
    title: 'Agent Flow: a delete crumbles in red without scaffold, a read scans the building, end states match a seek (#594)',
    layer: 'agent-flow',
    issues: [594],
    manual: [
        { name: 'The demolition, the scaffold growing and folding and the floors lowered from above look good and read at a glance in the headset', why: 'motion and taste: the check proves what is drawn and when, not how it feels', issues: [594] },
        { name: 'At 4x and 0.5x the animations keep their order and finish within the step', why: 'software GL in the container runs at a few frames a second, so speeds can only be judged on a real GPU', issues: [594] },
    ],
    async run({ evidence, ...context }) {
        const issues = { issues: [594] };
        const { scene } = await demoSession(context);
        const page = scene.page;

        // 1. The delete: `git rm legacy/isbn.c` from the IDE chat.
        const rm = scene.stepOf('bash-git-rm');
        const isbn = scene.fileIndex('legacy/isbn.c');
        await evidence.check('The git rm step deletes legacy/isbn.c', () => {
            assert.ok((rm.deleted || []).includes(isbn), JSON.stringify({ deleted: rm.deleted }));
            return { step: rm.seq, kind: rm.kind };
        }, issues);
        await scene.seek(rm.seq - 1);
        await scene.lookAtFile(isbn, { x: 0.55, y: 0.45, z: 0.85 });
        await page.evaluate(() => window.CodeXRAgentFlowRuntime.stepForward());
        await page.waitForFunction((file) => window.CodeXRAgentFlowRuntime.__testing.getView().city.rubbleIndexes().includes(file), isbn, { timeout: 30000, polling: 30 });
        await sleep(150);
        const mid = await page.evaluate((file) => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            const city = view.city.state;
            const rubble = city.rubble[file];
            return {
                scaffold: view.city.hasScaffold(file),
                colour: city.colorKeys[file],
                slabs: rubble.slabs.length,
                falling: rubble.slabs.filter((slab) => slab.visible).length,
            };
        }, isbn);
        await evidence.check('While it comes down: no scaffold or crane on it, it takes the removed red and breaks into slabs', () => {
            assert.equal(mid.scaffold, false);
            assert.equal(mid.colour, '#f87171');
            assert.ok(mid.slabs >= 3, JSON.stringify(mid));
            return mid;
        }, issues);
        await evidence.shot(page, 'delete-crumbling', 'git rm legacy/isbn.c: the building comes down in red slabs with dust, no scaffold', issues);
        const settled = await page.evaluate((file) => {
            const t = window.CodeXRAgentFlowRuntime.__testing;
            t.settleView();
            const view = t.getView();
            return { rubble: view.city.rubbleIndexes(), height: view.city.getHeight(file), scaffolds: view.city.scaffoldIndexes(), snapshot: t.sceneSnapshot() };
        }, isbn);
        const seeked = await page.evaluate((i) => { const r = window.CodeXRAgentFlowRuntime; r.seek(i); r.__testing.settleView(); return r.__testing.sceneSnapshot(); }, rm.seq);
        await evidence.check('Once it has played nothing is left on the lot, and the city equals a seek straight to the step', () => {
            assert.deepEqual(settled.rubble, []);
            assert.ok(settled.height <= 0.0005, `height ${settled.height}`);
            assert.ok(!settled.scaffolds.includes(isbn));
            assert.equal(JSON.stringify(settled.snapshot), JSON.stringify(seeked));
            return { rubble: settled.rubble, height: settled.height };
        }, issues);
        await evidence.shot(page, 'delete-after', 'After the delete: an empty lot with the outline of the old building', issues);

        // 2. A read on an opened accordion: reports.py.
        const read = scene.stepOf('read-reports');
        const reports = scene.fileIndex('backend/services/reports.py');
        await scene.seek(read.seq - 1);
        await page.evaluate(() => window.CodeXRAgentFlowRuntime.stepForward());
        await page.waitForFunction((i) => window.CodeXRAgentFlowRuntime.getState().stepIndex === i && !window.CodeXRAgentFlowRuntime.getState().moving, read.seq, { timeout: 30000 });
        const sweepY = () => page.evaluate((file) => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            const worker = (view.workers || []).find((w) => w && w.rest?.ground?.file === file);
            const group = worker?.props.map((prop) => prop.object).find((object) => object.isGroup && object.children.length === 2);
            return group ? { y: group.children[1].position.y, wake: group.children[0].scale.y, open: !!(view.accordion && view.accordion.file === file && view.accordion.t > 0) } : null;
        }, reports);
        const a = await sweepY();
        await sleep(700);
        const b = await sweepY();
        await evidence.check('A read on the opened stack draws a scan band with a wake, and the band moves', () => {
            assert.ok(a && b, 'no scan band on the read building');
            assert.ok(a.open || b.open, 'the accordion is open for the read');
            assert.ok(Math.abs(a.y - b.y) > 0.002, `band at ${a.y} then ${b.y}`);
            return { first: a, later: b };
        }, issues);
        const tops = await scene.buildingTops([reports]);
        await scene.lookAtLocal({ x: tops.tops[0].x, y: tops.tops[0].y + 0.15, z: tops.tops[0].z }, { x: 1.0, y: 0.45, z: 1.5 });
        await sleep(300);
        await evidence.shot(page, 'read-scan', 'Read of reports.py on the opened stack: the scan band and its cyan wake', issues);

        // 3. Reduced motion: the delete ends at once.
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.evaluate(() => { window.CodeXRAgentFlowRuntime.__testing.state.motion = false; });
        await scene.seek(rm.seq - 1);
        await page.evaluate(() => window.CodeXRAgentFlowRuntime.stepForward());
        await page.waitForFunction((i) => window.CodeXRAgentFlowRuntime.getState().stepIndex === i, rm.seq, { timeout: 20000 });
        await sleep(300);
        const still = await page.evaluate((file) => ({ rubble: window.CodeXRAgentFlowRuntime.__testing.getView().city.rubbleIndexes(), height: window.CodeXRAgentFlowRuntime.__testing.getView().city.getHeight(file) }), isbn);
        await evidence.check('Reduced motion: no rubble, the lot is empty at once', () => {
            assert.deepEqual(still.rubble, []);
            assert.ok(still.height <= 0.0005);
            return still;
        }, issues);
        await page.evaluate(() => { window.CodeXRAgentFlowRuntime.__testing.state.motion = true; });
        await page.emulateMedia({ reducedMotion: 'no-preference' });
    },
};
