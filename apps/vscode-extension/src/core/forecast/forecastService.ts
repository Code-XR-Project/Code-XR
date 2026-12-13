/**
 * Code Forecast on one analysed folder: reads its Git history, builds the
 * dataset (forecastBuilder.ts), writes it under the static root and keeps
 * the `forecast` room entity current. vscode-free: the IDE runs the same
 * service through the shared core.
 */
import * as fs from 'fs';
import * as path from 'path';
import { streamGitLines } from '../history/gitLineStream';
import { ForecastLogParser, forecastGitArgs } from './forecastGitLog';
import { buildForecastDataset, isForecastCodePath, type ForecastFileMetrics } from './forecastBuilder';
import { attachCityClimate } from './forecastClimate';
import { findCoverageReport } from './coverageFinder';
import { readTestReferences } from './testReferences';
import { EXTERNAL_RISK_FILE } from './climateModels';
import { FORECAST_FOLDER, type ForecastCommit, type ForecastDataset, type ForecastEntity } from './forecastModels';
import { anonymiseTeam, buildTeamHistory } from './forecastTeam';
import { teamFileName, type TeamAuthorNames, type TeamHistory } from './forecastTeamModels';
import {
    FAILURE_JOB_FILE,
    FAILURE_PREDICTIONS_FILE,
    FAILURE_SAMPLES_FILE,
    commitsSinceHead,
    mergeFailurePredictions,
    parseFailurePredictions,
    planFailureJob,
    samplesToJsonl,
    type FailureJob,
} from './forecastLearned';
import { failureProjectFolder } from './failurePredictorJob';

/** The newest commits read; older history adds little and costs a full log pass. */
export const FORECAST_MAX_COMMITS = 5000;
const GIT_TIMEOUT_MS = 120_000;
/** Files larger than this are not line-counted (generated bundles, data). */
const MAX_COUNTED_BYTES = 2 * 1024 * 1024;
const MAX_DATA_JSON_BYTES = 64 * 1024 * 1024;

export const FORECAST_NO_GIT_MESSAGE = 'Code forecast learns from Git history, and this folder is not inside a Git repository.';

/** The git plumbing the service needs; tests replace it. */
export interface ForecastGit {
    lines(cwd: string, args: string[], onLine: (line: string) => void, signal?: AbortSignal): Promise<void>;
}

export const SYSTEM_GIT: ForecastGit = {
    lines: (cwd, args, onLine, signal) => streamGitLines(cwd, args, onLine, {
        timeoutMs: GIT_TIMEOUT_MS,
        signal,
        describeFailure: (error) => (error instanceof Error ? error : new Error(String(error))),
    }),
};

export interface ForecastServiceOptions {
    /** The analysed folder. */
    root: string;
    staticRoot: string;
    git?: ForecastGit;
    now?: () => number;
    /**
     * How authors may appear in what is written (#1009): `anonymous`
     * pseudonymises the Knowledge block and the team history before they
     * reach the disk (and so any collaboration guest). Read at every run, so
     * a changed preference applies to the next forecast. Default `initials`.
     */
    authorNames?: () => TeamAuthorNames;
    /**
     * The failure predictor's host folder (#1037, failurePredictorJob.ts);
     * each repository has its own job and predictions under it. Unset: the
     * host-wide one (`setFailurePredictorHome`), else none are read.
     */
    learnedHome?: string;
}

/** The dataset and the history it was learned from (the team history, #1009, reads both). */
export interface ForecastBuild {
    dataset: ForecastDataset;
    commits: ForecastCommit[];
    scopePrefix: string;
}

/** What one pass over the repository yields: the history and where the analysed folder sits in it. */
interface ForecastHistoryRead {
    commits: ForecastCommit[];
    repositoryRoot: string;
    scopePrefix: string;
    head: string | null;
    tracked: Set<string>;
}

function readMetrics(staticRoot: string, root: string): Map<string, ForecastFileMetrics> {
    const metrics = new Map<string, ForecastFileMetrics>();
    const file = path.join(staticRoot, 'data.json');
    let rows: unknown;
    try {
        if (fs.statSync(file).size > MAX_DATA_JSON_BYTES) { return metrics; }
        rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return metrics;
    }
    for (const row of Array.isArray(rows) ? rows : []) {
        const entry = recordMetrics(row, root);
        if (entry) { metrics.set(entry[0], entry[1]); }
    }
    return metrics;
}

