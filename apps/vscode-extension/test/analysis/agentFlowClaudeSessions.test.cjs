'use strict';

/**
 * Claude Code sessions in Agent Flow (#1138, #1139): which ones are running
 * (Claude Code's process registry), their titles (a chat that starts with a
 * slash command), and deleting the chats of an analysed folder safely.
 *
 * The fixtures copy the record shapes of real Claude Code 2.1.x transcripts
 * and `sessions/<pid>.json` records, with synthetic content.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'agent-flow', ...parts));

const { parseClaudeCodeTranscript, encodeClaudeProjectDir, slashCommandLabel } = out('claudeCodeTranscript.js');
const { discoverClaudeCodeSessions, listAgentTraceSources, summarizeSource } = out('agentTraceSources.js');
const { claudeCodeSessionRunning, isProcessAlive } = out('claudeCodeSessionRegistry.js');
const { deleteClaudeCodeChats } = out('claudeCodeChats.js');
const { buildAgentFlowDataset } = out('agentFlowBuilder.js');

function tmpDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A pid that is certainly not running: a child that has already exited. */
const DEAD_PID = spawnSync(process.execPath, ['-e', '0']).pid;

/** A fresh home with a project folder and Claude Code's config folder. */
function fixtureHome(prefix) {
    const home = tmpDir(prefix);
    const root = path.join(home, 'work', 'codexr-demo-lab');
    fs.mkdirSync(path.join(root, 'backend', 'utils'), { recursive: true });
    const config = path.join(home, '.claude');
    const projectDir = path.join(config, 'projects', encodeClaudeProjectDir(root));
    fs.mkdirSync(projectDir, { recursive: true });
    return { home, root, config, projectDir };
}

let clock = Date.parse('2026-12-21T10:00:00Z');
function line(sessionId, cwd, entry) {
    clock += 1000;
    return JSON.stringify({ parentUuid: null, isSidechain: false, userType: 'external', cwd, sessionId, version: '2.1.353', gitBranch: 'main', timestamp: new Date(clock).toISOString(), ...entry });
}

