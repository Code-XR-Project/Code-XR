const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { execFileSync } = require('node:child_process');
const plan = require('../../out/core/futures/futuresPlan.js');
const { compareFutures, futuresMarkdown, isTestPath } = require('../../out/core/futures/futuresCompare.js');
const store = require('../../out/core/futures/futuresStore.js');
const { FuturesController, worktreeWorkspaces, branchMetricsMeasure, shellTestRunner } = require('../../out/core/futures/futuresOrchestrator.js');
const { claudeCodeFutureAgent, parseStreamLine, describeToolUse, claudeFutureArgs, testCommandRule } = require('../../out/core/futures/claudeCodeFutureAgent.js');
const { listWorktrees } = require('../../out/core/worktrees/worktreeManager.js');
const { sourcePathCheck } = require('../../out/core/metrics/branchMetricsCompare.js');
const { isSupportedExtension } = require('../../out/core/analysis/languages/supportedLanguages.js');

// #997 Alternative futures: the shared core both hosts drive. Real git in a
// temporary repository, a fake agent that writes each strategy's version of
// the change, and a fake metrics backend (one function per "function" line,
// complexity 1 + its "if"s), as in branchMetrics.test.cjs.

function git(cwd, ...args) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
}

function tempDir(prefix) {
    // .native expands Windows 8.3 short names (RUNNER~1), as git does.
    return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function makeRepo() {
    const root = tempDir('codexr-futures-repo-');
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.name', 'Test');
    git(root, 'config', 'user.email', 'test@example.invalid');
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'price.js'), 'function price(a) {\n  return a;\n}\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'base');
    return root;
}

function fakeRun() {
    return async (target, files) => files.filter((file) => file.endsWith('.js')).map((file) => {
        const text = fs.readFileSync(file, 'utf8');
        const functions = [];
        text.split('\n').forEach((line, index) => {
            if (/function /.test(line)) {
                functions.push({ functionName: /function (\w+)/.exec(line)[1], lineStart: index + 1, lineEnd: index + 1, lineCount: 1, complexity: 1, parameters: 0 });
            } else if (/\bif\b/.test(line) && functions.length > 0) {
                functions[functions.length - 1].complexity += 1;
            }
        });
        return { relativePath: path.relative(target, file).split(path.sep).join('/'), status: 'success', nloc: text.split('\n').filter((line) => line.trim()).length, functions };
    });
}

/** Each strategy writes a different version of "add a discount". */
const VERSIONS = {
    minimal: { 'src/price.js': 'function price(a, d) {\n  if (d) return a - d;\n  return a;\n}\n' },
    clean: {
        'src/price.js': 'const { discount } = require("./discount");\nfunction price(a, d) {\n  return discount(a, d);\n}\n',
        'src/discount.js': 'function discount(a, d) {\n  if (!d) return a;\n  return a - d;\n}\nmodule.exports = { discount };\n',
    },
    defensive: {
        'src/price.js': 'function price(a, d) {\n  if (typeof a !== "number") throw new Error("a");\n  if (d && d < 0) throw new Error("d");\n  if (d) return a - d;\n  return a;\n}\n',
        'test/price.test.js': 'function testPrice() {\n  if (price(2, 1) !== 1) throw new Error();\n}\n',
    },
};

function fakeAgent(calls, behaviour = {}) {
    return async (run) => {
        calls.push(run);
        run.report({ agentSessionId: `session-${run.future.id}`, activity: 'Editing price.js' });
        const special = behaviour[run.future.strategy.id];
        if (special === 'fail') {
            return { ok: false, error: 'usage limit reached', summary: null };
        }
        if (special === 'nothing') {
            return { ok: true, summary: 'Nothing to do.' };
        }
        if (special === 'wait') {
            await new Promise((resolve) => run.signal.addEventListener('abort', resolve, { once: true }));
            return { ok: false, error: 'Cancelled.' };
        }
        for (const [file, text] of Object.entries(VERSIONS[run.future.strategy.id] ?? {})) {
            fs.mkdirSync(path.dirname(path.join(run.cwd, file)), { recursive: true });
            fs.writeFileSync(path.join(run.cwd, file), text);
        }
        return { ok: true, summary: `Did it the ${run.future.strategy.label} way.`, costUsd: 0.12 };
    };
}

