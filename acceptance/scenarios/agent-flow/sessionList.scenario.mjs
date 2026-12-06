// #557: the scene's session list follows the IDE's chats live. A chat deleted
// in the IDE leaves the list without a Refresh, and the Claude Code transcript
// of that chat does not come back as a separate session, not even after a
// restart (the hidden list is persisted). #321: a Claude Code session started
// in a terminal of the project is listed as LIVE.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DemoProject, REPO_ROOT, scratchDir } from '../../lib/project.mjs';
import { replayIdeChat } from '../../lib/agentFlowReplay.mjs';
import * as acp from '../../fixtures/sessions/acpWire.mjs';

/** A minimal Claude Code transcript (~/.claude/projects/<encoded cwd>/<id>.jsonl) for `root`. */
function writeClaudeTranscript(configDir, encodedRoot, root, sessionId, prompt) {
    const dir = path.join(configDir, 'projects', encodedRoot);
    fs.mkdirSync(dir, { recursive: true });
    const lines = [
        { type: 'user', sessionId, cwd: root, timestamp: new Date().toISOString(), message: { role: 'user', content: prompt } },
        { type: 'assistant', sessionId, cwd: root, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: path.join(root, 'README.md') } }] } },
    ];
    const file = path.join(dir, `${sessionId}.jsonl`);
    fs.writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
    return file;
}

/** The session list as a freshly started IDE sees it: a new process builds the feed from the profile file. */
function restartedSourceIds(options) {
    const script = `
        const { AgentFlowFeed } = await import(${JSON.stringify(path.join(REPO_ROOT, 'apps/ide/src/main/agentSessions/agentFlowFeed.ts'))});
        const { AgentFlowService } = await import('@codexr/core/agent-flow/agentFlowService');
        const o = ${JSON.stringify(options)};
        new AgentFlowFeed(Date.now, { hiddenFile: o.hiddenFile });
        const service = new AgentFlowService({ root: o.root, staticRoot: o.staticRoot, discovery: o.discovery });
        console.log(JSON.stringify(service.listSources().map((s) => s.id)));
        service.dispose();`;
    const file = path.join(path.dirname(options.hiddenFile), 'restart-probe.mjs');
    fs.writeFileSync(file, script);
    const result = spawnSync(process.execPath, [...process.execArgv, file], { encoding: 'utf8' });
    if (result.status !== 0) { throw new Error(result.stderr); }
    return JSON.parse(result.stdout.trim().split('\n').pop());
}

export default {
    id: 'agent-flow-session-list',
    title: "Agent Flow: the scene's session list follows the IDE chats and the project's Claude Code sessions",
    layer: 'agent-flow',
    issues: [557, 321],
    async run({ evidence }) {
        const project = new DemoProject(scratchDir('sessions'));
        const configDir = path.join(project.base, 'home', '.claude');
        const hiddenFile = path.join(project.base, 'profile', 'agent-sessions', 'agent-flow-hidden-sessions.json');
        const discovery = { home: path.join(project.base, 'home'), claudeConfigDir: configDir };
        const replay = await replayIdeChat(project, [...acp.user('Read the README'), ...acp.read('r1', project.abs('README.md'), project.read('README.md')), ...acp.turnEnd()], { discovery, hiddenFile });
        const { service, feed, info, sourceId, modules } = replay;
        const encoded = modules.encodeClaudeProjectDir(path.resolve(project.root));
        // Claude Code keeps its own transcript of the IDE chat under the agent session id...
        const agentSessionId = '7b0f7c7e-1d7e-4f4e-9a8e-acce97a2c557';
        writeClaudeTranscript(configDir, encoded, project.root, agentSessionId, 'Read the README');
        feed.onEvent(info, { type: 'agent-session', agentSessionId });
        // ...and a separate Claude Code session runs in a terminal of the project right now (#321).
        const terminalSessionId = '3c9d2b1a-0000-4a4a-8b8b-acce97a2c321';
        writeClaudeTranscript(configDir, encoded, project.root, terminalSessionId, 'Explain the reports service');

        const ids = () => service.listSources().map((source) => source.id);
        const revisions = [];
        service.onEntity((entity) => revisions.push(entity.sourcesRevision ?? 0));

        await evidence.check('The IDE chat is listed once: its own Claude Code transcript is not listed a second time', () => {
            const list = ids();
            assert.ok(list.includes(sourceId), 'the IDE chat is listed');
            assert.ok(!list.includes(`claude-code:${agentSessionId}`), 'its Claude Code transcript is covered by the chat');
            return list;
        }, { issues: [557] });
        await evidence.check('A Claude Code session started in a terminal of the project is listed, and as LIVE', () => {
            const summary = service.listSources().find((source) => source.id === `claude-code:${terminalSessionId}`);
            assert.ok(summary, 'listed');
            assert.equal(summary.live, true, 'its transcript was written just now');
            return summary;
        }, { issues: [321] });

        const before = Math.max(0, ...revisions);
        feed.forget(info.state.id, agentSessionId);
        await new Promise((resolve) => setTimeout(resolve, 200));
        await evidence.check('Deleting the chat in the IDE bumps the scene entity (sourcesRevision): the list refreshes without a Refresh click', () => {
            assert.ok(Math.max(0, ...revisions) > before, `sourcesRevision ${before} -> ${Math.max(0, ...revisions)}`);
        }, { issues: [557] });
        await evidence.check('After the delete neither the chat nor its Claude Code transcript is listed; the terminal session still is', () => {
            const list = ids();
            assert.ok(!list.includes(sourceId));
            assert.ok(!list.includes(`claude-code:${agentSessionId}`));
            assert.ok(list.includes(`claude-code:${terminalSessionId}`));
            return list;
        }, { issues: [557] });
        await evidence.check('The hidden transcript is persisted and stays hidden after an IDE restart (a fresh Node process, as the restarted sidecar)', async () => {
            await new Promise((resolve) => setTimeout(resolve, 300));
            assert.deepEqual(JSON.parse(fs.readFileSync(hiddenFile, 'utf8')), [agentSessionId]);
            const listed = restartedSourceIds({ root: project.root, staticRoot: project.staticRoot, discovery, hiddenFile });
            assert.ok(!listed.includes(`claude-code:${agentSessionId}`), `listed after restart: ${listed}`);
            assert.ok(listed.includes(`claude-code:${terminalSessionId}`));
            return listed;
        }, { issues: [557] });
        evidence.needsHuman('Launching the real `claude` CLI in the IDE terminal and seeing LIVE in the picker', 'needs a signed-in Claude Code; the check above writes the transcript Claude Code would write', { issues: [321] });
        evidence.needsHuman('Codex rollouts as a source', 'covered by unit tests (agentFlowCore.test.cjs), not by this scenario', { issues: [321] });
        service.dispose();
        feed.dispose();
    },
};