/** A chat that opens with `/code-xr`, then a real prompt that reads and edits a file. */
function codeXrChat(sessionId, cwd) {
    const file = path.join(cwd, 'backend', 'utils', 'validation.py');
    return [
        line(sessionId, cwd, { type: 'user', message: { role: 'user', content: '<command-message>code-xr:code-xr</command-message>\n<command-name>/code-xr:code-xr</command-name>' } }),
        line(sessionId, cwd, { type: 'user', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: 'Open the Code-XR scene of this project.\n\nCall `open_scene` of the code-xr MCP server...' }] } }),
        line(sessionId, cwd, { type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_1', name: 'ToolSearch', input: { query: 'select:mcp__plugin_code-xr_code-xr__open_scene' } }] } }),
        line(sessionId, cwd, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'tool_reference', tool_name: 'mcp__plugin_code-xr_code-xr__open_scene' }] }] } }),
        line(sessionId, cwd, { type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'The scene is open.' }] } }),
        line(sessionId, cwd, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>\nThe user opened backend/utils/validation.py in the IDE.\n</system-reminder>' }, { type: 'text', text: 'Read backend/utils/validation.py and fix the email check' }] } }),
        line(sessionId, cwd, { type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_2', name: 'Read', input: { file_path: file } }] } }),
        line(sessionId, cwd, { type: 'user', toolUseResult: { type: 'text', file: { filePath: file, content: 'def ok(v):\n    return True\n', numLines: 2, startLine: 1, totalLines: 2 } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: '1\tdef ok(v):\n2\t    return True' }] } }),
        line(sessionId, cwd, { type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_3', name: 'Edit', input: { file_path: file, old_string: '    return True', new_string: "    return '@' in v" } }] } }),
        line(sessionId, cwd, { type: 'user', toolUseResult: { filePath: file, oldString: '    return True', newString: "    return '@' in v" }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_3', content: 'The file has been updated.' }] } }),
        line(sessionId, cwd, { type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Fixed.' }] } }),
        line(sessionId, cwd, { type: 'user', message: { role: 'user', content: '<command-name>/exit</command-name>\n<command-message>exit</command-message>\n<command-args></command-args>' } }),
        line(sessionId, cwd, { type: 'user', message: { role: 'user', content: '<local-command-stdout>Bye!</local-command-stdout>' } }),
    ].join('\n') + '\n';
}

function writeRecord(config, pid, sessionId, cwd) {
    fs.mkdirSync(path.join(config, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(config, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, cwd, startedAt: clock, version: '2.1.353', kind: 'interactive', entrypoint: 'cli', status: 'idle', updatedAt: clock }));
}

test('a chat opened with a slash command: the command names its turn, the first typed prompt names the chat', () => {
    const cwd = '/work/codexr-demo-lab';
    const { events } = parseClaudeCodeTranscript(codeXrChat('s1', cwd));
    const turns = events.filter((e) => e.type === 'turn-start').map((e) => e.prompt);
    assert.deepEqual(turns, ['/code-xr', 'Read backend/utils/validation.py and fix the email check'], 'system reminders are not part of the prompt; /exit opens no turn');
    const steps = events.filter((e) => e.type === 'step' && e.status === 'running').map((e) => [e.kind, e.tool]);
    assert.deepEqual(steps, [['search', 'ToolSearch'], ['read', 'Read'], ['write', 'Edit']]);

    assert.equal(slashCommandLabel('<command-name>/code-xr:code-xr</command-name>\n<command-args>stop</command-args>'), '/code-xr stop');
    assert.equal(slashCommandLabel('<command-message>review</command-message><command-name>/review</command-name><command-args></command-args>'), '/review');
    assert.equal(slashCommandLabel('<command-name>/my-plugin:deploy</command-name>'), '/my-plugin:deploy');
    assert.equal(slashCommandLabel('plain prompt'), null);
});

test('reads and edits of a later turn reach the city on Windows paths too (#1138)', () => {
    const cwd = 'C:\\Users\\Admin\\Desktop\\codexr-demo-lab';
    const file = 'c:/Users/Admin/Desktop/codexr-demo-lab/backend/utils/validation.py';
    // The fixture joins with the host's separator (JSON-escaped `\\` on Windows): match either.
    const text = codeXrChat('s1', '/x').replace(/[\\/]+x[\\/]+backend[\\/]+utils[\\/]+validation\.py/g, file);
    const { events } = parseClaudeCodeTranscript(text);
    const { dataset } = buildAgentFlowDataset({
        root: cwd, session: { id: 's', source: 'fixture', agent: 'Claude Code', label: 't', startedAt: 0, updatedAt: 0, live: false },
        events, baseMetrics: [{ path: 'backend/utils/validation.py', loc: 2 }], revision: 1,
    });
    assert.equal(dataset.turns.length, 2);
    const touched = dataset.steps.filter((s) => s.kind === 'read' || s.kind === 'write').map((s) => [s.kind, s.turn, s.files.map((i) => dataset.files[i].path)]);
    assert.deepEqual(touched, [['read', 1, ['backend/utils/validation.py']], ['write', 1, ['backend/utils/validation.py']]]);
});

test('the title is the first typed prompt even when it sits beyond the first read, else the slash command', () => {
    const { root, config, projectDir } = fixtureHome('codexr-cc-title-');
    // A /code-xr turn whose tool result is bigger than one listing read.
    const big = 'x'.repeat(300 * 1024);
    const filler = line('big', root, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: big }] } });
    const chat = codeXrChat('big', root).split('\n');
    fs.writeFileSync(path.join(projectDir, 'big.jsonl'), [...chat.slice(0, 4), filler, ...chat.slice(4)].join('\n'));
    const onlyCommand = codeXrChat('cmd', root).split('\n').slice(0, 5).join('\n') + '\n';
    fs.writeFileSync(path.join(projectDir, 'cmd.jsonl'), onlyCommand);
    const titles = Object.fromEntries(discoverClaudeCodeSessions(root, { claudeConfigDir: config }).map((s) => [s.id, s.label()]));
    assert.equal(titles['claude-code:big'], 'Read backend/utils/validation.py and fix the email check');
    assert.equal(titles['claude-code:cmd'], '/code-xr');
    // A prompt typed later replaces the command as the title.
    fs.appendFileSync(path.join(projectDir, 'cmd.jsonl'), line('cmd', root, { type: 'user', message: { role: 'user', content: 'Explain the backend' } }) + '\n');
    const [cmd] = discoverClaudeCodeSessions(root, { claudeConfigDir: config }).filter((s) => s.id === 'claude-code:cmd');
    assert.equal(cmd.label(), 'Explain the backend');
});

test('Claude Code\'s process registry decides which sessions are running: an exited chat is not live, an idle one is (#1138)', () => {
    const { root, config, projectDir } = fixtureHome('codexr-cc-live-');
    fs.writeFileSync(path.join(projectDir, 'old.jsonl'), codeXrChat('old', root));
    fs.writeFileSync(path.join(projectDir, 'new.jsonl'), codeXrChat('new', root));
    fs.writeFileSync(path.join(projectDir, 'idle.jsonl'), codeXrChat('idle', root));
    fs.writeFileSync(path.join(projectDir, 'crashed.jsonl'), codeXrChat('crashed', root));
    // `idle` has not written for an hour but its process still runs.
    const anHourAgo = new Date(Date.now() - 3600 * 1000);
    fs.utimesSync(path.join(projectDir, 'idle.jsonl'), anHourAgo, anHourAgo);
    writeRecord(config, process.pid, 'new', root);
    writeRecord(config, process.ppid, 'idle', root);
    writeRecord(config, DEAD_PID, 'crashed', root);
    const live = Object.fromEntries(listAgentTraceSources(root, { claudeConfigDir: config }).map((s) => [s.id, summarizeSource(s).live]));
    assert.deepEqual(live, { 'claude-code:old': false, 'claude-code:new': true, 'claude-code:idle': true, 'claude-code:crashed': false },
        'old was written seconds ago but its process left the registry; crashed left a record behind a dead pid');

    assert.equal(isProcessAlive(process.pid), true);
    assert.equal(isProcessAlive(DEAD_PID), false);
    assert.equal(claudeCodeSessionRunning(config, 'new', { isAlive: () => false }), false);

    // No registry (an older Claude Code): a transcript written in the last minutes counts as running.
    const bare = fixtureHome('codexr-cc-bare-');
    fs.writeFileSync(path.join(bare.projectDir, 'recent.jsonl'), codeXrChat('recent', bare.root));
    const [recent] = discoverClaudeCodeSessions(bare.root, { claudeConfigDir: bare.config });
    assert.equal(claudeCodeSessionRunning(bare.config, 'recent'), null);
    assert.equal(recent.isLive(), true);
});

test('deleting Claude Code chats of a folder: one or all, never a running one, never outside projects (#1139)', () => {
    const { home, root, config, projectDir } = fixtureHome('codexr-cc-del-');
    for (const id of ['a', 'b', 'running', 'me']) { fs.writeFileSync(path.join(projectDir, `${id}.jsonl`), codeXrChat(id, root)); }
    fs.mkdirSync(path.join(projectDir, 'a', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'a', 'subagents', 'agent-1.jsonl'), '{}\n');
    writeRecord(config, process.pid, 'running', root);
    // Another folder whose encoded name starts like this one: not this root's.
    const sibling = `${root}-old`;
    const siblingDir = path.join(config, 'projects', encodeClaudeProjectDir(sibling));
    fs.mkdirSync(siblingDir, { recursive: true });
    fs.writeFileSync(path.join(siblingDir, 'other.jsonl'), codeXrChat('other', sibling));

    const one = deleteClaudeCodeChats({ root, sessionIds: ['claude-code:a', 'running', 'nope', '../../x'], claudeDir: config });
    assert.deepEqual(one.deleted.map((d) => [d.sessionId, path.basename(d.file), d.folder && path.basename(d.folder)]), [['a', 'a.jsonl', 'a']]);
    assert.deepEqual(one.skipped.map((s) => [s.sessionId, s.reason]), [['running', 'live'], ['nope', 'not-found'], ['../../x', 'not-found']]);
    assert.equal(fs.existsSync(path.join(projectDir, 'a.jsonl')), false);
    assert.equal(fs.existsSync(path.join(projectDir, 'a')), false, 'the side folder goes with the transcript');

    // A transcript that is a link to a file outside projects is refused, and the target survives.
    const outside = path.join(home, 'precious.jsonl');
    fs.writeFileSync(outside, codeXrChat('link', root));
    let linked = true;
    try { fs.symlinkSync(outside, path.join(projectDir, 'link.jsonl')); } catch { linked = false; }

    // A dry run names the same chats and removes nothing (the Agent Kit's count before it asks).
    const preview = deleteClaudeCodeChats({ root, sessionIds: 'all', exceptSessionId: 'me', claudeDir: config, dryRun: true });
    assert.deepEqual(preview.deleted.map((d) => d.sessionId).sort(), ['b']);
    assert.ok(fs.existsSync(path.join(projectDir, 'b.jsonl')), 'a dry run deletes nothing');
    if (linked) { assert.ok(preview.skipped.some((s) => s.sessionId === 'link' && s.reason === 'unsafe')); }

    const all = deleteClaudeCodeChats({ root, sessionIds: 'all', exceptSessionId: 'me', claudeDir: config });
    assert.deepEqual(all.deleted.map((d) => d.sessionId).sort(), ['b']);
    const reasons = Object.fromEntries(all.skipped.map((s) => [s.sessionId, s.reason]));
    assert.equal(reasons.running, 'live');
    assert.equal(reasons.me, 'excepted');
    if (linked) {
        assert.equal(reasons.link, 'unsafe');
        assert.equal(fs.existsSync(outside), true);
    }
    assert.ok(fs.existsSync(path.join(siblingDir, 'other.jsonl')), 'another folder\'s chats stay');
    assert.ok(fs.existsSync(path.join(projectDir, 'running.jsonl')));
    assert.deepEqual(deleteClaudeCodeChats({ root: path.join(home, 'none'), claudeDir: config }), { deleted: [], skipped: [] });
    assert.deepEqual(deleteClaudeCodeChats({ root, sessionIds: ['x'], claudeDir: path.join(home, 'missing') }).skipped, [{ sessionId: 'x', reason: 'not-found' }]);
});

test('the picker\'s Delete: the room message deletes an ended chat, closes it when open, refuses running ones and guests (#1139)', () => {
    const { AgentFlowService } = out('agentFlowService.js');
    const { AgentFlowBridge } = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'agentFlowBridge.js'));
    const { root, config, projectDir } = fixtureHome('codexr-cc-bridge-');
    fs.writeFileSync(path.join(projectDir, 'done.jsonl'), codeXrChat('done', root));
    fs.writeFileSync(path.join(projectDir, 'running.jsonl'), codeXrChat('running', root));
    writeRecord(config, process.pid, 'running', root);
    const staticRoot = tmpDir('codexr-cc-static-');
    const service = new AgentFlowService({ root, staticRoot, discovery: { claudeConfigDir: config }, throttleMs: 1 });
    const bridge = new AgentFlowBridge({ agentFlow: { service } });
    const sent = [];
    const context = (local) => ({ local, role: local ? 'host' : 'guest', send: (message) => sent.push(message) });
    try {
        service.open('claude-code:done');
        assert.equal(service.getEntity().sourceId, 'claude-code:done');
        const revision = service.getEntity().sourcesRevision ?? 0;

        bridge.handleMessage(context(false), { type: 'agent-flow-delete', payload: { sourceId: 'claude-code:done' } });
        assert.equal(sent.pop().type, 'agent-flow-error', 'a room guest never deletes');
        assert.ok(fs.existsSync(path.join(projectDir, 'done.jsonl')));

        bridge.handleMessage(context(true), { type: 'agent-flow-delete', payload: { sourceId: 'claude-code:running' } });
        assert.match(sent.pop().payload.message, /still running/);
        assert.ok(fs.existsSync(path.join(projectDir, 'running.jsonl')));

        bridge.handleMessage(context(true), { type: 'agent-flow-delete', payload: { sourceId: 'claude-code:done' } });
        const [deleted, list] = sent.splice(0);
        assert.deepEqual(deleted, { type: 'agent-flow-deleted', payload: { sourceId: 'claude-code:done' } });
        assert.equal(list.type, 'agent-flow-sources');
        assert.deepEqual(list.payload.sources.map((s) => s.id), ['claude-code:running']);
        assert.equal(fs.existsSync(path.join(projectDir, 'done.jsonl')), false);
        assert.equal(service.getEntity().sourceId, null, 'the open session was that chat: it is closed');
        assert.ok(service.getEntity().sourcesRevision > revision, 'other viewers refresh their list');
    } finally {
        service.dispose();
    }
});
