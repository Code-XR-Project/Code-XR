import { targetKey } from '@codexr/core/analysis/launch/targetKey';
import type { OrchestratorArgs } from '../../shared/analysisKinds.ts';

/** What `finishedAnalysesOf` reads of a core analysis session. */
export interface SessionSummary {
    readonly id: string;
    readonly targetPath: string;
    readonly analysisMode: string;
    readonly targetType: string;
    readonly isDeep: boolean;
    readonly status: string;
}

/**
 * #576: the finished analyses (`monitoring`) of the same target, mode, target
 * type and depth as `args`: the sessions the core's duplicate guard would
 * refuse a new run for, with its "Analysis already complete" dialog. Run again
 * and "Analyse this project" ask for a fresh analysis, so the IDE closes these
 * first. One still being created or analysed is left alone: the core then
 * says it is in progress, which is true. Compared as the core compares them
 * (`targetKey`, sessionRegistry `hasDuplicateSession`).
 */
export function finishedAnalysesOf(sessions: readonly SessionSummary[], args: OrchestratorArgs, platform: NodeJS.Platform = process.platform): string[] {
    const wanted = targetKey(args.targetPath, platform);
    return sessions
        .filter((session) => session.status === 'monitoring'
            && session.analysisMode === args.mode
            && session.targetType === args.targetType
            && session.isDeep === args.deep
            && targetKey(session.targetPath, platform) === wanted)
        .map((session) => session.id);
}
