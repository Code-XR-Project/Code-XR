// The Tauri installers of the IDE (R12 #490, docs/ide/tauri-migration.md section 15).
//
//   node scripts/tauriBundle.mjs              build, stage, bundle: this OS's installers into release-tauri/
//   node scripts/tauriBundle.mjs --stage-only build and stage, no bundler (what the unit test inspects)
//
// Linux: AppImage and .deb. Windows: NSIS (.exe), WebView2 by its bootstrapper.
// macOS: .dmg (the runner's architecture). Unsigned, as the Electron installers.
//
// What an installed IDE holds beside the Rust core (the resource folder: Linux
// /usr/lib/Code-XR IDE or the AppImage's usr/lib/Code-XR IDE, Windows the install
// folder, macOS Code-XR IDE.app/Contents/Resources), laid out as the Electron
// installers lay out resources/, so the sidecar and the extension's core find
// everything where they already look:
//
//   app/          the IDE (electron-builder's `files`, Electron's resources/app):
//                 out/ without the Electron-only main, preload and scenePreload, no
//                 source maps; package.json; THIRD_PARTY_NOTICES.md; node_modules/
//                 with the runtime packages run as files (typescript-language-server
//                 and TypeScript; node-pty is not loaded on Tauri, the core owns the ptys)
//   node/         the pinned Node runtime (scripts/bundledNode.mjs) and its LICENSE
//   dist/code_analysis, templates, examples, resources (filtered), test/vendor/scene-libraries,
//   LICENSE, THIRD_PARTY_NOTICES-extension.md
//                 the Code-XR resources: electron-builder's extraResources, entry for entry
//
// The stage is src-tauri/target/stage; the bundler gets it through a config overlay
// (src-tauri/target/bundle.conf.json), so a plain `cargo build`, clippy or test never
// needs it. The installers are copied to release-tauri/ under names without spaces.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IDE_ROOT } from './viteConfigs.mjs';
import { NODE_VERSION, ensureBundledNode, nodeArchive } from './bundledNode.mjs';

export const EXTENSION_ROOT = path.join(IDE_ROOT, '..', 'vscode-extension');
export const TAURI_DIR = path.join(IDE_ROOT, 'src-tauri');
export const STAGE_DIR = path.join(TAURI_DIR, 'target', 'stage');
export const RELEASE_DIR = path.join(IDE_ROOT, 'release-tauri');

/**
 * The Code-XR resources, from apps/vscode-extension: the same entries as
 * electron-builder.config.cjs `extraResources` (test/tauriBundle.test.ts holds the two together until R13).
 */
export const EXTENSION_RESOURCES = [
    { from: 'dist/code_analysis', to: 'dist/code_analysis' },
    { from: 'templates', to: 'templates' },
    { from: 'examples', to: 'examples' },
    { from: 'resources', to: 'resources', filter: ['icon.png', 'icon.svg', 'avatars/**/*', 'languages_icons/color/**/*'] },
    { from: 'test/vendor/scene-libraries', to: 'test/vendor/scene-libraries' },
    { from: 'LICENSE', to: 'LICENSE' },
    { from: 'THIRD_PARTY_NOTICES.md', to: 'THIRD_PARTY_NOTICES-extension.md' },
];

/** out/ folders the Tauri build runs: everything `npm run tauri:build` writes but Electron's own entry points. */
export const APP_OUT = ['bridge', 'codexrMcp', 'extensionHost', 'localAgent', 'renderer', 'sceneBridge', 'sidecar'];
/** out/ folders only Electron loads (its main process and preloads): not shipped by Tauri. */
export const ELECTRON_ONLY_OUT = ['main', 'preload', 'scenePreload'];
/** Files of apps/ide shipped in app/ (electron-builder's `files` beside out/). */
export const APP_FILES = ['package.json', 'THIRD_PARTY_NOTICES.md'];
/**
 * The runtime packages run as files, with their own dependencies: the TypeScript
 * language server (src/main/lsp/lspHost.ts resolves both from app/package.json).
 * electron-builder also ships node-pty; on Tauri the core owns every pty (#485) and
 * the sidecar never loads it (nativeTerminal.ts), so it is left out.
 */
export const APP_PACKAGES = ['typescript-language-server', 'typescript'];

/** The bundles built on each OS (tauri build --bundles). */
export const BUNDLES = { linux: ['appimage', 'deb'], win32: ['nsis'], darwin: ['dmg'] };

