import fs from 'node:fs/promises';
import { replaceFile } from '@codexr/core/common/replaceFile';
import { KeyedSerialQueue, SerialQueue } from '@codexr/core/common/serialTasks';
import { stripJsonc } from '@codexr/mcp-config/jsonc.js';
import {
    cleanSettings, formatSettingsFile, parseSettingsFile, resolveSettings, settingDefinition, validSettingValue,
    type SettingScope, type SettingValues,
} from '../../shared/settings.ts';
import type { SettingsReport } from '../../shared/api.ts';
import { errorText } from '../../shared/errorText.ts';
import type { Workspace } from '../workspace/workspace.ts';

/**
 * Settings storage (#18, part 2). The user's settings are one JSON file in
 * the IDE's user-data folder, kept in memory and read again before each
 * change (O2, #504); the folder's are
 * `.codexr/settings.json` in the open folder, read through the workspace
 * (so its path checks apply) every time they are asked for, which is how an
 * edit made in the editor takes effect. Writes keep keys this version does
 * not know (a newer IDE's), go through a temporary file and a rename, and
 * only ever store values the schema accepts.
 */

export const FOLDER_SETTINGS_DIR = '.codexr';
export const FOLDER_SETTINGS_PATH = `${FOLDER_SETTINGS_DIR}/settings.json`;

export interface SettingsStorage {
    /** Null when there is no file; rejects when there is one that cannot be read. */
    read(): Promise<string | null>;
    write(text: string): Promise<void>;
}

/** The user's settings file; in the smoke run, memory only. */
export function fileStorage(file: string): SettingsStorage {
    const writes = new SerialQueue();
    return {
        read: () => fs.readFile(file, 'utf8').catch(missingIsNull),
        write(text) {
            return writes.run(() => replaceFile(file, text));
        },
    };
}

/** Any other failure (a file held by another program) is not an empty file: writing over it would lose what it holds. */
function missingIsNull(error: unknown): null {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
    }
    throw error;
}

export function memoryStorage(initial: string | null = null): SettingsStorage {
    let text = initial;
    return { read: async () => text, write: async (next) => { text = next; } };
}

/** Everything a settings file holds, known keys or not (written back as is). */
function rawObject(text: string | null): Record<string, unknown> {
    if (!text || text.trim() === '') {
        return {};
    }
    try {
        const parsed: unknown = JSON.parse(stripJsonc(text));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...(parsed as Record<string, unknown>) } : {};
    } catch {
        return {};
    }
}

function applyChange(raw: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
    const next = { ...raw };
    if (value === null || value === undefined) {
        delete next[key];
        return next;
    }
    const valid = validSettingValue(key, value);
    if (valid === undefined) {
        throw new Error(`Not a valid value for ${key}.`);
    }
    next[key] = valid;
    return next;
}


export class SettingsService {
    private userRaw: Record<string, unknown> = {};
    private userError: string | null = null;
    private userWrites: Promise<void> = Promise.resolve();
    /** Changes to one folder's file run one at a time, so each sees the one before. */
    private readonly folderWrites = new KeyedSerialQueue<string>();
    private readonly loaded: Promise<void>;
    private readonly storage: SettingsStorage;

    constructor(storage: SettingsStorage) {
        this.storage = storage;
        this.loaded = this.reloadUser();
    }

    async reloadUser(): Promise<void> {
        let text: string | null;
        try {
            text = await this.storage.read();
        } catch (error) {
            // What was read before stays in force.
            this.userError = `Your settings file could not be read: ${errorText(error)}`;
            return;
        }
        const parsed = parseSettingsFile(text ?? '');
        this.userError = parsed.error === null ? null : `Your settings file could not be read: ${parsed.error}`;
        this.userRaw = rawObject(text);
    }

    private get user(): SettingValues {
        return cleanSettings(this.userRaw);
    }

    async snapshot(workspace: Workspace | null): Promise<SettingsReport> {
        await this.loaded;
        const errors = this.userError ? [this.userError] : [];
        let folder: SettingValues | null = null;
        if (workspace) {
            const parsed = await readFolderFile(workspace).then(
                (text) => parseSettingsFile(text ?? ''),
                (error: unknown) => ({ values: {}, error: errorText(error) }),
            );
            folder = parsed.values;
            if (parsed.error) {
                errors.push(`${FOLDER_SETTINGS_PATH} could not be read: ${parsed.error}`);
            }
        }
        return { ...resolveSettings(this.user, folder), errors };
    }

    /** Sets (or with null, removes) `key` in one scope and returns the new snapshot. */
    async update(workspace: Workspace | null, scope: unknown, key: unknown, value: unknown): Promise<SettingsReport> {
        await this.loaded;
        if (typeof key !== 'string' || !settingDefinition(key)) {
            throw new Error('Unknown setting.');
        }
        if (scope === 'user') {
            await this.updateUser(key, value);
        } else if (scope === 'folder') {
            if (settingDefinition(key)?.userOnly) {
                throw new Error('This setting can only be set for the user.');
            }
            if (!workspace) {
                throw new Error('Open a folder to change its settings.');
            }
            await this.folderWrites.run(workspace.root, async () => {
                const text = await readFolderFile(workspace);
                if (text !== null && parseSettingsFile(text).error) {
                    throw new Error(`${FOLDER_SETTINGS_PATH} could not be read; fix it in the editor first.`);
                }
                await writeFolderFile(workspace, formatSettingsFile(applyChange(rawObject(text), key, value)));
            });
        } else {
            throw new Error('Unknown settings scope.');
        }
        return this.snapshot(workspace);
    }

    /**
     * O2 (#504): a user-scope change starts from the file on disk (an edit made
     * outside the IDE is kept) and refuses to write over a file that does not
     * parse: its contents would read as {} and the rest of the user's settings
     * would be lost. Changes run one at a time, so each sees the one before.
     */
    private updateUser(key: string, value: unknown): Promise<void> {
        const run = this.userWrites.catch(() => undefined).then(async () => {
            await this.reloadUser();
            if (this.userError) {
                throw new Error(`The setting was not changed: ${this.userError}. Fix settings.json and try again.`);
            }
            const next = applyChange(this.userRaw, key, value);
            await this.storage.write(formatSettingsFile(next));
            this.userRaw = next;
        });
        this.userWrites = run;
        return run;
    }

    /** Creates the folder's settings file if needed and returns its workspace path, for the editor. */
    async ensureFolderFile(workspace: Workspace): Promise<string> {
        if ((await readFolderFile(workspace)) === null) {
            await writeFolderFile(workspace, '{\n}\n');
        }
        return FOLDER_SETTINGS_PATH;
    }
}

/** The folder's settings as text, null when it has none; rejects when there is a file that cannot be read. */
async function readFolderFile(workspace: Workspace): Promise<string | null> {
    const content = await workspace.readFile(FOLDER_SETTINGS_PATH).catch(missingIsNull);
    if (content && content.kind !== 'text') {
        throw new Error('it is not a text file');
    }
    return content?.text ?? null;
}

async function writeFolderFile(workspace: Workspace, text: string): Promise<void> {
    await workspace.createEntry('', FOLDER_SETTINGS_DIR, 'directory').catch(() => undefined);
    await workspace.createEntry(FOLDER_SETTINGS_DIR, 'settings.json', 'file').catch(() => undefined);
    await workspace.writeFile(FOLDER_SETTINGS_PATH, text);
}

export type { SettingScope };
