// #457 (a shell grep) and #323 (the Grep tool): a search marks the buildings
// it found with beacons, its label counts them, and the UFO flies over them.
import assert from 'node:assert/strict';
import { demoSession } from './demoSession.mjs';

export default {
    id: 'agent-flow-search-beacons',
    title: 'Agent Flow: searches (shell grep and the Grep tool) mark the files they found',
    layer: 'agent-flow',
    issues: [457, 323, 568, 569],
    async run({ evidence, ...context }) {
        const { scene, fixture } = await demoSession(context);
        const searches = [
            { tool: 'bash-grep', toolName: 'Bash', issue: 457, what: 'grep -rn "require_text" backend (Bash)', expected: fixture.expected['bash-grep'] },
            { tool: 'grep-validation', toolName: 'Grep', issue: 323, what: 'Grep tool "backend.utils.validation"', expected: fixture.expected['grep-validation'] },
        ];
        for (const search of searches) {
            const issues = { issues: [search.issue] };
            const step = scene.stepOf(search.tool);
            const expected = [...new Set(search.expected)].filter((rel) => scene.dataset.files.some((file) => file.path === rel)).sort();
            await evidence.check(`${search.what}: the step is a search over the ${expected.length} files the real command finds (${expected.join(', ')})`, () => {
                assert.equal(step.kind, 'search');
                const found = step.files.map((index) => scene.dataset.files[index].path).sort();
                assert.deepEqual(found, expected);
                return found;
            }, issues);
            await scene.stepInto(step.seq);
            const graph = await scene.graph();
            const main = graph.workers.find((worker) => worker.kind === 'main');
            await evidence.check(`${search.what}: one beacon stands on each found building while the search runs`, () => {
                assert.equal(main.beacons, expected.length, `${main.beacons} beacons for ${expected.length} hits`);
                return { beacons: main.beacons };
            }, issues);
            await evidence.check(`${search.what}: the step label says "${expected.length} matches"`, () => {
                assert.match(graph.label.verb || '', new RegExp(`${expected.length} match`));
                assert.equal(graph.label.shown, true);
                return graph.label;
            }, issues);
            await evidence.check(`${search.what}: the label names the tool the agent used ("${search.toolName}: ..."), not the ACP kind`, () => {
                assert.match(graph.label.verb || '', new RegExp(`^${search.toolName}: `));
                return graph.label.verb;
            }, { issues: [568] });
            const { centroid } = await scene.buildingTops(step.files);
            await evidence.check(`${search.what}: the UFO hovers over the found buildings (their centre), not over the console tower`, () => {
                const toHits = Math.hypot(main.x - centroid.x, main.z - centroid.z);
                const toTower = Math.hypot(main.x - graph.towerDock.x, main.z - graph.towerDock.z);
                assert.ok(toHits < 0.2, `UFO ${toHits.toFixed(2)} m from the hits' centre`);
                assert.ok(toTower > 0.4, `UFO ${toTower.toFixed(2)} m from the tower`);
                return { toHits: Number(toHits.toFixed(3)), toTower: Number(toTower.toFixed(3)) };
            }, issues);
            await scene.camera('overview');
            await evidence.shot(scene.page, `search-${search.tool}`, `${search.what}: beacons on the ${expected.length} found files`, issues);
            await scene.lookAtFile(step.files[0], { x: 0.9, y: 0.9, z: 1.3 });
            await evidence.shot(scene.page, `search-${search.tool}-closeup`, `${search.what}: close-up of a beacon`, issues);
        }
        // #323 also covers the other verbs of the same demo.
        const issues = { issues: [323] };
        const read = scene.stepOf('read-reports');
        const created = scene.stepOf('write-notifications');
        const edited = scene.stepOf('edit-reports-fn');
        const tests = scene.stepOf('bash-tests');
        await evidence.check('Read, create, edit and test steps keep their verbs (read / write+created / write / execute failed)', () => {
            assert.equal(read.kind, 'read');
            assert.equal(created.kind, 'write');
            assert.ok(created.created?.length === 1, 'the new file is created by its step');
            assert.equal(edited.kind, 'write');
            assert.equal(tests.kind, 'execute');
            assert.equal(tests.failed || tests.status === 'failed', true, 'the failing run is marked failed');
        }, issues);
        await scene.stepInto(created.seq);
        let graph = await scene.graph();
        await evidence.check('Step captions name files relative to the project (no absolute temp-folder path)', () => {
            const absolute = scene.dataset.steps.map((step) => step.title).filter((title) => /\/tmp\/|codexr-acceptance-/.test(title));
            assert.deepEqual(absolute, []);
            assert.match(graph.label.title || '', /notifications\.py/);
            return scene.dataset.steps.slice(0, 6).map((step) => step.title);
        }, { issues: [569] });
        await evidence.check('A created file rises from zero inside scaffolding', async () => {
            const state = await scene.state();
            assert.ok(state.scaffolds >= 1, 'scaffolding around the new building');
            assert.ok(graph.heights[created.created[0]] > 0, 'it has height once its step ran');
        }, issues);
        await scene.lookAtFile(created.created[0], { x: 0.8, y: 0.6, z: 1.0 });
        await evidence.shot(scene.page, 'create-scaffold', 'Create notifications.py: the building rises in scaffolding', issues);
        await scene.stepInto(tests.seq);
        graph = await scene.graph();
        await evidence.check('The failing test run turns the test tower red', () => {
            assert.match(graph.tower, /fail/, `tower mode ${graph.tower}`);
            return graph.tower;
        }, issues);
        await scene.lookAtLocal({ x: -2.78, y: 0.3, z: 1.2 }, { x: 1.0, y: 0.55, z: 1.25 });
        await evidence.shot(scene.page, 'test-tower-failed', 'python tools/run_tests.py with a failing test: the test tower', issues);
        evidence.needsHuman('Colours and motion read well (blue read pulse, beacons pulsing)', 'judged by eye; the checks only prove the objects exist and sit in the right place', issues);
    },
};
