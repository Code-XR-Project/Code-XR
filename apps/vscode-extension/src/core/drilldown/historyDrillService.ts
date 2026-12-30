import type { HistoryDrillView } from '../history/historicalComparisonModels';
import type { HistoryDrillSource } from '../history/historyDrill';
import { normalizeBabiaPath } from './drillDownDataset';
import { DrillHistory } from './drillDownHistory';
import type { DrillDownEntity, DrillTarget, DrillTargetKind, HistoryDrillMode } from './drillDownModels';
import { navigationOf } from './drillDownNavigation';
import { resolveScenePath, rootLabelOf, toAbsolute, toRelative } from './drillDownPaths';
import { DrillRequestError, TREE_FIELD, describeDrillError, type DrillChartResolver } from './drillDownService';

/**
 * The drill-down of a Git analysis: the movie of the project evolution or the
 * two cities of the comparison, shown for one file or folder. The analysis on
 * the table stays the same one, with its timeline or its two revisions; what
 * changes is its target. It has a history of its own, so the normal analysis
 * keeps where it was.
 *
 * Its limit is the analysed folder: the versions of the project hold nothing
 * above it. A path is checked against those versions and never against the
 * disk, because the file of an old version may be gone today.
 */

export interface HistoryDrillOptions<Result> {
    readonly mode: HistoryDrillMode;
    /** The analysed folder. */
    readonly targetPath: string;
    readonly source: HistoryDrillSource<Result>;
    readonly resolveChart: DrillChartResolver;
    /** Puts a result of the analysis on the table of the room. */
    readonly publishResult: (result: Result) => void;
    /** Publishes the `drill-down` entity of this analysis. */
    readonly publish: (entity: DrillDownEntity) => void;
    /** A jump that answers within this delay shows no loading state (ms). */
    readonly loadingDelayMs?: number;
    readonly now?: () => number;
}

const DEFAULT_LOADING_DELAY_MS = 150;
const HOME: DrillTarget = { kind: 'directory', relativePath: '' };

export class HistoryDrillService<Result> {
    private readonly rootLabel: string;
    private readonly now: () => number;
    private history = new DrillHistory(HOME);
    /** The history as of what the table shows: a jump that was overtaken never got there. */
    private shown = this.history.snapshot();
    private entity: DrillDownEntity | null = null;
    private revision = 0;
    private requestSeq = 0;
    private running: AbortController | null = null;
    private disposed = false;

    constructor(private readonly options: HistoryDrillOptions<Result>) {
        this.rootLabel = rootLabelOf(options.targetPath);
        this.now = options.now ?? Date.now;
    }

    /** Null until there is a movie or a comparison to move in. */
    public getEntity(): DrillDownEntity | null {
        return this.entity;
    }

    /** A new movie or comparison is on the table: the history starts again at the whole target. */
    public reset(): void {
        this.stop();
        this.history = new DrillHistory(HOME);
        this.shown = this.history.snapshot();
        if (this.options.source.whole()) {
            this.publish(this.buildEntity({}));
        }
    }

    /** The movie was deleted: the owner removes the entity from the room. */
    public clear(): void {
        this.stop();
        this.entity = null;
    }

    /**
     * The versions changed under the same analysis (a save, with the working
     * copy in the comparison): the table stays where it is, with the new data.
     */
    public async refresh(): Promise<void> {
        if (this.history.atHome) {
            this.publishWhole();
            return;
        }
        if (!this.options.source.hasTarget(this.history.current)) {
            const gone = this.history.current.relativePath;
            this.history.goHome();
            this.stop();
            this.publishWhole();
            this.publish(this.buildEntity({ message: `${gone} is in none of these versions any more.` }));
            return;
        }
        await this.show().catch(() => undefined);
    }

    public async open(input: string, kind: DrillTargetKind): Promise<void> {
        this.history.push(this.resolveTarget(input, kind));
        await this.show();
    }

    /** A breadcrumb jump: `relativePath` comes from the entity's own crumbs. */
    public goto(relativePath: string, kind: DrillTargetKind): Promise<void> {
        return this.open(toAbsolute(this.options.targetPath, String(relativePath ?? '')), kind);
    }

    public async back(): Promise<void> {
        if (this.history.back()) {
            await this.show();
        }
    }

    public async forward(): Promise<void> {
        if (this.history.forward()) {
            await this.show();
        }
    }

    public async goHome(): Promise<void> {
        this.history.goHome();
        await this.show();
    }

    public dispose(): void {
        this.disposed = true;
        this.stop();
    }

    private resolveTarget(input: string, kind: DrillTargetKind): DrillTarget {
        if (!this.options.source.whole()) {
            throw new DrillRequestError('There is nothing on the table to open yet.');
        }
        const absolute = resolveScenePath(this.options.targetPath, input);
        const relativePath = absolute ? toRelative(this.options.targetPath, absolute) : null;
        if (relativePath === null) {
            throw new DrillRequestError(`"${String(input ?? '')}" is outside ${this.rootLabel}, the folder of this analysis.`);
        }
        const target: DrillTarget = { kind, relativePath };
        if (relativePath ? !this.options.source.hasTarget(target) : kind === 'file') {
            throw new DrillRequestError(`${relativePath || this.rootLabel} is not a ${kind === 'file' ? 'file' : 'folder'} of these versions.`);
        }
        return target;
    }

