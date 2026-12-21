// Morning 12-Dec (epic #941), M3 #944 and M4 #945, driven in the real Tauri
// window with a scripted ACP agent (acceptance/lib/morningContextAgent.mjs)
// saved through the IDE's own consent dialog.
//   #945: Project instructions > "Draft with agent" for the missing AGENTS.md
//         opens a new chat whose composer holds the message with the Code-XR
//         brief, unsent and editable; once sent, the agent writes AGENTS.md
//         with its own edit tool and the change is in the Changes review.
//   #944: the chat's context meter opens the context inspector: the window
//         use, the instruction files (sizes as estimates, AGENTS.md flagged),
//         the MCP servers of the session and the last message's attachments;
//         a file opens in the editor. Dark and light theme.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import {
    CRASH_HOOK, clickInWindow, dialogWindows, launchIsolated, skipLaunchAnimation, sleep, waitAnalysisReady,
} from '../../lib/overnightHelpers.mjs';

const AGENT = path.join(path.dirname(CRASH_HOOK), 'morningContextAgent.mjs');
const CHAT = '[data-testid="af-chat"]';
const ISSUES = [944, 945];

export default {
    id: 'ide-morning-context',
    title: 'IDE: context inspector behind the context meter (#944) and drafting AGENTS.md with the agent from the Code-XR brief (#945)',
    layer: 'ide',
    issues: ISSUES,
    manual: [
        { name: 'The same with Claude Code and Codex on a real account, on Windows and macOS (CLAUDE.md drafting needs Claude Code installed)', why: 'no agent accounts here and the IDE layer runs on Linux only; the scripted agent speaks the same ACP', issues: ISSUES },
        { name: 'VS Code: "Code-XR: Show Agent Context Files" and "Code-XR: Draft AGENTS.md with an Agent" from the palette', why: 'the extension commands are unit-tested here, not driven in a VS Code window', issues: ISSUES },
        { name: 'Taste: the popover and the draft buttons look right in light and dark themes', why: 'a judgement, not a check', issues: ISSUES },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-morning-context-')), 'agent.log');
        const project = new DemoProject(scratchDir('morning-context'));
        fs.writeFileSync(project.abs('CLAUDE.md'), '# CLAUDE.md\n\n@AGENTS.md\n\nRun `python -m pytest` before saying a change is done.\n');
        fs.mkdirSync(project.abs('.claude/rules'), { recursive: true });
        fs.writeFileSync(project.abs('.claude/rules/python-style.md'), '# Python style\n\n- Type hints on public functions.\n- Keep functions under complexity 10.\n'.repeat(6));
        fs.mkdirSync(project.abs('.cursor/rules'), { recursive: true });
        fs.writeFileSync(project.abs('.cursor/rules/backend.mdc'), '---\ndescription: Backend rules\nglobs: backend/**\n---\nUse the models in backend/models.\n');
        const { ide } = await launchIsolated({ project, settings: { 'workbench.colorTheme': 'dark', 'workbench.welcomeTour': false, 'workbench.startupAnimation': false } });
        const setTheme = (theme) => ide.exec((value) => window.codexr.settings.update('user', 'workbench.colorTheme', value).then(() => true), theme);
        try {
            await waitAnalysisReady(ide);
            await skipLaunchAnimation(ide);
            await ide.trustFolder();
            await ide.exec(() => document.querySelectorAll('.notification-close').forEach((button) => button.click()));

            await ide.exec((node, script, file) => {
                window.__acceptanceAgent = null;
                window.codexr.agentSessions.saveCustomAgent({ name: 'Scripted agent', command: node, args: [script, file], description: 'Acceptance: context and AGENTS.md' })
                    .then((agent) => { window.__acceptanceAgent = agent; }, (error) => { window.__acceptanceAgent = { error: String(error) }; });
                return true;
            }, process.execPath, AGENT, log);
            let dialog;
            for (let i = 0; i < 40 && !(dialog = dialogWindows(ide).find((window) => window.name === 'Add coding agent')); i += 1) { await sleep(250); }
            assert.ok(dialog, 'no consent dialog');
            clickInWindow(ide, dialog.id, 0.25, 16);
            const agent = await ide.waitFor(() => window.__acceptanceAgent, { timeout: 10000, what: 'the saved agent' });
            assert.ok(agent.ref, JSON.stringify(agent));

            // ---- #945: Draft with agent ------------------------------------------------
            await ide.exec(() => {
                if (!document.querySelector('.af-instructions')?.offsetParent) {
                    document.querySelector('button[data-view="chats"]')?.click();
                }
                return true;
            });
            await ide.waitFor(() => Boolean(document.querySelector('.af-instructions')?.offsetParent), { timeout: 10000, what: 'the Chats column with Project instructions' });
            await ide.exec(() => {
                const section = document.querySelector('.af-instructions');
                section.open = true;
                section.scrollIntoView({ block: 'center' });
                document.querySelectorAll('.notification-close').forEach((button) => button.click());
                return true;
            });
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-instr-draft"][data-file="AGENTS.md"]')), { timeout: 15000, what: 'Draft with agent on AGENTS.md' });
            const buttons = await ide.exec(() => [...document.querySelectorAll('.af-instr')].map((row) => row.innerText.replace(/\s+/g, ' ').trim()));
            evidence.note(`Project instructions: ${JSON.stringify(buttons)}`);
            await evidence.check('#945: the instructions panel offers "Draft with agent" for the missing AGENTS.md (CLAUDE.md only with Claude Code installed)', () => {
                assert.ok(buttons.some((row) => /^AGENTS\.md.*Draft with agent/.test(row)), JSON.stringify(buttons));
                assert.ok(!buttons.some((row) => /^CLAUDE\.md.*with agent/.test(row)), 'CLAUDE.md is offered only when Claude Code is installed, and the scripted agent is not Claude Code');
                assert.ok(!buttons.some((row) => /^GEMINI\.md.*with agent/.test(row)), 'not for GEMINI.md');
            }, { issues: [945] });
            await evidence.shot(ide.page(), 'instructions-draft-button', 'Project instructions: "Draft with agent" on the missing AGENTS.md', { issues: [945] });

            await ide.exec(() => document.querySelector('[data-testid="af-instr-draft"][data-file="AGENTS.md"]').click());
            await ide.waitFor(() => (document.querySelector('[data-testid="af-chat"]:not([hidden]) [data-testid="af-input"]')?.value || '').includes('Code-XR brief'), { timeout: 20000, what: 'the drafted message in a new chat\'s composer' });
            const composer = await ide.exec((chat) => {
                const root = [...document.querySelectorAll(chat)].find((node) => node.offsetParent);
                return { value: root.querySelector('[data-testid="af-input"]').value, users: root.querySelectorAll('[data-testid="af-user"]').length };
            }, CHAT);
            evidence.note(`Composer:\n${composer.value}`);
            await evidence.check('#945: a new chat opens with the message in its composer, not sent: the task and a Code-XR brief with languages, hotspots, test folders and commands', () => {
                assert.equal(composer.users, 0, 'nothing was sent');
                assert.match(composer.value, /^Write AGENTS\.md at the root of this project/);
                assert.match(composer.value, /## Code-XR brief: codexr-demo-lab/);
                assert.match(composer.value, /Languages \(files\):\nPython \d+/);
                assert.match(composer.value, /Complexity hotspots[^\n]*:\n- backend\/[^\n]+max complexity \d+/);
                assert.match(composer.value, /Test folders:/);
                assert.match(composer.value, /Build and test commands/);
            }, { issues: [945] });
            await ide.exec((chat) => {
                const input = [...document.querySelectorAll(chat)].find((node) => node.offsetParent).querySelector('[data-testid="af-input"]');
                const at = input.value.indexOf('## Code-XR brief');
                input.focus();
                input.setSelectionRange(at, at);
                input.scrollTop = Math.max(0, input.scrollHeight * (at / input.value.length) - 40);
                document.querySelectorAll('.notification-close').forEach((button) => button.click());
                return true;
            }, CHAT);
            await evidence.shot(ide.page(), 'draft-composer-dark', 'Dark: the new chat with the drafting message and the Code-XR brief in the composer, editable and unsent', { issues: [945] });
            await setTheme('light');
            await sleep(600);
            await evidence.shot(ide.page(), 'draft-composer-light', 'Light: the same drafting message in the composer', { issues: [945] });
            await setTheme('dark');

            // The person edits the brief, then sends.
            await ide.exec((chat) => {
                const root = [...document.querySelectorAll(chat)].find((node) => node.offsetParent);
                const input = root.querySelector('[data-testid="af-input"]');
                input.value = `${input.value}\n- Note from the person: the frontend is plain JavaScript.`;
                input.dispatchEvent(new Event('input', { bubbles: true }));
                root.querySelector('[data-testid="af-send"]').click();
                return true;
            }, CHAT);
            await ide.waitFor(() => [...document.querySelectorAll('[data-testid="af-chat"] [data-testid="af-chat-changes"]')].some((button) => button.offsetParent && !button.hidden), { timeout: 60000, what: 'the chat\'s Changes button' });
            const sent = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
            await evidence.check('#945: the agent got the edited message and wrote AGENTS.md with its own tool; the change waits in the Changes review', () => {
                const first = sent.find((entry) => entry.turn === 1);
                assert.ok(first, JSON.stringify(sent));
                assert.match(first.message, /Note from the person: the frontend is plain JavaScript\./);
                assert.ok(fs.existsSync(project.abs('AGENTS.md')));
            }, { issues: [945] });
            const session = await ide.exec(() => [...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent)?.dataset.session);
            assert.ok(session, 'the drafting chat');
            await ide.exec(() => document.querySelector('[data-testid="af-chat"] [data-testid="af-chat-changes"]:not([hidden])').click());
            await ide.waitFor(() => /AGENTS\.md/.test(document.querySelector('[data-testid="af-changes"]')?.innerText || document.body.innerText), { timeout: 15000, what: 'AGENTS.md in the Changes review' });
            await sleep(800);
            await evidence.shot(ide.page(), 'draft-review', 'The agent wrote AGENTS.md with its edit tool: it is in the Changes review like any edit', { issues: [945] });

            // ---- #944: the context inspector -------------------------------------------
            const prompted = await ide.exec((id) => window.codexr.agentSessions.prompt(id, 'Check these against the rules', [{ kind: 'file', path: 'backend/models/book.py' }, { kind: 'context', context: 'hotspots' }]).then(() => 'ok', (error) => String(error?.message ?? error)), session);
            assert.equal(prompted, 'ok', prompted);
            await ide.exec((id) => document.querySelector(`[data-testid="af-session"][data-session="${id}"]`)?.click() ?? true, session);
            await ide.waitFor((id) => Boolean([...document.querySelectorAll(`[data-testid="af-chat"][data-session="${id}"] [data-testid="af-chat-usage"]`)].find((node) => node.offsetParent)), { timeout: 15000, what: 'the context meter', args: [session] });
            const openInspector = async () => {
                await ide.exec((id) => {
                    const meter = [...document.querySelectorAll(`[data-testid="af-chat"][data-session="${id}"] [data-testid="af-chat-usage"]`)].find((node) => node.offsetParent);
                    meter.focus();
                    meter.click();
                    return true;
                }, session);
                await ide.waitFor(() => document.querySelectorAll('[data-testid="af-context-inspector"]:not([hidden]) [data-testid="af-context-file"]').length >= 4, { timeout: 15000, what: 'the context inspector with its files' });
                await sleep(500);
            };
            await openInspector();
            const view = await ide.exec(() => {
                const pop = document.querySelector('[data-testid="af-context-inspector"]:not([hidden])');
                const text = (selector) => [...pop.querySelectorAll(selector)].map((node) => node.innerText.replace(/\s+/g, ' ').trim());
                return {
                    focusInside: pop.contains(document.activeElement),
                    role: pop.getAttribute('role'),
                    usage: text('[data-testid="af-context-usage"]')[0],
                    files: [...pop.querySelectorAll('[data-testid="af-context-file"]')].map((node) => ({ text: node.innerText.replace(/\s+/g, ' ').trim(), oversize: node.dataset.oversize })),
                    reasons: text('[data-testid="af-context-oversize"]'),
                    estimate: text('[data-testid="af-context-estimate"]')[0],
                    mcp: text('[data-testid="af-context-mcp-server"]'),
                    attachments: text('[data-testid="af-context-attachment"]'),
                };
            });
            evidence.note(`Inspector: ${JSON.stringify(view)}`);
            await evidence.check('#944: clicking the context meter opens the inspector: window use, then the instruction files with estimated sizes', () => {
                assert.equal(view.role, 'dialog');
                assert.equal(view.focusInside, true, 'focus moves into the popover');
                assert.match(view.usage, /of 200,000 tokens used/);
                const names = view.files.map((file) => file.text.split(' ')[0]);
                assert.deepEqual(names, ['CLAUDE.md', 'AGENTS.md', '.claude/rules/python-style.md', '.cursor/rules/backend.mdc']);
                assert.ok(view.files.every((file) => /~[\d.]+k? tokens/.test(file.text)), JSON.stringify(view.files));
            }, { issues: [944] });
            await evidence.check('#944: AGENTS.md is flagged over 5,000 estimated tokens with a short reason, and the sizes are labelled as estimates', () => {
                assert.deepEqual(view.files.map((file) => file.oversize), ['false', 'true', 'false', 'false']);
                assert.equal(view.reasons.length, 1);
                assert.match(view.reasons[0], /Over 5,000 estimated tokens/);
                assert.match(view.estimate, /estimates \(characters \/ 4\), not the agent's own count/);
            }, { issues: [944] });
            await evidence.check('#944: the MCP servers passed to the session and the attachments of the last message', () => {
                assert.ok(view.mcp.some((row) => /^code-xr stdio$/.test(row)), JSON.stringify(view.mcp));
                assert.deepEqual(view.attachments, ['backend/models/book.py', '@hotspots']);
            }, { issues: [944] });
            await evidence.shot(ide.page(), 'inspector-dark', 'Dark: the context inspector under the context meter, AGENTS.md flagged', { issues: [944] });

            await ide.keys('Escape');
            const closed = await ide.exec((id) => ({ hidden: document.querySelector('[data-testid="af-context-inspector"]')?.hidden, focus: document.activeElement?.dataset?.testid, chat: document.activeElement?.closest('[data-testid="af-chat"]')?.dataset.session }), session);
            await evidence.check('#944: Esc closes the inspector and gives the focus back to the meter (keyboard reachable)', () => {
                assert.equal(closed.hidden, true);
                assert.equal(closed.focus, 'af-chat-usage');
                assert.equal(closed.chat, session);
            }, { issues: [944] });

            await setTheme('light');
            await sleep(600);
            await openInspector();
            await evidence.shot(ide.page(), 'inspector-light', 'Light: the context inspector', { issues: [944] });
            await ide.exec(() => {
                const row = [...document.querySelectorAll('[data-testid="af-context-inspector"]:not([hidden]) [data-testid="af-context-file"]')].find((node) => node.innerText.includes('python-style.md'));
                row.click();
                return true;
            });
            await ide.waitFor(() => [...document.querySelectorAll('.tab, [role="tab"]')].some((tab) => /python-style\.md/.test(tab.textContent || '')), { timeout: 15000, what: 'python-style.md open in the editor' });
            await evidence.check('#944: a file of the inspector opens in the editor on click', async () => {
                assert.equal(await ide.exec(() => document.querySelector('[data-testid="af-context-inspector"]')?.hidden), true, 'the popover closes');
            }, { issues: [944] });
            await sleep(600);
            await evidence.shot(ide.page(), 'inspector-opened-file', 'Light: .claude/rules/python-style.md opened from the inspector', { issues: [944] });
        } finally {
            await setTheme('dark').catch(() => {});
            await ide.close();
        }
    },
};
