// #984-#987 (night 12-Dec, epic #941): connecting a Code-XR chat with Claude Code must be
// simple and must work. Walked as a first-time user, with the IDE's defaults (no setting
// written): the IDE's Claude Code preset is the scripted stand-in of
// acceptance/lib/chatSyncAgent.mjs, which keeps Claude Code's session files and serves
// `/remote-control` and Remote Control at startup the way claude-agent-acp 0.117.1 does,
// including its "Remote Control is already being changed" refusal while it connects.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ideLayerUnavailable } from './ideSession.mjs';
import { DemoProject, REPO_ROOT, scratchDir } from '../../lib/project.mjs';
import { appendExchange, encodeProjectDir } from '../../lib/chatSyncAgent.mjs';
import { clickEl, closeToasts, newChat, pressKeys, sendPrompt, setWindowSize, transcript, waitForAssistant } from '../../lib/agentchatHelpers.mjs';

import { assertUnitTests, dialogWindows, keyOnWindow, launchIsolated, skipLaunchAnimation, sleep } from '../../lib/overnightHelpers.mjs';

/** Menus fade in (overlay-in); a shot taken at once catches them half drawn. */
const settleMenu = () => new Promise((resolve) => setTimeout(resolve, 400));

const AGENT = path.join(REPO_ROOT, 'acceptance', 'lib', 'chatSyncAgent.mjs');
const REF = 'acp:claude';
const SESSION = '[data-testid="af-session"]';

function installScriptedClaude(profile) {
    const pkg = path.join(profile, 'agent-packages', 'node_modules', '@agentclientprotocol', 'claude-agent-acp');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@agentclientprotocol/claude-agent-acp', version: '0.117.1', bin: { 'claude-agent-acp': 'index.js' } }));
    fs.writeFileSync(path.join(pkg, 'index.js'), `#!/usr/bin/env node\nimport(${JSON.stringify(pathToFileURL(AGENT).href)});\n`);
}

/** Dialog windows other than the IDE's own, as a person would see pop up. */
const dialogs = (ide) => dialogWindows(ide).map((window) => window.name);

async function openInMenu(ide) {
    await ide.waitFor(() => {
        const button = document.querySelector('[data-testid="af-chat-open-in"]');
        return button && !button.hidden ? true : null;
    }, { timeout: 15000, what: 'Open in' });
    await clickEl(ide, '[data-testid="af-chat-open-in"]', 'Open in');
    return ide.waitFor(() => {
        const items = [...document.querySelectorAll('.context-menu [data-testid^="af-open-in-"]')];
        return items.length ? items.map((item) => ({ id: item.dataset.testid.replace('af-open-in-', ''), label: item.innerText.trim(), enabled: !item.disabled })) : null;
    }, { timeout: 5000, what: 'the Open in menu' });
}

async function chatState(ide) {
    return ide.exec(() => ({
        status: document.querySelector('[data-testid="af-chat"] [data-testid="af-chat-status"]')?.dataset.status ?? null,
        badge: (() => { const node = document.querySelector('[data-testid="af-chat-remote-link"]'); return node && !node.hidden ? node.innerText.trim() : null; })(),
        shareButton: Boolean(document.querySelector('[data-testid="af-chat-remote"]')),
        notices: [...document.querySelectorAll('[data-testid="af-transcript"] .af-notice, [data-testid="af-transcript"] [data-testid="af-notice"]')].map((node) => node.innerText.trim()),
    }));
}

async function waitForDialog(ide, pattern, ms = 10000) {
    for (let i = 0; i < ms / 250; i += 1) {
        const found = dialogWindows(ide).find((window) => pattern.test(window.name));
        if (found) { return found; }
        await sleep(250);
    }
    return null;
}

