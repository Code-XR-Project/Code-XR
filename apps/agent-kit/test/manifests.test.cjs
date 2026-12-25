'use strict';

/**
 * One smoke test per staged manifest (#1125, KX2; #1104): the Claude Code
 * plugin, the Codex config + custom prompt and the Gemini CLI extension are
 * valid JSON/TOML, every path they name exists in the staged output, and the
 * commands only name tools the kit serves. Run after `npm run build`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { startMcp } = require('./helpers/mcpClient.cjs');

const DIST = path.resolve(__dirname, '..', 'dist');
const CLAUDE = path.join(DIST, 'claude-plugin');
const CODEX = path.join(DIST, 'codex');
const GEMINI = path.join(DIST, 'gemini-extension');
const skip = fs.existsSync(path.join(GEMINI, 'gemini-extension.json')) ? false : 'the kit is not staged (npm run build)';

/**
 * The TOML this kit writes, parsed without a dependency: tables, key = string,
 * number, array of strings, and multi-line basic strings. Anything else fails,
 * which is the point of a smoke test.
 */
function parseToml(text) {
    const root = {};
    let table = root;
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('#')) {
            continue;
        }
        const header = /^\[([A-Za-z0-9_.-]+)\]$/.exec(line);
        if (header) {
            table = header[1].split('.').reduce((node, key) => (node[key] ??= {}), root);
            continue;
        }
        const pair = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
        assert.ok(pair, `not TOML: ${line}`);
        const [, key, raw] = pair;
        if (raw.startsWith('"""')) {
            const body = [raw.slice(3)];
            while (!lines[++i].includes('"""')) {
                body.push(lines[i]);
            }
            body.push(lines[i].slice(0, lines[i].indexOf('"""')));
            table[key] = body.join('\n').replace(/^\n/, '');
        } else {
            table[key] = JSON.parse(raw);
        }
    }
    return root;
}

/** Python's tomllib, the strict parser, where Python 3.11+ is installed. */
function strictToml(file) {
    const run = spawnSync('python3', ['-I', '-c', 'import sys, tomllib; tomllib.load(open(sys.argv[1], "rb"))', file], { encoding: 'utf8' });
    if (run.error || /No module named .?tomllib/.test(run.stderr)) {
        return 'skipped';
    }
    assert.equal(run.status, 0, `${file}: ${run.stderr}`);
    return 'ok';
}

/** Every `tool_name` a command names must be a tool `codexr mcp` serves. */
async function assertNamesServedTools(text) {
    const os = require('node:os');
    const client = startMcp({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-manifest-')), env: { CODEXR_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-manifest-home-')) } });
    try {
        await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
        const served = new Set((await client.request('tools/list', {})).result.tools.map((tool) => tool.name));
        const named = [...text.matchAll(/`([a-z]+_[a-z_]+)`/g)].map((match) => match[1]);
        assert.ok(named.includes('stop_scene') && named.includes('analyze_project'));
        for (const name of named) {
            assert.ok(served.has(name), `names ${name}, which the kit does not serve`);
        }
    } finally {
        await client.close();
    }
}

const bundleIsComplete = (dir) => {
    // #1164, #1175: runtime/dist/speech holds the speech engines; without them the scene's microphone and Code-XR's voice are "unavailable".
    for (const file of ['lib/codexr.js', 'runtime/templates', 'runtime/resources', 'runtime/dist/code_analysis/python', 'runtime/dist/speech/recognizerEngine.js', 'runtime/dist/speech/sherpa-onnx/sherpa-onnx-wasm-nodejs.wasm', 'runtime/dist/speech/sherpa-onnx/sherpa-onnx-asr.js', 'runtime/dist/speech/voiceEngine.js', 'runtime/dist/speech/ort-wasm-simd-threaded.wasm', 'runtime/dist/speech/ort-wasm-simd-threaded.mjs']) {
        assert.ok(fs.existsSync(path.join(dir, file)), `${path.basename(dir)}/${file} is staged`);
    }
};

