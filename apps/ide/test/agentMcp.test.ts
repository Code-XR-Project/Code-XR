// #824: the person's MCP servers for coding agents (Claude Code, Codex,
// Gemini CLI): the ACP spec of each server, the capability checks, the
// per-agent choice, the registry resolving secrets in the main process, and
// the chat start passing them in session/new after the IDE's own server.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { KeyVault, type SecretCipher } from '../src/main/agents/keyVault.ts';
import { McpRegistry } from '../src/main/agents/mcp/mcpRegistry.ts';
import { acpServerName, acpServerSpec, capabilitiesOf, unsupportedReason } from '../src/main/agents/mcp/acpMcpSpec.ts';
import { AgentMcpSelection, checkedRef } from '../src/main/agents/mcp/agentMcpSelection.ts';
import { agentMcpSpecs, agentMcpView } from '../src/main/agents/mcp/agentMcpServers.ts';
import { switchUsable, unsupportedText } from '../src/renderer/connectors/agentMcpPickerModel.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-agent-mcp-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

const cipher: SecretCipher = {
    isAvailable: () => true,
    backend: () => 'gnome_libsecret',
    encrypt: (plain) => Buffer.from(Buffer.from(plain, 'utf8').map((byte) => byte ^ 0x55)),
    decrypt: (data) => Buffer.from(data.map((byte) => byte ^ 0x55)).toString('utf8'),
};

const HTTP = { http: true, sse: false };
const STDIO_ONLY = { http: false, sse: false };

