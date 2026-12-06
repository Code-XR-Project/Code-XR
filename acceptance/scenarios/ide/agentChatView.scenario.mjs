// #510 (O8) and #511 (O9): the chat view of an agent chat, driven through a
// real local-model chat (fixtures/mockModel.mjs): starter prompts in an empty
// chat, the skeleton before the first load, the "New activity" pill when the
// reader scrolled up, the double Esc that stops a turn (and the Stop button),
// aria-busy while streaming, the screen-reader announcements on transitions
// only, the composer as a combobox of the slash popup, and the header that
// turns icon-only in a narrow column.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { REPO_ROOT } from '../../lib/project.mjs';
import {
    announced, answerPermission, chatStatus, clickEl, fill, ideWithMockModel, newChat, pressKeys, recordAnnouncer,
    sendPrompt, setWindowSize, sleep, waitForAssistant, waitForStatus,
} from '../../lib/agentchatHelpers.mjs';

const CHAT = '[data-testid="af-chat"]';

function unitTest(file) {
    const result = spawnSync(process.execPath, ['--import', './apps/ide/scripts/testCoreAlias.mjs', '--test', '--test-reporter=tap', '--experimental-strip-types', '--no-warnings', `apps/ide/test/${file}`], { cwd: REPO_ROOT, encoding: 'utf8' });
    const pass = /# pass (\d+)/.exec(result.stdout)?.[1];
    const fail = /# fail (\d+)/.exec(result.stdout)?.[1];
    assert.equal(result.status, 0, result.stdout.slice(-1500));
    return { pass: Number(pass), fail: Number(fail) };
}

