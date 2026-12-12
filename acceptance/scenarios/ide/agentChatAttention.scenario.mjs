// #508 (O6) and #509 (O7): which agent chats need the person, from anywhere
// in the IDE, and a chats list that stays calm while agents work. Real
// local-model chats (fixtures/mockModel.mjs) in two projects sharing one
// profile: one waits for an approval, one fails, two finish unread (one of
// them in the other project). Then the pinned "Needs you" group, the Chats
// badge, the status bar, the "Next Chat Needing Attention" chord, one toast
// per chat, toasts that pause while read, and the list keeping a rename
// field, a delete confirmation and the keyboard focus through background
// refreshes, with roving tabindex.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, REPO_ROOT, scratchDir } from '../../lib/project.mjs';
import { startMockModel, lastUserText } from '../../fixtures/mockModel.mjs';
import { addLocalModel, clickEl, fill, newChat, pressKeys, sendPrompt, sleep, typeText, waitForStatus } from '../../lib/agentchatHelpers.mjs';

const ROW = '[data-testid="af-session"]';

/** A turn chosen by the prompt it answers, so chats that run at the same time get their own script. */
function router(routes) {
    return (body) => {
        const text = lastUserText(body);
        const hit = Object.entries(routes).find(([prompt]) => text.startsWith(prompt));
        return hit ? hit[1] : { text: 'ok' };
    };
}

/** The chat rows as a person reads them: in the pinned group or a project, title, status, unread. */
function listRows(ide) {
    return ide.exec((row) => [...document.querySelectorAll(row)].map((node) => ({
        group: node.closest('[data-testid="af-needs-you"]') ? 'needs' : 'project',
        session: node.dataset.session,
        title: node.querySelector('.af-session-title')?.textContent.trim(),
        status: node.dataset.status,
        unread: node.querySelector('.af-dot')?.dataset.unread === 'true',
        tabIndex: node.tabIndex,
    })), ROW);
}

function toasts(ide) {
    return ide.exec(() => [...document.querySelectorAll('[data-testid="notification"]')].map((node) => ({ severity: node.dataset.severity, text: node.querySelector('.notification-message')?.textContent.trim() })));
}

function activeChatTitle(ide) {
    return ide.exec(() => document.querySelector('[data-testid="af-chat"]:not([hidden]) .af-chat-title')?.textContent.trim()
        ?? [...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent)?.querySelector('.af-chat-title')?.textContent.trim() ?? null);
}

function focusedRow(ide) {
    return ide.exec(() => {
        const node = document.activeElement;
        return { session: node?.dataset?.session ?? null, testid: node?.dataset?.testid ?? null, tag: node?.tagName, cls: node?.className };
    });
}

/** Focuses a chat row of the projects list, by title or session id. */
async function focusRow(ide, title) {
    const ok = await ide.exec((row, wanted) => {
        const node = [...document.querySelectorAll(row)].find((candidate) => (candidate.dataset.session === wanted || candidate.querySelector('.af-session-title')?.textContent.trim() === wanted) && !candidate.closest('[data-testid="af-needs-you"]'));
        node?.focus();
        return !!node && document.activeElement === node;
    }, ROW, title);
    if (!ok) { throw new Error(`no row ${title} to focus`); }
}

/** Starts a slow turn in a chat of its own, so the list refreshes in the background while the person works in it. */
async function backgroundTurn(ide, mock, sessions, title, delayMs) {
    mock.push({ text: `${title} done`, delayMs });
    const rowTitle = await ide.exec((row, id) => document.querySelector(`${row}[data-session="${id}"] .af-session-title`)?.textContent.trim(), ROW, sessions[title]);
    await clickEl(ide, `[data-testid="af-projects"] ${ROW}[data-session="${sessions[title]}"]`, title);
    await ide.waitFor((wanted) => [...document.querySelectorAll('[data-testid="af-chat"]')].some((node) => node.offsetParent && node.querySelector('.af-chat-title')?.textContent.trim() === wanted), { args: [rowTitle], what: `the chat ${title}` });
    const requests = mock.chats().length;
    await sendPrompt(ide, `${title} again`);
    return requests;
}

