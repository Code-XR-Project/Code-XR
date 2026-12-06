/**
 * #590 (D6): the pure part of "Code-XR: Open review guidelines for changed
 * files": which REVIEW.md files apply to the working tree changes of each
 * workspace folder, through the shared core (core/agent-review/reviewGuidelines),
 * the same function the Code-XR IDE's Changes review uses.
 *
 * No `vscode` import, so test/ai_agents runs it in Node.
 */

import { reviewGuidelinesFor, type ReviewGuideline } from '../../../core/agent-review/reviewGuidelines';
import { relativeToRoot } from './askAgentDrafts';

/** One workspace folder: its path on disk, its changed files and the REVIEW.md files in it (absolute paths). */
export interface ReviewGuidelineFolder {
    readonly name: string;
    readonly root: string;
    readonly changedFiles: readonly string[];
    readonly reviewFiles: readonly string[];
}

export interface ReviewGuidelineTarget {
    readonly folder: ReviewGuidelineFolder;
    readonly guideline: ReviewGuideline;
}

/** The lines of `git diff --name-only` / `git ls-files` output (empty lines dropped, CRLF accepted). */
export function parseNameList(stdout: string): string[] {
    return stdout.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== '');
}

function relativeAll(root: string, files: readonly string[]): string[] {
    return files.map((file) => relativeToRoot(root, file)).filter((file): file is string => file !== null);
}

/** The guidelines of every folder, folder by folder, each folder's nearest first. */
export function reviewGuidelineTargets(folders: readonly ReviewGuidelineFolder[]): ReviewGuidelineTarget[] {
    return folders.flatMap((folder) => reviewGuidelinesFor(relativeAll(folder.root, folder.changedFiles), relativeAll(folder.root, folder.reviewFiles))
        .map((guideline) => ({ folder, guideline })));
}

/** "applies to 3 changed files". */
export function coversDescription(guideline: ReviewGuideline): string {
    return guideline.covers.length === 1 ? 'applies to 1 changed file' : `applies to ${guideline.covers.length} changed files`;
}
