'use strict';

/**
 * The Claude Code plugin's surface (#1110): one slash command, /code-xr, and
 * no skill (Adrián, 2026-12-21: start with a single command, add more only
 * when they prove necessary). The command may only name tools the kit serves.
 *
 * Its frontmatter `name: code-xr` is load-bearing (#1126): a plugin command is
 * `/<plugin>:<command>`, here `/code-xr:code-xr`, and Claude Code (2.1.353,
 * checked) only answers to the bare `/code-xr` when the command declares a
 * `name`. Without it, typing `/code-xr stop` at the prompt gives "Unknown
 * command: /code-xr" and "Args from unknown skill: stop".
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
    assert.match(COMMAND, /^---\nname: code-xr\ndescription: .+\n/);
});

test('/code-xr declares its name, so the bare /code-xr (and /code-xr stop) resolves to /code-xr:code-xr (#1126)', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8'));
    assert.equal(manifest.name, 'code-xr');
    assert.match(COMMAND, /^name: code-xr$/m);
    assert.match(COMMAND, /^argument-hint: "\[help \| .+\]"$/m);
});

test('/code-xr checks for a Git repository; it pre-approves git rev-parse, open_scene, focus_file and stop_scene, never a deletion', () => {
    assert.match(COMMAND, /git rev-parse --show-toplevel/);
    assert.match(COMMAND, /^allowed-tools: Bash\(git rev-parse:\*\), mcp__plugin_code-xr_code-xr__open_scene, mcp__plugin_code-xr_code-xr__focus_file, mcp__plugin_code-xr_code-xr__stop_scene$/m);
    assert.doesNotMatch(COMMAND, /^allowed-tools: .*(clean_chats|analyze_project)/m, 'deleting chats and the Python download keep their permission prompt');
});

test('/code-xr clean-chats counts first, asks, and deletes only with confirm, keeping this chat (#1139)', () => {
    assert.match(COMMAND, /If the argument is `clean-chats`: call `clean_chats` of the code-xr MCP server with `except_session: "\$\{CLAUDE_SESSION_ID\}"` and nothing else/);
    assert.match(COMMAND, /ask me whether to delete them, and stop\. Only if I agree, call `clean_chats` again with the same `except_session` and `confirm: true`/);
});

test('/code-xr names only the launcher tools the kit serves, and asks before the Python download', { skip: fs.existsSync(KIT_BIN) ? false : 'dist/codexr.js is not built' }, async () => {
    const os = require('node:os');
    const client = startMcp({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-kit-plugin-')), env: { CODEXR_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-kit-home-')) } });
    try {
        await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
        const served = new Set((await client.request('tools/list', {})).result.tools.map((tool) => tool.name));
        // The tools it calls (`except_session`, `setup_python` are arguments, not tools).
        const named = [...COMMAND.matchAll(/[Cc]all `([a-z]+_[a-z_]+)`/g)].map((match) => match[1]);
        assert.deepEqual([...new Set(named)].sort(), ['analyze_project', 'clean_chats', 'focus_file', 'open_scene', 'stop_scene']);
        for (const name of named) {
            assert.ok(served.has(name), `/code-xr names ${name}, which the kit does not serve`);
        }
        assert.match(COMMAND, /ask me whether to create it[\s\S]*Only if I agree[\s\S]*setup_python: true/);
    } finally {
        await client.close();
    }
});

test('/code-xr opens Agent Flow on this chat\'s own session and handles the stop argument (#1124, #1126)', () => {
    assert.match(COMMAND, /\$ARGUMENTS/);
    assert.match(COMMAND, /If the argument is `stop`: call `stop_scene`/);
    assert.match(COMMAND, /`open_scene` of the code-xr MCP server with `view: "agent-flow"` and `follow: "\$\{CLAUDE_SESSION_ID\}"`/);
    assert.match(COMMAND, /`analyze_project` with `view: "agent-flow"` and `follow: "\$\{CLAUDE_SESSION_ID\}"`/);
});

test('the SessionEnd hook stops only this session\'s scene, through the bundled codexr (#1126)', () => {
    const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'));
    assert.deepEqual(Object.keys(hooks.hooks), ['UserPromptExpansion', 'UserPromptSubmit', 'SessionEnd']);
    const [entry] = hooks.hooks.SessionEnd;
    assert.equal(entry.matcher, 'logout|prompt_input_exit|other', 'not on /clear or resume: the chat goes on');
    const [hook] = entry.hooks;
    assert.equal(hook.type, 'command');
    assert.equal(hook.command, 'node "${CLAUDE_PLUGIN_ROOT}/lib/codexr.js" stop --hook');
    assert.ok(hook.timeout <= 2, 'SessionEnd hooks share a 1.5 s budget');
});

test('#1283 the hooks module hands `$` only to function declarations: Claude Code refuses to load the whole module otherwise', () => {
    const folder = path.resolve(__dirname, '..', 'plugin', 'hooks');
    const code = fs.readdirSync(folder).filter((name) => name.endsWith('.js')).map((name) => fs.readFileSync(path.join(folder, name), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')).join('\n');
    const given = new Set([...code.matchAll(/(?<![.\w$])([A-Za-z_]\w*)\(\$[,)]/g)].map((match) => match[1]));
    assert.ok(given.has('connect') && given.has('startVoice'), [...given].join(', '));
    assert.deepEqual([...given].filter((name) => !new RegExp(`function\\*? ${name}\\(`).test(code)), []);
});
