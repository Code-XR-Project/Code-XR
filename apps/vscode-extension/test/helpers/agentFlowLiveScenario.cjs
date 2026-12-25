/**
 * The live scene section of the Agent Flow harness (--live): small synthetic
 * sessions that grow while they are watched. What a person sees after a
 * refresh, a rebuild or two quick steps must be what the same data shows when
 * it is opened fresh (#1251).
 */
const assert = require('node:assert/strict');
const { syntheticSession, MAIN, subAgent } = require('./agentFlowSyntheticSession.cjs');

async function installProbes(page) {
    await page.evaluate(() => {
        const R = window.CodeXRAgentFlowRuntime;
        const T = R.__testing;
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const ufo = (actor) => {
            const worker = T.getView().workers?.[actor];
            return worker ? { x: worker.group.position.x, z: worker.group.position.z, visible: worker.group.visible } : null;
        };
        /** Glyph corners that the text batch draws and the text itself no longer has. */
        const staleGlyphs = () => {
            let stale = 0;
            document.querySelector('a-scene').object3D.traverse((batch) => {
                if (batch.name !== 'agentFlowTextBatch' || !batch.visible) { return; }
                const drawn = batch.geometry.attributes.uv;
                let at = 0;
                batch.parent.traverse((text) => {
                    if (text === batch || !text.isMesh || !text.userData.codexrTextBatched) { return; }
                    for (let node = text; node && node !== batch.parent.parent; node = node.parent) {
                        if (node !== text && !node.visible) { return; }
                    }
                    const own = text.geometry.attributes.uv;
                    for (let i = 0; i < own.count; i++, at++) {
                        if (Math.abs(own.getX(i) - drawn.getX(at)) > 1e-6 || Math.abs(own.getY(i) - drawn.getY(at)) > 1e-6) { stale += 1; }
                    }
                });
            });
            return stale;
        };
        window.LiveProbe = { R, T, wait, ufo, staleGlyphs };
    });
}

