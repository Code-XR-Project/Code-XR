import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { t, type MessageKey } from '../shared/i18n/i18n.ts';

/**
 * The secrets half of the one-time move from the Electron build's profile
 * (R10 #488; the localStorage half is src-tauri/src/migration.rs).
 *
 * Both builds use the same profile folder, so every vault file (KeyVault,
 * src/main/agents/keyVault.ts) is read in place. Its entries are base64
 * ciphertexts, and the Electron build's are Chromium OSCrypt blobs that the
 * Tauri build's safeStorage (AES-256-GCM with a key in the OS keyring,
 * tauriHost.ts) cannot open. Once, at start-up and before any vault is
 * read, each such entry is opened with the key OSCrypt used (asked of the
 * core, which reads it from the OS store) and sealed again with the Tauri
 * cipher. Entries that cannot be opened are dropped from the live file and
 * the person is told once which keys to enter again. Every rewritten file is
 * first copied to `<file>.electron-backup`: the Electron build's ciphertexts
 * are never lost.
 *
 * The OSCrypt formats (Chromium components/os_crypt/sync, as Electron 45
 * writes them; checked against blobs Electron wrote on Linux):
 * - Linux `v10`: AES-128-CBC, IV of 16 spaces, key PBKDF2-SHA1("peanuts", "saltysalt", 1 iteration).
 *   `v11`: the same with the Secret Service / KWallet password instead of "peanuts".
 * - macOS `v10`: AES-128-CBC, the same IV, key PBKDF2-SHA1(Keychain password, "saltysalt", 1003 iterations).
 * - Windows `v10`: AES-256-GCM with the DPAPI-protected key of `Local State`, a 12-byte nonce
 *   after the prefix and the 16-byte tag at the end.
 */

/** Every KeyVault file, relative to the profile folder (the `new KeyVault(...)` calls in src/main; a unit test checks the list). */
export const VAULT_FILES: ReadonlyArray<{ readonly file: string; readonly label: MessageKey }> = [
    { file: 'agents/keys.json', label: 'profileMigration.vault.agents' },
    { file: 'agent-sessions/agent-keys.json', label: 'profileMigration.vault.agentKeys' },
    { file: 'agent-sessions/local-model-keys.json', label: 'profileMigration.vault.localModels' },
    { file: 'extensions/secrets.json', label: 'profileMigration.vault.extensions' },
];

export const BACKUP_SUFFIX = '.electron-backup';
const SALT = 'saltysalt';
const CBC_IV = Buffer.alloc(16, 0x20);

/** True for a Chromium OSCrypt blob (what the Electron build's safeStorage wrote). */
export function isElectronCiphertext(sealed: Buffer): boolean {
    const version = sealed.subarray(0, 3).toString('latin1');
    return version === 'v10' || version === 'v11';
}

/** Whether opening this blob needs the key held by the OS (Linux `v10` does not). */
export function needsOsSecret(sealed: Buffer, platform: NodeJS.Platform): boolean {
    return !(platform === 'linux' && sealed.subarray(0, 3).toString('latin1') === 'v10');
}

/** Opens an Electron safeStorage blob; throws when it cannot (wrong key, damaged, unknown format). */
export function decryptElectronSecret(sealed: Buffer, platform: NodeJS.Platform, osSecret: Buffer | null): string {
    const version = sealed.subarray(0, 3).toString('latin1');
    if (!isElectronCiphertext(sealed)) {
        throw new Error('not an Electron safeStorage blob');
    }
    let plain: Buffer;
    if (platform === 'win32') {
        if (version !== 'v10' || !osSecret || osSecret.length !== 32 || sealed.length < 3 + 12 + 16) {
            throw new Error('not a Windows OSCrypt blob, or no key');
        }
        const decipher = crypto.createDecipheriv('aes-256-gcm', osSecret, sealed.subarray(3, 15));
        decipher.setAuthTag(sealed.subarray(sealed.length - 16));
        plain = Buffer.concat([decipher.update(sealed.subarray(15, sealed.length - 16)), decipher.final()]);
    } else {
        let password: Buffer | string;
        let iterations = 1;
        if (platform === 'darwin') {
            iterations = 1003;
            password = osSecret ?? Buffer.alloc(0);
        } else {
            password = version === 'v10' ? 'peanuts' : (osSecret ?? Buffer.alloc(0));
        }
        if (typeof password !== 'string' && password.length === 0) {
            throw new Error('no key');
        }
        const key = crypto.pbkdf2Sync(password, SALT, iterations, 16, 'sha1');
        const decipher = crypto.createDecipheriv('aes-128-cbc', key, CBC_IV);
        plain = Buffer.concat([decipher.update(sealed.subarray(3)), decipher.final()]);
    }
    // A wrong CBC key passes the padding check about once in 256 tries: the text must be UTF-8 too.
    return new TextDecoder('utf-8', { fatal: true }).decode(plain);
}

/** What the migration needs from the outside: the core and the Tauri cipher. */
export interface SecretsMigrationHost {
    readonly platform: NodeJS.Platform;
    /** The migration marker (src-tauri/src/migration.rs). */
    readMarker(): Promise<Record<string, unknown>>;
    record(step: string, value: unknown): Promise<void>;
    /** The OS-held key OSCrypt used (`migration.electronSecretKey`); rejects with the reason. */
    electronSecret(): Promise<Buffer>;
    /** The Tauri build's safeStorage. */
    canSeal(): boolean;
    seal(plain: string): Buffer;
    /** Why there is no keyring, for the message. */
    keyringProblem(): string;
}

