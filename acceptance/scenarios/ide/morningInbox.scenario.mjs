// #942 (M1, epic #941): the session inbox of the Chats view, in the real IDE
// window with a local mock model standing in for the agents. Five chats: one
// waits for an approval, one fails, one finishes unread, one is read, one
// works for a long time. Then: Ctrl+Shift+J walks the chats that need the
// person (approval > failed > unread, wrapping); a chat's context menu
// snoozes it (an hour, until it changes) into the folded Snoozed group, and
// the "until it changes" one comes back when its turn ends; the filter and
// sort menu (Working, Done, by name); Ctrl+] / Ctrl+[ cycle this project's
// chats; and after a restart (light theme this time) the snooze and the
// filter are still there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { startMockModel, lastUserText } from '../../fixtures/mockModel.mjs';
import { addLocalModel, clickEl, closeToasts, newChat, runUnitTests, sendPrompt, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { launchIsolated } from '../../lib/overnightHelpers.mjs';

const ROW = '[data-testid="af-session"]';
const SETTINGS = { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false };

function router(routes) {
    return (body) => {
        const text = lastUserText(body);
        const hit = Object.entries(routes).find(([prompt]) => text.startsWith(prompt));
        return hit ? hit[1] : { text: 'ok' };
    };
}

/** The rows as a person reads them: which group, title, status. */
function listRows(ide) {
    return ide.exec((row) => [...document.querySelectorAll(row)].map((node) => ({
        group: node.closest('[data-testid="af-needs-you"]') ? 'needs' : node.closest('[data-testid="af-snoozed"]') ? 'snoozed' : 'project',
        session: node.dataset.session,
        title: node.querySelector('.af-session-title')?.textContent.trim(),
        status: node.dataset.status,
        sub: node.querySelector('.af-session-sub')?.textContent.trim(),
    })), ROW);
}

function activeChatTitle(ide) {
    return ide.exec(() => [...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent)?.querySelector('.af-chat-title')?.textContent.trim() ?? null);
}

/** Real key strokes (WebDriver actions): `mods` held while `key` is pressed. */
async function chord(ide, mods, key) {
    const codes = { Control: '\uE009', Shift: '\uE008' };
    const actions = [...mods.map((mod) => ({ type: 'keyDown', value: codes[mod] })), { type: 'keyDown', value: key }, { type: 'keyUp', value: key }, ...mods.reverse().map((mod) => ({ type: 'keyUp', value: codes[mod] }))];
    await ide.request('POST', ide.session('/actions'), { actions: [{ type: 'key', id: 'kbd', actions }] });
    await ide.request('DELETE', ide.session('/actions')).catch(() => {});
    await sleep(1200);
}

/** Moves the focus off the composer (where the keys would type), onto the open chat's transcript. */
function focusTranscript(ide) {
    return ide.exec(() => {
        document.activeElement?.blur?.();
        const transcript = [...document.querySelectorAll('[data-testid="af-transcript"]')].find((node) => node.offsetParent);
        transcript?.focus();
        return true;
    });
}

/** Opens a chat row's context menu with a real right click. */
async function rightClickRow(ide, title, group = 'project') {
    const box = await ide.exec((row, wanted, where) => {
        const node = [...document.querySelectorAll(row)].find((candidate) => candidate.querySelector('.af-session-title')?.textContent.trim() === wanted
            && (where === 'snoozed' ? candidate.closest('[data-testid="af-snoozed"]') : !candidate.closest('[data-testid="af-needs-you"], [data-testid="af-snoozed"]')));
        if (!node) { return null; }
        node.scrollIntoView({ block: 'nearest' });
        const rect = node.getBoundingClientRect();
        return { x: Math.round(rect.left + 60), y: Math.round(rect.top + rect.height / 2) };
    }, ROW, title, group);
    if (!box) { throw new Error(`no row ${title} in ${group}`); }
    const at = { type: 'pointerMove', duration: 0, x: box.x, y: box.y, origin: 'viewport' };
    await ide.request('POST', ide.session('/actions'), { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [at, { type: 'pointerDown', button: 2 }, { type: 'pointerUp', button: 2 }] }] });
    await ide.request('DELETE', ide.session('/actions')).catch(() => {});
    await ide.waitFor(() => !!document.querySelector('[data-testid="context-menu"]'), { what: 'the chat menu' });
}