function ports(calls, behaviour, storage, extra = {}) {
    return {
        agent: fakeAgent(calls, behaviour),
        measure: branchMetricsMeasure(fakeRun(), sourcePathCheck(isSupportedExtension)),
        tests: shellTestRunner,
        workspaces: worktreeWorkspaces(storage),
        ...extra,
    };
}

test('the plan: three default strategies, letters, safe ids, prompts that keep each future in its lane', () => {
    assert.deepEqual(plan.DEFAULT_FUTURE_STRATEGIES.map((s) => s.id), ['minimal', 'clean', 'defensive']);
    assert.equal(plan.futureLetter(0), 'A');
    assert.throws(() => plan.futureLetter(4));
    const id = plan.newFuturesId(1_765_000_000_000);
    assert.ok(plan.isFuturesId(id), id);
    assert.equal(plan.isFuturesId('../etc'), false);
    const strategies = plan.normalizeStrategies([{ label: 'Fast' }, { label: 'Fast', brief: 'Again' }]);
    assert.deepEqual(strategies.map((s) => s.id), ['fast', 'fast-2']);
    assert.throws(() => plan.normalizeStrategies([{ label: 'Only one' }]), /between 2 and 4/);
    assert.throws(() => plan.normalizeStrategies(Array.from({ length: 5 }, (_, i) => ({ label: `S${i}` }))), /between 2 and 4/);
    const prompt = plan.futurePrompt('Add a discount', plan.DEFAULT_FUTURE_STRATEGIES[0], plan.DEFAULT_FUTURE_STRATEGIES, 'A');
    assert.match(prompt, /^Add a discount/);
    assert.match(prompt, /Alternative future A: Minimal change/);
    assert.match(prompt, /"Clean structure", "Defensive and tested"/);
    assert.match(prompt, /Do not commit/);
    assert.doesNotMatch(prompt, /run the project's tests/);
    assert.match(plan.futurePrompt('Add a discount', plan.DEFAULT_FUTURE_STRATEGIES[0], plan.DEFAULT_FUTURE_STRATEGIES, 'A', 'npm test'), /You may run the project's tests with exactly `npm test`/);
    assert.deepEqual(plan.validateTask('   '), { error: 'Describe the change the futures should implement.' });
});

test('test paths are recognised so test code is counted apart', () => {
    for (const file of ['test/a.js', 'src/__tests__/a.ts', 'a.test.ts', 'pkg/spec/x.rb', 'foo_spec.rb', 'tests/test_a.py']) {
        assert.equal(isTestPath(file), true, file);
    }
    for (const file of ['src/testing.ts', 'src/contest.js', 'latest.js']) {
        assert.equal(isTestPath(file), false, file);
    }
});

test('a session runs three futures in parallel worktrees, measures them, compares them and adopts one', async () => {
    const root = makeRepo();
    const storage = tempDir('codexr-futures-storage-');
    const calls = [];
    const controller = await FuturesController.start({ projectRoot: root, task: 'Add a discount to price()', host: 'vscode', testCommand: 'node -e "process.exit(0)"' }, ports(calls, {}, storage));
    const seen = [];
    controller.onChange((session) => seen.push(session.futures.map((f) => f.status).join(',')));
    const session = await controller.run();

    assert.equal(calls.length, 3);
    assert.equal(new Set(calls.map((run) => run.cwd)).size, 3, 'one worktree per future');
    for (const run of calls) {
        assert.ok(!run.cwd.startsWith(root), 'worktrees live outside the project');
        assert.match(run.prompt, /Add a discount/);
    }
    assert.ok(seen.some((line) => line.includes('running')));
    assert.equal(session.status, 'ready');
    for (const future of session.futures) {
        assert.equal(future.status, 'ready', `${future.id}: ${future.error}`);
        assert.ok(future.commit && future.commit !== session.baseCommit);
        assert.equal(future.agentSessionId, `session-${future.id}`);
        assert.equal(future.tests.passed, true);
        assert.match(future.branch, /^codexr\/agent\/future-/);
    }
    // The project itself was not touched.
    assert.equal(git(root, 'status', '--porcelain'), '');
    assert.equal(fs.readFileSync(path.join(root, 'src', 'price.js'), 'utf8'), 'function price(a) {\n  return a;\n}\n');

    const comparison = compareFutures(session);
    const byId = Object.fromEntries(comparison.rows.map((row) => [row.label, row]));
    assert.equal(byId['Minimal change'].complexityDelta, 1);
    assert.equal(byId['Minimal change'].filesChanged, 1);
    assert.equal(byId['Clean structure'].filesAdded, 1);
    assert.equal(byId['Defensive and tested'].testFilesChanged, 1);
    assert.equal(byId['Defensive and tested'].complexityDelta, 3);
    assert.equal(byId['Defensive and tested'].testComplexityDelta, 2);
    const winner = (criterion) => comparison.criteria.find((entry) => entry.criterion === criterion).winners;
    assert.deepEqual(winner('complexity'), ['A']);
    assert.deepEqual(winner('spread'), ['A']);
    assert.deepEqual(winner('tests'), [], 'a criterion every future ties on names no winner');
    assert.equal(comparison.suggestion.futureId, 'A');
    assert.match(comparison.suggestion.reason, /least complexity added/);
    assert.equal(comparison.tradeoffs.length, 3);
    const markdown = futuresMarkdown(session, comparison);
    assert.match(markdown, /\| A · Minimal change \| ready \| \+1 \|/);

    // Stored where every host and the analysis server look.
    const dir = await store.resolveFuturesDir(root);
    assert.equal(dir, path.join(root, '.git', 'codexr', 'futures'));
    const stored = await store.latestFuturesSession(dir);
    assert.equal(stored.id, session.id);
    assert.equal(stored.futures.length, 3);

    const merge = await controller.adopt('B');
    assert.equal(merge.into, 'main');
    assert.equal(controller.current.status, 'adopted');
    assert.equal(controller.current.adoptedFutureId, 'B');
    assert.deepEqual(controller.current.futures.map((f) => f.status), ['discarded', 'adopted', 'discarded']);
    const after = compareFutures(controller.current);
    assert.deepEqual(after.criteria.find((entry) => entry.criterion === 'complexity').winners, ['A'], '#1063: the comparison that led to the choice stays readable');
    assert.equal(after.tradeoffs.length, 3);
    assert.ok(after.suggestion);
    assert.ok(fs.existsSync(path.join(root, 'src', 'discount.js')), 'future B merged into main');
    assert.match(git(root, 'log', '-1', '--format=%s'), /^Adopt alternative future B \(Clean structure\)/);
    assert.deepEqual(await listWorktrees(root), [], 'every worktree removed');
    assert.equal(git(root, 'branch', '--list', 'codexr/agent/*'), '', 'every future branch deleted');
    for (const run of calls) {
        assert.equal(fs.existsSync(run.cwd), false);
    }
    assert.equal((await store.loadFuturesSession(dir, session.id)).status, 'adopted');
    await assert.rejects(controller.adopt('A'), /already closed/);
});

test('a failing or empty future does not stop the others; failed tests keep a future out of the suggestion', async () => {
    const root = makeRepo();
    const storage = tempDir('codexr-futures-storage-');
    const calls = [];
    const failingTests = async (cwd, command) => ({ command, passed: !fs.existsSync(path.join(cwd, 'src', 'discount.js')), exitCode: 0, durationMs: 1, outputTail: '' });
    const controller = await FuturesController.start(
        { projectRoot: root, task: 'Add a discount', host: 'ide', testCommand: 'npm test', strategies: [{ label: 'Minimal change', id: 'minimal' }, { id: 'clean', label: 'Clean' }, { id: 'defensive', label: 'Def' }, { id: 'nothing', label: 'Nothing' }] },
        ports(calls, { defensive: 'fail', nothing: 'nothing' }, storage, { tests: failingTests }),
    );
    const session = await controller.run();
    const status = Object.fromEntries(session.futures.map((f) => [f.strategy.id, f]));
    assert.equal(status.minimal.status, 'ready');
    assert.equal(status.clean.status, 'ready');
    assert.equal(status.clean.tests.passed, false);
    assert.equal(status.defensive.status, 'failed');
    assert.equal(status.defensive.error, 'usage limit reached');
    assert.equal(status.nothing.status, 'failed');
    assert.match(status.nothing.error, /without changing any file/);
    const comparison = compareFutures(session);
    assert.equal(comparison.suggestion.futureId, 'A');
    assert.deepEqual(comparison.criteria.find((c) => c.criterion === 'tests').winners, ['A']);
    await assert.rejects(controller.adopt('C'), /no result to adopt/);
    await controller.discard();
    assert.equal(controller.current.status, 'discarded');
    assert.deepEqual(await listWorktrees(root), []);
    assert.equal(git(root, 'log', '--oneline').split('\n').length, 1, 'nothing merged');
});

test('a refused adopt (local edits or a conflict on the base branch) changes nothing, and the session can still adopt later', async () => {
    const root = makeRepo();
    const storage = tempDir('codexr-futures-storage-');
    const calls = [];
    const controller = await FuturesController.start({ projectRoot: root, task: 'Add a discount', host: 'vscode' }, ports(calls, {}, storage));
    await controller.run();
    const worktreesBefore = (await listWorktrees(root)).length;
    assert.equal(worktreesBefore, 3);
    const intact = async () => {
        assert.equal(controller.current.status, 'ready');
        assert.ok(controller.current.futures.every((f) => f.status === 'ready'));
        assert.equal((await listWorktrees(root)).length, worktreesBefore, 'no worktree removed');
        assert.equal(git(root, 'branch', '--list', 'codexr/agent/*').split('\n').length, 3, 'no branch deleted');
    };

    // Overlapping uncommitted edits in the project.
    fs.writeFileSync(path.join(root, 'src', 'price.js'), 'function price(a) {\n  return a * 2;\n}\n');
    git(root, 'add', '-A');
    await assert.rejects(controller.adopt('A'), /staged changes/);
    await intact();
    assert.equal(fs.readFileSync(path.join(root, 'src', 'price.js'), 'utf8'), 'function price(a) {\n  return a * 2;\n}\n', 'the person\'s edit is kept');

    // The same edit committed on main while the futures ran: a predicted conflict.
    git(root, 'commit', '-q', '-m', 'meanwhile');
    const head = git(root, 'rev-parse', 'HEAD');
    await assert.rejects(controller.adopt('A'), /would conflict\. Nothing was changed/);
    await intact();
    assert.equal(git(root, 'rev-parse', 'HEAD'), head, 'nothing merged');
    assert.equal(git(root, 'status', '--porcelain'), '', 'no half-done merge left behind');

    // The person undoes it; adopting now works.
    git(root, 'reset', '-q', '--hard', 'HEAD~1');
    await controller.adopt('A');
    assert.equal(controller.current.status, 'adopted');
    assert.deepEqual(await listWorktrees(root), []);
});

test('cancel stops running agents; a stored running session reopens with its active futures failed', async () => {
    const root = makeRepo();
    const storage = tempDir('codexr-futures-storage-');
    const calls = [];
    const controller = await FuturesController.start({ projectRoot: root, task: 'Add a discount', host: 'vscode' }, ports(calls, { clean: 'wait', defensive: 'wait' }, storage));
    const done = controller.run();
    while (calls.length < 3) {
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    controller.cancel();
    const session = await done;
    const byStrategy = Object.fromEntries(session.futures.map((f) => [f.strategy.id, f.status]));
    assert.equal(byStrategy.clean, 'cancelled');
    assert.equal(byStrategy.defensive, 'cancelled');
    // The minimal future may have finished before the cancel, or been stopped while measuring.
    assert.ok(['ready', 'cancelled'].includes(byStrategy.minimal), byStrategy.minimal);
    await controller.discard();
    assert.deepEqual(await listWorktrees(root), []);

    const running = plan.createFuturesSession({ task: 'x', host: 'ide', repoRoot: root, projectRoot: root, baseCommit: 'a'.repeat(40), baseBranch: 'main', baseDirty: false });
    const reopened = FuturesController.open(running, storage, ports([], {}, storage));
    assert.ok(reopened.current.futures.every((f) => f.status === 'failed' && /Interrupted/.test(f.error)));
    assert.equal(reopened.current.status, 'ready');
});

test('a folder outside git cannot start futures', async () => {
    const folder = tempDir('codexr-futures-nogit-');
    await assert.rejects(FuturesController.start({ projectRoot: folder, task: 'x', host: 'vscode' }, ports([], {}, tempDir('s-'))), /not inside a git repository/);
});

test('the store keeps the newest sessions and skips unreadable files', async () => {
    const dir = tempDir('codexr-futures-store-');
    const base = { task: 'x', host: 'vscode', repoRoot: dir, projectRoot: dir, baseCommit: 'a'.repeat(40), baseBranch: null, baseDirty: false };
    for (let index = 0; index < 4; index += 1) {
        const session = plan.createFuturesSession({ ...base, now: 1_765_000_000_000 + index });
        await store.saveFuturesSession(dir, { ...session, status: index < 3 ? 'discarded' : 'ready' });
    }
    fs.writeFileSync(path.join(dir, 'fbroken000000aaaaaa.json'), '{');
    const listed = await store.listFuturesSessions(dir);
    assert.equal(listed.length, 4);
    assert.ok(listed[0].createdAt > listed[1].createdAt);
    assert.equal(await store.pruneFuturesSessions(dir, 2), 2);
    assert.equal((await store.listFuturesSessions(dir)).length, 2);
    await assert.rejects(store.saveFuturesSession(dir, { ...listed[0], id: '../evil' }), /not a futures session id/);
});

test('the Claude Code stream is read for progress, the session id and the result', () => {
    assert.deepEqual(parseStreamLine('{"type":"system","subtype":"init","session_id":"s1"}'), { sessionId: 's1' });
    assert.deepEqual(parseStreamLine(JSON.stringify({ type: 'assistant', session_id: 's1', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/w/src/price.js' } }] } })), { activity: 'Editing price.js', sessionId: 's1' });
    assert.deepEqual(parseStreamLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Done', total_cost_usd: 0.5, session_id: 's1' })), { result: { ok: true, text: 'Done', costUsd: 0.5, sessionId: 's1' } });
    assert.equal(parseStreamLine('not json'), null);
    assert.equal(describeToolUse('Bash', { command: 'npm test' }), 'Running npm test');
    assert.deepEqual(claudeFutureArgs('u1').slice(-4), ['--session-id', 'u1', '--permission-mode', 'acceptEdits']);
    // The person's test command, and only it, without asking (headless agents cannot answer a prompt).
    assert.deepEqual(claudeFutureArgs('u1', 'sonnet', 'node --test').slice(-4), ['--allowedTools', 'Bash(node --test)', '--model', 'sonnet']);
    assert.equal(testCommandRule('npm test\nrm -rf /'), null);
    assert.equal(testCommandRule('npm run test (all)'), null);
    assert.equal(testCommandRule('  '), null);
});

function fakeSpawn(lines, record, { code = 0, stderr = '' } = {}) {
    return (command, args, options) => {
        record.push({ command, args, options });
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.stdin = new PassThrough();
        let input = '';
        child.stdin.on('data', (chunk) => { input += chunk; });
        child.stdin.on('finish', () => {
            record[record.length - 1].input = input;
            setImmediate(() => {
                for (const line of lines) {
                    child.stdout.write(`${line}\n`);
                }
                if (stderr) { child.stderr.write(stderr); }
                child.emit('close', code);
            });
        });
        child.kill = () => child.emit('close', null);
        return child;
    };
}

test('the headless Claude Code agent sends the prompt on stdin in the worktree and reports the result', async () => {
    const record = [];
    const lines = [
        JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fixed' }),
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'a.js' } }] } }),
        JSON.stringify({ type: 'result', subtype: 'success', result: 'Changed a.js', total_cost_usd: 0.03, session_id: 'fixed' }),
    ];
    const agent = claudeCodeFutureAgent({ launch: { command: 'claude' }, spawnImpl: fakeSpawn(lines, record), newSessionId: () => 'fixed', env: { PATH: '/bin', NODE_OPTIONS: '--x' } });
    const reports = [];
    const result = await agent({ prompt: 'Do it', cwd: '/tmp/w', signal: new AbortController().signal, report: (change) => reports.push(change), future: { id: 'A' } });
    assert.deepEqual(result, { ok: true, summary: 'Changed a.js', error: null, costUsd: 0.03, agentSessionId: 'fixed' });
    assert.equal(record[0].input, 'Do it');
    assert.equal(record[0].options.cwd, '/tmp/w');
    assert.equal(record[0].options.env.NODE_OPTIONS, undefined);
    assert.ok(record[0].args.includes('--session-id'));
    assert.ok(reports.some((r) => r.activity === 'Writing a.js'));

    const failed = await claudeCodeFutureAgent({ launch: { command: 'claude' }, spawnImpl: fakeSpawn([], [], { code: 1, stderr: 'Invalid API key\n' }) })({ prompt: 'x', cwd: '/', signal: new AbortController().signal, report() {}, future: { id: 'A' } });
    assert.equal(failed.ok, false);
    assert.equal(failed.error, 'Invalid API key');
});

test('AI-3: a letter that falls across two reads of a future\'s stream is not broken', async () => {
    const line = Buffer.from(`${JSON.stringify({ type: 'result', subtype: 'success', result: 'Añadido' })}\n`);
    const at = line.indexOf(Buffer.from('ñ')) + 1;
    const spawnImpl = () => {
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill() {} });
        child.stdin.resume().on('finish', () => {
            child.stdout.write(line.subarray(0, at));
            child.stdout.write(line.subarray(at));
            setImmediate(() => child.emit('close', 0));
        });
        return child;
    };
    const result = await claudeCodeFutureAgent({ launch: { command: 'claude' }, spawnImpl })({ prompt: 'x', cwd: '/', signal: new AbortController().signal, report() {}, future: { id: 'A' } });
    assert.equal(result.summary, 'Añadido');
});

