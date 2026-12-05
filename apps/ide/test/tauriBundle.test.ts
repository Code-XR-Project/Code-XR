import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installRootFor } from '../src/main/installRoot.ts';
import { INSTALLED_ENTRIES } from '../src/sidecar/smokeRun.ts';
// @ts-expect-error -- a build script in plain JavaScript, no declarations
import * as bundle from '../scripts/tauriBundle.mjs';
// @ts-expect-error -- a build script in plain JavaScript, no declarations
import * as node from '../scripts/bundledNode.mjs';

// R12 (#490): the Tauri installers ship what the Electron ones ship, and the pinned Node.

const IDE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireHere = createRequire(import.meta.url);

interface ExtraResource {
    readonly from: string;
    readonly to: string;
    readonly filter?: readonly string[];
}

interface ElectronBuilderConfig {
    readonly appId: string;
    readonly productName: string;
    readonly executableName: string;
    readonly files: readonly string[];
    readonly extraResources: readonly ExtraResource[];
    readonly nsis: { readonly perMachine: boolean };
    readonly mac: { readonly identity: string };
    readonly linux: { readonly target: readonly string[] };
    readonly win: { readonly target: readonly string[] };
    readonly deb: { readonly packageName: string };
}

const electronBuilder = requireHere(path.join(IDE_ROOT, 'electron-builder.config.cjs')) as ElectronBuilderConfig;
const tauriConf = JSON.parse(fs.readFileSync(path.join(IDE_ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8')) as {
    productName: string;
    mainBinaryName: string;
    identifier: string;
    version: string;
    bundle: {
        active: boolean;
        targets: string[];
        resources?: unknown;
        windows: { webviewInstallMode: { type: string }; nsis: { installMode: string } };
        macOS: { signingIdentity: string };
    };
};

describe('Tauri installers: what they ship (R12 #490)', () => {
    it('ships the Code-XR resources electron-builder ships, entry for entry (until R13 removes it)', () => {
        const electron = electronBuilder.extraResources.map((entry) => ({
            from: path.relative(path.join(IDE_ROOT, '..', 'vscode-extension'), path.resolve(IDE_ROOT, entry.from)).split(path.sep).join('/'),
            to: entry.to,
            ...(entry.filter ? { filter: [...entry.filter] } : {}),
        }));
        assert.deepEqual(bundle.EXTENSION_RESOURCES, electron);
    });

    it('ships every out/ folder but Electron\'s own entry points, and the app files electron-builder ships', () => {
        const app: string[] = bundle.APP_OUT;
        const electronOnly: string[] = bundle.ELECTRON_ONLY_OUT;
        assert.equal(app.filter((name) => electronOnly.includes(name)).length, 0);
        // What electron-builder leaves out of the Electron app is the Tauri build's.
        for (const pattern of electronBuilder.files.filter((entry) => /^!out\/[^/]+\/\*\*$/.test(entry))) {
            assert.ok(app.includes(pattern.slice(5, -3)), pattern);
        }
        for (const file of bundle.APP_FILES as string[]) {
            assert.ok(electronBuilder.files.includes(file), file);
        }
        assert.ok(electronBuilder.files.includes('!**/*.map'));
        // A new build target lands in one list or the other, never in neither.
        const out = path.join(IDE_ROOT, 'out');
        if (fs.existsSync(out)) {
            const built = fs.readdirSync(out, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
            assert.deepEqual(built.filter((name) => !app.includes(name) && !electronOnly.includes(name)), []);
        }
    });

    it('ships the language server packages electron-builder unpacks, not node-pty (the core owns the ptys)', () => {
        const unpacked = (requireHere(path.join(IDE_ROOT, 'electron-builder.config.cjs')) as { asarUnpack: string[] }).asarUnpack;
        for (const name of bundle.APP_PACKAGES as string[]) {
            assert.ok(unpacked.includes(`**/node_modules/${name}/**`), name);
        }
        assert.ok(!(bundle.APP_PACKAGES as string[]).includes('node-pty'));
        assert.match(fs.readFileSync(path.join(IDE_ROOT, 'src', 'sidecar', 'nativeTerminal.ts'), 'utf8'), /node-pty is not loaded at all on this build/);
        const closure = bundle.packageClosure(bundle.APP_PACKAGES) as Map<string, string>;
        assert.ok(closure.has('typescript') && closure.has('typescript-language-server'));
    });

    it('applies electron-builder\'s resource filter the same way', () => {
        const filter = ['icon.png', 'icon.svg', 'avatars/**/*', 'languages_icons/color/**/*'];
        for (const kept of ['icon.png', 'icon.svg', 'avatars/a.png', 'avatars/team/b.png', 'languages_icons/color/ts.svg']) {
            assert.equal(bundle.matchesFilter(kept, filter), true, kept);
        }
        for (const dropped of ['icon.png.bak', 'logo.png', 'other/icon.png', 'languages_icons/mono/ts.svg', 'iconXpng']) {
            assert.equal(bundle.matchesFilter(dropped, filter), false, dropped);
        }
    });

    it('checks for exactly what the installed IDE must find (smoke.mjs --installed)', () => {
        for (const entry of INSTALLED_ENTRIES) {
            const top = entry.split('/')[0];
            assert.ok((bundle.EXTENSION_RESOURCES as ExtraResource[]).some((resource) => resource.to.split('/')[0] === top), entry);
        }
    });

    it('names the installers without spaces, apart from the Electron ones', () => {
        assert.equal(bundle.releaseName('Code-XR IDE_0.1.0_amd64.AppImage', '0.1.0'), 'Code-XR-IDE-0.1.0-x64-tauri.AppImage');
        assert.equal(bundle.releaseName('Code-XR IDE_0.1.0_amd64.deb', '0.1.0'), 'code-xr-ide_0.1.0_amd64-tauri.deb');
        assert.equal(bundle.releaseName('Code-XR IDE_0.1.0_x64-setup.exe', '0.1.0'), 'Code-XR-IDE-Setup-0.1.0-x64-tauri.exe');
        assert.equal(bundle.releaseName('Code-XR IDE_0.1.0_aarch64.dmg', '0.1.0'), 'Code-XR-IDE-0.1.0-arm64-tauri.dmg');
        assert.equal(bundle.releaseName('Code-XR IDE.app', '0.1.0'), null);
        assert.deepEqual(bundle.BUNDLES, { linux: ['appimage', 'deb'], win32: ['nsis'], darwin: ['dmg'] });
    });
});

describe('Tauri installers: the bundler configuration (R12 #490)', () => {
    it('names and identifies the app as electron-builder does', () => {
        assert.equal(tauriConf.productName, electronBuilder.productName);
        assert.equal(tauriConf.identifier, electronBuilder.appId);
        assert.equal(tauriConf.mainBinaryName, electronBuilder.executableName);
        assert.equal(tauriConf.mainBinaryName, electronBuilder.deb.packageName);
        // One version, package.json's (the release tag is checked against it).
        assert.equal(tauriConf.version, '../package.json');
    });

    it('builds AppImage, .deb, NSIS with the WebView2 bootstrapper and .dmg, unsigned as today', () => {
        assert.deepEqual(tauriConf.bundle.targets, ['appimage', 'deb', 'nsis', 'dmg']);
        assert.deepEqual(electronBuilder.linux.target, ['AppImage', 'deb']);
        assert.deepEqual(electronBuilder.win.target, ['nsis']);
        assert.equal(tauriConf.bundle.windows.webviewInstallMode.type, 'downloadBootstrapper');
        // Per user, as electron-builder's perMachine: false.
        assert.equal(electronBuilder.nsis.perMachine, false);
        assert.equal(tauriConf.bundle.windows.nsis.installMode, 'currentUser');
        // Ad hoc signature on macOS, as mac.identity '-'.
        assert.equal(tauriConf.bundle.macOS.signingIdentity, electronBuilder.mac.identity);
    });

    it('keeps the stage out of plain cargo builds: resources come from the bundle overlay only', () => {
        assert.equal(tauriConf.bundle.active, false);
        assert.equal(tauriConf.bundle.resources, undefined);
    });
});

describe('Tauri installers: the bundled Node (R12 #490)', () => {
    it('pins one Node 24 release with a SHA-256 for its checksum list', () => {
        assert.match(node.NODE_VERSION, /^24\.\d+\.\d+$/);
        assert.equal(fs.readFileSync(path.join(IDE_ROOT, '..', '..', '.nvmrc'), 'utf8').trim(), node.NODE_VERSION.split('.')[0]);
        assert.match(node.SHASUMS_SHA256, /^[0-9a-f]{64}$/);
    });

    it('knows the archive and the executable of each OS the installers are built on', () => {
        assert.deepEqual(node.nodeArchive('linux', 'x64'), {
            file: `node-v${node.NODE_VERSION}-linux-x64.tar.xz`,
            binary: 'bin/node',
            folder: `node-v${node.NODE_VERSION}-linux-x64`,
            member: `node-v${node.NODE_VERSION}-linux-x64/bin/node`,
            license: `node-v${node.NODE_VERSION}-linux-x64/LICENSE`,
            executable: 'node',
        });
        assert.equal(node.nodeArchive('win32', 'x64').member, `node-v${node.NODE_VERSION}-win-x64/node.exe`);
        assert.equal(node.nodeArchive('win32', 'x64').executable, 'node.exe');
        assert.equal(node.nodeArchive('darwin', 'arm64').file, `node-v${node.NODE_VERSION}-darwin-arm64.tar.gz`);
        assert.throws(() => node.nodeArchive('aix', 'ppc64'), /No bundled Node for aix-ppc64/);
    });

    it('reads an archive\'s line in SHASUMS256.txt and nothing else', () => {
        const a = 'a'.repeat(64);
        const b = 'b'.repeat(64);
        const shasums = `${a}  node-v24.0.0-linux-x64.tar.xz\r\n${b}  node-v24.0.0-linux-x64.tar.xz.sig\n`;
        assert.equal(node.expectedSha256(shasums, 'node-v24.0.0-linux-x64.tar.xz'), a);
        assert.equal(node.expectedSha256(shasums, 'node-v24.0.0-linux-x64.tar.xz.sig'), b);
        assert.equal(node.expectedSha256(shasums, 'node-v24.0.0-linux-x64'), null);
        assert.equal(node.sha256(Buffer.from('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    });

    it('refuses a checksum list that does not match the pinned hash', async () => {
        const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-node-cache-'));
        const previous = process.env['CODEXR_NODE_CACHE'];
        process.env['CODEXR_NODE_CACHE'] = cache;
        try {
            fs.writeFileSync(path.join(cache, `SHASUMS256-v${node.NODE_VERSION}.txt`), 'forged\n');
            await assert.rejects(node.ensureBundledNode({ platform: 'linux', arch: 'x64', log: () => {} }), /does not match the pinned SHA-256/);
            // The forged file is not kept.
            assert.equal(fs.existsSync(path.join(cache, `SHASUMS256-v${node.NODE_VERSION}.txt`)), false);
        } finally {
            if (previous === undefined) {
                delete process.env['CODEXR_NODE_CACHE'];
            } else {
                process.env['CODEXR_NODE_CACHE'] = previous;
            }
            fs.rmSync(cache, { recursive: true, force: true });
        }
    });
});

describe('Tauri installers: where the sidecar finds the extension (R12 #490)', () => {
    it('is the resource folder of an installed IDE, the source tree otherwise', () => {
        const moduleDir = path.join(IDE_ROOT, 'out', 'sidecar');
        const source = path.resolve(IDE_ROOT, '..', 'vscode-extension');
        assert.equal(installRootFor(true, '/usr/lib/Code-XR IDE', moduleDir), '/usr/lib/Code-XR IDE');
        assert.equal(installRootFor(false, undefined, moduleDir), source);
        // Packaged with no folder named (cannot happen on either shell): the source layout, never ''.
        assert.equal(installRootFor(true, undefined, moduleDir), source);
        // Not packaged: a stray CODEXR_RESOURCES is not followed.
        assert.equal(installRootFor(false, '/elsewhere', moduleDir), source);
    });
});
