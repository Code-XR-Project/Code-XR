// Sizes of the IDE as people download and install it, for the desktop-shell
// migration's before/after (see scripts/bench.mjs for the runtime half).
//
// Usage: node scripts/benchSizes.mjs [--label=electron] [--release=<dir>] [--installed=<dir>] [--out=<file.json>]
//        node scripts/benchSizes.mjs --label=tauri      the Tauri installers (release-tauri/, R12 #490)
//
// Reads <release> (default apps/ide/release, what `npm run dist` writes; with
// --label=tauri, apps/ide/release-tauri, what `npm run tauri:bundle` writes):
//   installers  every .AppImage .deb .rpm .exe .msi .dmg in it (the download size)
//   installed   the installed app, split into the parts that do not depend on
//               the shell (the Code-XR resources: Python backend, templates,
//               vendored scene libraries), the bundled Node (Tauri), and
//               everything else (the shell runtime plus the IDE's own code).
//               Electron: linux-unpacked, win-unpacked or mac*/X.app in <release>.
//               Tauri: --installed=<dir> (an extracted .deb, an NSIS install
//               folder, a copied .app: what CI installs), else the bundler's own
//               .deb tree or .app in src-tauri/target/release/bundle.
import fs from 'node:fs';
import path from 'node:path';
import { IDE_ROOT } from './viteConfigs.mjs';

const options = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
    const [key, ...rest] = a.slice(2).split('=');
    return [key, rest.join('=') || 'true'];
}));
const label = options.label ?? 'electron';
const tauri = label === 'tauri';
const release = path.resolve(options.release ?? path.join(IDE_ROOT, tauri ? 'release-tauri' : 'release'));
const TAURI_BUNDLE = path.join(IDE_ROOT, 'src-tauri', 'target', 'release', 'bundle');
const INSTALLER = /\.(AppImage|deb|rpm|exe|msi|dmg)$/;
/** Resources the extension's core needs beside the app, identical whatever the shell is. */
const SHARED_RESOURCES = ['dist', 'templates', 'examples', 'resources', 'test'];

function sizeOf(target) {
    const stat = fs.lstatSync(target);
    if (!stat.isDirectory()) {
        return stat.size;
    }
    return fs.readdirSync(target).reduce((total, name) => total + sizeOf(path.join(target, name)), 0);
}

/** The folder of an installed Tauri IDE that holds app/out (its resource folder), searched a few levels down. */
function tauriResources(root, depth = 5) {
    if (fs.existsSync(path.join(root, 'app', 'out'))) {
        return root;
    }
    if (depth === 0 || !fs.statSync(root).isDirectory()) {
        return null;
    }
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            const found = tauriResources(path.join(root, entry.name), depth - 1);
            if (found) {
                return found;
            }
        }
    }
    return null;
}

function findTauriInstalled() {
    const candidates = [];
    if (options.installed) {
        candidates.push(path.resolve(options.installed));
    } else {
        const deb = path.join(TAURI_BUNDLE, 'deb');
        if (fs.existsSync(deb)) {
            candidates.push(...fs.readdirSync(deb).map((name) => path.join(deb, name, 'data')).filter((dir) => fs.existsSync(dir)));
        }
        const macos = path.join(TAURI_BUNDLE, 'macos');
        if (fs.existsSync(macos)) {
            candidates.push(...fs.readdirSync(macos).filter((name) => name.endsWith('.app')).map((name) => path.join(macos, name)));
        }
    }
    for (const root of candidates) {
        const resources = tauriResources(root);
        if (resources) {
            return { root, resources };
        }
    }
    return null;
}

function findInstalled() {
    if (tauri) {
        return findTauriInstalled();
    }
    for (const name of fs.readdirSync(release)) {
        const full = path.join(release, name);
        if (!fs.statSync(full).isDirectory()) {
            continue;
        }
        if (/-unpacked$/.test(name)) {
            return { root: full, resources: path.join(full, 'resources') };
        }
        if (name.startsWith('mac')) {
            const app = fs.readdirSync(full).find((entry) => entry.endsWith('.app'));
            if (app) {
                return { root: path.join(full, app), resources: path.join(full, app, 'Contents', 'Resources') };
            }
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
    const node = tauri && fs.existsSync(nodeDir) ? sizeOf(nodeDir) : 0;
    installedReport = { path: path.relative(IDE_ROOT, installed.root), totalMB: mb(total), sharedResourcesMB: mb(shared), ...(tauri ? { nodeMB: mb(node) } : {}), shellAndIdeMB: mb(total - shared - node) };
}
const report = { label, platform: `${process.platform}-${process.arch}`, installers, installed: installedReport };
const out = options.out ?? path.join(IDE_ROOT, `bench-sizes-${label}-${process.platform}.json`);
fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
