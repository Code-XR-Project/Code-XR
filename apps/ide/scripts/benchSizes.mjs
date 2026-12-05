// Sizes of the IDE as people download and install it (see scripts/bench.mjs for the
// runtime half).
//
// Usage: node scripts/benchSizes.mjs [--label=ide] [--release=<dir>] [--installed=<dir>] [--out=<file.json>]
//
// Reads <release> (default apps/ide/release, what `npm run tauri:bundle` writes):
//   installers  every .AppImage .deb .rpm .exe .msi .dmg in it (the download size)
//   installed   the installed app, split into the parts that do not depend on
//               the shell (the Code-XR resources: Python backend, templates,
//               vendored scene libraries), the bundled Node, and everything
//               else (the Rust core plus the IDE's own code): --installed=<dir>
//               (an extracted .deb, an NSIS install folder, a copied .app: what
//               CI installs), else the bundler's own .deb tree or .app in
//               src-tauri/target/release/bundle.
import fs from 'node:fs';
import path from 'node:path';
import { IDE_ROOT } from './viteConfigs.mjs';

const options = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
    const [key, ...rest] = a.slice(2).split('=');
    return [key, rest.join('=') || 'true'];
}));
const label = options.label ?? 'ide';
const release = path.resolve(options.release ?? path.join(IDE_ROOT, 'release'));
const BUNDLE = path.join(IDE_ROOT, 'src-tauri', 'target', 'release', 'bundle');
const INSTALLER = /\.(AppImage|deb|rpm|exe|msi|dmg)$/;
/** Resources the extension's core needs beside the app. */
const SHARED_RESOURCES = ['dist', 'templates', 'examples', 'resources', 'test'];

function sizeOf(target) {
    const stat = fs.lstatSync(target);
    if (!stat.isDirectory()) {
        return stat.size;
    }
    return fs.readdirSync(target).reduce((total, name) => total + sizeOf(path.join(target, name)), 0);
}

/** The folder of an installed IDE that holds app/out (its resource folder), searched a few levels down. */
function resourcesOf(root, depth = 5) {
    if (fs.existsSync(path.join(root, 'app', 'out'))) {
        return root;
    }
    if (depth === 0 || !fs.statSync(root).isDirectory()) {
        return null;
    }
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            const found = resourcesOf(path.join(root, entry.name), depth - 1);
            if (found) {
                return found;
            }
        }
    }
    return null;
}

function findInstalled() {
    const candidates = [];
    if (options.installed) {
        candidates.push(path.resolve(options.installed));
    } else {
        const deb = path.join(BUNDLE, 'deb');
        if (fs.existsSync(deb)) {
            candidates.push(...fs.readdirSync(deb).map((name) => path.join(deb, name, 'data')).filter((dir) => fs.existsSync(dir)));
        }
        const macos = path.join(BUNDLE, 'macos');
        if (fs.existsSync(macos)) {
            candidates.push(...fs.readdirSync(macos).filter((name) => name.endsWith('.app')).map((name) => path.join(macos, name)));
        }
    }
    for (const root of candidates) {
        const resources = resourcesOf(root);
        if (resources) {
            return { root, resources };
        }
    }
    return null;
}

const mb = (bytes) => Math.round((bytes / (1024 * 1024)) * 10) / 10;
const installers = fs.readdirSync(release).filter((name) => INSTALLER.test(name)).map((name) => ({ name, MB: mb(sizeOf(path.join(release, name))) }));
const installed = findInstalled();
let installedReport = null;
if (installed) {
    const total = sizeOf(installed.root);
    const shared = SHARED_RESOURCES.map((name) => path.join(installed.resources, name)).filter((p) => fs.existsSync(p)).reduce((sum, p) => sum + sizeOf(p), 0);
    const nodeDir = path.join(installed.resources, 'node');
    const node = fs.existsSync(nodeDir) ? sizeOf(nodeDir) : 0;
    installedReport = { path: path.relative(IDE_ROOT, installed.root), totalMB: mb(total), sharedResourcesMB: mb(shared), nodeMB: mb(node), shellAndIdeMB: mb(total - shared - node) };
}
const report = { label, platform: `${process.platform}-${process.arch}`, installers, installed: installedReport };
const out = options.out ?? path.join(IDE_ROOT, `bench-sizes-${label}-${process.platform}.json`);
fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
