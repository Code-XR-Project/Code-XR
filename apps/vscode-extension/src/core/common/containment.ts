import * as path from 'path';

/**
 * Whether a path is inside a folder: the one definition for the extension,
 * the IDE and the kit (#1245). Several of its callers are security checks
 * (which files a scene, a guest or an agent may reach), so a doubtful name
 * counts as outside: that includes a real folder whose name starts with "..".
 *
 * Both paths are compared as written. A caller that must follow links or
 * ignore case resolves the paths first.
 */

/** `path.win32` or `path.posix`, for a caller that names its platform. */
export type PlatformPath = Pick<typeof path, 'relative' | 'isAbsolute' | 'sep'>;

/** The path of `candidate` below `root` with the platform's separators, '' for the root itself, null outside it. */
export function relativeInside(root: string, candidate: string, platformPath: PlatformPath = path): string | null {
    const relative = platformPath.relative(root, candidate);
    return relative.startsWith('..') || platformPath.isAbsolute(relative) ? null : relative;
}

/** `relativeInside` with forward slashes, as scenes, agents and saved files name a path. */
export function slashPathInside(root: string, candidate: string, platformPath: PlatformPath = path): string | null {
    return relativeInside(root, candidate, platformPath)?.split(platformPath.sep).join('/') ?? null;
}

/** `candidate` is `root` or something below it. */
export function isSameOrInside(root: string, candidate: string, platformPath: PlatformPath = path): boolean {
    return relativeInside(root, candidate, platformPath) !== null;
}

/** `candidate` is below `root`; the root itself is not. */
export function isBelow(root: string, candidate: string, platformPath: PlatformPath = path): boolean {
    return !!relativeInside(root, candidate, platformPath);
}
