// #709: "Code-XR: Add MCP Server from Catalog…" (features/mcp-catalog). The
// flow is tested over plain fakes: the QuickPick rows, the insertion into the
// user's mcp.json as an unsaved edit, and every fallback to the untitled
// snippet. The vscode adapter is tested over the shared fakeVscode. Nothing
// here may write a file: the only change the command makes is an editor edit.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createFakeVscode, withFakeVscode } = require('../helpers/fakeVscode.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const OUT = path.join(projectRoot, 'out', 'features', 'mcp-catalog');
const { addMcpServerFromCatalog, OPEN_USER_MCP_JSON_COMMAND } = require(path.join(OUT, 'addMcpServerFromCatalog.js'));
const { CATEGORY_LABELS, catalogPicks, needsText, snippetDocument, SEPARATOR_KIND } = require(path.join(OUT, 'mcpCatalogPicks.js'));
const { MCP_CATALOG, MCP_CATALOG_CATEGORIES, catalogEntry } = require(path.join(projectRoot, '..', '..', 'packages', 'mcp-config', 'src', 'catalog.js'));
const { stripJsonc } = require(path.join(projectRoot, '..', '..', 'packages', 'mcp-config', 'src', 'jsonc.js'));

/** Plain deps that record what the flow did. `editorText` undefined: no mcp.json editor came up. */
function fakeDeps({ pick = 'github', hasMcp = true, editorText, editAccepted = true } = {}) {
    const calls = { picks: null, untitled: [], info: [], replaced: null, focus: null, opened: 0 };
    const deps = {
        async pick(items) {
            calls.picks = items;
            return items.find((item) => item.entryId === pick);
        },
        async hasCommand(id) {
            return hasMcp && id === OPEN_USER_MCP_JSON_COMMAND;
        },
        async openUserMcpJson() {
            calls.opened++;
            return editorText === undefined ? undefined : {
                text: editorText,
                async replace(text, focus) {
                    if (!editAccepted) {
                        return false;
                    }
                    calls.replaced = text;
                    calls.focus = focus;
                    return true;
                },
            };
        },
        async showUntitled(content) {
            calls.untitled.push(content);
        },
        info(message) {
            calls.info.push(message);
        },
    };
    return { deps, calls };
}

test('the QuickPick lists every catalogue server under its category separator, with what it needs', () => {
    const picks = catalogPicks();
    const servers = picks.filter((pick) => pick.kind !== SEPARATOR_KIND);
    assert.deepEqual(servers.map((pick) => pick.entryId).sort(), MCP_CATALOG.map((entry) => entry.id).sort());
    const separators = picks.filter((pick) => pick.kind === SEPARATOR_KIND).map((pick) => pick.label);
    assert.equal(separators.length, new Set(MCP_CATALOG.map((entry) => entry.category)).size);
    assert.equal(separators[0], 'Code', 'categories keep the catalogue order');
    assert.equal(picks[0].kind, SEPARATOR_KIND, 'the list opens with a separator');
    assert.ok(MCP_CATALOG_CATEGORIES.length >= separators.length);
    // Each server sits under its own category's separator.
    let current = null;
    for (const pick of picks) {
        if (pick.kind === SEPARATOR_KIND) {
            current = pick.label;
        } else {
            assert.equal(CATEGORY_LABELS[catalogEntry(pick.entryId).category], current, pick.entryId);
            assert.ok(pick.detail.includes('Needs '), pick.entryId);
        }
    }
    assert.equal(needsText(catalogEntry('sentry')), 'Needs Node.js (starts with npx); asks for User auth token (secret), Self-hosted host (optional)');
});

test('needsText names the runtime and the inputs, secrets marked', () => {
    assert.match(needsText(catalogEntry('memory')), /^Needs Node\.js \(starts with npx\)$/);
    assert.match(needsText(catalogEntry('time')), /^Needs uv \(starts with uvx\)$/);
    assert.match(needsText(catalogEntry('github')), /^Needs nothing local: it runs at the vendor; asks for .+\(secret\)/);
    assert.match(needsText(catalogEntry('figma')), /desktop app/);
});

test('cancelling the QuickPick changes nothing', async () => {
    const { deps, calls } = fakeDeps({ pick: 'none' });
    assert.deepEqual(await addMcpServerFromCatalog(deps), { kind: 'cancelled' });
    assert.equal(calls.opened, 0);
    assert.deepEqual(calls.untitled, []);
});

