import { UnifiedAnalysisSession } from '../analysis/session/analysisSession';

/**
 * What the row of a function says of its file (build_file_payload in
 * file_analysis_engine.py): one changed function changes them in every row.
 * Mirrored in offlineGitData.js.
 */
const FILE_FACTS_OF_A_FUNCTION = new Set([
    'totalLines', 'codeLines', 'commentLines', 'blankLines', 'commentRatio', 'codeRatio', 'blankRatio',
    'classCount', 'functionCount', 'maxComplexity', 'cyclomaticComplexityNumber',
    'cyclomaticComplexityDensity', 'highComplexityFunctions', 'criticalComplexityFunctions',
    'averageFunctionParameters', 'maxFunctionParameters', 'averageFunctionLines', 'maxFunctionLines',
    'averageFunctionNestingDepth', 'maxFunctionNestingDepth', 'averageCognitiveComplexity',
    'maxCognitiveComplexity', 'averageMaintainabilityIndex', 'minMaintainabilityIndex',
    'totalHalsteadVolume', 'totalHalsteadBugs', 'fileSizeBytes',
]);

/**
 * Whether a metric can be compared: a revision, read outside the repository,
 * has no git heat, so its 0 beside the value of the working copy is no change.
 * Mirrored in liveRefreshAndRegistration.js.
 */
export function isComparable({ metric, left, right }: { metric: string; left: number; right: number }): boolean {
    return !['heat', 'recentCommits', 'recentLines'].includes(metric) || (left !== 0 && right !== 0);
}

/** Whether the code of the entry changed. In a file comparison the entry is a function. */
export function entriesHaveMetricChanges(
    left: Record<string, unknown>,
    right: Record<string, unknown>,
    session: UnifiedAnalysisSession,
): boolean {
    const ignored = new Set([
        'comparisonKey',
        'filePath',
        'treePath',
        'timestamp',
        'status',
        'lineStart',
        'lineEnd',
        'fileName',
        'functionName',
        'relativePath',
        // Facts about the copy that was read, not about its code: when the
        // file was written, and its git heat, which a snapshot outside the
        // repository never has. With them every file of a clean working
        // copy counted as modified.
        'modifiedAtMs',
        'modifiedAtIso',
        'heat',
        'recentCommits',
        'recentLines',
    ]);
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const key of keys) {
        if (ignored.has(key) || (session.targetType === 'file' && FILE_FACTS_OF_A_FUNCTION.has(key))) {
            continue;
        }
        const leftValue = left[key];
        const rightValue = right[key];
        if (
            (typeof leftValue === 'number' || typeof rightValue === 'number')
            && Number(leftValue || 0) !== Number(rightValue || 0)
        ) {
            return true;
        }
        if (
            session.targetType === 'file'
            && typeof leftValue === 'string'
            && typeof rightValue === 'string'
            && leftValue !== rightValue
        ) {
            return true;
        }
    }
    return false;
}