export default {
    id: 'ide-simple-chat-connection',
    title: 'IDE: connecting a chat with Claude Code is simple: synced by default, Open in shows only what works, one question for claude.ai, and no "already being changed" error',
    layer: 'ide',
    issues: [984, 985, 986, 987],
    manual: [
        { name: 'With the real Claude Code signed in with a claude.ai account: Open in > claude.ai opens the chat on claude.ai/code and on the phone', why: 'no Claude account in the container; the scripted adapter answers as claude-agent-acp 0.117.1 does', issues: [984, 986, 987] },
        { name: 'Reopening a chat on Adrián\'s PC with "Always": Open in > claude.ai works the first time (the bug of 12-Dec)', why: 'real Remote Control bridge and Windows', issues: [987] },
        { name: 'Signed in with an API key: claude.ai shows the "sign in with a claude.ai account" line after the first attempt', why: 'the real failure text of Remote Control with an API key was not observed', issues: [984] },
        { name: 'Windows/macOS with VS Code + the Claude Code extension and the Codex app installed: both appear in Open in, and open the chat', why: 'detection is unit-tested; the apps are not installable here', issues: [984] },
        { name: 'VS Code extension: AI AGENTS > Agent chats syncs by default, Open in lists the same apps, the first claude.ai asks once', why: 'the extension side is unit-tested, not driven in a VS Code window', issues: [984, 985, 986] },
        { name: 'Codex and Gemini CLI with real accounts', why: 'never run with a real account here', issues: [984, 985] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const lab = new DemoProject(scratchDir('simple-connection'));
        const claudeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-simple-claude-'));
        const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-simple-profile-'));
        installScriptedClaude(profile);
        const store = path.join(claudeHome, 'projects', encodeProjectDir(lab.root));
        // A chat the person had already started with `claude` in the terminal.
        const terminalId = crypto.randomUUID();
        appendExchange(path.join(store, `${terminalId}.jsonl`), lab.root, terminalId, 'Explain the loan service (asked in the terminal)', 'Answered in the terminal: loans.py computes the schedule.');
        const past = new Date(Date.now() - 10 * 60_000);
        fs.utimesSync(path.join(store, `${terminalId}.jsonl`), past, past);

        // Only the cosmetic settings: chat sync and claude.ai stay at their defaults.
        const { ide } = await launchIsolated({
            project: lab, profile,
            env: { CLAUDE_CONFIG_DIR: claudeHome },
            settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark' },
        });
        const seenDialogs = new Set();
        const watch = setInterval(() => { try { for (const name of dialogs(ide)) { seenDialogs.add(name); } } catch { /* the screen is going */ } }, 300);
        try {
            await setWindowSize(ide, 1600, 1000).catch(() => undefined);
            await skipLaunchAnimation(ide).catch(() => undefined);
            await ide.trustFolder();
            await closeToasts(ide);

            // ---- #985: the terminal's chat is there by itself -------------------------------
            const added = await ide.waitFor(() => {
                const row = [...document.querySelectorAll('[data-testid="af-session"]')].find((node) => /Explain the loan service/.test(node.innerText));
                return row?.querySelector('[data-testid="af-session-sync"]') ? row.innerText.replace(/\s+/g, ' ').trim() : null;
            }, { timeout: 45000, what: 'the terminal\'s chat in the list' });
            await ide.waitFor((ref) => Boolean(document.querySelector(`.af-agent[data-ref="${ref}"]`)), { args: [REF], timeout: 30000, what: 'the Claude Code row' });
            await ide.exec((ref) => { document.querySelector(`.af-agent[data-ref="${ref}"] .af-agent-toggle`).click(); return true; }, REF);
            const card = await ide.waitFor((ref) => {
                const row = document.querySelector(`.af-agent[data-ref="${ref}"]`);
                const toggle = row?.querySelector('[data-testid="af-chat-sync"]');
                return toggle ? { on: toggle.checked === true, buttons: [...row.querySelectorAll('button')].map((button) => button.innerText.trim()).filter(Boolean), note: row.querySelector('[data-testid="af-chat-sync-note"]')?.innerText ?? '' } : null;
            }, { args: [REF], timeout: 15000, what: 'the Claude Code card' });
            await evidence.check('#985: with no setting written, the chat started in the terminal is listed on its own, sync is on, nothing was asked, and there is no Import chats button', () => {
                assert.equal(card.on, true, JSON.stringify(card));
                assert.ok(!card.buttons.includes('Import chats'), JSON.stringify(card.buttons));
                assert.deepEqual([...seenDialogs], []);
                return { added, card };
            }, { issues: [985] });
            await evidence.shot(ide.screenTarget(), 'synced-by-default-dark', 'Fresh profile, no setting touched: the terminal chat is in the list with the sync mark, and the Claude Code card shows sync on with no Import chats', { issues: [985] });

            // ---- #986: a new chat starts with no question --------------------------------------
            await newChat(ide, REF);
            await sendPrompt(ide, 'List the services of the project');
            await waitForAssistant(ide, /Answered in Code-XR: List the services/);
            await evidence.check('#986: the first Claude Code chat starts and answers with no dialog about claude.ai', async () => {
                assert.deepEqual([...seenDialogs], []);
                const state = await chatState(ide);
                assert.equal(state.badge, null, 'not shared without asking');
                return state;
            }, { issues: [986] });

            // ---- #984: Open in lists only what works, and is the only way in ---------------------
            const menu = await openInMenu(ide);
            const state = await chatState(ide);
            await evidence.check('#984: Open in lists Claude Code (terminal) and claude.ai only: no Claude Desktop, no Claude Code for VS Code (not installed here), no "Not possible" entry, and no separate Share button', () => {
                assert.deepEqual(menu.map((entry) => entry.id), ['claude-cli', 'claude-web'], JSON.stringify(menu));
                assert.ok(menu.every((entry) => entry.enabled), JSON.stringify(menu));
                assert.equal(state.shareButton, false);
                return menu;
            }, { issues: [984] });
            await settleMenu();
            await evidence.shot(ide.screenTarget(), 'open-in-menu-dark', 'Open in on a Claude Code chat: Claude Code (terminal) and claude.ai and the Claude app, nothing that cannot work; no Share button in the header', { issues: [984] });

            // ---- #986: the first Open in > claude.ai asks once -----------------------------------
            await clickEl(ide, '[data-testid="af-open-in-claude-web"]', 'Open in > claude.ai');
            const question = await waitForDialog(ide, /claude\.ai/);
            await evidence.check('#986: the first Open in > claude.ai asks once, in one dialog', () => {
                assert.ok(question, JSON.stringify(dialogWindows(ide)));
                return question.name;
            }, { issues: [986] });
            await evidence.shot(ide.screenTarget(), 'claude-ai-question-dark', 'The one question: continue this chat on claude.ai (This chat / Every chat / Cancel)', { issues: [986] });
            keyOnWindow(ide, question.id, 'Return'); // the default button: This chat
            const shared = await ide.waitFor(() => {
                const node = document.querySelector('[data-testid="af-chat-remote-link"]');
                return node && !node.hidden ? node.innerText.trim() : null;
            }, { timeout: 20000, what: 'the On claude.ai badge' });
            const afterShare = await chatState(ide);
            const items = await transcript(ide);
            await evidence.check('#984, #987: the chat is on claude.ai, the command is not a message of the chat, and the chat is not in error', () => {
                assert.equal(shared, 'On claude.ai');
                assert.notEqual(afterShare.status, 'error', JSON.stringify(afterShare));
                assert.ok(!items.some((item) => /remote-control|Remote Control is active/.test(item.text)), JSON.stringify(items));
                return { afterShare, items: items.length };
            }, { issues: [984, 987] });
            await closeToasts(ide);
            await clickEl(ide, '[data-testid="af-chat-remote-link"]', 'the On claude.ai badge');
            const badgeMenu = await ide.waitFor(() => {
                const items = [...document.querySelectorAll('.context-menu [data-testid^="af-remote-"]')];
                return items.length ? items.map((item) => item.innerText.trim()) : null;
            }, { timeout: 5000, what: 'the badge menu' });
            await evidence.check('#984: the On claude.ai badge opens, copies or stops', () => {
                assert.deepEqual(badgeMenu, ['Open on claude.ai', 'Copy link', 'Stop sharing']);
                return badgeMenu;
            }, { issues: [984] });
            // The page target: the menu is drawn in the webview, and the display grab missed it once.
            await settleMenu();
            await evidence.shot(ide.page(), 'badge-menu-dark', 'Shared: the On claude.ai badge, and its menu (Open on claude.ai, Copy link, Stop sharing)', { issues: [984] });
            // Opening the link (the menu's Open): this container has no browser, so the launcher fails.
            // The status line must say so in words and point at Copy link, never print the raw error.
            // Every text the status line shows from now on (a later message can replace it quickly).
            await ide.exec(() => {
                const node = document.querySelector('.status-message');
                window.__statusLog = [];
                new MutationObserver(() => window.__statusLog.push(node.textContent ?? '')).observe(node, { childList: true, characterData: true, subtree: true });
                return true;
            });
            await clickEl(ide, '.context-menu [data-testid="af-remote-open"]', 'Open on claude.ai in the badge menu');
            const opened = await ide.waitFor(() => {
                return (window.__statusLog ?? []).find((text) => /Opened in claude\.ai|No browser opened the link|Error invoking|Could not open/.test(text)) ?? null;
            }, { timeout: 15000, what: 'the status line after opening the link' }).catch(async (error) => {
                throw new Error(`${error.message}; status texts: ${JSON.stringify(await ide.exec(() => window.__statusLog))}`);
            });
            await evidence.check('#984: opening the link says what happened in words (no raw launcher error)', () => {
                assert.ok(!/Error invoking|Launcher|failed with/i.test(opened), opened);
                return opened;
            }, { issues: [984] });

            // ---- #987: "Always", a stopped chat, Open in > claude.ai at once ----------------------
            await ide.exec(() => window.codexr.settings.update('user', 'agents.claude.remoteControl', 'always').then(() => true));
            seenDialogs.clear();
            await ide.exec(() => { document.querySelector('[data-testid="af-chat-back"], [data-testid="af-back"]')?.click(); return true; });
            await ide.waitFor((selector) => Boolean(document.querySelector(selector)?.offsetParent), { args: [SESSION], timeout: 10000, what: 'the chats list' });
            await ide.exec((selector) => {
                const row = [...document.querySelectorAll(selector)].find((node) => /Explain the loan service/.test(node.innerText));
                row?.click();
                return Boolean(row);
            }, SESSION);
            await waitForAssistant(ide, /Answered in the terminal/, { timeout: 30000 });
            // Its agent is not running: Open in > claude.ai starts it, and Claude Code connects Remote Control by itself (1.5 s).
            const reopenedMenu = await openInMenu(ide);
            await clickEl(ide, '[data-testid="af-open-in-claude-web"]', 'Open in > claude.ai');
            const reopened = await ide.waitFor(() => {
                const node = document.querySelector('[data-testid="af-chat-remote-link"]');
                return node && !node.hidden ? node.title : null;
            }, { timeout: 30000, what: 'the On claude.ai badge on the reopened chat' });
            await sleep(1500);
            const after = await chatState(ide);
            const reopenedItems = await transcript(ide);
            await evidence.check('#987: with Always, Open in > claude.ai on a reopened (stopped) chat waits for Claude Code\'s own connection: shared, no "already being changed", no error, no question', () => {
                assert.ok(reopenedMenu.some((entry) => entry.id === 'claude-web'), JSON.stringify(reopenedMenu));
                assert.match(reopened, /claude\.ai\/code\/session_01Scripted/);
                assert.notEqual(after.status, 'error', JSON.stringify(after));
                assert.ok(!after.notices.some((text) => /already being changed/i.test(text)), JSON.stringify(after.notices));
                assert.ok(!reopenedItems.some((item) => /already being changed|\/remote-control/i.test(item.text)), JSON.stringify(reopenedItems));
                assert.deepEqual([...seenDialogs], []);
                return { badgeTitle: reopened, status: after.status };
            }, { issues: [987] });
            await closeToasts(ide);
            await evidence.shot(ide.screenTarget(), 'reopened-shared-dark', 'The chat from the terminal, reopened with Always and opened on claude.ai at once: shared, no error', { issues: [987] });
            await ide.exec(() => window.codexr.settings.update('user', 'workbench.colorTheme', 'light'));
            await sleep(1500);
            await evidence.shot(ide.screenTarget(), 'reopened-shared-light', 'The same in the light theme', { issues: [987] });

            // ---- Stop sharing from the badge: the badge goes, nothing shows in the chat -------------
            await closeToasts(ide);
            await clickEl(ide, '[data-testid="af-chat-remote-link"]', 'the On claude.ai badge');
            await ide.waitFor(() => (document.querySelector('.context-menu [data-testid="af-remote-stop"]') ? true : null), { timeout: 5000, what: 'Stop sharing' });
            await clickEl(ide, '.context-menu [data-testid="af-remote-stop"]', 'Stop sharing');
            await ide.waitFor(() => {
                const node = document.querySelector('[data-testid="af-chat-remote-link"]');
                return !node || node.hidden ? true : null;
            }, { timeout: 15000, what: 'the badge to go' });
            const stopped = await chatState(ide);
            const stoppedItems = await transcript(ide);
            const menuAfterStop = await openInMenu(ide);
            await pressKeys(ide, 'Escape');
            await evidence.check('#984: Stop sharing in the badge menu ends it quietly: no badge, no command in the chat, no error, and claude.ai is offered again', () => {
                assert.equal(stopped.badge, null, JSON.stringify(stopped));
                assert.notEqual(stopped.status, 'error', JSON.stringify(stopped));
                assert.ok(!stoppedItems.some((item) => /\/remote-control|Remote Control is off/i.test(item.text)), JSON.stringify(stoppedItems));
                assert.ok(menuAfterStop.some((entry) => entry.id === 'claude-web' && entry.enabled), JSON.stringify(menuAfterStop));
                return { stopped, menuAfterStop };
            }, { issues: [984] });

            await evidence.check('Unit tests of the IDE side pass (Open in, chat sync, Remote Control)', () => assertUnitTests(['openIn', 'chatSync', 'agentSessions']), { issues: [984, 985, 986, 987] });
        } finally {
            clearInterval(watch);
            await ide.close();
        }
    },
};
