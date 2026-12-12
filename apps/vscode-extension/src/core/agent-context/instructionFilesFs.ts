import * as fs from 'fs';
import { discoverInstructionFiles, type DiscoverOptions, type InstructionFilesReport, type InstructionFs } from './instructionFiles';

/**
 * #944 (M3): the Node file-system port of `discoverInstructionFiles`, shared
 * by the Code-XR IDE's main process (the chat's context inspector) and the
 * VS Code extension ("Code-XR: Show Agent Context Files"). Read-only.
 */

/** Files up to this size are read to count characters; a larger one is measured by its byte size. */
const MAX_READ_BYTES = 2 * 1024 * 1024;

export const nodeInstructionFs: InstructionFs = {
    async list(folder) {
        const entries = await fs.promises.readdir(folder, { withFileTypes: true });
        return entries
            .filter((entry) => entry.isFile() || entry.isDirectory())
            .map((entry) => ({ name: entry.name, kind: entry.isDirectory() ? 'directory' as const : 'file' as const }));
    },
    async size(file) {
        const stat = await fs.promises.stat(file);
        if (!stat.isFile()) {
            throw new Error(`${file} is not a file.`);
        }
        if (stat.size > MAX_READ_BYTES) {
            return stat.size;
        }
        return (await fs.promises.readFile(file, 'utf8')).length;
    },
};

/** The instruction files an agent working in `folder` loads (the repository root is looked up). */
export function readInstructionFiles(folder: string, options: DiscoverOptions = {}): Promise<InstructionFilesReport> {
    return discoverInstructionFiles(nodeInstructionFs, folder, options);
}
