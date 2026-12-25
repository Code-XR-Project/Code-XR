import type { GitAnalysisExclusion, GitAnalysisExclusionCode } from '../history/historicalComparisonModels';

/** A payload could not be written: the whole export fails, no revision is to blame. */
export class ExportWriteError extends Error {}

/**
 * The exclusion code and stage of a revision whose analysis threw `reason`.
 * The two are matched independently and disagree for some messages (for
 * example "git-revision-target-missing" is a target-missing failure at the
 * analysis stage); `gitRevisionExportPhases.test.cjs` pins the table.
 * Distinct from the live catalogue's classifyIndexedRevision, which works on
 * indexed revisions rather than error messages.
 */
export function classifyExportRevisionFailure(reason: string): {
    code: GitAnalysisExclusionCode;
    stage: GitAnalysisExclusion['stage'];
} {
    const code: GitAnalysisExclusionCode = /target does not exist|target-missing/i.test(reason)
        ? 'target-missing'
        : /no analyzable|no data records|no-analyzable-content/i.test(reason)
            ? 'no-analyzable-content'
            : /(?:file|size)-limit|exceeds the configured/i.test(reason)
                ? 'limit-exceeded'
                : 'analysis-failed';
    const stage = /no analyzable|target does not exist|limit/i.test(reason) ? 'index' : 'analysis';
    return { code, stage };
}
