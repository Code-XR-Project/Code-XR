// #581: the replay runs at the pace the session ran live. Pace = timing x
// multiplier: "Real time" (on by default) makes each step wait the real gap
// since the previous one, and the multiplier (1x by default) scales it. The
// demo chat was replayed with 1.5 s between events, so its steps are 1.5 s
// apart or a multiple of it; with Real time off a step takes a fixed 0.9 s.
import assert from 'node:assert/strict';
import { demoSession } from './demoSession.mjs';

/**
 * Plays from `from` and returns the wall-clock ms between the next `count`
 * step changes, and for each one the time of its two slowest frames. Taken per
 * gap: a step rebuilds part of the city, so its own frames are the slow ones
 * and a figure for the whole run would miss them.
 */
async function measureGaps(scene, from, count) {
    await scene.seek(from);
    return scene.page.evaluate(async ({ count }) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const gaps = [];
        const slow = [];
        // A step can only land on a frame (the transport waits for the hop,
        // which lands in the frame tick), so a step is late by up to one
        // frame. On a software-rendered runner a frame takes hundreds of ms
        // (#1132): record how long frames take to judge the gaps fairly.
        const frames = [];
        let sampling = true;
        let previousFrame = performance.now();
        const onFrame = (at) => {
            frames.push({ at, ms: at - previousFrame });
            previousFrame = at;
            if (sampling) { requestAnimationFrame(onFrame); }
        };
        requestAnimationFrame(onFrame);
        let last = runtime.getState().stepIndex;
        let lastAt = performance.now();
        runtime.play();
        const deadline = lastAt + 30000;
        // The first step after Play starts early (Play waits at most 260 ms): skip it.
        let skipped = false;
        while (gaps.length < count && performance.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 15));
            const index = runtime.getState().stepIndex;
            if (index !== last) {
                const now = performance.now();
                if (skipped) {
                    gaps.push(Math.round(now - lastAt));
                    // The two slowest frames that touch this gap: the step lands
                    // in one, the poll sees it after the other.
                    const inside = frames.filter((frame) => frame.at > lastAt - 50 && frame.at - frame.ms < now).map((frame) => frame.ms).concat(now - previousFrame).sort((a, b) => b - a);
                    slow.push(Math.round((inside[0] || 0) + (inside[1] || 0)));
                }
                skipped = true;
                last = index;
                lastAt = now;
            }
        }
        runtime.pause();
        sampling = false;
        return { gaps, slow };
    }, { count });
}

/**
 * The steps together take the expected time: within 12 % (at least 250 ms),
 * plus the two slowest frames of the last gap (one for the step to land, one
 * for the poll to see it). The sum, not each gap: on a software-rendered runner
 * one step can show hundreds of ms late, but the next ones must make it up, so
 * a replay that drifts still fails. The exact waits are pinned by the unit
 * tests of the playback machine.
 */
const sum = (values) => values.reduce((total, value) => total + value, 0);
const close = ({ gaps, slow }, expected) => gaps.length === expected.length
    && Math.abs(sum(gaps) - sum(expected)) < Math.max(250, sum(expected) * 0.12) + slow.at(-1);
const describe = ({ gaps, slow }) => `measured ${gaps.join(', ')} ms, slowest frames ${slow.join(', ')} ms`;

export default {
    id: 'agent-flow-real-speed',
    title: 'Agent Flow: replay runs at the real pace of the session (Real time x multiplier)',
    layer: 'agent-flow',
    issues: [581],
    async run({ evidence, ...context }) {
        const { scene } = await demoSession(context);
        const runtime = (fn, arg) => scene.page.evaluate(fn, arg);
        const steps = scene.dataset.steps;
        // A run of five steps inside one turn, so no turn-boundary cap applies.
        const from = steps.findIndex((step, i) => i > 0 && steps.slice(i, i + 5).every((s) => s.turn === step.turn));
        const recorded = steps.slice(from + 2, from + 5).map((step, k) => step.at - steps[from + 1 + k].at);

        await evidence.check('A new replay starts with Real time on at the 1x multiplier', async () => {
            const fresh = await runtime(() => window.CodeXRAgentFlowRuntime.__testing.createPlayback({}).getState());
            assert.equal(fresh.realTime, true);
            assert.equal(fresh.speed, 1);
            return { realTime: fresh.realTime, speed: fresh.speed };
        });

        await runtime(() => { const r = window.CodeXRAgentFlowRuntime; r.setRealTime(true); r.setSpeed(1); });
        const real = await measureGaps(scene, from, 3);
        await evidence.check(`Real time x1 waits the recorded gaps between steps (${recorded.join(', ')} ms)`, () => {
            assert.ok(close(real, recorded), describe(real));
            return real;
        });

        await runtime(() => window.CodeXRAgentFlowRuntime.setSpeed(2));
        const doubled = await measureGaps(scene, from, 3);
        const half = recorded.map((gap) => gap / 2);
        await evidence.check(`Real time x2 is twice as fast as the session ran (${half.join(', ')} ms)`, () => {
            assert.ok(close(doubled, half), describe(doubled));
            return doubled;
        });

        await runtime(() => { const r = window.CodeXRAgentFlowRuntime; r.setRealTime(false); r.setSpeed(1); });
        const fixed = await measureGaps(scene, from, 3);
        await evidence.check('Real time off, 1x: every step takes the fixed 0.9 s, whatever the recorded gaps', () => {
            assert.ok(close(fixed, [900, 900, 900]), describe(fixed));
            return fixed;
        });

        await runtime(() => { const r = window.CodeXRAgentFlowRuntime; r.setRealTime(true); r.setSpeed(1); });
        await scene.camera('panel');
        await evidence.shot(scene.page, 'speed-row', 'Controller panel: Real time on (green) and the 1x multiplier selected');
        const state = await scene.state();
        await evidence.check('The scene reports Real time on at 1x, and no page error happened', () => {
            assert.equal(state.realTime, true);
            assert.equal(state.speed, 1);
            assert.deepEqual(scene.errors(), []);
        });
        await scene.camera('overview');
    },
};
