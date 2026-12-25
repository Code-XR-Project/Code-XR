// #953 (M13, morning 12-Dec, epic #941): two-way chat sync with the agent's
// own tool, per tool. Since #985 it is on by default; this scenario starts with it turned
// off to show the switch. The IDE's Claude Code preset is a scripted
// stand-in (acceptance/lib/chatSyncAgent.mjs) that keeps its sessions where
// Claude Code does: one JSONL file per session under
// `$CLAUDE_CONFIG_DIR/projects/<encoded folder>/`. The scenario plays the
// person's terminal: it writes a session there before the IDE starts and adds
// to one while the IDE runs, so the IDE only ever learns of it through the
// folder's timestamps and the agent's own `session/list` / `session/load`.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ideLayerUnavailable } from './ideSession.mjs';
import { DemoProject, REPO_ROOT, scratchDir } from '../../lib/project.mjs';
import { appendExchange, encodeProjectDir } from '../../lib/chatSyncAgent.mjs';
import { clickEl, closeToasts, newChat, sendPrompt, setWindowSize, transcript, waitForAssistant } from '../../lib/agentchatHelpers.mjs';
import { dialogWindows, launchIsolated, skipLaunchAnimation, sleep } from '../../lib/overnightHelpers.mjs';

const AGENT = path.join(REPO_ROOT, 'acceptance', 'lib', 'chatSyncAgent.mjs');
const REF = 'acp:claude';
const SESSION = '[data-testid="af-session"]';

/** The scripted agent installed as the Claude Code preset package of `profile`. */
function installScriptedClaude(profile) {
    const pkg = path.join(profile, 'agent-packages', 'node_modules', '@agentclientprotocol', 'claude-agent-acp');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@agentclientprotocol/claude-agent-acp', version: '0.117.1', bin: { 'claude-agent-acp': 'index.js' } }));
    fs.writeFileSync(path.join(pkg, 'index.js'), `#!/usr/bin/env node\nimport(${JSON.stringify(pathToFileURL(AGENT).href)});\n`);
}

function unitTests(names) {
    const files = names.map((name) => path.join('apps', 'ide', 'test', `${name}.test.ts`));
    const result = spawnSync(process.execPath, [
        '--import', pathToFileURL(path.join(REPO_ROOT, 'apps', 'ide', 'scripts', 'testCoreAlias.mjs')).href,
        '--test', '--test-reporter=tap', '--experimental-strip-types', '--no-warnings', ...files,
    ], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NODE_OPTIONS: '' } });
    const count = (label) => Number(new RegExp(`^# ${label} (\\d+)`, 'm').exec(result.stdout)?.[1] ?? NaN);
    assert.equal(result.status, 0, result.stdout.slice(-1500));
    assert.ok(count('pass') > 0 && count('fail') === 0, result.stdout.slice(-800));
    return { pass: count('pass'), files };
}

/** The chats list as a person reads it: title, the sync mark, the "Updated in" badge. */
function chatRows(ide) {
    return ide.exec((selector) => [...document.querySelectorAll(selector)].map((row) => ({
        id: row.dataset.session,
        text: row.innerText.replace(/\s+/g, ' ').trim(),
        synced: row.querySelector('[data-testid="af-session-sync"]')?.dataset.tool ?? null,
        updated: row.querySelector('[data-testid="af-session-sync-updated"]')?.textContent ?? null,
    })), SESSION);
}

async function backToChats(ide) {
    await ide.exec(() => { document.querySelector('[data-testid="af-chat-back"], [data-testid="af-back"]')?.click(); return true; });
    await ide.waitFor((selector) => Boolean(document.querySelector(selector)?.offsetParent), { args: [SESSION], timeout: 10000, what: 'the chats list' }).catch(() => undefined);
}

async function openChat(ide, matcher) {
    await ide.exec((selector, source) => {
        const row = [...document.querySelectorAll(selector)].find((node) => new RegExp(source).test(node.innerText));
        row?.click();
        return Boolean(row);
    }, SESSION, matcher.source);
    await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-chat"] [data-testid="af-input"]')?.offsetParent), { timeout: 20000, what: 'the chat' });
}