/** electron-builder's filter glob as a regular expression: `**` any number of folders, `*` within one name. */
function globToRegExp(pattern) {
    const parts = pattern.split('/');
    const source = parts.map((part, index) => {
        if (part === '**') {
            return '(?:[^/]+/)*';
        }
        const name = part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
        return index < parts.length - 1 ? `${name}/` : name;
    }).join('');
    return new RegExp(`^${source}$`);
}

/** Whether a path relative to the entry's folder passes its filter. */
export function matchesFilter(relative, patterns) {
    const posix = relative.split(path.sep).join('/');
    return patterns.some((pattern) => globToRegExp(pattern).test(posix));
}

function copyTree(from, to, keep = () => true, root = from) {
    const stat = fs.statSync(from);
    if (!stat.isDirectory()) {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
        fs.chmodSync(to, stat.mode & 0o777);
        return;
    }
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
        const source = path.join(from, entry.name);
        const relative = path.relative(root, source);
        if (entry.isDirectory()) {
            copyTree(source, path.join(to, entry.name), keep, root);
        } else if (keep(relative)) {
            copyTree(source, path.join(to, entry.name), keep, root);
        }
    }
}

/** A package folder as Node resolves it from apps/ide (workspace node_modules first, then the hoisted ones). */
function packageDir(name, from = IDE_ROOT) {
    for (let dir = from; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, 'node_modules', name);
        if (fs.existsSync(path.join(candidate, 'package.json'))) {
            return candidate;
        }
        if (path.dirname(dir) === dir) {
            throw new Error(`${name} is not installed (npm ci).`);
        }
    }
}

/** A package and its production dependencies, each once (none today: both packages bundle theirs). */
export function packageClosure(names) {
    const seen = new Map();
    const visit = (name, from) => {
        if (seen.has(name)) {
            return;
        }
        const dir = packageDir(name, from);
        seen.set(name, dir);
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
        for (const dependency of Object.keys(manifest.dependencies ?? {})) {
            visit(dependency, dir);
        }
    };
    names.forEach((name) => visit(name, IDE_ROOT));
    return seen;
}

/** Fills STAGE_DIR (the build output must exist: scripts/tauri.mjs build). Returns the resource map for the bundler. */
export async function stage({ platform = process.platform, arch = process.arch, stageDir = STAGE_DIR, log = console.log } = {}) {
    const out = path.join(IDE_ROOT, 'out');
    for (const name of APP_OUT) {
        if (!fs.existsSync(path.join(out, name))) {
            throw new Error(`out/${name} is missing: run \`npm run tauri:build\` first.`);
        }
    }
    const pythonBackend = path.join(EXTENSION_ROOT, 'dist', 'code_analysis');
    if (!fs.existsSync(pythonBackend)) {
        throw new Error(`${path.relative(IDE_ROOT, pythonBackend)} is missing: run \`npm run compile --workspace=code-xr\` first.`);
    }
    fs.rmSync(stageDir, { recursive: true, force: true });
    const app = path.join(stageDir, 'app');
    const noMaps = (relative) => !relative.endsWith('.map');
    for (const name of APP_OUT) {
        copyTree(path.join(out, name), path.join(app, 'out', name), noMaps);
    }
    for (const name of APP_FILES) {
        copyTree(path.join(IDE_ROOT, name), path.join(app, name));
    }
    for (const [name, dir] of packageClosure(APP_PACKAGES)) {
        copyTree(dir, path.join(app, 'node_modules', name));
    }
    for (const entry of EXTENSION_RESOURCES) {
        const from = path.join(EXTENSION_ROOT, entry.from);
        copyTree(from, path.join(stageDir, entry.to), entry.filter ? (relative) => matchesFilter(relative, entry.filter) : undefined);
    }
    const node = await ensureBundledNode({ platform, arch, log });
    copyTree(node, path.join(stageDir, 'node'), (relative) => !relative.startsWith('.'));
    const resources = {};
    for (const entry of fs.readdirSync(stageDir, { withFileTypes: true })) {
        const source = path.join(stageDir, entry.name);
        resources[entry.isDirectory() ? `${source}${path.sep}` : source] = entry.isDirectory() ? `${entry.name}/` : entry.name;
    }
    log(`[code-xr-ide] Staged the installed IDE in ${path.relative(IDE_ROOT, stageDir)} (Node ${NODE_VERSION} ${platform}-${arch}, ${nodeArchive(platform, arch).executable}).`);
    return resources;
}

