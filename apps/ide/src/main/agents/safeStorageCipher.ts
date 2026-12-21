import { safeStorage } from '../host/desktop.ts';
import type { SecretCipher } from './keyVault.ts';

/**
 * The desktop's `safeStorage` as the vault's cipher (#482): AES-256-GCM with
 * one key the Rust core keeps in the OS keyring (Keychain on macOS, Credential
 * Manager on Windows, the Secret Service or KWallet on Linux). Without a
 * keyring the backend is `basic_text` and the vault keeps keys in memory only.
 */
export function safeStorageCipher(): SecretCipher {
    return {
        isAvailable: () => safeStorage.isEncryptionAvailable(),
        backend: () => safeStorage.getSelectedStorageBackend(),
        encrypt: (plain) => safeStorage.encryptString(plain),
        decrypt: (cipher) => safeStorage.decryptString(cipher),
        // #498: the key is fetched off the start-up path; writes wait for it.
        isReady: () => safeStorage.isReady(),
        whenReady: () => safeStorage.whenReady(),
    };
}