/** One classic analysis row as [path relative to the root, metrics], or null. */
function recordMetrics(row: unknown, root: string): [string, ForecastFileMetrics] | null {
    if (!row || typeof row !== 'object') { return null; }
    const record = row as Record<string, unknown>;
    const raw = [record.relativePath, record.filePath].find((value) => typeof value === 'string') as string | undefined;
    if (!raw) { return null; }
    const relative = (path.isAbsolute(raw) ? path.relative(root, raw) : raw).replace(/\\/g, '/').replace(/^\.?\/+/, '');
    const loc = [record.codeLines, record.totalLines].find((value) => typeof value === 'number') as number | undefined;
    const complexity = [record.cyclomaticComplexityNumber, record.maxComplexity].find((value) => typeof value === 'number') as number | undefined;
    return [relative, { loc: loc ?? 0, ...(complexity !== undefined ? { complexity } : {}) }];
}

/** Line counts of the scope's source files the analysis does not cover. */
function lineCountsFor(tracked: ReadonlySet<string>, prefix: string, metrics: ReadonlyMap<string, ForecastFileMetrics>, repositoryRoot: string): Map<string, number> {
    const lineCounts = new Map<string, number>();
    for (const file of tracked) {
        const relative = file.slice(prefix.length);
        if (!file.startsWith(prefix) || !isForecastCodePath(file) || metrics.has(relative)) { continue; }
        const lines = countLines(path.join(repositoryRoot, file));
        if (lines !== undefined) { lineCounts.set(relative, lines); }
    }
    return lineCounts;
}

function countLines(file: string): number | undefined {
    try {
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > MAX_COUNTED_BYTES) { return undefined; }
        const content = fs.readFileSync(file);
        let lines = 0;
        for (const byte of content) { if (byte === 10) { lines += 1; } }
        return content.length && content[content.length - 1] !== 10 ? lines + 1 : lines;
    } catch {
        return undefined;
    }
}

let failurePredictorHome: string | null = null;

/** Each host sets its storage folder once at start-up (the extension's and the IDE's global storage). */
export function setFailurePredictorHome(home: string | null): void {
    failurePredictorHome = home;
}

export function getFailurePredictorHome(): string | null {
    return failurePredictorHome;
}

/** Every live service, so a finished training can refresh the forecasts of its repository. */
const liveServices = new Set<ForecastService>();

export function liveForecastServices(): ForecastService[] {
    return Array.from(liveServices);
}

export class ForecastService {
    private entity: ForecastEntity = { entityKind: 'forecast', entityId: 'main', status: 'idle', revision: 0, datasetUrl: null };
    private readonly listeners = new Set<(entity: ForecastEntity) => void>();
    private running: Promise<ForecastEntity> | null = null;
    private abort: AbortController | null = null;
    private revision = 0;
    private disposed = false;
    private dataset: ForecastDataset | null = null;

    private readonly options: ForecastServiceOptions;

    // A plain field, not a parameter property: core/ stays erasable TypeScript for the IDE.
    public constructor(options: ForecastServiceOptions) {
        this.options = options;
        liveServices.add(this);
    }

    /** The analysed folder. */
    public get root(): string {
        return path.resolve(this.options.root);
    }

    private learnedFolderFor(repositoryRoot: string): string | null {
        const home = this.options.learnedHome ?? failurePredictorHome;
        return home ? failureProjectFolder(home, repositoryRoot) : null;
    }

    public getEntity(): ForecastEntity {
        return { ...this.entity };
    }

    /** The last forecast computed (Agent Flow joins it to its city, #633); null before the first. */
    public getDataset(): ForecastDataset | null {
        return this.dataset;
    }

