// #323 (AG4): the agent city itself. Buildings per file on plates per folder
// (instanced), the probe's trail, the hover card under a real mouse pointer,
// the step label, the render budget (reduced motion), the raycaster class only
// on what can be pointed at, teardown, and the runtime's own test suites.
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT } from '../../lib/project.mjs';
import { demoSession } from './demoSession.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default {
    id: 'agent-flow-city-verbs',
    title: 'Agent Flow: the city, the trail, hover cards, render budget and teardown (AG4)',
    layer: 'agent-flow',
    issues: [323],
    manual: [
        { name: 'A big project (about 900 files) stays smooth in the headset', why: 'the check proves the buildings are one InstancedMesh; frame rate on a real headset can only be judged there', issues: [323] },
    ],
    async run({ evidence, ...context }) {
        const issues = { issues: [323] };
        const { scene } = await demoSession(context);
        const page = scene.page;
        await scene.seek(-1);

        const city = await page.evaluate(() => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            const instanced = [];
            view.rootEl.object3D.traverse((o) => { if (o.isInstancedMesh) { instanced.push({ name: o.name || o.parent?.el?.getAttribute?.('data-codexr-role') || '', count: o.count }); } });
            return { files: view.files.length, instanced, dirs: [...new Set(view.files.map((f) => f.dir))].length };
        });
        await evidence.check('The project is a city: one building per file, drawn as InstancedMesh (not one entity per building)', () => {
            assert.ok(city.instanced.some((mesh) => mesh.count >= city.files), `instanced meshes ${JSON.stringify(city.instanced)} for ${city.files} files`);
            return city;
        }, issues);
        await evidence.check('Building height follows code lines: a file with more lines is never lower than one with fewer', () => {
            const files = scene.dataset.files.filter((f) => !f.created && !f.deleted && !(f.floors?.length > 1)).map((f) => ({ path: f.path, loc: f.loc, h: f.h }));
            const sorted = [...files].sort((a, b) => a.loc - b.loc);
            for (let i = 1; i < sorted.length; i++) {
                assert.ok(sorted[i].h >= sorted[i - 1].h - 1e-6, `${sorted[i].path} (${sorted[i].loc} loc, h ${sorted[i].h}) lower than ${sorted[i - 1].path} (${sorted[i - 1].loc}, h ${sorted[i - 1].h})`);
            }
            return sorted.map((f) => `${f.path}: ${f.loc} loc -> ${f.h}`);
        }, issues);

        // Five steps in: the probe has hopped and left a trail.
        const fifth = 4;
        await scene.stepInto(fifth);
        const trail = await page.evaluate(() => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            return { hops: view.trail?.hops?.length ?? 0, points: view.trail?.points ?? 0, toggle: window.CodeXRAgentFlowRuntime.__testing.state.toggles.trail, pathLines: !!view.pathLines };
        });
        await evidence.check('After a few steps the probe has left a trail over its last hops', () => {
            assert.ok(trail.toggle, 'Trail is on by default');
            assert.ok(trail.hops >= 2 && trail.points > 1, JSON.stringify(trail));
            return trail;
        }, issues);
        await scene.camera('overview');
        await evidence.shot(page, 'trail', 'Five steps in: the arcs the UFO flew between files (trail / action-coloured routes)', issues);

        // The label follows the current step.
        const labelA = (await scene.graph()).label;
        await scene.stepInto(fifth + 1);
        const labelB = (await scene.graph()).label;
        await evidence.check('A label follows the current step (its text changes with the step)', () => {
            assert.ok(labelA.shown && labelB.shown);
            assert.notEqual(`${labelA.title}|${labelA.verb}`, `${labelB.title}|${labelB.verb}`);
            return { before: labelA, after: labelB };
        }, issues);

        // Hover with the real mouse.
        const reports = scene.fileIndex('backend/services/reports.py');
        await scene.lookAtFile(reports, { x: 0.9, y: 1.1, z: 1.7 });
        const point = await scene.screenOfFile(reports, 0.05);
        await scene.hover(point);
        const hovered = await scene.legends();
        await evidence.check('Hovering a building with the mouse shows its card: path, code lines, touches and delta', () => {
            assert.equal(hovered.hover?.path, 'backend/services/reports.py', JSON.stringify({ hover: hovered.hover, point }));
            assert.equal(hovered.hover.shown, true);
            const text = hovered.hover.text.join(' | ');
            assert.match(text, /reports\.py/);
            assert.match(text, /lines|LOC|loc/i);
            assert.match(text, /read|write|touch/i);
            assert.match(text, /[+-−]\d|delta/i);
            return hovered.hover.text;
        }, issues);
        await evidence.shot(page, 'hover-card', 'The mouse on reports.py: its hover card', issues);
        await page.mouse.move(5, 5);
        await sleep(450);
        await evidence.check('Moving the pointer away hides the hover card', async () => {
            const after = await scene.legends();
            assert.ok(!after.hover?.shown, JSON.stringify(after.hover));
        }, issues);

        const pointables = await page.evaluate(() => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            return [...view.rootEl.querySelectorAll('.babiaxraycasterclass')].map((el) => el.getAttribute('data-codexr-role') || el.className || el.tagName);
        });
        await evidence.check('Only what can be pointed at carries the raycaster class (buildings, buttons, timeline, stations); plates, roofs, effects and cards do not', () => {
            const decoration = pointables.filter((role) => /plate|roof|scaffold|foundation|trail|beam|effect|legend|label|leader/i.test(role) && !/button|timeline/i.test(role));
            assert.deepEqual(decoration, []);
            return [...new Set(pointables)];
        }, issues);

        // Reduced motion: the render budget goes static and the UFO stops hopping.
        // The harness page does not load the render budget; a scene does. Load it with
        // reduced motion on (it then starts 'static') and re-enter Agent Flow so it binds.
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.addScriptTag({ path: path.join(REPO_ROOT, 'apps/vscode-extension/templates/components/codexr/render-budget/renderBudgetRuntime.js') });
        await page.evaluate(async (n) => {
            window.CodeXRAnalysisModeRuntime?.changeAnalysis?.('classic'); await new Promise((r) => setTimeout(r, 300));
            await window.CodeXRAgentFlowHarness.activate();
            const until = Date.now() + 20000;
            while (Date.now() < until && window.CodeXRAgentFlowRuntime.getState().steps !== n) { await new Promise((r) => setTimeout(r, 100)); }
        }, scene.dataset.steps.length);
        await sleep(300);
        await scene.seek(fifth);
        await page.evaluate(() => window.CodeXRAgentFlowRuntime.stepForward());
        const reduced = await page.evaluate(() => {
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            return { motion: window.CodeXRAgentFlowRuntime.__testing.state.motion, effects: view.effects.length };
        });
        await evidence.check('With prefers-reduced-motion and a static render budget: no motion, no one-shot effects spawned on a step', () => {
            assert.equal(reduced.motion, false);
            assert.equal(reduced.effects, 0);
            return reduced;
        }, issues);
        await page.emulateMedia({ reducedMotion: 'no-preference' });

        // Teardown: leaving Agent Flow disposes the city.
        const before = await page.evaluate(() => {
            const renderer = document.querySelector('a-scene').renderer;
            return { geometries: renderer.info.memory.geometries };
        });
        const after = await page.evaluate(async () => {
            window.CodeXRAnalysisModeRuntime?.changeAnalysis?.('classic'); await new Promise((r) => setTimeout(r, 300));
            await new Promise((resolve) => setTimeout(resolve, 500));
            const renderer = document.querySelector('a-scene').renderer;
            const view = window.CodeXRAgentFlowRuntime.__testing.getView();
            return { view: !!view, geometries: renderer.info.memory.geometries, active: window.CodeXRAgentFlowRuntime.getState().active };
        });
        await evidence.check('Leaving Agent Flow tears the city down and frees its GPU geometry', () => {
            assert.equal(after.view, false, 'no view left');
            assert.ok(after.geometries < before.geometries, `geometries ${before.geometries} -> ${after.geometries}`);
            return { before, after };
        }, issues);
        // The scene is shared with the other demo scenarios: bring Agent Flow back as it was.
        await page.evaluate(async (n) => {
            await window.CodeXRAgentFlowHarness.activate();
            const until = Date.now() + 20000;
            while (Date.now() < until && window.CodeXRAgentFlowRuntime.getState().steps !== n) { await new Promise((r) => setTimeout(r, 100)); }
            window.CodeXRAgentFlowHarness.camera('overview');
        }, scene.dataset.steps.length);
        await scene.seek(-1);

        const ext = path.join(REPO_ROOT, 'apps/vscode-extension');
        const build = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'compile-tests'], { cwd: ext, encoding: 'utf8' });
        const tests = ['agentFlowRuntime', 'agentFlowTimeline', 'agentFlowCore', 'agentFlowFloors'].map((name) => {
            const file = path.join('test', 'analysis', `${name}.test.cjs`);
            return [file, spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { cwd: ext, encoding: 'utf8' })];
        });
        await evidence.check('The runtime unit suites pass (agentFlowRuntime, agentFlowTimeline, agentFlowCore, agentFlowFloors)', () => {
            assert.equal(build.status, 0, build.stderr);
            const summary = tests.map(([file, run]) => `${file}: ${(run.stdout.match(/# pass (\d+)/) || [])[1]} pass, ${(run.stdout.match(/# fail (\d+)/) || [])[1]} fail`);
            for (const [file, run] of tests) { assert.equal(run.status, 0, `${file}\n${run.stdout.slice(-2000)}`); }
            return summary;
        }, issues);
        await evidence.check('A Playwright harness renders the sample session (this scene is that harness page)', () => {
            assert.ok(scene.errors().length === 0, scene.errors().join('\n'));
        }, issues);
    },
};
