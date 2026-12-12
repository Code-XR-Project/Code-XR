// #950 (M10, epic #941): automations in the real IDE window. A scripted ACP
// agent (acceptance/lib/automationsAgent.mjs) is saved as a custom agent
// through the IDE's own consent dialog; an automation with a complexity
// threshold is created in the Automations view as a person would (its form);
// a commit made in the demo lab with git pushes a new function over the
// threshold; the IDE notices HEAD move, measures both sides of the commit with
// the real Python backend, opens a chat with the filled prompt and logs the run.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { DEMO_AUTHOR } from '../../fixtures/createDemoLab.mjs';
import { CRASH_HOOK, assertUnitTests, clickInWindow, dialogWindows, launchIsolated, skipLaunchAnimation, sleep, waitAnalysisReady } from '../../lib/overnightHelpers.mjs';
import { closeToasts, runCommand, setWindowSize } from '../../lib/agentchatHelpers.mjs';

const AGENT = path.join(path.dirname(CRASH_HOOK), 'automationsAgent.mjs');
const VIEW = '[data-testid="ax-view"]';
const THRESHOLD = 10;

/** Before a shot: no toasts over the view, and the live-analysis column hidden so the tab gets the room. */
async function tidy(ide) {
    await closeToasts(ide);
    if (!await ide.exec(() => Boolean(document.querySelector('.dock-hidden')))) {
        await runCommand(ide, 'Toggle Live Analysis Column');
    }
    await sleep(500);
}

/** Fills the Automations form as a person would: the field, then the event the form listens to. */
function fillForm(values) {
    const form = document.querySelector('[data-testid="ax-form"]');
    const set = (testId, value, event = 'input') => {
        const control = form.querySelector(`[data-testid="${testId}"]`);
        control.value = value;
        control.dispatchEvent(new Event(event, { bubbles: true }));
    };
    set('ax-name', values.name);
    set('ax-kind', values.kind, 'change');
    set('ax-metric', values.metric, 'change');
    set('ax-threshold', values.threshold);
    set('ax-agent', values.agent, 'change');
    return form.querySelector('[data-testid="ax-prompt"]').value;
}

function viewState() {
    const root = document.querySelector('[data-testid="ax-view"]');
    if (!root) { return null; }
    return {
        items: [...root.querySelectorAll('[data-testid="ax-item"]')].map((item) => ({
            text: item.innerText.replace(/\s+/g, ' ').trim(),
            trigger: item.querySelector('[data-testid="ax-trigger"]')?.textContent,
            actions: [...item.querySelectorAll('.ax-actions button')].map((button) => button.textContent.trim()),
            runs: [...item.querySelectorAll('.ax-run')].map((run) => ({ outcome: run.dataset.outcome, text: run.innerText.replace(/\s+/g, ' ').trim(), chat: Boolean(run.querySelector('[data-testid="ax-open-chat"]')) })),
        })),
        whileOpen: root.querySelector('[data-testid="ax-while-open"]')?.textContent ?? '',
    };
}