export default {
    id: 'ide-agent-chat-view',
    title: 'IDE: the agent chat view: starters, loading, New activity, double Esc, announcements, combobox, narrow header',
    layer: 'ide',
    issues: [510, 511, 573],
    manual: [
        { name: 'A screen reader (NVDA/VoiceOver/Orca) reads the streamed reply once and speaks only the transitions', why: 'the run reads the ARIA attributes and the status region, not real speech output', issues: [511] },
        { name: 'The chat load error notice with Retry looks right and Retry recovers', why: 'a chat that fails to load cannot be produced from the UI here (the run only checks that it stays hidden on a good load; chatPhase is unit-tested)', issues: [510] },
        { name: 'Windows and macOS: the same chat view behaviours', why: 'the IDE layer runs on Linux only', issues: [510, 511] },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, mock, agentRef } = await ideWithMockModel(context, { key: 'agentchat:view' });
        await setWindowSize(ide, 1600, 1000);

        // Watch for the skeleton before the chat's first load resolves (#510).
        await ide.exec(() => {
            window.__skeletonSeen = false;
            const look = () => {
                const node = document.querySelector('[data-testid="af-chat-loading"]');
                if (node && node.isConnected && !node.hidden) { window.__skeletonSeen = true; }
            };
            window.__skeletonObserver = new MutationObserver(look);
            window.__skeletonObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
            return true;
        });
        await newChat(ide, agentRef);

        // ---- #510: empty chat, starters -----------------------------------------
        const empty = await ide.exec((chat) => {
            const root = document.querySelector(chat);
            return {
                skeletonSeen: window.__skeletonSeen,
                skeletonHidden: root.querySelector('[data-testid="af-chat-loading"]').hidden,
                errorHidden: root.querySelector('[data-testid="af-chat-error"]').hidden,
                emptyVisible: !root.querySelector('.af-empty').hidden,
                starters: [...root.querySelectorAll('[data-testid="af-starter"]')].map((chip) => chip.textContent.trim()),
            };
        }, CHAT);
        await evidence.check('Opening a chat shows the loading skeleton until its first load, then the empty prompt (no error notice)', () => {
            assert.equal(empty.skeletonSeen, true, 'the skeleton was never on screen');
            assert.equal(empty.skeletonHidden, true);
            assert.equal(empty.errorHidden, true);
            assert.equal(empty.emptyVisible, true);
        }, { issues: [510] });
        await evidence.check('An empty chat offers 3-4 starter prompts, one of them about the Code-XR analysis', () => {
            assert.ok(empty.starters.length >= 3 && empty.starters.length <= 4, JSON.stringify(empty.starters));
            assert.ok(empty.starters.some((text) => /Code-XR/.test(text)), JSON.stringify(empty.starters));
            return empty.starters;
        }, { issues: [510] });
        await evidence.check('The starter prompts exist in English and Spanish', () => {
            const en = fs.readFileSync(path.join(REPO_ROOT, 'apps/ide/src/shared/i18n/messages.en.ts'), 'utf8');
            const es = fs.readFileSync(path.join(REPO_ROOT, 'apps/ide/src/shared/i18n/messages.es.ts'), 'utf8');
            for (const key of ['chat.starter.architecture', 'chat.starter.complexity', 'chat.starter.tests', 'chat.starter.review', 'chat.escAgain', 'chat.newActivity', 'chat.announce.finished']) {
                assert.match(en, new RegExp(`'${key.replace(/\./g, '\\.')}':`), `en ${key}`);
                assert.match(es, new RegExp(`'${key.replace(/\./g, '\\.')}':`), `es ${key}`);
            }
            assert.match(es, /'chat\.starter\.complexity': '[^']*Code-XR/);
        }, { issues: [510] });
        await evidence.shot(ide.page(), 'starters', 'An empty chat with its starter prompts', { issues: [510] });
        const requestsBefore = mock.chats().length;
        await clickEl(ide, `${CHAT} [data-testid="af-starter"]:nth-child(2)`, 'the Code-XR starter');
        await sleep(1500);
        await evidence.check('Clicking a starter fills the composer and sends nothing', async () => {
            const after = await ide.exec((chat) => ({ value: document.querySelector(`${chat} [data-testid="af-input"]`).value, users: document.querySelectorAll(`${chat} [data-testid="af-user"]`).length }), CHAT);
            assert.equal(after.value, empty.starters[1]);
            assert.equal(after.users, 0);
            assert.equal(mock.chats().length, requestsBefore);
            return after.value;
        }, { issues: [510] });
        await evidence.shot(ide.page(), 'starter-filled', 'The starter prompt is in the composer, not sent', { issues: [510] });

        // ---- #511: the composer is a combobox of the slash popup ------------------
        await fill(ide, `${CHAT} [data-testid="af-input"]`, '/');
        await sleep(400);
        const combo1 = await ide.exec((chat) => {
            const input = document.querySelector(`${chat} [data-testid="af-input"]`);
            const popup = document.getElementById(input.getAttribute('aria-controls'));
            return {
                role: input.getAttribute('role'), haspopup: input.getAttribute('aria-haspopup'), expanded: input.getAttribute('aria-expanded'),
                popupRole: popup?.getAttribute('role'), popupHidden: popup?.hidden, options: [...(popup?.querySelectorAll('[role="option"]') ?? [])].map((o) => o.id),
                active: input.getAttribute('aria-activedescendant'),
            };
        }, CHAT);
        await pressKeys(ide, 'ArrowDown');
        const combo2 = await ide.exec((chat) => {
            const input = document.querySelector(`${chat} [data-testid="af-input"]`);
            const active = document.getElementById(input.getAttribute('aria-activedescendant'));
            return { active: input.getAttribute('aria-activedescendant'), selected: active?.getAttribute('aria-selected'), text: active?.textContent };
        }, CHAT);
        await evidence.shot(ide.page(), 'slash-combobox', 'Typing / opens the slash popup that the composer controls as a combobox', { issues: [511] });
        await pressKeys(ide, 'Escape');
        const combo3 = await ide.exec((chat) => document.querySelector(`${chat} [data-testid="af-input"]`).getAttribute('aria-expanded'), CHAT);
        await evidence.check('The composer is a combobox wired to the slash popup: expanded, aria-controls a listbox, aria-activedescendant follows the arrow keys', () => {
            assert.equal(combo1.role, 'combobox');
            assert.equal(combo1.haspopup, 'listbox');
            assert.equal(combo1.expanded, 'true');
            assert.equal(combo1.popupRole, 'listbox');
            assert.equal(combo1.popupHidden, false);
            assert.ok(combo1.options.length >= 2, JSON.stringify(combo1));
            assert.equal(combo1.active, combo1.options[0]);
            assert.equal(combo2.active, combo1.options[1]);
            assert.equal(combo2.selected, 'true');
            assert.equal(combo3, 'false', 'Esc closes the popup and the combobox collapses');
            return { options: combo1.options.length, active: combo2.text };
        }, { issues: [511] });
        await fill(ide, `${CHAT} [data-testid="af-input"]`, '');

        // ---- #511: the header in a wide and a narrow column ------------------------
        const header = () => ide.exec((chat) => {
            const root = document.querySelector(chat);
            const buttons = [...root.querySelectorAll('.af-header-button')].filter((b) => !b.hidden && b.offsetParent);
            return {
                chatWidth: Math.round(root.getBoundingClientRect().width),
                buttons: buttons.map((b) => ({ aria: b.getAttribute('aria-label'), label: getComputedStyle(b.querySelector('.af-header-label')).display !== 'none', width: Math.round(b.getBoundingClientRect().width) })),
            };
        }, CHAT);
        // Narrow first: a small window, the chats list beside the chat.
        await setWindowSize(ide, 960, 860);
        const narrow = await header();
        await evidence.shot(ide.page(), 'header-narrow', 'A narrow chat column: the header buttons keep only their icon', { issues: [511] });
        // Wide: a bigger window and the live-analysis column hidden, so the chat gets the room.
        await setWindowSize(ide, 1600, 1000);
        await ide.exec(() => { document.querySelector('[data-testid="af-dock-hide"]')?.click(); return true; });
        await sleep(600);
        const wide = await header();
        await evidence.shot(ide.page(), 'header-wide', 'A wide chat column: the header buttons show icon and label', { issues: [511] });
        await evidence.check('Header buttons show their label in a wide chat and turn icon-only below ~640px, keeping an aria-label', () => {
            assert.ok(wide.chatWidth > 640, `wide chat is ${wide.chatWidth}px`);
            assert.ok(narrow.chatWidth <= 640, `narrow chat is ${narrow.chatWidth}px`);
            assert.ok(wide.buttons.length > 0 && wide.buttons.every((b) => b.label), JSON.stringify(wide));
            assert.ok(narrow.buttons.length > 0 && narrow.buttons.every((b) => !b.label && b.aria), JSON.stringify(narrow));
            return { wide: wide.chatWidth, narrow: narrow.chatWidth, buttons: narrow.buttons.map((b) => b.aria) };
        }, { issues: [511] });
        await evidence.check('Header buttons have a hover style', () => ide.exec(() => {
            const rules = [];
            for (const sheet of document.styleSheets) { try { for (const rule of sheet.cssRules) { if (/\.af-header-button:hover/.test(rule.selectorText || '')) { rules.push(rule.cssText); } } } catch { /* cross-origin */ } }
            if (rules.length === 0) { throw new Error('no :hover rule for .af-header-button'); }
            return rules;
        }), { issues: [511] });

        // ---- #510 New activity pill, #511 aria-busy + announcements while streaming --------
        await recordAnnouncer(ide);
        const lines = Array.from({ length: 70 }, (_, i) => `- Step ${String(i + 1).padStart(2, '0')} of the architecture tour`).join('\n');
        mock.push({ text: `Here is the tour.\n\n${lines}\n\nEnd of the tour.`, chunkDelayMs: 45 });
        await sendPrompt(ide, 'Explain this project\'s architecture');
        await waitForStatus(ide, 'running');
        await ide.waitFor((chat) => { const t = document.querySelector(`${chat} [data-testid="af-transcript"]`); return t.scrollHeight > t.clientHeight + 150; }, { args: [CHAT], timeout: 20000, what: 'the reply to overflow the transcript' });
        const busyWhileRunning = await ide.exec((chat) => document.querySelector(`${chat} [data-testid="af-transcript"]`).getAttribute('aria-busy'), CHAT);
        await ide.exec((chat) => { const t = document.querySelector(`${chat} [data-testid="af-transcript"]`); t.scrollTop = 0; t.dispatchEvent(new Event('scroll')); return true; }, CHAT);
        const pill = await evidence.check('Scrolled up while output arrives: the "New activity" pill appears', () => ide.waitFor((chat) => {
            const node = document.querySelector(`${chat} [data-testid="af-new-activity"]`);
            return node && !node.hidden && node.offsetParent ? node.textContent.trim() : null;
        }, { args: [CHAT], timeout: 8000, what: 'the New activity pill' }), { issues: [510] });
        if (pill) { await evidence.shot(ide.page(), 'new-activity', 'Scrolled up during a streamed reply: the "New activity" pill', { issues: [510] }); }
        await clickEl(ide, `${CHAT} [data-testid="af-new-activity"]`, 'New activity').catch(() => undefined);
        await sleep(300);
        await evidence.check('Clicking the pill scrolls to the latest output and hides the pill', async () => {
            const after = await ide.exec((chat) => {
                const t = document.querySelector(`${chat} [data-testid="af-transcript"]`);
                return { gap: t.scrollHeight - t.scrollTop - t.clientHeight, pillHidden: document.querySelector(`${chat} [data-testid="af-new-activity"]`).hidden };
            }, CHAT);
            assert.ok(after.gap < 40, JSON.stringify(after));
            assert.equal(after.pillHidden, true);
        }, { issues: [510] });
        await waitForAssistant(ide, /End of the tour\./);
        await waitForStatus(ide, 'idle');
        await sleep(500);
        const busyAfter = await ide.exec((chat) => document.querySelector(`${chat} [data-testid="af-transcript"]`).getAttribute('aria-busy'), CHAT);
        const spokenStream = await announced(ide);
        await evidence.check('The transcript is aria-busy while the agent streams and not after', () => {
            assert.equal(busyWhileRunning, 'true');
            assert.equal(busyAfter, 'false');
        }, { issues: [511] });
        await evidence.check('During a streamed reply the status region speaks once, "The agent finished.", never the stream', () => {
            assert.deepEqual(spokenStream, ['The agent finished.']);
        }, { issues: [511] });

        // ---- #511: permission and error announcements ------------------------------
        await recordAnnouncer(ide);
        mock.push(
            { toolCalls: [{ name: 'write_file', arguments: { path: 'NOTES.md', content: '# Notes\n' } }] },
            { text: 'Wrote the notes.' },
        );
        await sendPrompt(ide, 'Create NOTES.md');
        await ide.waitFor(() => !!document.querySelector('[data-testid="af-permission"]:not(.is-resolved) button:not(:disabled)'), { timeout: 30000, what: 'the permission request' })
            .catch(async (error) => { await evidence.shot(ide.page(), 'debug-permission', 'debug: no permission request'); throw error; });
        await sleep(500);
        const statusAwaiting = await chatStatus(ide);
        const spokenPermission = await announced(ide);
        await answerPermission(ide);
        await waitForAssistant(ide, /Wrote the notes\./);
        await waitForStatus(ide, 'idle');
        await sleep(500);
        const spokenAfterPermission = await announced(ide);
        await evidence.check('A permission request is announced ("Needs permission: ..."), then "The agent finished."', () => {
            assert.equal(statusAwaiting, 'awaiting');
            assert.equal(spokenPermission.length, 1, JSON.stringify(spokenPermission));
            assert.match(spokenPermission[0], /^Needs permission: .*NOTES\.md/);
            assert.deepEqual(spokenAfterPermission.slice(1), ['The agent finished.']);
        }, { issues: [511] });

        await recordAnnouncer(ide);
        mock.push({ error: { status: 400, message: 'mock: the model crashed' } });
        await sendPrompt(ide, 'Trigger an error');
        await waitForStatus(ide, 'error', 30000).catch(() => undefined);
        await sleep(800);
        const errorState = { status: await chatStatus(ide), spoken: await announced(ide), shown: await ide.exec(() => document.querySelector('[data-testid="af-chat"]')?.innerText.slice(-600) ?? '') };
        await evidence.shot(ide.page(), 'turn-error', 'A failed turn (the model server answered 400)', { issues: [511] });
        await evidence.check('A failed turn is announced once ("The agent ran into an error.")', () => {
            assert.equal(errorState.status, 'error', JSON.stringify(errorState));
            assert.deepEqual(errorState.spoken, ['The agent ran into an error.']);
        }, { issues: [511] });
        await evidence.check('The failed turn shows the model server\'s own error, not "Internal error"', () => {
            assert.match(errorState.shown, /mock: the model crashed/);
            assert.doesNotMatch(errorState.shown, /Internal error/i);
            return errorState.shown.trim().split('\n').slice(-3);
        }, { issues: [573] });

        // ---- #510: double Esc, Stop button ------------------------------------------
        await recordAnnouncer(ide);
        mock.push({ text: 'Working on a long task...', hangUntilAbort: true });
        await sendPrompt(ide, 'Start a long task');
        await waitForStatus(ide, 'running');
        await sleep(800);
        await ide.exec((chat) => { document.querySelector(`${chat} [data-testid="af-input"]`).focus(); return true; }, CHAT);
        await pressKeys(ide, 'Escape');
        await sleep(200);
        const armed = await ide.exec((chat) => {
            const note = document.querySelector(`${chat} [data-testid="af-queue"]`);
            return { visible: !note.hidden, text: note.textContent.trim() };
        }, CHAT);
        await evidence.shot(ide.page(), 'esc-armed', 'First Esc during a running turn: "Press Esc again to stop", the turn goes on', { issues: [510] });
        await sleep(2000);
        const afterOneEsc = { status: await chatStatus(ide), note: await ide.exec((chat) => document.querySelector(`${chat} [data-testid="af-queue"]`).hidden, CHAT), aborted: mock.requests.at(-1).aborted };
        await evidence.check('One Esc only arms ("Press Esc again to stop") and disarms after 1.5 s: the turn keeps running', () => {
            assert.deepEqual(armed, { visible: true, text: 'Press Esc again to stop' });
            assert.equal(afterOneEsc.status, 'running');
            assert.equal(afterOneEsc.note, true);
            assert.equal(afterOneEsc.aborted, false);
        }, { issues: [510] });
        await ide.exec((chat) => { document.querySelector(`${chat} [data-testid="af-input"]`).focus(); return true; }, CHAT);
        await pressKeys(ide, 'Escape', 'Escape');
        await evidence.check('Esc twice within 1.5 s stops the turn (the model request is aborted, "The agent stopped." is announced)', async () => {
            await waitForStatus(ide, 'idle', 15000);
            await sleep(500);
            assert.equal(mock.requests.at(-1).aborted, true);
            const spoken = await announced(ide);
            assert.ok(spoken.includes('The agent stopped.'), JSON.stringify(spoken));
            return spoken;
        }, { issues: [510, 511] });

        mock.push({ text: 'Another long task...', hangUntilAbort: true });
        await sendPrompt(ide, 'Start another long task');
        await waitForStatus(ide, 'running');
        await sleep(500);
        const stopButton = await ide.exec((chat) => { const b = document.querySelector(`${chat} [data-testid="af-send"]`); return { action: b.dataset.action, label: b.getAttribute('aria-label'), disabled: b.disabled }; }, CHAT);
        await clickEl(ide, `${CHAT} [data-testid="af-send"]`, 'Stop');
        await evidence.check('The Stop button still stops a running turn with one click', async () => {
            assert.deepEqual(stopButton, { action: 'stop', label: 'Stop', disabled: false });
            await waitForStatus(ide, 'idle', 15000);
            await sleep(300);
            assert.equal(mock.requests.at(-1).aborted, true);
        }, { issues: [510] });

        await evidence.check('Unit tests of the pure helpers (chatPhase, starterPrompts, escapeIntent, chatAnnouncement) pass', () => unitTest('chatStates.test.ts'));
    },
};
