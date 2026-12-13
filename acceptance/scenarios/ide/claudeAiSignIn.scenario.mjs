// A person whose Claude Code is signed in with an API key tries Open in > claude.ai (#984, #1053).
//
// Remote Control needs a claude.ai account; the scripted adapter answers `/remote-control`
// with "Could not start Remote Control: <reason>" (the `scripted-rc-fail` file), the shape of the real
// adapter's failure. Expected: no badge, the chat not in error, nothing in the transcript, the
// status line says what to do (sign in with a claude.ai account), and Open in then shows one
// disabled claude.ai line that says the same, instead of offering it again to fail again.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ideLayerUnavailable } from './ideSession.mjs';
import { DemoProject, REPO_ROOT, scratchDir } from '../../lib/project.mjs';
import { clickEl, closeToasts, newChat, pressKeys, sendPrompt, setWindowSize, transcript, waitForAssistant } from '../../lib/agentchatHelpers.mjs';
import { dialogWindows, keyOnWindow, launchIsolated, skipLaunchAnimation, sleep } from '../../lib/overnightHelpers.mjs';

const AGENT = path.join(REPO_ROOT, 'acceptance', 'lib', 'chatSyncAgent.mjs');
const REF = 'acp:claude';
const REASON = 'Remote Control needs a claude.ai subscription. You are signed in with an API key.';

function installScriptedClaude(profile) {
    const pkg = path.join(profile, 'agent-packages', 'node_modules', '@agentclientprotocol', 'claude-agent-acp');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@agentclientprotocol/claude-agent-acp', version: '0.117.1', bin: { 'claude-agent-acp': 'index.js' } }));
    fs.writeFileSync(path.join(pkg, 'index.js'), `#!/usr/bin/env node\nimport(${JSON.stringify(pathToFileURL(AGENT).href)});\n`);
}

async function openInMenu(ide) {
    await ide.waitFor(() => {
        const button = document.querySelector('[data-testid="af-chat-open-in"]');
        return button && !button.hidden ? true : null;
    }, { timeout: 15000, what: 'Open in' });
    await clickEl(ide, '[data-testid="af-chat-open-in"]', 'Open in');
    return ide.waitFor(() => {
        const items = [...document.querySelectorAll('.context-menu [data-testid^="af-open-in-"]')];
        return items.length ? items.map((item) => ({ id: item.dataset.testid.replace('af-open-in-', ''), label: item.innerText.trim(), enabled: !item.disabled, title: item.title })) : null;
    }, { timeout: 5000, what: 'the Open in menu' });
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
    id: 'ide-claude-ai-sign-in',
    title: 'IDE: Open in > claude.ai with Claude Code signed in with an API key says to sign in with a claude.ai account, and does not offer it again',
    layer: 'ide',
    issues: [984, 1053],
    manual: [
        { name: 'The real failure text of Remote Control with an API key is recognised (the line turns into "sign in with a claude.ai account")', why: 'the scripted adapter uses the usual wording; the real text was never observed without a claude.ai account', issues: [984, 1053] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const lab = new DemoProject(scratchDir('claude-ai-sign-in'));
        const claudeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-signin-claude-'));
        const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-signin-profile-'));
        installScriptedClaude(profile);
        fs.writeFileSync(path.join(claudeHome, 'scripted-rc-fail'), REASON);
        const { ide } = await launchIsolated({
            project: lab, profile,
            env: { CLAUDE_CONFIG_DIR: claudeHome },
            settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark' },
        });
        try {
            await setWindowSize(ide, 1600, 1000).catch(() => undefined);
            await skipLaunchAnimation(ide).catch(() => undefined);
            await ide.trustFolder();
            await closeToasts(ide);
            await ide.waitFor((ref) => Boolean(document.querySelector(`.af-agent[data-ref="${ref}"]`)), { args: [REF], timeout: 30000, what: 'the Claude Code row' });

            await newChat(ide, REF);
            await sendPrompt(ide, 'Summarise the project');
            await waitForAssistant(ide, /Answered in Code-XR: Summarise the project/);

            // Every text the status line shows from now on.
            await ide.exec(() => {
                const node = document.querySelector('.status-message');
                window.__statusLog = [];
                new MutationObserver(() => window.__statusLog.push(node.textContent ?? '')).observe(node, { childList: true, characterData: true, subtree: true });
                return true;
            });
            await openInMenu(ide);
            await clickEl(ide, '[data-testid="af-open-in-claude-web"]', 'Open in > claude.ai');
            const question = await waitForDialog(ide, /claude\.ai/);
            assert.ok(question, 'the claude.ai question');
            keyOnWindow(ide, question.id, 'Return'); // This chat
            const status = await ide.waitFor(() => (window.__statusLog ?? []).find((text) => /claude\.ai account|Could not open on claude\.ai/.test(text)) ?? null, { timeout: 20000, what: 'the status line after the failure' }).catch(async (error) => {
                const seen = await ide.exec(() => ({ log: window.__statusLog, badge: document.querySelector('[data-testid="af-chat-remote-link"]')?.outerHTML ?? null, transcript: document.querySelector('[data-testid="af-transcript"]')?.innerText.slice(-600) ?? null }));
                throw new Error(`${error.message}; seen: ${JSON.stringify(seen)}`);
            });
            await sleep(500);
            const state = await ide.exec(() => ({
                status: document.querySelector('[data-testid="af-chat"] [data-testid="af-chat-status"]')?.dataset.status ?? null,
                badge: (() => { const node = document.querySelector('[data-testid="af-chat-remote-link"]'); return node && !node.hidden ? node.innerText.trim() : null; })(),
            }));
            const items = await transcript(ide);
            await evidence.check('#1053: the failure says what to do (sign in with a claude.ai account), the chat is not shared, not in error, and nothing shows in the transcript', () => {
                assert.match(status, /claude\.ai account/, status);
                assert.equal(state.badge, null, JSON.stringify(state));
                assert.notEqual(state.status, 'error', JSON.stringify(state));
                assert.ok(!items.some((item) => /remote-control|Could not start Remote Control/i.test(item.text)), JSON.stringify(items));
                return { status, state };
            }, { issues: [1053] });

            const menu = await openInMenu(ide);
            await sleep(400); // the menu fades in
            await evidence.check('#984: Open in then shows claude.ai as one disabled line asking for a claude.ai sign-in, and the terminal still works', () => {
                const web = menu.find((entry) => entry.id === 'claude-web');
                assert.ok(web, JSON.stringify(menu));
                assert.equal(web.enabled, false, JSON.stringify(web));
                assert.match(web.label, /sign in with a claude\.ai account/i);
                assert.ok(menu.some((entry) => entry.id === 'claude-cli' && entry.enabled), JSON.stringify(menu));
                return menu;
            }, { issues: [984, 1053] });
            await evidence.shot(ide.page(), 'claude-ai-sign-in-dark', 'Signed in with an API key: after one try, Open in shows claude.ai as a disabled line asking for a claude.ai account; the terminal entry still works', { issues: [984, 1053] });
            await pressKeys(ide, 'Escape');
        } finally {
            await ide.close();
        }
    },
};
