import * as path from 'path';
import * as vscode from 'vscode';
import { slashPathInside } from '../../core/common/containment';
import { onAnalysisLaunched, type AnalysisLaunched } from '../../core/analysis/analysisEvents';
import { ExecutePython } from '../../core/analysis/python/executePython';
import { isMetricAnalysisFile } from '../../core/analysis/watchers/analysisFilePolicy';
import { changedSources } from '../../core/analysis/watchers/changedSources';
import {
    METRICS_SOURCE,
    complexityBand,
    metricLensTitle,
    metricProblems,
    type FunctionMetric,
    type FunctionMetricsSnapshot,
    type MetricThresholds,
    type Problem,
} from '../../core/metrics/functionMetrics';
import { FunctionMetricsTracker } from '../../core/metrics/functionMetricsTracker';
import { getLogger } from '../../platform/logging/sink';

const logger = getLogger('METRICS_IN_EDITOR');

const SECTION = 'codeXR.problems.metrics';
const STALE_TITLE = '$(history) Code-XR metrics are out of date: save to measure this file again';
/** #536: the AI AGENTS feature's "Ask agent" command (registered in app/commands), reached by id only. */
const ASK_AGENT_COMMAND = 'codeXR.agents.askAboutFunction';

interface MetricSettings {
    readonly thresholds: MetricThresholds;
    readonly showInEditor: boolean;
}

function readSettings(): MetricSettings {
    const config = vscode.workspace.getConfiguration(SECTION);
    return {
        thresholds: {
            complexity: config.get<number>('maxComplexity', 10),
            lines: config.get<number>('maxFunctionLines', 50),
            parameters: config.get<number>('maxParameters', 5),
        },
        showInEditor: config.get<boolean>('showInEditor', true),
    };
}

function bandDecoration(color: string): vscode.TextEditorDecorationType {
    return vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        overviewRulerColor: new vscode.ThemeColor(color),
        overviewRulerLane: vscode.OverviewRulerLane.Left,
        borderColor: new vscode.ThemeColor(color),
        borderStyle: 'solid',
        borderWidth: '0 0 0 2px',
    });
}

function diagnosticOf(problem: Problem): vscode.Diagnostic {
    const line = Math.max(0, problem.startLine - 1);
    const diagnostic = new vscode.Diagnostic(new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER), problem.message, vscode.DiagnosticSeverity.Warning);
    diagnostic.source = problem.source;
    diagnostic.code = problem.code;
    return diagnostic;
}

/**
 * The Code-XR IDE's metric checks and editor lenses (#173, #178), in VS Code.
 * After a folder or project analysis the backend measures every function
 * under it (the tracker in core/metrics, shared with the IDE), and then:
 * - each function over a limit is a warning in the Problems view;
 * - each function carries a CodeLens with its numbers;
 * - the functions the scene draws as high or critical complexity get a mark
 *   in the overview ruler and a line at the left of their code.
 * A saved file, a measured file that changes on disk, and a new or moved one
 * are measured again.
 * The limits and the lenses are settings, applied without a new run.
 */
class MetricsInEditor implements vscode.CodeLensProvider, vscode.CodeActionProvider {
    private readonly diagnostics = vscode.languages.createDiagnosticCollection('Code-XR');
    private readonly lensChanged = new vscode.EventEmitter<void>();
    private readonly decorations = { high: bandDecoration('editorWarning.foreground'), critical: bandDecoration('editorError.foreground') };
    private readonly staleDocuments = new Set<string>();
    private readonly tracker: FunctionMetricsTracker;
    private snapshot: FunctionMetricsSnapshot | null = null;
    private watcher: vscode.FileSystemWatcher | undefined;
    /** The paths that VS Code told as deleted in this turn. */
    private readonly deletedNow: string[] = [];
    /** Measured files that were deleted (a branch without them), measured again if they come back. */
    private readonly gone = new Set<string>();
    /** The warnings in the Problems view, by file, as text to compare with. */
    private readonly shown = new Map<string, string>();

    readonly onDidChangeCodeLenses = this.lensChanged.event;

    constructor(executor: ExecutePython) {
        this.tracker = new FunctionMetricsTracker(
            (target, kind, root) => executor.executeFunctionMetrics(target, kind, root),
            {
                onChange: (next) => {
                    this.snapshot = next;
                    this.refresh();
                },
                readChanges: changedSources,
                onLog: (level, message) => (level === 'warn' ? logger.warn(message) : logger.info(message)),
            },
        );
    }

    register(context: vscode.ExtensionContext): void {
        context.subscriptions.push(
            this.diagnostics,
            this.lensChanged,
            this.decorations.high,
            this.decorations.critical,
            { dispose: () => { this.tracker.dispose(); this.watcher?.dispose(); } },
            vscode.languages.registerCodeLensProvider({ scheme: 'file' }, this),
            vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, this, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
            onAnalysisLaunched((event) => this.analysisLaunched(event)),
            vscode.workspace.onDidSaveTextDocument((document) => this.saved(document)),
            vscode.workspace.onDidChangeTextDocument((event) => this.edited(event.document)),
            vscode.window.onDidChangeVisibleTextEditors((editors) => editors.forEach((editor) => this.decorate(editor))),
            vscode.workspace.onDidChangeConfiguration((event) => {
                if (event.affectsConfiguration(SECTION)) {
                    this.refresh();
                }
            }),
        );
    }

    provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
        const { thresholds, showInEditor } = readSettings();
        const functions = showInEditor ? this.functionsOf(document) : [];
        if (functions.length === 0) {
            return [];
        }
        if (document.isDirty) {
            return [new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), { title: STALE_TITLE, command: '' })];
        }
        return functions.filter((fn) => fn.lineStart <= document.lineCount).flatMap((fn) => {
            const { title, over } = metricLensTitle(fn, thresholds);
            const range = new vscode.Range(fn.lineStart - 1, 0, fn.lineStart - 1, 0);
            return [
                new vscode.CodeLens(range, over
                    ? { title, command: 'workbench.actions.view.problems', tooltip: `Show the problems of '${fn.name}'` }
                    : { title, command: '' }),
                // #514 / #536: beside the numbers, draft a prompt about the function (shared core template).
                new vscode.CodeLens(range, {
                    title: '$(sparkle) Ask agent',
                    command: ASK_AGENT_COMMAND,
                    arguments: [document.uri.toString(), fn.lineStart],
                    tooltip: `Draft a prompt asking an AI agent to refactor, explain or test '${fn.name}'`,
                }),
            ];
        });
    }

    /** #514 / #536: a Code-XR metric problem offers "Ask agent to simplify" as a quick fix (Problems view, light bulb). */
    provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
        const lines = new Set(context.diagnostics.filter((diagnostic) => diagnostic.source === METRICS_SOURCE).map((diagnostic) => diagnostic.range.start.line + 1));
        return [...lines].map((line) => {
            const action = new vscode.CodeAction('Ask agent to simplify this function (Code-XR)', vscode.CodeActionKind.QuickFix);
            action.command = { title: action.title, command: ASK_AGENT_COMMAND, arguments: [document.uri.toString(), line, 'refactor'] };
            action.diagnostics = context.diagnostics.filter((diagnostic) => diagnostic.source === METRICS_SOURCE && diagnostic.range.start.line + 1 === line);
            return action;
        });
    }

    /** The measured functions and the limits, for the AI AGENTS commands (#536). */
    measured(): { readonly snapshot: FunctionMetricsSnapshot | null; readonly thresholds: MetricThresholds } {
        return { snapshot: this.snapshot, thresholds: readSettings().thresholds };
    }

    /** A folder's analysis ran: measure its functions (and follow its files on disk). */
    private analysisLaunched(event: AnalysisLaunched): void {
        if (event.targetType !== 'directory') {
            return;
        }
        if (this.snapshot?.root !== event.targetPath) {
            this.watcher?.dispose();
            this.gone.clear();
            this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(event.targetPath, '**/*'));
            this.watcher.onDidChange((uri) => this.contentChanged(uri));
            this.watcher.onDidCreate((uri) => this.created(uri));
            this.watcher.onDidDelete((uri) => this.deleted(uri));
        }
        this.tracker.analyse(event.targetPath);
    }

    /** A document's lenses turn "out of date" with its first unsaved change, and back on undo. */
    private edited(document: vscode.TextDocument): void {
        const key = document.uri.toString();
        if (document.isDirty !== this.staleDocuments.has(key)) {
            if (document.isDirty) { this.staleDocuments.add(key); } else { this.staleDocuments.delete(key); }
            this.lensChanged.fire();
        }
    }

    private relativePath(uri: vscode.Uri): string | undefined {
        if (!this.snapshot || uri.scheme !== 'file') {
            return undefined;
        }
        return slashPathInside(this.snapshot.root, uri.fsPath) ?? undefined;
    }

    /** Where a file is in the folder being measured, which has no snapshot until its first run ends. */
    private placeOf(uri: vscode.Uri): { readonly root: string; readonly relative: string } | undefined {
        const root = this.tracker.snapshot?.root;
        const relative = root !== undefined && uri.scheme === 'file' ? slashPathInside(root, uri.fsPath) : null;
        return root !== undefined && relative ? { root, relative } : undefined;
    }

    private saved(document: vscode.TextDocument): void {
        if (this.staleDocuments.delete(document.uri.toString())) {
            this.lensChanged.fire();
        }
        this.contentChanged(document.uri);
    }

    private fileChanged(uri: vscode.Uri): void {
        const place = this.placeOf(uri);
        if (place) {
            this.tracker.fileChanged(place.root, place.relative, uri.fsPath);
        }
    }

    /**
     * A file was saved, or written by another program: one that is not among the measured
     * ones may have its first function now, or be in a folder that no analysis reads.
     */
    private contentChanged(uri: vscode.Uri): void {
        const place = this.placeOf(uri);
        if (place && this.tracker.knows(place.root, place.relative)) {
            this.fileChanged(uri);
        } else if (place && isMetricAnalysisFile(uri.fsPath)) {
            this.tracker.pathChanged(place.root, place.relative);
        }
    }

    /**
     * A file or a folder is gone, and with it its warnings. After a checkout
     * there and back it is on the disk again and VS Code only says that the
     * folder over it changed: the disk is asked a moment later.
     */
    private deleted(uri: vscode.Uri): void {
        const place = this.placeOf(uri);
        if (place) {
            this.tracker.pathChanged(place.root, place.relative);
        }
        // A branch switch tells of hundreds, one after another: they go together.
        if (place && this.deletedNow.push(place.relative) === 1) {
            queueMicrotask(() => this.forget(place.root, new Set(this.deletedNow.splice(0))));
        }
    }

    /** Takes away what was measured of these files and folders. */
    private forget(root: string, deleted: ReadonlySet<string>): void {
        const under = (file: string): boolean => {
            for (let end = file.length; end > 0; end = file.lastIndexOf('/', end - 1)) {
                if (deleted.has(file.slice(0, end))) {
                    return true;
                }
            }
            return false;
        };
        const measured = (this.snapshot?.root === root ? this.snapshot.files : []).map((file) => file.path).filter(under);
        measured.forEach((file) => this.gone.add(file));
        // The run over the folder may have read them already.
        const gone = this.tracker.measuringFolder ? new Set([...measured, ...deleted]) : measured;
        void this.tracker.remeasure(root, [...gone].map((file) => ({ relativePath: file, absolutePath: file, deleted: true })));
    }

    /** A file that is new or back, or a moved folder (some systems tell only the folder). */
    private created(uri: vscode.Uri): void {
        const place = this.placeOf(uri);
        if (place && this.gone.delete(place.relative)) {
            this.fileChanged(uri);
        } else if (place) {
            this.tracker.pathChanged(place.root, place.relative);
        }
    }

    private functionsOf(document: vscode.TextDocument): readonly FunctionMetric[] {
        const relative = this.relativePath(document.uri);
        return relative === undefined ? [] : this.snapshot?.files.find((file) => file.path === relative)?.functions ?? [];
    }

    private refresh(): void {
        this.showProblems();
        // #536: the editor menu offers "Ask agent about this function" once something was measured.
        void vscode.commands.executeCommand('setContext', 'codeXR.metrics.measured', this.snapshot !== null);
        vscode.window.visibleTextEditors.forEach((editor) => this.decorate(editor));
        this.lensChanged.fire();
    }

    /** Sends the files whose warnings changed: all of them after each save stopped the window of a big project. */
    private showProblems(): void {
        const byFile = new Map<string, Problem[]>();
        for (const problem of this.snapshot ? metricProblems(this.snapshot.files, readSettings().thresholds) : []) {
            const file = path.join(this.snapshot?.root ?? '', ...problem.path.split('/'));
            const list = byFile.get(file);
            if (list) { list.push(problem); } else { byFile.set(file, [problem]); }
        }
        for (const file of this.shown.keys()) {
            if (!byFile.has(file)) {
                this.shown.delete(file);
                this.diagnostics.delete(vscode.Uri.file(file));
            }
        }
        for (const [file, problems] of byFile) {
            const text = JSON.stringify(problems);
            if (this.shown.get(file) !== text) {
                this.shown.set(file, text);
                this.diagnostics.set(vscode.Uri.file(file), problems.map(diagnosticOf));
            }
        }
    }

    private decorate(editor: vscode.TextEditor): void {
        const ranges = { high: [] as vscode.Range[], critical: [] as vscode.Range[] };
        const lastLine = editor.document.lineCount;
        for (const fn of readSettings().showInEditor ? this.functionsOf(editor.document) : []) {
            const band = complexityBand(fn.complexity);
            if (band !== 'normal' && fn.lineStart <= lastLine) {
                ranges[band].push(new vscode.Range(fn.lineStart - 1, 0, Math.min(fn.lineEnd, lastLine) - 1, 0));
            }
        }
        editor.setDecorations(this.decorations.high, ranges.high);
        editor.setDecorations(this.decorations.critical, ranges.critical);
    }
}

let active: MetricsInEditor | undefined;

/**
 * #536: what the metric checks measured, read lazily by the AI AGENTS
 * commands ("Ask agent", the prompt library). Nothing before activation.
 */
export function currentFunctionMetrics(): { readonly snapshot: FunctionMetricsSnapshot | null; readonly thresholds: MetricThresholds } {
    return active?.measured() ?? { snapshot: null, thresholds: readSettings().thresholds };
}

export function registerMetricsInEditor(context: vscode.ExtensionContext): void {
    active = new MetricsInEditor(new ExecutePython(context));
    active.register(context);
    context.subscriptions.push({ dispose: () => { active = undefined; } });
}
