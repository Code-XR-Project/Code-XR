'use strict';

/**
 * Agent Flow core with the sessions people really have (holiday audit of
 * December 2026, docs/audit/2026-12-holidays/agent-flow.md): projects over the
 * file budget, calls that never ran, long shell lines, interrupted turns.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'agent-flow', ...parts));

const { buildAgentFlowDataset } = out('agentFlowBuilder.js');

const ROOT = '/work/demo';
const session = (extra = {}) => ({ id: 's', source: 'fixture', agent: 'Test', label: 'Test', startedAt: 0, updatedAt: 0, live: false, ...extra });
const metric = (file, loc = 10) => ({ path: file, loc, functions: 1, complexity: 1, language: 'TypeScript' });
const build = (events, base, layout) => buildAgentFlowDataset({ session: session(), root: ROOT, events, baseMetrics: base, layout });
const step = (id, at, kind, file, extra = {}) => ({ type: 'step', id: String(id), at, kind, status: 'done', locations: file ? [{ path: file }] : [], ...extra });

// ---- the city stays put ------------------------------------------------------

/** Path -> its index and place, for every file of the first dataset. */
function moved(before, after) {
    const place = (file) => [file.index, file.x, file.z, file.w, file.d].join(' ');
    const now = new Map(after.files.map((file) => [file.path, place(file)]));
    return before.files.filter((file) => now.get(file.path) !== place(file)).map((file) => file.path);
}

test('a project over the file budget keeps its city while the session goes on', () => {
    const base = Array.from({ length: 2000 }, (_, i) => metric(`src/d${i % 40}/f${i}.ts`, 2000 - i));
    const events = [step(1, 1, 'read', 'src/d0/f0.ts')];
    const first = build(events, base);
    // A small file the first city had no room for: it goes beside it.
    events.push(step(2, 2, 'write', 'src/d39/f1999.ts'));
    const second = build(events, base, first.layout);
    assert.deepEqual(moved(first.dataset, second.dataset), []);
    assert.ok(second.dataset.files.some((file) => file.path === 'src/d39/f1999.ts'), 'the touched file is drawn');
});

test('files that arrive beside the city do not move those already there', () => {
    const base = [metric('src/a.ts'), metric('src/b.ts')];
    const events = [];
    let previous = null;
    let layout;
    for (let i = 0; i < 24; i += 1) {
        // Each one is older than the last: a sub-agent's file read late.
        events.push(step(i, 100 - i, 'read', `notes/n${i}.md`));
        const result = build(events, base, layout);
        if (previous) { assert.deepEqual(moved(previous, result.dataset), [], `arrival ${i}`); }
        previous = result.dataset;
        layout = result.layout;
    }
});

// ---- shell lines as a shell reads them ----------------------------------------

const { classifyShellCommand, isTestCommand } = out('shellCommandClassifier.js');
/** What a line did to files, without the lists that are empty. */
const did = (line) => classifyShellCommand(line);
const RUN = { kind: 'execute', paths: [] };

test('text inside quotes, here-documents and substitutions is not a command', () => {
    assert.deepEqual(did('git commit -m "remove; rm src/a.ts"'), RUN);
    assert.deepEqual(did('git commit -m "a -> b.ts > c.ts"'), RUN);
    assert.deepEqual(did('echo "say \\"hi\\"; rm src/a.ts"'), RUN);
    assert.deepEqual(did(`git commit -m "$(cat <<'EOF'\nfix(x): don't lose it\n\nrm src/a.ts; mv a.ts b.ts > c.ts\nEOF\n)"`), RUN);
    assert.deepEqual(did(`python3 - <<'PY'\nimport os\nrm = "src/a.ts"\nos.remove(rm); print(1 > 2)\nPY`), RUN);
    assert.deepEqual(did(`cat > src/new.ts <<EOF\nrm src/a.ts\nEOF\nrm src/b.ts`), { kind: 'write', paths: ['src/new.ts', 'src/b.ts'], deleted: ['src/b.ts'] });
    assert.deepEqual(did('npm run build # rm src/a.ts'), RUN);
    assert.deepEqual(did('node -e "if (a > b.c) { x() }"'), RUN);
});

