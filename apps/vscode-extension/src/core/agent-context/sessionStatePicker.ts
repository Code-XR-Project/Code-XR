import * as path from 'path';
import type { AnalysisSceneState } from './analysisState';

/**
 * Which analysis a project's Code-XR MCP server should read (#632): the
 * VS Code half of the IDE's O22 state file. The host lists its analysis
 * sessions; this picks, for one workspace folder, the newest live folder
 * analysis whose target is that folder or inside it, and whose static
 * folder holds a data.json. Pure: the host passes the existence check.
 */

export interface SessionSummary {
    readonly targetPath: string;
    readonly targetType: 'file' | 'directory';
    readonly status: string;
    /** Where the analysis wrote data.json (its static folder), when known. */
    readonly staticDir: string | null | undefined;
    readonly startedAt: number;
}

const LIVE_STATUSES: readonly string[] = ['analyzing', 'monitoring'];

const isInside = (parent: string, child: string): boolean => {
    const relative = path.relative(parent, child);
    return !relative.startsWith('..') && !path.isAbsolute(relative);
};

export function pickAnalysisState(
    folder: string,
    sessions: readonly SessionSummary[],
    hasData: (staticDir: string) => boolean,
    revision: number,
): AnalysisSceneState {
    const candidates = sessions
        .filter((session) => session.targetType === 'directory' && LIVE_STATUSES.includes(session.status) && !!session.staticDir)
        .filter((session) => isInside(path.resolve(folder), path.resolve(session.targetPath)))
        .filter((session) => hasData(session.staticDir as string))
        .slice()
        // The widest analysis first (the whole folder beats a sub-folder), then the newest.
        .sort((a, b) => a.targetPath.length - b.targetPath.length || b.startedAt - a.startedAt);
    const picked = candidates[0];
    if (!picked) {
        return { analysisDir: null, refreshState: 'settled', revision, following: true };
    }
    return {
        analysisDir: path.resolve(picked.staticDir as string),
        targetRoot: path.resolve(picked.targetPath),
        refreshState: picked.status === 'analyzing' ? 'pending' : 'settled',
        revision,
        following: true,
    };
}