/** Runs every check on `page`, which already shows the harness with Agent Flow open. `shot(page, name)` keeps a screenshot. */
async function runLiveScene(page, shot) {
    await installProbes(page);
    const open = (options) => page.evaluate((dataset) => { window.LiveProbe.R.applyDataset(dataset); }, syntheticSession(options));
    const settle = (ms) => page.waitForTimeout(ms);
    const playback = () => page.evaluate(() => window.LiveProbe.T.state.playback.getState());
    const waitIndex = (index) => page.waitForFunction((i) => window.LiveProbe.T.state.playback.getState().index >= i, index, { timeout: 20000 });

    // (a) The texts on the table are the ones their entities hold.
    await open({ id: 'texts', steps: Array.from({ length: 30 }, (_, i) => ({ files: [i % 6] })) });
    await settle(800);
    for (const index of [2, 3, 12, 13]) {
        await page.evaluate((i) => window.LiveProbe.R.seek(i), index);
        await settle(900);
        assert.equal(await page.evaluate(() => window.LiveProbe.staleGlyphs()), 0, `the texts of step ${index} are drawn`);
    }

    // (b) A file removed and written again keeps its floors when it is played.
    await open({
        id: 'again',
        file: (i) => (i === 2 ? {
            touches: { reads: 0, writes: 2, searches: 0 },
            floors: [{ name: 'a', lineStart: 1, lineEnd: 50, bornStep: -1, diedStep: -1 }, { name: 'b', lineStart: 51, lineEnd: 100, bornStep: -1, diedStep: -1 }],
        } : {}),
        steps: [
            { files: [2] }, { kind: 'execute', tool: 'Bash', title: 'rm f2.js', files: [2], deleted: [2], created: [] },
            { kind: 'write', tool: 'Write', files: [2], created: [2], deleted: [] }, { files: [4] },
        ],
    });
    await page.evaluate(async () => {
        const { R, T, wait } = window.LiveProbe;
        T.playbackByPerson('setRealTime', false);
        R.seek(-1);
        await wait(300);
        T.state.playback.play();
    });
    await waitIndex(3);
    await settle(3500);
    const again = await page.evaluate(() => {
        const { T } = window.LiveProbe;
        const view = T.getView();
        return { demolishing: Boolean(view.city.state.demolitions[2]), height: view.heights[2], floors: (view.city.getFloorRects(2) || []).length };
    });
    assert.equal(again.demolishing, false, 'the demolition gave way to the new building');
    assert.ok(again.height > 0.19, `the building stands (${again.height})`);
    assert.equal(again.floors, 2, 'with its floors');
    await shot(page, 'live-written-again');

    // (c) A test run that comes back failed turns the tower red at once.
    const run = (status, revision) => ({
        id: 'tests', live: true, revision,
        steps: [{ files: [0] }, { kind: 'execute', tool: 'Bash', title: 'npm test', command: 'npm test', status, exitCode: status === 'failed' ? 1 : null }],
    });
    await open({ ...run('running', 1), steps: run('running', 1).steps.slice(0, 1) });
    await settle(400);
    await open(run('running', 2));
    await waitIndex(1);
    await settle(1500);
    await open(run('failed', 3));
    await settle(800);
    const live = await page.evaluate(() => window.LiveProbe.T.getView().pillar.lastColor);
    await page.evaluate(() => window.LiveProbe.R.seek(1));
    await settle(400);
    assert.equal(live, await page.evaluate(() => window.LiveProbe.T.getView().pillar.lastColor), 'the tower of a failed run, without touching the timeline');

    // (d) Files edited and removed while it is watched get their marks in the heat view.
    const edits = [
        { files: [5] }, { kind: 'write', tool: 'Edit', files: [0] }, { kind: 'write', tool: 'Edit', files: [2] },
        { kind: 'execute', tool: 'Bash', title: 'rm', files: [3], deleted: [3], created: [] }, { files: [5] },
    ];
    const heat = (id, revision, count) => ({
        id, live: true, revision, steps: edits.slice(0, count),
        file: (i) => ({
            delta: count > 1 && (i === 0 || i === 2) ? { codeLines: 40, functions: 0, complexity: 1 } : null,
            deleted: count > 3 && i === 3,
            touches: { reads: 0, searches: 0, writes: count > 2 && (i === 0 || i === 2) ? 1 : 0 },
        }),
    });
    await page.evaluate(() => window.LiveProbe.R.setToggle('heat', true));
    const marks = () => page.evaluate(() => {
        const view = window.LiveProbe.T.getView();
        return { caps: view.caps.mesh.count, room: view.caps.mesh.instanceMatrix.count, outlines: Object.values(view.ghosts).filter((ghost) => ghost.visible).length };
    });
    await open(heat('heat', 1, 1));
    await settle(400);
    await open(heat('heat', 2, 5));
    await waitIndex(4);
    await settle(1500);
    const watched = await marks();
    await shot(page, 'live-heat-marks');
    assert.equal(watched.caps, 2, 'a cap on each edited file');
    assert.ok(watched.room >= watched.caps, 'with room for them');
    assert.equal(watched.outlines, 1, 'the outline of the removed file');
    await page.evaluate(() => window.LiveProbe.R.setToggle('heat', false));

    // (e) Two quick steps: each UFO ends over the file of its own last step.
    const offAfterQuickSteps = (from, actor) => page.evaluate(async ({ from: start, actor: who }) => {
        const { R, T, wait, ufo } = window.LiveProbe;
        R.seek(start);
        await wait(700);
        R.stepForward();
        await wait(120);
        R.stepForward();
        await wait(3500);
        const flown = ufo(who);
        R.seek(T.state.playback.getState().index);
        await wait(700);
        const placed = ufo(who);
        return Math.hypot(flown.x - placed.x, flown.z - placed.z);
    }, { from, actor });
    await open({ id: 'there-and-back', steps: [{ files: [0] }, { files: [5] }, { files: [0] }] });
    assert.ok(await offAfterQuickSteps(0, 0) < 0.02, 'there and back again');
    await open({
        id: 'take-off', actors: [MAIN, subAgent(1)],
        steps: [{ kind: 'delegate', tool: 'Agent', spawns: 1 }, { actor: 1, files: [0] }, { actor: 1, files: [5] }],
    });
    assert.ok(await offAfterQuickSteps(0, 1) < 0.02, 'a sub-agent that is still taking off');

    // (f) Every sub-agent has its UFO, also after ten others came and went.
    const actors = [MAIN];
    const steps = [];
    for (let i = 1; i <= 14; i++) {
        actors.push(subAgent(i, steps.length));
        steps.push({ kind: 'delegate', tool: 'Agent', title: `Agent ${i}`, spawns: i }, { actor: i, files: [i % 6] });
    }
    await open({ id: 'crew', actors, steps });
    const missing = await page.evaluate(async () => {
        const { R, T, wait, ufo } = window.LiveProbe;
        const without = [];
        R.seek(-1);
        for (let i = 0; i < 28; i++) {
            R.stepForward();
            await wait(100);
            T.settleView();
            if (i % 2 && !ufo((i + 1) / 2)?.visible) { without.push((i + 1) / 2); }
        }
        return without;
    });
    assert.deepEqual(missing, [], 'sub-agents without a UFO');

    // Also after going back to a step where others worked, with all of them launched at the start.
    const early = [MAIN];
    for (let i = 1; i <= 16; i++) { early.push(subAgent(i, i - 1)); }
    const works = (from) => Array.from({ length: 16 }, (_, i) => ({ actor: from + (i % 8), files: [i % 6] }));
    await open({
        id: 'waves', actors: early,
        steps: [...early.slice(1).map((actor) => ({ kind: 'delegate', tool: 'Agent', spawns: actor.index })), ...works(1), ...works(9)],
    });
    const absent = await page.evaluate(async () => {
        const { R, T, wait, ufo } = window.LiveProbe;
        const result = [];
        for (const step of [23, 40, 23]) {
            R.seek(step);
            await wait(200);
            const timeline = T.getView().timeline;
            const present = T.workersAt(timeline, step).filter((info) => info.present).map((info) => info.actor);
            result.push(present.filter((actor) => !ufo(actor)?.visible));
        }
        return result;
    });
    assert.deepEqual(absent, [[], [], []], 'sub-agents at work without a UFO after going back');

    // (g) Two sub-agents out at once need two bays, also when the second one starts while it is watched.
    const pair = [MAIN, subAgent(1, 0), subAgent(2, 1)];
    const first = [{ kind: 'delegate', tool: 'Agent', spawns: 1 }, { kind: 'delegate', tool: 'Agent', spawns: 2 }, { actor: 1, files: [0] }];
    await open({ id: 'bays', live: true, revision: 1, actors: pair, steps: first });
    await settle(400);
    await open({ id: 'bays', live: true, revision: 2, actors: pair, steps: [...first, { actor: 2, files: [3] }, { actor: 1, files: [1] }, { actor: 2, files: [2] }] });
    await settle(400);
    const bays = await page.evaluate(() => {
        const view = window.LiveProbe.T.getView();
        return { drawn: view.airfield.bays.length, needed: view.timeline.hangar.bays };
    });
    assert.deepEqual(bays, { drawn: 2, needed: 2 });

    // (h) A new file in the middle of a catch-up: the city is rebuilt and the hurry stays.
    const slow = (count) => Array.from({ length: count }, (_, i) => ({ files: [i % 6], at: 1.7e12 + i * 60000 }));
    await page.evaluate(() => window.LiveProbe.T.playbackByPerson('setRealTime', true));
    await open({ id: 'hurry', live: true, revision: 1, steps: slow(3) });
    await settle(400);
    await open({ id: 'hurry', live: true, revision: 2, steps: slow(9) });
    await waitIndex(4);
    await open({ id: 'hurry', live: true, revision: 3, steps: slow(9), files: 7 });
    await waitIndex(8);
    const present = await playback();
    assert.equal(present.playing && present.index === 8, true, 'at the present, waiting for the agent');

    // (i) A rebuild that failed is forgotten with the next one that works.
    let served = null;
    await page.route(/agent-flow\/live-\d+\.json/, (route) => route.fulfill({ json: served }));
    const publish = async (revision) => {
        served = syntheticSession({ id: 'served', live: true, revision, steps: [{ files: [0] }, { files: [1] }, { files: [2] }] });
        await page.evaluate((rev) => window.CodeXRAgentFlowHarnessStubs.publishEntity({
            status: 'ready', revision: rev, datasetUrl: `agent-flow/live-${rev}.json`, sourceId: 'sample', live: true,
        }), revision);
        await settle(1500);
    };
    const status = () => page.evaluate(() => window.LiveProbe.T.state.status);
    await publish(101);
    await page.evaluate(() => window.CodeXRAgentFlowHarnessStubs.publishEntity({
        status: 'error', revision: 101, datasetUrl: null, sourceId: 'sample', live: true, message: 'Agent flow could not be built: EBUSY',
    }));
    await settle(300);
    assert.match(await status(), /EBUSY/);
    await publish(102);
    assert.equal(await status(), '', 'the message goes with the next good data');
}

