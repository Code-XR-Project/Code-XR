/**
 * The folders the person leaves out of every analysis (#1168), by name and at
 * any depth, on top of the built-in lists (analysisFilePolicy.ts here,
 * directory_scan_utils.py in the backend, which gets them through
 * EXCLUDED_FOLDERS_VARIABLE). Each host sets them from its own setting.
 */

export const EXCLUDED_FOLDERS_VARIABLE = 'CODEXR_EXCLUDED_FOLDERS';

let excluded: readonly string[] = [];

/** `vendor, docs/` or `['vendor', 'docs']` as names; undefined when something in it is a path or a pattern, not a name. */
export function parseExcludedFolders(given: unknown): string[] | undefined {
    const parts = Array.isArray(given) ? given : typeof given === 'string' ? given.split(',') : [];
    const names = parts.map((part) => String(part).trim().replace(/^(["'])(.*)\1$/, '$2').replace(/^\.[\\/]/, '').replace(/[\\/]+$/, '').trim()).filter(Boolean);
    if (names.some((name) => /[\\/,*?:<>|"]/.test(name) || /^\.+$/.test(name))) {
        return undefined;
    }
    return names.filter((name, index) => names.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === index);
}

/** Applies a host's setting from the next analysis on; what is not a folder name is left out of it. */
export function setExcludedFolders(given: unknown): void {
    const parts = typeof given === 'string' ? given.split(',') : Array.isArray(given) ? given : [];
    excluded = parts.flatMap((part) => parseExcludedFolders([part]) ?? []).map((name) => name.toLowerCase());
}

export const isExcludedFolder = (name: string): boolean => excluded.includes(name.toLowerCase());

/** The variable's value for the backend. */
export const excludedFoldersValue = (): string => excluded.join(',');