export default {
    id: 'ide-morning-automations',
    title: 'IDE: an automation with a complexity threshold fires on a commit in the demo lab and opens a chat with a scripted ACP agent',
    layer: 'ide',
    issues: [950],
    manual: [
        { name: 'The same run with Claude Code on a real account (the prompt lands in a Claude Code chat, permissions asked in the chat)', why: 'no agent account here; the scripted agent speaks the same ACP', issues: [950] },
        { name: 'Schedules on the wall clock (every N minutes, daily at a time) in a long-running window', why: 'the schedule maths and the one-run-at-a-time rule are unit-tested with a fake clock; waiting real minutes is left to a person', issues: [950] },
        { name: 'VS Code: a commit that crosses a threshold set in `codeXR.automations.metricThresholds` shows the notification with Copy prompt / Open in Claude Code chat', why: 'the extension is not driven in a VS Code window here; its rules are the shared core, unit-tested', issues: [950] },
        { name: 'Taste: the Automations view in light and dark', why: 'a judgement, not a check', issues: [950] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        await evidence.check('Unit tests: the shared trigger engine (fake clock) and the IDE service (real git) pass', () => assertUnitTests(['automations']), { issues: [950] });

        const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-automations-')), 'agent.log');
        const { ide, project } = await launchIsolated({ settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark' } });
        try {
            await waitAnalysisReady(ide);
            await skipLaunchAnimation(ide);
            await ide.trustFolder().catch(() => undefined);
            await setWindowSize(ide, 1600, 1000).catch(() => undefined);
            await closeToasts(ide).catch(() => undefined);

            // The scripted agent, saved through the IDE's consent dialog.
            await ide.exec((node, script, file) => {
                window.__acceptanceAgent = null;
                window.codexr.agentSessions.saveCustomAgent({ name: 'Scripted reviewer', command: node, args: [script, file], description: 'Acceptance: automations' })
                    .then((agent) => { window.__acceptanceAgent = agent; }, (error) => { window.__acceptanceAgent = { error: String(error) }; });
                return true;
            }, process.execPath, AGENT, log);
            let dialog;
            for (let i = 0; i < 40 && !(dialog = dialogWindows(ide).find((window) => window.name === 'Add coding agent')); i += 1) { await sleep(250); }
            assert.ok(dialog, 'no consent dialog');
            clickInWindow(ide, dialog.id, 0.25, 16);
            const agent = await ide.waitFor(() => window.__acceptanceAgent, { timeout: 10000, what: 'the saved agent' });
            assert.ok(agent.ref, JSON.stringify(agent));

            // The Automations view from the Chats view's button.
            await ide.exec(() => document.querySelector('[data-testid="af-open-automations"]')?.click());
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="ax-view"]')?.offsetParent), { timeout: 15000, what: 'the Automations view' });
            await ide.exec(() => document.querySelector('[data-testid="af-dock-hide"]')?.click());
            await sleep(600);
            await tidy(ide); await evidence.shot(ide.page(), 'empty-dark', 'The Automations tab before any automation (dark)', { issues: [950] });

            await ide.exec(() => document.querySelector('[data-testid="ax-new"]').click());
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="ax-form"]')), { timeout: 5000, what: 'the form' });
            await ide.waitFor((ref) => [...document.querySelectorAll('[data-testid="ax-agent"] option')].some((option) => option.value === ref), { timeout: 10000, what: 'the agent in the form', args: [agent.ref] });
            const prompt = await ide.exec(fillForm, { name: 'Complexity watch', kind: 'metric', metric: 'complexity', threshold: String(THRESHOLD), agent: agent.ref });
            await sleep(400);
            await tidy(ide); await evidence.shot(ide.page(), 'form-dark', 'Creating an automation: metric threshold after a commit, the scripted agent, a new chat each run (dark)', { issues: [950] });
            await evidence.check('The form offers the metric trigger with the default prompt and its placeholders', () => {
                assert.match(prompt, /\{commit\}/);
                assert.match(prompt, /\{metric\}/);
                assert.match(prompt, /\{functions\}/);
            }, { issues: [950] });
            await ide.exec(() => document.querySelector('[data-testid="ax-save"]').click());
            await ide.waitFor(() => document.querySelectorAll('[data-testid="ax-item"]').length === 1 && !document.querySelector('[data-testid="ax-form"]'), { timeout: 10000, what: 'the saved automation' });
            const listed = await ide.exec(viewState);
            await evidence.check('The list shows name, trigger, agent, last and next run, and Run now / Pause / Edit / Delete; the view says it runs only while the IDE is open', () => {
                const item = listed.items[0];
                assert.match(item.text, /Complexity watch/);
                assert.equal(item.trigger, `After a commit: a function’s complexity above ${THRESHOLD}`);
                assert.match(item.text, /Scripted reviewer/);
                assert.match(item.text, /Last run Never/);
                assert.match(item.text, /Next run On the next commit/);
                assert.deepEqual(item.actions, ['Run now', 'Pause', 'Edit', 'Delete']);
                assert.match(listed.whileOpen, /only while Code-XR IDE is open/);
                return item.text;
            }, { issues: [950] });
            const stored = fs.readdirSync(path.join(ide.userData, 'automations'));
            await evidence.check('Stored in the IDE\'s user data, not in the repository', () => {
                assert.equal(stored.length, 1);
                assert.equal(fs.existsSync(path.join(project.root, '.codexr', 'automations.json')), false);
                assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: project.root, encoding: 'utf8' }).includes('automation'), false);
                return stored;
            }, { issues: [950] });

            // A commit in the demo lab that adds a function with 13 paths (complexity above 10).
            await sleep(3500);
            const file = path.join(project.root, 'backend', '__init__.py');
            const branches = Array.from({ length: 12 }, (_, i) => `    if value == ${i}:\n        return ${i}\n`).join('');
            fs.appendFileSync(file, `\n\ndef route_request(value):\n${branches}    return -1\n`);
            const env = { ...process.env, GIT_AUTHOR_NAME: DEMO_AUTHOR.name, GIT_AUTHOR_EMAIL: DEMO_AUTHOR.email, GIT_COMMITTER_NAME: DEMO_AUTHOR.name, GIT_COMMITTER_EMAIL: DEMO_AUTHOR.email };
            execFileSync('git', ['commit', '-q', '-am', 'Add request routing'], { cwd: project.root, env });
            const sha = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: project.root, encoding: 'utf8' }).trim();

            const snapshot = await ide.waitFor(async () => {
                const next = await window.codexr.automations.list();
                const run = next.items[0]?.runs[0];
                return run && run.outcome !== 'running' && run.outcome !== 'skipped' ? next : null;
            }, { timeout: 120000, interval: 1000, what: 'the automation run to end' });
            const run = snapshot.items[0].runs[0];
            evidence.note(`Run: ${JSON.stringify(run)}`);
            await evidence.check('The commit fired the automation once, the run ended Done and links its chat', () => {
                assert.equal(snapshot.items[0].runs.length, 1);
                assert.equal(run.outcome, 'done', JSON.stringify(run));
                assert.ok(run.chatId);
                assert.equal(run.reason, `Commit ${sha} Add request routing: Function cyclomatic complexity above ${THRESHOLD}`);
                return run.reason;
            }, { issues: [950] });
            const sent = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
            await evidence.check('The agent got the prompt with {commit}, {metric} and {functions} filled from the real measurement', () => {
                assert.equal(sent.length, 1);
                assert.match(sent[0].prompt, new RegExp(`^Commit ${sha} Add request routing crossed a Code-XR threshold: Function cyclomatic complexity above ${THRESHOLD}\\.`));
                assert.match(sent[0].prompt, /- `route_request\(\)` in `backend\/__init__\.py` \(line \d+\): cyclomatic complexity 1[0-9] \(new function\)/);
                assert.doesNotMatch(sent[0].prompt, /\{(files|functions|metric|commit)\}/);
                return sent[0].prompt;
            }, { issues: [950] });

            await ide.exec(() => document.querySelector('[data-testid="ax-log"]').open = true);
            await sleep(500);
            const logged = await ide.exec(viewState);
            await evidence.check('The run log lists the run with its outcome and an Open chat link', () => {
                const entry = logged.items[0].runs[0];
                assert.equal(entry.outcome, 'done');
                assert.equal(entry.chat, true);
                assert.match(entry.text, /Done/);
                return entry.text;
            }, { issues: [950] });
            await tidy(ide); await evidence.shot(ide.page(), 'run-log-dark', 'After the commit: the run log with the commit, the outcome and Open chat (dark)', { issues: [950] });

            await ide.exec(() => document.querySelector('[data-testid="ax-open-chat"]').click());
            await ide.waitFor(() => /Reviewed\. Commit/.test(document.querySelector('[data-testid="af-chat"]')?.innerText ?? ''), { timeout: 15000, what: 'the chat the automation opened' });
            await sleep(800);
            const chatTitle = await ide.exec(() => document.querySelector('[data-testid="af-session"].is-active, [data-testid="af-session"][aria-selected="true"]')?.innerText ?? [...document.querySelectorAll('[data-testid="af-session"]')].map((row) => row.innerText).join(' | '));
            await evidence.check('Open chat shows the chat the automation started, titled after it, with the prompt and the agent\'s answer', () => {
                assert.match(chatTitle, /Complexity watch/);
            }, { issues: [950] });
            await tidy(ide); await evidence.shot(ide.page(), 'chat-dark', 'The chat the automation opened: the filled prompt and the scripted agent\'s answer (dark)', { issues: [950] });

            // Light theme.
            await ide.exec(() => window.codexr.settings.update('user', 'workbench.colorTheme', 'light'));
            await sleep(1200);
            await tidy(ide); await evidence.shot(ide.page(), 'chat-light', 'The same chat (light)', { issues: [950] });
            await ide.exec(() => document.querySelector('[data-testid="af-open-automations"]')?.click());
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="ax-view"]')?.offsetParent), { timeout: 15000, what: 'the Automations view again' });
            await ide.exec(() => { const details = document.querySelector('[data-testid="ax-log"]'); if (details) { details.open = true; } });
            await sleep(800);
            await tidy(ide); await evidence.shot(ide.page(), 'run-log-light', 'The Automations tab with the run log (light)', { issues: [950] });

            await ide.exec(() => document.querySelector('[data-testid="ax-pause"]').click());
            await ide.waitFor(() => document.querySelector('[data-testid="ax-item"]')?.dataset.paused === 'true', { timeout: 5000, what: 'the paused automation' });
            await sleep(400);
            await tidy(ide); await evidence.shot(ide.page(), 'paused-light', 'Paused: no next run, Resume offered (light)', { issues: [950] });
            const paused = await ide.exec(viewState);
            await evidence.check('Pause shows Paused, no next run and Resume', () => {
                assert.match(paused.items[0].text, /Paused/);
                assert.match(paused.items[0].text, /Next run –/);
                assert.ok(paused.items[0].actions.includes('Resume'));
            }, { issues: [950] });
        } finally {
            await ide.close();
        }
    },
};
