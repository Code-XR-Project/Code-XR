// Sub-agents in the demo: two background Agent calls while the main agent
// keeps editing. #452/#459: one main UFO, no duplicates, each sub-agent shows
// up on its first step. #453: they take off from the hangar and land back;
// the hangar and tower cards. #544: the main UFO monitors them on the fly.
import assert from 'node:assert/strict';
import { demoSession } from './demoSession.mjs';

export default {
    id: 'agent-flow-subagent-hangar',
    title: 'Agent Flow: background sub-agents take off from the hangar while the main UFO keeps working and monitors them',
    layer: 'agent-flow',
    issues: [452, 459, 453, 544],
    async run({ evidence, ...context }) {
        const { scene } = await demoSession(context);
        const delegateA = scene.stepOf('agent-a');
        const delegateB = scene.stepOf('agent-b');
        const firstA = scene.stepOf('a-read');
        const firstB = scene.stepOf('b-glob');
        const mainEdit = scene.stepOf('edit-reports-fn');
        const back = scene.stepOf('write-tests');

        await evidence.check('The dataset has three lanes: the main agent and one per sub-agent, named after their task', () => {
            const labels = scene.dataset.actors.map((actor) => actor.label);
            assert.deepEqual(labels, ['Claude Code', 'Review notifications.py', 'Summarize the web client']);
            return labels;
        }, { issues: [452, 459] });

        await scene.stepInto(delegateB.seq);
        let graph = await scene.graph();
        await evidence.check('Delegating: exactly one main UFO, docked on the control tower in its control outfit', () => {
            const mains = graph.workers.filter((worker) => worker.kind === 'main' && worker.visible);
            assert.equal(mains.length, 1, `${mains.length} main UFOs visible`);
            assert.deepEqual(graph.sceneWorkers[0].rest, [graph.towerDock.x, graph.towerDock.z].map((n) => Math.round(n * 1e4) / 1e4));
            assert.equal(graph.sceneWorkers[0].skin, 'control');
        }, { issues: [452, 459, 453] });
        await evidence.check('Before their first step both sub-agents wait in their hangar bays (doors open, bays ready)', () => {
            assert.deepEqual(graph.sceneWorkers.slice(1).map((w) => [w.docked, w.present]), [[true, false], [true, false]]);
            assert.deepEqual(graph.airfield.bays, ['ready', 'ready']);
            assert.equal(graph.airfield.doors, 1);
            return graph.airfield;
        }, { issues: [453, 459] });
        await scene.lookAtLocal({ x: -2.66, y: 0.08, z: 0.8 }, { x: 0.75, y: 0.32, z: 0.42 });
        await evidence.shot(scene.page, 'hangar-docked', 'Delegating: the main UFO docks on the tower, the two sub-agents wait in the hangar', { issues: [453, 452] });

        await scene.stepInto(firstA.seq);
        graph = await scene.graph();
        await evidence.check('Sub-agent A appears (takes off) on its own first step; B is still in its bay', () => {
            assert.equal(graph.sceneWorkers[1].present, true);
            assert.equal(graph.sceneWorkers[2].present, false);
            assert.deepEqual(graph.airfield.bays, ['out', 'ready']);
        }, { issues: [459, 453] });
        await scene.stepInto(firstB.seq);
        graph = await scene.graph();
        await evidence.check('Sub-agent B takes off on its first step; both out, each linked to the tower by radio', () => {
            assert.deepEqual(graph.airfield.bays, ['out', 'out']);
            assert.deepEqual(graph.airfield.links, [1, 2]);
        }, { issues: [459, 453] });

        await scene.stepInto(mainEdit.seq);
        graph = await scene.graph();
        const main = graph.workers.find((worker) => worker.kind === 'main');
        await evidence.check('While both are out the main UFO leaves the tower, keeps working and wears the monitoring kit', () => {
            assert.notEqual(graph.sceneWorkers[0].skin, 'control');
            assert.equal(main.monitoring, true);
            assert.equal(graph.sceneWorkers[0].monitoring, true);
        }, { issues: [544] });
        await evidence.check('The step label says "monitoring 2 sub-agents on the fly"', () => {
            assert.match(graph.label.verb || '', /monitoring 2 sub-agents on the fly/);
            return graph.label.verb;
        }, { issues: [544] });
        const tower = await scene.stationCard('tower');
        await evidence.check('The tower card says "Monitoring 2 sub-agents on the fly"', () => {
            assert.equal(tower.subtitle, 'Monitoring 2 sub-agents on the fly');
            return tower.subtitle;
        }, { issues: [544, 453] });
        const hangar = await scene.stationCard('hangar');
        await evidence.check('The hangar card lists both sub-agents as out', () => {
            assert.equal(hangar.title, 'Hangar');
            assert.match(hangar.subtitle, /2 out/);
            assert.equal(hangar.rows.length, 2);
            return { subtitle: hangar.subtitle, rows: hangar.rows };
        }, { issues: [453] });
        // Pin the station cards with real mouse clicks (the page's mouse raycaster, as a controller ray would).
        await scene.lookAtLocal({ x: -2.5, y: 0.45, z: 1.0 }, { x: 0.6, y: 0.45, z: 2.4 });
        await scene.click(await scene.screenOfStation('hangar'));
        let legends = await scene.legends();
        await evidence.check('Clicking the hangar pins its card (Hangar, 2 out)', () => {
            assert.equal(legends.pinned?.station, 'hangar', JSON.stringify(legends.pinned));
            assert.equal(legends.pinned.shown, true);
            assert.ok(legends.pinned.text.some((t) => /Hangar/.test(t)));
            return legends.pinned.text;
        }, { issues: [453] });
        await evidence.shot(scene.page, 'hangar-pinned', 'The hangar card pinned by a mouse click', { issues: [453] });
        await scene.click(await scene.screenOfStation('tower'));
        legends = await scene.legends();
        await evidence.check('Clicking the control tower pins its card instead (Monitoring 2 sub-agents on the fly)', () => {
            assert.equal(legends.pinned?.station, 'tower', JSON.stringify(legends.pinned));
            assert.ok(legends.pinned.text.some((t) => /Monitoring 2 sub-agents/.test(t)), legends.pinned.text.join(' | '));
            return legends.pinned.text;
        }, { issues: [453] });
        await evidence.shot(scene.page, 'tower-pinned', 'The control tower card pinned by a mouse click', { issues: [453] });
        await scene.click(await scene.screenOfStation('tower'));
        legends = await scene.legends();
        await evidence.check('Clicking the tower again unpins it', () => {
            assert.ok(!legends.pinned?.shown, JSON.stringify(legends.pinned));
        }, { issues: [453] });
        await scene.page.mouse.move(5, 5);
        await scene.camera('overview');
        await evidence.shot(scene.page, 'monitoring-overview', 'Main UFO editing reports.py with the monitoring kit while both sub-agents work', { issues: [544, 453] });
        await scene.lookAtFile(mainEdit.files[0], { x: 1.1, y: 0.9, z: 1.5 }, 0.3);
        await evidence.shot(scene.page, 'monitoring-closeup', 'Close-up: the step label names the two sub-agents it monitors', { issues: [544] });

        await scene.stepInto(back.seq);
        graph = await scene.graph();
        await evidence.check('Once both report back they land: no sub-agent UFO in the air, hangar doors closed', () => {
            assert.deepEqual(graph.sceneWorkers.slice(1).map((w) => w.shown), [false, false]);
            assert.equal(graph.airfield.doors, 0);
            assert.equal(graph.workers.filter((w) => w.kind === 'main' && w.visible).length, 1, 'still one main UFO');
        }, { issues: [453, 452] });
        evidence.needsHuman('Take-off and landing animations look smooth', 'motion is judged by eye; the checks read the settled state of each step', { issues: [453] });
    },
};
