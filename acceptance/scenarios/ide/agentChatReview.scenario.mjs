// #521 (O19): reviewing an agent's edits hunk by hunk and sending line
// comments back. A real local-model turn (fixtures/mockModel.mjs) changes
// two separate places of a file; in the chat's Changes review the person
// keeps one hunk and undoes the other (the disk is checked byte for byte),
// then, after a second turn, comments on a line from the diff gutter and on a
// hunk, and "Send comments" drafts one prompt in the chat without sending it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { REPO_ROOT } from '../../lib/project.mjs';
import {
    answerPermission, assertHostNeutral, clickEl, closeToasts, composerText, ideWithMockModel, newChat, runUnitTests, setWindowSize,
    sendPrompt, sleep, typeText, waitForAssistant,
} from '../../lib/agentchatHelpers.mjs';

const FILE = 'backend/utils/dates.py';

function hunkRows(ide) {
    return ide.exec(() => [...document.querySelectorAll('[data-testid="af-changes-hunks"] li.af-hunk')].filter((row) => row.getClientRects().length).map((row) => row.querySelector('.af-hunk-label')?.textContent.trim()));
}

async function openChanges(ide, file) {
    await ide.waitFor(() => [...document.querySelectorAll('[data-testid="af-chat"] [data-testid="af-chat-changes"]')].some((button) => button.offsetParent && !button.hidden), { timeout: 30000, what: 'the chat\'s Changes button' })
    await clickEl(ide, '[data-testid="af-chat"] [data-testid="af-chat-changes"]', 'the Changes button');
    await ide.waitFor((name) => [...document.querySelectorAll('[data-testid="af-changes-list"] *')].some((node) => node.getClientRects().length && node.textContent.trim() === name), { args: [path.basename(file)], timeout: 15000, what: `${file} in Changes` });
    await ide.exec((name) => {
        const label = [...document.querySelectorAll('[data-testid="af-changes-list"] *')].find((node) => node.children.length === 0 && node.textContent.trim() === name);
        label?.click();
        return true;
    }, path.basename(file));
    await ide.waitFor(() => document.querySelectorAll('[data-testid="af-changes-hunks"] li.af-hunk').length > 0, { timeout: 15000, what: 'the hunk list' });
    await sleep(800);
}

