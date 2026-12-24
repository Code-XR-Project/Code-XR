import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleAppDir, installRootFor } from '../src/main/installRoot.ts';
import { INSTALLED_ENTRIES } from '../src/sidecar/smokeRun.ts';
// @ts-expect-error -- a build script in plain JavaScript, no declarations
import * as bundle from '../scripts/tauriBundle.mjs';
// @ts-expect-error -- a build script in plain JavaScript, no declarations
import * as node from '../scripts/bundledNode.mjs';

// R12 (#490): what the installers ship, and the pinned Node.

const IDE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface ExtraResource {
    readonly from: string;
    readonly to: string;
    readonly filter?: readonly string[];
}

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

describe('Installers: what they ship (R12 #490)', () => {
    it('ships the Code-XR resources the extension\'s core reads', () => {
        assert.deepEqual(bundle.EXTENSION_RESOURCES, [
            { from: 'dist/code_analysis', to: 'dist/code_analysis' },
            { from: 'dist/speech', to: 'dist/speech' },
            { from: 'templates', to: 'templates' },
            { from: 'examples', to: 'examples' },
            { from: 'resources', to: 'resources', filter: ['icon.png', 'icon.svg', 'avatars/**/*', 'languages_icons/color/**/*'] },
            { from: 'test/vendor/scene-libraries', to: 'test/vendor/scene-libraries' },
            { from: 'LICENSE', to: 'LICENSE' },
            { from: 'THIRD_PARTY_NOTICES.md', to: 'THIRD_PARTY_NOTICES-extension.md' },
        ]);
    });

    it('declares the microphone on macOS for local speech-to-text (#687)', () => {
        const plist = fs.readFileSync(path.join(IDE_ROOT, 'src-tauri', 'Info.plist'), 'utf8');
        assert.match(plist, /<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]{20,}<\/string>/);
    });

    it('ships every out/ folder the build writes, and the app files', () => {
        const app: string[] = bundle.APP_OUT;
        assert.deepEqual([...app].sort(), ['bridge', 'codexrMcp', 'extensionHost', 'localAgent', 'previewPicker', 'renderer', 'sceneBridge', 'sidecar']);
        assert.deepEqual(bundle.APP_FILES, ['package.json', 'THIRD_PARTY_NOTICES.md']);
        // A new build target must be shipped, or the installed IDE lacks it.
        const out = path.join(IDE_ROOT, 'out');
        if (fs.existsSync(out)) {
            const built = fs.readdirSync(out, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
            assert.deepEqual(built.filter((name) => !app.includes(name)), []);
        }
    });

    it('ships the language server packages, not node-pty (the core owns the ptys)', () => {
        assert.deepEqual(bundle.APP_PACKAGES, ['typescript-language-server', 'typescript']);
        const loading = fs.readdirSync(path.join(IDE_ROOT, 'src'), { recursive: true, encoding: 'utf8' })
            .filter((file) => file.endsWith('.ts') && fs.readFileSync(path.join(IDE_ROOT, 'src', file), 'utf8').includes('node-pty'));
        assert.deepEqual(loading, [], 'nothing in src/ loads node-pty');
        const closure = bundle.packageClosure(bundle.APP_PACKAGES) as Map<string, string>;
        assert.ok(closure.has('typescript') && closure.has('typescript-language-server'));
    });

    it('applies the resource filter: `**` any number of folders, `*` within one name', () => {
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

    it('names the installers without spaces', () => {
        assert.equal(bundle.releaseName('Code-XR IDE_0.1.0_amd64.AppImage', '0.1.0'), 'Code-XR-IDE-0.1.0-x64.AppImage');
        assert.equal(bundle.releaseName('Code-XR IDE_0.1.0_amd64.deb', '0.1.0'), 'code-xr-ide_0.1.0_amd64.deb');
        assert.equal(bundle.releaseName('Code-XR IDE_0.1.0_x64-setup.exe', '0.1.0'), 'Code-XR-IDE-Setup-0.1.0-x64.exe');
        assert.equal(bundle.releaseName('Code-XR IDE_0.1.0_aarch64.dmg', '0.1.0'), 'Code-XR-IDE-0.1.0-arm64.dmg');
        assert.equal(bundle.releaseName('Code-XR IDE.app', '0.1.0'), null);
        assert.deepEqual(bundle.BUNDLES, { linux: ['appimage', 'deb'], win32: ['nsis'], darwin: ['dmg'] });
    });
});

describe('Installers: the bundler configuration (R12 #490)', () => {
    it('names and identifies the app', () => {
        assert.equal(tauriConf.productName, 'Code-XR IDE');
        assert.equal(tauriConf.identifier, 'org.codexr.ide');
        assert.equal(tauriConf.mainBinaryName, 'code-xr-ide');
        // One version, package.json's (the release tag is checked against it).
        assert.equal(tauriConf.version, '../package.json');
    });

    it('builds AppImage, .deb, NSIS with the WebView2 bootstrapper and .dmg, unsigned', () => {
        assert.deepEqual(tauriConf.bundle.targets, ['appimage', 'deb', 'nsis', 'dmg']);
        assert.equal(tauriConf.bundle.windows.webviewInstallMode.type, 'downloadBootstrapper');
        // Per user: no administrator rights needed.
        assert.equal(tauriConf.bundle.windows.nsis.installMode, 'currentUser');
        // Ad hoc signature on macOS.
        assert.equal(tauriConf.bundle.macOS.signingIdentity, '-');
    });

    it('keeps the stage out of plain cargo builds: resources come from the bundle overlay only', () => {
        assert.equal(tauriConf.bundle.active, false);
        assert.equal(tauriConf.bundle.resources, undefined);
    });
});

describe('Installers: the bundled Node (R12 #490)', () => {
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

describe('Installers: where the sidecar finds the extension (R12 #490)', () => {
    it('is the resource folder of an installed IDE, the source tree otherwise', () => {
        const moduleDir = path.join(IDE_ROOT, 'out', 'sidecar');
        const source = path.resolve(IDE_ROOT, '..', 'vscode-extension');
        assert.equal(installRootFor(true, '/usr/lib/Code-XR IDE', moduleDir), '/usr/lib/Code-XR IDE');
        assert.equal(installRootFor(false, undefined, moduleDir), source);
        // Packaged with no folder named (cannot happen): the source layout, never ''.
        assert.equal(installRootFor(true, undefined, moduleDir), source);
        // Not packaged: a stray CODEXR_RESOURCES is not followed.
        assert.equal(installRootFor(false, '/elsewhere', moduleDir), source);
    });

    it('finds the same folders from a code-split chunk deeper in out/ (#543)', () => {
        const source = path.resolve(IDE_ROOT, '..', 'vscode-extension');
        for (const moduleDir of [
            path.join(IDE_ROOT, 'out', 'sidecar'),
            path.join(IDE_ROOT, 'out', 'sidecar', 'assets'),
            path.join(IDE_ROOT, 'out', 'main'),
        ]) {
            assert.equal(installRootFor(false, undefined, moduleDir), source, moduleDir);
            assert.equal(bundleAppDir(moduleDir), IDE_ROOT, moduleDir);
        }
    });
});