async function openViewMenu(ide) {
    await clickEl(ide, '[data-testid="af-view-menu"]', 'the filter and sort menu');
    await ide.waitFor(() => !!document.querySelector('[data-testid="context-menu"]'), { what: 'the filter and sort menu' });
}

function menuState(ide) {
    return ide.exec(() => [...document.querySelectorAll('[data-testid="context-menu"] .context-menu-item')].map((node) => ({ label: node.querySelector('.context-menu-label')?.textContent, role: node.getAttribute('role'), checked: node.getAttribute('aria-checked') })));
}

export default {
    id: 'ide-morning-inbox',
    title: 'IDE: the session inbox (snooze, filter and sort, Ctrl+Shift+J to the next chat needing input, Ctrl+[ / Ctrl+] between chats)',
    layer: 'ide',
    issues: [942],
    manual: [
        { name: 'macOS: Cmd+Shift+J opens the next chat needing input; Ctrl+[ / Ctrl+] cycle the chats', why: 'the IDE layer runs on Linux only' },
        { name: 'Windows: the same keys, and Ctrl+[ / Ctrl+] still outdent / indent inside an editor', why: 'the IDE layer runs on Linux only' },
        { name: '"Until tomorrow" brings the chat back at 08:00 the next morning', why: 'a night of wall-clock time; the rule is unit-tested in the shared core' },
        { name: 'VS Code extension: "Code-XR: Go to Next Agent Session Needing Input" opens the next finished Claude Code / Codex session in XR', why: 'needs real agent transcripts in ~/.claude or ~/.codex and the extension host; the order is the shared core\'s, unit-tested' },
        { name: 'A screen reader reads the menus (radio items with their state) and the Snoozed group', why: 'the run checks roles and names, not how Orca reads them' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const dir = evidence.dir ?? os.tmpdir();
        const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-acceptance-profile-inbox-'));
        const project = new DemoProject(scratchDir('morning-inbox'));
        const mock = await startMockModel({ script: [] });
        let session = await launchIsolated({ project, profile, settings: { ...SETTINGS, 'workbench.colorTheme': 'dark' } });
        let { ide } = session;
        try {
            await setWindowSize(ide, 1600, 1000).catch(() => undefined);
            await ide.trustFolder();
            const agentRef = await addLocalModel(ide, mock);

            mock.push(...Array.from({ length: 6 }, () => router({
                'Approval chat': { toolCalls: [{ name: 'write_file', arguments: { path: 'APPROVAL.md', content: 'x\n' } }], delayMs: 2500 },
                'Failing chat': { error: { status: 400, message: 'mock failure' }, delayMs: 2500 },
                'Finished chat': { text: 'Finished.', delayMs: 2500 },
                'Read chat': { text: 'Read me.', delayMs: 500 },
                'Long chat': { text: 'Long work done.', delayMs: 40000 },
            })));
            const ids = {};
            ids['Read chat'] = await newChat(ide, agentRef);
            await sendPrompt(ide, 'Read chat');
            await sleep(2500);
            ids['Approval chat'] = await newChat(ide, agentRef);
            await sendPrompt(ide, 'Approval chat');
            ids['Failing chat'] = await newChat(ide, agentRef);
            await sendPrompt(ide, 'Failing chat');
            ids['Finished chat'] = await newChat(ide, agentRef);
            await sendPrompt(ide, 'Finished chat');
            ids['Long chat'] = await newChat(ide, agentRef);
            await sendPrompt(ide, 'Long chat');
            const longStarted = Date.now();
            ids['Empty chat'] = await newChat(ide, agentRef);
            await ide.waitFor((row) => [...document.querySelectorAll(row)].filter((node) => node.closest('[data-testid="af-needs-you"]')).length >= 3, { args: [ROW], timeout: 30000, what: 'three chats in Needs you' });
            await closeToasts(ide);

            // ---- Ctrl+Shift+J ------------------------------------------------------------
            await focusTranscript(ide);
            const walk = [];
            for (let i = 0; i < 4; i += 1) {
                await chord(ide, ['Control', 'Shift'], 'j');
                walk.push(await activeChatTitle(ide));
                await focusTranscript(ide);
            }
            await evidence.check('Ctrl+Shift+J walks the chats that need the person: approval, failed, unread, then wraps to the approval', () => {
                assert.deepEqual(walk, ['Approval chat', 'Failing chat', 'Finished chat', 'Approval chat']);
                return walk;
            });

            // ---- Snooze ----------------------------------------------------------------------
            await rightClickRow(ide, 'Long chat');
            await clickEl(ide, '[data-testid="af-session-snooze"]', 'Snooze');
            await ide.waitFor(() => !!document.querySelector('[data-testid="context-submenu"]'), { what: 'the Snooze submenu' });
            const submenu = await ide.exec(() => [...document.querySelectorAll('[data-testid="context-submenu"] .context-menu-label')].map((node) => node.textContent));
            await evidence.shot(ide.page(), 'snooze-menu-dark', 'A chat\'s context menu: Open, Snooze (For 1 hour, Until tomorrow, Until it changes), Rename, Delete');
            await clickEl(ide, '[data-testid="af-snooze-change"]', 'Until it changes');
            await sleep(1200);
            await rightClickRow(ide, 'Read chat');
            await clickEl(ide, '[data-testid="af-session-snooze"]', 'Snooze');
            await ide.waitFor(() => !!document.querySelector('[data-testid="af-snooze-hour"]'), { what: 'For 1 hour' });
            await clickEl(ide, '[data-testid="af-snooze-hour"]', 'For 1 hour');
            await sleep(1200);
            const folded = await ide.exec(() => ({ hidden: document.querySelector('[data-testid="af-snoozed"]').hidden, expanded: document.querySelector('[data-testid="af-snoozed-head"]').getAttribute('aria-expanded'), count: document.querySelector('[data-testid="af-snoozed-head"] .af-project-count')?.textContent }));
            await clickEl(ide, '[data-testid="af-snoozed-head"]', 'the Snoozed group');
            await sleep(500);
            const snoozedRows = await listRows(ide);
            await evidence.check('Snoozed chats leave the list into a "Snoozed" group, folded, that says until when', () => {
                assert.deepEqual(submenu, ['For 1 hour', 'Until tomorrow', 'Until it changes']);
                assert.deepEqual(folded, { hidden: false, expanded: 'false', count: '2' });
                const snoozed = snoozedRows.filter((row) => row.group === 'snoozed');
                assert.deepEqual(snoozed.map((row) => row.title).sort(), ['Long chat', 'Read chat']);
                assert.ok(!snoozedRows.some((row) => row.group === 'project' && ['Long chat', 'Read chat'].includes(row.title)), JSON.stringify(snoozedRows));
                assert.match(snoozed.find((row) => row.title === 'Long chat').sub, /^Until it changes/);
                assert.match(snoozed.find((row) => row.title === 'Read chat').sub, /^Until \d{1,2}:\d\d/);
                return snoozed.map((row) => `${row.title}: ${row.sub}`);
            });
            await evidence.shot(ide.page(), 'snoozed-group-dark', 'The Snoozed group opened: "Long chat" until it changes, "Read chat" for an hour');

            // ---- Filter and sort ------------------------------------------------------------------
            await openViewMenu(ide);
            const menu = await menuState(ide);
            await evidence.shot(ide.page(), 'filter-menu-dark', 'The filter and sort menu beside Projects: All / Needs you / Working / Done, by last activity or by name');
            await clickEl(ide, '[data-testid="af-filter-done"]', 'Done');
            await sleep(600);
            const done = (await listRows(ide)).filter((row) => row.group === 'project').map((row) => row.title);
            await openViewMenu(ide);
            await clickEl(ide, '[data-testid="af-sort-name"]', 'Sort by name');
            await sleep(600);
            const doneByName = (await listRows(ide)).filter((row) => row.group === 'project').map((row) => row.title);
            const line = await ide.exec(() => ({ hidden: document.querySelector('[data-testid="af-filter-line"]').hidden, text: document.querySelector('[data-testid="af-filter-line"]').textContent, needsHidden: document.querySelector('[data-testid="af-needs-you"]').hidden }));
            await evidence.check('The menu filters the list (Done) and sorts it by name; a line says what is shown, and the pinned group steps aside', () => {
                assert.deepEqual(menu.map((item) => item.label), ['All chats', 'Needs you', 'Working', 'Done', 'Sort by last activity', 'Sort by name']);
                assert.ok(menu.every((item) => item.role === 'menuitemradio'));
                assert.deepEqual(menu.filter((item) => item.checked === 'true').map((item) => item.label), ['All chats', 'Sort by last activity']);
                assert.deepEqual([...done].sort(), ['Failing chat', 'Finished chat', 'New chat']);
                assert.deepEqual(doneByName, ['Failing chat', 'Finished chat', 'New chat']);
                assert.equal(line.hidden, false);
                assert.match(line.text, /Showing: Done/);
                assert.equal(line.needsHidden, true);
                return { done: doneByName, line: line.text };
            });
            await evidence.shot(ide.page(), 'filter-done-dark', 'Filtered to Done and sorted by name, with "Showing: Done · Show all"');

            // ---- Ctrl+] / Ctrl+[ --------------------------------------------------------------------
            await clickEl(ide, `[data-testid="af-projects"] ${ROW}[data-session="${ids['Empty chat']}"]`, 'Empty chat');
            await sleep(1200);
            await focusTranscript(ide);
            const cycle = [];
            await chord(ide, ['Control'], ']'); cycle.push(await activeChatTitle(ide)); await focusTranscript(ide);
            await chord(ide, ['Control'], ']'); cycle.push(await activeChatTitle(ide)); await focusTranscript(ide);
            await chord(ide, ['Control'], ']'); cycle.push(await activeChatTitle(ide)); await focusTranscript(ide);
            await chord(ide, ['Control'], '['); cycle.push(await activeChatTitle(ide)); await focusTranscript(ide);
            await evidence.check('Ctrl+] / Ctrl+[ open the next / previous chat of the list as filtered and sorted, wrapping', () => {
                assert.deepEqual(cycle, ['Failing chat', 'Finished chat', 'New chat', 'Finished chat']);
                return cycle;
            });

            // ---- "Until it changes" ends with the turn -------------------------------------------------
            await openViewMenu(ide);
            await clickEl(ide, '[data-testid="af-filter-all"]', 'All chats');
            await sleep(600);
            const wait = Math.max(0, 40000 - (Date.now() - longStarted)) + 4000;
            await sleep(wait);
            await ide.waitFor((row) => [...document.querySelectorAll(row)].some((node) => node.closest('[data-testid="af-needs-you"]') && node.querySelector('.af-session-title')?.textContent.trim() === 'Long chat'), { args: [ROW], timeout: 30000, what: 'Long chat back in Needs you' }).catch(() => undefined);
            const back = await listRows(ide);
            await evidence.check('The chat snoozed "until it changes" comes back when its turn ends (into Needs you); the one snoozed for an hour stays snoozed', () => {
                assert.ok(back.some((row) => row.group === 'needs' && row.title === 'Long chat'), JSON.stringify(back));
                assert.ok(!back.some((row) => row.group === 'snoozed' && row.title === 'Long chat'));
                assert.ok(back.some((row) => row.group === 'snoozed' && row.title === 'Read chat'));
            });
            await closeToasts(ide);
            await evidence.shot(ide.page(), 'woke-dark', '"Long chat" finished: its snooze ended and it is back under "Needs you"; "Read chat" is still snoozed');

            // Leave the list filtered to Done (by name, still), to see the choice survive the restart.
            await openViewMenu(ide);
            await clickEl(ide, '[data-testid="af-filter-done"]', 'Done');
            await sleep(800);

            // ---- Restart, light theme ----------------------------------------------------------------
            await ide.close();
            const settingsFile = path.join(profile, 'settings.json');
            const kept = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
            fs.writeFileSync(settingsFile, JSON.stringify({ ...kept, ...SETTINGS, 'workbench.colorTheme': 'light' }, null, 2));
            session = await launchIsolated({ project, profile, xdg: session.xdg, settings: undefined });
            ide = session.ide;
            await setWindowSize(ide, 1600, 1000).catch(() => undefined);
            await ide.waitFor((row) => document.querySelectorAll(`[data-testid="af-projects"] ${row}`).length >= 3, { args: [ROW], timeout: 30000, what: 'the chats after the restart' });
            await sleep(1500);
            const restarted = await listRows(ide);
            const restartedLine = await ide.exec(() => document.querySelector('[data-testid="af-filter-line"]').hidden ? null : document.querySelector('[data-testid="af-filter-line"]').textContent);
            await evidence.check('After a restart the snooze is still there (kept beside the chat store) and so is the filter (per user)', () => {
                assert.ok(restarted.some((row) => row.group === 'snoozed' && row.title === 'Read chat'), JSON.stringify(restarted));
                assert.match(restartedLine ?? '', /Showing: Done/);
                const snoozes = path.join(profile, 'agent-sessions', 'snoozes.json');
                const stored = fs.existsSync(snoozes) ? JSON.parse(fs.readFileSync(snoozes, 'utf8')) : null;
                assert.ok(stored && stored[ids['Read chat']]?.kind === 'hour', `snoozes.json: ${JSON.stringify(stored)}`);
                return { snoozed: restarted.filter((row) => row.group === 'snoozed').map((row) => row.title), filter: restartedLine };
            });
            await evidence.shot(ide.page(), 'restart-light', 'Light theme after a restart: still filtered to Done and sorted by name, "Read chat" still snoozed');
            await rightClickRow(ide, 'Read chat', 'snoozed');
            const unsnoozeItem = await ide.exec(() => [...document.querySelectorAll('[data-testid="context-menu"] .context-menu-label')].map((node) => node.textContent));
            await evidence.shot(ide.page(), 'unsnooze-menu-light', 'A snoozed chat\'s menu offers Unsnooze');
            await clickEl(ide, '[data-testid="af-session-unsnooze"]', 'Unsnooze');
            await sleep(1200);
            await openViewMenu(ide);
            await clickEl(ide, '[data-testid="af-filter-all"]', 'All chats');
            await sleep(800);
            const after = await listRows(ide);
            await evidence.check('Unsnooze brings the chat back to its project at once', () => {
                assert.ok(unsnoozeItem.includes('Unsnooze'), JSON.stringify(unsnoozeItem));
                assert.ok(after.some((row) => row.group === 'project' && row.title === 'Read chat'), JSON.stringify(after));
                assert.ok(!after.some((row) => row.group === 'snoozed'));
            });
            await evidence.shot(ide.page(), 'all-light', 'Light theme, all chats sorted by name: "Read chat" is back in its project');

            // ---- The commands: palette and keybindings editor ------------------------------------------------
            await ide.exec(() => { document.activeElement?.blur?.(); return true; });
            await ide.keys('F1');
            await ide.waitFor(() => !!document.querySelector('[data-testid="quick-input-field"]')?.offsetParent, { timeout: 5000, what: 'the command palette' });
            await ide.exec(() => {
                const field = document.querySelector('[data-testid="quick-input-field"]');
                field.value = '>Chat: ';
                field.dispatchEvent(new Event('input', { bubbles: true }));
                return true;
            });
            await sleep(700);
            const palette = await ide.exec(() => [...document.querySelectorAll('[data-testid="quick-input-list"] > *')]
                .map((node) => `${node.querySelector('.quick-input-label')?.textContent.trim()} [${[...node.querySelectorAll('.quick-input-key')].map((key) => key.getAttribute('aria-label')).join(' | ')}]`)
                .filter((text) => /Next Chat|Previous Chat/.test(text)));
            await evidence.shot(ide.page(), 'palette-light', 'The command palette lists Next Chat Needing Input, Next Chat and Previous Chat with their keys');
            await ide.keys('Escape').catch(() => undefined);
            await evidence.check('The command palette lists the three commands with their keys (rebindable like every command)', () => {
                assert.ok(palette.some((text) => /Next Chat Needing Input/.test(text) && /Ctrl\+Shift\+J/.test(text)), JSON.stringify(palette));
                assert.ok(palette.some((text) => /Previous Chat/.test(text) && /Ctrl\+\[/.test(text)), JSON.stringify(palette));
                assert.ok(palette.some((text) => /Next Chat \[/.test(text) && /Ctrl\+\]/.test(text)), JSON.stringify(palette));
                return palette;
            });

            await evidence.check('Unit tests: the shared core rules (extension) and the Chats view model (IDE)', () => runUnitTests(['apps/ide/test/chatsInbox.test.ts', 'apps/ide/test/chatsAttention.test.ts']));
        } catch (error) {
            await ide.screenshot(path.join(dir, 'debug-failure.png')).catch(() => undefined);
            throw error;
        } finally {
            await ide.close().catch(() => undefined);
            await mock.close();
        }
    },
};
