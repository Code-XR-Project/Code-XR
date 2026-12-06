// #412: editing a function of a file with several functions pulls the building
// out above the city as an accordion (floors spread and named) and the UFO
// rises with it instead of being swallowed by the stack.
import assert from 'node:assert/strict';
import { demoSession } from './demoSession.mjs';

export default {
    id: 'agent-flow-floor-accordion',
    title: 'Agent Flow: editing an existing function opens the building as an accordion with the UFO above it',
    layer: 'agent-flow',
    issues: [412],
    async run({ evidence, ...context }) {
        const { scene } = await demoSession(context);
        const edit = scene.stepOf('edit-reports-fn');
        const reports = scene.fileIndex('backend/services/reports.py');
        await evidence.check('The edit lands on reports.py and lights the floor of the function it changed (report_section_3)', () => {
            assert.deepEqual(edit.files, [reports]);
            const lit = (edit.floors || []).find((entry) => entry.file === reports)?.floors || [];
            const names = lit.map((floor) => scene.dataset.files[reports].floors[floor].name);
            assert.deepEqual(names, ['report_section_3']);
            return names;
        });
        const before = await (async () => { await scene.seek(edit.seq - 1); return scene.graph(); })();
        await scene.stepInto(edit.seq);
        const graph = await scene.graph();
        const main = graph.workers.find((worker) => worker.kind === 'main');
        const accordion = graph.accordion;
        await evidence.check('The worked building opens as an accordion, fully open once settled', () => {
            assert.ok(accordion, 'no accordion open');
            assert.equal(accordion.file, reports);
            assert.equal(accordion.t, 1);
            return accordion;
        });
        const folded = await scene.buildingTops([reports]);
        await evidence.check('Its floors spread above the folded building (lifted only when a neighbour is taller) and every floor carries its function name', () => {
            assert.ok(accordion.top > folded.tops[0].y + 0.05, `stack top ${accordion.top.toFixed(3)} vs folded roof ${folded.tops[0].y.toFixed(3)}`);
            const neighbours = graph.heights.filter((h, i) => i !== reports);
            assert.ok(accordion.lift > 0 || Math.max(...neighbours) <= graph.heights[reports], 'a taller neighbour would need a lift');
            assert.ok(accordion.labels >= 12, `${accordion.labels} floor labels for 12+ functions`);
            return { lift: accordion.lift, top: Number(accordion.top.toFixed(3)), foldedRoof: Number(folded.tops[0].y.toFixed(3)), labels: accordion.labels };
        });
        await evidence.check('The UFO stays visible and flies above the opened stack (the sky lane rises with it)', () => {
            assert.equal(main.visible, true);
            assert.ok(main.y > accordion.top, `UFO y ${main.y.toFixed(3)} vs stack top ${accordion.top.toFixed(3)}`);
            assert.ok(graph.skyExtra > 0, 'sky lane lifted');
            return { ufoY: Number(main.y.toFixed(3)), stackTop: Number(accordion.top.toFixed(3)), skyExtra: Number(graph.skyExtra.toFixed(3)) };
        });
        await evidence.check('Before the edit the stack was folded (no accordion)', () => {
            assert.equal(before.accordion, null);
        });
        const top = folded;
        await scene.lookAtLocal({ x: top.tops[0].x, y: (accordion.top + top.tops[0].y) / 2, z: top.tops[0].z }, { x: 1.2, y: 0.55, z: 1.7 });
        await evidence.shot(scene.page, 'accordion-open', 'Edit of report_section_3: reports.py opened as an accordion, the UFO above it');
        await scene.camera('overview');
        await evidence.shot(scene.page, 'accordion-overview', 'Overview: the opened building stands above the city');
        const after = scene.dataset.steps.find((step) => step.seq > edit.seq && step.kind === 'execute');
        if (after) {
            await scene.stepInto(after.seq);
            const folded = await scene.graph();
            await evidence.check('A later command folds the stack back and the sky lane comes down', () => {
                assert.equal(folded.accordion, null);
                assert.equal(folded.skyExtra, 0);
            });
        }
        evidence.needsHuman('Readability of the floor names from a headset distance', 'text legibility at VR scale is judged by a person', {});
    },
};