/**
 * A function that is pinned or carried is still that function after a live
 * update that puts another one above it, and is let go when it is gone; and a
 * drop on a building that the accordion opened lands between the floors as
 * they stand (#1251).
 */
async function runFunctionsKeptScene(page, shot) {
    await installProbes(page);
    await page.evaluate(() => { window.CodeXRHostBridge = { ...window.CodeXRHostBridge, proposeRefactor() {} }; });
    const functions = (names) => names.map((name, i) => ({ name, lineStart: 1 + i * 10, lineEnd: 9 + i * 10, bornStep: -1 }));
    const open = async (revision, own, files = 6) => {
        await page.evaluate((data) => window.LiveProbe.R.applyDataset(data), syntheticSession({
            id: 'functions', live: true, revision, files,
            file: (i) => ({ h: 0.4, floors: i === 0 ? functions(own) : i === 3 ? functions(['x', 'y', 'z', 'w']) : [] }),
            steps: [{ files: [1] }, { files: [3], floors: [{ file: 3, floors: [0] }] }, { files: [2] }],
        }));
        await page.evaluate(() => window.LiveProbe.wait(300));
    };
    const seek = (step) => page.evaluate(async (at) => { window.LiveProbe.R.pause(); window.LiveProbe.R.seek(at); await window.LiveProbe.wait(1500); }, step);
    const pin = () => page.evaluate(() => window.LiveProbe.T.getView().pin);
    const held = () => page.evaluate(() => { const c = window.LiveProbe.T.refactorSnapshot(); return { gesture: c.gesture, ...c.carrying }; });
    /** The right hand does `type` at the middle of a floor as it stands now (or at the roof). */
    const hand = async (type, file, floor) => {
        await page.evaluate(([event, f, k]) => {
            const { city, buildingsEl } = window.LiveProbe.T.getView();
            const base = city.getBuildingBase(f);
            const y = k < 0 ? city.getBuildingTop(f).y : city.getFloorMidY(f, k);
            const position = buildingsEl.object3D.localToWorld(new window.THREE.Vector3(base.x, y, base.z));
            document.getElementById('rightHand').emit(event, { position }, false);
        }, [type, file, floor]);
        await page.evaluate(() => window.LiveProbe.wait(150));
    };

    await open(1, ['a', 'b', 'c']);
    await seek(2);
    await page.evaluate(() => window.LiveProbe.T.togglePinByPerson(window.LiveProbe.T.getView(), 0, 1));
    await hand('pinchstarted', 0, 1);
    assert.equal((await held()).floor, 1, 'b() is in the hand');
    await open(2, ['a', 'new', 'b', 'c']);
    assert.deepEqual(await pin(), { file: 0, floor: 2 }, 'the pinned card is still of b()');
    assert.equal((await held()).floor, 2, 'the hand still holds b()');
    await open(3, ['a', 'new', 'c']);
    assert.deepEqual(await pin(), { file: 0, floor: -1 }, 'b() is gone: the card is of its building');
    assert.equal((await held()).gesture, 'idle', 'and the hand is empty');
    await hand('pinchended', 0, -1);

    // Two functions of the same name, and a new file that has the city built again: still the second one.
    await open(4, ['r', 'r', 'c']);
    await page.evaluate(() => window.LiveProbe.T.togglePinByPerson(window.LiveProbe.T.getView(), 0, -1));
    await page.evaluate(() => window.LiveProbe.T.togglePinByPerson(window.LiveProbe.T.getView(), 0, 1));
    assert.deepEqual(await page.evaluate(() => window.LiveProbe.T.sharedPinOf(window.LiveProbe.T.getView())), { path: 'src/f0.js', floor: 1, name: 'r', rank: 1 });
    await open(5, ['new', 'r', 'r', 'c']);
    await hand('pinchstarted', 0, 3);
    await open(6, ['new', 'r', 'r', 'c'], 7);
    assert.equal((await held()).gesture, 'idle');
    assert.match(await page.evaluate(() => window.LiveProbe.R.getState().status), /^c\(\) was put back/);
    await hand('pinchended', 0, -1);

    await seek(1);
    assert.equal(await page.evaluate(() => window.LiveProbe.R.getState().accordion?.file), 3, 'the building being read is open');
    await hand('pinchstarted', 0, 0);
    for (const [floor, after, before] of [[1, 1, 2], [3, 3, -1]]) {
        await hand('pinchmoved', 3, floor);
        const { target, slot } = await held();
        assert.deepEqual({ target, after: slot?.after, before: slot?.before }, { target: 3, after, before }, `over floor ${floor} of the open building`);
    }
    await shot(page, '90-carried-over-open-building');
    await hand('pinchmoved', 1, -1);
    await page.keyboard.press('Escape');
    await hand('pinchstarted', 3, 3);
    assert.deepEqual([(await held()).file, (await held()).floor], [3, 3], 'the top floor is grabbed where it stands');
    await page.keyboard.press('Escape');
}

