import { runWithLaunchSignal } from '../analysis/launch/launchControl';
import type { HistoryTarget, ProjectEvolutionResult } from './historicalComparisonModels';
import {
    drillVersions, historyHasTarget, makeDrillDatasetFolder,
    type HistoryDrillRequest, type HistoryDrillSource, type HistoryDrillWork, type HistoryVersion,
} from './historyDrill';
import { resolveEvolutionFrame, writeEvolutionRevision } from './projectEvolutionArtifacts';

interface MadeMovie {
    readonly result: ProjectEvolutionResult;
    readonly versions: HistoryVersion[];
}

/** The movie of the room, whole or on one of its files or folders. */
export class EvolutionDrill implements HistoryDrillSource<ProjectEvolutionResult> {
    private made: MadeMovie | null = null;
    private shown: ProjectEvolutionResult | null = null;
    /** Every revision number this movie has been shown under. */
    private shownRevisions = new Set<number>();

    public constructor(private readonly work: HistoryDrillWork) {}

    public set(made: MadeMovie | null): void {
        this.made = made;
        this.shown = made?.result ?? null;
        this.shownRevisions = new Set(made ? [made.result.revision] : []);
    }

    public whole(): ProjectEvolutionResult | null {
        return this.made?.result ?? null;
    }

    public showWhole(): ProjectEvolutionResult | null {
        this.shown = this.whole();
        return this.shown;
    }

    public hasTarget(target: HistoryTarget): boolean {
        return historyHasTarget(this.made?.versions ?? [], target);
    }

    public describe({ frames }: ProjectEvolutionResult): { rowCount: number; present: number; total: number } {
        return {
            rowCount: frames[frames.length - 1]?.itemCount ?? 0,
            present: frames.filter((frame) => !frame.missingTarget).length,
            total: frames.length,
        };
    }

    /**
     * The same movie, frame by frame, for one file or folder. The whole one
     * stays in `evolution/`, for the export and the agents.
     */
    public async drill(request: HistoryDrillRequest): Promise<ProjectEvolutionResult> {
        const { made } = this;
        if (!made) {
            throw new Error('project-evolution-not-generated');
        }
        const versions = await runWithLaunchSignal(request.signal, () => drillVersions(made.versions, request, this.work.readFile));
        const revision = this.work.nextRevision();
        const { folder, url } = await makeDrillDatasetFolder(this.work.staticRoot, `evolution-${revision}`);
        const result = await writeEvolutionRevision(
            revision, folder, versions, made.result.excludedSources, url,
            { ...request.view, baseRevision: made.result.revision },
        );
        request.signal.throwIfAborted();
        this.shown = result;
        this.shownRevisions.add(revision);
        return result;
    }

    public resolveFrame(revision: number, frameIndex: number): { revision: number; frameIndex: number; frameUrl: string } {
        return resolveEvolutionFrame(revision, frameIndex, this.shown, this.shownRevisions);
    }
}