/** The message to show once, or null. */
export interface SecretsNotice {
    readonly kind: 'unreadable' | 'no-keyring';
    readonly reason: string;
    /** Each vault's label with the ids it lost, for 'unreadable'. */
    readonly lost: ReadonlyArray<{ readonly label: MessageKey; readonly ids: readonly string[] }>;
}

interface VaultContents {
    readonly file: string;
    readonly label: MessageKey;
    readonly text: string;
    readonly keys: Record<string, string>;
}

function readVaultFile(userData: string, file: string, label: MessageKey): VaultContents | null {
    const full = path.join(userData, ...file.split('/'));
    let text: string;
    try {
        text = fs.readFileSync(full, 'utf8');
    } catch {
        return null;
    }
    try {
        const parsed = JSON.parse(text) as { keys?: unknown } | null;
        const keys = parsed && typeof parsed.keys === 'object' && parsed.keys !== null ? (parsed.keys as Record<string, unknown>) : {};
        return { file: full, label, text, keys: Object.fromEntries(Object.entries(keys).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) };
    } catch {
        return null;
    }
}

function writePrivate(file: string, text: string): void {
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, file);
}

/**
 * Moves the Electron build's sealed secrets to the Tauri cipher, once. Never
 * throws: a failure is logged and recorded, and the IDE starts as it would.
 */
export async function migrateSecrets(userData: string, host: SecretsMigrationHost, warn: (message: string) => void): Promise<SecretsNotice | null> {
    const marker = await host.readMarker().catch(() => ({}) as Record<string, unknown>);
    const previous = (marker['secrets'] ?? null) as { done?: unknown; noticeShown?: unknown } | null;
    if (previous?.done === true) {
        return null;
    }
    const vaults = VAULT_FILES.map(({ file, label }) => readVaultFile(userData, file, label)).filter((vault): vault is VaultContents => vault !== null);
    const legacy = (vault: VaultContents): string[] => Object.keys(vault.keys).filter((id) => isElectronCiphertext(Buffer.from(vault.keys[id] ?? '', 'base64')));
    const pending = vaults.filter((vault) => legacy(vault).length > 0);
    if (pending.length === 0) {
        await host.record('secrets', { done: true, moved: 0 }).catch(() => undefined);
        return null;
    }
    if (!host.canSeal()) {
        // Nothing is touched: the keys move on a later start, once a keyring is there.
        const reason = host.keyringProblem();
        warn(`Secrets saved by the Electron build are not carried over yet: ${reason}.`);
        const notice = previous?.noticeShown === true ? null : ({ kind: 'no-keyring', reason, lost: [] } satisfies SecretsNotice);
        await host.record('secrets', { done: false, reason, noticeShown: true }).catch(() => undefined);
        return notice;
    }
    let osSecret: Buffer | null = null;
    let reason = '';
    const needsSecret = pending.some((vault) => legacy(vault).some((id) => needsOsSecret(Buffer.from(vault.keys[id] ?? '', 'base64'), host.platform)));
    if (needsSecret) {
        try {
            osSecret = await host.electronSecret();
        } catch (error) {
            reason = error instanceof Error ? error.message : String(error);
            warn(`The Electron build's secret key is not available: ${reason}`);
        }
    }
    let moved = 0;
    const lost: Array<{ label: MessageKey; ids: string[] }> = [];
    for (const vault of pending) {
        const keys: Record<string, string> = { ...vault.keys };
        const ids: string[] = [];
        for (const id of legacy(vault)) {
            try {
                const plain = decryptElectronSecret(Buffer.from(vault.keys[id] ?? '', 'base64'), host.platform, osSecret);
                keys[id] = host.seal(plain).toString('base64');
                moved += 1;
            } catch (error) {
                reason ||= error instanceof Error ? error.message : String(error);
                delete keys[id];
                ids.push(id);
            }
        }
        try {
            const backup = `${vault.file}${BACKUP_SUFFIX}`;
            if (!fs.existsSync(backup)) {
                writePrivate(backup, vault.text);
            }
            writePrivate(vault.file, `${JSON.stringify({ version: 1, keys }, null, 2)}\n`);
        } catch (error) {
            warn(`Could not rewrite ${vault.file}: ${String(error)}`);
            await host.record('secrets', { done: false, error: String(error) }).catch(() => undefined);
            return null;
        }
        if (ids.length > 0) {
            lost.push({ label: vault.label, ids });
        }
    }
    await host.record('secrets', { done: true, moved, unreadable: lost.flatMap((entry) => entry.ids), ...(reason ? { reason } : {}) }).catch(() => undefined);
    return lost.length > 0 ? { kind: 'unreadable', reason: reason || 'unknown', lost } : null;
}

/** The message box for a notice, with Electron's options. */
export function secretsNoticeBox(notice: SecretsNotice): { type: 'warning'; title: string; message: string; detail: string; buttons: string[]; noLink: true } {
    if (notice.kind === 'no-keyring') {
        return { type: 'warning', title: t('profileMigration.title'), message: t('profileMigration.noKeyringMessage'), detail: t('profileMigration.noKeyringDetail', { reason: notice.reason }), buttons: [t('dialog.ok')], noLink: true };
    }
    const list = notice.lost.map((entry) => `- ${t(entry.label)}: ${entry.ids.join(', ')}`).join('\n');
    return { type: 'warning', title: t('profileMigration.title'), message: t('profileMigration.unreadableMessage'), detail: t('profileMigration.unreadableDetail', { reason: notice.reason, list }), buttons: [t('dialog.ok')], noLink: true };
}
