// #999 / #1004 (epic #997): Alternative futures in the real Code-XR IDE. On a
// fresh demo lab a person opens "Alternative Futures: Explore a change...",
// keeps the three default strategies, types the change and a test command,
// and starts. The IDE runs the shared core's FuturesController with its own
// ports: one worktree per future in the IDE's worktree folder, one NORMAL
// Claude Code chat per future bound to it, the Changes view's branch
// comparison as the measure, the test command through the shell.
//
// Claude Code is the scripted ACP agent of acceptance/lib/futuresAgent.mjs,
// installed where the IDE looks for the Claude Code adapter it installed
// itself (<profile>/agent-packages): `acp:claude` resolves to it with no change
// to the product. It edits differently per future (A one guard clause, B a new
// module and a delegating function that breaks the tests, C a guard plus a new
// test file). Everything else (chats, worktrees, board, comparison, Adopt,
// merge, clean-up, read-only chats) is the real product.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { closeToasts, realClick, runCommand, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { assertUnitTests } from '../../lib/overnightHelpers.mjs';
import { BASE_NORMALIZE_FUNCTION } from '../../lib/futuresAgent.mjs';
import {
    DEFAULT_LABELS, FUTURES_TASK, FUTURES_TEST_COMMAND, agentBranches, agentLogEntries, boardState, confirmNativeDialog, git,
    complexityDelta, launchFuturesIde, numstat, readBoard, setTheme, signed, startFuturesFromBoard, storedSessions, worktrees,
} from '../../lib/futuresHelpers.mjs';

const LETTERS = ['A', 'B', 'C'];