/** Hovers the line of the diff's disk side that contains `text` until the comment glyph shows in its gutter, then clicks the glyph. */
async function commentFromGutter(ide, text) {
    const locate = () => ide.exec((wanted) => {
        const editor = document.querySelector('[data-testid="af-changes-diff"] .editor.modified');
        const line = [...(editor?.querySelectorAll('.view-line') ?? [])].find((node) => node.textContent.replace(/ /g, ' ').includes(wanted));
        if (!line) { return null; }
        const l = line.getBoundingClientRect();
        const g = (editor.querySelector('.glyph-margin') ?? editor.querySelector('.margin')).getBoundingClientRect();
        const n = editor.querySelector('.line-numbers')?.getBoundingClientRect();
        const y = Math.round(l.top + l.height / 2);
        // Text, glyph margin, line numbers: any of them makes the diff draw the hover glyph.
        return { y, xs: [Math.round(l.left + 12), Math.round(g.left + Math.min(8, g.width / 2)), ...(n ? [Math.round(n.left + n.width / 2)] : [])] };
    }, text);
    const glyphAt = (y) => ide.exec((wantedY) => {
        const node = [...document.querySelectorAll('[data-testid="af-changes-diff"] .af-comment-glyph:not(.has-comment)')]
            .find((candidate) => Math.abs(candidate.getBoundingClientRect().top + candidate.getBoundingClientRect().height / 2 - wantedY) < 12);
        if (!node) { return null; }
        const r = node.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }, y);
    const pointer = (actions) => ide.request('POST', ide.session('/actions'), { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
    const tried = [];
    let target = null;
    for (let attempt = 0; attempt < 3 && !target; attempt += 1) {
        const where = await locate();
        if (!where) { throw new Error(`no diff line with ${text}`); }
        for (const x of where.xs) {
            tried.push([x, where.y]);
            await pointer([{ type: 'pointerMove', duration: 80, x: x + 3, y: where.y, origin: 'viewport' }, { type: 'pointerMove', duration: 80, x, y: where.y, origin: 'viewport' }]);
            await sleep(300);
            target = await glyphAt(where.y);
            if (target) { break; }
        }
    }
    if (target) {
        await pointer([{ type: 'pointerMove', duration: 50, x: target.x, y: target.y, origin: 'viewport' }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]);
    }
    await ide.request('DELETE', ide.session('/actions')).catch(() => {});
    await sleep(600);
    return { glyphShown: !!target, target, tried };
}

/** Types a comment in the open inline box and saves it with Ctrl+Enter. */
async function typeComment(ide, text) {
    await ide.waitFor(() => !!document.querySelector('.af-comment-box .af-comment-input'), { timeout: 5000, what: 'the inline comment box' });
    await ide.exec(() => { document.querySelector('.af-comment-box .af-comment-input').focus(); return true; });
    await typeText(ide, text);
    await ide.keys('Control', '\uE007');
    await sleep(500);
}

export default {
    id: 'ide-agent-chat-review',
    title: 'IDE: Keep/Undo agent edits hunk by hunk, and send line comments back as one drafted prompt',
    layer: 'ide',
    issues: [521],
    manual: [
        { name: 'Windows and macOS: hunk Keep/Undo and the gutter comment box behave the same (CRLF files on Windows above all)', why: 'the IDE layer runs on Linux only; CRLF and adjacent hunks are covered by the unit tests', issues: [521] },
        { name: 'The VS Code extension reuses the hunk review and the comment formatter once its chat UI lands (#214-#216)', why: 'the extension has no chat UI yet; the run checks the shared core modules and their extension unit test', issues: [521] },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, mock, project, agentRef } = await ideWithMockModel(context, { key: 'agentchat:review' });
        // Beside the chat list and the scene dock, the default window leaves the diff ~180px: too narrow to aim at its gutter.
        const windowSize = await setWindowSize(ide, 1700, 950);
        evidence.note(`Window resized to ${JSON.stringify(windowSize)}`);
        const abs = path.join(project.root, FILE);
        const original = fs.readFileSync(abs, 'utf8');
        const firstOld = '"""Date helpers."""';
        const firstNew = '"""Date helpers (reviewed hunk by hunk)."""';
        const secondOld = '    """True when a loan is late."""';
        const secondNew = '    """True when a loan is late (hunk two)."""';
        assert.ok(original.includes(firstOld) && original.includes(secondOld));

        // ---- A turn with two separate edits of one file ------------------------------------------
        mock.push(
            { toolCalls: [{ name: 'edit_file', arguments: { path: FILE, old_string: firstOld, new_string: firstNew } }, { name: 'edit_file', arguments: { path: FILE, old_string: secondOld, new_string: secondNew } }] },
            { text: 'Two docstrings updated.' },
        );
        await newChat(ide, agentRef);
        await sendPrompt(ide, 'Update the two docstrings of dates.py');
        await answerPermission(ide);
        await answerPermission(ide);
        await waitForAssistant(ide, /Two docstrings updated/);
        await closeToasts(ide);
        await openChanges(ide, FILE);
        const hunks = await hunkRows(ide);
        await evidence.shot(ide.page(), 'two-hunks', 'The Changes review splits the turn\'s edit of dates.py into two hunks, each with Comment, Keep and Undo', { issues: [521] });
        await evidence.check('The Changes review lists the two separate edits of the file as two hunks', () => {
            assert.equal(hunks.length, 2, JSON.stringify(hunks));
            return hunks;
        }, { issues: [521] });

        await clickEl(ide, '[data-testid="af-changes-hunks"] li.af-hunk[data-index="0"] [data-action="keep-hunk"]', 'Keep on the first hunk');
        await ide.waitFor(() => document.querySelectorAll('[data-testid="af-changes-hunks"] li.af-hunk').length === 1, { timeout: 15000, what: 'one hunk left' });
        const afterKeep = fs.readFileSync(abs, 'utf8');
        const leftAfterKeep = await hunkRows(ide);
        await evidence.shot(ide.page(), 'hunk-kept', 'After Keep on the first hunk only the second one is left to review', { issues: [521] });
        await evidence.check('Keep on a hunk moves the review base and leaves the file on disk as it is: one hunk left', () => {
            assert.equal(afterKeep, original.replace(firstOld, firstNew).replace(secondOld, secondNew));
            assert.equal(leftAfterKeep.length, 1);
            return leftAfterKeep;
        }, { issues: [521] });

        await clickEl(ide, '[data-testid="af-changes-hunks"] li.af-hunk [data-action="undo-hunk"]', 'Undo on the second hunk');
        await ide.waitFor(() => document.querySelectorAll('[data-testid="af-changes-hunks"] li.af-hunk').length === 0, { timeout: 15000, what: 'no hunk left' }).catch(() => undefined);
        await sleep(800);
        const afterUndo = fs.readFileSync(abs, 'utf8');
        await evidence.shot(ide.page(), 'hunk-undone', 'After Undo on the second hunk nothing is left to review', { issues: [521] });
        await evidence.check('Undo on a hunk writes the base with that hunk reverted: the disk keeps the first edit and loses the second, byte for byte', () => {
            assert.equal(afterUndo, original.replace(firstOld, firstNew));
        }, { issues: [521] });

        // ---- Line comments sent back as one prompt -----------------------------------------------
        const commentOld = '    if due and len(str(due)) > 0:';
        const commentNew = '    if due and len(str(due)) > 0 and today:';
        mock.push(
            { toolCalls: [{ name: 'edit_file', arguments: { path: FILE, old_string: commentOld, new_string: commentNew } }] },
            { text: 'Added a guard on today.' },
        );
        await clickEl(ide, '[data-testid="af-projects"] [data-testid="af-session"]', 'the chat');
        await sleep(800);
        await sendPrompt(ide, 'Guard is_overdue against a missing today');
        await answerPermission(ide);
        await waitForAssistant(ide, /guard on today/);
        await closeToasts(ide);
        const sentBefore = mock.chats().length;
        await closeToasts(ide);
        await openChanges(ide, FILE);
        const gutter = await commentFromGutter(ide, 'and today:');
        const glyph = gutter.glyphShown;
        const boxFromGutter = await ide.exec(() => !!document.querySelector('.af-comment-box .af-comment-input'));
        if (boxFromGutter) {
            await evidence.shot(ide.page(), 'gutter-comment-box', 'Clicking the comment glyph in the diff gutter opens an inline box under the line', { issues: [521] });
            await typeComment(ide, 'What if today is a string? Parse it first.');
        }
        await evidence.check('Hovering the disk side\'s gutter shows the comment glyph; clicking it opens an inline comment box', () => {
            assert.equal(glyph, true, `no comment glyph on hover ${JSON.stringify(gutter)}`);
            assert.equal(boxFromGutter, true, `no inline box ${JSON.stringify(gutter)}`);
            return gutter;
        }, { issues: [521] });
        // The hunk's own Comment button opens the box of its first changed line (here the one already commented).
        const hunkComment = await ide.exec(() => !!document.querySelector('[data-testid="af-changes-hunks"] li.af-hunk [data-action="comment-hunk"]'));
        // A second comment, from the gutter of another line.
        const second = await commentFromGutter(ide, 'def is_overdue');
        const boxes = await ide.exec(() => document.querySelectorAll('.af-comment-box .af-comment-input').length);
        if (boxes) { await typeComment(ide, 'Also add a test for this branch.'); }
        const saved = await ide.exec(() => ({
            boxes: [...document.querySelectorAll('.af-comment-box')].map((box) => box.textContent.trim().slice(0, 120)),
            send: document.querySelector('[data-testid="af-changes-send-comments"]')?.textContent.trim(),
        }));
        await evidence.shot(ide.page(), 'comments-saved', 'Two saved comments under their lines and "Send comments (2)"', { issues: [521] });
        await clickEl(ide, '[data-testid="af-changes-send-comments"]', 'Send comments');
        await sleep(1500);
        const drafted = await composerText(ide);
        await evidence.shot(ide.page(), 'comments-drafted', 'Send comments: one prompt with path:line, each comment and its hunk, in the chat\'s composer, not sent', { issues: [521] });
        await evidence.check('"Send comments" drafts one prompt with path:line, each comment and the hunk, in the chat, without sending it', () => {
            assert.equal(hunkComment, true, 'no Comment button on the hunk');
            assert.match(saved.send ?? '', /2/, JSON.stringify({ saved, second }));
            assert.ok(drafted, 'nothing in the composer');
            assert.match(drafted, /backend\/utils\/dates\.py:1[5-7]/);
            assert.match(drafted, /What if today is a string\? Parse it first\./);
            assert.match(drafted, /Also add a test for this branch\./);
            assert.match(drafted, /and today:/);
            assert.equal(mock.chats().length, sentBefore, 'a request reached the model');
            return drafted;
        }, { issues: [521] });

        await evidence.check('Hunk apply/revert and the comment formatter are host-neutral core modules; unit tests (incl. CRLF and adjacent hunks) pass in the IDE and the extension', async () => {
            await assertHostNeutral(['apps/vscode-extension/src/core/agent-review/hunkReview.ts', 'apps/vscode-extension/src/core/agent-review/reviewComments.ts']);
            const tests = fs.readFileSync(path.join(REPO_ROOT, 'apps/ide/test/hunkReview.test.ts'), 'utf8');
            assert.match(tests, /CRLF|\\r\\n/);
            assert.match(tests, /adjacent/i);
            return runUnitTests(['apps/ide/test/hunkReview.test.ts', 'apps/ide/test/changesReview.test.ts', 'apps/ide/test/sessionChanges.test.ts', 'apps/vscode-extension/test/agent_review/hunkReview.test.cjs']);
        }, { issues: [521] });
    },
};