export default {
    id: 'ide-agent-chat-attention',
    title: 'IDE: chats that need you (pinned group, badge, status bar, next-chat chord), one toast per chat, a calm keyboard-friendly list',
    layer: 'ide',
    issues: [508, 509, 574],
    manual: [
        { name: 'Windows and macOS: the badge, status bar, chord (Cmd+K Cmd+N on macOS) and toasts behave the same', why: 'the IDE layer runs on Linux only', issues: [508, 509] },
        { name: 'Overnight feel: with several real agents the UI stays calm (no toast pile-up, no flicker in the list)', why: 'judged over a long real session with Claude Code / Codex accounts, which the environment does not have', issues: [509] },
    ],
    async run({ evidence, ...context }) {
        context.dir = evidence.dir;
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const env = await context.shared('agentchat:attention', async () => {
            const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-acceptance-profile-agentchat-'));
            const projectB = new DemoProject(scratchDir('agentchat-b'));
            const projectA = new DemoProject(scratchDir('agentchat-a'));
            const mock = await startMockModel({ script: [] });
            // ---- Project B: a chat that finishes while another one is on screen (unread), then the window closes.
            const ideB = await IdeDriver.launch({ folder: projectB.root, profile, settings: { 'workbench.welcomeTour': false } });
            try {
                await ideB.trustFolder();
                const agentRef = await addLocalModel(ideB, mock);
                mock.push({ text: 'Project B is fine.', delayMs: 3500 });
                await newChat(ideB, agentRef);
                await sendPrompt(ideB, 'Project B chat');
                await sleep(800);
                await newChat(ideB, agentRef);
                await ideB.waitFor((row) => [...document.querySelectorAll(row)].some((node) => node.querySelector('.af-session-title')?.textContent.trim() === 'Project B chat' && node.querySelector('.af-dot')?.dataset.unread === 'true'), { args: [ROW], timeout: 30000, what: 'Project B chat unread' });
                await sleep(1000);
            } catch (error) {
                await ideB.screenshot(path.join(context.dir ?? os.tmpdir(), 'debug-project-b.png')).catch(() => undefined);
                throw error;
            } finally {
                await ideB.close();
            }
            // ---- Project A, same profile: the chats of both projects are listed.
            // No guided tour over the second window (it starts on a second run): the setting is added to the profile's own.
            const settingsFile = path.join(profile, 'settings.json');
            const kept = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
            fs.writeFileSync(settingsFile, JSON.stringify({ ...kept, 'workbench.welcomeTour': false }, null, 2));
            const ide = await IdeDriver.launch({ folder: projectA.root, profile });
            await ide.trustFolder();
            return { ide, mock, projectA, projectB, close: async () => { await ide.close(); await mock.close(); } };
        });
        const { ide, mock } = env;
        const agentRef = await ide.waitFor(() => [...document.querySelectorAll('[data-testid="af-new-agent"] option')].find((o) => o.textContent.trim() === 'Mock coder')?.value ?? null, { timeout: 20000, what: 'the local model kept in the profile' });

        // Record every toast that appears, by its text (a replaced toast leaves the DOM).
        await ide.exec(() => {
            window.__toastLog = [];
            new MutationObserver((records) => {
                for (const record of records) {
                    for (const node of record.addedNodes) {
                        if (node.dataset?.testid === 'notification') { window.__toastLog.push(node.querySelector('.notification-message')?.textContent.trim() ?? ''); }
                    }
                }
            }).observe(document.body, { childList: true, subtree: true });
            return true;
        });

        // Four chats started one after the other; each answers after a delay, while a later chat is on screen.
        mock.push(...Array.from({ length: 4 }, () => router({
            'Approval chat': { toolCalls: [{ name: 'write_file', arguments: { path: 'APPROVAL.md', content: 'x\n' } }], delayMs: 3000 },
            'Failing chat': { error: { status: 400, message: 'mock failure' }, delayMs: 3000 },
            'Finished chat': { text: 'First answer.', delayMs: 3000 },
            'Second message from elsewhere': { text: 'Second answer.', delayMs: 1500 },
        })));
        const sessions = {};
        sessions['Approval chat'] = await newChat(ide, agentRef);
        await sendPrompt(ide, 'Approval chat');
        sessions['Failing chat'] = await newChat(ide, agentRef);
        await sendPrompt(ide, 'Failing chat');
        sessions['Finished chat'] = await newChat(ide, agentRef);
        await sendPrompt(ide, 'Finished chat');
        sessions['Background chat'] = await newChat(ide, agentRef);
        // The person stays on this empty chat while the others work.

        // #509: "Finished chat" finishes twice while hidden (its second message comes from outside this window,
        // through the IPC API the other windows and Remote Control use): one toast must remain, the newer.
        const finishedToast = await evidence.check('Two "finished" events of one chat leave one toast: the second replaced the first', async () => {
            await ide.waitFor(() => (window.__toastLog || []).some((text) => text.startsWith('Finished chat')), { timeout: 30000, what: 'the first finished toast of Finished chat' });
            await ide.exec((id) => window.codexr.agentSessions.prompt(id, 'Second message from elsewhere').then(() => true), sessions['Finished chat']);
            await ide.waitFor(() => (window.__toastLog || []).filter((text) => text.startsWith('Finished chat')).length >= 2, { timeout: 30000, what: 'the second finished toast of Finished chat' });
            await sleep(300);
            const now = (await toasts(ide)).filter((toast) => toast.text.startsWith('Finished chat'));
            assert.equal(now.length, 1, JSON.stringify(now));
            assert.equal(now[0].severity, 'info');
            return { shownOverTime: (await ide.exec(() => window.__toastLog)).filter((text) => text.startsWith('Finished chat')), onScreen: now };
        }, { issues: [509] });
        // Hover it straight away (it fades after 10 s unless read).
        if (finishedToast) {
            const box = await ide.exec(() => {
                const node = [...document.querySelectorAll('[data-testid="notification"]')].find((toast) => toast.querySelector('.notification-message')?.textContent.startsWith('Finished chat'));
                node.scrollIntoView({ block: 'nearest' });
                const rect = node.getBoundingClientRect();
                return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + 12) };
            });
            await ide.request('POST', ide.session('/actions'), { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', duration: 0, x: box.x, y: box.y, origin: 'viewport' }] }] });
            await evidence.shot(ide.page(), 'toasts', 'One toast per chat: approval (warning), failure (error), finished (info, hovered)', { issues: [509] });
            await sleep(11500);
            const stillHovered = (await toasts(ide)).some((toast) => toast.text.startsWith('Finished chat'));
            await ide.request('POST', ide.session('/actions'), { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', duration: 0, x: 400, y: 500, origin: 'viewport' }] }] });
            await ide.request('DELETE', ide.session('/actions')).catch(() => {});
            // Keyboard: focus its "Open chat" button, the timer holds again.
            await ide.exec(() => {
                const node = [...document.querySelectorAll('[data-testid="notification"]')].find((toast) => toast.querySelector('.notification-message')?.textContent.startsWith('Finished chat'));
                node?.querySelector('.notification-actions button')?.focus();
                return true;
            });
            await sleep(11500);
            const stillFocused = (await toasts(ide)).some((toast) => toast.text.startsWith('Finished chat'));
            await ide.exec(() => { document.activeElement?.blur(); document.querySelector('[data-testid="af-chat"] [data-testid="af-input"]')?.focus(); return true; });
            let goneAfter = null;
            try {
                await ide.waitFor(() => ![...document.querySelectorAll('[data-testid="notification"]')].some((toast) => toast.querySelector('.notification-message')?.textContent.startsWith('Finished chat')), { timeout: 14000, what: 'the finished toast to fade' });
                goneAfter = true;
            } catch { goneAfter = false; }
            await evidence.check('The info toast stays while hovered (11.5 s > its 10 s) and while its button has the focus, and fades once left', () => {
                assert.equal(stillHovered, true, 'gone while hovered');
                assert.equal(stillFocused, true, 'gone while focused');
                assert.equal(goneAfter, true, 'still there after being left');
            }, { issues: [509] });
        }
        await evidence.check('The approval and the failure each have one toast (warning, error)', async () => {
            const all = await toasts(ide);
            const approval = all.filter((toast) => toast.text.startsWith('Approval chat'));
            const failing = all.filter((toast) => toast.text.startsWith('Failing chat'));
            assert.equal(approval.length, 1, JSON.stringify(all));
            assert.equal(approval[0].severity, 'warning');
            assert.equal(failing.length, 1, JSON.stringify(all));
            assert.equal(failing[0].severity, 'error');
            return all;
        }, { issues: [509] });

        // ---- #508: the pinned group, badge, status bar --------------------------------
        await ide.waitFor((row) => [...document.querySelectorAll(row)].filter((node) => node.closest('[data-testid="af-needs-you"]')).length >= 4, { args: [ROW], timeout: 20000, what: 'four chats in Needs you' }).catch(() => undefined);
        const rows = await listRows(ide);
        const pinned = rows.filter((row) => row.group === 'needs');
        sessions['Project B chat'] = rows.find((row) => row.title === 'Project B chat')?.session;
        await evidence.check('"Needs you" is pinned at the top, across projects, ordered approval > failed > unread (newest first)', () => {
            assert.deepEqual(pinned.map((row) => row.title), ['Approval chat', 'Failing chat', 'Finished chat', 'Project B chat'], JSON.stringify(pinned));
            assert.deepEqual(pinned.map((row) => row.status), ['awaiting', 'error', 'idle', 'idle']);
            assert.equal(rows[0].group, 'needs');
            return pinned.map((row) => `${row.title} (${row.status}${row.unread ? ', unread' : ''})`);
        }, { issues: [508] });
        await evidence.check('Project B\'s chat comes from the other project of the same profile', () => ide.exec((root) => {
            const sections = [...document.querySelectorAll('[data-testid="af-projects"] .af-project')].map((section) => ({ root: section.dataset.root, current: section.dataset.current, titles: [...section.querySelectorAll('.af-session-title')].map((node) => node.textContent.trim()) }));
            const other = sections.find((section) => section.root === root);
            if (!other || other.current !== 'false' || !other.titles.includes('Project B chat')) { throw new Error(JSON.stringify(sections)); }
            return sections.map((section) => `${section.current === 'true' ? 'this window' : 'other project'}: ${section.titles.join(', ')}`);
        }, env.projectB.root), { issues: [508] });
        const bar = await ide.exec(() => {
            const status = document.querySelector('[data-testid="af-attention"]');
            const badge = [...document.querySelectorAll('.activity-badge')].find((node) => /^Chats/.test(node.parentElement?.getAttribute('aria-label') || node.parentElement?.title || ''));
            return { status: status && !status.hidden ? status.textContent.trim() : null, statusTitle: status?.title, badge: badge && !badge.hidden ? badge.textContent : null, badgeLabel: badge?.parentElement?.getAttribute('aria-label') };
        });
        await evidence.shot(ide.page(), 'needs-you', 'The pinned "Needs you" group, the badge on the Chats item and "Agents: ..." in the status bar', { issues: [508] });
        await evidence.check('The Chats activity item shows a badge with the 4 chats that need the person; the status bar says "1 waiting for you, 1 failed, 2 done"', () => {
            assert.equal(bar.badge, '4', JSON.stringify(bar));
            assert.equal(bar.status, 'Agents: 1 waiting for you, 1 failed, 2 done');
            assert.equal(bar.statusTitle, 'Open the chat that needs you most');
            return bar;
        }, { issues: [508] });

        await fill(ide, '[data-testid="af-search"]', 'Approval');
        await sleep(800);
        const duringSearch = await ide.exec(() => document.querySelector('[data-testid="af-needs-you"]').hidden);
        await evidence.shot(ide.page(), 'search-hides-group', 'Searching the chats hides the pinned group', { issues: [508] });
        await fill(ide, '[data-testid="af-search"]', '');
        await sleep(600);
        const afterSearch = await ide.exec(() => document.querySelector('[data-testid="af-needs-you"]').hidden);
        await evidence.check('The pinned group is hidden during a search and back after it', () => {
            assert.equal(duringSearch, true);
            assert.equal(afterSearch, false);
        }, { issues: [508] });

        // Opening a chat closes its toast (and a read failure leaves the group).
        await clickEl(ide, `[data-testid="af-needs-you"] ${ROW}[data-session="${sessions['Failing chat']}"]`, 'Failing chat in Needs you');
        await sleep(1500);
        await evidence.check('Opening the failed chat closes its toast, and once read it leaves "Needs you"', async () => {
            assert.equal(await activeChatTitle(ide), 'Failing chat');
            const left = (await toasts(ide)).filter((toast) => toast.text.startsWith('Failing chat'));
            assert.equal(left.length, 0, JSON.stringify(left));
            const now = (await listRows(ide)).filter((row) => row.group === 'needs').map((row) => row.title);
            assert.ok(!now.includes('Failing chat'), JSON.stringify(now));
            return now;
        }, { issues: [508, 509] });

        // The status bar opens the most urgent chat.
        await clickEl(ide, '[data-testid="af-attention"]', 'the status bar attention item');
        await sleep(1500);
        await evidence.check('Clicking the status-bar item opens the most urgent chat (the approval), and its toast closes', async () => {
            assert.equal(await activeChatTitle(ide), 'Approval chat');
            assert.equal((await toasts(ide)).filter((toast) => toast.text.startsWith('Approval chat')).length, 0);
        }, { issues: [508, 509] });
        await evidence.shot(ide.page(), 'urgent-opened', 'The status bar item opened the chat waiting for approval', { issues: [508] });

        // The chord walks the group: from the approval, the next chat needing the person.
        await ide.exec(() => { document.querySelector('[data-testid="af-chat"] [data-testid="af-input"]')?.blur(); document.querySelector('[data-testid="af-transcript"]')?.focus(); return true; });
        const chord = async () => {
            await ide.request('POST', ide.session('/actions'), { actions: [{ type: 'key', id: 'kbd', actions: [
                { type: 'keyDown', value: '\uE009' }, { type: 'keyDown', value: 'k' }, { type: 'keyUp', value: 'k' }, { type: 'keyUp', value: '\uE009' },
                { type: 'keyDown', value: '\uE009' }, { type: 'keyDown', value: 'n' }, { type: 'keyUp', value: 'n' }, { type: 'keyUp', value: '\uE009' },
            ] }] });
            await ide.request('DELETE', ide.session('/actions')).catch(() => {});
            await sleep(1500);
        };
        await chord();
        const afterChord = await activeChatTitle(ide);
        await evidence.check('Ctrl+K Ctrl+N (Next Chat Needing Attention) opens the next chat of the group', () => {
            assert.equal(afterChord, 'Finished chat');
        }, { issues: [508] });
        await evidence.check('The command and its default keybinding are registered', () => {
            const bindings = fs.readFileSync(path.join(REPO_ROOT, 'apps/ide/src/shared/defaultKeybindings.ts'), 'utf8');
            // #942 put Ctrl/Cmd+Shift+J first; #508's chord stays as the second key.
            assert.match(bindings, /'chat\.nextNeedingAttention': \{ keys: \['CmdOrCtrl\+Shift\+J', 'CmdOrCtrl\+K CmdOrCtrl\+N'\] \}/);
        }, { issues: [508] });

        // ---- #509: roving tabindex ---------------------------------------------------------
        await focusRow(ide, sessions['Background chat']);
        const tabStops = (await listRows(ide)).filter((row) => row.tabIndex === 0).length;
        const order = (await listRows(ide)).map((row) => row.session);
        const walk = [];
        await pressKeys(ide, 'Home'); walk.push((await focusedRow(ide)).session);
        await pressKeys(ide, 'ArrowDown'); walk.push((await focusedRow(ide)).session);
        await pressKeys(ide, 'End'); walk.push((await focusedRow(ide)).session);
        await pressKeys(ide, 'ArrowUp'); walk.push((await focusedRow(ide)).session);
        const tabStopsAfter = (await listRows(ide)).filter((row) => row.tabIndex === 0).map((row) => row.session);
        await evidence.check('The chats list has one Tab stop and Home/Down/End/Up move the focus along the rows', () => {
            assert.equal(tabStops, 1);
            assert.deepEqual(walk, [order[0], order[1], order.at(-1), order.at(-2)]);
            assert.deepEqual(tabStopsAfter, [order.at(-2)]);
        }, { issues: [509] });

        // ---- #509: a background refresh keeps the focus on the same chat ----------------------
        const bgRequests = await backgroundTurn(ide, mock, sessions, 'Background chat', 4000);
        await focusRow(ide, 'Project B chat');
        await (async () => { const end = Date.now() + 20000; while (mock.chats().length <= bgRequests && Date.now() < end) { await sleep(200); } })();
        await sleep(5000);
        const focusAfterRefresh = await focusedRow(ide);
        await evidence.check('A background turn ending redraws the list and the focus stays on the same chat (by session id)', () => {
            assert.equal(focusAfterRefresh.session, sessions['Project B chat']);
            assert.equal(focusAfterRefresh.testid, 'af-session');
        }, { issues: [509] });

        // ---- #509: rename field survives a background refresh ---------------------------------
        const renameRequests = await backgroundTurn(ide, mock, sessions, 'Background chat', 4000);
        await focusRow(ide, 'Project B chat');
        await pressKeys(ide, '\uE032'); // F2
        await sleep(300);
        await ide.exec(() => { const f = document.querySelector('input.af-rename'); if (f) { f.value = ''; } return !!f; });
        await typeText(ide, 'Renamed during a refresh');
        await (async () => { const end = Date.now() + 20000; while (mock.chats().length <= renameRequests && Date.now() < end) { await sleep(200); } })();
        await sleep(5000);
        const renameState = await ide.exec(() => {
            const field = document.querySelector('input.af-rename');
            return { open: !!field, value: field?.value, focused: document.activeElement === field };
        });
        await evidence.shot(ide.page(), 'rename-kept', 'A background turn ended while renaming: the rename field and its text are still there', { issues: [509] });
        await pressKeys(ide, 'Enter');
        await sleep(1500);
        const renamed = (await listRows(ide)).some((row) => row.title === 'Renamed during a refresh');
        await evidence.check('A rename field open during a background refresh keeps its text and focus; Enter saves it', () => {
            assert.deepEqual(renameState, { open: true, value: 'Renamed during a refresh', focused: true });
            assert.equal(renamed, true);
        }, { issues: [509] });

        // ---- #509: delete confirmation survives a background refresh ---------------------------
        const deleteRequests = await backgroundTurn(ide, mock, sessions, 'Background chat', 4000);
        await focusRow(ide, 'Renamed during a refresh');
        await pressKeys(ide, '\uE017'); // Delete
        await sleep(300);
        await (async () => { const end = Date.now() + 20000; while (mock.chats().length <= deleteRequests && Date.now() < end) { await sleep(200); } })();
        await sleep(5000);
        const confirmState = await ide.exec(() => {
            const box = document.querySelector('.af-confirm');
            return { open: !!box, text: box?.textContent.trim(), focusInside: !!box && box.contains(document.activeElement) };
        });
        await evidence.shot(ide.page(), 'delete-confirm-kept', 'A background turn ended while the delete confirmation was open: it is still there', { issues: [509] });
        await pressKeys(ide, 'Escape');
        await sleep(800);
        const afterCancel = await focusedRow(ide);
        await evidence.check('A delete confirmation open during a background refresh stays (focus inside); Esc cancels and the chat keeps the focus', () => {
            assert.equal(confirmState.open, true, JSON.stringify(confirmState));
            assert.match(confirmState.text, /Delete "Renamed during a refresh"\?/);
            assert.equal(confirmState.focusInside, true);
            assert.equal(afterCancel.testid, 'af-session', JSON.stringify(afterCancel));
        }, { issues: [509] });

        // ---- #574 (not part of #508/#509): a message queued while the agent works reaches the transcript and the model ----
        mock.push({ text: 'Answer to the first message.', delayMs: 2500 }, { text: 'Answer to the queued message.' });
        const queueChat = await newChat(ide, agentRef);
        await sendPrompt(ide, 'Queued message check');
        await waitForStatus(ide, 'running');
        await sendPrompt(ide, 'Queued follow-up');
        const queuedNote = await ide.exec(() => document.querySelector('[data-testid="af-chat"] [data-testid="af-queue"]')?.textContent.trim());
        await sleep(9000);
        const queueOutcome = await ide.exec((id) => ({
            users: [...document.querySelectorAll('[data-testid="af-chat"] [data-testid="af-user"]')].filter((node) => node.offsetParent).map((node) => node.innerText.split('\n')[0]),
            status: document.querySelector('.status-bar, footer')?.innerText ?? document.body.innerText.slice(-300),
        }), queueChat);
        await evidence.shot(ide.page(), 'queued-message-sent', 'A message queued while the agent answered: after the turn it is in the transcript and was sent to the model (#574)', { issues: [574] });
        await evidence.check('A message queued while the agent works is sent once the turn ends', () => {
            assert.match(queuedNote ?? '', /queued/i, `composer note: ${queuedNote}`);
            assert.ok(queueOutcome.users.includes('Queued follow-up'), JSON.stringify(queueOutcome));
            assert.equal(mock.chats().filter((body) => /Queued follow-up/.test(lastUserText(body))).length, 1);
        }, { issues: [574] });

        await evidence.check('Strings in English and Spanish', () => {
            const en = fs.readFileSync(path.join(REPO_ROOT, 'apps/ide/src/shared/i18n/messages.en.ts'), 'utf8');
            const es = fs.readFileSync(path.join(REPO_ROOT, 'apps/ide/src/shared/i18n/messages.es.ts'), 'utf8');
            for (const key of ['chats.needsYou', 'chats.attention.text', 'chats.attention.waitingOne', 'chats.attention.doneMany', 'chats.attention.openUrgent', 'chats.nextNeedingAttention', 'chats.nothingNeedsYou']) {
                assert.ok(en.includes(`'${key}':`), `en ${key}`);
                assert.ok(es.includes(`'${key}':`), `es ${key}`);
            }
        }, { issues: [508] });
        await evidence.check('Unit tests: the pure "Needs you" model, the toast tracker, the toast timer and the focus helpers', () => {
            const result = spawnSync(process.execPath, ['--import', './apps/ide/scripts/testCoreAlias.mjs', '--test', '--test-reporter=tap', '--experimental-strip-types', '--no-warnings', 'apps/ide/test/chatsAttention.test.ts'], { cwd: REPO_ROOT, encoding: 'utf8' });
            assert.equal(result.status, 0, result.stdout.slice(-1500));
            return { pass: Number(/# pass (\d+)/.exec(result.stdout)?.[1]) };
        }, { issues: [508, 509] });
    },
};
