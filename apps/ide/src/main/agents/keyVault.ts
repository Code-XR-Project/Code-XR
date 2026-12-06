import fs from 'node:fs';
import path from 'node:path';
import type { KeyStorage, SecretStoreStatus } from '../../shared/agents.ts';

/**
 * The slice of the desktop's `safeStorage` the vault needs, as an interface so
 * the tests can run without the core (see safeStorageCipher.ts for the real one).
 */
export interface SecretCipher {
    /** True when strings can be encrypted with an OS-backed key. */
    isAvailable(): boolean;
    /** The backend name, for the settings page and for refusing `basic_text`. */
    backend(): string;
    encrypt(plain: string): Buffer;
    decrypt(cipher: Buffer): string;
    /**
     * #498: false while the OS key is still being fetched (off the start-up path) and the
     * profile migration may still rewrite the vault files. Absent: always ready.
     */
    isReady?(): boolean;
    /** Resolves once `isReady()` is true. */
    whenReady?(): Promise<void>;
}

/**
 * `basic_text` is what the desktop reports without an OS keyring (the name
 * Chromium gives its hard-coded-password fallback, which is obfuscation, not
 * protection). The vault treats it like no store at all.
 */
const WEAK_BACKENDS: ReadonlySet<string> = new Set(['basic_text', 'unknown']);

interface VaultFile {
    readonly version: 1;
    /** Provider id -> base64 ciphertext. */
    readonly keys: Record<string, string>;
}

/**
 * Stores provider API keys (#A1). With a real OS secret store, keys are
 * encrypted with it and written to one JSON file of ciphertexts; without one,
 * they are held in memory for this run only and never touch the disk. The
 * plaintext never leaves the main process: callers outside it only get
 * `hint()` and `storageOf()`.
 *
 * #498: the OS key may arrive after the vault is made (the keyring is asked
 * off the start-up path). Until the cipher is ready the vault decrypts
 * nothing and every write waits; once it is, the file is read again (the
 * profile migration may have sealed its entries again in the meantime).
 */
export class KeyVault {
    private readonly file: string;
    private readonly cipher: SecretCipher;
    private encrypted: Record<string, string>;
    private readonly sessionKeys = new Map<string, string>();
    private writing: Promise<void> = Promise.resolve();
    /** Whether the file was read with the cipher ready (#498). */
    private readWhenReady: boolean;

    constructor(file: string, cipher: SecretCipher) {
        this.file = file;
        this.cipher = cipher;
        this.encrypted = readVault(file);
        this.readWhenReady = this.cipherReady();
    }

    status(): SecretStoreStatus {
        this.refresh();
        return { available: this.canPersist(), backend: this.cipher.backend() };
    }

    /** Saves a key; resolves once it is on disk (or held, when no store exists). */
    async set(providerId: string, apiKey: string): Promise<KeyStorage> {
        await this.ready();
        const key = apiKey.trim();
        if (!key) {
            await this.delete(providerId);
            return 'none';
        }
        if (!this.canPersist()) {
            this.sessionKeys.set(providerId, key);
            if (Object.hasOwn(this.encrypted, providerId)) {
                await this.write({ ...this.encrypted, [providerId]: undefined });
            }
            return 'session-only';
        }
        this.sessionKeys.delete(providerId);
        const cipherText = this.cipher.encrypt(key).toString('base64');
        await this.write({ ...this.encrypted, [providerId]: cipherText });
        return 'os-encrypted';
    }

    /** The plaintext key, for the provider adapters in the main process only. */
    get(providerId: string): string | undefined {
        this.refresh();
        const session = this.sessionKeys.get(providerId);
        if (session !== undefined) {
            return session;
        }
        const stored = this.encrypted[providerId];
        if (stored === undefined || !this.cipher.isAvailable()) {
            return undefined;
        }
        try {
            return this.cipher.decrypt(Buffer.from(stored, 'base64'));
        } catch {
            // Encrypted by another OS user or machine: unreadable, ask again.
            return undefined;
        }
    }

    storageOf(providerId: string): KeyStorage {
        this.refresh();
        if (this.sessionKeys.has(providerId)) {
            return 'session-only';
        }
        return Object.hasOwn(this.encrypted, providerId) ? 'os-encrypted' : 'none';
    }

    /** The last four characters of the key, or '' when there is none. */
    hint(providerId: string): string {
        const key = this.get(providerId);
        return key && key.length > 8 ? key.slice(-4) : '';
    }

    async delete(providerId: string): Promise<void> {
        await this.ready();
        this.sessionKeys.delete(providerId);
        if (Object.hasOwn(this.encrypted, providerId)) {
            await this.write({ ...this.encrypted, [providerId]: undefined });
        }
    }

    private cipherReady(): boolean {
        return this.cipher.isReady?.() ?? true;
    }

    /** Waits for the cipher (#498), then reads the file again if it was read before. */
    private async ready(): Promise<void> {
        if (!this.cipherReady()) {
            await this.cipher.whenReady?.();
        }
        this.refresh();
    }

    /** The first use after the cipher became ready reads the file again: nothing was written before (#498). */
    private refresh(): void {
        if (!this.readWhenReady && this.cipherReady()) {
            this.readWhenReady = true;
            this.encrypted = readVault(this.file);
        }
    }

    private canPersist(): boolean {
        return this.cipher.isAvailable() && !WEAK_BACKENDS.has(this.cipher.backend());
    }

    private write(next: Record<string, string | undefined>): Promise<void> {
        const keys: Record<string, string> = {};
        for (const [id, value] of Object.entries(next)) {
            if (value !== undefined) {
                keys[id] = value;
            }
        }
        this.encrypted = keys;
        const body: VaultFile = { version: 1, keys };
        const text = `${JSON.stringify(body, null, 2)}\n`;
        this.writing = this.writing.catch(() => undefined).then(async () => {
            await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
            const temporary = `${this.file}.${process.pid}.tmp`;
            // 0o600: on POSIX, only this user may read even the ciphertext.
            await fs.promises.writeFile(temporary, text, { encoding: 'utf8', mode: 0o600 });
            await fs.promises.rename(temporary, this.file);
        });
        return this.writing;
    }
}

function readVault(file: string): Record<string, string> {
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<VaultFile>;
        const keys = parsed && typeof parsed.keys === 'object' && parsed.keys !== null ? parsed.keys : {};
        return Object.fromEntries(Object.entries(keys).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    } catch {
        return {};
    }
}
