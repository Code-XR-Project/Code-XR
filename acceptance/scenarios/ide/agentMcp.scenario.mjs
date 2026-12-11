// #824: the person's MCP servers reach a coding agent's chat. A scripted ACP
// agent (acceptance/lib/agentMcpFakeAgent.mjs, saved as a custom agent through
// the IDE's own consent dialog) records the `mcpServers` it receives in
// session/new. Two MCP servers are saved through the real API (the local one
// confirmed in the native dialog, its env value and the remote token going to
// the OS secret store), turned on for the agent, and a chat is started.
// Everything on the IDE's side is the product; no real MCP server runs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import {
    CRASH_HOOK, assertUnitTests, clickInWindow, dialogWindows, launchIsolated, skipLaunchAnimation, sleep, waitAnalysisReady,
} from '../../lib/overnightHelpers.mjs';

const FAKE_AGENT = path.join(path.dirname(CRASH_HOOK), 'agentMcpFakeAgent.mjs');

/** Waits for a native dialog by title and presses its first button (Save / Allow). */
async function approve(ide, title) {
    let dialog;
    for (let i = 0; i < 40 && !(dialog = dialogWindows(ide).find((window) => window.name === title)); i += 1) { await sleep(250); }
    assert.ok(dialog, `no "${title}" dialog`);
    clickInWindow(ide, dialog.id, 0.25, 16);
}

/** Starts a save in the page and returns a getter for its result (the save may wait on a native dialog). */
async function start(ide, slot, kind, input) {
    await ide.exec((name, what, value) => {
        window[name] = null;
        const call = what === 'agent' ? window.codexr.agentSessions.saveCustomAgent(value) : window.codexr.agents.saveMcpServer(value);
        call.then((result) => { window[name] = { value: result }; }, (error) => { window[name] = { error: String(error) }; });
        return true;
    }, slot, kind, input);
    return () => ide.waitFor((name) => window[name], { timeout: 15000, what: slot, args: [slot] });
}

