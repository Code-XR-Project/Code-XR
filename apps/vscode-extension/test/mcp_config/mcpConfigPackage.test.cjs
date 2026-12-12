// #709: the shared MCP configuration package (packages/mcp-config), as the
// extension will use it: the catalogue, the parser of pasted mcpServers /
// mcp.json, and the VS Code mcp.json snippet that keeps secrets in VS Code's
// secret storage. The package is plain JavaScript with ES module syntax and
// hand-written declarations (like packages/user-preferences); Node loads it
// with require(), tsc reads the .d.ts and webpack bundles the .js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.resolve(__dirname, '..', '..', '..', '..', 'packages', 'mcp-config', 'src');
const { MCP_CATALOG, catalogEntry, resolveCatalogEntry, searchCatalog, argPlaceholders } = require(path.join(SRC, 'catalog.js'));
const { parseMcpConfig } = require(path.join(SRC, 'importConfig.js'));
const { vsCodeSnippet, addToVsCodeMcpJson, vsCodeMcpJsonNames } = require(path.join(SRC, 'vscodeConfig.js'));

test('mcp-config imports nothing outside itself (no vscode, no Node)', () => {
    for (const file of fs.readdirSync(SRC)) {
        const source = fs.readFileSync(path.join(SRC, file), 'utf8');
        const specifiers = [...source.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((match) => match[1]);
        assert.ok(specifiers.every((specifier) => specifier.startsWith('./')), `${file}: ${specifiers.join(', ')}`);
    }
});

test('the catalogue has unique ids and well-formed entries', () => {
    assert.ok(MCP_CATALOG.length >= 15);
    assert.equal(new Set(MCP_CATALOG.map((entry) => entry.id)).size, MCP_CATALOG.length);
    for (const entry of MCP_CATALOG) {
        assert.match(entry.monogram, /^[A-Z0-9]{2}$/, entry.id);
        assert.match(entry.docsUrl, /^https:\/\//, entry.id);
        assert.ok(entry.transport === 'stdio' ? entry.command && entry.args : entry.url, entry.id);
        assert.deepEqual(argPlaceholders(entry.args || []).sort(), entry.inputs.filter((input) => input.kind === 'arg').map((input) => input.key).sort(), entry.id);
    }
    assert.deepEqual(searchCatalog('notion').map((entry) => entry.id), ['notion']);
    assert.deepEqual(resolveCatalogEntry(catalogEntry('git'), { repository: '/r' }).draft.args, ['mcp-server-git', '--repository', '/r']);
});

test('pasted Claude Desktop and VS Code configurations are read, with problems explained', () => {
    const claude = parseMcpConfig('{ "mcpServers": { "memory": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"] }, }, }');
    assert.equal(claude.format, 'mcpServers');
    assert.equal(claude.entries[0].importable, true);
    const code = parseMcpConfig(JSON.stringify({ servers: { old: { type: 'sse', url: 'https://x/sse' }, gh: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' } } }), [{ name: 'GH' }]);
    assert.equal(code.entries[0].problems[0].code, 'unsupported-transport');
    assert.equal(code.entries[1].duplicateOf, 'GH');
});

test('a catalogue entry becomes an mcp.json server whose secrets VS Code asks for', () => {
    const snippet = vsCodeSnippet(catalogEntry('sentry'));
    assert.deepEqual(snippet.server.env, { SENTRY_ACCESS_TOKEN: '${input:sentry-sentry-access-token}', SENTRY_HOST: '${input:sentry-sentry-host}' });
    assert.equal(snippet.inputs[0].password, true);
    assert.equal(snippet.inputs[1].password, undefined);
    const text = addToVsCodeMcpJson('{\n\t"servers": { "sentry": {} }\n}', vsCodeSnippet(catalogEntry('sentry'), vsCodeMcpJsonNames('{ "servers": { "sentry": {} } }').servers));
    assert.deepEqual(Object.keys(JSON.parse(text).servers), ['sentry', 'sentry-2']);
});