describe('ACP MCP server specs (#824)', () => {
    it('reads mcpCapabilities defensively', () => {
        assert.deepEqual(capabilitiesOf({ mcpCapabilities: { http: true, sse: false } }), { http: true, sse: false });
        assert.deepEqual(capabilitiesOf({ mcpCapabilities: { http: 'yes' } }), STDIO_ONLY);
        assert.deepEqual(capabilitiesOf({}), STDIO_ONLY);
        assert.deepEqual(capabilitiesOf(null), STDIO_ONLY);
        assert.deepEqual(capabilitiesOf(undefined), STDIO_ONLY);
    });

    it('stdio always fits; http only for an agent that advertises it, unknown before its first chat', () => {
        assert.equal(unsupportedReason('stdio', STDIO_ONLY), null);
        assert.equal(unsupportedReason('stdio', null), null);
        assert.equal(unsupportedReason('http', HTTP), null);
        assert.equal(unsupportedReason('http', STDIO_ONLY), 'http-unsupported');
        assert.equal(unsupportedReason('http', null), 'http-unknown');
    });

    it('builds a stdio spec with env pairs and an http spec with the bearer header', () => {
        const stdio = acpServerSpec({ slug: 'notion', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'], url: '' }, { env: { NOTION_TOKEN: 'ntn_x' } }, STDIO_ONLY);
        assert.deepEqual(stdio, { ok: true, spec: { name: 'notion', command: 'npx', args: ['-y', 'pkg'], env: [{ name: 'NOTION_TOKEN', value: 'ntn_x' }] } });
        const http = acpServerSpec({ slug: 'linear', transport: 'http', command: '', args: [], url: 'https://mcp.linear.app/mcp' }, { env: {}, token: 'lin_tok' }, HTTP);
        assert.deepEqual(http, { ok: true, spec: { type: 'http', name: 'linear', url: 'https://mcp.linear.app/mcp', headers: [{ name: 'Authorization', value: 'Bearer lin_tok' }] } });
        const noToken = acpServerSpec({ slug: 'figma', transport: 'http', command: '', args: [], url: 'http://127.0.0.1:3845/mcp' }, { env: {} }, HTTP);
        assert.ok(noToken.ok && 'headers' in noToken.spec && noToken.spec.headers.length === 0);
        assert.deepEqual(acpServerSpec({ slug: 'linear', transport: 'http', command: '', args: [], url: 'https://x' }, { env: {}, token: 't' }, STDIO_ONLY), { ok: false, reason: 'http-unsupported' });
    });

    it('never names a server like the IDE\'s own or like another one', () => {
        assert.equal(acpServerName('code-xr', []), 'code-xr-2');
        assert.equal(acpServerName('git', ['git']), 'git-2');
        assert.equal(acpServerName('git', ['git', 'git-2']), 'git-3');
        assert.equal(acpServerName('memory', ['code-xr']), 'memory');
    });
});

describe('Per-agent MCP choice (#824)', () => {
    it('is off by default, keeps the order, forgets removed servers and remembers capabilities', async () => {
        const selection = new AgentMcpSelection(new JsonKeyValueStore(path.join(base, 'selection.json')));
        assert.deepEqual(selection.serversOf('acp:claude-code'), []);
        assert.equal(selection.capabilitiesOf('acp:claude-code'), null);
        await selection.set('acp:claude-code', 'b', true);
        await selection.set('acp:claude-code', 'a', true);
        await selection.set('acp:claude-code', 'a', true);
        await selection.set('acp:codex', 'a', true);
        assert.deepEqual(selection.serversOf('acp:claude-code'), ['b', 'a']);
        await selection.set('acp:claude-code', 'b', false);
        assert.deepEqual(selection.serversOf('acp:claude-code'), ['a']);
        await selection.forgetServer('a');
        assert.deepEqual(selection.serversOf('acp:claude-code'), []);
        assert.deepEqual(selection.serversOf('acp:codex'), []);
        await selection.recordCapabilities('acp:codex', HTTP);
        assert.deepEqual(new AgentMcpSelection(new JsonKeyValueStore(path.join(base, 'selection.json'))).capabilitiesOf('acp:codex'), HTTP, 'kept on disk');
        await assert.rejects(selection.set('acp:x', 'a', 'yes'), /Invalid MCP server choice/);
        await assert.rejects(selection.set('<script>', 'a', true), /Invalid agent/);
        assert.throws(() => checkedRef(42), /Invalid agent/);
    });
});

describe('Registry: the chosen servers resolved for a chat, secrets in the main process only (#824)', () => {
    const make = async (name: string) => {
        const registry = new McpRegistry({
            store: new JsonKeyValueStore(path.join(base, `${name}.json`)),
            vault: new KeyVault(path.join(base, `${name}-keys.json`), cipher),
            cwd: base,
            env: {},
            confirmCommands: () => Promise.resolve(true),
        });
        const stdio = await registry.save({ name: 'Notion', transport: 'stdio', command: 'npx', args: ['-y', '@notionhq/notion-mcp-server'], env: { NOTION_TOKEN: 'ntn_secret_value', UNSET_ONE: '' }, enabled: false });
        const remote = await registry.save({ name: 'Linear', transport: 'http', url: 'https://mcp.linear.app/mcp', token: 'lin_secret_token', enabled: false });
        const selection = new AgentMcpSelection(new JsonKeyValueStore(path.join(base, `${name}-selection.json`)));
        return { registry, stdio, remote, selection };
    };

    it('passes stdio with its env values and http with its token to an agent that takes http', async () => {
        const { registry, stdio, remote, selection } = await make('resolve-http');
        await selection.set('acp:gemini', stdio.id, true);
        await selection.set('acp:gemini', remote.id, true);
        const logged: string[] = [];
        const specs = await agentMcpSpecs(registry, selection, 'acp:gemini', HTTP, ['code-xr'], (line) => logged.push(line));
        assert.deepEqual(specs, [
            { name: 'notion', command: 'npx', args: ['-y', '@notionhq/notion-mcp-server'], env: [{ name: 'NOTION_TOKEN', value: 'ntn_secret_value' }] },
            { type: 'http', name: 'linear', url: 'https://mcp.linear.app/mcp', headers: [{ name: 'Authorization', value: 'Bearer lin_secret_token' }] },
        ]);
        assert.deepEqual(logged, []);
        assert.deepEqual(selection.capabilitiesOf('acp:gemini'), HTTP, 'what the agent advertised is remembered for the picker');
    });

    it('skips a remote server for an agent without mcpCapabilities.http, and says so in the log', async () => {
        const { registry, stdio, remote, selection } = await make('resolve-stdio');
        await selection.set('acp:claude-code', remote.id, true);
        await selection.set('acp:claude-code', stdio.id, true);
        const logged: string[] = [];
        const specs = await agentMcpSpecs(registry, selection, 'acp:claude-code', STDIO_ONLY, ['code-xr'], (line) => logged.push(line));
        assert.deepEqual(specs.map((spec) => spec.name), ['notion']);
        assert.match(logged[0] ?? '', /"Linear" not passed to acp:claude-code: http-unsupported/);
        assert.doesNotMatch(logged.join('\n'), /lin_secret_token/);
    });

    it('gives nothing to an agent with nothing chosen, and drops a removed server', async () => {
        const { registry, stdio, selection } = await make('resolve-none');
        assert.deepEqual(await agentMcpSpecs(registry, selection, 'acp:codex', HTTP, ['code-xr']), []);
        await selection.set('acp:codex', stdio.id, true);
        await registry.remove(stdio.id);
        const result = registry.acpServers(selection.serversOf('acp:codex'), HTTP);
        assert.deepEqual(result.specs, []);
        assert.equal(result.skipped[0]?.reason, 'missing');
    });

    it('shows the picker every server with its state and no secret', async () => {
        const { registry, stdio, remote, selection } = await make('view');
        await registry.setToolEnabled(stdio.id, null, false);
        await selection.set('acp:claude-code', stdio.id, true);
        const before = agentMcpView(registry, selection, 'acp:claude-code');
        assert.equal(before.capabilities, null);
        const byId = Object.fromEntries(before.servers.map((server) => [server.id, server]));
        assert.equal(byId[stdio.id]?.chosen, true);
        assert.equal(byId[stdio.id]?.unsupported, undefined);
        assert.equal(byId[remote.id]?.chosen, false);
        assert.equal(byId[remote.id]?.unsupported, 'http-unknown');
        assert.equal(byId[remote.id]?.target, 'https://mcp.linear.app/mcp');
        const text = JSON.stringify(before);
        assert.ok(!text.includes('ntn_secret_value') && !text.includes('lin_secret_token'), 'the view carries no secret');
        await selection.recordCapabilities('acp:claude-code', STDIO_ONLY);
        const after = agentMcpView(registry, selection, 'acp:claude-code');
        assert.equal(after.servers.find((server) => server.id === remote.id)?.unsupported, 'http-unsupported');
    });

    it('the picker: an unsupported server cannot be turned on, but one already on can be turned off', () => {
        const server = { id: 'a', name: 'Linear', transport: 'http' as const, target: 'https://x', chosen: false, disabledTools: 0 };
        assert.equal(switchUsable({ ...server, unsupported: 'http-unsupported' }), false);
        assert.equal(switchUsable({ ...server, unsupported: 'http-unsupported', chosen: true }), true);
        assert.equal(switchUsable({ ...server, unsupported: 'http-unknown' }), true);
        assert.match(unsupportedText('http-unsupported') ?? '', /does not take remote MCP servers/);
        assert.equal(unsupportedText(undefined), null);
    });
});