test('Claude Code plugin: plugin.json, .mcp.json, hooks.json and the marketplace are valid and point at staged files', { skip }, () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(CLAUDE, '.claude-plugin', 'plugin.json'), 'utf8'));
    assert.equal(manifest.name, 'code-xr');
    const mcp = JSON.parse(fs.readFileSync(path.join(CLAUDE, '.mcp.json'), 'utf8'));
    // The plugin root is a placeholder Claude Code fills in, with forward slashes on every OS.
    assert.equal(mcp.mcpServers['code-xr'].args[0], '${CLAUDE_PLUGIN_ROOT}/lib/codexr.js');
    assert.ok(fs.existsSync(path.join(CLAUDE, 'lib', 'codexr.js')));
    const hooks = JSON.parse(fs.readFileSync(path.join(CLAUDE, 'hooks', 'hooks.json'), 'utf8'));
    assert.match(hooks.hooks.SessionEnd[0].hooks[0].command, /\$\{CLAUDE_PLUGIN_ROOT\}\/lib\/codexr\.js" stop --hook$/);
    const market = JSON.parse(fs.readFileSync(path.join(DIST, '.claude-plugin', 'marketplace.json'), 'utf8'));
    assert.ok(fs.existsSync(path.resolve(DIST, market.plugins[0].source, '.claude-plugin', 'plugin.json')));
    bundleIsComplete(CLAUDE);
});

test('Codex: config.toml is valid TOML naming the staged server, and the $code-xr skill only names served tools', { skip }, async () => {
    const file = path.join(CODEX, 'config.toml');
    const config = parseToml(fs.readFileSync(file, 'utf8'));
    strictToml(file);
    const server = config.mcp_servers['code-xr'];
    assert.equal(server.command, 'node');
    assert.deepEqual(server.args, [path.join(CODEX, 'lib', 'codexr.js'), 'mcp']);
    assert.ok(fs.existsSync(server.args[0]));
    assert.ok(server.tool_timeout_sec >= 120, 'a deep analysis outlasts the 60 s default');
    assert.ok(server.env_vars.includes('CODEX_HOME'), 'Codex passes it on only when asked: its chats are there');
    assert.deepEqual(fs.readdirSync(path.join(CODEX, 'skills')), ['code-xr'], 'one command, as for Claude Code (#1110)');
    const skill = path.join(CODEX, 'skills', 'code-xr');
    const prompt = fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
    assert.match(prompt, /^---\nname: code-xr\ndescription: .+\n---\n/);
    assert.match(prompt, /after `\$code-xr`/);
    assert.match(fs.readFileSync(path.join(skill, 'agents', 'openai.yaml'), 'utf8'), /^ {2}allow_implicit_invocation: false$/m, 'only the person starts it');
    assert.match(prompt, /`follow: "codex"`/);
    assert.match(prompt, /ask me whether to create it[\s\S]*Only if I agree[\s\S]*setup_python: true/);
    bundleIsComplete(CODEX);
    await assertNamesServedTools(prompt);
});

test('Gemini CLI: gemini-extension.json and commands/code-xr.toml are valid, and the server path exists', { skip }, async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(GEMINI, 'gemini-extension.json'), 'utf8'));
    assert.equal(manifest.name, 'code-xr', 'lowercase with dashes, the folder it installs into');
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
    const server = manifest.mcpServers['code-xr'];
    assert.equal(server.command, 'node');
    assert.equal(server.cwd, undefined, 'no cwd: the server takes the project from the folder Gemini runs in');
    const script = server.args[0].replace('${extensionPath}', GEMINI).split('${/}').join(path.sep);
    assert.ok(fs.existsSync(script), script);
    assert.deepEqual(fs.readdirSync(path.join(GEMINI, 'commands')), ['code-xr.toml'], 'one command: /code-xr, with stop as its argument');
    const file = path.join(GEMINI, 'commands', 'code-xr.toml');
    const command = parseToml(fs.readFileSync(file, 'utf8'));
    strictToml(file);
    assert.equal(typeof command.description, 'string');
    assert.match(command.prompt, /\{\{args\}\}/);
    assert.match(command.prompt, /`follow: "gemini"`/);
    assert.match(command.prompt, /cannot follow Gemini CLI sessions yet/);
    bundleIsComplete(GEMINI);
    await assertNamesServedTools(command.prompt);
});

test('the MCP server takes the project from the working directory when CLAUDE_PROJECT_DIR is absent (Codex, Gemini)', { skip }, () => {
    const os = require('node:os');
    const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-cwd-')));
    const env = { ...process.env, CODEXR_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-cwd-home-')) };
    delete env.CLAUDE_PROJECT_DIR;
    const run = spawnSync(process.execPath, [path.join(GEMINI, 'lib', 'codexr.js'), 'status', '--json'], { cwd: project, env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).project, project);
});
