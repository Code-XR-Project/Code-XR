import type { ExecutePython } from '../python/executePython';
import type { UnifiedAnalysisSession } from '../session/analysisSession';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('FILE_SUMMARY');

/** What the LivePanel of a file reads when data.json has no rows (fileAnalysismain.js). */
export const FILE_SUMMARY_FILE = 'file-summary.json';

/**
 * The lines, size and language of a file without functions, as a list of one
 * row. data.json has one row per function, and each row carries what is known
 * of the file: with no functions there is none, and the panel said "Unknown
 * File" and 0 lines. Undefined when data.json is enough.
 */
export async function buildFileSummary(
    session: UnifiedAnalysisSession,
    rows: unknown,
    executePython: ExecutePython,
): Promise<string | undefined> {
    if (session.analysisMode !== 'LivePanel' || session.targetType !== 'file' || !Array.isArray(rows) || rows.length > 0) {
        return undefined;
    }
    try {
        return JSON.stringify(await executePython.executeFileReanalysis([session.targetPath]), null, 2);
    } catch (error) {
        logger.warn('No summary for a file without functions:', error);
        // Not the summary of an earlier version.
        return '[]';
    }
}
