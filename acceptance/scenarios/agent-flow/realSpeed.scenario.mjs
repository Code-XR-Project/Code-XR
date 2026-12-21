// #581: the replay runs at the pace the session ran live. Pace = timing x
// multiplier: "Real time" (on by default) makes each step wait the real gap
// since the previous one, and the multiplier (1x by default) scales it. The
// demo chat was replayed with 1.5 s between events, so its steps are 1.5 s
// apart or a multiple of it; with Real time off a step takes a fixed 0.9 s.
import assert from 'node:assert/strict';
import { demoSession } from './demoSession.mjs';

/** Plays from `from` and returns the wall-clock ms between the next `count` step changes. */
async function measureGaps(scene, from, count) {
    await scene.seek(from);
    return scene.page.evaluate(async ({ count }) => {
        const runtime = window.CodeXRAgentFlowRuntime;
        const gaps = [];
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
                if (skipped) { gaps.push(Math.round(now - lastAt)); }
                skipped = true;
                last = index;
                lastAt = now;
            }
        }
        runtime.pause();
        return gaps;
    }, { count });
}

const close = (measured, expected) => measured.length === expected.length
    && measured.every((gap, k) => Math.abs(gap - expected[k]) < Math.max(250, expected[k] * 0.12));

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
            assert.ok(close(real, recorded), `measured ${real.join(', ')} ms`);
            return real;
        });

        await runtime(() => window.CodeXRAgentFlowRuntime.setSpeed(2));
        const doubled = await measureGaps(scene, from, 3);
        const half = recorded.map((gap) => gap / 2);
        await evidence.check(`Real time x2 is twice as fast as the session ran (${half.join(', ')} ms)`, () => {
            assert.ok(close(doubled, half), `measured ${doubled.join(', ')} ms`);
            return doubled;
        });

        await runtime(() => { const r = window.CodeXRAgentFlowRuntime; r.setRealTime(false); r.setSpeed(1); });
        const fixed = await measureGaps(scene, from, 3);
        await evidence.check('Real time off, 1x: every step takes the fixed 0.9 s, whatever the recorded gaps', () => {
            assert.ok(close(fixed, [900, 900, 900]), `measured ${fixed.join(', ')} ms`);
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
