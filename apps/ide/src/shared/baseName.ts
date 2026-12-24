/** The last part of a path of either platform (a folder's may end in a separator); the path itself when it has none. */
export function baseName(path: string): string {
    return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}
