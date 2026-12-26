import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * An export is a folder to give to somebody: it must not carry where the
 * project is on this computer, nor its user name (#1232). The analysis names
 * its files by absolute path, and the scene joins its datasets by it, so
 * every file of the package gets the same replacement: the project's folder
 * becomes its name and the home folder `~`. Works on the text, not on parsed
 * JSON, so formatting stays and `index.html` is covered too.
 */

const TEXT_FILES = /\.(json|jsonl|html?|md|txt|csv)$/i;

export interface LocalPathReplacement {
    /** An absolute path of this computer. */
    readonly from: string;
    /** What stands for it. */
    readonly to: string;
    /** Letters match in any case (a path of a file system that ignores it). */
    readonly anyCase?: boolean;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One character of a path as a file may write it: as it is, escaped in JSON or in a URL. */
function characterPattern(character: string): string {
    if (character === '/' || character === '\\') {
        // `\\` first: an escaped separator is one separator.
        return '(?:\\\\\\\\|\\\\|/|%2F|%5C)';
    }
    const forms = [escapeRegExp(character)];
    if (!/[\w.\-~]/.test(character)) {
        forms.push(escapeRegExp(encodeURIComponent(character)));
    }
    if (character === '"') {
        forms.unshift('\\\\"');
    }
    if (character > '\u007e') {
        forms.push([...character].flatMap((point) => Array.from({ length: point.length }, (_, index) => `\\\\u${point.charCodeAt(index).toString(16).padStart(4, '0')}`)).join(''));
    }
    return forms.length === 1 ? forms[0] : `(?:${forms.join('|')})`;
}

const patterns = new WeakMap<LocalPathReplacement, RegExp>();

/** Made once for each replacement: the messages of a room ask for them thousands of times a second. */
function patternOf(replacement: LocalPathReplacement): RegExp {
    const pattern = patterns.get(replacement) ?? makePattern(replacement);
    patterns.set(replacement, pattern);
    return pattern;
}

function makePattern({ from, anyCase }: LocalPathReplacement): RegExp {
    // Windows and macOS do not tell letters apart by case, and tools write the drive both ways.
    const flags = anyCase || /^[A-Za-z]:/.test(from) || process.platform === 'darwin' ? 'gi' : 'g';
    return new RegExp(`${[...from].map(characterPattern).join('')}(?![\\w-])`, flags);
}

/** A path starts there: not in the middle of another one (`src/root` when the home folder is `/root`). */
function startsPath(text: string, at: number): boolean {
    const before = text.slice(Math.max(0, at - 8), at);
    return !/[\w.~/\\\-%]$/.test(before) || /(?:^|[^\\])\\[nrt]$/.test(before) || /file:\/\/\/?$/i.test(before);
}

/** `text` without the paths; the same string when it has none. */
export function withoutLocalPaths(text: string, replacements: readonly LocalPathReplacement[]): string {
    return replacements.reduce((current, replacement) => {
        const written = JSON.stringify(replacement.to).slice(1, -1);
        return current.replace(patternOf(replacement), (found: string, at: number) => (startsPath(current, at) ? written : found));
    }, text);
}

function gitTop(folder: string, platformPath: typeof path): string | null {
    for (let current = folder; ; current = platformPath.dirname(current)) {
        if (fs.existsSync(platformPath.join(current, '.git'))) {
            return current;
        }
        if (platformPath.dirname(current) === current) {
            return null;
        }
    }
}

function realPath(target: string): string {
    try {
        return fs.realpathSync(target);
    } catch {
        return target;
    }
}

/**
 * A Windows path as the datasets write it: the backend's
 * normalize_path_for_babia takes the drive letter off (and one of the two
 * slashes of a share), so `C:\Users\Ana\shop` is `/Users/Ana/shop` in every
 * row. Null for a folder at the root of a drive, which names nobody and may
 * be an address of the page (`/assets`).
 */
function withoutDrive(absolute: string): string | null {
    const bare = absolute.replace(/^(?:[A-Za-z]:|[\\/](?=[\\/]))/, '');
    return bare !== absolute && /^[\\/][^\\/]+[\\/]+[^\\/]/.test(bare) ? bare : null;
}

/** What to replace for an analysis of `targetPath`, the longest path first. */
export function localPathsOf(
    targetPath: string,
    targetType: string,
    home: string = os.homedir(),
    platformPath: typeof path = path,
): LocalPathReplacement[] {
    const folder = targetType === 'file' ? platformPath.dirname(platformPath.resolve(targetPath)) : platformPath.resolve(targetPath);
    // The whole repository keeps one shape: a sub-folder of it reads `repository/sub`.
    const top = gitTop(folder, platformPath) ?? folder;
    const { basename, dirname, relative, resolve, sep } = platformPath;
    const found = new Map<string, LocalPathReplacement>();
    const add = (from: string, to: string, anyCase?: true): void => {
        if (!found.has(from)) {
            found.set(from, { from, to, ...(anyCase ? { anyCase } : {}) });
        }
    };
    for (const [from, to] of [[folder, path.posix.join(basename(top), ...relative(top, folder).split(sep))], [top, basename(top)], [resolve(home), '~']]) {
        for (const written of [from, realPath(from)]) {
            // A drive or `/` itself says nothing about the person.
            if (dirname(written) === written) {
                continue;
            }
            add(written, to);
            const bare = withoutDrive(written);
            if (bare) {
                add(bare, to, true);
            }
        }
    }
    return [...found.values()].sort((a, b) => b.from.length - a.from.length);
}

/** Rewrites the text files of a package being made; how many changed. Only ever the staging copy. */
export async function hideLocalPaths(stagingPath: string, target: { readonly targetPath: string; readonly targetType: string }): Promise<number> {
    const replacements = localPathsOf(target.targetPath, target.targetType);
    let changed = 0;
    for (const entry of await fs.promises.readdir(stagingPath, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !TEXT_FILES.test(entry.name)) {
            continue;
        }
        const file = path.join(entry.parentPath, entry.name);
        const before = await fs.promises.readFile(file, 'utf8');
        const after = withoutLocalPaths(before, replacements);
        if (after !== before) {
            await fs.promises.writeFile(file, after, 'utf8');
            changed += 1;
        }
    }
    return changed;
}
