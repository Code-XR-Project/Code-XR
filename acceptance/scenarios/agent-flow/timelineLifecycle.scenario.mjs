// The timeline end to end (#465, #451 regression): a rename and a delete leave
// no stray 1 m block, the city at a step is the same however you got there,
// and a new dataset revision arriving while playing keeps the UFO and floors.
import assert from 'node:assert/strict';
import { demoSession } from './demoSession.mjs';

export default {
    id: 'agent-flow-timeline-lifecycle',
    title: 'Agent Flow: rename, delete and a live refresh while playing keep the city consistent',
    layer: 'agent-flow',
    issues: [465, 451],
    async run({ evidence, ...context }) {
        const { scene, replay } = await demoSession(context);
        const mv = scene.stepOf('bash-git-mv');
        const rm = scene.stepOf('bash-git-rm');
        const last = scene.dataset.steps.length - 1;
        await evidence.check('git mv becomes a move (old path gone, new path created) and git rm a delete', () => {
            assert.ok(mv.moves?.length === 1, 'one move');
            assert.ok(rm.deleted?.length === 1, 'one delete');
            const [from, to] = mv.moves[0];
            assert.match(scene.dataset.files[from].path, /count-lines\.js$/);
            assert.match(scene.dataset.files[to].path, /line-counter\.js$/);
            assert.match(scene.dataset.files[rm.deleted[0]].path, /legacy\/isbn\.c$/);
        }, { issues: [451] });
        await scene.seek(last);
        let graph = await scene.graph();
        await evidence.check('At the end no building without height is drawn (no 1 m block at the origin)', () => {
            graph.hidden.forEach((entry) => assert.ok(entry.scale < 0.001, `${entry.path} drawn at scale ${entry.scale}`));
            assert.ok(graph.hidden.some((entry) => entry.path.endsWith('legacy/isbn.c')), 'the deleted file has no height');
            return graph.hidden.map((entry) => entry.path);
        }, { issues: [451] });
        await scene.camera('overview');
        await evidence.shot(scene.page, 'end-state', 'End of the session: renamed and deleted files leave no stray block', { issues: [451] });

        // Seek vs. play: the same step reached by a jump or by stepping forward draws the same city.
        await scene.seek(rm.seq);
        const jumped = (await scene.graph()).heights;
        await scene.stepInto(rm.seq);
        const stepped = (await scene.graph()).heights;
        await evidence.check('The city at a step is the same whether you jump to it or step into it', () => {
            const diff = jumped.map((h, i) => Math.abs(h - stepped[i])).reduce((a, b) => Math.max(a, b), 0);
            assert.ok(diff < 1e-3, `max height difference ${diff}`);
        }, { issues: [465] });

        // A re-analysis lands while the scene plays: a new revision of the same session.
        await scene.seek(scene.stepOf('edit-reports-fn').seq - 1);
        await scene.page.evaluate(() => { window.CodeXRAgentFlowRuntime.setSpeed(4); window.CodeXRAgentFlowRuntime.play(); });
        const next = replay.service.rebuildNow();
        await scene.applyDataset(next);
        await scene.page.waitForTimeout(1500);
        await scene.page.evaluate(() => { window.CodeXRAgentFlowRuntime.pause(); window.CodeXRAgentFlowRuntime.__testing.settleView(); });
        graph = await scene.graph();
        const state = await scene.state();
        await evidence.check('After a new revision arrives mid-play the main UFO is still in the air', () => {
            assert.equal(state.revision, next.revision);
            assert.equal(graph.workers.filter((w) => w.kind === 'main' && w.visible).length, 1);
        }, { issues: [465] });
        await evidence.check('...and reports.py keeps its floors (not flat)', () => {
            const reports = scene.fileIndex('backend/services/reports.py');
            assert.ok(graph.heights[reports] > 0.05, `height ${graph.heights[reports]}`);
            const floors = next.files[reports].floors ?? next.files[reports].functions;
            assert.ok(!floors || floors.length > 1, 'more than one floor');
        }, { issues: [465] });
        await evidence.check('No page error in the browser console during the run', () => {
            assert.deepEqual(scene.errors(), []);
        }, { issues: [465] });
    },
};
