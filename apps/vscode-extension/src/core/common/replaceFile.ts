import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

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
        await fs.promises.rename(temporary, file);
    } catch (error) {
        await fs.promises.rm(temporary, { force: true }).catch(() => undefined);
        throw error;
    }
}
