// #514 (O12) and #520 (O18): the live analysis meets the agent chat. "Ask
// agent" from a function's CodeLens, a Problems row, the editor's context
// menu and the palette drafts a prompt in the chat and never sends it; after
// an agent turn that makes a function more complex (a real local-model turn
// through fixtures/mockModel.mjs, with the scene closed), the turn summary
// lists the function's CCN change and its CodeLens says "+2 this turn" until
// the change is kept.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { REPO_ROOT } from '../../lib/project.mjs';
import {
    answerPermission, assertHostNeutral, clickEl, closeToasts, codeLenses, composerText, fill, ideWithMockModel, newChat, openFile,
    realClick, runCommand, runUnitTests, sendPrompt, sleep, waitForAssistant,
} from '../../lib/agentchatHelpers.mjs';

const FILE = 'backend/services/loans.py';
const FN = 'overdue_loans';

async function clearComposer(ide) {
    await fill(ide, '[data-testid="af-chat"] [data-testid="af-input"]', '');
}

/** A real right click (WebDriver pointer, button 2) on the editor line that contains `text`. */
async function rightClickLine(ide, text) {
    const box = await ide.exec((wanted) => {
        const line = [...document.querySelectorAll('.monaco-editor .view-line')].find((node) => node.offsetParent && node.textContent.replace(/\u00a0/g, ' ').includes(wanted));
        if (!line) { return null; }
        const rect = line.getBoundingClientRect();
        return { x: Math.round(rect.left + 60), y: Math.round(rect.top + rect.height / 2) };
    }, text);
    if (!box) { throw new Error(`no editor line with ${text}`); }
    const at = { type: 'pointerMove', duration: 0, x: box.x, y: box.y, origin: 'viewport' };
    await ide.request('POST', ide.session('/actions'), { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [at, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }, at, { type: 'pointerDown', button: 2 }, { type: 'pointerUp', button: 2 }] }] });
    await ide.request('DELETE', ide.session('/actions')).catch(() => {});
    await sleep(600);
}

/** The labels of Monaco's open context menu (it may live in a shadow root). */
function monacoMenu(ide) {
    return ide.exec(() => {
        const roots = [document, ...[...document.querySelectorAll('*')].filter((node) => node.shadowRoot).map((node) => node.shadowRoot)];
        return roots.flatMap((root) => [...root.querySelectorAll('.monaco-menu .action-label')]).filter((node) => node.offsetParent || node.getClientRects().length).map((node) => node.textContent.trim()).filter(Boolean);
    });
}

function clickMonacoMenu(ide, label) {
    return ide.exec((wanted) => {
        const roots = [document, ...[...document.querySelectorAll('*')].filter((node) => node.shadowRoot).map((node) => node.shadowRoot)];
        const item = roots.flatMap((root) => [...root.querySelectorAll('.monaco-menu .action-item')]).find((node) => node.querySelector('.action-label')?.textContent.trim() === wanted && (node.offsetParent || node.getClientRects().length));
        if (!item) { return false; }
        const target = item.querySelector('.action-menu-item') ?? item;
        for (const type of ['mouseover', 'mouseenter', 'mousemove']) { target.dispatchEvent(new MouseEvent(type, { bubbles: true })); }
        target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        target.click();
        return true;
    }, label);
}


/** Shows a function in the editor through the Outline (the Explorer's lower section), as a person scrolls to it. */
async function revealInOutline(ide, name) {
    // The Problems panel takes half the editor's height: close it so the function and its lens fit.
    await ide.exec(() => { const close = document.querySelector('[data-testid="terminal-close-panel"]'); if (close?.offsetParent) { close.click(); } return true; });
    await sleep(500);
    await clickEl(ide, '.outline-row[title^="' + name + ' ("]', `${name} in the Outline`);
    await sleep(1500);
}

