'use strict';

/**
 * Stages the self-contained Claude Code plugin (#1104) into
 * dist/claude-plugin, after webpack built dist/codexr.js:
 *
 *   dist/claude-plugin/
 *     .claude-plugin/plugin.json, .mcp.json, commands/, bin/   (from plugin/)
 *     lib/codexr.js (+ lazy chunks)                                     (the kit's bundle)
 *     runtime/templates, runtime/resources                              (from apps/vscode-extension)
 *     runtime/dist/code_analysis/python                                 (from backend/src)
 *     runtime/dist/speech                                               (the speech engine, #1164)
 *
 * and dist/.claude-plugin/marketplace.json, a local marketplace naming it,
 * so the plugin installs from the repository folder:
 *
 *   claude --plugin-dir apps/agent-kit/dist/claude-plugin           (one session)
 *   /plugin marketplace add ./apps/agent-kit/dist  then  /plugin install code-xr@code-xr-local
 *
 * From the same bundle it also stages, for the other agent CLIs (#1125, KX2):
 *
 *   dist/codex/              lib/, runtime/, skills/code-xr/ (the $code-xr skill: Codex
 *                            took custom prompts out, #1379) and config.toml (the [mcp_servers.code-xr] block to add
 *                            to ~/.codex/config.toml, pointing at this folder)
 *   dist/gemini-extension/   gemini-extension.json, commands/code-xr.toml, lib/, runtime/
 *                            (gemini extensions link|install apps/agent-kit/dist/gemini-extension)
 *
 * Nothing is published from here. scripts/stageInstallRepo.cjs turns dist/claude-plugin into the
 * repository people install from.
 */
const fs = require('node:fs');
const path = require('node:path');
const { thirdPartyNotices } = require('./thirdPartyNotices.cjs');

const kitRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(kitRoot, '..', '..');
const extensionRoot = path.join(repoRoot, 'apps', 'vscode-extension');
const dist = path.join(kitRoot, 'dist');
const plugin = path.join(dist, 'claude-plugin');
const codex = path.join(dist, 'codex');
const gemini = path.join(dist, 'gemini-extension');

const SKIP = new Set(['__pycache__', '.pytest_cache', '.ruff_cache', 'node_modules']);

function copyTree(from, to) {
    fs.cpSync(from, to, {
        recursive: true,
        filter: (source) => !SKIP.has(path.basename(source)) && !source.endsWith('.pyc'),
    });
}

/** The kit's bundle (lib/), the core's runtime files (runtime/) and the licenses, into one staged folder. */
function stageBundle(target) {
    fs.mkdirSync(path.join(target, 'lib'), { recursive: true });
    for (const name of fs.readdirSync(dist)) {
        if (name.endsWith('.js')) {
            fs.copyFileSync(path.join(dist, name), path.join(target, 'lib', name));
        }
    }
    const runtime = path.join(target, 'runtime');
    copyTree(path.join(extensionRoot, 'templates'), path.join(runtime, 'templates'));
    copyTree(path.join(extensionRoot, 'resources'), path.join(runtime, 'resources'));
    copyTree(path.join(repoRoot, 'backend', 'src'), path.join(runtime, 'dist', 'code_analysis', 'python'));
    // #1164, #1175: the speech engines (webpack's `speech` bundle). Without them the
    // scene's microphone and Code-XR's voice report "unavailable".
    const speech = path.join(dist, 'speech');
    for (const file of ['recognizerEngine.js', 'voiceEngine.js', path.join('sherpa-onnx', 'sherpa-onnx-wasm-nodejs.wasm')]) {
        if (!fs.existsSync(path.join(speech, file))) {
            throw new Error(`dist/speech/${file} is missing: run webpack first (npm run build).`);
        }
    }
    copyTree(speech, path.join(runtime, 'dist', 'speech'));
    for (const license of ['LICENSE', 'LICENSE.md']) {
        const file = path.join(repoRoot, license);
        if (fs.existsSync(file)) {
            fs.copyFileSync(file, path.join(target, license));
        }
    }
    fs.writeFileSync(path.join(target, 'THIRD_PARTY_NOTICES.md'), thirdPartyNotices(path.join(dist, 'bundled-packages')));
}