/** A turn card opened by hand stays while the live session goes on: when its turn ends, and when a new file builds the city again. */
async function runReadingCardScene(page) {
    const session = (revision, { closed, files }) => {
        const dataset = syntheticSession({ id: 'reading', live: true, revision, files, steps: [0, 0, 1, 1].map((turn, i) => ({ turn, files: [i] })) });
        const summary = { closed: true, files: [], created: [], edited: [], moved: [], deleted: [], tests: [], testRuns: 0, testResult: 'none', failures: 0, durationMs: 1000, linesAdded: null, linesRemoved: null, floors: null };
        const [turn] = dataset.turns;
        dataset.turns = [0, 1].map((index) => ({ ...turn, index, prompt: `p${index}`, endedAt: index === 0 || closed ? turn.startedAt + 4000 : null, stepStart: index * 2, stepEnd: index * 2 + 1, summary }));
        return dataset;
    };
    const after = (dataset) => page.evaluate(async (data) => {
        window.LiveProbe.R.applyDataset(data);
        await window.LiveProbe.wait(500);
        const card = window.LiveProbe.T.turnSummarySnapshot();
        return card && [card.turn, card.how];
    }, dataset);
    await after(session(1, { closed: false, files: 6 }));
    await page.evaluate(() => window.LiveProbe.T.toggleTurnSummary(0));
    assert.deepEqual(await after(session(2, { closed: false, files: 8 })), [0, 'manual'], 'the city was built again with new files');
    assert.deepEqual(await after(session(3, { closed: true, files: 8 })), [0, 'manual'], 'the turn that ends does not take its place');
    await page.evaluate(() => window.LiveProbe.T.toggleTurnSummary(0));
}

