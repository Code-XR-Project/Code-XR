import * as vscode from 'vscode';
import { slashPathInside } from '../../core/common/containment';
import { isMetricAnalysisFile } from '../../core/analysis/watchers/analysisFilePolicy';
import type { FunctionMetric, FunctionMetricsSnapshot } from '../../core/metrics/functionMetrics';
import type { FunctionMetricsTracker } from '../../core/metrics/functionMetricsTracker';

/**
 * One analysed folder and the metrics of its functions, which follow its
 * files on disk. A window has one of these for each folder that was analysed:
 * two folders of a workspace, or a project and a folder of it.
 */
export class MeasuredFolder {
    /** Null until its first run ends. */
    snapshot: FunctionMetricsSnapshot | null = null;
    private readonly watcher: vscode.FileSystemWatcher;
    /** The paths that VS Code told as deleted in this turn. */
    private readonly deletedNow: string[] = [];
    /** Measured files that were deleted (a branch without them), measured again if they come back. */
    private readonly gone = new Set<string>();

    constructor(readonly root: string, private readonly tracker: FunctionMetricsTracker) {
        this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/*'));
        this.watcher.onDidChange((uri) => this.contentChanged(uri));
        this.watcher.onDidCreate((uri) => this.created(uri));
        this.watcher.onDidDelete((uri) => this.deleted(uri));
    }

    analyse(): void {
        this.tracker.analyse(this.root);
    }

    dispose(): void {
        this.tracker.dispose();
        this.watcher.dispose();
    }

    /** A file's path from the folder; undefined for one that is not in it. */
    relativePath(uri: vscode.Uri): string | undefined {
        return uri.scheme === 'file' ? slashPathInside(this.root, uri.fsPath) || undefined : undefined;
    }

    functionsOf(relative: string): readonly FunctionMetric[] {
        return this.snapshot?.files.find((file) => file.path === relative)?.functions ?? [];
    }

    /**
     * A file was saved, or written by another program: one that is not among the measured
     * ones may have its first function now, or be in a folder that no analysis reads.
     */
    contentChanged(uri: vscode.Uri): void {
        const relative = this.relativePath(uri);
        if (relative && this.tracker.knows(this.root, relative)) {
            this.tracker.fileChanged(this.root, relative, uri.fsPath);
        } else if (relative && isMetricAnalysisFile(uri.fsPath)) {
            this.tracker.pathChanged(this.root, relative);
        }
    }

    /**
     * A file or a folder is gone, and with it its warnings. After a checkout
     * there and back it is on the disk again and VS Code only says that the
     * folder over it changed: the disk is asked a moment later.
     */
    private deleted(uri: vscode.Uri): void {
        const relative = this.relativePath(uri);
        if (relative) {
            this.tracker.pathChanged(this.root, relative);
        }
        // A branch switch tells of hundreds, one after another: they go together.
        if (relative && this.deletedNow.push(relative) === 1) {
            queueMicrotask(() => this.forget(new Set(this.deletedNow.splice(0))));
        }
    }

    /** Takes away what was measured of these files and folders. */
    private forget(deleted: ReadonlySet<string>): void {
        const under = (file: string): boolean => {
            for (let end = file.length; end > 0; end = file.lastIndexOf('/', end - 1)) {
                if (deleted.has(file.slice(0, end))) {
                    return true;
                }
            }
            return false;
        };
        const measured = (this.snapshot?.files ?? []).map((file) => file.path).filter(under);
        measured.forEach((file) => this.gone.add(file));
        // The run over the folder may have read them already.
        const gone = this.tracker.measuringFolder ? new Set([...measured, ...deleted]) : measured;
        void this.tracker.remeasure(this.root, [...gone].map((file) => ({ relativePath: file, absolutePath: file, deleted: true })));
    }

    /** A file that is new or back, or a moved folder (some systems tell only the folder). */
    private created(uri: vscode.Uri): void {
        const relative = this.relativePath(uri);
        if (relative && this.gone.delete(relative)) {
            this.tracker.fileChanged(this.root, relative, uri.fsPath);
        } else if (relative) {
            this.tracker.pathChanged(this.root, relative);
        }
    }
}
