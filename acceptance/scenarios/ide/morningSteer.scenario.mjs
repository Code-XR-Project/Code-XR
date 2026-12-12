// Morning 12-Dec (epic #941): M2 "Send now" and queued-message cards (#943) and
// M7 read-only side questions (#592), in the real IDE window, driven against a
// scripted ACP agent (acceptance/lib/steerAgent.mjs) saved as a custom agent
// through the IDE's own consent dialog. Two agents: one that advertises the ACP
// steering extension (as claude-agent-acp 0.117 does) and one that does not.
// Everything on the IDE's side is the real product. Run once per theme.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { CRASH_HOOK, clickInWindow, dialogWindows, launchIsolated, skipLaunchAnimation, sleep, waitAnalysisReady } from '../../lib/overnightHelpers.mjs';

const AGENT = path.join(path.dirname(CRASH_HOOK), 'steerAgent.mjs');

async function saveAgent(ide, name, log, mode) {
    await ide.exec((node, script, file, flag, label) => {
        window.__acceptanceAgent = null;
        window.codexr.agentSessions.saveCustomAgent({ name: label, command: node, args: [script, file, flag], description: 'Acceptance: Send now and side questions' })
            .then((agent) => { window.__acceptanceAgent = agent; }, (error) => { window.__acceptanceAgent = { error: String(error) }; });
        return true;
    }, process.execPath, AGENT, log, mode, name);
    let dialog;
    for (let i = 0; i < 80 && !(dialog = dialogWindows(ide).find((window) => window.name === 'Add coding agent')); i += 1) { await sleep(250); }
    assert.ok(dialog, `no consent dialog for ${name}: windows ${JSON.stringify(dialogWindows(ide))}, saved ${JSON.stringify(await ide.exec(() => window.__acceptanceAgent))}`);
    clickInWindow(ide, dialog.id, 0.25, 16);
    const agent = await ide.waitFor(() => window.__acceptanceAgent, { timeout: 10000, what: 'the saved agent' });
    assert.ok(agent.ref, JSON.stringify(agent));
    return agent;
}

async function openChat(ide, ref) {
    const session = await ide.exec((agentRef) => window.codexr.agentSessions.create(agentRef).then((state) => state.id), ref);
    await ide.waitFor((sid) => Boolean(document.querySelector(`[data-testid="af-session"][data-session="${sid}"]`)), { timeout: 10000, what: 'the chat in the list', args: [session] });
    await ide.exec((sid) => {
        document.querySelector(`[data-testid="af-session"][data-session="${sid}"]`).click();
        return true;
    }, session);
    // The chat is loaded (its state drawn) before anything is typed: a composer without a state sends nothing.
    await ide.waitFor((sid) => {
        const root = document.querySelector(`[data-testid="af-chat"][data-session="${sid}"]`);
        return Boolean(root?.querySelector('[data-testid="af-input"]')?.offsetParent && root.querySelector('[data-testid="af-chat-status"]')?.dataset.status);
    }, { timeout: 30000, what: 'the chat loaded', args: [session] });
    return `[data-testid="af-chat"][data-session="${session}"]`;
}

/** Types into the composer and presses Enter (or Alt+Enter) on it, as the keyboard does. */
async function typeAndPress(ide, chat, text, { alt = false } = {}) {
    await ide.exec((root, value, altKey) => {
        const input = document.querySelector(`${root} [data-testid="af-input"]`);
        input.focus();
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', altKey, bubbles: true, cancelable: true }));
        return true;
    }, chat, text, alt);
}

function chatView(ide, chat) {
    return ide.exec((root) => {
        const node = document.querySelector(root);
        const visible = (el) => Boolean(el && !el.hidden && el.getClientRects().length);
        return {
            status: node.querySelector('[data-testid="af-chat-status"]')?.dataset.status,
            hint: visible(node.querySelector('[data-testid="af-composer-hint"]')) ? node.querySelector('[data-testid="af-composer-hint"]').textContent : null,
            cards: [...node.querySelectorAll('[data-testid="af-queued"]')].map((card) => ({
                text: card.querySelector('.af-queued-text')?.textContent ?? null,
                state: card.querySelector('[data-testid="af-queued-state"]')?.textContent ?? null,
                buttons: [...card.querySelectorAll('button')].map((button) => button.getAttribute('aria-label') || button.textContent.trim()),
            })),
            users: [...node.querySelectorAll('[data-testid="af-user"]')].map((user) => ({ text: user.querySelector('.af-user-text')?.textContent, steered: Boolean(user.querySelector('[data-testid="af-user-steered"]')) })),
            stops: [...node.querySelectorAll('.af-stop')].map((stop) => stop.textContent),
            side: visible(node.querySelector('[data-testid="af-side"]')) ? {
                phase: node.querySelector('[data-testid="af-side"]').dataset.phase,
                answer: node.querySelector('[data-testid="af-side-answer"]').innerText,
                activity: node.querySelector('[data-testid="af-side-activity"]').textContent,
                insert: visible(node.querySelector('[data-testid="af-side-insert"]')),
            } : null,
            composer: node.querySelector('[data-testid="af-input"]').value,
        };
    }, chat);
}

