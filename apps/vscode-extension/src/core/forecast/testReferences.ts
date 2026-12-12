/**
 * Reads the repository's test files for the stems they refer to (#990), so a
 * source file a test imports counts as tested even when the test is named
 * after a feature rather than after the file. Bounded: the host never reads
 * more than MAX_TEST_FILES files of at most MAX_TEST_FILE_BYTES each.
 */
import * as fs from 'fs';
import * as path from 'path';
import { isTestPath } from './forecastMiner';
import { referencedStems } from './testEvidence';

export const MAX_TEST_FILES = 3000;
export const MAX_TEST_FILE_BYTES = 512 * 1024;

/** Stems referred to by the tracked test files under the repository root (repository-relative paths). */
export function readTestReferences(repositoryRoot: string, tracked: Iterable<string>): Set<string> {
    const stems = new Set<string>();
    let read = 0;
    for (const relative of tracked) {
        if (read >= MAX_TEST_FILES) { break; }
        if (!isTestPath(relative.replace(/\\/g, '/'))) { continue; }
        const file = path.join(repositoryRoot, relative);
        try {
            const stat = fs.statSync(file);
            if (!stat.isFile() || stat.size > MAX_TEST_FILE_BYTES) { continue; }
            read += 1;
            referencedStems(fs.readFileSync(file, 'utf8')).forEach((stem) => stems.add(stem));
        } catch {
            // Deleted since `git ls-files`, or unreadable: skip it.
        }
    }
    return stems;
}