test('with MCP, the entry goes into the opened mcp.json as an unsaved edit, secrets as password inputs', async () => {
    const existing = '{\n\t"servers": {\n\t\t"github": { "type": "http", "url": "https://example.test/mcp" }\n\t},\n\t"inputs": [{ "type": "promptString", "id": "github-token", "description": "x" }]\n}\n';
    const { deps, calls } = fakeDeps({ pick: 'github', editorText: existing });
    const outcome = await addMcpServerFromCatalog(deps);
    assert.deepEqual(outcome, { kind: 'inserted', entryId: 'github', name: 'github-2' });
    const written = JSON.parse(calls.replaced);
    assert.deepEqual(Object.keys(written.servers), ['github', 'github-2'], 'the existing server is kept and the new name does not clash');
    assert.equal(written.servers['github-2'].type, 'http');
    assert.match(written.servers['github-2'].headers.Authorization, /^Bearer \$\{input:github-token-2\}$/);
    const input = written.inputs.find((entry) => entry.id === 'github-token-2');
    assert.equal(input.password, true);
    assert.equal(calls.focus, '"github-2": {');
    assert.equal(calls.untitled.length, 0);
    assert.match(calls.info[0], /Review it and save the file/);
});

test('an empty mcp.json gets a stdio server with its env inputs', async () => {
    const { deps, calls } = fakeDeps({ pick: 'notion', editorText: '' });
    assert.equal((await addMcpServerFromCatalog(deps)).kind, 'inserted');
    const written = JSON.parse(calls.replaced);
    assert.equal(written.servers.notion.command, 'npx');
    assert.match(written.servers.notion.env.NOTION_TOKEN, /^\$\{input:notion-notion-token\}$/);
    assert.ok(!calls.replaced.includes('ntn_'), 'no secret value is ever written');
});

test('without MCP in this VS Code, the snippet is shown in an untitled document and nothing is opened', async () => {
    const { deps, calls } = fakeDeps({ pick: 'playwright', hasMcp: false });
    assert.deepEqual(await addMcpServerFromCatalog(deps), { kind: 'snippet', entryId: 'playwright', reason: 'no-mcp' });
    assert.equal(calls.opened, 0);
    assert.equal(calls.untitled.length, 1);
    assert.match(calls.untitled[0], /^\/\/ Playwright as an MCP server/);
    assert.match(calls.untitled[0], /no MCP configuration command/);
    assert.deepEqual(JSON.parse(stripJsonc(calls.untitled[0])).servers.playwright.args, ['@playwright/mcp@latest']);
});

test('an mcp.json with comments is not rewritten: the snippet is shown, with names that do not clash', async () => {
    const commented = '{\n\t// mine\n\t"servers": { "time": { "command": "uvx", "args": ["mcp-server-time"] } }\n}\n';
    const { deps, calls } = fakeDeps({ pick: 'time', editorText: commented });
    assert.deepEqual(await addMcpServerFromCatalog(deps), { kind: 'snippet', entryId: 'time', reason: 'comments' });
    assert.equal(calls.replaced, null);
    assert.match(calls.untitled[0], /has comments/);
    assert.ok(JSON.parse(stripJsonc(calls.untitled[0])).servers['time-2']);
});

test('an mcp.json with only trailing commas is still rewritten (VS Code accepts them)', async () => {
    const { deps, calls } = fakeDeps({ pick: 'memory', editorText: '{\n\t"servers": {\n\t\t"a": { "command": "x", "args": [], },\n\t},\n}\n' });
    assert.equal((await addMcpServerFromCatalog(deps)).kind, 'inserted');
    assert.deepEqual(Object.keys(JSON.parse(calls.replaced).servers), ['a', 'memory']);
});

test('when no mcp.json editor comes up, or the edit is refused, the snippet is shown instead', async () => {
    const notOpened = fakeDeps({ pick: 'fetch' });
    assert.equal((await addMcpServerFromCatalog(notOpened.deps)).reason, 'not-opened');
    assert.match(notOpened.calls.untitled[0], /did not open its MCP configuration/);
    const refused = fakeDeps({ pick: 'fetch', editorText: '{}', editAccepted: false });
    assert.equal((await addMcpServerFromCatalog(refused.deps)).reason, 'not-opened');
    assert.equal(refused.calls.untitled.length, 1);
});

