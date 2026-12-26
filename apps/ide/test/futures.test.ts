import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agent, methods, type AgentContext } from '@agentclientprotocol/sdk';
import { branchMetricsMeasure, type FutureAgentRunner } from '@codexr/core/futures/futuresOrchestrator';
import { sourcePathCheck } from '@codexr/core/metrics/branchMetricsCompare';
import { isSupportedExtension } from '@codexr/core/analysis/languages/supportedLanguages';
import { saveFuturesSession, resolveFuturesDir, latestFuturesSession } from '@codexr/core/futures/futuresStore';
import { ALLOWED_IPC_CHANNELS, IPC_EVENTS } from '../src/shared/api.ts';
import { FUTURES_IPC_CHANNELS, FUTURES_IPC_EVENTS, type FuturesBoardState } from '../src/shared/futures.ts';
import { emptySession, type AgentSessionState } from '../src/shared/agentSession.ts';
import { parseFutureId, parseFuturesStartInput } from '../src/main/futures/futuresInput.ts';
import { futuresSessionView, PERMISSION_ACTIVITY_PREFIX } from '../src/main/futures/futuresView.ts';
import { chatFutureAgent, futureResultOf, toolActivity } from '../src/main/futures/chatFutureAgent.ts';
import { FuturesService, type FuturesWindow } from '../src/main/futures/futuresService.ts';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { AcpConnection } from '../src/main/agentSessions/acpConnection.ts';
import { AgentCatalog } from '../src/main/agentSessions/agentCatalog.ts';
import { AgentSessionService, FUTURES_OWNED_WORKTREE, type WindowPort } from '../src/main/agentSessions/agentSessionService.ts';
import { SessionStore } from '../src/main/agentSessions/sessionStore.ts';
import {
    addRow, boardModel, canAddRow, canRemoveRow, defaultRows, removeRow, startInputOf, tableRows, tradeoffLines, xrAction,
} from '../src/renderer/futures/futuresBoardModel.ts';
import { FUTURES_WORKTREE_HINT, worktreeActions } from '../src/renderer/agentFirst/worktreeModel.ts';
import { fixtureSession, FIXTURE_REPO, FIXTURE_WORKTREES } from './fixtures/futuresSession.ts';

/**
 * #1004: alternative futures in the IDE. The IPC contract and its
 * validation, the session view (no absolute path crosses), the board's
 * view-model, the FuturesService against a real temporary repository with a
 * fake agent port, and the IDE's agent port end to end: normal chats of
 * AgentSessionService bound to each future's worktree, with an in-process
 * fake ACP agent (one asks a permission, answered as in any chat).
 */

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-futures-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (!key.startsWith('GIT_')) {
            env[key] = value;
        }
    }
    return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
}

function repo(name: string): string {
    const root = path.join(base, name, 'project');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.name', 'Test Person');
    git(root, 'config', 'user.email', 'test@example.invalid');
    git(root, 'config', 'commit.gpgsign', 'false');
    git(root, 'config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(root, 'src', 'price.js'), 'function price(a) {\n  return a;\n}\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'base');
    return root;
}

/** The core test's fake backend: one function per "function" line, complexity 1 + its "if"s. */
function fakeRun() {
    return async (target: string, files: readonly string[]): Promise<unknown> => files.filter((file) => file.endsWith('.js')).map((file) => {
        const text = fs.readFileSync(file, 'utf8');
        const functions: { functionName: string; lineStart: number; lineEnd: number; lineCount: number; complexity: number; parameters: number }[] = [];
        text.split('\n').forEach((line, index) => {
            const name = /function (\w+)/.exec(line);
            if (name) {
                functions.push({ functionName: name[1] ?? 'f', lineStart: index + 1, lineEnd: index + 1, lineCount: 1, complexity: 1, parameters: 0 });
            } else if (/\bif\b/.test(line) && functions.length > 0) {
                const last = functions[functions.length - 1];
                if (last) {
                    last.complexity += 1;
                }
            }
        });
        return { relativePath: path.relative(target, file).split(path.sep).join('/'), status: 'success', nloc: text.split('\n').filter((line) => line.trim()).length, functions };
    });
}

