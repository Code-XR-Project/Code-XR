// #709: the shared MCP configuration package (packages/mcp-config): the
// curated catalogue, the parser for pasted mcpServers / mcp.json JSON and the
// VS Code mcp.json snippet. Pure: no host import, so the extension uses it as is.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { argPlaceholders, catalogEntry, MCP_CATALOG, MCP_CATALOG_CATEGORIES, resolveCatalogEntry, searchCatalog } from '@codexr/mcp-config/catalog.js';
import { isAcceptableUrl, parseMcpConfig, suggestServerName } from '@codexr/mcp-config/importConfig.js';
import { parseJsonc, stripJsonc } from '@codexr/mcp-config/jsonc.js';
import { addToVsCodeMcpJson, vsCodeMcpJsonNames, vsCodeSnippet } from '@codexr/mcp-config/vscodeConfig.js';

const PACKAGE_SRC = path.join(import.meta.dirname, '..', '..', '..', 'packages', 'mcp-config', 'src');

describe('mcp-config: the package stays host-neutral', () => {
    it('imports nothing but its own modules', () => {
        for (const file of fs.readdirSync(PACKAGE_SRC)) {
            const source = fs.readFileSync(path.join(PACKAGE_SRC, file), 'utf8');
            const imports = [...source.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((match) => match[1] ?? '');
            assert.ok(imports.every((specifier) => specifier.startsWith('./')), `${file} imports ${imports.join(', ')}`);
        }
    });
});

describe('mcp-config: catalogue', () => {
    it('has the servers the story names, with unique ids and monograms', () => {
        for (const id of ['github', 'filesystem', 'playwright', 'context7', 'fetch', 'git', 'memory', 'sequential-thinking', 'postgres', 'sqlite', 'sentry', 'linear', 'figma', 'notion', 'brave-search']) {
            assert.ok(catalogEntry(id), `${id} missing`);
        }
        assert.ok(MCP_CATALOG.length >= 15);
        assert.equal(new Set(MCP_CATALOG.map((entry) => entry.id)).size, MCP_CATALOG.length);
        assert.equal(new Set(MCP_CATALOG.map((entry) => entry.monogram)).size, MCP_CATALOG.length);
    });

    it('keeps every entry well formed', () => {
        for (const entry of MCP_CATALOG) {
            const where = entry.id;
            assert.match(entry.id, /^[a-z0-9-]+$/, where);
            assert.match(entry.monogram, /^[A-Z0-9]{2}$/, where);
            assert.ok(entry.name && entry.publisher, where);
            assert.ok(entry.description.en.length > 10 && entry.description.es.length > 10, where);
            assert.doesNotMatch(entry.description.es + (entry.note?.es ?? ''), /…/, `${where}: no ellipsis character in Spanish`);
            assert.ok((MCP_CATALOG_CATEGORIES as readonly string[]).includes(entry.category), where);
            assert.match(entry.docsUrl, /^https:\/\//, where);
            if (entry.transport === 'stdio') {
                assert.ok(entry.command && entry.args, where);
                assert.equal(entry.url, undefined, where);
                assert.ok(entry.runtime === 'node' ? entry.command === 'npx' : entry.runtime === 'python' ? entry.command === 'uvx' : true, `${where}: runtime matches the launcher`);
                assert.ok(entry.inputs.every((input) => input.kind !== 'token'), `${where}: a local command takes no bearer token`);
            } else {
                assert.ok(entry.url && isAcceptableUrl(entry.url), where);
                assert.equal(entry.command, undefined, where);
                assert.ok(entry.inputs.every((input) => input.kind === 'token'), `${where}: a URL server only takes a token`);
            }
            const placeholders = argPlaceholders(entry.args ?? []);
            assert.deepEqual(placeholders.sort(), entry.inputs.filter((input) => input.kind === 'arg').map((input) => input.key).sort(), `${where}: every arg placeholder has its input`);
            for (const input of entry.inputs) {
                if (input.kind === 'env') {
                    assert.match(input.key, /^[A-Z_][A-Z0-9_]*$/, where);
                }
                assert.ok(input.label.en && input.label.es, where);
            }
            assert.equal(new Set(entry.inputs.map((input) => input.key)).size, entry.inputs.length, where);
        }
    });

    it('searches by words and category', () => {
        assert.deepEqual(searchCatalog('github').map((entry) => entry.id), ['github']);
        assert.ok(searchCatalog('').length === MCP_CATALOG.length);
        assert.ok(searchCatalog('', 'data').every((entry) => entry.category === 'data'));
        assert.deepEqual(searchCatalog('playwright browser').map((entry) => entry.id), ['playwright']);
        assert.deepEqual(searchCatalog('nothing-matches-this'), []);
        assert.ok(searchCatalog('base de datos').some((entry) => entry.id === 'postgres'), 'Spanish descriptions are searched too');
    });

    it('fills an entry: arguments, secret env, token, and reports what is missing', () => {
        const filesystem = catalogEntry('filesystem');
        assert.ok(filesystem);
        const empty = resolveCatalogEntry(filesystem, {});
        assert.deepEqual(empty.missing, ['folder']);
        const filled = resolveCatalogEntry(filesystem, { folder: ' /home/me/my project ' });
        assert.deepEqual(filled.missing, []);
        assert.deepEqual(filled.draft.args, ['-y', '@modelcontextprotocol/server-filesystem', '/home/me/my project']);

        const sentry = catalogEntry('sentry');
        assert.ok(sentry);
        const resolved = resolveCatalogEntry(sentry, { SENTRY_ACCESS_TOKEN: 'sntryu_1' });
        assert.deepEqual(resolved.draft.env, { SENTRY_ACCESS_TOKEN: 'sntryu_1' }, 'an empty optional variable is left out');

        const github = catalogEntry('github');
        assert.ok(github);
        assert.deepEqual(resolveCatalogEntry(github, {}).missing, ['token']);
        assert.equal(resolveCatalogEntry(github, { token: 'ghp_x' }).draft.token, 'ghp_x');
    });
});

describe('mcp-config: lenient JSON', () => {
    it('drops comments and trailing commas, never inside strings', () => {
        assert.equal(stripJsonc('{"a": "x // y", /* c */ "b": [1, 2,], // end\n}').replace(/\s+/g, ''), '{"a":"x//y","b":[1,2]}');
        assert.deepEqual(parseJsonc('{"url": "https://a/*b*/c",}'), { ok: true, value: { url: 'https://a/*b*/c' } });
        assert.deepEqual(parseJsonc('{"s": "quote \\" , }"}'), { ok: true, value: { s: 'quote " , }' } });
    });

    it('reads a fragment copied without its braces', () => {
        assert.deepEqual(parseJsonc('"memory": { "command": "npx" },'), { ok: true, value: { memory: { command: 'npx' } } });
    });

    it('says why text is not JSON', () => {
        const result = parseJsonc('{ nope');
        assert.equal(result.ok, false);
        assert.match(result.ok ? '' : result.error, /Not valid JSON/);
        assert.equal(parseJsonc('   ').ok, false);
    });
});

describe('mcp-config: importing pasted configuration', () => {
    it('reads Claude Desktop / Cursor mcpServers, with env values for the secret store', () => {
        const result = parseMcpConfig(`{
            // Claude Desktop
            "mcpServers": {
                "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] },
                "brave": { "command": "npx", "args": ["-y", "@brave/brave-search-mcp-server"], "env": { "BRAVE_API_KEY": "BSA-123" } },
                "linear": { "url": "https://mcp.linear.app/mcp", "headers": { "Authorization": "Bearer lin_api_1" } },
            }
        }`);
        assert.equal(result.format, 'mcpServers');
        assert.deepEqual(result.entries.map((entry) => [entry.key, entry.importable]), [['filesystem', true], ['brave', true], ['linear', true]]);
        assert.deepEqual(result.entries[1]?.server?.env, { BRAVE_API_KEY: 'BSA-123' });
        assert.equal(result.entries[2]?.server?.transport, 'http');
        assert.equal(result.entries[2]?.server?.token, 'lin_api_1');
        assert.deepEqual(result.entries[0]?.problems, []);
    });

    it('reads VS Code mcp.json servers with types, and flags what it cannot import', () => {
        const result = parseMcpConfig(JSON.stringify({
            inputs: [{ type: 'promptString', id: 'key', password: true }],
            servers: {
                github: { type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${input:key}' } },
                legacy: { type: 'sse', url: 'https://example.com/sse' },
                local: { type: 'stdio', command: 'uvx', args: ['mcp-server-git'], env: { TOKEN: '${input:key}', HOME_DIR: '${env:HOME}' }, cwd: '${workspaceFolder}' },
                folder: { type: 'stdio', command: 'npx', args: ['server', '${workspaceFolder}'] },
                ws: { type: 'websocket', url: 'wss://x' },
                plain: { type: 'http', url: 'http://example.com/mcp' },
            },
        }));
        assert.equal(result.format, 'servers');
        const byKey = Object.fromEntries(result.entries.map((entry) => [entry.key, entry]));
        assert.equal(byKey['github']?.importable, true);
        assert.equal(byKey['github']?.server?.token, undefined);
        assert.ok(byKey['github']?.problems.some((problem) => problem.code === 'placeholder' && problem.severity === 'warning'));
        assert.equal(byKey['legacy']?.importable, false);
        assert.equal(byKey['legacy']?.problems[0]?.code, 'unsupported-transport');
        assert.equal(byKey['local']?.importable, true);
        assert.deepEqual(byKey['local']?.server?.env, { TOKEN: '', HOME_DIR: '' }, 'placeholder values become empty, to fill in later');
        assert.ok(byKey['local']?.problems.some((problem) => problem.code === 'ignored-field' && problem.subject === 'cwd'));
        assert.equal(byKey['folder']?.importable, false);
        assert.equal(byKey['folder']?.problems[0]?.code, 'unresolved-placeholder');
        assert.equal(byKey['ws']?.problems[0]?.code, 'unsupported-transport');
        assert.equal(byKey['plain']?.problems[0]?.code, 'invalid-url');
    });

    it('reads a bare map, a single server and a disabled entry', () => {
        const bare = parseMcpConfig('{ "memory": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"], "disabled": true } }');
        assert.equal(bare.format, 'bare');
        assert.equal(bare.entries[0]?.server?.enabled, false);
        assert.equal(bare.entries[0]?.problems[0]?.code, 'disabled');
        assert.equal(bare.entries[0]?.importable, true);
        const single = parseMcpConfig('{ "command": "npx", "args": ["-y", "@modelcontextprotocol/server-sequential-thinking"] }');
        assert.equal(single.format, 'single');
        assert.equal(single.entries[0]?.key, 'sequential-thinking');
        assert.equal(suggestServerName({ command: 'npx', args: ['@playwright/mcp@latest'] }), 'playwright');
        assert.equal(suggestServerName({ url: 'https://mcp.linear.app/mcp' }), 'linear');
        assert.equal(suggestServerName({ command: 'uvx', args: ['mcp-server-fetch'] }), 'fetch');
    });

    it('skips duplicates of existing servers and within the paste', () => {
        const result = parseMcpConfig(JSON.stringify({
            mcpServers: {
                GitHub: { url: 'https://api.githubcopilot.com/mcp' },
                fs: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/a'] },
                'fs-again': { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/a'] },
                other: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/b'] },
            },
        }), [{ name: 'github', url: 'https://api.githubcopilot.com/mcp/' }]);
        const byKey = Object.fromEntries(result.entries.map((entry) => [entry.key, entry]));
        assert.equal(byKey['GitHub']?.importable, false);
        assert.equal(byKey['GitHub']?.duplicateOf, 'github');
        assert.equal(byKey['fs']?.importable, true);
        assert.equal(byKey['fs-again']?.importable, false);
        assert.equal(byKey['fs-again']?.duplicateOf, 'fs');
        assert.equal(byKey['other']?.importable, true);
    });

    it('explains text that is not a configuration', () => {
        assert.match(parseMcpConfig('[1, 2]').error ?? '', /Expected a JSON object/);
        assert.match(parseMcpConfig('{"editor.fontSize": 14}').error ?? '', /No MCP servers found/);
        assert.match(parseMcpConfig('{"mcpServers": {}}').error ?? '', /no servers/);
        assert.match(parseMcpConfig('{ "mcpServers": ').error ?? '', /Not valid JSON/);
        const broken = parseMcpConfig('{"mcpServers": {"x": "npx", "y": {"command": ""}, "z": {"command": "a", "args": "b"}}}');
        assert.deepEqual(broken.entries.map((entry) => entry.problems[0]?.code), ['invalid-entry', 'missing-command', 'invalid-entry']);
        assert.ok(broken.entries.every((entry) => !entry.importable));
    });

    it('caps the number of servers per import', () => {
        const map = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`s${index}`, { command: 'npx', args: [`pkg-${index}`] }]));
        const result = parseMcpConfig(JSON.stringify({ mcpServers: map }));
        assert.equal(result.entries.filter((entry) => entry.importable).length, 32);
        assert.equal(result.entries.length, 40);
    });
});

describe('mcp-config: VS Code mcp.json snippet', () => {
    it('asks VS Code for each secret through a password input, never writing it to the file', () => {
        const brave = catalogEntry('brave-search');
        assert.ok(brave);
        const snippet = vsCodeSnippet(brave);
        assert.equal(snippet.name, 'brave-search');
        assert.deepEqual(snippet.server, { type: 'stdio', command: 'npx', args: ['-y', '@brave/brave-search-mcp-server', '--transport', 'stdio'], env: { BRAVE_API_KEY: '${input:brave-search-brave-api-key}' } });
        assert.deepEqual(snippet.inputs, [{ type: 'promptString', id: 'brave-search-brave-api-key', description: 'Brave Search: API key', password: true }]);

        const github = catalogEntry('github');
        assert.ok(github);
        const remote = vsCodeSnippet(github, ['github']);
        assert.equal(remote.name, 'github-2');
        assert.deepEqual(remote.server.headers, { Authorization: 'Bearer ${input:github-token}' });

        const filesystem = catalogEntry('filesystem');
        assert.ok(filesystem);
        assert.deepEqual(vsCodeSnippet(filesystem).server.args, ['-y', '@modelcontextprotocol/server-filesystem', '${input:filesystem-folder}']);
    });

    it('adds a snippet to an mcp.json, and refuses to rewrite one with comments', () => {
        const memory = catalogEntry('memory');
        const brave = catalogEntry('brave-search');
        assert.ok(memory && brave);
        const first = addToVsCodeMcpJson('', vsCodeSnippet(memory));
        assert.ok(first);
        assert.deepEqual(JSON.parse(first), { servers: { memory: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] } } });
        const second = addToVsCodeMcpJson(first, vsCodeSnippet(brave, vsCodeMcpJsonNames(first).servers));
        assert.ok(second);
        const parsed = JSON.parse(second) as { servers: Record<string, unknown>; inputs: unknown[] };
        assert.deepEqual(Object.keys(parsed.servers), ['memory', 'brave-search']);
        assert.equal(parsed.inputs.length, 1);
        assert.equal(addToVsCodeMcpJson('{ // mine\n "servers": {} }', vsCodeSnippet(memory)), null);
        assert.equal(addToVsCodeMcpJson('{ "url": "https://x//y" }', vsCodeSnippet(memory)) !== null, true, 'a // inside a string is not a comment');
        assert.deepEqual(vsCodeMcpJsonNames('{ // c\n "servers": { "a": {} }, "inputs": [{ "id": "k" }] }'), { servers: ['a'], inputs: ['k'] });
    });
});
