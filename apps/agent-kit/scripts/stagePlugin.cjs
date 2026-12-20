'use strict';

/**
 * Stages the self-contained Claude Code plugin (#1104) into
 * dist/claude-plugin, after webpack built dist/codexr.js:
 *
 *   dist/claude-plugin/
 *     .claude-plugin/plugin.json, .mcp.json, commands/, skills/, bin/   (from plugin/)
 *     lib/codexr.js (+ lazy chunks)                                     (the kit's bundle)
 *     runtime/templates, runtime/resources                              (from apps/vscode-extension)
 *     runtime/dist/code_analysis/python                                 (from backend/src)
 *
 * and dist/.claude-plugin/marketplace.json, a local marketplace naming it,
 * so the plugin installs from the repository folder:
 *
 *   claude --plugin-dir apps/agent-kit/dist/claude-plugin           (one session)
 *   /plugin marketplace add ./apps/agent-kit/dist  then  /plugin install code-xr@code-xr-local
 *
 * Nothing is published anywhere (decision of 2026-12-20).
 */
const fs = require('node:fs');
const path = require('node:path');

const kitRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(kitRoot, '..', '..');
const extensionRoot = path.join(repoRoot, 'apps', 'vscode-extension');
const dist = path.join(kitRoot, 'dist');
const plugin = path.join(dist, 'claude-plugin');

const SKIP = new Set(['__pycache__', '.pytest_cache', '.ruff_cache', 'node_modules']);

function copyTree(from, to) {
    fs.cpSync(from, to, {
        recursive: true,
        filter: (source) => !SKIP.has(path.basename(source)) && !source.endsWith('.pyc'),
    });
}

function main() {
    const bundle = path.join(dist, 'codexr.js');
    if (!fs.existsSync(bundle)) {
        throw new Error('dist/codexr.js is missing: run webpack first (npm run build).');
    }
    fs.rmSync(plugin, { recursive: true, force: true });
    copyTree(path.join(kitRoot, 'plugin'), plugin);
    fs.mkdirSync(path.join(plugin, 'lib'), { recursive: true });
    for (const name of fs.readdirSync(dist)) {
        if (name.endsWith('.js')) {
            fs.copyFileSync(path.join(dist, name), path.join(plugin, 'lib', name));
        }
    }
    const runtime = path.join(plugin, 'runtime');
    copyTree(path.join(extensionRoot, 'templates'), path.join(runtime, 'templates'));
    copyTree(path.join(extensionRoot, 'resources'), path.join(runtime, 'resources'));
    copyTree(path.join(repoRoot, 'backend', 'src'), path.join(runtime, 'dist', 'code_analysis', 'python'));
    for (const license of ['LICENSE', 'LICENSE.md']) {
        const file = path.join(repoRoot, license);
        if (fs.existsSync(file)) {
            fs.copyFileSync(file, path.join(plugin, license));
        }
    }
    fs.copyFileSync(path.join(kitRoot, 'vendor', 'ext-apps', 'LICENSE'), path.join(plugin, 'lib', 'ext-apps.LICENSE'));

    const manifest = JSON.parse(fs.readFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'));
    fs.mkdirSync(path.join(dist, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(dist, '.claude-plugin', 'marketplace.json'), `${JSON.stringify({
        name: 'code-xr-local',
        owner: { name: 'Code-XR' },
        description: 'Local marketplace of the Code-XR Agent Kit, built from this repository. Not published.',
        plugins: [{ name: manifest.name, source: './claude-plugin', description: manifest.description, version: manifest.version }],
    }, null, 2)}\n`);

    let bytes = 0;
    let files = 0;
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else {
                files++;
                bytes += fs.statSync(full).size;
            }
        }
    };
    walk(plugin);
    console.log(`[stage] dist/claude-plugin: ${files} files, ${(bytes / 1024 / 1024).toFixed(1)} MB`);
}

main();