export default {
    id: 'ide-agent-mcp',
    title: 'IDE: the MCP servers turned on for a coding agent reach its chat in session/new',
    layer: 'ide',
    issues: [824],
    manual: [
        { name: 'Claude Code, Codex and Gemini CLI themselves start the passed servers', why: 'no agent accounts here; the scripted ACP agent receives the same session/new the real adapters do', issues: [824] },
        { name: 'The picker mounted in each agent card of Connectors', why: 'the Connectors page (#762) is not merged yet; the module is exposed and unit-tested', issues: [824] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const record = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-agent-mcp-')), 'sessions.jsonl');
        const { ide } = await launchIsolated();
        try {
            await waitAnalysisReady(ide);
            await skipLaunchAnimation(ide);
            await ide.trustFolder();
            await ide.exec(() => document.querySelectorAll('.notification-close').forEach((button) => button.click()));

            const addAgent = async (name, mode) => {
                const done = await start(ide, `__agent_${mode}`, 'agent',
                    { name, command: process.execPath, args: [FAKE_AGENT, record, mode], description: 'Acceptance: records the MCP servers it receives' });
                await approve(ide, 'Add coding agent');
                const result = await done();
                assert.ok(result.value?.ref, JSON.stringify(result));
                return result.value.ref;
            };
            const httpAgent = await addAgent('MCP agent (http)', 'http');
            const stdioAgent = await addAgent('MCP agent (stdio only)', 'stdio');

            // The person's servers: a local one (confirmed natively) and a remote one with a token.
            const local = await start(ide, '__local', 'mcp',
                { name: 'Docs search', transport: 'stdio', command: 'docs-search-mcp', args: ['--stdio'], env: { DOCS_API_KEY: 'docs_fake_secret_824' }, enabled: false });
            await approve(ide, 'Add MCP server');
            const localServer = (await local()).value;
            assert.ok(localServer?.id, 'the local server was saved');
            const remoteServer = (await (await start(ide, '__remote', 'mcp',
                { name: 'Linear', transport: 'http', url: 'https://mcp.linear.app/mcp', token: 'lin_fake_token_824', enabled: false }))()).value;
            assert.ok(remoteServer?.id, 'the remote server was saved');

            await evidence.check('Before its first chat the picker view lists both servers off, the remote one as "unknown", and carries no secret', async () => {
                const view = await ide.exec((ref) => window.codexr.agents.agentMcpServers(ref), httpAgent);
                assert.equal(view.capabilities, null);
                assert.deepEqual(view.servers.map((server) => [server.name, server.chosen, server.unsupported ?? null]), [['Docs search', false, null], ['Linear', false, 'http-unknown']]);
                const text = JSON.stringify(view);
                assert.ok(!text.includes('docs_fake_secret_824') && !text.includes('lin_fake_token_824'));
                return view.servers.map((server) => `${server.name}: ${server.unsupported ?? 'ok'}`);
            });

            for (const ref of [httpAgent, stdioAgent]) {
                for (const server of [localServer, remoteServer]) {
                    await ide.exec((agentRef, id) => window.codexr.agents.setAgentMcpServer(agentRef, id, true), ref, server.id);
                }
            }

            const chat = async (ref) => {
                const session = await ide.exec((agentRef) => window.codexr.agentSessions.create(agentRef), ref);
                await ide.exec((id) => window.codexr.agentSessions.prompt(id, 'Which MCP servers do you have?', []), session.id);
                for (let i = 0; i < 60; i += 1) {
                    const lines = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
                    if (lines.length > 0) { return lines; }
                    await sleep(250);
                }
                throw new Error('the agent recorded no session/new');
            };

            await evidence.check('An agent that takes http gets Code-XR, the local server with its env value and the remote one with its bearer header', async () => {
                const lines = await chat(httpAgent);
                const servers = lines.at(-1).mcpServers;
                assert.deepEqual(servers.map((server) => server.name), ['code-xr', 'docs-search', 'linear']);
                const docs = servers[1];
                assert.equal(docs.command, 'docs-search-mcp');
                assert.deepEqual(docs.args, ['--stdio']);
                assert.deepEqual(docs.env, [{ name: 'DOCS_API_KEY', value: 'docs_fake_secret_824' }]);
                assert.deepEqual(servers[2], { type: 'http', name: 'linear', url: 'https://mcp.linear.app/mcp', headers: [{ name: 'Authorization', value: 'Bearer lin_fake_token_824' }] });
                return servers.map((server) => `${server.name}${server.type ? ` (${server.type})` : ''}`);
            }, { issues: [824] });

            await evidence.check('An agent without mcpCapabilities.http gets the local server only, and the picker then says why', async () => {
                const before = fs.readFileSync(record, 'utf8').trim().split('\n').length;
                let lines;
                const session = await ide.exec((agentRef) => window.codexr.agentSessions.create(agentRef), stdioAgent);
                await ide.exec((id) => window.codexr.agentSessions.prompt(id, 'Which MCP servers do you have?', []), session.id);
                for (let i = 0; i < 60 && (lines = fs.readFileSync(record, 'utf8').trim().split('\n')).length <= before; i += 1) { await sleep(250); }
                const servers = JSON.parse(lines.at(-1)).mcpServers;
                assert.deepEqual(servers.map((server) => server.name), ['code-xr', 'docs-search']);
                const view = await ide.exec((ref) => window.codexr.agents.agentMcpServers(ref), stdioAgent);
                assert.deepEqual(view.capabilities, { http: false, sse: false });
                assert.equal(view.servers.find((server) => server.name === 'Linear')?.unsupported, 'http-unsupported');
                return servers.map((server) => server.name);
            }, { issues: [824] });

            await evidence.check('Spec building, capability checks, the per-agent choice and session/new wiring are unit-tested', () => assertUnitTests(['agentMcp', 'agentSessions']));
        } finally {
            await ide.close();
        }
    },
};