/** Leaving for another analysis and coming back keeps the step; a closed turn card takes no clicks (#1251). */
async function runComingBackScene(page) {
    await page.evaluate(() => window.CodeXRAgentFlowHarness.openSample());
    await page.evaluate(() => window.LiveProbe.wait(1500));
    const step = () => page.evaluate(() => window.LiveProbe.R.getState().stepIndex);
    const last = await step();
    assert.ok(last > 0, 'a chat opens on its last step');
    const visit = async (mode) => {
        await page.evaluate((to) => window.CodeXRAnalysisModeRuntime.changeAnalysis(to), mode);
        await page.evaluate(() => window.LiveProbe.wait(800));
    };
    await visit('selection');
    await visit('agent-flow');
    assert.equal(await step(), last, 'the same step on coming back');

    const closeButton = () => page.evaluate(() => window.LiveProbe.T.getView().turnSummary.card.close.getAttribute('class'));
    await page.evaluate(() => window.LiveProbe.T.toggleTurnSummary(0));
    assert.match(await closeButton(), /raycaster/);
    await page.evaluate(() => window.LiveProbe.T.toggleTurnSummary(0));
    assert.equal(await closeButton() || '', '', 'nothing to click where the card was');
}

module.exports = { runComingBackScene, runReadingCardScene, runLiveScene, runFunctionsKeptScene };
