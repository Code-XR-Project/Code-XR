// Epic #1093, the agent hub, in the real IDE window: the Agents home groups
// the agents by company with their connection state (#1095), the status bar
// sums them up, and a chat whose agent process is killed shows it, reconnects
// on its own to the same chat and says so (#1096). The agent is the IDE's own
// local agent over a mock OpenAI-compatible model (the fixture of the
// agentChat* scenarios); killing its process is what a crash looks like.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { ideLayerUnavailable } from './ideSession.mjs';
import { ideWithMockModel, newChat, runCommand, sendPrompt, sleep, waitForAssistant } from '../../lib/agentchatHelpers.mjs';

async function waitFor(ide, fn, arg, what, timeout = 30000) {
    const until = Date.now() + timeout;
    for (;;) {
        const value = await ide.exec(fn, arg);
        if (value) { return value; }
        if (Date.now() > until) { throw new Error(`Timed out waiting for ${what}.`); }
        await sleep(200);
    }
}

export default {
    id: 'ide-agent-hub',
    title: 'IDE: the Agents home by company, the agents summary, and a chat that reconnects after its agent crashed',
    layer: 'ide',
    issues: [1095, 1096],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, mock, agentRef } = await ideWithMockModel(context, { key: 'agentchat:agent-hub' });

        await evidence.check('Agents: Show Home opens the home: every agent under its company, with a state and one next action', async () => {
            await runCommand(ide, 'Agents: Show Home');
            const home = await waitFor(ide, () => {
                const root = [...document.querySelectorAll('[data-testid="agents-home"]')].find((node) => node.offsetParent);
                if (!root) { return null; }
                return [...root.querySelectorAll('.ah-group')].map((group) => ({
                    company: group.querySelector('.ah-group-title')?.textContent,
                    agents: [...group.querySelectorAll('[data-testid="ah-card"]')].map((card) => ({
                        name: card.querySelector('.ah-card-title')?.textContent,
                        state: card.dataset.state,
                        badge: card.querySelector('[data-testid="ah-state"]')?.textContent,
                        action: card.querySelector('.ah-card-actions > .ui-button:not(.ah-more)')?.textContent ?? null,
                    })),
                }));
            }, undefined, 'the Agents home');
            const companies = home.map((group) => group.company);
            assert.deepEqual(companies.slice(0, 3), ['Anthropic', 'OpenAI', 'Google']);
            assert.ok(companies.includes('Local models'), companies.join());
            const local = home.find((group) => group.company === 'Local models')?.agents[0];
            assert.equal(local?.name, 'Mock coder');
            assert.ok(['connected', 'not-checked'].includes(local?.state), local?.state);
            assert.equal(local?.action, 'New chat');
            return home;
        });
        await evidence.shot(ide.page(), 'agents-home', 'The Agents home: agents grouped by company, each with its connection and next action', { issues: [1095] });

        await evidence.check('Check all connections starts each installed agent once and marks it connected', async () => {
            await ide.exec(() => { [...document.querySelectorAll('[data-testid="ah-check-all"]')].find((node) => node.offsetParent)?.click(); return true; });
            return waitFor(ide, () => {
                const card = [...document.querySelectorAll('[data-testid="ah-card"]')].find((node) => node.offsetParent && node.querySelector('.ah-card-title')?.textContent === 'Mock coder');
                return card?.dataset.state === 'connected' ? card.querySelector('[data-testid="ah-state"]')?.textContent : null;
            }, undefined, 'the local model to be connected');
        }, { issues: [1095] });

        await evidence.check('The status bar sums the agents up', () => waitFor(ide, () => {
            const item = document.querySelector('[data-testid="ah-status"]');
            return item && !item.hidden && /Agents: .*1 connected/.test(item.textContent) ? item.textContent : null;
        }, undefined, 'the agents summary'), { issues: [1095] });

        mock.push({ text: 'First answer.' }, { text: 'Second answer, after the reconnection.' });
        await newChat(ide, agentRef);
        await sendPrompt(ide, 'Say something');
        await waitForAssistant(ide, /First answer/);
        await evidence.check('A started chat says its agent is connected', () => waitFor(ide, () => {
            const chip = [...document.querySelectorAll('[data-testid="af-chat-connection"]')].find((node) => node.offsetParent);
            return chip?.textContent === 'Connected' ? chip.textContent : null;
        }, undefined, 'Connected'), { issues: [1096] });

        await evidence.check('The agent process is killed: the chat shows it reconnecting, then connected again with a note', async () => {
            const before = execFileSync('pgrep', ['-f', 'localAgent/index.cjs'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
            assert.ok(before.length > 0, 'the local agent runs');
            await ide.exec(() => {
                window.__connSeen = [];
                const chip = [...document.querySelectorAll('[data-testid="af-chat-connection"]')].find((node) => node.offsetParent);
                new MutationObserver(() => window.__connSeen.push(chip.textContent)).observe(chip, { childList: true, characterData: true, subtree: true });
                return true;
            });
            for (const pid of before) { process.kill(Number(pid), 'SIGKILL'); }
            await waitFor(ide, () => (window.__connSeen ?? []).some((text) => /Reconnecting/.test(text)), undefined, 'Reconnecting', 15000);
            const seen = await waitFor(ide, () => {
                const chip = [...document.querySelectorAll('[data-testid="af-chat-connection"]')].find((node) => node.offsetParent);
                return chip?.textContent === 'Connected' && window.__connSeen.length > 1 ? window.__connSeen : null;
            }, undefined, 'Connected again', 20000);
            const note = await ide.exec(() => [...document.querySelectorAll('[data-testid="af-transcript"] .af-notice')].map((node) => node.textContent).find((text) => /Reconnected to/.test(text)) ?? null);
            assert.match(note ?? '', /Reconnected to Mock coder/);
            return { seen, note };
        }, { issues: [1096] });
        await evidence.shot(ide.page(), 'chat-reconnected', 'After the agent process was killed: Connected again, with "Reconnected to Mock coder." in the transcript', { issues: [1096] });

        await evidence.check('The next message goes to the reconnected agent', async () => {
            await sendPrompt(ide, 'Still there?');
            return waitForAssistant(ide, /Second answer, after the reconnection/);
        }, { issues: [1096] });

        evidence.needsHuman('Real agents of each company', 'Claude Code, Codex and Gemini CLI signed in with real accounts: their cards, Check all connections, and a crash of a real agent mid-chat (Windows, macOS, Linux).', { issues: [1095, 1096] });
        evidence.needsHuman('Look and feel', 'Whether the home reads as the centre of the IDE, in light and dark, at the window sizes Adrián uses.', { issues: [1095] });
    },
};
