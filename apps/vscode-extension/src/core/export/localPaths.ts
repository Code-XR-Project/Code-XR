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
    if (character > '\u007e') {
        forms.push([...character].flatMap((point) => Array.from({ length: point.length }, (_, index) => `\\\\u${point.charCodeAt(index).toString(16).padStart(4, '0')}`)).join(''));
    }
    return forms.length === 1 ? forms[0] : `(?:${forms.join('|')})`;
}

function patternOf(from: string): RegExp {
    // Windows and macOS do not tell letters apart by case, and tools write the drive both ways.
    const flags = /^[A-Za-z]:/.test(from) || process.platform === 'darwin' ? 'gi' : 'g';
    return new RegExp(`${[...from].map(characterPattern).join('')}(?![\\w-])`, flags);
}

/** A path starts there: not in the middle of another one (`src/root` when the home folder is `/root`). */
function startsPath(text: string, at: number): boolean {
    const before = text.slice(Math.max(0, at - 8), at);
    return !/[\w.~/\\\-%]$/.test(before) || /(?:^|[^\\])\\[nrt]$/.test(before) || /file:\/\/\/?$/i.test(before);
}

/** `text` without the paths; the same string when it has none. */
export function withoutLocalPaths(text: string, replacements: readonly LocalPathReplacement[]): string {
    return replacements.reduce((current, { from, to }) => {
        const written = JSON.stringify(to).slice(1, -1);
        return current.replace(patternOf(from), (found: string, at: number) => (startsPath(current, at) ? written : found));
    }, text);
}

function gitTop(folder: string): string | null {
    for (let current = folder; ; current = path.dirname(current)) {
        if (fs.existsSync(path.join(current, '.git'))) {
            return current;
        }
        if (path.dirname(current) === current) {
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

/** What to replace for an analysis of `targetPath`, the longest path first. */
export function localPathsOf(targetPath: string, targetType: string, home: string = os.homedir()): LocalPathReplacement[] {
    const folder = targetType === 'file' ? path.dirname(path.resolve(targetPath)) : path.resolve(targetPath);
    // The whole repository keeps one shape: a sub-folder of it reads `repository/sub`.
    const top = gitTop(folder) ?? folder;
    const found = new Map<string, string>();
    for (const [from, to] of [[folder, path.posix.join(path.basename(top), ...path.relative(top, folder).split(path.sep))], [top, path.basename(top)], [path.resolve(home), '~']]) {
        for (const written of [from, realPath(from)]) {
            // A drive or `/` itself says nothing about the person.
            if (path.dirname(written) !== written && !found.has(written)) {
                found.set(written, to);
            }
        }
    }
    return [...found].map(([from, to]) => ({ from, to })).sort((a, b) => b.from.length - a.from.length);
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
