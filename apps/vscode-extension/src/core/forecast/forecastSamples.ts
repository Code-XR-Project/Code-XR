/**
 * Exports the forecast's mined samples for the learned failure predictor
 * (docs/forecast/failure-prediction.md): one record per file per window
 * boundary, with the v2 feature vector, both labels and the file's recent
 * commit subjects. The Python trainer (backend/src/failure_prediction/)
 * reads these records; the evaluation harness writes them for the thirteen
 * pinned repositories, the product writes them for the analysed project.
 *
 * Leakage rule, as in the miner: everything in a record is read from commits
 * up to its window boundary. The history is cut at `end`; the labels come
 * from the window after it and are null for the present (the last window).
 */
import type { ForecastCommit } from './forecastModels';
import { isFixCommit, isFixMessage } from './forecastGitLog';
import type { ForecastMining } from './forecastMiner';
import type { ForecastFixLabels } from './forecastModels';

/** Bumped when a field changes meaning; the trainer refuses other versions. */
export const FAILURE_SAMPLES_SCHEMA = 1;

/** One past commit that touched the file, newest first in a record. */
export interface FailureSampleTouch {
    /** Commits between this one and the boundary (0 = the boundary commit itself). */
    age: number;
    subject: string;
    fix: boolean;
}

export interface FailureSampleRecord {
    /** Window index of the boundary (0-based). */
    t: number;
    /** Commit index of the boundary in the history read. */
    end: number;
    path: string;
    /** Model inputs (FORECAST_FEATURES_V2 order, counts log1p): `xV2` of the miner. */
    x: number[];
    /** The same features untransformed, for text serialisation and display. */
    raw: number[];
    /** Changed in window t+1 (null for the present window). */
    yChange: 0 | 1 | null;
    /** Touched by a fix commit in window t+1 (null for the present window). */
    yFix: 0 | 1 | null;
    /** The most recent counted commits that touched the file up to the boundary, newest first. */
    history: FailureSampleTouch[];
}

export interface FailureSampleOptions {
    /** Commit subjects kept per record (default 8). */
    maxHistory?: number;
    /** Subjects are cut to this many characters (default 120). */
    maxSubject?: number;
    /** Must match the mining's labels (default `subject-reverts`, the v2 rule). */
    fixLabels?: ForecastFixLabels;
}

/** The commit index that closes window t. */
export function windowEnd(mining: Pick<ForecastMining, 'warmup' | 'windowSize'>, t: number): number {
    return mining.warmup + (t + 1) * mining.windowSize - 1;
}

/**
 * Every sample record of a mining, window by window (oldest first), files in
 * path order. Labels are taken from the same sets `samplesFor` reads.
 */
export function exportFailureSamples(
    commits: ReadonlyArray<ForecastCommit>,
    mining: ForecastMining,
    options: FailureSampleOptions = {},
): FailureSampleRecord[] {
    const maxHistory = options.maxHistory ?? 8;
    const maxSubject = options.maxSubject ?? 120;
    const isFix = (options.fixLabels ?? 'subject-reverts') === 'subject' ? isFixMessage : isFixCommit;
    const records: FailureSampleRecord[] = [];
    mining.snapshots.forEach((rows, t) => {
        const end = windowEnd(mining, t);
        const present = t >= mining.windows - 1;
        for (const row of rows) {
            records.push({
                t,
                end,
                path: row.path,
                x: row.xV2.map(round6),
                raw: row.rawV2.map(round6),
                yChange: present ? null : flag(row.state.changedIn.has(t + 1)),
                yFix: present ? null : flag(row.state.fixedIn.has(t + 1)),
                history: touchHistory(row.state.touchIndex, commits, end, { maxHistory, maxSubject, isFix }),
            });
        }
    });
    return records;
}

/** The file's last touches up to `end`, newest first (no look-ahead). */
function touchHistory(
    touches: ReadonlyArray<number>,
    commits: ReadonlyArray<ForecastCommit>,
    end: number,
    limits: { maxHistory: number; maxSubject: number; isFix: (subject: string) => boolean },
): FailureSampleTouch[] {
    const history: FailureSampleTouch[] = [];
    for (let i = touches.length - 1; i >= 0 && history.length < limits.maxHistory; i -= 1) {
        const index = touches[i];
        if (index > end) { continue; }
        const subject = (commits[index]?.subject ?? '').trim();
        history.push({ age: end - index, subject: clip(subject, limits.maxSubject), fix: limits.isFix(subject) });
    }
    return history;
}

function clip(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function flag(value: boolean): 0 | 1 {
    return value ? 1 : 0;
}

function round6(value: number): number {
    return Math.round(value * 1e6) / 1e6;
}
