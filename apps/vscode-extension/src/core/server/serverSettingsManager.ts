import * as fs from 'fs';
import * as path from 'path';
import { generateNonce } from '../../shared/nonceGenerator';
import { getLogger } from '../../platform/logging/sink';
import {
    DEFAULT_REMOTE_ACCESS_SETTINGS,
    RemoteAccessSettings,
} from '../remote-access/remoteAccessModel';
import { replaceFile } from '../common/replaceFile';
import { SerialQueue } from '../common/serialTasks';
import { getHost } from '../host/hostRegistry';
import type { CoreContext } from '../host/hostPaths';

const logger = getLogger('SERVER_SETTINGS');

/**
 * Structured server configuration interface
 */
export interface ServerSettings {
    mode: 'HTTP' | 'HTTPS';
    https: {
        certSource: 'default' | 'custom';
        certPath: string;
        keyPath: string;
    };
    defaultPort: number;
    launch: {
        autoOpen: boolean;
        openMode: 'browser' | 'lateralPanel';
    };
    /** Whether a server that starts opens to the local network, for who has its link (lanLinks.ts, #1220). */
    localNetwork: boolean;
    remoteAccess: RemoteAccessSettings;
    configNonce: string;
    version: string;
}

/**
 * Default server settings
 */
export const DEFAULT_SERVER_SETTINGS: ServerSettings = {
    mode: 'HTTPS',
    https: {
        certSource: 'default',
        certPath: '',
        keyPath: '',
    },
    defaultPort: 3000,
    launch: {
        autoOpen: true,
        openMode: 'browser',
    },
    localNetwork: true,
    remoteAccess: { ...DEFAULT_REMOTE_ACCESS_SETTINGS },
    configNonce: generateNonce(),
    version: '1.2.0',
};

/**
 * Server Settings Manager
 * Handles structured storage and retrieval of server configuration using file system.
 */
export class ServerSettingsManager {
    private static instance: ServerSettingsManager;
    private settings: ServerSettings;
    private readonly SETTINGS_FILENAME = 'server-settings.json';
    private settingsFilePath: string;
    private initializationPromise: Promise<void> | null = null;
    private initialized = false;
    /** The file as this window last read or wrote it: every window shares it. */
    private fileVersion: string | null = null;
    private readonly updates = new SerialQueue();

    private constructor(context: CoreContext) {
        this.settings = { ...DEFAULT_SERVER_SETTINGS, configNonce: generateNonce() };
        this.settingsFilePath = path.join(context.globalStorageUri.fsPath, this.SETTINGS_FILENAME);
        this.ensureStorageDirectory();
    }

    /**
     * Ensure the global storage directory exists.
     */
    private ensureStorageDirectory(): void {
        const storageDir = path.dirname(this.settingsFilePath);
        if (!fs.existsSync(storageDir)) {
            fs.mkdirSync(storageDir, { recursive: true });
        }
    }

    /**
     * Get singleton instance.
     */
    public static getInstance(context?: CoreContext): ServerSettingsManager {
        if (!ServerSettingsManager.instance) {
            if (!context) {
                throw new Error('SERVER: Context required for first initialization');
            }
            ServerSettingsManager.instance = new ServerSettingsManager(context);
        }
        return ServerSettingsManager.instance;
    }

    /**
     * Ensure settings have been loaded from disk.
     */
    public async ensureInitialized(): Promise<void> {
        if (this.initialized) {
            return;
        }

        if (!this.initializationPromise) {
            this.initializationPromise = this.restoreServerSettingsInternal();
        }

        await this.initializationPromise;
    }

    /**
     * Get current server settings.
     */
    public getServerSettings(): ServerSettings {
        this.followFile();
        return this.deepMerge({}, this.settings);
    }

    /**
     * Update server settings.
     */
    public async updateServerSettings(updates: Partial<ServerSettings>): Promise<void> {
        await this.ensureInitialized();

        await this.updates.run(async () => {
            this.followFile();
            this.settings = this.withRuntimeNonce(this.deepMerge(this.settings, updates));
            await this.persistSettings();
        });
        getHost().signal({ kind: 'refresh', view: 'servers' });
    }

