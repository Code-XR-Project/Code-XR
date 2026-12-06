import { REVIEW_FILE_NAME, reviewCandidateFolders, reviewGuidelinesFor, type ReviewGuideline } from '@codexr/core/agent-review/reviewGuidelines';

/**
 * #590 (D6): the REVIEW.md files that apply to a chat's changed files. The
 * folders of the changed files are listed with `workspace.listDirectory`
 * (the main process keeps it inside the open folder), and the shared core
 * picks the nearest REVIEW.md of each file (core/agent-review/reviewGuidelines).
 */

/** One entry of a folder listing, as `workspace.listDirectory` answers it. */
export interface GuidelineDirEntry {
    readonly name: string;
    readonly kind: string;
}

/** At most this many folders are listed for one review (a huge change set does not flood the main process). */
export const MAX_GUIDELINE_FOLDERS = 200;

export async function findReviewGuidelines(
    changedPaths: readonly string[],
    listDirectory: (path: string) => Promise<readonly GuidelineDirEntry[]>,
    maxFolders = MAX_GUIDELINE_FOLDERS,
): Promise<ReviewGuideline[]> {
    const folders = reviewCandidateFolders(changedPaths);
    // The candidates come nearest first, root last: keep the root when cutting.
    const probed = folders.length > maxFolders ? [...folders.slice(0, Math.max(0, maxFolders - 1)), ''] : folders;
    const found = await Promise.all(probed.map(async (folder) => {
        try {
            const entries = await listDirectory(folder);
            return entries.some((entry) => entry.kind === 'file' && entry.name === REVIEW_FILE_NAME) ? [folder ? `${folder}/${REVIEW_FILE_NAME}` : REVIEW_FILE_NAME] : [];
        } catch {
            // A folder that cannot be read (a deleted file's folder) holds no guideline.
            return [];
        }
    }));
    return reviewGuidelinesFor(changedPaths, found.flat());
}