    public onEntity(listener: (entity: ForecastEntity) => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    public isBusy(): boolean {
        return !!this.running;
    }

    /** Computes the forecast (once at a time: a second call joins the first). */
    public run(): Promise<ForecastEntity> {
        if (!this.running) {
            this.running = this.compute().finally(() => { this.running = null; });
        }
        return this.running;
    }

    /**
     * Attaches the Project briefing built on `revision` (#646). Ignored when
     * a newer forecast replaced that revision meanwhile, so a slow briefing
     * never lands on the wrong city.
     */
    public attachBriefing(revision: number, briefingUrl: string): void {
        if (this.disposed || this.entity.status !== 'ready' || this.entity.revision !== revision) { return; }
        this.setEntity({ briefingUrl });
    }

    /**
     * Points the entity at the AI-narrated team history of `revision` (#1012),
     * under the same rule as the briefing: never onto a newer city.
     */
    public attachTeamNarration(revision: number, teamUrl: string): void {
        if (this.disposed || this.entity.status !== 'ready' || this.entity.revision !== revision) { return; }
        this.setEntity({ teamUrl });
    }

    public dispose(): void {
        this.disposed = true;
        liveServices.delete(this);
        this.abort?.abort();
        this.listeners.clear();
    }

    private setEntity(patch: Partial<ForecastEntity>): ForecastEntity {
        this.entity = { ...this.entity, ...patch };
        if (!this.disposed) {
            for (const listener of this.listeners) { listener(this.getEntity()); }
        }
        return this.getEntity();
    }

    private async compute(): Promise<ForecastEntity> {
        this.abort = new AbortController();
        const signal = this.abort.signal;
        this.setEntity({ status: 'loading', message: 'Reading the Git history...' });
        try {
            const build = await this.buildWithHistory(signal);
            const dataset = build.dataset;
            if (this.disposed) { return this.getEntity(); }
            this.revision += 1;
            dataset.revision = this.revision;
            const folder = path.join(this.options.staticRoot, FORECAST_FOLDER);
            await fs.promises.mkdir(folder, { recursive: true });
            // Team ghosts (#1009): built before anything is written, so an anonymous
            // run pseudonymises the dataset's Knowledge block first.
            const teamUrl = await this.writeTeamHistory(build, folder);
            const name = `forecast-${this.revision}.json`;
            await fs.promises.writeFile(path.join(folder, name), JSON.stringify(dataset));
            // A stable name too, for agents and exports reading the folder.
            await fs.promises.writeFile(path.join(folder, 'forecast.json'), JSON.stringify(dataset));
            this.dataset = dataset;
            return this.setEntity({
                status: 'ready',
                revision: this.revision,
                datasetUrl: `/${FORECAST_FOLDER}/${name}`,
                briefingUrl: null,
                teamUrl,
                message: dataset.status === 'ready' ? undefined : dataset.message,
            });
        } catch (error) {
            return this.setEntity({ status: 'error', datasetUrl: null, briefingUrl: null, teamUrl: null, message: error instanceof Error ? error.message : String(error) });
        } finally {
            this.abort = null;
        }
    }

    /**
     * Writes `team-<rev>.json` and its Spanish twin (#1009) next to the dataset
     * and returns the English one's URL, or null when the forecast has no city.
     * With `anonymous` the dataset is pseudonymised here too, before it is written.
     */
    private async writeTeamHistory(build: ForecastBuild, folder: string): Promise<string | null> {
        const authorNames = this.options.authorNames?.() ?? 'initials';
        const histories: Array<[TeamHistory, string]> = [];
        for (const locale of ['en', 'es'] as const) {
            const team = buildTeamHistory({ commits: build.commits, dataset: build.dataset, scopePrefix: build.scopePrefix, locale, authorNames, now: (this.options.now ?? Date.now)() });
            if (team) { histories.push([team, teamFileName(this.revision, locale)]); }
        }
        if (authorNames === 'anonymous') { anonymiseTeam(build.dataset, null); }
        for (const [team, name] of histories) {
            await fs.promises.writeFile(path.join(folder, name), JSON.stringify(team));
        }
        return histories.length ? `/${FORECAST_FOLDER}/${teamFileName(this.revision)}` : null;
    }

    private async gitLines(cwd: string, args: string[], signal: AbortSignal): Promise<string[]> {
        const lines: string[] = [];
        await (this.options.git ?? SYSTEM_GIT).lines(cwd, args, (line) => { lines.push(line); }, signal);
        return lines;
    }

    private async repositoryRoot(root: string, signal: AbortSignal): Promise<string> {
        try {
            return path.resolve((await this.gitLines(root, ['rev-parse', '--show-toplevel'], signal))[0] ?? '');
        } catch {
            throw new Error(FORECAST_NO_GIT_MESSAGE);
        }
    }

    /** Reads the history and the working tree, then builds the dataset. */
    public async buildDataset(signal?: AbortSignal): Promise<ForecastDataset> {
        return (await this.buildWithHistory(signal)).dataset;
    }

    private async readHistory(signal: AbortSignal): Promise<ForecastHistoryRead> {
        const root = path.resolve(this.options.root);
        const git = this.options.git ?? SYSTEM_GIT;
        const repositoryRoot = await this.repositoryRoot(root, signal);
        const scopePrefix = path.relative(repositoryRoot, root).replace(/\\/g, '/');
        const head = (await this.gitLines(root, ['rev-parse', 'HEAD'], signal).catch(() => []))[0] ?? null;
        const parser = new ForecastLogParser();
        await git.lines(repositoryRoot, forecastGitArgs(FORECAST_MAX_COMMITS), (line) => parser.push(line), signal);
        const commits: ForecastCommit[] = parser.finish();
        const tracked = new Set(await this.gitLines(repositoryRoot, ['-c', 'core.quotePath=false', 'ls-files'], signal));
        return { commits, repositoryRoot, scopePrefix, head, tracked };
    }

    /** The dataset with the commits it learned from (#1009), and the learned predictions when there are any (#1038). */
    public async buildWithHistory(signal?: AbortSignal): Promise<ForecastBuild> {
        const root = path.resolve(this.options.root);
        const read = await this.readHistory(signal ?? new AbortController().signal);
        const { commits, repositoryRoot, scopePrefix, head, tracked } = read;
        const metrics = readMetrics(this.options.staticRoot, root);
        const lineCounts = lineCountsFor(tracked, scopePrefix ? `${scopePrefix}/` : '', metrics, repositoryRoot);
        // Joined before the climate (#988), so it can read the learned risk through learnedRiskFor.
        const dataset = this.withLearned(buildForecastDataset({
            commits,
            rootName: path.basename(root),
            scopePrefix,
            trackedFiles: tracked,
            metrics,
            lineCounts,
            head,
            now: (this.options.now ?? Date.now)(),
        }), read);
        // The city climate (#988): storms, fog and sunshine per district, from
        // the forecast, the Knowledge layer, a coverage report or the history.
        const coverage = findCoverageReport(root === repositoryRoot ? [root] : [root, repositoryRoot]);
        const withClimate = attachCityClimate(dataset, {
            commits,
            scopePrefix,
            trackedFiles: tracked,
            coverage,
            coverageLabel: coverage ? relativeLabel(root, coverage.report.file) : undefined,
            // Read even with a report: it may cover only some of the languages.
            testReferences: readTestReferences(repositoryRoot, tracked),
            externalRiskText: readExternalRisk(root),
        });
        return { dataset: withClimate, commits, scopePrefix };
    }

    /** Joins this project's learned predictions (#1038) when a trained model left some. */
    private withLearned(dataset: ForecastDataset, read: ForecastHistoryRead): ForecastDataset {
        const folder = this.learnedFolderFor(read.repositoryRoot);
        if (!folder || dataset.status !== 'ready') { return dataset; }
        let text: string;
        try {
            text = fs.readFileSync(path.join(folder, FAILURE_PREDICTIONS_FILE), 'utf8');
        } catch {
            return dataset;
        }
        const predictions = parseFailurePredictions(text);
        if (!predictions) { return dataset; }
        return mergeFailurePredictions(dataset, predictions, { scopePrefix: read.scopePrefix, head: read.head, commitsSince: commitsSinceHead(read.commits, predictions.head) });
    }

    /**
     * Writes the trainer's job (#1037): the whole repository's samples, mined
     * the way the experiment mines them, into the repository's folder under
     * the failure predictor's home. The trainer then runs out of process
     * (failurePredictorJob.ts).
     */
    public async prepareFailureJob(signal?: AbortSignal): Promise<{ job: FailureJob; folder: string; repositoryRoot: string } | { error: string }> {
        const read = await this.readHistory(signal ?? new AbortController().signal);
        const folder = this.learnedFolderFor(read.repositoryRoot);
        if (!folder) { return { error: 'This host has no storage for a failure predictor.' }; }
        const planned = planFailureJob(read.commits, { include: isForecastCodePath, head: read.head, scopePrefix: read.scopePrefix });
        if ('error' in planned) { return planned; }
        await fs.promises.mkdir(folder, { recursive: true });
        await fs.promises.writeFile(path.join(folder, FAILURE_SAMPLES_FILE), samplesToJsonl(planned.records));
        await fs.promises.writeFile(path.join(folder, FAILURE_JOB_FILE), JSON.stringify(planned.job, null, 2));
        return { job: planned.job, folder, repositoryRoot: read.repositoryRoot };
    }
}

/** A path as the scene shows it: relative to the analysed folder when inside it. */
function relativeLabel(root: string, file: string): string {
    const relative = path.relative(root, file);
    return (relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : file).replace(/\\/g, '/');
}

/** Largest external predictions file read (#992). */
const MAX_EXTERNAL_RISK_BYTES = 16 * 1024 * 1024;

/** The text of the external predictions file, or null when there is none (#992). */
function readExternalRisk(root: string): string | null {
    const file = path.join(root, ...EXTERNAL_RISK_FILE.split('/'));
    try {
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > MAX_EXTERNAL_RISK_BYTES) { return null; }
        return fs.readFileSync(file, 'utf8');
    } catch {
        return null;
    }
}
