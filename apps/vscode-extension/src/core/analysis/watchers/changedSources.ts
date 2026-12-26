import * as fs from 'fs';
import * as path from 'path';
import { slashPathInside } from '../../common/containment';
import { EXPORT_MANIFEST_FILE_NAME, isMetricAnalysisFile, shouldIgnoreDirectoryName } from './analysisFilePolicy';
import { scanDirectoryScope } from './directorySnapshot';

export interface ChangedSources {
    /** The files that a full analysis of the folder would read; the search stops past `limit`. */
    readonly files: readonly { readonly relativePath: string; readonly absolutePath: string }[];
    /** The paths with nothing in them now: deleted, or moved from there. */
    readonly gone: readonly string[];
}

/** Whether what is there has this name with other capitals: Windows and macOS find `button.ts` under its old name, `Button.ts`. */
async function hasOtherCapitals(absolutePath: string): Promise<boolean> {
    const name = path.basename(absolutePath);
    const names = await fs.promises.readdir(path.dirname(absolutePath)).catch((): string[] => []);
    return !names.includes(name) && names.some((other) => other.toLowerCase() === name.toLowerCase());
}

/** The files at a path of `root` that a full analysis would read, or null when nothing is there. */
async function sourcesAt(absolutePath: string): Promise<{ files: string[]; folder: boolean } | null> {
    const found = await fs.promises.stat(absolutePath).catch(() => null);
    const stats = found && !await hasOtherCapitals(absolutePath) ? found : null;
    if (!stats?.isDirectory()) {
        return stats && { files: stats.isFile() && isMetricAnalysisFile(absolutePath) ? [absolutePath] : [], folder: false };
    }
    // A full analysis follows no link to a folder.
    const skipped = shouldIgnoreDirectoryName(path.basename(absolutePath)) || (await fs.promises.lstat(absolutePath)).isSymbolicLink();
    const files = skipped ? [] : (await scanDirectoryScope(absolutePath, true)).files.map(({ filePath }) => filePath);
    return { files: files.filter(isMetricAnalysisFile), folder: true };
}

/**
 * What paths that another program changed mean for an analysis of `root`
 * (paths relative to it, with slashes). A moved folder is told by its name
 * alone on some systems, and by that of each file too on others: its files are
 * looked for once.
 */
export async function changedSources(root: string, paths: Iterable<string>, limit: number): Promise<ChangedSources> {
    const files = new Map<string, string>();
    const gone: string[] = [];
    /** Folders whose files are not to look for: read already, or a scene exported into the project, which is none of it. */
    const closed = new Map<string, boolean>();
    const isClosed = (folder: string): boolean => {
        const answer = closed.get(folder) ?? fs.existsSync(path.join(root, folder, EXPORT_MANIFEST_FILE_NAME));
        closed.set(folder, answer);
        return answer;
    };
    for (const relativePath of [...paths].sort()) {     // a folder before what is in it
        if (files.size > limit) {
            break;
        }
        const names = relativePath.split('/');
        if (names.slice(0, -1).some(shouldIgnoreDirectoryName) || names.some((_, index) => isClosed(names.slice(0, index + 1).join('/')))) {
            continue;
        }
        const found = await sourcesAt(path.join(root, relativePath));
        if (!found) {
            gone.push(relativePath);
        } else {
            closed.set(relativePath, found.folder);
            found.files.forEach((file) => files.set(slashPathInside(root, file) ?? file, file));
        }
    }
    return { files: [...files].map(([relativePath, absolutePath]) => ({ relativePath, absolutePath })), gone };
}