const wire = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);

export default {
    id: 'ide-morning-steer',
    title: 'IDE: queued-message cards with Send now / Edit / Remove, steering or interrupt-and-send, and read-only side questions in a fork of the session',
    layer: 'ide',
    issues: [943, 592],
    manual: [
        { name: 'The same with Claude Code (claude-agent-acp 0.117, which advertises `_session/steering` and `session/fork`) on a real account, on Windows and macOS', why: 'no agent account here and the IDE layer runs on Linux only; the scripted agent speaks the same wire', issues: [943, 592] },
        { name: 'That Claude Code takes the steered message at its next tool boundary and that a fork of a session mid-turn answers a side question in plan mode', why: 'depends on the real adapter and model', issues: [943, 592] },
        { name: 'Option+Enter on a real macOS keyboard', why: 'the run sends the key event to the composer; macOS is not driven here', issues: [943] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        for (const theme of ['dark', 'light']) {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), `codexr-steer-${theme}-`));
            const steerLog = path.join(dir, 'steer.log');
            const plainLog = path.join(dir, 'plain.log');
            const { ide } = await launchIsolated({ settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': theme } });
            try {
                await waitAnalysisReady(ide);
                await skipLaunchAnimation(ide);
                await ide.trustFolder();
                await ide.exec(() => document.querySelectorAll('.notification-close').forEach((button) => button.click()));
                const steerAgent = await saveAgent(ide, 'Steering agent', steerLog, 'steer');
                const plainAgent = await saveAgent(ide, 'Plain agent', plainLog, 'plain');

                // ---- #943 with an agent that steers --------------------------------
                const chat = await openChat(ide, steerAgent.ref);
                await typeAndPress(ide, chat, 'long: refactor the backend routing');
                await ide.waitFor((root) => document.querySelector(`${root} [data-testid="af-chat-status"]`)?.dataset.status === 'running', { timeout: 60000, what: 'the long turn', args: [chat] });
                await typeAndPress(ide, chat, 'Then update the README with the new routes');
                await typeAndPress(ide, chat, 'Also add a test for every route');
                await sleep(300);
                let view = await chatView(ide, chat);
                evidence.note(`${theme}: queued: ${JSON.stringify(view)}`);
                await evidence.check(`${theme} #943: Enter while the agent works queues; each queued message is a card that says it waits for the current turn, with Send now, Edit and Remove`, () => {
                    assert.equal(view.cards.length, 2, JSON.stringify(view.cards));
                    assert.deepEqual(view.cards.map((card) => card.text), ['Then update the README with the new routes', 'Also add a test for every route']);
                    assert.ok(view.cards.every((card) => /waits for the current turn/.test(card.state)), JSON.stringify(view.cards));
                    assert.ok(view.cards.every((card) => card.buttons.includes('Send now') && card.buttons.includes('Edit') && card.buttons.includes('Remove')), JSON.stringify(view.cards));
                    return view.cards;
                }, { issues: [943] });
                await evidence.check(`${theme} #943: the composer hint names Enter (queue) and Alt+Enter (send now, into the running turn)`, () => {
                    assert.match(view.hint ?? '', /Enter queues the message/);
                    assert.match(view.hint ?? '', /Alt\+Enter sends it now, into the running turn/);
                    return view.hint;
                }, { issues: [943] });

                await ide.exec((root) => document.querySelector(`${root} [data-testid="af-queued"] [data-testid="af-queued-edit"]`).click(), chat);
                await ide.waitFor((root) => Boolean(document.querySelector(`${root} [data-testid="af-queued-field"]`)), { timeout: 5000, what: 'the edit field', args: [chat] });
                await ide.exec((root) => {
                    const field = document.querySelector(`${root} [data-testid="af-queued-field"]`);
                    field.value = 'Then update the README and the CHANGELOG with the new routes';
                    return true;
                }, chat);
                await evidence.shot(ide.page(), `${theme}-queue-edit`, `${theme}: two queued messages above the composer, the first being edited in place; the hint names Enter and Alt+Enter`, { issues: [943] });
                await ide.exec((root) => document.querySelector(`${root} [data-testid="af-queued-save"]`).click(), chat);
                await sleep(200);
                view = await chatView(ide, chat);
                await evidence.check(`${theme} #943: Edit changes the message in place; it keeps its position`, () => {
                    assert.deepEqual(view.cards.map((card) => card.text), ['Then update the README and the CHANGELOG with the new routes', 'Also add a test for every route']);
                }, { issues: [943] });
                await evidence.shot(ide.page(), `${theme}-queue`, `${theme}: the queued-message cards while the agent works (Send now, Edit, Remove), and the composer hint`, { issues: [943] });
                await ide.exec((root) => document.querySelectorAll(`${root} [data-testid="af-queued"] [data-testid="af-queued-remove"]`)[1].click(), chat);
                await sleep(200);
                view = await chatView(ide, chat);
                await evidence.check(`${theme} #943: Remove drops that message only`, () => {
                    assert.deepEqual(view.cards.map((card) => card.text), ['Then update the README and the CHANGELOG with the new routes']);
                }, { issues: [943] });

                await ide.exec((root) => document.querySelector(`${root} [data-testid="af-queued-send-now"]`).click(), chat);
                await ide.waitFor((root) => Boolean(document.querySelector(`${root} [data-testid="af-user-steered"]`)), { timeout: 15000, what: 'the steered message', args: [chat] });
                view = await chatView(ide, chat);
                await evidence.check(`${theme} #943: Send now on an agent that advertises steering sends the message into the running turn (_session/steering), without cancelling it; the transcript marks it`, () => {
                    const lines = wire(steerLog);
                    assert.ok(lines.some((line) => line.startsWith('_session/steering') && line.includes('CHANGELOG')), lines.join('\n'));
                    assert.ok(!lines.some((line) => line.startsWith('session/cancel')), 'no cancel');
                    assert.equal(view.cards.length, 0);
                    assert.equal(view.status, 'running');
                    assert.deepEqual(view.users.map((user) => user.steered), [false, true]);
                    return lines.filter((line) => /steering|session\/prompt/.test(line));
                }, { issues: [943] });
                await ide.waitFor((root) => document.querySelector(`${root} [data-testid="af-chat-status"]`)?.dataset.status === 'idle', { timeout: 20000, what: 'the steered turn to end', args: [chat] });
                await ide.exec((root) => [...document.querySelectorAll(`${root} [data-testid="af-user-steered"]`)].at(-1)?.scrollIntoView({ block: 'center' }), chat);
                await evidence.shot(ide.page(), `${theme}-steered`, `${theme}: a message sent with Send now into the running turn, marked "Sent during the turn"; the agent took it at its next step`, { issues: [943] });

                // ---- #592: a side question beside the running agent ----------------
                await typeAndPress(ide, chat, 'long: now split the services module');
                await ide.waitFor((root) => document.querySelector(`${root} [data-testid="af-chat-status"]`)?.dataset.status === 'running', { timeout: 60000, what: 'the second long turn', args: [chat] });
                await ide.waitFor((root) => Boolean(document.querySelector(`${root} [data-testid="af-side-open"]`)?.offsetParent), { timeout: 10000, what: 'the side question button', args: [chat] });
                await ide.exec((root) => document.querySelector(`${root} [data-testid="af-side-open"]`).click(), chat);
                await ide.exec((root) => {
                    const input = document.querySelector(`${root} [data-testid="af-side-input"]`);
                    input.value = 'Which function in the backend is the worst hotspot?';
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    document.querySelector(`${root} [data-testid="af-side-ask"]`).click();
                    return true;
                }, chat);
                await ide.waitFor((root) => document.querySelector(`${root} [data-testid="af-side"]`)?.dataset.phase === 'done', { timeout: 30000, what: 'the side answer', args: [chat] });
                view = await chatView(ide, chat);
                evidence.note(`${theme}: side: ${JSON.stringify(view.side)}`);
                await evidence.check(`${theme} #592: the side question is answered in a fork of the chat's session, in plan mode, with its write refused, while the main turn keeps running`, () => {
                    const lines = wire(steerLog);
                    assert.ok(lines.some((line) => line.startsWith('session/fork steer-')), lines.join('\n'));
                    assert.ok(lines.some((line) => /^mode fork-\S+ plan$/.test(line)), 'plan mode');
                    assert.ok(lines.some((line) => /^side-prompt fork-.*Do not edit.*Side question: Which function/.test(line)), 'read-only instruction');
                    assert.ok(lines.some((line) => /^side-permission fork-\S+ \{"outcome":"selected","optionId":"reject"\}$/.test(line)), 'write refused');
                    assert.ok(lines.some((line) => line.startsWith('session/close fork-')), 'fork closed');
                    assert.match(view.side.answer, /route_request/);
                    assert.equal(view.status, 'running');
                    assert.ok(!view.users.some((user) => /hotspot/.test(user.text)), 'the question is not in the transcript');
                    return view.side;
                }, { issues: [592] });
                await evidence.shot(ide.page(), `${theme}-side-question`, `${theme}: a read-only side question answered beside the running agent, with Insert into chat`, { issues: [592] });
                await ide.exec((root) => document.querySelector(`${root} [data-testid="af-side-insert"]`).click(), chat);
                await sleep(200);
                view = await chatView(ide, chat);
                await evidence.check(`${theme} #592: Insert into chat puts the question and the quoted answer in the composer and sends nothing`, () => {
                    assert.match(view.composer, /^Side question: Which function in the backend is the worst hotspot\?\n\n> The most complex function is `route_request`/);
                    assert.equal(view.users.length, 3);
                    return view.composer;
                }, { issues: [592] });
                await ide.exec((root) => {
                    document.querySelector(`${root} [data-testid="af-side-close"]`).click();
                    const input = document.querySelector(`${root} [data-testid="af-input"]`);
                    input.value = '';
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    return true;
                }, chat);
                await ide.exec((root) => document.querySelector(`${root} [data-testid="af-send"]`).click(), chat);
                await ide.waitFor((root) => document.querySelector(`${root} [data-testid="af-chat-status"]`)?.dataset.status === 'idle', { timeout: 20000, what: 'the stopped turn', args: [chat] });

                // ---- #943 with an agent that cannot steer: interrupt and send ------
                const plain = await openChat(ide, plainAgent.ref);
                await typeAndPress(ide, plain, 'long: migrate the models');
                await ide.waitFor((root) => document.querySelector(`${root} [data-testid="af-chat-status"]`)?.dataset.status === 'running', { timeout: 60000, what: 'the plain long turn', args: [plain] });
                await typeAndPress(ide, plain, 'Queued: then run the linter');
                await sleep(200);
                view = await chatView(ide, plain);
                await evidence.check(`${theme} #943: without steering, the hint says Alt+Enter stops the turn and sends`, () => {
                    assert.match(view.hint ?? '', /Alt\+Enter stops the turn and sends it now/);
                }, { issues: [943] });
                await typeAndPress(ide, plain, 'Stop: keep the old table names', { alt: true });
                await ide.waitFor((root) => [...document.querySelectorAll(`${root} .af-stop`)].some((node) => /Interrupted to send your next message/.test(node.textContent)), { timeout: 20000, what: 'the interrupted turn', args: [plain] });
                await ide.waitFor((root) => document.querySelectorAll(`${root} [data-testid="af-user"]`).length >= 3, { timeout: 20000, what: 'the queue to drain', args: [plain] });
                await ide.waitFor((root) => document.querySelector(`${root} [data-testid="af-chat-status"]`)?.dataset.status === 'idle', { timeout: 20000, what: 'the queue to finish', args: [plain] });
                view = await chatView(ide, plain);
                evidence.note(`${theme}: interrupt: ${JSON.stringify(view)}`);
                await evidence.check(`${theme} #943: Alt+Enter on an agent without steering cancels the turn (session/cancel), marks it interrupted, sends that message first, then the rest of the queue in order`, () => {
                    const lines = wire(plainLog);
                    const prompts = lines.filter((line) => line.startsWith('session/prompt'));
                    assert.ok(lines.some((line) => line.startsWith('session/cancel')), lines.join('\n'));
                    assert.ok(!lines.some((line) => line.startsWith('_session/steering')), 'no steering request to an agent that does not advertise it');
                    assert.equal(prompts.length, 3, prompts.join('\n'));
                    assert.match(prompts[1], /Stop: keep the old table names/);
                    assert.match(prompts[2], /Queued: then run the linter/);
                    assert.deepEqual(view.users.map((user) => user.text), ['long: migrate the models', 'Stop: keep the old table names', 'Queued: then run the linter']);
                    assert.ok(view.stops.some((text) => /Interrupted to send your next message/.test(text)));
                    return prompts;
                }, { issues: [943] });
                await ide.exec((root) => [...document.querySelectorAll(`${root} .af-stop`)].find((node) => /Interrupted/.test(node.textContent))?.scrollIntoView({ block: 'center' }), plain);
                await evidence.shot(ide.page(), `${theme}-interrupted`, `${theme}: Alt+Enter on an agent without steering: the turn is marked "Interrupted to send your next message", the message goes first, the queued one after`, { issues: [943] });
            } finally {
                await ide.close();
            }
        }
    },
};
