'use strict';

/**
 * Writes dist/install-repo: the whole content of the repository people install
 * the plugin from (Code-XR-Project/code-xr-agents), after `npm run build`:
 *
 *   .claude-plugin/marketplace.json   the marketplace `code-xr`
 *   plugins/code-xr/                  dist/claude-plugin, as built
 *   README.md, PRIVACY.md, ...        install-repo/
 *
 * The plugin is committed there, not attached to a release as a zip: Git asks
 * for the person's own access, so the same two commands work while the
 * repository is private and after.
 *
 *   node scripts/stageInstallRepo.cjs [--previous <checkout of that repository>]
 *
 * With --previous it refuses a version that is not higher than the one there:
 * Claude Code takes any different version as an update, a lower one too.
 */
const fs = require('node:fs');
const path = require('node:path');

const kitRoot = path.resolve(__dirname, '..');
const dist = path.join(kitRoot, 'dist');
const MANIFEST = path.join('.claude-plugin', 'plugin.json');

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function numbersOf(version) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (!match) {
        throw new Error(`"${version}" is not a version like 0.1.0.`);
    }
    return match.slice(1).map(Number);
}

/** Whether `next` is a higher version than `current`. */
function isHigher(next, current) {
    const [a, b] = [numbersOf(next), numbersOf(current)];
    const at = a.findIndex((number, index) => number !== b[index]);
    return at !== -1 && a[at] > b[at];
}

function stageInstallRepo({ out = path.join(dist, 'install-repo'), previous = '' } = {}) {
    const plugin = path.join(dist, 'claude-plugin');
    if (!fs.existsSync(path.join(plugin, MANIFEST))) {
        throw new Error('dist/claude-plugin is missing: run npm run build first.');
    }
    const manifest = readJson(path.join(plugin, MANIFEST));
    const published = path.join(previous, 'plugins', manifest.name, MANIFEST);
    if (previous && fs.existsSync(published)) {
        const { version } = readJson(published);
        if (!isHigher(manifest.version, version)) {
            throw new Error(`Version ${manifest.version} is not higher than ${version}, the one people have. Raise it in package.json, plugin.json and main.ts.`);
        }
    }
    fs.rmSync(out, { recursive: true, force: true });
    fs.cpSync(path.join(kitRoot, 'install-repo'), out, { recursive: true });
    fs.copyFileSync(path.join(plugin, 'LICENSE'), path.join(out, 'LICENSE'));
    fs.cpSync(plugin, path.join(out, 'plugins', manifest.name), { recursive: true });
    fs.mkdirSync(path.join(out, '.claude-plugin'), { recursive: true });
    // The version is only in plugin.json: Claude Code warns when both files carry one.
    fs.writeFileSync(path.join(out, '.claude-plugin', 'marketplace.json'), `${JSON.stringify({
        name: 'code-xr',
        owner: { name: manifest.author.name },
        description: 'Code-XR for AI agents.',
        plugins: [{ name: manifest.name, source: `./plugins/${manifest.name}`, description: manifest.description }],
    }, null, 2)}\n`);
    return { out, version: manifest.version };
}

if (require.main === module) {
    const at = process.argv.indexOf('--previous');
    const { out, version } = stageInstallRepo({ previous: at === -1 ? '' : path.resolve(process.argv[at + 1] ?? '') });
    console.log(`[stage] ${path.relative(process.cwd(), out)}: code-xr ${version}`);
}

module.exports = { isHigher, stageInstallRepo };