    /** Takes what another window saved since this one last looked; a file that cannot be read now changes nothing. */
    private followFile(): void {
        if (!this.initialized) {
            return;
        }
        try {
            const version = this.versionOnDisk();
            if (version === null || version === this.fileVersion) {
                return;
            }
            const content = fs.readFileSync(this.settingsFilePath, 'utf8');
            this.fileVersion = version; // Read once: damaged text does not get better until it is saved again.
            this.settings = this.withRuntimeNonce(this.normalizePersistedSettings(JSON.parse(content) as Partial<ServerSettings>));
        } catch (error) {
            logger.warn('The saved server settings cannot be read; the ones in use stay.', error);
        }
    }

    private versionOnDisk(): string | null {
        const stats = fs.statSync(this.settingsFilePath, { throwIfNoEntry: false });
        return stats ? `${stats.mtimeMs}:${stats.size}:${stats.ino}` : null;
    }

    /**
     * Restore server settings from file system.
     */
    private async restoreServerSettingsInternal(): Promise<void> {
        try {
            if (!fs.existsSync(this.settingsFilePath)) {
                this.settings = this.withRuntimeNonce({ ...DEFAULT_SERVER_SETTINGS });
                await this.persistSettings();
                this.initialized = true;
                return;
            }

            this.fileVersion = this.versionOnDisk();
            const fileContent = await fs.promises.readFile(this.settingsFilePath, 'utf8');
            const savedSettings = JSON.parse(fileContent) as Partial<ServerSettings>;
            const normalizedPersistedSettings = this.normalizePersistedSettings(savedSettings);
            const shouldPersist = this.shouldPersistNormalizedSettings(savedSettings, normalizedPersistedSettings);

            this.settings = this.withRuntimeNonce(normalizedPersistedSettings);

            if (shouldPersist) {
                await this.persistSettings();
            }

            this.initialized = true;
        } catch (error) {
            logger.warn('Failed to restore server settings, falling back to defaults.', error);
            // Left as it is: it may be readable a moment later (an antivirus, another window).
            this.settings = this.withRuntimeNonce({ ...DEFAULT_SERVER_SETTINGS });
            this.initialized = true;
        }
    }

    /**
     * Persist settings to file system.
     */
    private async persistSettings(): Promise<void> {
        const persistedSettings = this.toPersistedSettings(this.settings);
        const settingsJson = JSON.stringify(persistedSettings, null, 2);
        await replaceFile(this.settingsFilePath, settingsJson);
        this.fileVersion = this.versionOnDisk();
    }

    /**
     * Reset settings to defaults.
     */
    public async resetSettings(): Promise<void> {
        await this.ensureInitialized();
        await this.updates.run(async () => {
            this.settings = this.withRuntimeNonce({ ...DEFAULT_SERVER_SETTINGS });
            await this.persistSettings();
        });
        getHost().signal({ kind: 'refresh', view: 'servers' });
    }

    /**
     * Get the path to the settings file.
     */
    public getSettingsFilePath(): string {
        return this.settingsFilePath;
    }

    /**
     * Deep merge utility for partial updates.
     */
    private deepMerge(target: any, source: any): any {
        const result = { ...target };

        for (const key in source) {
            if (source[key] !== null && typeof source[key] === 'object' && !Array.isArray(source[key])) {
                result[key] = this.deepMerge(target[key] || {}, source[key]);
            } else {
                result[key] = source[key];
            }
        }

        return result;
    }

    private normalizePersistedSettings(savedSettings: Partial<ServerSettings>): ServerSettings {
        const mergedSettings = this.deepMerge(DEFAULT_SERVER_SETTINGS, savedSettings);
        return {
            ...mergedSettings,
            configNonce: mergedSettings.configNonce || DEFAULT_SERVER_SETTINGS.configNonce,
        };
    }

    private shouldPersistNormalizedSettings(
        savedSettings: Partial<ServerSettings>,
        normalizedSettings: ServerSettings,
    ): boolean {
        const persistedSavedSettings = this.normalizeForComparison(savedSettings);
        const persistedNormalizedSettings = this.normalizeForComparison(normalizedSettings);
        return JSON.stringify(persistedSavedSettings) !== JSON.stringify(persistedNormalizedSettings);
    }

    private normalizeForComparison(settings: Partial<ServerSettings>): Partial<ServerSettings> {
        const sanitizedSettings = { ...settings };
        if (!sanitizedSettings.configNonce) {
            delete sanitizedSettings.configNonce;
        }
        return sanitizedSettings;
    }

    private withRuntimeNonce(settings: ServerSettings): ServerSettings {
        return {
            ...settings,
            configNonce: generateNonce(),
        };
    }

    private toPersistedSettings(settings: ServerSettings): ServerSettings {
        return {
            ...settings,
        };
    }
}

