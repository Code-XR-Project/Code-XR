/**
 * Path normalization shared by the builder and its phases: every path an
 * event or a metrics file names becomes root-relative with forward slashes,
 * or is dropped when it lies outside the analysed root.
 */
import * as os from 'os';

const DRIVE_PREFIX = /^[A-Za-z]:\//;

function normalizeSeparators(value: string): string {
    return value.replace(/\\/g, '/').replace(/^\/\/[?.]\/(?:UNC\/)?/i, (prefix) => (/UNC/i.test(prefix) ? '//' : '')).replace(/\/+$/, '');
}

/** A Windows root (a drive or `//server/share`), where case does not count. */
export function isWindowsRoot(root: string): boolean {
    return /^([A-Za-z]:[\\/]|[\\/]{2})/.test(root);
}

/** The drives as Git Bash, WSL and Cygwin write them (`/c/work`, `/mnt/c/work`) are `c:/work` on a Windows root. */
function withDrive(rootNorm: string, path: string): string {
    const drive = DRIVE_PREFIX.test(rootNorm) ? /^\/(?:mnt\/|cygdrive\/)?([A-Za-z])(?=\/)/.exec(path) : null;
    return drive ? `${drive[1]}:${path.slice(drive[0].length)}` : path;
}

/** `~/work/a.ts` as the absolute path it is: the chats are of the person of this computer. */
function withHome(path: string): string {
    return /^~(\/|$)/.test(path) ? normalizeSeparators(os.homedir()) + path.slice(1) : path;
}

/** `path` seen from `cwd`, when it is relative and the folder is known. */
function fromFolder(path: string, cwd: string | undefined): string {
    return !cwd || path.startsWith('/') || path.startsWith('~') || DRIVE_PREFIX.test(path) ? path : `${normalizeSeparators(cwd)}/${path}`;
}

/** An absolute path without its `.` and `..`, so that it can be compared with the root. */
function collapseAbsolute(path: string): string {
    const prefix = /^(\/\/|\/|[A-Za-z]:\/)/.exec(path)?.[0];
    return prefix && /\/\.{1,2}(\/|$)|.\/\//.test(path) ? prefix + (collapseSegments(path.slice(prefix.length)) ?? '') : path;
}

/**
 * An absolute path made relative to `rootNorm` (case-insensitively on a
 * Windows root), a relative one unchanged; null when outside or the root itself.
 */
function stripRoot(rootNorm: string, path: string): string | null {
    const isAbsolute = path.startsWith('/') || DRIVE_PREFIX.test(path);
    if (!isAbsolute) { return path; }
    const windows = isWindowsRoot(`${rootNorm}/`);
    const a = windows ? path.toLowerCase() : path;
    const b = windows ? rootNorm.toLowerCase() : rootNorm;
    if (a === b) { return null; }
    if (!a.startsWith(`${b}/`)) { return null; }
    return path.slice(rootNorm.length + 1);
}

/** Where `candidate` is, when that is not inside the root: its absolute path, and whether the root is in it. */
export function placeOutside(root: string, candidate: string, cwd?: string): { path: string; holdsRoot: boolean } {
    const rootNorm = normalizeSeparators(root);
    const path = normalizeSeparators(collapseAbsolute(withDrive(rootNorm, fromFolder(withHome(normalizeSeparators(candidate.trim())), cwd ?? root))));
    const [a, b] = isWindowsRoot(`${rootNorm}/`) ? [rootNorm.toLowerCase(), path.toLowerCase()] : [rootNorm, path];
    return { path: a === b ? '' : path, holdsRoot: `${a}/`.startsWith(`${b}/`) };
}

/** Resolves `.` and `..` segments; null when the path climbs out of the root. */
function collapseSegments(path: string): string | null {
    const parts: string[] = [];
    for (const part of path.split('/')) {
        if (part === '' || part === '.') { continue; }
        if (part === '..') {
            if (parts.length === 0) { return null; }
            parts.pop();
            continue;
        }
        parts.push(part);
    }
    return parts.length > 0 ? parts.join('/') : null;
}

/** Root-relative forward-slash path, or null when it lies outside the root. A relative one starts from `cwd`, or the root. */
export function relativeToRoot(root: string, candidate: string, cwd?: string): string | null {
    if (!candidate) { return null; }
    const rootNorm = normalizeSeparators(root);
    const path = withDrive(rootNorm, fromFolder(withHome(normalizeSeparators(candidate.trim())), cwd));
    const stripped = stripRoot(rootNorm, collapseAbsolute(path));
    if (stripped === null) { return null; }
    return stripped ? collapseSegments(stripped) : null;
}

/**
 * A step title with the root's absolute prefix taken out of every path it
 * names: Claude Code's ACP titles read `Edit \`/home/me/project/src/a.ts\``,
 * which the timeline would show as an absolute path (#569).
 */
export function titleRelativeToRoot(root: string, title: string): string {
    const base = root.replace(/[\\/]+$/, '');
    if (!base || !title) { return title; }
    const variants = new Set([base, base.replace(/\\/g, '/'), base.replace(/\//g, '\\')]);
    let out = title;
    for (const variant of variants) {
        for (const sep of ['/', '\\']) { out = out.split(variant + sep).join(''); }
    }
    return out;
}
