import { randomBytes } from 'node:crypto';
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * #507: crash-safe saves, the Node twin of src-tauri/src/atomic_file.rs. The
 * text goes to a temporary file in the same folder, flushed to disk, then
 * renamed over the target: a full disk or a crash leaves the old file or the
 * new one, never a truncated one (`fs.writeFile` truncated it first).
 *
 * Written in place instead, as before: a symlink (the link would become a
 * plain file), a file with other hard links (they would keep the old text),
 * a file owned by another user or group (POSIX), and a folder that takes no
 * new file. On Windows a rename over a file another program holds open (an
 * indexer, an antivirus) is retried for about 0.3 s, then written in place.
 */
export type WriteMode = 'replaced' | 'in-place';

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

async function writeInPlace(file: string, data: string | Uint8Array): Promise<WriteMode> {
    const handle = await fs.open(file, 'w');
    try {
        await handle.writeFile(data);
        await handle.datasync();
    } finally {
        await handle.close();
    }
    return 'in-place';
}

function mustWriteInPlace(stats: Stats): boolean {
    return stats.isSymbolicLink() || stats.nlink > 1;
}

async function renameWithRetry(from: string, to: string, platform: NodeJS.Platform): Promise<void> {
    let delay = 10;
    for (let attempt = 0; ; attempt += 1) {
        try {
            await fs.rename(from, to);
            return;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code ?? '';
            if (platform !== 'win32' || attempt >= 5 || !RETRY_CODES.has(code)) {
                throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, delay));
            delay *= 2;
        }
    }
}

/** Writes `data` to `file` (created if missing), atomically where it can; says how. */
export async function writeFileAtomic(file: string, data: string | Uint8Array, platform: NodeJS.Platform = process.platform): Promise<WriteMode> {
    const existing = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
            return null;
        }
        throw error;
    });
    if (existing && mustWriteInPlace(existing)) {
        return writeInPlace(file, data);
    }
    const temporary = path.join(path.dirname(file), `.codexr-save-${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
    let handle: fs.FileHandle;
    try {
        handle = await fs.open(temporary, 'wx');
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (existing && (code === 'EACCES' || code === 'EPERM')) {
            return writeInPlace(file, data);
        }
        throw error;
    }
    let takesItsPlace = true;
    try {
        try {
            await handle.writeFile(data);
            if (existing) {
                if (platform !== 'win32') {
                    const created = await handle.stat();
                    takesItsPlace = created.uid === existing.uid && created.gid === existing.gid;
                }
                if (takesItsPlace) {
                    await handle.chmod(existing.mode & 0o7777);
                }
            }
            await handle.sync();
        } finally {
            await handle.close();
        }
    } catch (error) {
        await fs.rm(temporary, { force: true });
        throw error;
    }
    if (!takesItsPlace) {
        await fs.rm(temporary, { force: true });
        return writeInPlace(file, data);
    }
    try {
        await renameWithRetry(temporary, file, platform);
        return 'replaced';
    } catch (error) {
        await fs.rm(temporary, { force: true });
        if (existing) {
            return writeInPlace(file, data);
        }
        throw error;
    }
}