const VERSIONS: Record<string, Record<string, string>> = {
    A: { 'src/price.js': 'function price(a, d) {\n  if (d) return a - d;\n  return a;\n}\n' },
    B: {
        'src/price.js': 'const { discount } = require("./discount");\nfunction price(a, d) {\n  return discount(a, d);\n}\n',
        'src/discount.js': 'function discount(a, d) {\n  if (!d) return a;\n  return a - d;\n}\nmodule.exports = { discount };\n',
    },
    C: {
        'src/price.js': 'function price(a, d) {\n  if (typeof a !== "number") throw new Error("a");\n  if (d && d < 0) throw new Error("d");\n  if (d) return a - d;\n  return a;\n}\n',
        'test/price.test.js': 'function testPrice() {\n  if (price(2, 1) !== 1) throw new Error();\n}\n',
    },
};

function writeVersion(cwd: string, letter: string): void {
    for (const [file, text] of Object.entries(VERSIONS[letter] ?? {})) {
        fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
        fs.writeFileSync(path.join(cwd, file), text);
    }
}

async function until(check: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
    const end = Date.now() + ms;
    while (!(await check())) {
        if (Date.now() > end) {
            throw new Error('Timed out.');
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
}

const ABSOLUTE = /(^|["'\s])(\/home\/|\/tmp\/|[A-Za-z]:\\)/;

describe('alternative futures in the IDE (#1004): contract and validation', () => {
    it('declares its channels and its event in the IPC contract', () => {
        for (const channel of Object.values(FUTURES_IPC_CHANNELS)) {
            assert.ok(ALLOWED_IPC_CHANNELS.has(channel), channel);
        }
        assert.ok(Object.values(IPC_EVENTS).includes(FUTURES_IPC_EVENTS.futuresChanged));
    });

    it('validates the start form in main', () => {
        const ok = parseFuturesStartInput({ task: '  Add a discount  ', strategies: [{ label: ' Fast ', brief: '' }, { label: 'Safe', brief: 'Add tests' }, { label: '', brief: '' }], testCommand: ' npm test ' });
        assert.deepEqual(ok, { task: 'Add a discount', strategies: [{ label: 'Fast', brief: 'Fast' }, { label: 'Safe', brief: 'Add tests' }], testCommand: 'npm test' });
        assert.equal(parseFuturesStartInput({ task: 'x', strategies: [{ label: 'a' }, { label: 'b' }], testCommand: '' }).testCommand, null);
        assert.equal(parseFuturesStartInput({ task: 'x', strategies: [{ label: 'a' }, { label: 'b' }] }).testCommand, null);
        for (const bad of [
            null, 'task', [], { task: '' }, { task: 5, strategies: [] },
            { task: 'x', strategies: [{ label: 'only one' }] },
            { task: 'x', strategies: Array.from({ length: 5 }, (_, i) => ({ label: `S${i}` })) },
            { task: 'x', strategies: 'minimal' },
            { task: 'x', strategies: [{ label: 'Same' }, { label: 'same' }] },
            { task: 'x', strategies: [{ label: '', brief: 'no name' }, { label: 'b' }] },
            { task: 'x', strategies: [{ label: 'a'.repeat(49) }, { label: 'b' }] },
            { task: 'x', strategies: [{ label: 'a', brief: 7 }, { label: 'b' }] },
            { task: 'x', strategies: [{ label: 'a' }, { label: 'b' }], testCommand: 'npm test\nrm -rf /' },
            { task: 'x', strategies: [{ label: 'a' }, { label: 'b' }], testCommand: 42 },
            { task: 'x'.repeat(8001), strategies: [{ label: 'a' }, { label: 'b' }] },
            { task: 'a\0b', strategies: [{ label: 'a\0' }, { label: 'b' }] },
        ]) {
            assert.throws(() => parseFuturesStartInput(bad), Error, JSON.stringify(bad)?.slice(0, 80));
        }
        assert.equal(parseFutureId('B'), 'B');
        for (const bad of ['E', 'a', '', 'AB', '../A', 1, null]) {
            assert.throws(() => parseFutureId(bad), /Unknown future/);
        }
    });

    it('hands the renderer no absolute path: worktrees, repository and working folders stay in main', () => {
        const view = futuresSessionView(fixtureSession(), false);
        const text = JSON.stringify(view);
        assert.ok(!text.includes(FIXTURE_REPO), 'the repository path crossed');
        assert.ok(!text.includes(FIXTURE_WORKTREES), 'a worktree path crossed');
        assert.doesNotMatch(text, ABSOLUTE);
        assert.equal(view.futures[1]?.files.length, 3);
        assert.equal(view.baseCommit.length, 10);
        assert.equal(view.comparison.suggestion?.futureId !== undefined, true);
    });
});

describe('the Futures board view-model (#1004)', () => {
    const state = (overrides: Parameters<typeof fixtureSession>[0] = {}, live = false): FuturesBoardState => ({
        availability: { ok: true, reason: null, message: null },
        session: futuresSessionView(fixtureSession(overrides), live),
        defaultStrategies: [{ label: 'Minimal change', brief: 'm' }, { label: 'Clean structure', brief: 'c' }, { label: 'Defensive and tested', brief: 'd' }],
    });

    it('shows the comparison of three ready futures: cells, winners, trade-offs and the suggestion', () => {
        const model = boardModel(state());
        assert.equal(model.cards.length, 3);
        assert.deepEqual(model.cards.map((card) => card.statusText), ['Ready', 'Ready', 'Ready']);
        assert.ok(model.cards.every((card) => card.canAdopt && card.canOpenChat && card.canOpenDiff));
        const rows = tableRows(model.session!);
        assert.deepEqual(rows.find((row) => row.id === 'A')?.cells, ['+1', '0', '+4', '0', '1', '+6/-1']);
        assert.deepEqual(rows.find((row) => row.id === 'B')?.cells.slice(0, 1), ['+2']);
        assert.deepEqual(rows.find((row) => row.id === 'C')?.cells.slice(0, 2), ['+3', '+2']);
        assert.equal(rows.find((row) => row.id === 'B')?.cells[4], '3');
        // A wins complexity, size and spread.
        assert.deepEqual(rows.find((row) => row.id === 'A')?.best, [0, 4, 5]);
        assert.deepEqual(model.criteria.map((line) => line.winners), ['A', 'A', 'A', 'A', 'none'], 'a criterion every future ties on names no winner');
        assert.equal(model.suggestion?.futureId, 'A');
        assert.match(model.suggestion?.text ?? '', /Balanced choice: A \(Minimal change\), because it is best on least complexity added/);
        assert.equal(model.cards.find((card) => card.id === 'A')?.suggested, true);
        const tradeoffs = tradeoffLines(model.session!);
        assert.equal(tradeoffs.length, 3);
        assert.match(tradeoffs[1] ?? '', /^B \(Clean structure\): \+2 complexity, \+31\/-10 lines in 3 files, 1 new file/);
        assert.match(tradeoffs[2] ?? '', /1 test file written or changed/);
        assert.match(tradeoffs[0] ?? '', /the least complexity of all \(1 below the next\)/);
        assert.equal(model.tableWaiting, false);
        assert.equal(model.canDiscardAll, true);
        assert.equal(model.canCancelAll, false);
        assert.equal(model.canExplore, false);
    });

    it('shows the permission wait, keeps Adopt off while futures work, and Cancel all only for a live run', () => {
        const running = fixtureSession();
        const session = {
            ...running,
            status: 'running' as const,
            futures: running.futures.map((future) => future.id === 'B'
                ? { ...future, status: 'running' as const, report: null, tests: null, activity: `${PERMISSION_ACTIVITY_PREFIX} in chat Future B - Clean structure: Edit price.js` }
                : future),
        };
        const model = boardModel({ availability: { ok: true, reason: null, message: null }, session: futuresSessionView(session, true), defaultStrategies: [] });
        const b = model.cards.find((card) => card.id === 'B');
        assert.equal(b?.waiting, true);
        assert.equal(b?.activity, 'Waiting for your permission in chat B');
        assert.equal(b?.tone, 'warn');
        assert.ok(model.cards.every((card) => !card.canAdopt), 'no adoption while a future works');
        assert.equal(model.canCancelAll, true);
        assert.equal(model.sessionStatus, 'Working');
        // A and C finished, so they are compared already; B shows no early "No file changed".
        assert.equal(model.tableWaiting, false);
        assert.ok(!model.criteria.some((line) => line.winners.includes('B')));
        assert.equal(b?.filesShown, false);
        assert.equal(boardModel({ ...state(), session: futuresSessionView(session, false) }).canCancelAll, false);
    });

    it('a closed session offers a new exploration and no diff; a VS Code run is read-only', () => {
        const adopted = boardModel(state({ status: 'adopted', adoptedFutureId: 'B', futures: fixtureSession().futures.map((future) => ({ ...future, status: future.id === 'B' ? 'adopted' : 'discarded' })) }));
        assert.equal(adopted.sessionStatus, 'Future B adopted');
        assert.equal(adopted.canExplore, true);
        assert.equal(adopted.canDiscardAll, false);
        assert.equal(adopted.suggestion, null);
        assert.ok(adopted.cards.every((card) => !card.canAdopt && !card.canOpenDiff && card.canOpenChat));
        assert.equal(adopted.cards.find((card) => card.id === 'B')?.adopted, true);
        const vscode = boardModel(state({ host: 'vscode', status: 'running', futures: fixtureSession().futures.map((future) => ({ ...future, status: 'running', report: null })) }));
        assert.match(vscode.notices.join(' '), /runs in VS Code/);
        assert.equal(vscode.canDiscardAll, false);
        assert.equal(vscode.tableWaiting, true);
        const blocked = boardModel({ availability: { ok: false, reason: 'restricted', message: 'Restricted.' }, session: null, defaultStrategies: [] });
        assert.equal(blocked.unavailable, 'Restricted.');
        assert.equal(blocked.canExplore, false);
    });

    it('edits the start form: 2 to 4 rows, defaults, and the request it sends', () => {
        let rows = defaultRows([{ label: 'Minimal change', brief: 'm' }, { label: 'Clean structure', brief: 'c' }, { label: 'Defensive and tested', brief: 'd' }]);
        assert.equal(rows.length, 3);
        rows = addRow(rows);
        assert.equal(rows.length, 4);
        assert.equal(canAddRow(rows), false);
        assert.equal(addRow(rows).length, 4);
        rows = removeRow(removeRow(rows, 3), 0);
        assert.deepEqual(rows.map((row) => row.label), ['Clean structure', 'Defensive and tested']);
        assert.equal(canRemoveRow(rows), false);
        assert.equal(removeRow(rows, 0).length, 2);
        assert.deepEqual(startInputOf('  Add a discount ', rows, ' npm test '), { input: { task: 'Add a discount', strategies: [{ label: 'Clean structure', brief: 'c' }, { label: 'Defensive and tested', brief: 'd' }], testCommand: 'npm test' } });
        assert.deepEqual(startInputOf(' ', rows, ''), { error: 'futures.form.error.task' });
        assert.deepEqual(startInputOf('x', [{ label: 'a', brief: '' }, { label: '', brief: '' }], ''), { error: 'futures.form.error.count' });
        assert.deepEqual(startInputOf('x', [{ label: 'a', brief: '' }, { label: '', brief: 'b' }], ''), { error: 'futures.form.error.name' });
        assert.deepEqual(startInputOf('x', [{ label: 'Same', brief: '' }, { label: 'same ', brief: '' }], ''), { error: 'futures.form.error.duplicate' });
    });

    it('Open in XR: analyses the project without a scene, switches to the futures mode when the scene has it', () => {
        assert.equal(xrAction(null), 'analyse');
        assert.equal(xrAction({ active: 'classic', modes: [{ id: 'classic', label: 'Classic', enabled: true, reason: null }] }), 'unavailable');
        assert.equal(xrAction({ active: 'classic', modes: [{ id: 'futures', label: 'Futures', enabled: false, reason: 'No session' }] }), 'unavailable');
        assert.equal(xrAction({ active: 'classic', modes: [{ id: 'futures', label: 'Futures', enabled: true, reason: null }] }), 'switch');
    });

    it('the chat\'s Worktree bar leaves a future\'s worktree to the board', () => {
        const status = { branch: 'codexr/agent/x', into: 'main', exists: true, removed: false, files: [], ahead: 1, behind: 0, hasUncommitted: true };
        assert.deepEqual(worktreeActions(status, false, 'futures'), { commit: false, merge: false, discard: false, mergeHint: FUTURES_WORKTREE_HINT });
        assert.equal(worktreeActions(status, false).discard, true);
    });
});

/** A window with a fake chats port: Claude Code is there unless told otherwise. */
function fakeWindow(root: string, options: { trusted?: boolean; claude?: boolean } = {}) {
    const sent: FuturesBoardState[] = [];
    const removed: string[] = [];
    const window: FuturesWindow = {
        id: Math.floor(Math.random() * 1e9),
        root: () => root,
        trusted: () => options.trusted ?? true,
        isDestroyed: () => false,
        send: (state) => sent.push(state),
        chats: {
            createInWorktree: () => Promise.reject(new Error('no chats here')),
            prompt: () => Promise.resolve(),
            cancel: () => Promise.resolve(),
            get: () => Promise.reject(new Error('no chats here')),
            observe: () => () => undefined,
            markWorktreeRemoved: (chatId) => {
                removed.push(chatId);
                return Promise.resolve();
            },
            claudeCode: () => Promise.resolve(options.claude === false ? { ok: false, message: 'Claude Code is not installed.' } : { ok: true, message: null }),
        },
    };
    return { window, sent, removed };
}

/** The fake agent port: writes each future's version in its worktree; `B` can be told to wait for the cancel. */
function fakeAgent(behaviour: { wait?: string } = {}): FutureAgentRunner {
    return async (run) => {
        run.report({ chatId: `chat-${run.future.id}`, agentSessionId: `claude-${run.future.id}`, activity: 'Editing price.js' });
        if (behaviour.wait === run.future.id) {
            await new Promise((resolve) => run.signal.addEventListener('abort', resolve, { once: true }));
            return { ok: false, error: 'Cancelled.' };
        }
        writeVersion(run.cwd, run.future.id);
        return { ok: true, summary: `Did it the ${run.future.strategy.label} way.` };
    };
}

function futuresService(name: string, agentPort: FutureAgentRunner, extra: Partial<ConstructorParameters<typeof FuturesService>[0]> = {}): FuturesService {
    return new FuturesService({
        worktreeStorageDir: path.join(base, name, 'worktrees'),
        measure: branchMetricsMeasure(fakeRun(), sourcePathCheck(isSupportedExtension)),
        agent: () => agentPort,
        runsAllowed: true,
        debounceMs: 30,
        ...extra,
    });
}

const START = {
    task: 'Add a discount to price()',
    strategies: [{ label: 'Minimal change', brief: 'Smallest diff.' }, { label: 'Clean structure', brief: 'Extract a module.' }, { label: 'Defensive and tested', brief: 'Validate and test.' }],
    testCommand: `${JSON.stringify(process.execPath)} -e "process.exit(0)"`,
};

describe('FuturesService (#1004): real git, fake agent', () => {
    it('refuses with a clear message in Restricted Mode, without Claude Code, outside git, or without a measure', async () => {
        const root = repo('refusals');
        const service = futuresService('refusals', fakeAgent(), { watch: false });
        const restricted = fakeWindow(root, { trusted: false });
        assert.equal((await service.state(restricted.window)).availability.reason, 'restricted');
        await assert.rejects(service.start(restricted.window, START), /Restricted Mode/);
        const noClaude = fakeWindow(root, { claude: false });
        assert.equal((await service.state(noClaude.window)).availability.reason, 'no-agent');
        await assert.rejects(service.start(noClaude.window, START), /Claude Code is not installed/);
        const plain = path.join(base, 'refusals', 'plain');
        fs.mkdirSync(plain, { recursive: true });
        const outside = fakeWindow(plain);
        const state = await service.state(outside.window);
        assert.equal(state.availability.ok, false);
        assert.equal(state.session, null);
        assert.equal(state.defaultStrategies.length, 3);
        const noMeasure = futuresService('refusals', fakeAgent(), { watch: false, measure: null });
        assert.equal((await noMeasure.state(fakeWindow(root).window)).availability.reason, 'unavailable');
        await assert.rejects(service.start(fakeWindow(root).window, { ...START, strategies: [{ label: 'one' }] }), /between 2 and 4/);
        service.dispose();
        noMeasure.dispose();
    });

    it('runs three futures in worktrees, measures and tests them, compares them and adopts one', async () => {
        const root = repo('adopt');
        const service = futuresService('adopt', fakeAgent(), { watch: false });
        const { window, sent, removed } = fakeWindow(root);
        const started = await service.start(window, START);
        assert.equal(started.session?.futures.length, 3);
        assert.equal(started.session?.host, 'ide');
        await assert.rejects(service.start(window, START), /already running/);
        await until(async () => (await service.state(window)).session?.status === 'ready');
        const state = await service.state(window);
        assert.deepEqual(state.session?.futures.map((future) => future.status), ['ready', 'ready', 'ready']);
        assert.deepEqual(state.session?.futures.map((future) => future.chatId), ['chat-A', 'chat-B', 'chat-C']);
        assert.ok(state.session?.futures.every((future) => future.tests?.passed === true));
        const rows = state.session?.comparison.rows ?? [];
        assert.deepEqual(rows.map((row) => row.complexityDelta), [1, 2, 3]);
        assert.equal(rows[1]?.filesAdded, 1);
        assert.equal(rows[2]?.testFilesChanged, 1);
        assert.ok(state.session?.comparison.suggestion);
        // The test command is what the person typed (here node's own path, absolute on Windows): no path the IDE added.
        assert.doesNotMatch(JSON.stringify({ ...state, session: { ...state.session, testCommand: null } }), ABSOLUTE);
        assert.ok(sent.length > 0, 'the board was told of the changes');
        // 'ready' is reported a moment before the run lets go of the repository: until then a start is refused as already running.
        let refusal = '';
        await until(async () => {
            refusal = await service.start(window, START).then(() => 'started', (error: Error) => error.message);
            return !/already running/.test(refusal);
        });
        assert.match(refusal, /Adopt one future/);
        const adopted = await service.adopt(window, 'B');
        assert.equal(adopted.into, 'main');
        assert.equal(adopted.state.session?.status, 'adopted');
        assert.ok(fs.existsSync(path.join(root, 'src', 'discount.js')), 'B was merged into the project');
        assert.equal(git(root, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).length, 1);
        assert.deepEqual(removed.sort(), ['chat-A', 'chat-B', 'chat-C']);
        await assert.rejects(service.adopt(window, 'A'), /no open futures session/);
        // A stored session is read back by another window's board (a restart).
        const fresh = futuresService('adopt', fakeAgent(), { watch: false });
        assert.equal((await fresh.state(fakeWindow(root).window)).session?.adoptedFutureId, 'B');
        service.dispose();
        fresh.dispose();
    });

    it('cancels a running future, then discards the session; an interrupted session is reopened', async () => {
        const root = repo('cancel');
        const service = futuresService('cancel', fakeAgent({ wait: 'B' }), { watch: false });
        const { window, removed } = fakeWindow(root);
        await service.start(window, { ...START, testCommand: null });
        await until(async () => {
            const futures = (await service.state(window)).session?.futures ?? [];
            return futures.find((future) => future.id === 'A')?.status === 'ready' && futures.find((future) => future.id === 'B')?.status === 'running';
        });
        assert.equal((await service.state(window)).session?.live, true);
        await service.cancel(window);
        await until(async () => (await service.state(window)).session?.status === 'ready');
        const state = await service.state(window);
        assert.equal(state.session?.futures.find((future) => future.id === 'B')?.status, 'cancelled');
        const discarded = await service.discard(window);
        assert.equal(discarded.session?.status, 'discarded');
        assert.equal(git(root, 'branch', '--list', 'codexr/agent/*'), '');
        assert.equal(removed.length, 3);
        // A session a closed IDE left running: its active futures come back as interrupted, and it can be discarded.
        const dir = (await resolveFuturesDir(root))!;
        const stored = (await latestFuturesSession(dir))!;
        await saveFuturesSession(dir, { ...stored, id: 'fmk0000000abcdef', status: 'running', createdAt: stored.createdAt + 1, futures: stored.futures.map((future) => ({ ...future, status: 'running', branch: null, worktreePath: null })) });
        const reopened = futuresService('cancel', fakeAgent(), { watch: false });
        const other = fakeWindow(root);
        const view = await reopened.state(other.window);
        assert.equal(view.session?.id, 'fmk0000000abcdef');
        assert.deepEqual(view.session?.futures.map((future) => future.status), ['failed', 'failed', 'failed']);
        assert.match(view.session?.futures[0]?.error ?? '', /Interrupted/);
        assert.equal((await reopened.discard(other.window)).session?.status, 'discarded');
        service.dispose();
        reopened.dispose();
    });

    it('follows the session file: an adoption written by the XR scene reaches the board and frees the chats', async () => {
        const root = repo('watch');
        const service = futuresService('watch', fakeAgent());
        const { window, sent, removed } = fakeWindow(root);
        await service.start(window, { ...START, testCommand: null });
        await until(async () => (await service.state(window)).session?.status === 'ready');
        await new Promise((resolve) => setTimeout(resolve, 150));
        const dir = (await resolveFuturesDir(root))!;
        const stored = (await latestFuturesSession(dir))!;
        sent.length = 0;
        // What the analysis server writes after adopting from the scene.
        await saveFuturesSession(dir, { ...stored, status: 'adopted', adoptedFutureId: 'C', updatedAt: stored.updatedAt + 1000, futures: stored.futures.map((future) => ({ ...future, status: future.id === 'C' ? 'adopted' : 'discarded' })) });
        await until(() => sent.some((state) => state.session?.status === 'adopted'), 5000);
        assert.equal(sent.at(-1)?.session?.adoptedFutureId, 'C');
        assert.deepEqual(removed.sort(), ['chat-A', 'chat-B', 'chat-C']);
        service.dispose();
    });
});

describe('the IDE agent port (#1004): one Claude Code chat per future, in its worktree', () => {
    it('reads a chat\'s turn as a future\'s result and its tool calls as the activity line', () => {
        const at = '2026-12-12T00:00:00.000Z';
        const state = (items: AgentSessionState['items']): AgentSessionState => ({ ...emptySession({ id: 'c', title: 't', agentRef: 'acp:claude', agentName: 'Claude Code', workspaceRoot: '/w', createdAt: at, updatedAt: at }), items });
        assert.deepEqual(futureResultOf(state([
            { kind: 'user', id: 'u', text: 'go', at },
            { kind: 'assistant', id: 'a', text: 'Done: added a discount.' },
            { kind: 'turn-end', id: 't', stopReason: 'end_turn', at },
        ])), { ok: true, summary: 'Done: added a discount.', agentSessionId: null });
        assert.deepEqual(futureResultOf(state([
            { kind: 'user', id: 'u', text: 'go', at },
            { kind: 'notice', id: 'n', level: 'error', text: 'usage limit reached' },
            { kind: 'turn-end', id: 't', stopReason: 'error', at },
        ])), { ok: false, error: 'usage limit reached', summary: null, agentSessionId: null });
        assert.equal(futureResultOf(state([{ kind: 'turn-end', id: 't', stopReason: 'cancelled', at }])).ok, false);
        assert.equal(futureResultOf(state([])).ok, false);
        assert.equal(toolActivity({ type: 'tool', id: '1', title: 'Edit src/price.js' }), 'Edit src/price.js');
        assert.equal(toolActivity({ type: 'tool', id: '1', toolName: 'Read', locations: [{ path: '/x/y/a.ts' }] }), 'Read a.ts');
        assert.equal(toolActivity({ type: 'tool', id: '1', title: 'x', parentToolUseId: 'p' }), null);
        assert.equal(toolActivity({ type: 'tool', id: '1', status: 'completed' }), null);
    });

    it('runs each future as a normal chat bound to its worktree; a permission waits for the person in that chat', async () => {
        const root = repo('chats');
        const dir = path.join(base, 'chats');
        const storageDir = path.join(dir, 'userData', 'worktrees');
        const catalog = new AgentCatalog({ packagesDir: path.join(dir, 'packages'), store: new JsonKeyValueStore(path.join(dir, 'agents.json')), env: { PATH: '' }, platform: process.platform, execPath: process.execPath, builtinProfiles: () => Promise.resolve([]) });
        const custom = await catalog.saveCustom({ name: 'Fake Claude', command: process.execPath, args: [] });
        const cwds = new Map<string, string>();
        let sessions = 0;
        const fake = () => {
            let client: AgentContext | null = null;
            return agent({ name: 'fake' })
                .onConnect((connection) => {
                    client = connection.client;
                })
                .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: { loadSession: false } }))
                .onRequest(methods.agent.session.new, ({ params }) => {
                    const id = `agent-${++sessions}`;
                    cwds.set(id, params.cwd);
                    return { sessionId: id };
                })
                .onRequest(methods.agent.session.prompt, async ({ params, client: ctx }) => {
                    const sid = params.sessionId;
                    const first = params.prompt[0];
                    const text = first?.type === 'text' ? first.text : '';
                    const letter = /Alternative future ([A-D])/.exec(text)?.[1] ?? 'A';
                    const update = (value: unknown) => (client as AgentContext).notify(methods.client.session.update, { sessionId: sid, update: value as never });
                    await update({ sessionUpdate: 'tool_call', toolCallId: `t-${letter}`, title: `Edit src/price.js (${letter})`, kind: 'edit', status: 'pending' });
                    if (letter === 'B') {
                        const answer = await ctx.request(methods.client.session.requestPermission, {
                            sessionId: sid,
                            toolCall: { toolCallId: `t-${letter}` },
                            options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
                        });
                        if (answer.outcome.outcome !== 'selected' || answer.outcome.optionId !== 'once') {
                            return { stopReason: 'cancelled' };
                        }
                    }
                    const cwd = cwds.get(sid) ?? '';
                    for (const [file, content] of Object.entries(VERSIONS[letter] ?? {})) {
                        await ctx.request(methods.client.fs.writeTextFile, { sessionId: sid, path: path.join(cwd, file), content });
                    }
                    await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Future ${letter} done.` } });
                    return { stopReason: 'end_turn' };
                });
        };
        const port: WindowPort = { id: 7, send: () => undefined, isDestroyed: () => false };
        const chats = new AgentSessionService({
            catalog,
            store: new SessionStore(path.join(dir, 'sessions'), { debounceMs: 5 }),
            decisions: new JsonKeyValueStore(path.join(dir, 'decisions.json')),
            rootOf: () => root,
            isTrusted: () => true,
            readText: (file) => fs.promises.readFile(file, 'utf8'),
            writeText: async (file, content) => {
                await fs.promises.mkdir(path.dirname(file), { recursive: true });
                await fs.promises.writeFile(file, content);
            },
            openTerminal: () => Promise.reject(new Error('no terminal in tests')),
            connect: (_launch, _cwd, handlers) => AcpConnection.inProcess(fake(), handlers),
            worktreeStorageDir: storageDir,
            spawnAllowed: true,
            probeDir: path.join(dir, 'probe'),
            homeDir: os.homedir(),
            terminalEnv: { PATH: process.env['PATH'] ?? '' },
            cancelGraceMs: 2000,
        });
        const sent: FuturesBoardState[] = [];
        const window: FuturesWindow = {
            id: 7,
            root: () => root,
            trusted: () => true,
            isDestroyed: () => false,
            send: (state) => sent.push(state),
            chats: {
                createInWorktree: (ref, worktree, title) => chats.createInWorktree(port, ref, worktree, title),
                prompt: (chatId, text) => chats.prompt(port, chatId, text, []),
                cancel: (chatId) => chats.cancel(port, chatId),
                get: (chatId) => chats.get(port, chatId),
                observe: (chatId, listener) => chats.observe(chatId, listener),
                markWorktreeRemoved: (chatId) => chats.markWorktreeRemoved(port, chatId),
                claudeCode: () => Promise.resolve({ ok: true, message: null }),
            },
        };
        const service = new FuturesService({
            worktreeStorageDir: storageDir,
            measure: branchMetricsMeasure(fakeRun(), sourcePathCheck(isSupportedExtension)),
            agent: (target) => chatFutureAgent(target.chats, `acp:${custom.id}`),
            runsAllowed: true,
            watch: false,
        });
        await service.start(window, { ...START, testCommand: null });
        // B's chat asks a permission: the board says so, and the person answers in the chat.
        await until(async () => (await service.state(window)).session?.futures.find((future) => future.id === 'B')?.waitingForPermission === true);
        const board = await service.state(window);
        const b = board.session!.futures.find((future) => future.id === 'B')!;
        assert.match(b.activity ?? '', /Waiting for your permission in chat Future B - Clean structure/);
        const chatB = await chats.get(port, b.chatId);
        assert.equal(chatB.title, 'Future B - Clean structure');
        assert.equal(chatB.worktree?.owner, 'futures');
        assert.equal(chatB.worktree?.branch, b.branch);
        // The chat cannot merge or discard the future's worktree itself.
        await assert.rejects(chats.worktreeDiscard(port, b.chatId), (error: Error) => error.message === FUTURES_OWNED_WORKTREE);
        await assert.rejects(chats.remove(port, b.chatId, { removeWorktree: true }), (error: Error) => error.message === FUTURES_OWNED_WORKTREE);
        const waiting = chatB.items.find((item) => item.kind === 'permission' && !item.outcome);
        assert.ok(waiting && waiting.kind === 'permission');
        await chats.respondPermission(port, b.chatId, waiting.id, 'once');
        await until(async () => (await service.state(window)).session?.status === 'ready');
        const done = await service.state(window);
        assert.deepEqual(done.session?.futures.map((future) => future.status), ['ready', 'ready', 'ready']);
        assert.deepEqual(done.session?.futures.map((future) => future.summary), ['Future A done.', 'Future B done.', 'Future C done.']);
        assert.ok(done.session?.futures.every((future) => future.chatId !== null));
        // Each chat worked in its own future's worktree, never in the project.
        assert.equal(cwds.size, 3);
        for (const cwd of cwds.values()) {
            assert.ok(cwd.startsWith(storageDir), cwd);
        }
        assert.equal(fs.readFileSync(path.join(root, 'src', 'price.js'), 'utf8'), 'function price(a) {\n  return a;\n}\n');
        // Adopting merges A; the futures service removes the worktrees and the chats become read-only.
        await service.adopt(window, 'A');
        assert.match(fs.readFileSync(path.join(root, 'src', 'price.js'), 'utf8'), /if \(d\) return a - d;/);
        for (const future of done.session!.futures) {
            const chat = await chats.get(port, future.chatId);
            assert.equal(chat.worktree?.removed, true, future.id);
        }
        await assert.rejects(chats.prompt(port, done.session!.futures[0]!.chatId, 'more', []), /worktree of this chat was discarded/);
        service.dispose();
        await chats.stopAll();
    });
});