    /** Shows the history's current target; when it cannot, the history goes back to what the table has. */
    private async show(): Promise<void> {
        this.stop();
        const target = this.history.current;
        const seq = this.requestSeq;
        if (this.history.atHome) {
            this.shown = this.history.snapshot();
            this.publishWhole();
            this.publish(this.buildEntity({}));
            return;
        }
        const controller = new AbortController();
        this.running = controller;
        const loading = this.scheduleLoading(target, seq);
        try {
            const result = await this.options.source.drill({
                target,
                view: await this.viewOf(target),
                signal: controller.signal,
                onProgress: loading.progress,
            });
            if (this.isSuperseded(seq)) {
                return;
            }
            this.shown = this.history.snapshot();
            this.options.publishResult(result);
            this.publish(this.buildEntity(this.describe(result)));
        } catch (error) {
            this.handleError(error, target, seq);
        } finally {
            loading.stop();
            if (this.running === controller) {
                this.running = null;
            }
        }
    }

    private async viewOf(target: DrillTarget): Promise<Omit<HistoryDrillView, 'baseRevision'>> {
        const treeField = TREE_FIELD[target.kind];
        if (target.kind === 'directory') {
            return { ...target, treeField, controllerSchema: null };
        }
        const { controllerSchema } = await this.options.resolveChart('file');
        if (!controllerSchema) {
            throw new DrillRequestError('The charts of a file analysis are not available.');
        }
        return { ...target, treeField, controllerSchema };
    }

    private describe(result: Result): { rowCount: number; message: string } {
        const { rowCount, present, total } = this.options.source.describe(result);
        const { kind, relativePath } = this.history.current;
        const name = `${kind === 'file' ? 'File' : 'Folder'} ${relativePath.slice(relativePath.lastIndexOf('/') + 1)}`;
        const all = total === 2 ? 'in both versions' : `in all ${total} versions`;
        return { rowCount, message: `${name}: ${present === total ? all : `only in ${present} of ${total} versions`}.` };
    }

    private publishWhole(): void {
        const whole = this.options.source.showWhole();
        if (whole) {
            this.options.publishResult(whole);
        }
    }

    /** What the bar says while versions are read, only after a moment: a quick jump never flashes it. */
    private scheduleLoading(target: DrillTarget, seq: number): { progress: (completed: number, total: number) => void; stop: () => void } {
        const startedAt = this.now();
        let visible = false;
        let progress: { completed: number; total: number } | null = null;
        const publish = (): void => {
            if (visible && this.entity && !this.isSuperseded(seq)) {
                this.publish({
                    ...this.entity,
                    status: 'loading',
                    revision: ++this.revision,
                    pending: { ...target },
                    message: `Analyzing ${target.relativePath}…`,
                    startedAt,
                    progress,
                });
            }
        };
        const timer = setTimeout(() => {
            visible = true;
            publish();
        }, this.options.loadingDelayMs ?? DEFAULT_LOADING_DELAY_MS);
        return {
            progress: (completed, total) => {
                progress = { completed, total };
                publish();
            },
            stop: () => {
                clearTimeout(timer);
                visible = false;
            },
        };
    }

    /** The table keeps what it showed; the bar says why, and the one who asked is told too. */
    private handleError(error: unknown, target: DrillTarget, seq: number): void {
        if (this.isSuperseded(seq)) {
            return;
        }
        this.history.reset(this.shown);
        const message = describeDrillError(error, target, this.rootLabel);
        this.publish({
            ...(this.entity ?? this.buildEntity({})),
            ...navigationOf(this.history, this.options.targetPath, this.rootLabel),
            status: 'error',
            revision: ++this.revision,
            pending: null,
            message,
            startedAt: null,
            progress: null,
        });
        throw new DrillRequestError(message);
    }

    private isSuperseded(seq: number): boolean {
        return seq !== this.requestSeq || this.disposed;
    }

    /** Whatever was being read is no longer wanted. */
    private stop(): void {
        this.requestSeq++;
        this.running?.abort();
        this.running = null;
    }

    private buildEntity(fields: { rowCount?: number; message?: string }): DrillDownEntity {
        const target = this.history.current;
        return {
            entityKind: 'drill-down',
            entityId: this.options.mode,
            mode: this.options.mode,
            status: 'ready',
            revision: ++this.revision,
            ...navigationOf(this.history, this.options.targetPath, this.rootLabel),
            pending: null,
            rootLabel: this.rootLabel,
            rootPath: normalizeBabiaPath(toAbsolute(this.options.targetPath, '')),
            datasetUrl: null,
            chartId: '',
            mapping: {},
            controllerSchema: null,
            treeField: this.history.atHome ? 'filePath' : TREE_FIELD[target.kind],
            rowCount: fields.rowCount ?? 0,
            analyzedCount: 0,
            reusedCount: 0,
            source: this.history.atHome ? 'home' : 'analysis',
            message: fields.message ?? '',
            startedAt: null,
            progress: null,
        };
    }

    private publish(entity: DrillDownEntity): void {
        this.entity = entity;
        if (!this.disposed) {
            this.options.publish(entity);
        }
    }
}