export default {
    id: 'ide-morning-chat-sync',
    title: 'IDE: chats sync with Claude Code both ways, opt-in, with the tool as the source of truth (scripted Claude Code store)',
    layer: 'ide',
    issues: [953, 985],
    manual: [
        { name: 'With the real Claude Code signed in: a chat started in `claude` in the terminal appears in the IDE, and one started in the IDE appears in `claude --resume`', why: 'no Claude account in the container; the adapter\'s list/load were measured on 0.117.1 without login (docs/agents/chat-sync.md)', issues: [953] },
        { name: 'Codex signed in: the same with `codex resume`', why: 'no OpenAI account in the container', issues: [953] },
        { name: 'VS Code: the Agent chats group of the AI Agents view (toggle, Open in, Open in Code-XR IDE, Show in Agent Flow)', why: 'the extension side is unit-tested here, not driven in a VS Code window', issues: [953] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const lab = new DemoProject(scratchDir('chat-sync'));
        const claudeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-chat-sync-claude-'));
        const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-chat-sync-profile-'));
        installScriptedClaude(profile);
        const store = path.join(claudeHome, 'projects', encodeProjectDir(lab.root));
        const fileOf = (id) => path.join(store, `${id}.jsonl`);
        // A session the person started in the terminal before opening the IDE.
        const terminalId = crypto.randomUUID();
        appendExchange(fileOf(terminalId), lab.root, terminalId, 'Explain the loan service (asked in the terminal)', 'Answered in the terminal: loans.py computes the schedule.');
        const past = new Date(Date.now() - 10 * 60_000);
        fs.utimesSync(fileOf(terminalId), past, past);

        const { ide } = await launchIsolated({
            project: lab, profile,
            env: { CLAUDE_CONFIG_DIR: claudeHome },
            settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark', 'agents.claude.remoteControl': 'never', 'agents.chatSync.claude': false },
        });
        try {
            await setWindowSize(ide, 1600, 1000).catch(() => undefined);
            await skipLaunchAnimation(ide).catch(() => undefined);
            await ide.trustFolder();
            await closeToasts(ide);

            // ---- Turned off (it is on by default since #985); turning it on asks nothing ----
            await ide.waitFor((ref) => Boolean(document.querySelector(`.af-agent[data-ref="${ref}"]`)), { args: [REF], timeout: 30000, what: 'the Claude Code row' });
            await ide.exec((ref) => { document.querySelector(`.af-agent[data-ref="${ref}"] .af-agent-toggle`).click(); return true; }, REF);
            const switchState = await ide.waitFor((ref) => {
                const node = document.querySelector(`.af-agent[data-ref="${ref}"] [data-testid="af-chat-sync"]`);
                return node ? { checked: node.getAttribute('aria-checked') ?? String(node.checked ?? node.classList.contains('is-on')), text: node.closest('.af-sync')?.innerText.replace(/\s+/g, ' ').trim() } : null;
            }, { args: [REF], timeout: 15000, what: 'the sync switch' });
            await evidence.check('#953: the Claude Code setup card offers "Sync chats with Claude Code"; turned off, the terminal\'s chat is not listed', async () => {
                assert.match(switchState.text, /Sync chats with Claude Code/);
                assert.notEqual(switchState.checked, 'true');
                assert.equal((await chatRows(ide)).length, 0);
                return switchState;
            }, { issues: [953] });
            await evidence.shot(ide.screenTarget(), 'sync-off-dark', 'The Claude Code row opened: "Sync chats with Claude Code", turned off', { issues: [953] });

            await ide.exec((ref) => { document.querySelector(`.af-agent[data-ref="${ref}"] [data-testid="af-chat-sync"]`).click(); return true; }, REF);
            await sleep(1500);
            await evidence.check('#985: turning it on asks nothing (no native dialog)', () => {
                const dialogs = dialogWindows(ide).filter((window) => /Sync chats/.test(window.name));
                assert.deepEqual(dialogs, []);
                return 'no dialog';
            }, { issues: [985] });

            const added = await ide.waitFor(() => {
                const rows = [...document.querySelectorAll('[data-testid="af-session"]')];
                const row = rows.find((node) => /Explain the loan service/.test(node.innerText));
                return row?.querySelector('[data-testid="af-session-sync"]') ? row.innerText.replace(/\s+/g, ' ').trim() : null;
            }, { timeout: 40000, what: 'the terminal\'s chat in the list' });
            await evidence.check('#953: with sync on, the folder\'s chat from Claude Code appears on its own (no import dialog), with the tool\'s mark', async () => {
                const note = await ide.exec(() => document.querySelector('[data-testid="af-chat-sync-note"]')?.innerText ?? '');
                assert.match(note, new RegExp(path.basename(claudeHome)));
                return { added, note };
            }, { issues: [953] });
            await closeToasts(ide);
            await evidence.shot(ide.screenTarget(), 'sync-on-dark', 'Sync on: the note names Claude Code\'s folder, and the chat started in the terminal is in the list with the sync mark', { issues: [953] });

            // ---- Open it: the history comes from the agent's session/load ------------------
            await openChat(ide, /Explain the loan service/);
            await evidence.check('#953: opening it replays the conversation from Claude Code (session/load)', () => waitForAssistant(ide, /Answered in the terminal/), { issues: [953] });
            await sendPrompt(ide, 'Now add a test for the schedule');
            await waitForAssistant(ide, /Answered in Code-XR: Now add a test/);
            await evidence.check('#953: the IDE\'s own turn is written by the agent into Claude Code\'s file', () => {
                const text = fs.readFileSync(fileOf(terminalId), 'utf8');
                assert.match(text, /Now add a test for the schedule/);
                return text.split('\n').filter(Boolean).length;
            }, { issues: [953] });
            await backToChats(ide);
            await sleep(12000);
            await evidence.check('#953: the IDE\'s own write does not count as a change made in the tool', async () => {
                const row = (await chatRows(ide)).find((entry) => entry.id && /Explain the loan service/.test(entry.text));
                assert.ok(row);
                assert.equal(row.updated, null, JSON.stringify(row));
                return row;
            }, { issues: [953] });

            // ---- The terminal writes while the IDE still holds the session --------------
            await sleep(6000);
            appendExchange(fileOf(terminalId), lab.root, terminalId, 'Rename the helper (typed in the terminal)', 'Answered in the terminal: renamed it.');
            const updated = await ide.waitFor(() => {
                const row = [...document.querySelectorAll('[data-testid="af-session"]')].find((node) => /Explain the loan service/.test(node.innerText));
                const badge = row?.querySelector('[data-testid="af-session-sync-updated"]');
                return badge ? { badge: badge.textContent, title: badge.title } : null;
            }, { timeout: 40000, what: 'the "Updated in Claude Code" badge' });
            await evidence.check('#953: a change made in Claude Code shows "Updated in Claude Code"; it was open here too, so the IDE lets go instead of writing over it', () => {
                assert.equal(updated.badge, 'Updated in Claude Code');
                assert.match(updated.title, /let go of it/);
                return updated;
            }, { issues: [953] });
            await closeToasts(ide);
            await evidence.shot(ide.screenTarget(), 'updated-dark', 'The chat changed in Claude Code: "Updated in Claude Code" in the list', { issues: [953] });
            await ide.exec(() => window.codexr.settings.update('user', 'workbench.colorTheme', 'light'));
            await sleep(1500);
            await evidence.shot(ide.screenTarget(), 'updated-light', 'The same in the light theme', { issues: [953] });
            await ide.exec(() => window.codexr.settings.update('user', 'workbench.colorTheme', 'dark'));
            await sleep(1000);

            await openChat(ide, /Explain the loan service/);
            await evidence.check('#953: opened again, it reloads its history from the agent and says why', async () => {
                await waitForAssistant(ide, /renamed it/);
                const banner = await ide.exec(() => document.querySelector('[data-testid="af-chat-sync-note"]:not([hidden])')?.innerText ?? '');
                const items = await transcript(ide);
                assert.match(banner, /Claude Code/);
                assert.ok(items.some((item) => /typed in the terminal/.test(item.text)), JSON.stringify(items));
                return { banner, items: items.length };
            }, { issues: [953] });
            await evidence.shot(ide.screenTarget(), 'reloaded-dark', 'The chat read again from Claude Code: the terminal\'s exchange is in it, and the note says why', { issues: [953] });

            // ---- A chat started in the IDE is Claude Code's own session -------------------
            await backToChats(ide);
            const before = new Set(fs.readdirSync(store));
            await newChat(ide, REF);
            await sendPrompt(ide, 'Started in Code-XR: list the services');
            await waitForAssistant(ide, /Answered in Code-XR: Started in Code-XR/);
            const newId = fs.readdirSync(store).find((name) => !before.has(name))?.replace(/\.jsonl$/, '');
            await evidence.check('#953: a chat started in the IDE is a session in Claude Code\'s own folder (what `claude --resume` lists)', () => {
                assert.ok(newId, fs.readdirSync(store).join(', '));
                assert.match(fs.readFileSync(fileOf(newId), 'utf8'), /Started in Code-XR/);
                return newId;
            }, { issues: [953] });
            await ide.waitFor(() => {
                const button = document.querySelector('[data-testid="af-chat-open-in"]');
                return button && !button.hidden ? true : null;
            }, { timeout: 10000, what: 'Open in' });
            // As a person does: once the answer ended (the button is Stop until then).
            await ide.waitFor(() => (document.querySelector('[data-testid="af-send"]')?.dataset.action === 'stop' ? null : true), { timeout: 10000, what: 'the end of the answer' });
            await clickEl(ide, '[data-testid="af-chat-open-in"]', 'Open in');
            const continueLabel = await ide.waitFor(() => document.querySelector('[data-testid="af-open-in-claude-cli"]')?.innerText ?? null, { timeout: 5000, what: 'the Claude Code (terminal) entry' });
            await clickEl(ide, '[data-testid="af-open-in-claude-cli"]', 'Open in > Claude Code (terminal)');
            const cli = await ide.waitFor(() => {
                const rows = [...document.querySelectorAll('.terminal-host:not([hidden]) .xterm-rows > div')].map((row) => row.textContent.replace(/ /g, ' ').trim());
                const line = rows.find((row) => /Scripted Claude CLI/.test(row));
                return line ? rows.filter(Boolean).slice(0, 4).join('\n') : null;
            }, { timeout: 20000, what: 'the Claude CLI in the terminal' });
            await evidence.check('#953: "Open in > Claude Code (terminal)" opens `claude --resume <id>` in the IDE terminal', () => {
                assert.match(continueLabel, /Claude Code \(terminal\)/);
                assert.ok(cli.includes(`--resume ${newId}`), cli);
                return cli;
            }, { issues: [953] });
            await evidence.shot(ide.screenTarget(), 'continue-dark', '"Open in > Claude Code (terminal)": the IDE terminal runs claude --resume with the chat\'s session id', { issues: [953] });

            // ---- Removing a chat from the list never deletes it in the tool ----------------
            await backToChats(ide);
            await ide.exec((selector) => {
                const row = [...document.querySelectorAll(selector)].find((node) => /Explain the loan service/.test(node.innerText));
                row.querySelector('button[title^="Delete"]').click();
                return true;
            }, SESSION);
            const note = await ide.waitFor(() => document.querySelector('[data-testid="af-delete-sync-note"]')?.innerText ?? null, { timeout: 5000, what: 'the delete note' });
            await evidence.shot(ide.screenTarget(), 'delete-note-dark', 'Deleting a synced chat says it stays in Claude Code', { issues: [953] });
            await ide.exec(() => { document.querySelector('.af-confirm .is-danger').click(); return true; });
            await ide.waitFor(() => ![...document.querySelectorAll('[data-testid="af-session"]')].some((node) => /Explain the loan service/.test(node.innerText)), { timeout: 10000, what: 'the chat to leave the list' });
            await sleep(14000);
            await evidence.check('#953: removed from the IDE, the chat stays in Claude Code and does not come back on the next sync', async () => {
                assert.match(note, /stays in Claude Code/);
                assert.ok(fs.existsSync(fileOf(terminalId)));
                const rows = await chatRows(ide);
                assert.ok(!rows.some((row) => /Explain the loan service/.test(row.text)), JSON.stringify(rows));
                return { note, rows: rows.map((row) => row.text) };
            }, { issues: [953] });
            await evidence.check('Unit tests of the IDE side pass', () => unitTests(['chatSync']));
        } finally {
            await ide.close();
        }
    },
};
