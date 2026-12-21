import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BACKUP_SUFFIX, VAULT_FILES, decryptElectronSecret, isElectronCiphertext, migrateSecrets, secretsNoticeBox, type SecretsMigrationHost } from '../src/sidecar/profileMigration.ts';

const IDE_ROOT = path.resolve(import.meta.dirname, '..');

// Written by Electron 45's safeStorage on Linux with gnome-keyring (backend gnome_libsecret),
// app name code-xr-ide; the Secret Service item (schema chrome_libsecret_os_crypt_password_v2,
// application=code-xr-ide) held this password.
const LIBSECRET_PASSWORD = Buffer.from('9uzQDKvWNA2pnb11dQFGgg==');
const ELECTRON_LINUX_V11 = {
    openai: { sealed: 'djExOLpzJ2DF0Kd30Eaovi/utW5bdWWf3em3N7x8KmgLYZ0=', plain: 'sk-test-openai-1234567890' },
    anthropic: { sealed: 'djExizZPqnIXfooC0TusAIpj9ppedE9zvjzPbpq23e9hYU8=', plain: 'sk-ant-ñ-0987654321' },
};

/** Seals as Chromium OSCrypt does (components/os_crypt/sync), for the formats no machine here can write. */
function oscryptCbc(version: 'v10' | 'v11', password: Buffer | string, iterations: number, plain: string): Buffer {
    const key = crypto.pbkdf2Sync(password, 'saltysalt', iterations, 16, 'sha1');
    const cipher = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
    return Buffer.concat([Buffer.from(version), cipher.update(plain, 'utf8'), cipher.final()]);
}

function oscryptGcm(key: Buffer, plain: string): Buffer {
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from('v10'), nonce, body, cipher.getAuthTag()]);
}

describe('Electron safeStorage blobs (#488)', () => {
    it('opens what Electron wrote on Linux with the Secret Service password', () => {
        for (const { sealed, plain } of Object.values(ELECTRON_LINUX_V11)) {
            const blob = Buffer.from(sealed, 'base64');
            assert.ok(isElectronCiphertext(blob));
            assert.equal(decryptElectronSecret(blob, 'linux', LIBSECRET_PASSWORD), plain);
        }
    });

    it('opens Linux v10 blobs without any OS key, and macOS and Windows blobs with theirs', () => {
        assert.equal(decryptElectronSecret(oscryptCbc('v10', 'peanuts', 1, 'basic key'), 'linux', null), 'basic key');
        const keychain = Buffer.from('keychain-password');
        assert.equal(decryptElectronSecret(oscryptCbc('v10', keychain, 1003, 'mac \u2713'), 'darwin', keychain), 'mac \u2713');
        const dpapiKey = crypto.randomBytes(32);
        assert.equal(decryptElectronSecret(oscryptGcm(dpapiKey, 'windows ñ'), 'win32', dpapiKey), 'windows ñ');
    });

    it('refuses a wrong or missing key and anything that is not an OSCrypt blob', () => {
        const blob = Buffer.from(ELECTRON_LINUX_V11.openai.sealed, 'base64');
        assert.throws(() => decryptElectronSecret(blob, 'linux', Buffer.from('wrong')));
        assert.throws(() => decryptElectronSecret(blob, 'linux', null));
        assert.throws(() => decryptElectronSecret(oscryptGcm(crypto.randomBytes(32), 'x'), 'win32', crypto.randomBytes(32)));
        assert.throws(() => decryptElectronSecret(Buffer.from('cxr1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), 'linux', LIBSECRET_PASSWORD));
        assert.equal(isElectronCiphertext(Buffer.from('cxr1')), false);
    });
});

describe('the vault files the migration knows (#488)', () => {
    it('lists every KeyVault file of the Node code', () => {
        const names = new Set(VAULT_FILES.map((vault) => path.posix.basename(vault.file)));
        const found: string[] = [];
        const walk = (dir: string): void => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(full);
                } else if (entry.name.endsWith('.ts')) {
                    for (const match of fs.readFileSync(full, 'utf8').matchAll(/new KeyVault\(path\.join\([^,]+,\s*'([^']+)'\)/g)) {
                        found.push(match[1] ?? '');
                    }
                }
            }
        };
        walk(path.join(IDE_ROOT, 'src'));
        assert.ok(found.length >= 4);
        for (const name of found) {
            assert.ok(names.has(name), `${name} is a KeyVault file the profile migration does not know`);
        }
    });

    it('relies on Electron naming the profile and the OSCrypt key after package.json name', () => {
        // Electron's app.name is package.json productName, else name: the profile folder
        // (~/.config/code-xr-ide...) and the keyring entries the core looks up depend on it.
        const pkg = JSON.parse(fs.readFileSync(path.join(IDE_ROOT, 'package.json'), 'utf8')) as { name: string; productName?: string };
        assert.equal(pkg.name, 'code-xr-ide');
        assert.equal(pkg.productName, undefined);
        assert.match(fs.readFileSync(path.join(IDE_ROOT, 'src', 'sidecar', 'tauriHost.ts'), 'utf8'), /const APP_NAME = 'code-xr-ide';/);
        assert.match(fs.readFileSync(path.join(IDE_ROOT, 'src-tauri', 'src', 'migration.rs'), 'utf8'), /pub const ELECTRON_APP_NAME: &str = "code-xr-ide";/);
        assert.match(fs.readFileSync(path.join(IDE_ROOT, 'src-tauri', 'src', 'native.rs'), 'utf8'), /base\.join\("code-xr-ide"\)/);
    });
});

/** A profile folder with vault files, and a host whose cipher is a readable fake. */
function scratchProfile(vaults: Record<string, Record<string, string>>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-profile-migration-'));
    for (const [file, keys] of Object.entries(vaults)) {
        const full = path.join(dir, ...file.split('/'));
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, `${JSON.stringify({ version: 1, keys }, null, 2)}\n`);
    }
    return dir;
}

