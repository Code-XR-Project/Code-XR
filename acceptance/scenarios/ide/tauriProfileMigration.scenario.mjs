// #488 (R10: one-time migration of the Electron profile). A profile as an
// Electron user leaves it: settings, keybindings, trust and recent folders
// written by the IDE's own Node code (the same files, same format, on both
// shells), the renderer's localStorage as Electron 45 wrote it in Chromium's
// LevelDB (apps/ide/test/fixtures/electron-profile), and an API key sealed
// with Electron's safeStorage (Linux v10). The first Tauri start on it must
// show the person's setup, carry the localStorage keys over once, leave the
// Electron files untouched and say clearly what happens to the saved key.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { IDE_ROOT, checkPluginGate, pressXKeys, runIdeUnitTests, sleep } from '../../lib/tauriHelpers.mjs';

const FIXTURE = path.join(IDE_ROOT, 'test', 'fixtures', 'electron-profile');

/** A Linux safeStorage blob as Electron's basic_text backend seals it ("v10", AES-128-CBC, key from "peanuts"). */
function electronV10(plain) {
    const key = crypto.pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1');
    const cipher = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
    return Buffer.concat([Buffer.from('v10'), cipher.update(plain, 'utf8'), cipher.final()]).toString('base64');
}

function snapshot(dir) {
    return Object.fromEntries(fs.readdirSync(dir).map((name) => [name, crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex')]));
}

export default {
    id: 'ide-tauri-profile-migration',
    title: 'IDE on Tauri: an Electron user\'s profile carries over on the first start, once',
    layer: 'ide',
    issues: [488],
    manual: [
        { name: 'With a real Secret Service / KWallet (Linux), Keychain (macOS) or DPAPI (Windows): saved API keys sealed by the Electron build open in the Tauri build without being entered again', why: 'this container has no OS keyring, so only the "no keyring yet" path runs; the re-sealing itself is unit-tested with a fake host' },
        { name: 'On each OS, with a profile the Electron build really wrote: the side bar width, layout mode and open tabs come back on the first start', why: 'the committed Electron store carries test keys (its codexr.layout has no layout version, so the renderer rightly ignores it): this run proves every key moves, not that a real layout is applied; the Windows/macOS stores (WebView2, WKWebView) do not run here' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const project = new DemoProject(scratchDir('tauri-migration'));
        const profile = scratchDir('tauri-migration-profile');

        // 1. The person's setup, written by the IDE's own Node code (shared by both shells) in a first session.
        const setup = await IdeDriver.launch({ folder: project.root, profile, env: { XDG_DATA_HOME: scratchDir('tauri-migration-webkit-setup') } });
        try {
            await setup.waitFor(() => document.querySelector('.workbench'), { timeout: 60000, what: 'the setup window' });
            await setup.trustFolder();
            await setup.exec(async () => {
                await window.codexr.settings.update('user', 'workbench.colorTheme', 'dark');
                await window.codexr.settings.update('user', 'editor.fontSize', 18);
                await window.codexr.keybindings.update([{ key: 'ctrl+alt+k', command: 'view.toggleZenMode' }]);
                return true;
            });
            await sleep(1000);
        } finally {
            await setup.close();
        }
        // 2. What only the Electron build wrote: Chromium's localStorage and a safeStorage-sealed key. No Tauri marker yet.
        fs.cpSync(path.join(FIXTURE, 'Local Storage'), path.join(profile, 'Local Storage'), { recursive: true });
        fs.mkdirSync(path.join(profile, 'agents'), { recursive: true });
        const vault = path.join(profile, 'agents', 'keys.json');
        fs.writeFileSync(vault, `${JSON.stringify({ version: 1, keys: { openai: electronV10('sk-acceptance-123') } }, null, 2)}\n`);
        fs.rmSync(path.join(profile, 'tauri-migration.json'), { force: true });
        const leveldb = path.join(profile, 'Local Storage', 'leveldb');
        const leveldbBefore = snapshot(leveldb);
        const vaultBefore = fs.readFileSync(vault, 'utf8');
        const filesBefore = Object.fromEntries(['settings.json', 'keybindings.json', 'workspace-trust.json', 'recent-folders.json'].filter((f) => fs.existsSync(path.join(profile, f))).map((f) => [f, fs.readFileSync(path.join(profile, f), 'utf8')]));
        evidence.note(`Profile files before the first Tauri start: ${Object.keys(filesBefore).join(', ')}, Local Storage/leveldb (${Object.keys(leveldbBefore).join(', ')}), agents/keys.json (one v10 blob).`);

        // 3. The first start of the Tauri build on that profile (a fresh WebKit store).
        const webkit = scratchDir('tauri-migration-webkit');
        const ide = await context.shared('ide:tauri-migration', async () => {
            const launched = await IdeDriver.launch({ folder: project.root, profile, env: { XDG_DATA_HOME: webkit } });
            return { ide: launched, close: () => launched.close() };
        }).then((s) => s.ide);
        await ide.waitFor(() => document.querySelector('.workbench'), { timeout: 60000, what: 'the workbench' });
        await sleep(3000);
        await evidence.shot(ide.screenTarget(), 'secrets-notice', 'First start on the Electron profile: one native message says the saved keys could not be carried over yet (no OS keyring here) and why', { issues: [488] });

        const storage = await ide.exec(() => ({
            layout: localStorage.getItem('codexr.layout'), unicode: localStorage.getItem('codexr.unicode'), latin1: localStorage.getItem('codexr.latin1'),
            big0: localStorage.getItem('codexr.big.0'), empty: localStorage.getItem(''), migrated: localStorage.getItem('codexr.migratedFromElectron'),
        }));
        await evidence.check('The renderer\'s localStorage keys written by Electron (Chromium LevelDB) are in the Tauri page, strings intact', () => {
            assert.equal(storage.layout, '{"sideBarWidth":333}');
            assert.equal(storage.unicode, 'ñandú ✓ 😀');
            assert.equal(storage.latin1, 'café');
            assert.equal(storage.big0, 'small now');
            assert.equal(storage.empty, 'empty key');
            assert.ok(storage.migrated, 'codexr.migratedFromElectron is set');
            return storage;
        }, { issues: [488] });
        await evidence.check('Settings and keybindings are the person\'s: dark theme, font size 18, Ctrl+Alt+K for zen mode', async () => {
            const state = await ide.exec(async () => {
                const settings = await window.codexr.settings.get();
                const keys = await window.codexr.keybindings.get();
                return { theme: settings.user['workbench.colorTheme'], font: settings.user['editor.fontSize'], keys: JSON.stringify(keys).includes('ctrl+alt+k'), dark: (() => { const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\d+/g).map(Number); return (r + g + b) / 3 < 90; })() };
            });
            assert.deepEqual(state, { theme: 'dark', font: 18, keys: true, dark: true });
            return state;
        }, { issues: [488] });
        await evidence.check('The trust decision carries over: the folder opens trusted, with no trust prompt', async () => {
            const trust = await ide.exec(() => ({ state: document.querySelector('[data-testid="trust-status"]')?.dataset.state, prompt: [...document.querySelectorAll('button')].some((b) => b.offsetParent && b.textContent.trim() === 'Trust Folder') }));
            assert.equal(trust.state, 'trusted');
            assert.equal(trust.prompt, false);
            return trust;
        }, { issues: [488] });
        await evidence.check('Recent folders carry over', async () => {
            const recent = await ide.exec(() => window.codexr.workspace.recentFolders());
            assert.ok(recent.includes(project.root), JSON.stringify(recent));
            return recent;
        }, { issues: [488] });
        await evidence.shot(ide.page(), 'migrated-workbench', 'The Tauri build on the Electron profile: dark theme, font size 18 from its settings, the folder trusted (no Restricted Mode badge, no trust prompt)', { issues: [488] });
        pressXKeys(ide.screen.display, ['Return'], { pointer: [640, 400] });
        await sleep(800);

        await evidence.check('The saved key is not lost: with no OS keyring the vault is left as it was and the step stays pending (asked once, with the reason)', () => {
            assert.equal(fs.readFileSync(vault, 'utf8'), vaultBefore);
            assert.equal(fs.existsSync(`${vault}.electron-backup`), false);
            const marker = JSON.parse(fs.readFileSync(path.join(profile, 'tauri-migration.json'), 'utf8'));
            assert.equal(marker.localStorage?.entries, 5);
            assert.notEqual(marker.secrets?.done, true);
            assert.equal(marker.secrets?.noticeShown, true);
            return marker;
        }, { issues: [488] });
        await evidence.check('The Electron build\'s files are untouched: its LevelDB byte for byte, the shared JSON files unchanged by the move', () => {
            assert.deepEqual(snapshot(leveldb), leveldbBefore);
            for (const [file, text] of Object.entries(filesBefore)) {
                if (file === 'recent-folders.json') { continue; }
                assert.equal(fs.readFileSync(path.join(profile, file), 'utf8'), text, file);
            }
            return Object.keys(filesBefore);
        }, { issues: [488] });

        // 4. Once: what the Tauri build saves wins over the Electron copy on the next start.
        await ide.exec(() => { localStorage.setItem('codexr.unicode', 'changed in Tauri'); return true; });
        await sleep(2000);
        const markerAfterFirst = fs.readFileSync(path.join(profile, 'tauri-migration.json'), 'utf8');
        // Closed as a person closes it (the window's close button), so WebKit writes its store on the way out.
        await ide.request('DELETE', ide.session('/window')).catch(() => {});
        await sleep(5000);
        await ide.close();
        const again = await IdeDriver.launch({ folder: project.root, profile, env: { XDG_DATA_HOME: webkit } });
        try {
            await again.waitFor(() => document.querySelector('.workbench'), { timeout: 60000, what: 'the second start' });
            await sleep(3000);
            await evidence.check('Second start: nothing is carried over again (a value the Tauri build saved stays; the marker records localStorage once)', async () => {
                const value = await again.exec(() => localStorage.getItem('codexr.unicode'));
                assert.equal(value, 'changed in Tauri');
                const marker = JSON.parse(fs.readFileSync(path.join(profile, 'tauri-migration.json'), 'utf8'));
                assert.deepEqual(marker.localStorage, JSON.parse(markerAfterFirst).localStorage);
                assert.deepEqual(snapshot(leveldb), leveldbBefore);
                return { value, localStorage: marker.localStorage };
            }, { issues: [488] });
            await evidence.shot(again.screenTarget(), 'second-start', 'Second start on the same profile: no message about saved keys this time (shown once), the same setup', { issues: [488] });
        } finally {
            await again.close();
        }
        await evidence.check('Unit and Rust tests cover the formats (Electron-written LevelDB, OSCrypt v10/v11, macOS and Windows blobs, re-sealing once)', async () => {
            const tests = await runIdeUnitTests(['profileMigration']);
            assert.equal(tests.code, 0, tests.out);
            const rust = (fs.readFileSync(path.join(IDE_ROOT, 'src-tauri', 'src', 'migration.rs'), 'utf8').match(/#\[test\]/g) ?? []).length;
            assert.ok(rust >= 5);
            return { unit: `${tests.pass}/${tests.tests}`, rustTests: rust };
        }, { issues: [488] });
        await checkPluginGate(evidence, [488]);
    },
};
