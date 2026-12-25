/**
 * The size of a checked-out file as Git stores it.
 *
 * With `core.autocrlf` (the default of Git for Windows) or an `eol=crlf`
 * attribute the file on disk has one more byte per line than the blob of the
 * same commit. A comparison read that as a change, so every file of a clean
 * checkout counted as modified and grew by its number of lines. The size is
 * the only measurement that sees the line endings.
 */
import * as fs from 'fs';
import * as path from 'path';
import { toPortableRelativePath } from './gitAnalysisShared';

/** The part of GitRepositoryService this needs. */
export interface CheckoutLineEndings {
    /** Files stored with LF and checked out with CRLF, relative to the target ('' for a file target). */
    listCrlfCheckouts(): Promise<Set<string>>;
}

const READ_CONCURRENCY = 16;

/** `\r\n` pairs of a file; 0 when it cannot be read. */
async function countCrlf(file: string): Promise<number> {
    let content: Buffer;
    try {
        content = await fs.promises.readFile(file);
    } catch {
        return 0;
    }
    let count = 0;
    for (let at = content.indexOf('\r\n'); at >= 0; at = content.indexOf('\r\n', at + 2)) {
        count += 1;
    }
    return count;
}

/** The working copy's rows with `fileSizeBytes` as the repository counts it; the same rows when nothing was converted. */
export async function withRepositorySizes(
    git: CheckoutLineEndings,
    rows: Record<string, unknown>[],
    targetPath: string,
    targetType: string,
): Promise<Record<string, unknown>[]> {
    const converted = await git.listCrlfCheckouts().catch(() => new Set<string>());
    if (converted.size === 0) {
        return rows;
    }
    const relativeOf = (row: Record<string, unknown>): string => (targetType === 'file'
        ? ''
        : toPortableRelativePath(targetPath, String(row.filePath || row.relativePath || '')));
    const extra = new Map<string, number>();
    const wanted = [...new Set(rows.map(relativeOf))].filter((relative) => converted.has(relative));
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, wanted.length) }, async () => {
        while (next < wanted.length) {
            const relative = wanted[next];
            next += 1;
            extra.set(relative, await countCrlf(relative ? path.join(targetPath, ...relative.split('/')) : targetPath));
        }
    }));
    return rows.map((row) => {
        const bytes = extra.get(relativeOf(row));
        return bytes && typeof row.fileSizeBytes === 'number'
            ? { ...row, fileSizeBytes: Math.max(0, row.fileSizeBytes - bytes) }
            : row;
    });
}
