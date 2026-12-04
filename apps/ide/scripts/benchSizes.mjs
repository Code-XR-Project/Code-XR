// Sizes of the IDE as people download and install it, for the desktop-shell
// migration's before/after (see scripts/bench.mjs for the runtime half).
//
// Usage: node scripts/benchSizes.mjs [--label=electron] [--release=<dir>] [--out=<file.json>]
//
// Reads <release> (default apps/ide/release, what `npm run dist` writes):
//   installers  every .AppImage .deb .rpm .exe .msi .dmg in it
//   installed   the unpacked app (linux-unpacked, win-unpacked, mac*/X.app, or
//               a Tauri bundle's app), split into the parts that do not depend
//               on the shell (the Code-XR resources: Python backend, templates,
//               vendored scene libraries) and everything else (the shell
//               runtime plus the IDE's own code).
import fs from 'node:fs';
import path from 'node:path';
import { IDE_ROOT } from './viteConfigs.mjs';

const options = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
    const [key, ...rest] = a.slice(2).split('=');
    return [key, rest.join('=') || 'true'];
}));
const label = options.label ?? 'electron';
const release = path.resolve(options.release ?? path.join(IDE_ROOT, 'release'));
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

function findInstalled() {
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
    installedReport = { path: path.relative(IDE_ROOT, installed.root), totalMB: mb(total), sharedResourcesMB: mb(shared), shellAndIdeMB: mb(total - shared) };
}
const report = { label, platform: `${process.platform}-${process.arch}`, installers, installed: installedReport };
const out = options.out ?? path.join(IDE_ROOT, `bench-sizes-${label}-${process.platform}.json`);
fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