test('a line break, `&` and a subshell separate commands', () => {
    assert.deepEqual(did('cd app\nrm src/a.ts'), { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] });
    assert.deepEqual(did('npm run dev & rm src/a.ts'), { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] });
    assert.deepEqual(did('(cd app && rm src/a.ts)'), { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] });
    assert.deepEqual(did('rm src/a.ts \\\n  src/b.ts'), { kind: 'write', paths: ['src/a.ts', 'src/b.ts'], deleted: ['src/a.ts', 'src/b.ts'] });
    assert.deepEqual(did('cat src/a.ts\nnpm test'), { kind: 'read', paths: ['src/a.ts'] });
});

test('redirections are not files the command works on', () => {
    assert.deepEqual(did('cat src/a.ts 2>/dev/null'), { kind: 'read', paths: ['src/a.ts'] });
    assert.deepEqual(did('cat src/a.ts 2> err.log'), { kind: 'read', paths: ['src/a.ts'] });
    assert.deepEqual(did('rm src/a.ts 2>/dev/null || true'), { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] });
    assert.deepEqual(did('grep -rn x src/ 2>&1 | head'), { kind: 'search', paths: ['src/'] });
    assert.deepEqual(did('npm test > out/test.log 2>&1'), { kind: 'write', paths: ['out/test.log'] });
    assert.deepEqual(did('npm test >out/test.log'), { kind: 'write', paths: ['out/test.log'] });
    assert.deepEqual(did('npm run build >nul 2>nul'), RUN);
});

test('wrappers and prefixes do not hide the command', () => {
    const removed = { kind: 'write', paths: ['src/a.ts'], deleted: ['src/a.ts'] };
    for (const line of [
        `bash -lc "rm src/a.ts"`, `bash -c 'cd x && rm src/a.ts'`, 'sudo -u me rm src/a.ts', 'FORCE=1 rm src/a.ts', 'env A=1 rm src/a.ts',
        'time rm src/a.ts', 'timeout 60 rm src/a.ts', 'for f in 1 2; do rm src/a.ts; done', 'if true; then rm src/a.ts; fi',
        'powershell -NoProfile -Command "Remove-Item src/a.ts"', 'git -c core.x=1 rm src/a.ts', 'git -C src rm a.ts',
    ]) { assert.deepEqual(did(line), removed, line); }
    assert.deepEqual(did('bash scripts/run.sh -c x'), RUN);
    assert.equal(isTestCommand('CI=1 bash -c "cd x && npx jest"'), true);
});

test('the script of a sed or an awk and the tests of a find are not files', () => {
    assert.deepEqual(did(`sed -n '/a.b/,/c.d/p' src/a.ts`), { kind: 'read', paths: ['src/a.ts'] });
    assert.deepEqual(did(`awk '/a.b/ {print}' src/a.ts`), { kind: 'read', paths: ['src/a.ts'] });
    assert.deepEqual(did(`sed -i '$d' src/a.ts src/b.ts`), { kind: 'write', paths: ['src/a.ts', 'src/b.ts'] });
    assert.deepEqual(did(`sed -i -e 's/a.b/c.d/' src/a.ts`), { kind: 'write', paths: ['src/a.ts'] });
    assert.deepEqual(did(`find src/core -not -path './node_modules/x.y' -name "a.ts"`), { kind: 'search', paths: ['src/core'] });
    assert.deepEqual(did('Set-Content src/a.ts -Value "b.c"'), { kind: 'write', paths: ['src/a.ts'] });
});

test('Windows paths keep their backslashes', () => {
    assert.deepEqual(did('del src\\a.ts'), { kind: 'write', paths: ['src\\a.ts'], deleted: ['src\\a.ts'] });
    assert.deepEqual(did('rm "C:\\work\\demo\\src\\a.ts"').deleted, ['C:\\work\\demo\\src\\a.ts']);
    assert.deepEqual(did('cat my\\ file.ts'), { kind: 'read', paths: ['my file.ts'] });
});
