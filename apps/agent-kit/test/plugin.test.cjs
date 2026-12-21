'use strict';

/**
 * The Claude Code plugin's surface (#1110): one slash command, /code-xr, and
 * no skill (Adrián, 2026-12-21: start with a single command, add more only
 * when they prove necessary). The command may only name tools the kit serves.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startMcp, KIT_BIN } = require('./helpers/mcpClient.cjs');

const PLUGIN = path.resolve(__dirname, '..', 'plugin');
// Windows checkouts are CRLF.
const COMMAND = fs.readFileSync(path.join(PLUGIN, 'commands', 'code-xr.md'), 'utf8').replace(/\r\n/g, '\n');

test('the plugin offers exactly one command, /code-xr, and no skill', () => {
    assert.deepEqual(fs.readdirSync(path.join(PLUGIN, 'commands')), ['code-xr.md']);
    assert.equal(fs.existsSync(path.join(PLUGIN, 'skills')), false);
    assert.match(COMMAND, /^---\ndescription: .+\n/);
});

test('/code-xr checks for a Git repository and may only run git rev-parse', () => {
    assert.match(COMMAND, /git rev-parse --show-toplevel/);
    assert.match(COMMAND, /^allowed-tools: Bash\(git rev-parse:\*\)$/m);
});

test('/code-xr names only the launcher tools the kit serves, and asks before the Python download', { skip: fs.existsSync(KIT_BIN) ? false : 'dist/codexr.js is not built' }, async () => {
    const os = require('node:os');
    const client = startMcp({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-kit-plugin-')), env: { CODEXR_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-kit-home-')) } });
    try {
        await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
        const served = new Set((await client.request('tools/list', {})).result.tools.map((tool) => tool.name));
        const named = [...COMMAND.matchAll(/`([a-z]+_[a-z_]+)`/g)].map((match) => match[1]);
        assert.deepEqual([...new Set(named)].sort(), ['analyze_project', 'open_scene']);
        for (const name of named) {
            assert.ok(served.has(name), `/code-xr names ${name}, which the kit does not serve`);
        }
        assert.match(COMMAND, /ask me whether to create it[\s\S]*Only if I agree[\s\S]*setup_python: true/);
    } finally {
        await client.close();
    }
});
