// Epic #584 (AI IDE study round 2): what an agent chat shows from the newer ACP
// updates, driven by a scripted ACP agent (acceptance/lib/aiIdeTrendsAgent.mjs)
// saved as a custom agent through the IDE's own consent dialog. The agent's
// wire is fixed; everything on the IDE's side (capabilities, mapping, chat,
// checkpoint, scene refresh, metric delta, Changes review) is the real product.
//   #586 suggested next prompts (agent + Code-XR chips), #587 subagents strip,
//   #588 compaction divider + low-context warning, #589 turn rail,
//   #590 REVIEW.md guidelines in the Changes review.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ideLayerUnavailable } from './ideSession.mjs';
import { REPO_ROOT } from '../../lib/project.mjs';
import {
    CRASH_HOOK, clickInWindow, dialogWindows, launchIsolated, skipLaunchAnimation, sleep, waitAnalysisReady,
} from '../../lib/overnightHelpers.mjs';

const AGENT = path.join(path.dirname(CRASH_HOOK), 'aiIdeTrendsAgent.mjs');
const CHAT = '[data-testid="af-chat"]';

/** Runs IDE unit test files with the TAP reporter (Node 24's default reporter is spec) and returns the counts. */
function unitTests(names) {
    const files = names.map((name) => path.join('apps', 'ide', 'test', `${name}.test.ts`));
    const result = spawnSync(process.execPath, [
        '--import', pathToFileURL(path.join(REPO_ROOT, 'apps', 'ide', 'scripts', 'testCoreAlias.mjs')).href,
        '--test', '--test-reporter=tap', '--experimental-strip-types', '--no-warnings', ...files,
    ], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NODE_OPTIONS: '' } });
    const count = (label) => Number(new RegExp(`^# ${label} (\\d+)`, 'm').exec(result.stdout)?.[1] ?? NaN);
    assert.equal(result.status, 0, result.stdout.slice(-1500));
    assert.ok(count('pass') > 0 && count('fail') === 0, result.stdout.slice(-800));
    return { pass: count('pass'), fail: count('fail'), files };
}