/** The kit has one version, written where each reader looks for it; a release with two is a mistake. */
function assertOneVersion(version) {
    const { version: packaged } = JSON.parse(fs.readFileSync(path.join(kitRoot, 'package.json'), 'utf8'));
    const [, inCode] = /KIT_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(kitRoot, 'src', 'main.ts'), 'utf8')) ?? [];
    if (version !== packaged || version !== inCode) {
        throw new Error(`The versions differ: plugin.json ${version}, package.json ${packaged}, main.ts ${inCode}.`);
    }
}

/** A TOML basic string (JSON's escapes are valid TOML ones for paths and quotes). */
const tomlString = (value) => JSON.stringify(value);

/** What to add to ~/.codex/config.toml: the MCP server of this staged folder. */
function codexConfig(codexDir) {
    return [
        '# Code-XR for the Codex CLI (#1125): add this block to ~/.codex/config.toml.',
        '# The server takes the project from the folder Codex runs in.',
        '[mcp_servers.code-xr]',
        'command = "node"',
        `args = [${tomlString(path.join(codexDir, 'lib', 'codexr.js'))}, "mcp"]`,
        '# A deep analysis of a large project can take a few minutes.',
        'tool_timeout_sec = 300',
        '# Codex passes on few variables: where its chats and our files are, and what a Linux desktop needs to open the browser.',
        'env_vars = ["CODEX_HOME", "CODEXR_HOME", "CODEXR_NO_BROWSER", "BROWSER", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]',
        '',
    ].join('\n');
}

function stageCodex(version) {
    fs.rmSync(codex, { recursive: true, force: true });
    stageBundle(codex);
    copyTree(path.join(kitRoot, 'codex', 'skills'), path.join(codex, 'skills'));
    fs.writeFileSync(path.join(codex, 'config.toml'), codexConfig(codex));
    fs.writeFileSync(path.join(codex, 'VERSION'), `${version}\n`);
}

function stageGemini(version) {
    fs.rmSync(gemini, { recursive: true, force: true });
    stageBundle(gemini);
    copyTree(path.join(kitRoot, 'gemini', 'commands'), path.join(gemini, 'commands'));
    const manifest = JSON.parse(fs.readFileSync(path.join(kitRoot, 'gemini', 'gemini-extension.json'), 'utf8'));
    fs.writeFileSync(path.join(gemini, 'gemini-extension.json'), `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
}

function sizeOf(dir) {
    let bytes = 0;
    let files = 0;
    const walk = (folder) => {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
            const full = path.join(folder, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else {
                files++;
                bytes += fs.statSync(full).size;
            }
        }
    };
    walk(dir);
    return `${files} files, ${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function main() {
    const bundle = path.join(dist, 'codexr.js');
    if (!fs.existsSync(bundle)) {
        throw new Error('dist/codexr.js is missing: run webpack first (npm run build).');
    }
    fs.rmSync(plugin, { recursive: true, force: true });
    copyTree(path.join(kitRoot, 'plugin'), plugin);
    stageBundle(plugin);
    for (const page of ['README.md', 'PRIVACY.md']) {
        // The clip and the screenshots stay in the repository: the installed plugin does not carry 3 MB of them.
        const text = fs.readFileSync(path.join(kitRoot, 'install-repo', page), 'utf8');
        fs.writeFileSync(path.join(plugin, page), text.replace(/^!\[.*\]\(media\/.*\)\n\n/gm, '').replace(/^## What you see\n[\s\S]*?(?=^## )/m, ''));
    }

    const manifest = JSON.parse(fs.readFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'));
    assertOneVersion(manifest.version);
    fs.mkdirSync(path.join(dist, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(dist, '.claude-plugin', 'marketplace.json'), `${JSON.stringify({
        name: 'code-xr-local',
        owner: { name: 'Code-XR' },
        description: 'Local marketplace of the Code-XR Agent Kit, built from this repository. Not published.',
        plugins: [{ name: manifest.name, source: './claude-plugin', description: manifest.description, version: manifest.version }],
    }, null, 2)}\n`);

    stageCodex(manifest.version);
    stageGemini(manifest.version);
    for (const [name, dir] of [['claude-plugin', plugin], ['codex', codex], ['gemini-extension', gemini]]) {
        console.log(`[stage] dist/${name}: ${sizeOf(dir)}`);
    }
}

main();
