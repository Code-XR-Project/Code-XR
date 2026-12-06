// #513 (O11): a chat turn's metric delta says when it could not be measured
// on fresh data ("delta pending: <reason>") instead of reporting stale numbers.
// A scripted ACP agent (acceptance/lib/overnightFakeAgent.mjs, saved as a
// custom agent through the IDE's own consent dialog) edits a file in each
// turn; everything on the IDE's side (checkpoint, scene refresh, delta, chat)
// is the real product.
import assert from 'node:assert/strict';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import {
    CRASH_HOOK, assertUnitTests, clickInWindow, dialogWindows, launchIsolated, skipLaunchAnimation, sleep, waitAnalysisReady,
} from '../../lib/overnightHelpers.mjs';

const FAKE_AGENT = path.join(path.dirname(CRASH_HOOK), 'overnightFakeAgent.mjs');

const deltas = () => [...document.querySelectorAll('[data-testid="af-metric-delta"]')].map((node) => node.innerText.trim());

export default {
    id: 'ide-overnight-metric-delta',
    title: 'IDE: a chat turn\'s metric delta says "delta pending" with the reason when the data was not fresh',
    layer: 'ide',
    issues: [513, 577],
    manual: [
        { name: 'The "timeout" reason in a real chat (an analysis slower than the turn\'s wait)', why: 'not reproducible on the small demo lab; covered by metricDelta.test.ts', issues: [513] },
        { name: 'The same with Claude Code / Codex on Windows and macOS', why: 'no agent accounts here and the run covers Linux only; the scripted ACP agent goes through the same IDE path', issues: [513] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide } = await launchIsolated();
        try {
            await waitAnalysisReady(ide);
            await skipLaunchAnimation(ide);
            await ide.trustFolder();
            await ide.exec(() => document.querySelectorAll('.notification-close').forEach((button) => button.click()));

            // Add the scripted agent: the IDE asks for consent in a native dialog; the person presses Save Agent.
            await ide.exec((node, script) => {
                window.__acceptanceAgent = null;
                window.codexr.agentSessions.saveCustomAgent({ name: 'Scripted agent', command: node, args: [script], description: 'Acceptance: edits one file per turn' })
                    .then((agent) => { window.__acceptanceAgent = agent; }, (error) => { window.__acceptanceAgent = { error: String(error) }; });
                return true;
            }, process.execPath, FAKE_AGENT);
            let dialog;
            for (let i = 0; i < 40 && !(dialog = dialogWindows(ide).find((window) => window.name === 'Add coding agent')); i += 1) { await sleep(250); }
            assert.ok(dialog, 'no consent dialog');
            clickInWindow(ide, dialog.id, 0.25, 16);
            const agent = await ide.waitFor(() => window.__acceptanceAgent, { timeout: 10000, what: 'the saved agent' });
            assert.ok(agent.ref, JSON.stringify(agent));
            const session = await ide.exec((ref) => window.codexr.agentSessions.create(ref), agent.ref);
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-session"]')), { timeout: 10000, what: 'the chat in the list' });
            await ide.exec(() => document.querySelector('[data-testid="af-session"]').click());
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-input"]')?.offsetParent), { timeout: 10000, what: 'the chat composer' });

            const turn = async (text, count) => {
                await ide.exec((value) => {
                    const input = document.querySelector('[data-testid="af-input"]');
                    input.value = value;
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    document.querySelector('[data-testid="af-send"]').click();
                    return true;
                }, text);
                const list = await ide.waitFor((n) => { const all = [...document.querySelectorAll('[data-testid="af-metric-delta"]')]; return all.length >= n ? all.map((node) => node.innerText.trim()) : null; }, { timeout: 90000, interval: 500, what: `metric delta ${count}`, args: [count] });
                await ide.exec(() => { const all = document.querySelectorAll('[data-testid="af-metric-delta"]'); all[all.length - 1].scrollIntoView({ block: 'center' }); });
                return list[count - 1];
            };

            const fresh = await evidence.check('A turn measured on refreshed data shows real numbers (no "pending")', async () => {
                const text = await turn('Add a function to backend/__init__.py', 1);
                assert.match(text, /Functions \+1/);
                assert.doesNotMatch(text, /pending/i);
                return text;
            });
            const stored = await ide.exec((id) => window.codexr.agentSessions.get(id), session.id);
            const firstDelta = stored.items.find((item) => item.kind === 'turn-end')?.metricDelta;
            evidence.note(`First turn's stored delta summary: ${firstDelta?.summary} (files: ${JSON.stringify(firstDelta?.files?.map((file) => [file.path, file.status]))})`);
            await evidence.check('The edited file (backend/__init__.py, empty before) is changed in the turn\'s delta, not removed', () => {
                const file = firstDelta?.files?.find((entry) => entry.path === 'backend/__init__.py');
                assert.ok(file, `no backend/__init__.py in ${JSON.stringify(firstDelta?.files)}`);
                assert.equal(file.status, 'changed');
                return firstDelta.files.map((entry) => [entry.path, entry.status]);
            }, { issues: [577] });
            if (fresh) { await evidence.shot(ide.page(), 'delta-fresh', 'Turn 1, scene following changes: the turn\'s metrics with numbers'); }

            await ide.exec(() => window.codexr.analysis.setFollowsChanges(false));
            await evidence.check('With the scene not following changes, the turn says "delta pending: the scene is not following changes"', async () => {
                const text = await turn('Add another function', 2);
                assert.match(text, /delta pending: the scene is not following changes/);
                assert.doesNotMatch(text, /Functions \+|LOC/);
                return text;
            });
            await evidence.shot(ide.page(), 'delta-not-following', 'Turn 2, scene not following changes: "delta pending" with the reason, no numbers');

            await ide.exec(() => window.codexr.analysis.setFollowsChanges(true));
            await ide.exec(() => window.codexr.codexr.switchSceneMode('dependency-graph'));
            await ide.waitFor(() => document.querySelector('[data-testid="scene-status"]')?.dataset.state === 'paused', { timeout: 30000, what: 'the paused scene' });
            await evidence.check('With the dependency graph shown, the turn says "delta pending: the scene shows another analysis"', async () => {
                const text = await turn('And one more', 3);
                assert.match(text, /delta pending: the scene shows another analysis/);
                return text;
            });
            await evidence.shot(ide.page(), 'delta-paused', 'Turn 3, dependency graph shown: "delta pending" because the classic data was not refreshed');
            await evidence.check('MetricDeltaReport freshness and the pending text are unit-tested (metricDelta.test.ts)', () => assertUnitTests(['metricDelta']));
            evidence.note(`All deltas in the chat: ${JSON.stringify(await ide.exec(deltas))}`);
        } finally {
            await ide.close();
        }
    },
};