function tauriCli() {
    const pkg = packageDir('@tauri-apps/cli');
    return path.join(pkg, 'tauri.js');
}

/** The installer icons, made from the IDE's 512x512 icon (build-resources/icon.png, as electron-builder uses). */
function writeInstallerIcons() {
    const dir = path.join(TAURI_DIR, 'target', 'installer-icons');
    fs.rmSync(dir, { recursive: true, force: true });
    const result = spawnSync(process.execPath, [tauriCli(), 'icon', path.join(IDE_ROOT, 'build-resources', 'icon.png'), '--output', dir], { cwd: TAURI_DIR, stdio: 'inherit' });
    if (result.status !== 0) {
        throw new Error(`tauri icon failed (${result.status})`);
    }
    return ['32x32.png', '128x128.png', '128x128@2x.png', 'icon.png', 'icon.icns', 'icon.ico'].map((name) => path.join(dir, name));
}

/** Release names without spaces, `-tauri` while the Electron installers are published beside them (R13 drops it). */
export function releaseName(file, version) {
    const arch = /(?:amd64|x86_64|x64)/.test(file) ? 'x64' : /(?:aarch64|arm64)/.test(file) ? 'arm64' : 'unknown';
    const names = {
        '.AppImage': `Code-XR-IDE-${version}-${arch}-tauri.AppImage`,
        '.deb': `code-xr-ide_${version}_${arch === 'x64' ? 'amd64' : arch}-tauri.deb`,
        '.exe': `Code-XR-IDE-Setup-${version}-${arch}-tauri.exe`,
        '.dmg': `Code-XR-IDE-${version}-${arch}-tauri.dmg`,
    };
    const extension = Object.keys(names).find((ending) => file.endsWith(ending));
    return extension ? names[extension] : null;
}

export async function bundle() {
    const bundles = BUNDLES[process.platform];
    if (!bundles) {
        throw new Error(`No Tauri installers for ${process.platform}.`);
    }
    const { buildTauri } = await import('./tauri.mjs');
    // The web build, sidecar and bridges; the Rust core is compiled once, by the bundler, with the overlay.
    await buildTauri({ cargo: false });
    const resources = await stage();
    const overlay = { bundle: { active: true, resources, icon: writeInstallerIcons() } };
    const overlayFile = path.join(TAURI_DIR, 'target', 'bundle.conf.json');
    fs.writeFileSync(overlayFile, `${JSON.stringify(overlay, null, 2)}\n`);
    const locked = fs.existsSync(path.join(TAURI_DIR, 'Cargo.lock')) ? ['--', '--locked'] : [];
    const result = spawnSync(process.execPath, [tauriCli(), 'build', '--ci', '--config', overlayFile, '--bundles', bundles.join(','), ...locked], { cwd: TAURI_DIR, stdio: 'inherit' });
    if (result.status !== 0) {
        throw new Error(`tauri build failed (${result.status})`);
    }
    const version = JSON.parse(fs.readFileSync(path.join(IDE_ROOT, 'package.json'), 'utf8')).version;
    fs.rmSync(RELEASE_DIR, { recursive: true, force: true });
    fs.mkdirSync(RELEASE_DIR, { recursive: true });
    const bundleDir = path.join(TAURI_DIR, 'target', 'release', 'bundle');
    const written = [];
    for (const kind of ['appimage', 'deb', 'nsis', 'dmg']) {
        const dir = path.join(bundleDir, kind);
        if (!fs.existsSync(dir)) {
            continue;
        }
        for (const file of fs.readdirSync(dir)) {
            const name = releaseName(file, version);
            if (name && fs.statSync(path.join(dir, file)).isFile()) {
                fs.copyFileSync(path.join(dir, file), path.join(RELEASE_DIR, name));
                written.push(name);
            }
        }
    }
    if (written.length === 0) {
        throw new Error(`The bundler wrote no installer in ${bundleDir}.`);
    }
    console.log(`[code-xr-ide] Tauri installers in ${path.relative(process.cwd(), RELEASE_DIR)}: ${written.join(', ')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        if (process.argv.includes('--stage-only')) {
            const { buildTauri } = await import('./tauri.mjs');
            await buildTauri({ cargo: false });
            await stage();
        } else {
            await bundle();
        }
    } catch (error) {
        console.error(`[code-xr-ide] ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}