test('the snippet document explains where it goes and parses as JSONC', () => {
    const { vsCodeSnippet } = require(path.join(projectRoot, '..', '..', 'packages', 'mcp-config', 'src', 'vscodeConfig.js'));
    const entry = catalogEntry('filesystem');
    const text = snippetDocument(entry, vsCodeSnippet(entry), 'no-mcp');
    assert.match(text, /MCP: Open User Configuration/);
    assert.match(text, /secret storage/);
    const body = JSON.parse(stripJsonc(text));
    assert.deepEqual(body.servers.filesystem.args.slice(-1), ['${input:filesystem-folder}']);
    assert.equal(body.inputs[0].id, 'filesystem-folder');
});

test('the vscode adapter: feature detection, the legacy user file, an unsaved edit and the untitled fallback', async () => {
    class Position { constructor(line, character) { this.line = line; this.character = character; } }
    class Range { constructor(start, end) { this.start = start; this.end = end; } }
    class Selection extends Range {}
    let documentText = '{}';
    let saved = false;
    const edits = [];
    const document = {
        uri: { path: '/home/someone/.config/Code/User/mcp.json' },
        getText: () => documentText,
        positionAt: (offset) => new Position(0, offset),
        save: () => { saved = true; return Promise.resolve(true); },
    };
    const editor = {
        document,
        selection: null,
        revealed: null,
        edit(callback) {
            callback({ replace: (range, text) => { edits.push({ range, text }); documentText = text; } });
            return Promise.resolve(true);
        },
        revealRange(range) {
            this.revealed = range;
        },
    };
    const untitled = [];
    const fake = createFakeVscode({
        overrides: {
            Range, Position, Selection,
            QuickPickItemKind: { Separator: -1, Default: 0 },
            TextEditorRevealType: { InCenter: 2 },
            window: {
                activeTextEditor: undefined,
                showTextDocument: () => Promise.resolve(),
            },
            workspace: {
                openTextDocument: (options) => {
                    untitled.push(options);
                    return Promise.resolve({});
                },
            },
        },
    });
    await withFakeVscode(fake, async ({ requireOut }) => {
        const { vscodeCatalogDeps, getMcpCatalogCommandRegistrations, ADD_MCP_SERVER_FROM_CATALOG_COMMAND } = requireOut('features/mcp-catalog/commands/mcpCatalogCommands.js');
        const [registration] = getMcpCatalogCommandRegistrations();
        assert.equal(registration.id, ADD_MCP_SERVER_FROM_CATALOG_COMMAND);
        const deps = vscodeCatalogDeps(fake.vscode);

        // No MCP command registered: feature detection says no.
        assert.equal(await deps.hasCommand(OPEN_USER_MCP_JSON_COMMAND), false);
        fake.vscode.commands.registerCommand(OPEN_USER_MCP_JSON_COMMAND, () => {
            fake.vscode.window.activeTextEditor = editor;
        });
        assert.equal(await deps.hasCommand(OPEN_USER_MCP_JSON_COMMAND), true);

        const opened = await deps.openUserMcpJson();
        assert.deepEqual(fake.executedCommands.at(-1), { id: OPEN_USER_MCP_JSON_COMMAND, args: [{ legacy: true }] });
        assert.equal(opened.text, '{}');
        assert.equal(await opened.replace('{\n\t"servers": {\n\t\t"x": {}\n\t}\n}\n', '"x": {'), true);
        assert.equal(edits.length, 1);
        assert.equal(editor.selection.start.character, documentText.indexOf('"x": {'));
        assert.ok(editor.revealed);
        assert.equal(saved, false, 'the file is left unsaved for the person to review');

        // Some other editor in front: not an mcp.json, so nothing is edited.
        fake.vscode.window.activeTextEditor = { document: { uri: { path: '/w/settings.json' } } };
        fake.registeredCommands.set(OPEN_USER_MCP_JSON_COMMAND, () => {});
        assert.equal(await deps.openUserMcpJson(), undefined);

        await deps.showUntitled('// x\n{}');
        assert.deepEqual(untitled, [{ language: 'jsonc', content: '// x\n{}' }]);

        // The QuickPick gets real separators.
        fake.queueAnswer(undefined);
        await deps.pick(catalogPicks());
        const rows = fake.dialogs.at(-1).options.items;
        assert.equal(rows[0].kind, -1);
        assert.equal(fake.dialogs.at(-1).options.options.matchOnDetail, true);
    });
});
