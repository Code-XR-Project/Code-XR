import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { KeyedSerialQueue } from './serialTasks';

/** This process renames over one file at a time: on Windows its own simultaneous writes would refuse each other. */
const renames = new KeyedSerialQueue<string>();

const BUSY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

/**
 * Renames `from` over `to`. Windows refuses while another program (an indexer,
 * an antivirus) or another write holds the target, so there it tries again for
 * about 0.3 s.
 */
export async function renameWithRetry(from: string, to: string, platform: NodeJS.Platform = process.platform): Promise<void> {
    let delay = 10;
    for (let attempt = 0; ; attempt += 1) {
        try {
            await fs.promises.rename(from, to);
            return;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code ?? '';
            if (platform !== 'win32' || attempt >= 5 || !BUSY_CODES.has(code)) {
                throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, delay));
            delay *= 2;
        }
    }
}

/**
 * Writes a file of Code-XR's own (state, settings, sessions) through a
 * temporary file and a rename, creating its folder: whoever reads it finds
 * the old text or the new one, never half (#1245). Each write has its own
 * temporary name, so two at once cannot take each other's; writes that must
 * land in order go through a `SerialQueue`.
 *
 * Files the person edits are saved by the IDE's `writeFileAtomic`, which also
 * keeps their links, owner and permissions.
 */
export async function replaceFile(file: string, text: string, options: { mode?: number } = {}): Promise<void> {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
        await fs.promises.writeFile(temporary, text, { encoding: 'utf8', mode: options.mode });
        await renames.run(path.resolve(file), () => renameWithRetry(temporary, file));
    } catch (error) {
        await fs.promises.rm(temporary, { force: true }).catch(() => undefined);
        throw error;
    }
}
