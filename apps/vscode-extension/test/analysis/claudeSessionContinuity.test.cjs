'use strict';

/**
 * #431: the shared rules to hand a Claude Code chat between Code-XR,
 * claude.ai and the Claude CLI (Remote Control, teleport, resume).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const continuity = require(path.join(projectRoot, 'out', 'core', 'claude-sessions', 'claudeSessionContinuity.js'));
const {
    remoteControlPrompt, offersRemoteControl, isRemoteControlPrompt, parseRemoteControlReply,
    parseCloudSessionRef, isLocalSessionId, teleportArgs, resumeArgs, commandLine,
} = require(path.join(projectRoot, 'out', 'core', 'claude-sessions', 'claudeSessionContinuity.js'));

const UUID = '0f8b7c2e-1a2b-4c3d-9e8f-001122334455';

test('remote control prompts and detection', () => {
    assert.equal(remoteControlPrompt(true), '/remote-control');
    assert.equal(remoteControlPrompt(false), '/remote-control off');
    assert.ok(isRemoteControlPrompt('/remote-control'));
    assert.ok(isRemoteControlPrompt(' /remote-control off '));
    assert.ok(!isRemoteControlPrompt('/remote-controller'));
    assert.ok(offersRemoteControl([{ name: 'compact' }, { name: 'remote-control' }]));
    assert.ok(!offersRemoteControl([{ name: 'compact' }]));
});

test('reads the adapter answers (claude-agent-acp 0.114 wording)', () => {
    const on = parseRemoteControlReply('Remote Control is active. Continue this session from claude.ai/code or the Claude mobile app:\n\nhttps://claude.ai/code/session_01AbCdEf123456\n\nRun /remote-control off to disconnect.');
    assert.deepEqual(on, { state: 'on', url: 'https://claude.ai/code/session_01AbCdEf123456' });
    assert.deepEqual(parseRemoteControlReply('Remote Control is active, but Claude Code did not return a session URL.'), { state: 'on', url: null });
    assert.deepEqual(parseRemoteControlReply('Remote Control connected: Continue this session from claude.ai/code or the Claude mobile app: https://claude.ai/code/session_01XyZ98765.\nRun /remote-control off to disconnect.'), { state: 'on', url: 'https://claude.ai/code/session_01XyZ98765' });
    assert.deepEqual(parseRemoteControlReply('Remote Control is off. Run /remote-control to reconnect.'), { state: 'off' });
    assert.deepEqual(parseRemoteControlReply('Could not start Remote Control: Remote Control is disabled by your organization'), { state: 'failed', reason: 'Remote Control is disabled by your organization' });
    assert.equal(parseRemoteControlReply('Here is the refactor you asked for.'), null);
});

test('cloud session ids from ids and links only', () => {
    assert.equal(parseCloudSessionRef('session_014FkKt8qBdtx97NexZscBn9'), 'session_014FkKt8qBdtx97NexZscBn9');
    assert.equal(parseCloudSessionRef('https://claude.ai/code/session_014FkKt8qBdtx97NexZscBn9'), 'session_014FkKt8qBdtx97NexZscBn9');
    assert.equal(parseCloudSessionRef('https://claude.ai/code/session_014FkKt8qBdtx97NexZscBn9?x=1'), 'session_014FkKt8qBdtx97NexZscBn9');
    assert.equal(parseCloudSessionRef('https://evil.example/session_014FkKt8qBdtx97NexZscBn9'), null);
    assert.equal(parseCloudSessionRef('session_abc; rm -rf /'), null);
    assert.equal(parseCloudSessionRef(''), null);
});

test('CLI arguments are validated', () => {
    assert.deepEqual(teleportArgs('session_014FkKt8qBdtx97NexZscBn9'), ['--teleport', 'session_014FkKt8qBdtx97NexZscBn9']);
    assert.throws(() => teleportArgs('--help'));
    assert.ok(isLocalSessionId(UUID));
    assert.deepEqual(resumeArgs(UUID), ['--resume', UUID]);
    assert.deepEqual(resumeArgs(UUID, { remoteControl: true }), ['--resume', UUID, '--remote-control']);
    assert.throws(() => resumeArgs('x; y'));
    assert.equal(commandLine(resumeArgs(UUID, { remoteControl: true })), `claude --resume ${UUID} --remote-control`);
});

test('#456: automatic Remote Control (session _meta and Claude Code settings.json)', () => {
    const core = require(path.join(projectRoot, 'out', 'core', 'claude-sessions', 'claudeSessionContinuity.js'));
    assert.deepEqual(core.remoteControlSessionMeta(true), { claudeCode: { options: { settings: { remoteControlAtStartup: true } } } });
    assert.equal(core.remoteControlSessionMeta(false), null);
    assert.ok(core.isAutoRemoteControlMode('ask') && core.isAutoRemoteControlMode('always') && !core.isAutoRemoteControlMode('yes'));
    const before = '{\n  "model": "opus",\n  "permissions": { "allow": ["Bash(ls)"] }\n}\n';
    const on = core.withRemoteControlAtStartup(before, true);
    assert.deepEqual(JSON.parse(on), { model: 'opus', permissions: { allow: ['Bash(ls)'] }, remoteControlAtStartup: true });
    assert.ok(core.remoteControlAtStartupIn(on));
    assert.deepEqual(JSON.parse(core.withRemoteControlAtStartup(on, false)), { model: 'opus', permissions: { allow: ['Bash(ls)'] } });
    assert.deepEqual(JSON.parse(core.withRemoteControlAtStartup(null, true)), { remoteControlAtStartup: true });
    assert.throws(() => core.withRemoteControlAtStartup('{ nope', true), /not valid JSON/);
    assert.throws(() => core.withRemoteControlAtStartup('[1]', true), /not a JSON object/);
    assert.equal(core.remoteControlAtStartupIn('{ nope'), false);
});

test('#987: a Remote Control change in flight is told apart from a failure', () => {
    const { isRemoteControlInFlight, needsClaudeAiSignIn } = continuity;
    assert.equal(isRemoteControlInFlight('Invalid request: Remote Control is already being changed. Try again in a moment.'), true);
    assert.equal(isRemoteControlInFlight('Another command is still running. Try again in a moment.'), true);
    assert.equal(isRemoteControlInFlight('Remote Control can\'t be changed while Claude is working. Try again when the turn ends.'), false);
    assert.equal(isRemoteControlInFlight('Could not start Remote Control: network down'), false);
    assert.equal(needsClaudeAiSignIn('Remote Control requires a claude.ai subscription'), true);
    assert.equal(needsClaudeAiSignIn('Not available when using an API key'), true);
    assert.equal(needsClaudeAiSignIn('Please log in with /login first'), true);
    assert.equal(needsClaudeAiSignIn('ECONNRESET'), false);
});
