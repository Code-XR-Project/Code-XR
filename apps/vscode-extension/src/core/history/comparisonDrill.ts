import * as fs from 'fs';
import * as path from 'path';
import { runWithLaunchSignal } from '../analysis/launch/launchControl';
import { buildDelta } from './comparisonDelta';
import type { CachedPayload } from './gitAnalysisSessionContext';
import type { ComparisonDataset, ComparisonSource, HistoricalComparisonResult, HistoryTarget } from './historicalComparisonModels';
import {
    drillVersions, historyHasTarget, makeDrillDatasetFolder,
    type HistoryDrillRequest, type HistoryDrillSource, type HistoryDrillWork, type HistoryVersion,
} from './historyDrill';

/** One side of a comparison as the scene reads it. */
export function toDataset(
    source: ComparisonSource,
    payload: CachedPayload,
    url: string,
): ComparisonDataset {
    return {
        source,
        url,
        itemCount: payload.payload.length,
        missingTarget: payload.missingTarget,
        warnings: payload.warnings,
    };
}

interface MadeComparison {
    readonly result: HistoricalComparisonResult;
    readonly versions: readonly [HistoryVersion, HistoryVersion];
}

/** The comparison of the room, whole or on one of its files or folders. */
export class ComparisonDrill implements HistoryDrillSource<HistoricalComparisonResult> {
    private made: MadeComparison | null = null;

    public constructor(private readonly work: HistoryDrillWork & {
        /** The metrics on the axes of a folder or a file, for its delta. */
        readonly metricFields: (kind: HistoryTarget['kind']) => Promise<string[]>;
    }) {}

    public set(made: MadeComparison): void {
        this.made = made;
    }

    public whole(): HistoricalComparisonResult | null {
        return this.made?.result ?? null;
    }

    public showWhole(): HistoricalComparisonResult | null {
        return this.whole();
    }

    public hasTarget(target: HistoryTarget): boolean {
        return historyHasTarget(this.made?.versions ?? [], target);
    }

    public describe({ left, right }: HistoricalComparisonResult): { rowCount: number; present: number; total: number } {
        return {
            rowCount: right.missingTarget ? left.itemCount : right.itemCount,
            present: [left, right].filter((side) => !side.missingTarget).length,
            total: 2,
        };
    }

    /**
     * The same two revisions for one file or folder. The whole comparison
     * stays in `comparison/`, for the export and the LivePanel.
     */
    public async drill(request: HistoryDrillRequest): Promise<HistoricalComparisonResult> {
        const { made } = this;
        if (!made) {
            throw new Error('comparison-not-made');
        }
        const [left, right] = await runWithLaunchSignal(request.signal, () => drillVersions(made.versions, request, this.work.readFile));
        const { kind } = request.target;
        const delta = buildDelta(left.payload.payload, right.payload.payload, kind, await this.work.metricFields(kind));
        const revision = this.work.nextRevision();
        const { folder, url } = await makeDrillDatasetFolder(this.work.staticRoot, `compare-${revision}`);
        await Promise.all([['left.json', left] as const, ['right.json', right] as const].map(([name, version]) =>
            fs.promises.writeFile(path.join(folder, name), JSON.stringify(version.payload.payload), 'utf8')));
        request.signal.throwIfAborted();
        return {
            revision,
            mode: 'historical-compare',
            left: toDataset(left.source, left.payload, `${url}/left.json`),
            right: toDataset(right.source, right.payload, `${url}/right.json`),
            delta,
            generatedAt: new Date().toISOString(),
            drill: { ...request.view, baseRevision: made.result.revision ?? 0 },
        };
    }
}