export default {
    id: 'ide-alternative-futures',
    title: 'IDE: Alternative futures run three strategies as Claude Code chats in their own worktrees, compare them and adopt one',
    layer: 'ide',
    issues: [999, 1004],
    manual: [
        { name: 'The same run with a real Claude Code account (the real adapter, real edits, real permission prompts in the futures\' chats)', why: 'no Claude account in the acceptance environment; a scripted ACP agent stands in for acp:claude through the same IDE path' },
        { name: 'Windows and macOS (WebView2 / WKWebView, worktree paths, the shell that runs the test command)', why: 'the IDE layer runs on Linux only' },
        { name: 'Whether the suggestion and trade-off wording helps a person choose', why: 'judged by a person' },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project, profile, agentLog, worktreeDir } = await launchFuturesIde();
        const root = project.root;
        try {
            await setWindowSize(ide, 1600, 1000);
            const baseHead = git(root, 'rev-parse', 'HEAD');
            const baseBranch = git(root, 'symbolic-ref', '--short', 'HEAD');
            const baseValidation = project.read('backend/utils/validation.py');
            assert.ok(baseValidation.includes(BASE_NORMALIZE_FUNCTION), 'the demo lab has the normalize_isbn the agent edits');

            const available = await evidence.check('With the scripted agent as Claude Code, the board says futures can start here (trusted git folder, backend ready, Claude Code available)', async () => {
                const state = await ide.waitFor(() => window.codexr.futures.state().then((value) => (value.availability.ok ? value : null)), { timeout: 60000, interval: 1000, what: 'futures available' });
                assert.equal(state.session, null);
                assert.deepEqual(state.defaultStrategies.map((strategy) => strategy.label), DEFAULT_LABELS);
                return state.availability;
            }, { issues: [1004] });
            if (!available) { return; }

            // ---- Start: the palette, the form with its defaults, three futures ----
            const form = await evidence.check('"Alternative Futures: Explore a change..." opens the start form with the three default strategies', async () => {
                const shown = await startFuturesFromBoard(ide);
                assert.deepEqual(shown.labels, DEFAULT_LABELS);
                assert.ok(shown.briefs.every((brief) => brief.length > 20), JSON.stringify(shown.briefs));
                assert.equal(shown.start, 'Start 3 futures');
                return shown;
            }, { issues: [1004] });
            if (!form) { return; }

            // Watch the cards as a person would, until every future settles.
            const seen = Object.fromEntries(LETTERS.map((id) => [id, []]));
            const activities = Object.fromEntries(LETTERS.map((id) => [id, new Set()]));
            const dirtyDuringRun = [];
            let runningShot = false;
            const deadline = Date.now() + 240000;
            let settled = false;
            while (Date.now() < deadline) {
                const cards = await ide.exec(() => [...document.querySelectorAll('[data-testid="fx-card"]')].map((card) => ({
                    id: card.dataset.future, status: card.dataset.status, activity: card.querySelector('[data-testid="fx-activity"]')?.textContent.trim() ?? '',
                })));
                for (const card of cards) {
                    if (seen[card.id] && seen[card.id].at(-1) !== card.status) { seen[card.id].push(card.status); }
                    if (card.activity && activities[card.id]) { activities[card.id].add(card.activity); }
                }
                const porcelain = git(root, 'status', '--porcelain');
                if (porcelain) { dirtyDuringRun.push(porcelain); }
                if (!runningShot && cards.some((card) => card.status === 'running')) {
                    runningShot = true;
                    await closeToasts(ide).catch(() => undefined);
                    await evidence.shot(ide.page(), 'board-running-dark', 'Dark: the Futures board while the three futures work, each card with its live activity line', { issues: [1004] });
                }
                if (cards.length === 3 && cards.every((card) => ['ready', 'failed', 'cancelled'].includes(card.status))) { settled = true; break; }
                await sleep(300);
            }

            await evidence.check('Each future goes through its statuses on the board and reaches Ready (none failed)', () => {
                assert.ok(settled, `not settled: ${JSON.stringify(seen)}`);
                for (const id of LETTERS) {
                    assert.equal(seen[id].at(-1), 'ready', `${id}: ${seen[id].join(' > ')}`);
                    assert.ok(seen[id].length >= 2, `${id} was never seen working: ${seen[id].join(' > ')}`);
                }
                return Object.fromEntries(LETTERS.map((id) => [id, `${seen[id].join(' > ')} | activity: ${[...activities[id]].join(' / ')}`]));
            }, { issues: [1004] });

            const state = await boardState(ide);
            const session = state.session;
            const stored = storedSessions(root)[0];

            await evidence.check('Three Claude Code chats appear in the Chats list, titled "Future A - Minimal change"..., each bound to its future\'s worktree (codexr/agent/... branch, in the IDE\'s worktree folder, owned by the futures)', async () => {
                const titles = await ide.exec(() => [...document.querySelectorAll('[data-testid="af-session"]')].map((node) => node.textContent.replace(/\s+/g, ' ').trim()));
                const chats = [];
                for (const future of session.futures) {
                    assert.ok(future.chatId, `future ${future.id} has no chat`);
                    const chat = await ide.exec((id) => window.codexr.agentSessions.get(id), future.chatId);
                    chats.push({ id: future.id, title: chat.title, agentRef: chat.agentRef, branch: chat.worktree?.branch, owner: chat.worktree?.owner, path: chat.worktree?.path });
                    assert.equal(chat.title, `Future ${future.id} - ${future.label}`);
                    assert.equal(chat.agentRef, 'acp:claude');
                    assert.equal(chat.worktree?.owner, 'futures');
                    assert.match(chat.worktree?.branch ?? '', /^codexr\/agent\//);
                    assert.equal(chat.worktree.branch, future.branch);
                    assert.ok(path.resolve(chat.worktree.path).startsWith(path.resolve(worktreeDir) + path.sep), `${chat.worktree.path} is not under ${worktreeDir}`);
                    assert.ok(titles.some((title) => title.includes(chat.title)), `"${chat.title}" not in the Chats list: ${JSON.stringify(titles)}`);
                }
                const listed = worktrees(root).map((entry) => entry.branch);
                for (const future of session.futures) { assert.ok(listed.includes(future.branch), `git does not list ${future.branch}`); }
                return chats;
            }, { issues: [1004] });

            await evidence.check('Each chat\'s agent worked inside its own worktree and got its own strategy in the prompt', () => {
                const prompts = agentLogEntries(agentLog).filter((entry) => entry.kind === 'prompt');
                assert.equal(prompts.length, 3, JSON.stringify(prompts.map((entry) => entry.letter)));
                const out = {};
                for (const future of stored.futures) {
                    const prompt = prompts.find((entry) => entry.letter === future.id);
                    assert.ok(prompt, `no prompt for ${future.id}`);
                    assert.equal(prompt.label, future.strategy.label);
                    assert.equal(path.resolve(prompt.cwd), path.resolve(future.cwd));
                    assert.ok(prompt.text.startsWith(FUTURES_TASK), prompt.text.slice(0, 80));
                    out[future.id] = prompt.cwd;
                }
                return out;
            }, { issues: [999, 1004] });

            await evidence.check('While the futures worked, the project folder stayed untouched: git status clean, same HEAD, same file', () => {
                assert.deepEqual(dirtyDuringRun, []);
                assert.equal(git(root, 'status', '--porcelain'), '');
                assert.equal(git(root, 'rev-parse', 'HEAD'), baseHead);
                assert.equal(project.read('backend/utils/validation.py'), baseValidation);
                return { head: baseHead.slice(0, 10), branch: baseBranch };
            }, { issues: [999, 1004] });

            // Expectations from git itself (not from the product's measure).
            const expected = {};
            for (const future of stored.futures) {
                expected[future.id] = numstat(root, stored.baseCommit, future.commit);
            }
            const board = await readBoard(ide);
            await evidence.check('Per future, the board shows the files it changed and its lines +/- as git counts them, and the tests: A and C pass, B fails', () => {
                for (const id of LETTERS) {
                    const card = board.cards.find((entry) => entry.id === id);
                    const row = board.rows.find((entry) => entry.id === id);
                    const want = expected[id];
                    assert.equal(card.filesCount, want.files.length === 1 ? '1 file changed' : `${want.files.length} files changed`, id);
                    for (const file of want.files) { assert.ok(card.files.some((line) => line.includes(file)), `${id}: ${file} not on the card ${JSON.stringify(card.files)}`); }
                    assert.equal(row.cells[6], String(want.files.length), `${id} files`);
                    assert.equal(row.cells[7], `+${want.additions}/-${want.deletions}`, `${id} lines`);
                }
                assert.equal(board.cards.find((card) => card.id === 'A').tests, 'Tests pass');
                assert.match(board.cards.find((card) => card.id === 'B').tests, /^Tests fail \(exit [1-9]\d*\)$/);
                assert.equal(board.cards.find((card) => card.id === 'C').tests, 'Tests pass');
                assert.deepEqual(board.headers, ['Future', 'Status', 'Δ complexity', 'Δ test complexity', 'Δ LOC', 'Δ functions', 'Files', 'Lines +/-', 'Tests']);
                return { expected, rows: board.rows.map((row) => row.cells.join(' | ')) };
            }, { issues: [1004] });

            // The complexity the futures added, measured here on each file's two versions.
            const measured = Object.fromEntries(stored.futures.map((future) => [future.id, complexityDelta(root, stored.baseCommit, future.commit, expected[future.id].files)]));
            await evidence.check('Δ complexity and Δ test complexity per future match the two versions of each file measured apart; A (one guard clause) adds exactly +1, C\'s new test file counts as test complexity', () => {
                const cell = (id, index) => board.rows.find((row) => row.id === id).cells[index];
                for (const id of LETTERS) {
                    assert.equal(cell(id, 2), signed(measured[id].code), `${id} Δ complexity`);
                    assert.equal(cell(id, 3), signed(measured[id].tests), `${id} Δ test complexity`);
                }
                assert.equal(cell('A', 2), '+1');
                assert.ok(measured.C.tests > 0, JSON.stringify(measured.C));
                return Object.fromEntries(LETTERS.map((id) => [id, `board ${cell(id, 2)} / test ${cell(id, 3)}; measured per file ${JSON.stringify(measured[id].perFile)}`]));
            }, { issues: [1004] });

            await evidence.check('The comparison names the winners per criterion and one trade-off per future; the suggestion is A, and B (tests fail) is left out', () => {
                const criteria = Object.fromEntries(board.criteria);
                const least = Math.min(...LETTERS.map((id) => measured[id].code));
                const leastIds = LETTERS.filter((id) => measured[id].code === least);
                assert.equal(criteria['Least complexity added'], leastIds.length === LETTERS.length ? 'none' : leastIds.join(', '));
                const size = Object.fromEntries(LETTERS.map((id) => [id, expected[id].additions + expected[id].deletions]));
                const smallest = LETTERS.filter((id) => size[id] === Math.min(...Object.values(size)));
                assert.equal(criteria['Smallest diff'], smallest.join(', '));
                assert.equal(criteria['Fewest files touched'], 'A');
                assert.equal(criteria['Tests pass'], 'A, C');
                assert.equal(board.tradeoffs.length, 3);
                assert.match(board.tradeoffs.find((line) => line.startsWith('B ')), /tests FAIL/);
                assert.match(board.tradeoffs.find((line) => line.startsWith('C ')), /1 test file written or changed/);
                assert.match(board.suggestion, /^Balanced choice: A \(Minimal change\), because it is best on /);
                assert.match(board.suggestion, /Futures whose tests fail were left out\./);
                assert.match(board.caveat, /suggestion from the numbers only/);
                assert.deepEqual(board.cards.filter((card) => card.suggested).map((card) => card.id), ['A']);
                assert.equal(session.comparison.suggestion.futureId, 'A');
                assert.match(session.comparison.suggestion.reason, /Left out because their tests fail: B\./);
                assert.equal(board.sessionStatus, 'Ready to compare');
                assert.ok(board.cards.every((card) => card.adopt.disabled === false && card.openChat && card.openDiff), JSON.stringify(board.cards.map((card) => card.adopt)));
                return { criteria, suggestion: board.suggestion, reason: session.comparison.suggestion.reason, tradeoffs: board.tradeoffs };
            }, { issues: [1004] });

            // ---- The board in both themes ----
            await closeToasts(ide).catch(() => undefined);
            await ide.exec(() => document.querySelector('[data-testid="fx-view"]')?.scrollTo?.(0, 0));
            await evidence.shot(ide.page(), 'board-ready-dark', 'Dark: the three futures ready, A suggested, B\'s tests failing; the comparison below', { issues: [1004] });
            await ide.exec(() => document.querySelector('[data-testid="fx-table"]')?.scrollIntoView({ block: 'start' }));
            await sleep(300);
            await evidence.shot(ide.page(), 'board-comparison-dark', 'Dark: the comparison table, the best future per criterion, the trade-offs and the suggestion', { issues: [1004] });
            await setTheme(ide, 'light');
            await ide.exec(() => document.querySelector('[data-testid="fx-view"]')?.scrollIntoView({ block: 'start' }));
            await ide.exec(() => document.querySelector('[data-testid="fx-session"]')?.scrollIntoView({ block: 'start' }));
            await sleep(300);
            await evidence.shot(ide.page(), 'board-ready-light', 'Light: the same board', { issues: [1004] });
            await ide.exec(() => document.querySelector('[data-testid="fx-table"]')?.scrollIntoView({ block: 'start' }));
            await sleep(300);
            await evidence.shot(ide.page(), 'board-comparison-light', 'Light: the comparison', { issues: [1004] });
            await setTheme(ide, 'dark');

            // A future's chat, as the person opens it from its card.
            await realClick(ide, '[data-testid="fx-card"][data-future="B"] [data-testid="fx-open-chat"]');
            await ide.waitFor(() => /Future B - Clean structure/.test(document.body.innerText) && Boolean([...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent)), { timeout: 15000, what: 'chat B' });
            await sleep(800);
            await closeToasts(ide).catch(() => undefined);
            await evidence.shot(ide.page(), 'future-chat-b', 'Open chat on card B: a normal Claude Code chat working on its own codexr/agent/... branch, with the agent\'s edits and summary', { issues: [1004] });
            // Back to the board (its tab), as the person does from the palette.
            await runCommand(ide, 'Alternative Futures: Show Board');
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="fx-card"][data-future="A"]')?.offsetParent), { timeout: 10000, what: 'the board again' });

            const adopted = await evidence.check('Adopt on A asks first (a native dialog); confirmed, the board says "Future A adopted"', async () => {
                await realClick(ide, '[data-testid="fx-card"][data-future="A"] [data-testid="fx-adopt"]');
                const title = await confirmNativeDialog(ide, {
                    beforeAnswer: () => evidence.shot(ide.screenTarget(), 'adopt-confirm-dialog', 'Adopt A asks first, in a native dialog: the branch is merged, every worktree and branch removed, the chats stay read-only', { issues: [1004] }),
                });
                const status = await ide.waitFor(() => {
                    const text = document.querySelector('[data-testid="fx-session-status"]')?.textContent.trim();
                    return text === 'Future A adopted' ? text : null;
                }, { timeout: 60000, what: 'Future A adopted' });
                return { dialog: title, status };
            }, { issues: [1004] });
            if (!adopted) { return; }

            await evidence.check('A is merged into the current branch: a merge commit on main whose tree has A\'s edit and nothing of B or C; the folder is clean', () => {
                assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), baseBranch);
                const head = git(root, 'rev-parse', 'HEAD');
                assert.notEqual(head, baseHead);
                const parents = git(root, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1);
                const futureA = stored.futures.find((future) => future.id === 'A');
                assert.ok(parents.includes(futureA.commit) || git(root, 'merge-base', '--is-ancestor', futureA.commit, 'HEAD') === '', `A's commit ${futureA.commit} is not in HEAD`);
                assert.match(git(root, 'log', '-1', '--format=%s'), /^Adopt alternative future A \(Minimal change\)/);
                const text = project.read('backend/utils/validation.py');
                assert.match(text, /if raw is None:\n        return \[\]/);
                assert.ok(!fs.existsSync(project.abs('backend/utils/isbn.py')), 'B\'s module leaked into the project');
                assert.ok(!fs.existsSync(project.abs('tests/test_validation_edges.py')), 'C\'s test leaked into the project');
                assert.equal(git(root, 'status', '--porcelain'), '');
                return { head: head.slice(0, 10), parents: parents.map((id) => id.slice(0, 10)), subject: git(root, 'log', '-1', '--format=%s') };
            }, { issues: [999, 1004] });

            await evidence.check('Every worktree and every codexr/agent/... branch of the session is gone, on disk and in git', async () => {
                assert.deepEqual(worktrees(root).map((entry) => entry.branch), [baseBranch]);
                assert.deepEqual(agentBranches(root), []);
                const leftovers = stored.futures.filter((future) => fs.existsSync(future.worktreePath)).map((future) => future.worktreePath);
                assert.deepEqual(leftovers, []);
                return { worktrees: worktrees(root).length, branches: agentBranches(root).length };
            }, { issues: [999, 1004] });

            const after = await readBoard(ide);
            await evidence.check('The board after Adopt: A shows Adopted, B and C Discarded, no Adopt buttons, Open diff disabled (worktrees gone), Open chat still there', () => {
                const status = Object.fromEntries(after.cards.map((card) => [card.id, card.status]));
                assert.deepEqual(status, { A: 'adopted', B: 'discarded', C: 'discarded' });
                assert.ok(after.cards.every((card) => card.adopt.hidden || card.adopt.disabled), JSON.stringify(after.cards.map((card) => card.adopt)));
                assert.ok(after.cards.every((card) => !card.openDiff && card.openChat));
                return status;
            }, { issues: [1004] });
            await closeToasts(ide).catch(() => undefined);
            await ide.exec(() => document.querySelector('[data-testid="fx-session"]')?.scrollIntoView({ block: 'start' }));
            await evidence.shot(ide.page(), 'board-adopted-dark', 'Dark: after Adopt A, the session reads "Future A adopted"; the other futures are discarded', { issues: [1004] });

            await evidence.check('The three chats stay, read-only: their worktree is marked removed and a new message is refused', async () => {
                const out = {};
                for (const future of session.futures) {
                    const chat = await ide.waitFor((id) => window.codexr.agentSessions.get(id).then((value) => (value.worktree?.removed ? value : null)), { args: [future.chatId], timeout: 15000, what: `chat ${future.id} read-only` });
                    const refused = await ide.exec((id) => window.codexr.agentSessions.prompt(id, 'one more thing').then(() => 'accepted', (error) => String(error)), future.chatId);
                    assert.match(refused, /worktree of this chat was discarded/);
                    out[future.id] = { removed: chat.worktree.removed, refused: refused.replace(/^Error: /, '').slice(0, 100) };
                }
                return out;
            }, { issues: [1004] });
            await realClick(ide, '[data-testid="fx-card"][data-future="A"] [data-testid="fx-open-chat"]');
            await ide.waitFor(() => /Future A - Minimal change/.test([...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent)?.innerText ?? ''), { timeout: 15000, what: 'chat A' });
            await evidence.check('In chat A, as a person sees it: the branch badge reads "(discarded)" and the Worktree bar says the chat is kept read-only', async () => {
                const badge = await ide.exec(() => [...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent)?.querySelector('.af-chat-branch, [data-testid="af-chat-branch"]')?.textContent ?? null);
                await ide.exec(() => [...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent)?.querySelector('[data-testid="af-chat-worktree"]')?.click());
                const bar = await ide.waitFor(() => {
                    const chat = [...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent);
                    const text = chat?.innerText ?? '';
                    return /kept read-only/.test(text) ? text.split('\n').find((line) => /read-only/.test(line)) : null;
                }, { timeout: 10000, what: 'the Worktree bar' });
                const chatText = await ide.exec(() => [...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent)?.innerText ?? '');
                assert.match(chatText, /\(discarded\)/);
                return { badge, bar };
            }, { issues: [1004] });
            await sleep(600);
            await closeToasts(ide).catch(() => undefined);
            await evidence.shot(ide.page(), 'future-chat-a-readonly', 'Chat A after the adoption: the branch badge reads "(discarded)" and the Worktree bar says the chat is kept read-only', { issues: [1004] });
            await evidence.check('Chat A takes no new message: its composer is read-only and says why (or, if typed, the send is refused in the status bar)', async () => {
                const sent = await ide.exec(() => {
                    const chat = [...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent);
                    const input = chat.querySelector('[data-testid="af-input"]');
                    const locked = { disabled: input.disabled, readOnly: input.readOnly, placeholder: input.getAttribute('placeholder') ?? '' };
                    if (!locked.disabled && !locked.readOnly) {
                        input.value = 'One more thing';
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                        chat.querySelector('[data-testid="af-send"]').click();
                    }
                    return locked;
                });
                // Since the read-only composer (#1065) a discarded chat cannot even take the text; before it, the send was refused.
                const status = sent.disabled || sent.readOnly
                    ? (assert.match(sent.placeholder, /read-only/), null)
                    : await ide.waitFor(() => {
                        const text = document.querySelector('.status-message')?.textContent ?? '';
                        return /discarded/.test(text) ? text : null;
                    }, { timeout: 10000, what: 'the refusal in the status bar' });
                const after = await ide.exec(() => {
                    const chat = [...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent);
                    return { composer: chat.querySelector('[data-testid="af-input"]').value, users: chat.querySelectorAll('[data-testid="af-user"]').length };
                });
                if (sent.disabled || sent.readOnly) { assert.equal(after.composer, '', 'nothing waits in the composer'); }
                evidence.note(`Chat A composer: ${JSON.stringify(sent)}; after: ${JSON.stringify(after)}`);
                return { status, sent, after };
            }, { issues: [1004] });
            await closeToasts(ide).catch(() => undefined);
            await evidence.shot(ide.page(), 'future-chat-a-refused', 'Chat A: the composer is read-only and says the worktree was discarded or adopted', { issues: [1004] });

            await evidence.check('Board view-model, futures service and chat binding are unit-tested', () => assertUnitTests(['futures']));
            evidence.note(`Profile ${profile}; agent log ${agentLog}`);
        } finally {
            await ide.close();
        }
    },
};