function fakeHost(options: { secret?: Buffer | Error; canSeal?: boolean } = {}): SecretsMigrationHost & { marker: Record<string, unknown>; secretAsked: number } {
    const host = {
        platform: 'linux' as NodeJS.Platform,
        marker: {} as Record<string, unknown>,
        secretAsked: 0,
        readMarker: async () => structuredClone(host.marker),
        record: async (step: string, value: unknown) => {
            host.marker[step] = value;
        },
        legacySecret: async () => {
            host.secretAsked += 1;
            const secret = options.secret ?? LIBSECRET_PASSWORD;
            if (secret instanceof Error) {
                throw secret;
            }
            return secret;
        },
        canSeal: () => options.canSeal ?? true,
        seal: (plain: string) => Buffer.concat([Buffer.from('cxr1'), Buffer.from(plain, 'utf8')]),
        keyringProblem: () => 'no Secret Service',
    };
    return host;
}

const readKeys = (dir: string, file: string): Record<string, string> => (JSON.parse(fs.readFileSync(path.join(dir, ...file.split('/')), 'utf8')) as { keys: Record<string, string> }).keys;
const unsealFake = (value: string | undefined): string => Buffer.from(value ?? '', 'base64').subarray(4).toString('utf8');

describe('moving the sealed secrets once (#488)', () => {
    it('seals every Electron entry again, keeps a backup and the Tauri entries, and records it', async () => {
        const tauriEntry = Buffer.from('cxr1already').toString('base64');
        const dir = scratchProfile({
            'agents/keys.json': { openai: ELECTRON_LINUX_V11.openai.sealed, mine: tauriEntry },
            'extensions/secrets.json': { 'pub.ext/token': ELECTRON_LINUX_V11.anthropic.sealed },
        });
        const original = fs.readFileSync(path.join(dir, 'agents', 'keys.json'), 'utf8');
        const host = fakeHost();
        assert.equal(await migrateSecrets(dir, host, () => undefined), null);
        const agents = readKeys(dir, 'agents/keys.json');
        assert.equal(unsealFake(agents['openai']), ELECTRON_LINUX_V11.openai.plain);
        assert.equal(agents['mine'], tauriEntry);
        assert.equal(unsealFake(readKeys(dir, 'extensions/secrets.json')['pub.ext/token']), ELECTRON_LINUX_V11.anthropic.plain);
        assert.equal(fs.readFileSync(path.join(dir, 'agents', `keys.json${BACKUP_SUFFIX}`), 'utf8'), original);
        assert.deepEqual(host.marker['secrets'], { done: true, moved: 2, unreadable: [] });
        if (process.platform !== 'win32') {
            assert.equal(fs.statSync(path.join(dir, 'agents', 'keys.json')).mode & 0o777, 0o600);
        }
        // Once: a second start reads nothing and changes nothing.
        const after = fs.readFileSync(path.join(dir, 'agents', 'keys.json'), 'utf8');
        assert.equal(await migrateSecrets(dir, host, () => undefined), null);
        assert.equal(fs.readFileSync(path.join(dir, 'agents', 'keys.json'), 'utf8'), after);
        assert.equal(host.secretAsked, 1);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('drops what it cannot open and says once which keys to enter again', async () => {
        const v10 = oscryptCbc('v10', 'peanuts', 1, 'basic').toString('base64');
        const dir = scratchProfile({ 'agent-sessions/agent-keys.json': { claude: ELECTRON_LINUX_V11.openai.sealed, gemini: v10 } });
        const host = fakeHost({ secret: new Error('no entry for code-xr-ide') });
        const warnings: string[] = [];
        const notice = await migrateSecrets(dir, host, (message) => warnings.push(message));
        assert.deepEqual(notice, { kind: 'unreadable', reason: 'no entry for code-xr-ide', lost: [{ label: 'profileMigration.vault.agentKeys', ids: ['claude'] }] });
        const keys = readKeys(dir, 'agent-sessions/agent-keys.json');
        assert.deepEqual(Object.keys(keys), ['gemini']);
        assert.equal(unsealFake(keys['gemini']), 'basic');
        assert.ok(fs.readFileSync(path.join(dir, 'agent-sessions', `agent-keys.json${BACKUP_SUFFIX}`), 'utf8').includes(ELECTRON_LINUX_V11.openai.sealed));
        assert.ok(warnings.some((message) => message.includes('no entry for code-xr-ide')));
        const box = secretsNoticeBox(notice!);
        assert.match(box.detail, /Coding agents: API keys.*: claude/);
        assert.match(box.detail, /no entry for code-xr-ide/);
        assert.equal(await migrateSecrets(dir, host, () => undefined), null);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('without a keyring touches nothing, says so once and tries again on the next start', async () => {
        const dir = scratchProfile({ 'agents/keys.json': { openai: ELECTRON_LINUX_V11.openai.sealed } });
        const before = fs.readFileSync(path.join(dir, 'agents', 'keys.json'), 'utf8');
        const host = fakeHost({ canSeal: false });
        const notice = await migrateSecrets(dir, host, () => undefined);
        assert.equal(notice?.kind, 'no-keyring');
        assert.match(secretsNoticeBox(notice!).detail, /no Secret Service/);
        assert.equal(await migrateSecrets(dir, host, () => undefined), null, 'the message is shown once');
        assert.equal(fs.readFileSync(path.join(dir, 'agents', 'keys.json'), 'utf8'), before);
        assert.equal(fs.existsSync(path.join(dir, 'agents', `keys.json${BACKUP_SUFFIX}`)), false);
        // A keyring appears: the keys move then.
        const later = fakeHost();
        later.marker = host.marker;
        assert.equal(await migrateSecrets(dir, later, () => undefined), null);
        assert.equal(unsealFake(readKeys(dir, 'agents/keys.json')['openai']), ELECTRON_LINUX_V11.openai.plain);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('a profile with no Electron secrets is recorded without asking the OS for anything', async () => {
        const dir = scratchProfile({ 'agents/keys.json': { mine: Buffer.from('cxr1x').toString('base64') } });
        const host = fakeHost();
        assert.equal(await migrateSecrets(dir, host, () => undefined), null);
        assert.deepEqual(host.marker['secrets'], { done: true, moved: 0 });
        assert.equal(host.secretAsked, 0);
        fs.rmSync(dir, { recursive: true, force: true });
    });
});
