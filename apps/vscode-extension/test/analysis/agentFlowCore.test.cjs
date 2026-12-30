'use strict';

/**
 * Agent Flow core (docs/agent-flow/): the trace sources (Claude Code
 * transcripts, Codex rollouts, ACP chats), the shell classifier, the city
 * layout, the dataset builder and the service that follows a session and
 * writes the dataset the XR runtime draws.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'agent-flow', ...parts));
const { guestEntity } = out('agentFlowGuestView.js');

const { classifyShellCommand, searchHitsFromOutput, searchHitsFromText } = out('shellCommandClassifier.js');
const { parseApplyPatch } = out('applyPatch.js');
const { simpleCommands } = out('shellWords.js');
const { parseClaudeCodeTranscript, encodeClaudeProjectDir, claudeToolKind } = out('claudeCodeTranscript.js');
const { parseCodexRollout } = out('codexRollout.js');
const { AcpSessionEventMapper } = out('acpSessionEvents.js');
const { layoutCity } = out('agentFlowLayout.js');
const { buildAgentFlowDataset, relativeToRoot } = out('agentFlowBuilder.js');
const { guestDataset } = out('agentFlowGuestView.js');
const { AgentFlowService, readAnalysisMetrics, readDependencyEdges, openAgentFlowInScenes, replayAgentFlowInScenes, registerAgentFlowController } = out('agentFlowService.js');
const { PushAgentTraceSource, registerLiveAgentTraceSource, listAgentTraceSources, discoverClaudeCodeSessions, discoverCodexSessions, coveredByLive, hideAgentTraceSessions, onLiveAgentTraceSourcesChanged } = out('agentTraceSources.js');
// Loaded with the file, as every other module here: the suites share one process, and a later load may be another copy.
const { analysisRefreshCoordinator } = require(path.join(projectRoot, 'out', 'core', 'analysis', 'refresh', 'analysisRefreshCoordinator.js'));
const { wireAgentFlow } = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'agentFlowHostWiring.js'));
const { sampleEvents, sampleBaseMetrics, EXT_ROOT, T0 } = require('../manual/agent-flow/sampleSession.cjs');

const ROOT = '/work/demo';
const session = (extra = {}) => ({ id: 's', source: 'fixture', agent: 'Test', label: 'Test', startedAt: 0, updatedAt: 0, live: false, ...extra });

function tmpDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ---- shell classification ---------------------------------------------------

test('shell commands are read as the step they really are', () => {
    assert.deepEqual(classifyShellCommand('cat src/a.ts'), { kind: 'read', paths: ['src/a.ts'] });
    assert.deepEqual(classifyShellCommand("sed -n '1,80p' src/b.ts"), { kind: 'read', paths: ['src/b.ts'] });
    assert.deepEqual(classifyShellCommand("sed -i 's/a/b/' src/b.ts"), { kind: 'write', paths: ['src/b.ts'] }, 'an in-place sed edits, it is not a read');
    assert.deepEqual(classifyShellCommand('rg -n "fanIn" src'), { kind: 'search', paths: [] });
    assert.deepEqual(classifyShellCommand('cd apps/x && cat README.md | head -20'), { kind: 'read', paths: ['apps/x/README.md'] });
    assert.equal(classifyShellCommand('npm test').kind, 'execute');
    assert.equal(classifyShellCommand('git grep foo').kind, 'search');
    assert.deepEqual(simpleCommands(`echo "a b" 'c'`)[0].words, ['echo', 'a b', 'c']);
});

test('the files of a shell line are those of the folder each command runs in', () => {
    const cases = [
        ['cd apps/x && rm src/a.ts', ['apps/x/src/a.ts']],
        ['cd /tmp/s; cat > p1.cjs <<EOF\nx\nEOF', ['/tmp/s/p1.cjs']],
        ['cd apps/x && npm run build > log.txt', ['apps/x/log.txt']],
        ['cd apps/x && cd .. && touch b.ts', ['apps/x/../b.ts']],
        ['(cd apps/x && touch a.ts); touch b.ts', ['apps/x/a.ts', 'b.ts']],
        ['cd server && npm start > out.log & touch b.ts', ['server/out.log', 'b.ts']],
        ['pushd apps/x && touch a.ts; popd; touch b.ts', ['apps/x/a.ts', 'b.ts']],
        ['cd apps/x && touch a.ts && cd - && touch b.ts', ['apps/x/a.ts', 'b.ts']],
        ['bash -lc "cd apps/x && rm a.ts" && rm b.ts', ['apps/x/a.ts', 'b.ts']],
        ['cd apps/x && git -C lib rm a.ts', ['apps/x/lib/a.ts']],
        ['cd "$(git rev-parse --show-toplevel)/apps" && touch a.ts', ['apps/a.ts']],
        ['cd "$CLAUDE_PROJECT_DIR" && touch a.ts', ['a.ts']],
        ['cd app && npm run build > nul; touch b.ts', ['app/b.ts']],
        ['cd $S && touch a.ts /work/b.ts', ['/work/b.ts'], 'nobody knows the folder: only the absolute path is sure'],
        ['Set-Location -Path C:\\w\\x; Set-Content a.ts "x"', ['C:\\w\\x/a.ts']],
        ['cd /d C:\\w && del a.ts', ['C:\\w/a.ts']],
        ['touch src/{a,b}.ts "{c,d}.ts"', ['src/a.ts', 'src/b.ts', '{c,d}.ts']],
    ];
    for (const [line, paths, why] of cases) { assert.deepEqual(classifyShellCommand(line).paths, paths, why ?? line); }
    assert.deepEqual(classifyShellCommand('cd $S && cat a.ts'), { kind: 'read', paths: [] });
    assert.deepEqual(searchHitsFromOutput('cd $S && grep -rn x .', './a.ts:1:x'), []);
    assert.deepEqual(out('shellCommandEffects.js').treeOpsOf('cd apps && mkdir -p x/{a,b}'), [{ op: 'folder', path: 'apps/x/a' }, { op: 'folder', path: 'apps/x/b' }]);
});

test('the commands of a line count in their order', () => {
    const { kind, ...renamed } = classifyShellCommand('mv Foo.ts tmp.ts && mv tmp.ts foo.ts');
    assert.deepEqual([kind, renamed], ['write', { paths: ['Foo.ts', 'foo.ts'], created: ['foo.ts'], deleted: ['Foo.ts'] }]);
    assert.deepEqual(classifyShellCommand('touch x.ts && rm x.ts'), { kind: 'execute', paths: [] });
    assert.deepEqual(classifyShellCommand('rm a.ts && git checkout a.ts'), { kind: 'execute', paths: [] });
    assert.deepEqual(classifyShellCommand('rm a.ts b.ts; git restore -- a.ts').deleted, ['b.ts']);
    assert.deepEqual(classifyShellCommand('git rm old/a.ts && git checkout HEAD -- old'), { kind: 'execute', paths: [] });
    assert.deepEqual(classifyShellCommand('rm a.ts && cat > a.ts <<E\nx\nE'), { kind: 'write', paths: ['a.ts'] });
    // An earlier line may have made it: the removal counts.
    assert.deepEqual(classifyShellCommand("cat > t.cjs <<'E'\nx\nE\nnode t.cjs; rm t.cjs").deleted, ['t.cjs']);
    assert.deepEqual(classifyShellCommand('echo x >> a.ts; git mv a.ts b.ts'), { kind: 'write', paths: ['a.ts', 'b.ts'], created: ['b.ts'], deleted: ['a.ts'] });
    assert.deepEqual(classifyShellCommand('git checkout feature/x.y'), { kind: 'execute', paths: [] });
});

test('a line that names one file in several ways talks of one file (#1372)', () => {
    const nothing = (line) => { const { created, deleted, kind } = classifyShellCommand(line); assert.deepEqual([created, deleted, kind === 'write'], [undefined, undefined, false], line); };
    nothing('cd apps/x && touch t.ts && node t.ts; cd ../.. && rm apps/x/t.ts');
    nothing('touch ./x.ts && rm x.ts');
    nothing('mkdir -p tmp && touch tmp/a.ts && node tmp/a.ts; rm -rf tmp');
    nothing('rm src/a.ts && git checkout -- .');
    nothing('rm src/a.ts src/b.ts; git restore src/');
    assert.deepEqual(classifyShellCommand('rm src/a.ts lib/b.ts; git checkout -- src').deleted, ['lib/b.ts']);
    for (const line of ['git restore --staged .', 'git checkout -b src', 'git add -A && git checkout .', 'cp -r ../tpl/src .']) {
        assert.deepEqual(classifyShellCommand(`rm src/a.ts && ${line}`).deleted, ['src/a.ts'], line);
    }
    assert.deepEqual(classifyShellCommand('rm srcs/a.ts; git checkout -- src').deleted, ['srcs/a.ts'], 'a name that only starts alike');
});

test('a file replaced by an edited copy of itself is not a new one (#1372)', () => {
    for (const line of ["sed 's/a/b/' a.ts > a.ts.tmp && mv a.ts.tmp a.ts", 'mv a.ts a.ts.bak; npm test; mv a.ts.bak a.ts', "jq '.v=1' a.ts > t.json && mv t.json a.ts", 'cp a.ts a.ts.bak; npm test; mv a.ts.bak a.ts']) {
        assert.equal(classifyShellCommand(line).created, undefined, line);
    }
    // To ask for it is not to need it.
    for (const line of ['[ -f b.ts ] || cp a.ts b.ts', 'cat b.ts 2>/dev/null || cp a.ts b.ts', 'rm -f b.ts && cp a.ts b.ts', 'if (!(Test-Path b.ts)) { New-Item b.ts }', 'git log --oneline -- b.ts; git mv a.ts b.ts']) {
        assert.deepEqual(classifyShellCommand(line).created, ['b.ts'], line);
    }
    assert.deepEqual(classifyShellCommand('ls src/x; touch src/x/b.ts').created, ['src/x/b.ts']);
});

test('silencing a command does not change what it made, and PowerShell blocks close with a brace (#1372)', () => {
    for (const line of ['git mv src/a.ts src/n.ts > /dev/null', 'touch src/n.ts > /dev/null 2>&1', 'cp -v a.ts src/n.ts > cp.log', 'New-Item -ItemType File -Path src/n.ts -Force > $null', 'ls src/n.ts > /dev/null 2>&1 || touch src/n.ts', 'New-Item -Path src -Name n.ts -ItemType File']) {
        assert.deepEqual(classifyShellCommand(line).created, ['src/n.ts'], line);
    }
    const both = (line) => assert.deepEqual(classifyShellCommand(line).paths, ['a.ts', 'b.ts'], line);
    both('$p = "a.ts"; if (Test-Path $p) { Set-Content $p "x" }; $p = "b.ts"; if (Test-Path $p) { Set-Content $p "x" }');
    both('foreach ($x in 1..3) { echo $x }\n$p = "a.ts"\nSet-Content $p x\n$p = "b.ts"\nSet-Content $p x');
    assert.deepEqual(classifyShellCommand('if ($x) { $p = "a.ts" } else { $p = "b.ts" }\nSet-Content $p x').paths, [], 'which of the two is not known');
    assert.equal(classifyShellCommand('git rm a.ts && git checkout HEAD .').deleted, undefined);
    assert.deepEqual(classifyShellCommand('Out-File -InputObject "x" a.ts').paths, ['a.ts']);
    assert.deepEqual(classifyShellCommand('copy src\\a.ts lib\\ && del src\\b.ts').created, ['lib/a.ts']);
});

test('PowerShell writes to its file, not to its text, and a folder may end in a backslash (#1372)', () => {
    const paths = (line) => classifyShellCommand(line).paths;
    assert.deepEqual(paths(`Set-Content $p "import x from './y.ts'"`), []);
    assert.deepEqual(paths('Out-File -Width 500 out/p.txt'), ['out/p.txt']);
    assert.deepEqual(paths(`Set-Content -Value 'x.y' -Path a.ts`), ['a.ts']);
    assert.deepEqual(classifyShellCommand('Move-Item src\\a.ts lib\\ -Force').created, ['lib/a.ts']);
});

test('a line of thousands of commands is read at once, and an odd one never throws (#1372)', () => {
    const many = (text, times) => { const started = Date.now(); const result = classifyShellCommand(text.repeat(times)); return [Date.now() - started, result]; };
    for (const [text, times] of [['rm a.ts; touch b.ts; ', 5000], ['cd x && touch a.ts & ', 5000], ['cd x; ', 5000], ['(cd x; rm a.ts); ', 5000], ['(', 50000], ['R=/a/$R; rm $R/a.ts; ', 3000]]) {
        const [took] = many(text, times);
        assert.ok(took < 2000, `${text} took ${took} ms`);
    }
    const distinct = Array.from({ length: 5000 }, (_, i) => `touch src/a${i}.ts && rm src/b${i}.ts`).join('; ');
    const [took, { created, deleted }] = many(distinct, 1);
    assert.deepEqual([created.length, deleted.length, took < 2000], [5000, 5000, true], `${took} ms`);
    assert.deepEqual(classifyShellCommand(`R=/a/b; ${'R=$R$R; '.repeat(60)}rm a.ts $R/c.ts`).deleted, ['a.ts']);
    assert.ok(many(`echo {${'a,'.repeat(20000)}`, 1)[0] < 1000, 'a brace that never closes');
});

test('what a line leaves in the temporary folder does not hide what it did in the project (#1372)', () => {
    const line = 'S=/tmp/s; cat src/a.ts src/b.ts > $S/all.txt; wc -l $S/all.txt';
    assert.deepEqual(classifyShellCommand(line, '/work/app'), { kind: 'read', paths: ['src/a.ts', 'src/b.ts'] });
    assert.deepEqual(classifyShellCommand('rm src/a.ts > /tmp/log.txt', '/work/app').paths, ['src/a.ts']);
    assert.deepEqual(classifyShellCommand('echo x > /tmp/app/a.ts', '/tmp/app').paths, ['/tmp/app/a.ts'], 'a project of the temporary folder');
});

test('PowerShell lists and the `&` of cmd (#1372)', () => {
    assert.deepEqual(classifyShellCommand('Remove-Item src\\a.ts, src\\b.ts').deleted, ['src\\a.ts', 'src\\b.ts']);
    assert.deepEqual(classifyShellCommand('Set-Content a.ts -Value "x,y.z"').paths, ['a.ts']);
    assert.deepEqual(classifyShellCommand('$v = "1.2.3"; Set-Content version.txt $v').paths, ['version.txt']);
    assert.deepEqual(classifyShellCommand('cmd /c "cd /d apps\\x & del a.ts"').deleted, ['apps\\x/a.ts']);
});

test('a folder reached by a variable, by ~ or in a loop is known (#1370)', () => {
    const removes = (line, ...paths) => assert.deepEqual(classifyShellCommand(line).deleted ?? [], paths, line);
    removes('R=/work/app; cd $R && rm src/a.ts', '/work/app/src/a.ts');
    removes('ROOT=$(pwd); cd apps/x && npm test; cd "$ROOT" && rm src/a.ts', 'src/a.ts');
    removes('cd apps/x; HERE=$PWD; cd /tmp; rm ${HERE}/a.ts', 'apps/x/a.ts');
    removes('$root = "C:\\work"; Set-Location $root; Remove-Item a.ts', 'C:\\work/a.ts');
    removes('cd $HOME/app && rm a.ts', '~/app/a.ts');
    removes('cd %USERPROFILE%\\app && del a.ts', '~\\app/a.ts');
    removes('for d in x y; do cd $d && npm test && cd ..; done; rm src/a.ts', 'src/a.ts');
    removes('D=src; rm $D/{a,b}.ts', 'src/a.ts', 'src/b.ts');
    removes('if [ -d src ]; then D=src; else D=lib; fi; rm $D/a.ts');
    removes('$f = "src/a.ts"; foreach ($f in $files) { Remove-Item $f }');
    removes('d=x; for d in y z; do rm $d/a.ts; done');
    removes('R=x; read R; rm $R/a.ts');
    removes('F=a.ts; rm $F; F=b.ts; rm $F', 'a.ts', 'b.ts');
    removes('D=a; [ -d b ] && D=b; rm $D/x.ts; D=c; rm $D/y.ts', 'c/y.ts');
    removes('D=a; (D=b; npm test); rm $D/x.ts');
    removes('D=src; rm ${D}/{a,b}.ts', 'src/a.ts', 'src/b.ts');
    removes('R=x node run.js; rm $R/a.ts');
    removes('cd $DIR && rm a.ts');
    removes('pushd apps; pushd x; popd; popd; rm a.ts', 'a.ts');
});

test('a shell search: the pattern is not a path, and its output names the hits (#323)', () => {
    // Adrián's IDE test: the pattern was taken for a file and the hits were never read.
    assert.deepEqual(classifyShellCommand('grep -rn "backend\\.utils\\.validation|from" backend'), { kind: 'search', paths: [] });
    assert.deepEqual(classifyShellCommand('grep -n "x\\.y" src/a.py'), { kind: 'search', paths: ['src/a.py'] });
    assert.deepEqual(classifyShellCommand('rg -e "a.b" -g "*.ts" src/b.ts'), { kind: 'search', paths: ['src/b.ts'] });
    const grepOut = ['backend/utils/validation.py:3:from x import y', 'backend/api/routes.py:12:import backend.utils.validation', 'backend/api/routes.py:40:validation()', ''].join('\n');
    assert.deepEqual(searchHitsFromOutput('grep -rn "backend\\.utils\\.validation" backend', grepOut), ['backend/utils/validation.py', 'backend/api/routes.py']);
    assert.deepEqual(searchHitsFromOutput('rg -n validation', './a.ts:1:x\r\n./b/c.ts:2:y'), ['a.ts', 'b/c.ts']);
    assert.deepEqual(searchHitsFromOutput('cd backend && grep -rln validation .', './api/routes.py\n./utils/v.py'), ['backend/api/routes.py', 'backend/utils/v.py']);
    assert.deepEqual(searchHitsFromOutput('grep -n "x" src/a.py', '12:x = 1\n40:x()'), ['src/a.py'], 'one file: grep prints no filename');
    assert.deepEqual(searchHitsFromOutput('git grep -n foo', 'src/a.ts:3:foo'), ['src/a.ts']);
    assert.deepEqual(searchHitsFromOutput('find . -name "*.py"', './a/b.py\n./c.py'), ['a/b.py', 'c.py']);
    assert.deepEqual(searchHitsFromOutput('grep -rn x C:\\repo', 'C:\\repo\\src\\a.ts:3:x'), ['C:\\repo\\src\\a.ts'], 'Windows paths keep their drive');
    assert.deepEqual(searchHitsFromOutput('grep -rc x src', 'src/a.ts:3'), [], 'a count names no hit');
    assert.deepEqual(searchHitsFromOutput('grep -rn x src | wc -l', '3'), [], 'piped into a count');
    assert.deepEqual(searchHitsFromOutput('grep -rn x src', ''), [], 'nothing matched');
    assert.deepEqual(searchHitsFromOutput('npm test', 'src/a.ts:3:x'), [], 'not a search');
});

test('a Bash grep in a Claude Code transcript and a shell rg in Codex carry their hits (#323)', () => {
    const claude = [
        claudeLine({ type: 'user', message: { role: 'user', content: 'Where is it used?' } }),
        claudeLine({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'grep -rn "backend\\.utils\\.validation" backend' } }] } }),
        claudeLine({ type: 'user', toolUseResult: { stdout: 'backend/api/routes.py:12:import backend.utils.validation\nbackend/jobs/run.py:4:from backend.utils.validation import x', stderr: '', interrupted: false }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', content: '...' }] } }),
    ].join('\n');
    const grepContent = [
        claudeLine({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'g1', name: 'Grep', input: { pattern: 'validation', output_mode: 'content', '-n': true } }] } }),
        claudeLine({ type: 'user', toolUseResult: { mode: 'content', numFiles: 0, filenames: [], content: `${ROOT}/backend/a.py:3:validation\n${ROOT}/backend/b.py:9:validation` }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'g1', content: '...' }] } }),
    ];
    const steps = parseClaudeCodeTranscript([claude, ...grepContent].join('\n')).events.filter((e) => e.type === 'step');
    assert.deepEqual(steps[3].locations, [{ path: `${ROOT}/backend/a.py` }, { path: `${ROOT}/backend/b.py` }], 'Grep in content mode: the lines name the files');
    assert.equal(steps[0].kind, 'search');
    assert.equal(steps[0].locations, undefined, 'the pattern is not taken for a file');
    assert.deepEqual(steps[1].locations, [{ path: 'backend/api/routes.py' }, { path: 'backend/jobs/run.py' }]);
    const line = (type, payload) => JSON.stringify({ timestamp: '2026-11-28T10:00:00Z', type, payload });
    const codex = [
        line('session_meta', { id: 'cx2', cwd: ROOT }),
        line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Find it' }] }),
        line('response_item', { type: 'function_call', name: 'shell', call_id: 'r1', arguments: JSON.stringify({ command: ['bash', '-lc', 'rg -n flag src'] }) }),
        line('response_item', { type: 'function_call_output', call_id: 'r1', output: JSON.stringify({ output: 'src/cli.ts:3:flag\nsrc/flag.ts:1:flag', metadata: { exit_code: 0 } }) }),
    ].join('\n');
    const done = parseCodexRollout(codex).events.filter((e) => e.type === 'step' && e.status === 'done');
    assert.deepEqual(done[0].locations, [{ path: 'src/cli.ts' }, { path: 'src/flag.ts' }]);
});

test('apply_patch headers name the edited, added and deleted files', () => {
    const patch = ['*** Begin Patch', '*** Update File: src/a.ts', '@@', '-old', '+new', '+more', '*** Add File: src/b.ts', '+x', '*** Delete File: src/c.ts', '*** End Patch'].join('\n');
    assert.deepEqual(parseApplyPatch(patch), { updated: ['src/a.ts'], added: ['src/b.ts'], deleted: ['src/c.ts'], moved: [], plus: 3, minus: 1 });
});

// ---- Claude Code ------------------------------------------------------------

function claudeLine(obj) {
    return JSON.stringify({ sessionId: 'abc', cwd: ROOT, timestamp: '2026-11-28T10:00:00.000Z', ...obj });
}

test('a Claude Code transcript becomes turns and steps, tool results completing their tool calls', () => {
    const text = [
        claudeLine({ type: 'user', message: { role: 'user', content: 'Fix the parser' } }),
        claudeLine({ type: 'assistant', timestamp: '2026-11-28T10:00:02.000Z', message: { role: 'assistant', content: [
            { type: 'text', text: 'Looking' },
            { type: 'tool_use', id: 't1', name: 'Grep', input: { pattern: 'parse', path: `${ROOT}/src` } },
        ] } }),
        claudeLine({ type: 'user', timestamp: '2026-11-28T10:00:03.000Z', toolUseResult: { filenames: [`${ROOT}/src/parser.ts`, `${ROOT}/src/lexer.ts`] }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }),
        claudeLine({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: `${ROOT}/src/parser.ts`, offset: 10 } }] } }),
        claudeLine({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: '...' }] } }),
        claudeLine({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: `${ROOT}/src/parser.ts`, old_string: 'a\nb', new_string: 'a\nb\nc' } }] } }),
        claudeLine({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't3', content: 'done' }] } }),
        claudeLine({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't4', name: 'Bash', input: { command: 'npm test' } }] } }),
        claudeLine({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't4', is_error: true, content: 'fail' }] } }),
        claudeLine({ type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }] } }),
        '{not json',
        claudeLine({ type: 'user', isMeta: true, message: { role: 'user', content: 'meta' } }),
        claudeLine({ type: 'user', message: { role: 'user', content: '<local-command-stdout>x</local-command-stdout>' } }),
    ].join('\n');
    const { events, sessionId, cwd } = parseClaudeCodeTranscript(text);
    assert.equal(sessionId, 'abc');
    assert.equal(cwd, ROOT);
    const types = events.map((e) => e.type === 'step' ? `${e.kind}:${e.status}` : e.type);
    assert.deepEqual(types, ['turn-start', 'search:running', 'search:done', 'read:running', 'read:done', 'write:running', 'write:done', 'execute:running', 'execute:failed', 'turn-end']);
    assert.equal(events[0].prompt, 'Fix the parser');
    assert.deepEqual(events[2].locations.map((l) => l.path), [`${ROOT}/src/parser.ts`, `${ROOT}/src/lexer.ts`], 'grep hits come from toolUseResult');
    assert.deepEqual(events[3].locations, [{ path: `${ROOT}/src/parser.ts`, line: 10 }]);
    assert.equal(events[5].added, 1, 'a and b are context: one line is new');
    assert.equal(events[5].removed, 0);
    assert.equal(events[7].command, 'npm test');
});

test('Claude Code tool names map onto the visual verbs, and project folders are encoded like Claude Code does', () => {
    assert.equal(claudeToolKind('MultiEdit'), 'write');
    assert.equal(claudeToolKind('Glob'), 'search');
    assert.equal(claudeToolKind('WebFetch'), 'fetch');
    assert.equal(claudeToolKind('mcp__code-xr__get_metrics'), 'mcp', 'an MCP tool calls its server (a planet, #601)');
    assert.equal(claudeToolKind('Task'), 'delegate');
    assert.equal(claudeToolKind('Agent'), 'delegate');
    assert.equal(encodeClaudeProjectDir('/home/a/Code-XR'), '-home-a-Code-XR');
    assert.equal(encodeClaudeProjectDir('C:\\Users\\A\\x.y'), 'C--Users-A-x-y');
});

// ---- Codex ------------------------------------------------------------------

test('a Codex rollout becomes turns and steps: shell reads/searches classified, apply_patch as writes', () => {
    const line = (type, payload, ts = '2026-11-28T10:00:00Z') => JSON.stringify({ timestamp: ts, type, payload });
    const text = [
        line('session_meta', { id: 'cx1', cwd: ROOT }),
        line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>...' }] }),
        line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add a flag' }] }),
        line('response_item', { type: 'function_call', name: 'shell', call_id: 'c1', arguments: JSON.stringify({ command: ['bash', '-lc', 'rg -n flag src'] }) }),
        line('response_item', { type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ output: '', metadata: { exit_code: 0 } }) }),
        line('response_item', { type: 'function_call', name: 'shell', call_id: 'c2', arguments: JSON.stringify({ command: ['bash', '-lc', "sed -n '1,40p' src/cli.ts"] }) }),
        line('response_item', { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c3', input: '*** Begin Patch\n*** Update File: src/cli.ts\n+x\n*** Add File: src/flag.ts\n+y\n*** End Patch' }),
        line('response_item', { type: 'custom_tool_call_output', call_id: 'c3', output: 'Success' }),
        line('response_item', { type: 'function_call', name: 'shell', call_id: 'c4', arguments: JSON.stringify({ command: ['npm', 'test'] }) }),
        line('response_item', { type: 'function_call_output', call_id: 'c4', output: JSON.stringify({ output: 'x', metadata: { exit_code: 2 } }) }),
        line('event_msg', { type: 'task_complete' }),
    ].join('\n');
    const { events, sessionId, cwd } = parseCodexRollout(text);
    assert.equal(sessionId, 'cx1');
    assert.equal(cwd, ROOT);
    const types = events.map((e) => e.type === 'step' ? `${e.kind}:${e.status}` : e.type);
    assert.deepEqual(types, ['turn-start', 'search:running', 'search:done', 'read:running', 'write:running', 'write:done', 'execute:running', 'execute:failed', 'turn-end']);
    assert.equal(events[0].prompt, 'Add a flag');
    assert.deepEqual(events[3].locations, [{ path: 'src/cli.ts' }]);
    assert.deepEqual(events[4].created, ['src/flag.ts']);
    assert.equal(events[7].exitCode, 2);
});

// ---- ACP (the IDE's chats) --------------------------------------------------

test('ACP chat events map to trace events: kinds kept across updates, diffs as writes, terminals report exit codes', () => {
    const mapper = new AcpSessionEventMapper();
    const all = [];
    const push = (event, at) => all.push(...mapper.map(event, at));
    push({ type: 'user', text: 'Rename  the\nhelper' }, 1);
    push({ type: 'tool', id: 'a', title: 'Read helper.ts', toolKind: 'read', status: 'in_progress', locations: [{ path: `${ROOT}/helper.ts`, line: 3 }] }, 2);
    push({ type: 'tool', id: 'a', status: 'completed' }, 3);
    push({ type: 'tool', id: 'b', title: 'Edit', status: 'pending', content: [{ type: 'diff', path: `${ROOT}/helper.ts`, oldText: 'a', newText: 'a\nb' }, { type: 'diff', path: `${ROOT}/new.ts`, oldText: null, newText: 'x' }] }, 4);
    push({ type: 'tool', id: 'c', toolKind: 'execute', status: 'in_progress', rawInput: JSON.stringify({ command: 'npm test' }), content: [{ type: 'terminal', terminalId: 'term1' }] }, 5);
    push({ type: 'terminal-output', terminalId: 'term1', exitCode: 1 }, 6);
    push({ type: 'metric-delta', delta: { files: [{ path: 'helper.ts', changes: [{ metric: 'codeLines', before: 10, after: 12 }, { metric: 'cyclomaticComplexityNumber', before: 2, after: 3 }] }] } }, 7);
    push({ type: 'turn-end', stopReason: 'end_turn' }, 8);
    push({ type: 'plan' }, 9);
    assert.equal(all[0].type, 'turn-start');
    assert.equal(all[0].prompt, 'Rename the helper');
    assert.equal(all[1].kind, 'read');
    assert.equal(all[2].kind, 'read', 'an update without a kind keeps the step verb');
    assert.equal(all[2].status, 'done');
    assert.equal(all[3].kind, 'write');
    assert.deepEqual(all[3].created, [`${ROOT}/new.ts`]);
    assert.equal(all[4].command, 'npm test');
    assert.deepEqual({ id: all[5].id, status: all[5].status, exitCode: all[5].exitCode }, { id: 'c', status: 'failed', exitCode: 1 });
    assert.deepEqual(all[6].files, [{ path: 'helper.ts', codeLines: 2, complexity: 1 }]);
    assert.equal(all[7].type, 'turn-end');
    assert.equal(all.length, 8);
});

test('ACP chats of Claude Code draw their sub-agents: the Agent call delegates and the tools stamped with it run in the sub-agent', () => {
    const mapper = new AcpSessionEventMapper();
    const all = [];
    const push = (event, at) => all.push(...mapper.map(event, at));
    const sub = { parentToolUseId: 'agent-1' };
    push({ type: 'user', text: 'Map the parser' }, 1);
    // Claude Code's adapter reports the Agent tool as a `think` card; its `_meta` names the tool.
    push({ type: 'tool', id: 'agent-1', title: 'Map the parser', toolKind: 'think', status: 'pending', toolName: 'Agent', rawInput: JSON.stringify({ description: 'Map the parser', subagent_type: 'Explore', prompt: 'p' }) }, 2);
    push({ type: 'tool', id: 'agent-1', status: 'in_progress' }, 3);
    push({ type: 'tool', id: 'r1', title: 'Read parser.ts', toolKind: 'read', status: 'in_progress', toolName: 'Read', locations: [{ path: `${ROOT}/src/parser.ts` }], ...sub }, 4);
    push({ type: 'tool', id: 'r1', status: 'completed' }, 5);
    push({ type: 'tool', id: 'x1', title: 'npm test', toolKind: 'execute', status: 'in_progress', toolName: 'Bash', rawInput: JSON.stringify({ command: 'npm test' }), ...sub }, 6);
    push({ type: 'permission', id: 'p1', toolCallId: 'x1', title: 'Run npm test?' }, 7);
    push({ type: 'tool', id: 'agent-1', status: 'completed' }, 8);
    push({ type: 'turn-end', stopReason: 'end_turn' }, 9);
    const steps = all.filter((event) => event.type === 'step');
    assert.deepEqual(steps[0].spawns, { id: 'agent-1', label: 'Map the parser' });
    assert.equal(steps[0].kind, 'delegate');
    assert.equal(steps[0].actor, undefined, 'the main agent made the Agent call');
    assert.equal(steps[1].kind, 'delegate', 'an update without the tool name stays a delegate');
    assert.deepEqual(steps.slice(2, 4).map((step) => [step.id, step.actor, step.subagent]), [['r1', 'agent-1', true], ['r1', 'agent-1', true]]);
    assert.equal(steps[4].actor, 'agent-1');
    assert.deepEqual([steps[5].kind, steps[5].actor], ['wait', 'agent-1'], 'a permission asked inside the sub-agent waits there');
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session: session(), events: all, baseMetrics: [{ path: 'src/parser.ts', loc: 40 }], revision: 1 });
    assert.deepEqual(dataset.actors.map((actor) => [actor.id, actor.kind, actor.label, actor.spawnStep, actor.steps]), [
        ['main', 'main', 'Test', null, 1],
        ['agent-1', 'subagent', 'Map the parser', 0, 3],
    ]);
});

test('a search tool\'s text result is read as the files it matched (#323): grep lines, Grep lists, Windows paths', () => {
    assert.deepEqual(searchHitsFromText([
        '```console',
        'backend/services/reports.py:3:from backend.utils.validation import require_text',
        'backend/services/reports.py:40:    require_text(name)',
        'backend/utils/validation.py-12-def require_text(value):',
        'tests/test_a.py:2',
        '```',
    ].join('\n')), ['backend/services/reports.py', 'backend/utils/validation.py', 'tests/test_a.py']);
    assert.deepEqual(searchHitsFromText('Found 2 files\nC:\\Users\\me\\demo\\backend\\a.py\nC:\\Users\\me\\demo\\web\\app.js\n'), ['C:\\Users\\me\\demo\\backend\\a.py', 'C:\\Users\\me\\demo\\web\\app.js']);
    assert.deepEqual(searchHitsFromText('No files found'), []);
    assert.deepEqual(searchHitsFromText('some prose without a path\nhttps://example.com/a.js: nope'), []);
});

test('ACP searches draw the files they found: a terminal grep and a Grep tool both mark their matches, only files of the city', () => {
    const mapper = new AcpSessionEventMapper();
    const all = [];
    const push = (event, at) => all.push(...mapper.map(event, at));
    push({ type: 'user', text: 'Find it' }, 1);
    // A shell grep over a folder: the folder names no file, the output does.
    push({ type: 'tool', id: 'g1', title: 'grep', toolKind: 'execute', status: 'in_progress', rawInput: JSON.stringify({ command: 'grep -rn "require_text" backend' }) }, 2);
    push({ type: 'tool', id: 'g1', status: 'completed', content: [{ type: 'text', text: '```console\nbackend/a.py:3:x = require_text(y)\nbackend/b.py:9:require_text(z)\nbackend/notes.txt:1:require_text\n```' }] }, 3);
    // Claude Code's Grep tool: a `search` card whose result is a list of absolute paths.
    push({ type: 'tool', id: 'g2', title: 'grep --include="*.py" "backend\\.utils" ', toolKind: 'search', status: 'pending', toolName: 'Grep' }, 4);
    push({ type: 'tool', id: 'g2', status: 'completed', content: [{ type: 'text', text: `Found 2 files\n${ROOT}/backend/a.py\n${ROOT}/backend/b.py` }] }, 5);
    const steps = all.filter((event) => event.type === 'step');
    assert.equal(steps[0].kind, 'search');
    assert.deepEqual(steps[1].hits, ['backend/a.py', 'backend/b.py', 'backend/notes.txt']);
    assert.deepEqual(steps[3].hits, [`${ROOT}/backend/a.py`, `${ROOT}/backend/b.py`]);
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session: session(), events: all, baseMetrics: [{ path: 'backend/a.py', loc: 40 }, { path: 'backend/b.py', loc: 20 }], revision: 1 });
    const pathsOf = (step) => step.files.map((index) => dataset.files[index].path).sort();
    assert.deepEqual(pathsOf(dataset.steps[0]), ['backend/a.py', 'backend/b.py'], 'notes.txt is not in the city: no building for it');
    assert.deepEqual(pathsOf(dataset.steps[1]), ['backend/a.py', 'backend/b.py']);
    assert.equal(dataset.files.length, 2, 'a hit never adds a building');
});

test('an ACP step carries the agent\'s own tool name, as the transcript does; the ACP kind only when there is none (#568)', () => {
    const mapper = new AcpSessionEventMapper();
    const all = [];
    const push = (event, at) => all.push(...mapper.map(event, at));
    push({ type: 'user', text: 'Find it' }, 1);
    push({ type: 'tool', id: 'b1', title: 'grep', toolKind: 'execute', status: 'in_progress', toolName: 'Bash', rawInput: JSON.stringify({ command: 'grep -rln "x" backend' }) }, 2);
    push({ type: 'tool', id: 'b1', status: 'completed' }, 3);
    push({ type: 'tool', id: 'g1', title: 'grep "x"', toolKind: 'search', status: 'pending', toolName: 'Grep' }, 4);
    push({ type: 'tool', id: 'e1', title: 'Edit a.py', toolKind: 'edit', status: 'pending', locations: [{ path: `${ROOT}/backend/a.py` }] }, 5);
    const steps = all.filter((event) => event.type === 'step');
    assert.equal(steps[0].tool, 'Bash');
    assert.equal(steps[1].tool, 'Bash', 'an update without the name keeps it');
    assert.equal(steps[2].tool, 'Grep');
    assert.equal(steps[3].tool, 'edit', 'an agent that names no tool keeps the ACP kind');
});

test('step titles name files relative to the analysed folder, not by the absolute paths ACP titles carry (#569)', () => {
    const events = [
        { type: 'turn-start', at: 1, prompt: 'Edit it' },
        { type: 'step', at: 2, id: 'w1', kind: 'write', tool: 'Write', title: `Write ${ROOT}/backend/notifications.py`, status: 'running', locations: [{ path: `${ROOT}/backend/notifications.py` }] },
        { type: 'step', at: 3, id: 'e1', kind: 'write', tool: 'Edit', title: 'Edit', status: 'running', locations: [{ path: `${ROOT}/backend/a.py` }] },
        { type: 'step', at: 4, id: 'e1', title: `Edit \`${ROOT}/backend/a.py\``, status: 'done' },
        { type: 'step', at: 5, id: 'r1', kind: 'read', tool: 'Read', title: 'Read /etc/hosts', status: 'done' },
    ];
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session: session(), events, baseMetrics: [{ path: 'backend/a.py', loc: 40 }], revision: 1 });
    assert.deepEqual(dataset.steps.map((step) => step.title), ['Write backend/notifications.py', 'Edit `backend/a.py`', 'Read /etc/hosts']);
});

test('a deleted chat leaves the picker with the transcript Claude Code keeps of it, and the scene is told', () => {
    let notified = 0;
    const stop = onLiveAgentTraceSourcesChanged(() => { notified += 1; });
    hideAgentTraceSessions(['hidden-session-1', null]);
    hideAgentTraceSessions(['hidden-session-1']);
    stop();
    assert.equal(notified, 1, 'hiding the same id again is not a change');
    assert.equal(coveredByLive('claude-code:hidden-session-1', ['hidden-session-1']), true);
});

// ---- layout -----------------------------------------------------------------

function overlaps(a, b) {
    return Math.abs(a.x - b.x) * 2 < (a.w + b.w) - 1e-9 && Math.abs(a.z - b.z) * 2 < (a.d + b.d) - 1e-9;
}

test('the city fits the table box, never overlaps, and keeps files outside the analysis in their own strip', () => {
    const base = Array.from({ length: 120 }, (_, i) => ({ path: `src/m${i % 6}/f${i}.ts`, weight: 10 + (i * 37) % 400 }));
    const extra = Array.from({ length: 30 }, (_, i) => ({ path: `docs/new${i}.md`, weight: 1 }));
    const layout = layoutCity(base, extra);
    const rects = [...layout.files.values()];
    assert.equal(rects.length, 150);
    for (const r of rects) {
        assert.ok(r.w > 0 && r.d > 0);
        assert.ok(r.x - r.w / 2 >= -2.35 - 1e-6 && r.x + r.w / 2 <= 2.35 + 1e-6, 'inside the width');
        assert.ok(r.z - r.d / 2 >= -1.175 - 1e-6 && r.z + r.d / 2 <= 1.175 + 1e-6, 'inside the depth');
    }
    for (let i = 0; i < rects.length; i += 1) {
        for (let j = i + 1; j < rects.length; j += 1) {
            assert.ok(!overlaps(rects[i], rects[j]), `buildings ${i} and ${j} overlap`);
        }
    }
    assert.ok(layout.extraStrip);
    for (let i = 0; i < 30; i += 1) {
        assert.ok(layout.files.get(`docs/new${i}.md`).x > layout.extraStrip.x - layout.extraStrip.w / 2, 'extra files sit in the strip');
    }
    assert.ok(layout.districts.some((d) => d.path === 'src/m0' || d.path.startsWith('src')));
});

test('relativeToRoot keeps paths inside the root only, on both separator styles', () => {
    assert.equal(relativeToRoot('/a/b', '/a/b/src/x.ts'), 'src/x.ts');
    const home = require('node:os').homedir();
    assert.equal(relativeToRoot(`${home}/work`, '~/work/src/x.ts'), 'src/x.ts', 'the home folder');
    assert.equal(relativeToRoot(`${home}/work`, '~/other/x.ts'), null, 'never a building called ~');
    assert.equal(relativeToRoot('/a/b', 'src/./y/../x.ts'), 'src/x.ts');
    assert.equal(relativeToRoot('/a/b', '/a/bc/x.ts'), null);
    assert.equal(relativeToRoot('/a/b', '../x.ts'), null);
    assert.equal(relativeToRoot('C:\\Work\\P', 'c:/work/p/src/A.ts'), 'src/A.ts');
    assert.equal(relativeToRoot('/a/b', '/a/b'), null);
});

// ---- builder ----------------------------------------------------------------

test('a file whose functions changed says how many it had, also to a guest: the ground of the city is laid out with them (#1573)', () => {
    const base = [{ path: 'src/a.ts', loc: 40, functions: 2 }, { path: 'src/b.ts', loc: 20, functions: 5 }];
    const { dataset } = buildAgentFlowDataset({
        root: ROOT, session: session(), events: [], baseMetrics: base,
        currentMetrics: [{ ...base[0], functions: 3 }, base[1]], revision: 1,
    });
    const counts = (files) => files.map((entry) => [entry.functions, entry.baseFunctions]);
    assert.deepEqual(counts(dataset.files), [[3, 2], [5, undefined]]);
    assert.deepEqual(counts(guestDataset(dataset).files), [[3, 2], [5, undefined]]);
});

test('the sample session builds the dataset the scene draws: turns, touches, path, deltas, blast radius, metrics', () => {
    const base = sampleBaseMetrics(EXT_ROOT);
    const tooltips = 'templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js';
    const current = base.map((f) => (f.path === tooltips ? { ...f, loc: f.loc + 11, complexity: f.complexity + 3 } : { ...f }));
    const { dataset, layout } = buildAgentFlowDataset({
        root: EXT_ROOT,
        session: session({ startedAt: T0 }),
        events: sampleEvents(EXT_ROOT),
        baseMetrics: base,
        currentMetrics: current,
        dependencyEdges: [['templates/components/codexr/dependency-graph/dependencyGraphRuntime/viewLifecycle.js', tooltips]],
        revision: 7,
        now: T0,
    });
    assert.equal(dataset.schemaVersion, 1);
    assert.equal(dataset.revision, 7);
    assert.equal(dataset.rootName, 'vscode-extension');
    assert.equal(dataset.turns.length, 4);
    assert.equal(dataset.steps.length, 33);
    assert.deepEqual(dataset.turns.map((t) => [t.stepStart, t.stepEnd]), [[0, 13], [14, 23], [24, 28], [29, 32]]);
    assert.deepEqual(dataset.actors.map((a) => [a.id, a.kind, a.parent, a.steps]), [
        ['main', 'main', null, 27], ['tool-sub-a', 'subagent', 0, 3], ['tool-sub-b', 'subagent', 0, 3],
    ]);
    assert.equal(dataset.actors[1].label, 'Map the tooltip code');
    assert.equal(dataset.steps[dataset.actors[1].spawnStep].kind, 'delegate');
    assert.equal(dataset.steps[dataset.actors[1].spawnStep].spawns, 1);
    assert.ok(dataset.steps.some((s, i) => i > 0 && s.actor !== dataset.steps[i - 1].actor), 'sub-agent steps interleave with the main agent\'s in time');
    assert.equal(dataset.steps.find((s) => s.kind === 'wait').status, 'done');
    const file = dataset.files.find((f) => f.path === tooltips);
    assert.equal(file.touches.reads, 3);
    assert.equal(file.touches.writes, 2);
    assert.deepEqual(file.turns, [0, 1, 2]);
    assert.deepEqual(file.delta, { codeLines: 11, complexity: 3 }, 'the live re-analysis is the delta source');
    assert.equal(file.dependents, 1);
    const created = dataset.files.find((f) => f.path === 'test/analysis/dependencyGraphTooltip.test.cjs');
    assert.equal(created.created, true);
    const changelog = dataset.files.find((f) => f.path === 'CHANGELOG.md');
    assert.ok(changelog, 'a touched file outside the analysis joins the extra strip');
    assert.ok(layout.extraStrip);
    assert.equal(dataset.metrics.blindWrites, 1, 'CHANGELOG.md was edited without being read');
    assert.equal(dataset.metrics.failures, 1);
    assert.equal(dataset.metrics.unverifiedEdits, 0, 'the last edit is followed by a lint run');
    assert.equal(dataset.metrics.unreadDependents, 1);
    assert.ok(dataset.metrics.revisitRate > 0);
    assert.ok(dataset.transitions.length > 0);
    assert.deepEqual(dataset.blastRadius.map((b) => dataset.files[b.file].path), [tooltips]);
    const failed = dataset.steps.find((s) => s.status === 'failed');
    assert.equal(failed.kind, 'execute');
    assert.equal(failed.exitCode, 1);
    for (const step of dataset.steps) {
        assert.ok(!('paths' in step), 'builder internals do not leak into the dataset');
    }
    for (const step of dataset.steps) {
        assert.ok(step.at >= dataset.steps[Math.max(0, step.seq - 1)].at, 'steps are in time order');
    }
});

test('the city is a boats plan: nested quarters rise one plate per level and hold their buildings', () => {
    const base = sampleBaseMetrics(EXT_ROOT).map((file) => ({ path: file.path, weight: Math.max(1, file.loc) }));
    const layout = layoutCity(base, [], undefined, true);
    const depths = new Set(layout.districts.map((d) => d.depth));
    for (const depth of depths) {
        if (depth > 1) { assert.ok(depths.has(depth - 1), `level ${depth} sits on a level ${depth - 1}`); }
    }
    const inside = (outer, inner) => inner.x - inner.w / 2 >= outer.x - outer.w / 2 - 1e-6 && inner.x + inner.w / 2 <= outer.x + outer.w / 2 + 1e-6
        && inner.z - inner.d / 2 >= outer.z - outer.d / 2 - 1e-6 && inner.z + inner.d / 2 <= outer.z + outer.d / 2 + 1e-6;
    for (const file of base) {
        const rect = layout.files.get(file.path);
        const home = layout.districts.filter((d) => file.path.startsWith(`${d.path}/`)).sort((a, b) => b.depth - a.depth)[0];
        if (!home) { continue; }
        assert.ok(inside(home, rect), `${file.path} stands on its quarter`);
        assert.ok(Math.abs(rect.y - (home.y + layout.plateHeight)) < 1e-9, `${file.path} stands on top of its quarter's plate`);
    }
    for (const district of layout.districts) {
        const parent = layout.districts.filter((d) => district.path.startsWith(`${d.path}/`)).sort((a, b) => b.depth - a.depth)[0];
        if (parent) { assert.ok(inside(parent, district), `${district.path} lies inside ${parent.path}`); }
    }
    const again = layoutCity(base, [], undefined, true);
    assert.deepEqual([...again.files.entries()], [...layout.files.entries()], 'the plan is deterministic');
});

test('sub-agents: Agent calls spawn workers, side-chain lines and sub-agent transcripts are theirs', () => {
    const root = '/work/demo';
    const lines = [
        { type: 'user', timestamp: '2026-11-28T10:00:00Z', message: { role: 'user', content: 'Explore' } },
        { type: 'assistant', timestamp: '2026-11-28T10:00:01Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'call-1', name: 'Agent', input: { description: 'Map the parser', prompt: '...' } }] } },
        { type: 'user', timestamp: '2026-11-28T10:00:02Z', toolUseResult: { status: 'async_launched', agentId: 'abc' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'launched' }] } },
        { type: 'assistant', timestamp: '2026-11-28T10:00:03Z', isSidechain: true, agentId: 'abc', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'side-1', name: 'Read', input: { file_path: `${root}/src/parser.ts` } }] } },
    ].map((line) => JSON.stringify(line)).join('\n');
    const { events } = parseClaudeCodeTranscript(lines);
    const delegate = events.find((e) => e.type === 'step' && e.kind === 'delegate');
    assert.deepEqual(delegate.spawns, { id: 'call-1', label: 'Map the parser' });
    const side = events.find((e) => e.type === 'step' && e.id === 'side-1');
    assert.equal(side.actor, 'call-1', 'a side-chain line belongs to the call that launched its agent');

    // The current layout: the sub-agent writes its own transcript, its meta names the call.
    const home = tmpDir('codexr-af-sub-');
    const project = path.join(home, 'work', 'proj');
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    const dir = path.join(home, '.claude', 'projects', encodeClaudeProjectDir(project));
    fs.mkdirSync(path.join(dir, 's1', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(dir, 's1.jsonl'), lines.split('\n').slice(0, 3).map((line) => line.replace(/\/work\/demo/g, project)).join('\n').replace('"Explore"', '"Explore"') + '\n');
    fs.writeFileSync(path.join(dir, 's1', 'subagents', 'agent-abc.meta.json'), JSON.stringify({ toolUseId: 'call-1', description: 'Map the parser' }));
    fs.writeFileSync(path.join(dir, 's1', 'subagents', 'agent-abc.jsonl'), `${JSON.stringify({ type: 'assistant', timestamp: '2026-11-28T10:00:04Z', isSidechain: true, agentId: 'abc', cwd: project, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'sub-read', name: 'Read', input: { file_path: path.join(project, 'src', 'parser.ts') } }] } })}\n`);
    const [source] = discoverClaudeCodeSessions(project, { home });
    const followed = [];
    source.follow((batch) => followed.push(...batch))();
    const subRead = followed.find((e) => e.type === 'step' && e.id === 'sub-read');
    assert.equal(subRead.actor, 'call-1');
    assert.equal(subRead.actorLabel, 'Map the parser');
    const { dataset } = buildAgentFlowDataset({ root: project, session: session(), events: followed, baseMetrics: [{ path: 'src/parser.ts', loc: 40 }], revision: 1 });
    assert.deepEqual(dataset.actors.map((a) => [a.id, a.label, a.spawnStep]), [['main', 'Test', null], ['call-1', 'Map the parser', 0]]);
    assert.equal(dataset.steps.find((s) => s.kind === 'read').actor, 1);
});

test('an ACP permission request is a wait at the building of the tool it asks for', () => {
    const mapper = new AcpSessionEventMapper();
    mapper.map({ type: 'tool', id: 't1', toolKind: 'edit', status: 'pending', locations: [{ path: '/p/a.ts' }] }, 1);
    const [ask] = mapper.map({ type: 'permission', id: 'q1', toolCallId: 't1', title: 'Edit a.ts?' }, 2);
    assert.deepEqual(ask, { type: 'step', at: 2, id: 'permission:q1', kind: 'wait', tool: 'permission', title: 'Edit a.ts?', status: 'running', locations: [{ path: '/p/a.ts' }] });
    assert.equal(mapper.map({ type: 'permission-resolved', id: 'q1', outcome: 'allow_once' }, 3)[0].status, 'done');
    mapper.map({ type: 'permission', id: 'q2', title: 'Run rm?' }, 4);
    assert.equal(mapper.map({ type: 'permission-resolved', id: 'q2', outcome: 'reject_once' }, 5)[0].status, 'failed');
});

test('a rebuild with the previous layout never moves a building, and new outside files take new slots', () => {
    const base = [{ path: 'a/x.ts', loc: 100 }, { path: 'a/y.ts', loc: 50 }, { path: 'b/z.ts', loc: 70 }];
    const ev1 = [{ type: 'turn-start', at: 1, prompt: 'p' }, { type: 'step', at: 2, id: '1', kind: 'read', locations: [{ path: `${ROOT}/a/x.ts` }] }];
    const first = buildAgentFlowDataset({ root: ROOT, session: session(), events: ev1, baseMetrics: base, revision: 1 });
    const ev2 = [...ev1, { type: 'step', at: 3, id: '2', kind: 'write', created: [`${ROOT}/docs/new.md`], locations: [{ path: `${ROOT}/docs/new.md` }] }];
    const second = buildAgentFlowDataset({ root: ROOT, session: session(), events: ev2, baseMetrics: base, revision: 2, layout: first.layout });
    const pos = (ds, p) => { const f = ds.files.find((x) => x.path === p); return f && [f.x, f.z]; };
    const third = buildAgentFlowDataset({ root: ROOT, session: session(), events: ev2, baseMetrics: base, revision: 3, layout: second.layout });
    assert.deepEqual(pos(third.dataset, 'a/x.ts'), pos(second.dataset, 'a/x.ts'));
    assert.deepEqual(pos(third.dataset, 'docs/new.md'), pos(second.dataset, 'docs/new.md'));
    assert.ok(pos(second.dataset, 'docs/new.md'));
    assert.deepEqual(pos(first.dataset, 'a/x.ts'), pos(second.dataset, 'a/x.ts'), 'the first outside file does not move the city');
    assert.equal(second.dataset.files.find((f) => f.path === 'docs/new.md').created, true);
});

test('a search names many files without moving the agent; folders, outside paths and unknown steps are handled', () => {
    const base = [{ path: 'src/a.ts', loc: 10 }, { path: 'src/b.ts', loc: 10 }];
    const events = [
        { type: 'step', at: 1, id: 's', kind: 'search', locations: [{ path: `${ROOT}/src` }, { path: `${ROOT}/src/a.ts` }, { path: `${ROOT}/src/b.ts` }, { path: '/elsewhere/c.ts' }] },
        { type: 'step', at: 2, id: 'r', kind: 'read', locations: [{ path: 'src/a.ts' }] },
        { type: 'step', at: 3, id: 't', kind: 'think', title: 'Plan' },
        { type: 'step', at: 4, id: 'w', kind: 'write', locations: [{ path: 'src/b.ts' }], added: 5, removed: 1 },
    ];
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session: session(), events, baseMetrics: base, revision: 1 });
    assert.equal(dataset.turns.length, 1, 'steps before any prompt open an unnamed turn');
    assert.deepEqual(dataset.steps[0].files.map((i) => dataset.files[i].path).sort(), ['src/a.ts', 'src/b.ts']);
    assert.deepEqual(dataset.transitions, [{ from: dataset.files.find((f) => f.path === 'src/a.ts').index, to: dataset.files.find((f) => f.path === 'src/b.ts').index, count: 1 }]);
    assert.match(dataset.warnings.join(' '), /outside the analysed folder/);
    assert.deepEqual(dataset.files.find((f) => f.path === 'src/b.ts').delta, { codeLines: 4, complexity: 0 }, 'without analysis data the diff estimates the delta');
    assert.equal(dataset.metrics.unverifiedEdits, 1);
    assert.equal(dataset.metrics.unreadDependents, -1, 'unknown without a dependency graph');
    assert.equal(dataset.files.length, 2, 'the folder named by the search scope is not a building');
});

test('a huge project keeps every touched file inside the building budget', () => {
    const base = Array.from({ length: 2000 }, (_, i) => ({ path: `p${i % 20}/f${i}.ts`, loc: i + 1 }));
    const events = [{ type: 'step', at: 1, id: 'r', kind: 'read', locations: [{ path: 'p0/f0.ts' }] }];
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session: session(), events, baseMetrics: base, revision: 1 });
    assert.equal(dataset.files.length, 900);
    assert.ok(dataset.files.some((f) => f.path === 'p0/f0.ts'), 'the smallest file stays because the agent read it');
    assert.match(dataset.warnings.join(' '), /900 of 2000/);
});

// ---- sources + service ------------------------------------------------------

test('Claude Code and Codex sessions of a folder are discovered from the local history, and only those', () => {
    const home = tmpDir('codexr-af-home-');
    const root = path.join(home, 'work', 'proj');
    fs.mkdirSync(root, { recursive: true });
    const claudeDir = path.join(home, '.claude', 'projects', encodeClaudeProjectDir(root));
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(path.join(claudeDir, 'one.jsonl'), `${JSON.stringify({ type: 'user', cwd: root, sessionId: 'one', message: { role: 'user', content: 'Make it faster' } })}\n`);
    const other = path.join(home, '.claude', 'projects', encodeClaudeProjectDir(path.join(home, 'work', 'other')));
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, 'two.jsonl'), `${JSON.stringify({ type: 'user', cwd: path.join(home, 'work', 'other'), message: { role: 'user', content: 'x' } })}\n`);
    const codexDay = path.join(home, '.codex', 'sessions', '2026', '11', '28');
    fs.mkdirSync(codexDay, { recursive: true });
    fs.writeFileSync(path.join(codexDay, 'rollout-a.jsonl'), [
        JSON.stringify({ timestamp: '2026-11-28T10:00:00Z', type: 'session_meta', payload: { id: 'a', cwd: path.join(root, 'sub') } }),
        JSON.stringify({ timestamp: '2026-11-28T10:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Write docs' }] } }),
    ].join('\n'));
    fs.writeFileSync(path.join(codexDay, 'rollout-b.jsonl'), JSON.stringify({ type: 'session_meta', payload: { id: 'b', cwd: '/somewhere/else' } }));
    const options = { home };
    const claude = discoverClaudeCodeSessions(root, options);
    assert.deepEqual(claude.map((s) => [s.id, s.label()]), [['claude-code:one', 'Make it faster']]);
    const codex = discoverCodexSessions(root, options);
    assert.deepEqual(codex.map((s) => [s.id, s.label()]), [['codex:rollout-a', 'Write docs']]);
    assert.equal(listAgentTraceSources(root, options).length, 2);
    // An IDE chat running Claude Code over ACP writes that same transcript: listed once, as the live chat.
    const chat = new PushAgentTraceSource('ide-chat:7', 'ide-acp', 'Claude Code', 'Failing tests');
    const unregisterChat = registerLiveAgentTraceSource(root, chat);
    assert.deepEqual(listAgentTraceSources(root, options).map((s) => s.id).sort(), ['claude-code:one', 'codex:rollout-a', 'ide-chat:7']);
    chat.setAgentSessionId('one');
    assert.deepEqual(listAgentTraceSources(root, options).map((s) => s.id).sort(), ['codex:rollout-a', 'ide-chat:7']);
    unregisterChat();
    assert.equal(listAgentTraceSources(root, options).length, 2);
    assert.equal(coveredByLive('codex:rollout-2026-11-28T10-00-00-abc', ['abc']), true);
    assert.equal(coveredByLive('claude-code:one', ['on']), false);
    assert.deepEqual(discoverClaudeCodeSessions(path.join(home, 'nothing'), options), []);
});

test('the service follows a transcript as it grows and rewrites the dataset the scene fetches', async () => {
    const home = tmpDir('codexr-af-svc-');
    const root = path.join(home, 'proj');
    const staticRoot = path.join(home, 'static');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.mkdirSync(staticRoot, { recursive: true });
    fs.writeFileSync(path.join(staticRoot, 'data.json'), JSON.stringify([
        { relativePath: 'src/a.ts', codeLines: 40, cyclomaticComplexityNumber: 4, functionCount: 3, language: 'TypeScript' },
        { relativePath: 'src/b.ts', codeLines: 20, cyclomaticComplexityNumber: 2 },
    ]));
    fs.writeFileSync(path.join(staticRoot, 'dependency-graph.json'), JSON.stringify({ nodes: [{ id: 'n1', relativePath: 'src/a.ts' }, { id: 'n2', relativePath: 'src/b.ts' }], edges: [{ source: 'n2', target: 'n1' }] }));
    assert.equal(readAnalysisMetrics(staticRoot).length, 2);
    assert.deepEqual(readDependencyEdges(staticRoot), [['src/b.ts', 'src/a.ts']]);
    const dir = path.join(home, '.claude', 'projects', encodeClaudeProjectDir(root));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'live.jsonl');
    const line = (obj) => `${JSON.stringify({ cwd: root, timestamp: new Date().toISOString(), ...obj })}\n`;
    fs.writeFileSync(file, line({ type: 'user', message: { role: 'user', content: 'Refactor a' } }));

    const service = new AgentFlowService({ root, staticRoot, discovery: { home }, throttleMs: 5 });
    const entities = [];
    service.onEntity((entity) => entities.push(entity));
    const sources = service.listSources();
    assert.equal(sources.length, 1);
    assert.equal(sources[0].live, true, 'a transcript written just now is live');
    service.open(sources[0].id);
    assert.equal(entities[0].status, 'loading');
    const waitFor = async (predicate) => {
        for (let i = 0; i < 200; i += 1) {
            if (predicate()) { return; }
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('timed out');
    };
    await waitFor(() => service.getEntity().status === 'ready');
    // The agent works: the transcript grows.
    fs.appendFileSync(file, line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'Read', input: { file_path: path.join(root, 'src', 'a.ts') } }] } }));
    fs.appendFileSync(file, line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'y', name: 'Edit', input: { file_path: path.join(root, 'src', 'a.ts'), old_string: 'a', new_string: 'a\nb' } }] } }));
    // ... and the live re-analysis sees it.
    fs.writeFileSync(path.join(staticRoot, 'data.json'), JSON.stringify([
        { relativePath: 'src/a.ts', codeLines: 43, cyclomaticComplexityNumber: 5 },
        { relativePath: 'src/b.ts', codeLines: 20, cyclomaticComplexityNumber: 2 },
    ]));
    await waitFor(() => (service.getDataset()?.steps.length ?? 0) === 2);
    service.requestRefresh();
    await waitFor(() => service.getDataset()?.files.find((f) => f.path === 'src/a.ts').delta?.codeLines === 3);
    const entity = service.getEntity();
    assert.equal(entity.status, 'ready');
    assert.match(entity.datasetUrl, /^\/agent-flow\/agent-flow-\d+\.json$/);
    const written = JSON.parse(fs.readFileSync(path.join(staticRoot, entity.datasetUrl), 'utf8'));
    assert.equal(written.revision, entity.revision);
    assert.equal(written.metrics.unreadDependents, 1, 'b.ts imports the edited a.ts and was never read');
    const kept = fs.readdirSync(path.join(staticRoot, 'agent-flow')).filter((n) => /^agent-flow-\d+\.json$/.test(n));
    assert.ok(kept.length <= 3, 'old revisions are pruned');
    service.close();
    assert.equal(service.getEntity().status, 'idle');
    assert.equal(service.getEntity().datasetUrl, null);
    assert.throws(() => service.open('claude-code:missing'), /no longer available/);
    service.dispose();
});

test('a save while the scene shows Agent Flow is measured before its dataset is made again', async () => {
    const root = tmpDir('codexr-af-save-root-');
    const staticRoot = tmpDir('codexr-af-save-');
    const measured = (codeLines) => fs.writeFileSync(path.join(staticRoot, 'data.json'), JSON.stringify([{ relativePath: 'a.ts', codeLines, cyclomaticComplexityNumber: 1 }]));
    measured(10);
    const disposables = [];
    const { service } = wireAgentFlow({ enabled: true, target: { targetType: 'directory', targetPath: root }, sessionId: 'af-save', staticRoot, publish: () => undefined, activate: () => undefined, disposables });
    disposables.push(analysisRefreshCoordinator.registerHandler('af-save', 'single', async () => measured(13)));
    const source = new PushAgentTraceSource('ide-chat:save', 'ide-acp', 'Claude Code', 'Chat');
    disposables.push(registerLiveAgentTraceSource(root, source));
    try {
        source.push([{ type: 'step', at: 1, id: 'a', kind: 'write', locations: [{ path: path.join(root, 'a.ts') }] }]);
        service.open('ide-chat:save');
        analysisRefreshCoordinator.changeActiveMode('af-save', 'agent-flow');
        const delta = () => service.getDataset()?.files.find((file) => file.path === 'a.ts')?.delta?.codeLines;
        for (let i = 0; i < 100 && delta() === undefined; i += 1) { await new Promise((resolve) => setTimeout(resolve, 20)); }
        analysisRefreshCoordinator.publishChanges('af-save', { changedFiles: [path.join(root, 'a.ts')], addedFiles: [], removedFiles: [] });
        for (let i = 0; i < 100 && delta() !== 3; i += 1) { await new Promise((resolve) => setTimeout(resolve, 20)); }
        assert.equal(delta(), 3, JSON.stringify(service.getEntity()));
    } finally {
        disposables.forEach((dispose) => dispose());
        service.dispose();
        analysisRefreshCoordinator.disposeSession('af-save');
    }
});

test('#1130 the room learns that the agent waits, and that it goes on, without a new step', async () => {
    const root = tmpDir('codexr-af-wait-');
    const source = new PushAgentTraceSource('ide-chat:wait', 'ide-acp', 'Claude Code', 'Chat');
    let waiting = null;
    source.waiting = () => waiting;
    const unregister = registerLiveAgentTraceSource(root, source);
    const service = new AgentFlowService({ root, staticRoot: root, discovery: { home: root }, throttleMs: 1, liveCheckMs: 10 });
    const until = async (value) => {
        for (let i = 0; i < 100 && service.getEntity().waiting !== value; i += 1) { await new Promise((resolve) => setTimeout(resolve, 10)); }
        assert.equal(service.getEntity().waiting, value);
    };
    try {
        source.push([{ type: 'turn-start', at: 1, prompt: 'hi' }]);
        service.open('ide-chat:wait');
        for (let i = 0; i < 100 && service.getEntity().status !== 'ready'; i += 1) { await new Promise((resolve) => setTimeout(resolve, 10)); }
        await until(null);
        const { revision } = service.getEntity();
        waiting = 'permission';
        await until('permission');
        assert.equal(guestEntity(service.getEntity()).waiting, 'permission', 'a guest sees the same edge');
        waiting = null;
        await until(null);
        assert.equal(service.getEntity().revision, revision);
    } finally {
        service.dispose();
        unregister();
    }
});

test('a host pushes a live chat: it is listed for its folder, followed, and "Watch in XR" opens it in that folder\'s scenes', async () => {
    const staticRoot = tmpDir('codexr-af-live-');
    const root = tmpDir('codexr-af-live-root-');
    const source = new PushAgentTraceSource('ide-chat:1', 'ide-acp', 'Claude Code', 'Chat one');
    source.push([{ type: 'turn-start', at: 1, prompt: 'hi' }]);
    const unregister = registerLiveAgentTraceSource(root, source);
    const service = new AgentFlowService({ root, staticRoot, discovery: { home: staticRoot }, throttleMs: 1 });
    assert.deepEqual(service.listSources().map((s) => [s.id, s.kind, s.live]), [['ide-chat:1', 'ide-acp', true]]);
    let activated = 0;
    const unregisterController = registerAgentFlowController({ service, activate: () => { activated += 1; } });
    assert.equal(openAgentFlowInScenes(path.join(root, '.'), 'ide-chat:1'), 1);
    assert.equal(openAgentFlowInScenes('/not/this/root', 'ide-chat:1'), 0);
    assert.equal(activated, 1);
    source.push([{ type: 'step', at: 2, id: 'a', kind: 'read', locations: [{ path: path.join(root, 'x.ts') }] }]);
    service.rebuildNow();
    assert.equal(service.getDataset().steps.length, 1);
    assert.equal(service.getDataset().files[0].path, 'x.ts');
    // #1148: a replay travels in the entity, and a refresh keeps it.
    assert.equal(replayAgentFlowInScenes('/not/this/root', 'ide-chat:1', 2), 0);
    assert.equal(replayAgentFlowInScenes(root, 'ide-chat:1', 2), 1);
    assert.equal(activated, 2);
    assert.equal(service.getEntity().replay.turns, 2);
    assert.ok(Math.abs(service.getEntity().replay.at - Date.now()) < 60_000);
    assert.equal(replayAgentFlowInScenes(root, 'ide-chat:gone', 1), 0, 'a session that cannot be opened');
    unregisterController();
    unregister();
    assert.deepEqual(service.listSources(), []);
    service.dispose();
});

test('a chat started or deleted bumps the entity the scene watches, so its session list refreshes at once', () => {
    const staticRoot = tmpDir('codexr-af-sources-');
    const service = new AgentFlowService({ root: ROOT, staticRoot });
    const seen = [];
    service.onEntity((entity) => seen.push(entity.sourcesRevision));
    const source = new PushAgentTraceSource('ide-chat:bump', 'ide-acp', 'Claude Code', 'Bump');
    const unregister = registerLiveAgentTraceSource(ROOT, source);
    unregister();
    service.dispose();
    registerLiveAgentTraceSource(ROOT, source)();
    assert.deepEqual(seen, [1, 2], 'registered, then removed; nothing after dispose');
    fs.rmSync(staticRoot, { recursive: true, force: true });
});