export default {
    id: 'ide-agent-chat-analysis',
    title: 'IDE: "Ask agent" drafts from the live analysis, and per-function metric changes after an agent turn',
    layer: 'ide',
    issues: [514, 520, 577],
    manual: [
        { name: 'Windows and macOS: the "Ask agent" lens, menus and the turn deltas behave the same', why: 'the IDE layer runs on Linux only', issues: [514, 520] },
        { name: 'The VS Code extension\'s own chat reuses the drafts and the git-HEAD diff once its chat UI lands (#214-#216)', why: 'the extension has no chat UI yet; the run checks the shared core modules and their extension unit tests only', issues: [514, 520] },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, mock, project, agentRef } = await ideWithMockModel(context, { key: 'agentchat:analysis' });
        await ide.waitFor(() => /Analysis ready/.test(document.body.innerText), { timeout: 180000, what: '"Analysis ready"' });
        await newChat(ide, agentRef);
        const sentBefore = mock.chats().length;

        // ---- #514: the CodeLens ----------------------------------------------------------------
        await openFile(ide, FILE);
        await ide.waitFor(() => document.querySelectorAll('.codelens-decoration a').length > 0, { timeout: 30000, what: 'the metric lenses' });
        // The file-level risk lens (#641) sits above the function lenses; this check is about the function ones.
        const lenses = (await codeLenses(ide)).filter((lens) => /CCN \d+/.test(lens));
        await evidence.check(`The editor shows a metric lens with "Ask agent" over each measured function of ${FILE}`, () => {
            assert.ok(lenses.length >= 3, JSON.stringify(lenses));
            assert.ok(lenses.every((lens) => /CCN \d+.*Ask agent/s.test(lens)), JSON.stringify(lenses));
            return lenses.map((lens) => lens.replace(/\s+/g, ' '));
        }, { issues: [514] });
        await closeToasts(ide);
        await sleep(300);
        await realClick(ide, '.codelens-decoration a', { text: 'Ask agent', title: `'${FN}'` });
        await sleep(1500);
        const fromLens = await composerText(ide);
        await evidence.shot(ide.page(), 'ask-agent-lens', `"Ask agent" on ${FN}'s lens: a refactor prompt waits in the chat's composer`, { issues: [514] });
        await evidence.check('Clicking "Ask agent" on the lens drafts a refactor prompt with the function, its metrics and its lines in the chat', () => {
            assert.match(fromLens ?? '', new RegExp(`^Refactor the function \`${FN}\` in \`${FILE.replace(/\//g, '\\/')}\` \\(lines 30-43\\)`));
            assert.match(fromLens, /Cyclomatic complexity \(CCN\): 11 \(over the limit of 10\)/);
            assert.match(fromLens, /Lines of code \(NLOC\): 13/);
            return fromLens.split('\n')[0];
        }, { issues: [514] });
        await clearComposer(ide);

        // ---- #514: a Problems row ----------------------------------------------------------------
        await clickEl(ide, '[data-testid="problems-status"]', 'the Problems count');
        await ide.waitFor(() => [...document.querySelectorAll('.problems-row')].some((row) => row.offsetParent), { timeout: 15000, what: 'the Problems rows' });
        await ide.exec(() => {
            const row = [...document.querySelectorAll('.problems-row')].find((node) => node.offsetParent && /report_section_4/.test(node.textContent));
            const rect = row.getBoundingClientRect();
            row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 40, clientY: rect.top + 8 }));
            return true;
        });
        await ide.waitFor(() => !!document.querySelector('[data-testid="problems-menu-ask-agent"]'), { timeout: 5000, what: 'the row menu' });
        await clickEl(ide, '[data-testid="problems-menu-ask-agent"]', 'Ask Agent about This Function');
        await sleep(400);
        await evidence.shot(ide.page(), 'ask-agent-problems-menu', 'A metric row of Problems: "Ask Agent about This Function" with its three intents', { issues: [514] });
        await clickEl(ide, '[data-testid="problems-menu-ask-agent-explain"]', 'Explain');
        await sleep(1500);
        const fromProblems = await composerText(ide);
        await evidence.check('A Problems row\'s "Ask Agent about This Function > Explain" drafts an explain prompt about that row\'s function', () => {
            assert.match(fromProblems ?? '', /^Explain what the function `report_section_4` in `backend\/services\/reports\.py` \(lines 39-\d+\) does\./);
            assert.match(fromProblems, /Cyclomatic complexity \(CCN\): 11/);
            return fromProblems.split('\n')[0];
        }, { issues: [514] });
        await clearComposer(ide);

        // ---- #514: the editor's context menu ------------------------------------------------------
        await openFile(ide, FILE, { backToChats: false });
        await closeToasts(ide);
        await rightClickLine(ide, 'def lend_book').catch(async (error) => { await evidence.shot(ide.page(), 'debug-editor', 'debug'); throw error; });
        let menu = await monacoMenu(ide);
        const menuShown = menu.includes('Ask Agent about This Function');
        if (menuShown) {
            await clickMonacoMenu(ide, 'Ask Agent about This Function');
            await sleep(500);
            await evidence.shot(ide.page(), 'ask-agent-editor-menu', 'The editor\'s context menu inside lend_book: "Ask Agent about This Function"', { issues: [514] });
            menu = await monacoMenu(ide);
            await clickMonacoMenu(ide, 'Add Tests');
            await sleep(1500);
        }
        const fromMenu = await composerText(ide);
        await evidence.check('The editor\'s context menu inside a function offers "Ask Agent about This Function > Add Tests", which drafts a tests prompt for it', () => {
            assert.ok(menuShown, `menu: ${JSON.stringify(menu)}`);
            assert.ok(menu.includes('Add Tests') && menu.includes('Explain'), JSON.stringify(menu));
            assert.match(fromMenu ?? '', /^Add unit tests for the function `lend_book` in `backend\/services\/loans\.py`/);
            return fromMenu.split('\n')[0];
        }, { issues: [514] });
        await clickEl(ide, 'button[data-view="chats"]', 'the Chats').catch(() => undefined);
        await clearComposer(ide);

        // ---- #514: the palette's top hotspot ------------------------------------------------------
        await runCommand(ide, 'Ask Agent about the Top Hotspot: Refactor to Reduce Complexity');
        await sleep(1500);
        const fromPalette = await composerText(ide);
        await evidence.check('The palette\'s "Ask Agent about the Top Hotspot" drafts a prompt about the most complex measured function', () => {
            assert.match(fromPalette ?? '', /^Refactor the function `(overdue_loans|report_section_\d+)` in `backend\/services\/(loans|reports)\.py`/);
            assert.match(fromPalette, /CCN\): 11/);
            return fromPalette.split('\n')[0];
        }, { issues: [514] });
        await evidence.shot(ide.page(), 'ask-agent-palette', 'The palette\'s top-hotspot draft in the composer, not sent', { issues: [514] });
        await evidence.check('None of the four drafts was sent: no message in the chat, no request to the model', async () => {
            const users = await ide.exec(() => document.querySelectorAll('[data-testid="af-chat"] [data-testid="af-user"]').length);
            assert.equal(users, 0);
            assert.equal(mock.chats().length, sentBefore);
        }, { issues: [514] });
        await clearComposer(ide);
        await evidence.check('The "Ask agent" strings exist in English and Spanish', () => {
            const en = fs.readFileSync(path.join(REPO_ROOT, 'apps/ide/src/shared/i18n/messages.en.ts'), 'utf8');
            const es = fs.readFileSync(path.join(REPO_ROOT, 'apps/ide/src/shared/i18n/messages.es.ts'), 'utf8');
            const keys = [...en.matchAll(/'(askAgent\.[a-zA-Z.]+)':/g)].map((match) => match[1]);
            assert.ok(keys.length >= 8, keys.join(','));
            for (const key of keys) { assert.ok(es.includes(`'${key}':`), `es ${key}`); }
            return keys;
        }, { issues: [514] });
        await evidence.check('The prompt templates are host-neutral core modules the extension also uses, with unit tests in both hosts', async () => {
            await assertHostNeutral(['apps/vscode-extension/src/core/agent-prompts/hotspotPrompt.ts']);
            const ext = fs.readFileSync(path.join(REPO_ROOT, 'apps/vscode-extension/src/features/ai-agents/services/askAgentDrafts.ts'), 'utf8');
            assert.match(ext, /core\/agent-prompts\/hotspotPrompt/);
            return runUnitTests(['apps/ide/test/askAgent.test.ts', 'apps/vscode-extension/test/agent_prompts/hotspotPrompt.test.cjs', 'apps/vscode-extension/test/ai_agents/askAgentDrafts.test.cjs']);
        }, { issues: [514] });

        // ---- #520: an agent turn makes overdue_loans more complex, with the scene closed ----------------
        const sceneClosed = await ide.exec((keep) => {
            const close = keep ? null : [...document.querySelectorAll('[data-testid="scene-header"] button')].find((button) => button.getAttribute('aria-label') === 'Close the scene');
            close?.click();
            return !!close;
        }, !!process.env.AGENTCHAT_KEEP_SCENE);
        await sleep(1500);
        const sceneGone = await ide.exec(() => !document.querySelector('[data-testid="scene-header"]')?.offsetParent);
        const original = fs.readFileSync(path.join(project.root, FILE), 'utf8');
        const oldBlock = '    if loans and len(str(loans)) > 4:\n        result.append(4)\n';
        const newBlock = `${oldBlock}    if loans and len(str(loans)) > 5:\n        result.append(5)\n`;
        assert.ok(original.includes(oldBlock));
        mock.push(
            { toolCalls: [{ name: 'edit_file', arguments: { path: FILE, old_string: oldBlock, new_string: newBlock } }] },
            { text: 'I added one more branch to overdue_loans.' },
        );
        const turnChat = await newChat(ide, agentRef);
        await sendPrompt(ide, 'Handle one more length case in overdue_loans');
        await answerPermission(ide);
        await waitForAssistant(ide, /one more branch/);
        const delta = await evidence.check(`With the scene closed, the turn summary lists ${FN}'s complexity change: CCN 11 -> 13 (+2)`, async () => {
            assert.equal(sceneClosed && sceneGone, true, 'the scene was closed before the turn');
            const lines = await ide.waitFor(() => {
                const list = [...document.querySelectorAll('[data-testid="af-chat"] [data-testid="af-metric-delta-functions"] li')].filter((node) => node.getClientRects().length);
                return list.length > 0 ? list.map((node) => node.textContent.trim()) : null;
            }, { timeout: 60000, what: 'the per-function lines of the turn summary' });
            const line = lines.find((text) => text.includes(FN));
            assert.ok(line, JSON.stringify(lines));
            assert.match(line, /CCN 11\s*(->|→)\s*13 \(\+2\)/);
            return lines;
        }, { issues: [520] });
        await ide.exec(() => {
            const details = [...document.querySelectorAll('[data-testid="af-chat"] [data-testid="af-metric-delta"]')].at(-1);
            if (details) { details.open = true; details.scrollIntoView({ block: 'center' }); }
            return true;
        });
        await sleep(400);
        await evidence.shot(ide.page(), 'turn-function-delta', `The turn summary, opened: ${FN}() CCN 11 -> 13 (+2)`, { issues: [520] });
        const fileLines = await ide.exec(() => [...document.querySelectorAll('[data-testid="af-chat"] [data-testid="af-metric-delta"] .af-metric-delta-files:not(.af-metric-delta-functions) li')].map((node) => node.textContent.trim()));
        evidence.note(`File lines of the turn summary with the scene closed: ${JSON.stringify(fileLines)}`);
        await evidence.check('The file-level part of the turn summary describes the edited file as changed, not removed', () => {
            assert.ok(!fileLines.some((line) => /\(removed\)/.test(line) && line.includes(FILE)), JSON.stringify(fileLines));
        }, { issues: [577] });

        await openFile(ide, FILE, { backToChats: false });
        await closeToasts(ide);
        await revealInOutline(ide, FN);
        const turnLens = await evidence.check(`${FN}'s CodeLens says "+2 this turn"`, async () => {
            const found = await ide.waitFor(() => [...document.querySelectorAll('.codelens-decoration')].map((node) => node.innerText.replace(/\s+/g, ' ').trim()).find((text) => /this turn/.test(text)) ?? null, { timeout: 30000, what: 'a lens with "this turn"' })
                .catch(async (error) => { evidence.note(`lenses: ${JSON.stringify(await ide.exec(() => [...document.querySelectorAll('.codelens-decoration')].map((node) => node.innerText)))}`); throw error; });
            assert.match(found, /CCN 13.*\+2 this turn/);
            return found;
        }, { issues: [520] });
        if (turnLens) { await evidence.shot(ide.page(), 'lens-this-turn', `The editor: ${FN}'s lens with "+2 this turn"`, { issues: [520] }); }

        // Keep the change in the Changes review: the lens drops the turn delta.
        await clickEl(ide, 'button[data-view="chats"]', 'the Chats').catch(() => undefined);
        await clickEl(ide, `[data-testid="af-projects"] [data-testid="af-session"][data-session="${turnChat}"]`, 'the turn\'s chat');
        await sleep(800);
        await clickEl(ide, '[data-testid="af-chat"] [data-testid="af-chat-changes"]', 'the Changes button');
        await ide.waitFor(() => { const keep = document.querySelector('[data-testid="af-changes-keep-all"]'); return keep?.offsetParent && !keep.disabled; }, { timeout: 15000, what: 'Keep all in Changes' });
        await clickEl(ide, '[data-testid="af-changes-keep-all"]', 'Keep all');
        const kept = await ide.waitFor(() => {
            const list = document.querySelector('[data-testid="af-changes-list"]');
            const rows = list ? [...list.querySelectorAll('button')].filter((button) => button.textContent.trim() === 'Keep').length : -1;
            return rows === 0 ? document.querySelector('[data-testid="af-changes-summary"]')?.textContent.trim() || 'nothing to review' : null;
        }, { timeout: 15000, what: 'nothing left to review' });
        await sleep(500);
        await evidence.shot(ide.page(), 'changes-kept', `The Changes review after "Keep all": ${kept}`, { issues: [520] });
        await openFile(ide, FILE, { backToChats: false });
        await closeToasts(ide);
        await revealInOutline(ide, FN);
        let afterKeep = [];
        for (let i = 0; i < 20; i += 1) {
            afterKeep = await codeLenses(ide);
            if (afterKeep.some((text) => /CCN 13/.test(text)) && !afterKeep.some((text) => /this turn/.test(text))) { break; }
            await sleep(1000);
        }
        await evidence.check('After "Keep" in the Changes review the lens no longer shows the turn delta', () => {
            const lens = afterKeep.map((text) => text.replace(/\s+/g, ' ')).find((text) => /CCN 13/.test(text));
            assert.ok(lens, JSON.stringify(afterKeep));
            assert.doesNotMatch(lens, /this turn/);
            return lens;
        }, { issues: [520] });
        await evidence.shot(ide.page(), 'lens-after-keep', 'After Keep: the lens shows CCN 13 without "this turn"', { issues: [520] });
        await evidence.check('The function diff is a host-neutral core module, unit-tested in the IDE and the extension', async () => {
            await assertHostNeutral(['apps/vscode-extension/src/core/metrics/functionMetricsDelta.ts']);
            return runUnitTests(['apps/ide/test/functionMetricsDelta.test.ts', 'apps/vscode-extension/test/analysis/functionMetricsDelta.test.cjs']);
        }, { issues: [520] });
        void delta;
    },
};