export default {
    id: 'ide-ai-ide-trends',
    title: 'IDE: suggested prompts, subagents, compaction, low-context warning, turn rail and REVIEW.md from a scripted ACP agent',
    layer: 'ide',
    issues: [586, 587, 588, 589, 590],
    manual: [
        { name: 'The same with Claude Code (claude-agent-acp 0.115) and Codex on a real account, on Windows and macOS', why: 'no agent accounts here and the IDE layer runs on Linux only; the scripted agent sends the same ACP updates', issues: [586, 587, 588, 589, 590] },
        { name: 'Whether Claude Code actually sends prompt suggestions and subagent sessions over ACP today', why: 'depends on the adapter version and the agent; the IDE feature-detects them', issues: [586, 587] },
        { name: 'VS Code: "Code-XR: Suggest Next Prompts" and "Code-XR: Open Review Guidelines for Changed Files" from the palette', why: 'the extension commands are unit-tested here, not driven in a VS Code window', issues: [586, 590] },
        { name: 'Taste: the chips, the strip, the divider and the rail look right in light and dark themes', why: 'a judgement, not a check', issues: [586, 587, 588, 589] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ai-trends-')), 'agent.log');
        const { ide } = await launchIsolated();
        try {
            await waitAnalysisReady(ide);
            await skipLaunchAnimation(ide);
            await ide.trustFolder();
            await ide.exec(() => document.querySelectorAll('.notification-close').forEach((button) => button.click()));

            await ide.exec((node, script, file) => {
                window.__acceptanceAgent = null;
                window.codexr.agentSessions.saveCustomAgent({ name: 'Scripted agent', command: node, args: [script, file], description: 'Acceptance: newer ACP updates' })
                    .then((agent) => { window.__acceptanceAgent = agent; }, (error) => { window.__acceptanceAgent = { error: String(error) }; });
                return true;
            }, process.execPath, AGENT, log);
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

            const send = async (text, count) => {
                await ide.exec((value) => {
                    const input = document.querySelector('[data-testid="af-input"]');
                    input.value = value;
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    document.querySelector('[data-testid="af-send"]').click();
                    return true;
                }, text);
                await ide.waitFor((n) => document.querySelectorAll('[data-testid="af-metric-delta"]').length >= n, { timeout: 90000, interval: 500, what: `metric delta ${count}`, args: [count] });
                await sleep(800);
            };

            await send('Add request routing to backend/__init__.py', 1);
            const wire = fs.readFileSync(log, 'utf8');
            await evidence.check('The IDE tells the agent it understands subagents, prompt suggestions and compaction (initialize)', () => {
                const caps = JSON.parse(/initialize (.*)/.exec(wire)[1]);
                assert.deepEqual(caps.subagents, {});
                assert.deepEqual(caps.session?.promptSuggestions, {});
                assert.deepEqual(caps.session?.compaction, {});
                return caps;
            }, { issues: [586, 587, 588] });

            const view = await ide.exec((chat) => {
                const root = document.querySelector(chat);
                const visible = (node) => Boolean(node && !node.hidden && node.getClientRects().length);
                const strip = root.querySelector('[data-testid="af-subagents"]');
                return {
                    stripVisible: visible(strip),
                    rows: [...root.querySelectorAll('[data-testid="af-subagent"]')].map((row) => ({ text: row.innerText.replace(/\s+/g, ' ').trim(), state: row.querySelector('[data-testid="af-subagent-state"]')?.textContent.trim(), stop: visible(row.querySelector('[data-testid="af-subagent-stop"]')) })),
                    childLeak: root.innerText.includes('CHILD TEXT THAT MUST NOT SHOW'),
                    compaction: [...root.querySelectorAll('[data-testid="af-compaction"]')].map((node) => node.innerText.replace(/\s+/g, ' ').trim()),
                    compactionSummary: root.querySelector('[data-testid="af-compaction-summary"]')?.textContent.replace(/\s+/g, ' ').trim(),
                    usage: { text: root.querySelector('[data-testid="af-chat-usage"]')?.textContent.trim(), low: root.querySelector('[data-testid="af-chat-usage"]')?.classList.contains('is-low'), title: root.querySelector('[data-testid="af-chat-usage"]')?.title },
                    suggestionsVisible: visible(root.querySelector('[data-testid="af-suggestions"]')),
                    chips: [...root.querySelectorAll('[data-testid="af-suggestion"]')].map((chip) => ({ source: chip.dataset.source, text: chip.innerText.replace(/\s+/g, ' ').trim() })),
                    users: root.querySelectorAll('[data-testid="af-user"]').length,
                };
            }, CHAT);
            evidence.note(`Chat after turn 1: ${JSON.stringify(view)}`);

            await evidence.check('#587: the subagents strip lists both children with their state in words', () => {
                assert.equal(view.stripVisible, true);
                assert.equal(view.rows.length, 2, JSON.stringify(view.rows));
                assert.ok(view.rows.some((row) => /Explore the backend/.test(row.text)));
                assert.ok(view.rows.some((row) => /Write the tests/.test(row.text)));
                assert.ok(view.rows.every((row) => row.state && row.state.length > 2), JSON.stringify(view.rows));
                return view.rows;
            }, { issues: [587] });
            await evidence.check('#587: Stop appears only for the child that advertises cancel, and the child\'s own text stays out of the transcript', () => {
                assert.deepEqual(view.rows.map((row) => row.stop), [true, false]);
                assert.equal(view.childLeak, false);
            }, { issues: [587] });
            await evidence.check('#588: the compaction shows as a divider with its summary', () => {
                assert.equal(view.compaction.length, 1);
                assert.match(view.compaction[0], /compacted/i);
                assert.match(view.compactionSummary ?? view.compaction[0], /routing task/);
                return view.compaction[0];
            }, { issues: [588] });
            await evidence.check('#588: the context meter warns with 15 % of the window left', () => {
                assert.equal(view.usage.low, true, JSON.stringify(view.usage));
                assert.match(view.usage.text, /15\s?%/);
                return view.usage;
            }, { issues: [588] });
            await evidence.check('#586: the agent\'s suggestion and a Code-XR suggestion about route_request show as chips', () => {
                assert.equal(view.suggestionsVisible, true);
                const agentChip = view.chips.find((chip) => chip.source === 'agent');
                const codexrChip = view.chips.find((chip) => chip.source === 'codexr');
                assert.ok(agentChip && /Write unit tests for route_request/.test(agentChip.text), JSON.stringify(view.chips));
                assert.ok(codexrChip && /route_request/.test(codexrChip.text), JSON.stringify(view.chips));
                return view.chips;
            }, { issues: [586] });
            await ide.exec(() => document.querySelector('[data-testid="af-subagents"]').setAttribute('open', ''));
            await ide.exec((chat) => document.querySelector(`${chat} [data-testid="af-compaction"]`)?.scrollIntoView({ block: 'center' }), CHAT);
            await evidence.shot(ide.page(), 'turn1-chat', 'Turn 1: compaction divider, subagents strip (Stop only on the cancellable child), suggestion chips over the composer, context meter warning', { issues: [586, 587, 588] });

            await ide.exec((chat) => document.querySelector(`${chat} [data-testid="af-suggestion"][data-source="agent"]`).click(), CHAT);
            await sleep(500);
            await evidence.check('#586: clicking a chip fills the composer and sends nothing', async () => {
                const after = await ide.exec((chat) => ({ value: document.querySelector(`${chat} [data-testid="af-input"]`).value, users: document.querySelectorAll(`${chat} [data-testid="af-user"]`).length }), CHAT);
                assert.match(after.value, /Write unit tests for route_request/);
                assert.equal(after.users, view.users);
                return after.value;
            }, { issues: [586] });

            await ide.exec((chat) => document.querySelector(`${chat} [data-testid="af-subagent-stop"]`).click(), CHAT);
            await sleep(1000);
            await evidence.check('#587: Stop on a child sends session/cancel for that child only', () => {
                const cancels = fs.readFileSync(log, 'utf8').split('\n').filter((line) => line.startsWith('cancel '));
                assert.equal(cancels.length, 1, JSON.stringify(cancels));
                assert.match(cancels[0], /-explore$/);
                return cancels;
            }, { issues: [587] });

            // #590: the Changes review lists backend/REVIEW.md for backend/__init__.py.
            await ide.waitFor(() => [...document.querySelectorAll('[data-testid="af-chat"] [data-testid="af-chat-changes"]')].some((button) => button.offsetParent && !button.hidden), { timeout: 30000, what: 'the chat\'s Changes button' });
            await ide.exec(() => document.querySelector('[data-testid="af-chat"] [data-testid="af-chat-changes"]').click());
            const guidelines = await ide.waitFor(() => {
                const node = document.querySelector('[data-testid="af-review-guidelines"]');
                return node && !node.hidden && node.getClientRects().length ? node.innerText.replace(/\s+/g, ' ').trim() : null;
            }, { timeout: 20000, what: 'the review guidelines section' }).catch(() => null);
            await evidence.check('#590: the Changes review shows backend/REVIEW.md as the guidelines for the changed file, with Open', async () => {
                assert.ok(guidelines, 'no visible guidelines section');
                assert.match(guidelines, /backend\/REVIEW\.md/);
                const open = await ide.exec(() => Boolean(document.querySelector('[data-testid="af-review-guideline-open"]')));
                assert.equal(open, true);
                return guidelines;
            }, { issues: [590] });
            await evidence.shot(ide.page(), 'changes-guidelines', 'The Changes review with the "Review guidelines" section listing backend/REVIEW.md', { issues: [590] });
            await ide.exec(() => document.querySelector('[data-testid="af-review-guideline-open"]').click());
            await evidence.check('#590: Open shows REVIEW.md in the editor', async () => {
                const tab = await ide.waitFor(() => [...document.querySelectorAll('[role="tab"], .tab')].map((node) => node.textContent.trim()).find((name) => /REVIEW\.md/.test(name)) ?? null, { timeout: 15000, what: 'the REVIEW.md tab' }).catch(() => null);
                assert.ok(tab, 'no REVIEW.md tab');
                return tab;
            }, { issues: [590] });

            // Back to the chat for turn 2, then the rail.
            await ide.exec(() => document.querySelector('[data-testid="af-session"]').click());
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-input"]')?.offsetParent), { timeout: 10000, what: 'the chat composer again' });
            await send('Add a small helper', 2);
            const rail = await ide.exec(() => {
                const node = document.querySelector('[data-testid="af-turn-rail"]');
                return {
                    visible: Boolean(node && !node.hidden && node.getClientRects().length),
                    marks: [...document.querySelectorAll('[data-testid="af-turn-mark"]')].map((mark) => ({ tone: mark.dataset.tone, label: mark.getAttribute('aria-label') })),
                };
            });
            evidence.note(`Rail: ${JSON.stringify(rail)}`);
            await evidence.check('#589: the rail shows one mark per turn; turn 1 (complexity up) is "worse", turn 2 is not, and each says so in words', () => {
                assert.equal(rail.visible, true);
                assert.equal(rail.marks.length, 2);
                assert.equal(rail.marks[0].tone, 'worse', JSON.stringify(rail.marks));
                assert.notEqual(rail.marks[1].tone, 'worse');
                assert.ok(rail.marks.every((mark) => mark.label && /Turn \d/.test(mark.label)), JSON.stringify(rail.marks));
                return rail.marks;
            }, { issues: [589] });
            await evidence.check('#586: a new prompt withdrew the agent\'s earlier suggestion', async () => {
                const chips = await ide.exec(() => [...document.querySelectorAll('[data-testid="af-suggestion"][data-source="agent"]')].length);
                assert.equal(chips, 0);
            }, { issues: [586] });
            await evidence.shot(ide.page(), 'turn-rail', 'Two turns: the rail beside the transcript, turn 1 marked worse (triangle), turn 2 neutral', { issues: [589] });
            await ide.exec(() => document.querySelector('[data-testid="af-turn-mark"]').click());
            await sleep(600);
            await evidence.check('#589: clicking a mark brings that turn\'s message into view and focuses it', async () => {
                const focused = await ide.exec(() => { const node = document.activeElement; return node?.closest?.('[data-testid="af-user"]') ? node.closest('[data-testid="af-user"]').innerText.slice(0, 60) : null; });
                assert.match(focused ?? '', /request routing/);
                return focused;
            }, { issues: [589] });
            await evidence.check('Unit tests of the five stories pass', () => unitTests(['agentSubagents', 'promptSuggestions', 'turnRail']));
        } finally {
            await ide.close();
        }
    },
};