test('AI-2: on Windows the future\'s claude.cmd starts from a folder with a space, its permission rule in one piece', async () => {
    const record = [];
    const lines = [JSON.stringify({ type: 'result', subtype: 'success', result: 'Done' })];
    const agent = claudeCodeFutureAgent({ launch: { command: 'C:\\Users\\Ana Gil\\npm\\claude.cmd', shell: true }, spawnImpl: fakeSpawn(lines, record), newSessionId: () => 'fixed' });
    const result = await agent({ prompt: 'Do it', cwd: '/tmp/w', signal: new AbortController().signal, report() {}, future: { id: 'A' }, testCommand: 'npm test' });
    assert.equal(result.ok, true);
    assert.ok(!record[0].options.shell);
    assert.equal(record[0].options.windowsVerbatimArguments, true);
    const line = record[0].args[3].slice(1, -1).replace(/\^(.)/g, '$1');
    assert.ok(line.startsWith('C:\\Users\\Ana Gil\\npm\\claude.cmd "-p" '), line);
    assert.ok(line.endsWith('"--allowedTools" "Bash(npm test)"'), line);
});

test('the panel page: a nonce-only CSP, and only well-formed actions reach the host', () => {
    const { futuresPageHtml, parseFuturesAction } = require('../../out/core/futures/futuresPage.js');
    const html = futuresPageHtml({ nonce: 'abc"><script>' });
    assert.match(html, /default-src 'none'; style-src 'nonce-abcscript'; script-src 'nonce-abcscript'/);
    assert.doesNotMatch(html, /<script>[^<]*<\/script>\s*<\/head>/);
    assert.deepEqual(parseFuturesAction({ type: 'adopt', futureId: 'B' }), { type: 'adopt', futureId: 'B' });
    assert.equal(parseFuturesAction({ type: 'adopt', futureId: '../x' }), null);
    assert.equal(parseFuturesAction({ type: 'start', task: 'x', strategies: [{ label: 'a' }] }), null);
    assert.deepEqual(parseFuturesAction({ type: 'start', task: 'x', strategies: [{ label: 'a' }, { label: 'b', brief: 'c' }], testCommand: 'npm test' }).strategies, [{ label: 'a', brief: '' }, { label: 'b', brief: 'c' }]);
    assert.deepEqual(parseFuturesAction({ type: 'discard' }), { type: 'discard' });
    assert.equal(parseFuturesAction({ type: 'rm -rf' }), null);
    assert.equal(parseFuturesAction(null), null);
});
