import * as path from 'path';
import * as vscode from 'vscode';
import { isBelow, isSameOrInside } from '../../core/common/containment';
import { onAnalysisLaunched, type AnalysisLaunched } from '../../core/analysis/analysisEvents';
import { ExecutePython } from '../../core/analysis/python/executePython';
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
import { MeasuredFolder } from './measuredFolder';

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
 * The limits and the lenses are settings, applied without a new run. Each folder
 * keeps its own when another one is analysed.
 */
class MetricsInEditor implements vscode.CodeLensProvider, vscode.CodeActionProvider {
    private readonly diagnostics = vscode.languages.createDiagnosticCollection('Code-XR');
    private readonly lensChanged = new vscode.EventEmitter<void>();
    private readonly decorations = { high: bandDecoration('editorWarning.foreground'), critical: bandDecoration('editorError.foreground') };
    private readonly staleDocuments = new Set<string>();
    /** The analysed folders, the last one at the end. */
    private folders: readonly MeasuredFolder[] = [];
    /** The warnings in the Problems view, by file, as text to compare with. */
    private readonly shown = new Map<string, string>();

    readonly onDidChangeCodeLenses = this.lensChanged.event;

    constructor(private readonly executor: ExecutePython) {}

    register(context: vscode.ExtensionContext): void {
        context.subscriptions.push(
            this.diagnostics,
            this.lensChanged,
            this.decorations.high,
            this.decorations.critical,
            { dispose: () => this.folders.forEach((folder) => folder.dispose()) },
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

    /** The measured functions and the limits, for the AI AGENTS commands (#536): those of the folder with `file`, else of the last one analysed. */
    measured(file: string | undefined): { readonly snapshot: FunctionMetricsSnapshot | null; readonly thresholds: MetricThresholds } {
        const folder = (file === undefined ? undefined : this.folderOf(file)) ?? this.folders.filter((one) => one.snapshot).at(-1);
        return { snapshot: folder?.snapshot ?? null, thresholds: readSettings().thresholds };
    }

    /** A folder's analysis ran: measure its functions (and follow its files on disk). */
    private analysisLaunched(event: AnalysisLaunched): void {
        if (event.targetType !== 'directory') {
            return;
        }
        const root = event.targetPath;
        const folder = this.folders.find((one) => one.root === root) ?? this.follow(root, this.folders.filter((one) => isBelow(root, one.root)));
        this.folders = [...this.folders.filter((one) => one !== folder), folder];
        folder.analyse();
    }

    /** `inside` are the folders in it that were analysed before: it has their files once it is measured. */
    private follow(root: string, inside: readonly MeasuredFolder[]): MeasuredFolder {
        const tracker = new FunctionMetricsTracker(
            (target, kind, base) => this.executor.executeFunctionMetrics(target, kind, base),
            {
                onChange: (next) => {
                    folder.snapshot = next;
                    if (inside.length > 0) {
                        inside.forEach((one) => one.dispose());
                        this.folders = this.folders.filter((one) => !inside.includes(one));
                        inside = [];
                    }
                    this.refresh();
                },
                readChanges: changedSources,
                onLog: (level, message) => (level === 'warn' ? logger.warn(message) : logger.info(message)),
            },
        );
        const folder = new MeasuredFolder(root, tracker);
        return folder;
    }

    /** The measured folder a file is in, the nearest one when there is one in another. */
    private folderOf(file: string): MeasuredFolder | undefined {
        return this.folders
            .filter((folder) => folder.snapshot && isSameOrInside(folder.root, file))
            .reduce<MeasuredFolder | undefined>((nearest, folder) => (nearest && nearest.root.length > folder.root.length ? nearest : folder), undefined);
    }

    /** A document's lenses turn "out of date" with its first unsaved change, and back on undo. */
    private edited(document: vscode.TextDocument): void {
        const key = document.uri.toString();
        if (document.isDirty !== this.staleDocuments.has(key)) {
            if (document.isDirty) { this.staleDocuments.add(key); } else { this.staleDocuments.delete(key); }
            this.lensChanged.fire();
        }
    }

    private saved(document: vscode.TextDocument): void {
        if (this.staleDocuments.delete(document.uri.toString())) {
            this.lensChanged.fire();
        }
        this.folders.forEach((folder) => folder.contentChanged(document.uri));
    }

    private functionsOf(document: vscode.TextDocument): readonly FunctionMetric[] {
        const folder = document.uri.scheme === 'file' ? this.folderOf(document.uri.fsPath) : undefined;
        const relative = folder?.relativePath(document.uri);
        return folder && relative ? folder.functionsOf(relative) : [];
    }

    private refresh(): void {
        this.showProblems();
        // #536: the editor menu offers "Ask agent about this function" once something was measured.
        void vscode.commands.executeCommand('setContext', 'codeXR.metrics.measured', this.folders.some((folder) => folder.snapshot));
        vscode.window.visibleTextEditors.forEach((editor) => this.decorate(editor));
        this.lensChanged.fire();
    }

    /** The warnings of all the analysed folders, a file's from the nearest one. */
    private problemsByFile(): Map<string, Problem[]> {
        const byFile = new Map<string, Problem[]>();
        const { thresholds } = readSettings();
        for (const folder of this.folders) {
            const nested = this.folders.some((one) => isBelow(folder.root, one.root));
            for (const problem of metricProblems(folder.snapshot?.files ?? [], thresholds)) {
                const file = path.join(folder.root, ...problem.path.split('/'));
                if (nested && this.folderOf(file) !== folder) {
                    continue; // The folder in this one says it.
                }
                const list = byFile.get(file);
                if (list) { list.push(problem); } else { byFile.set(file, [problem]); }
            }
        }
        return byFile;
    }

    /** Sends the files whose warnings changed: all of them after each save stopped the window of a big project. */
    private showProblems(): void {
        const byFile = this.problemsByFile();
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
export function currentFunctionMetrics(file?: string): { readonly snapshot: FunctionMetricsSnapshot | null; readonly thresholds: MetricThresholds } {
    return active?.measured(file) ?? { snapshot: null, thresholds: readSettings().thresholds };
}

export function registerMetricsInEditor(context: vscode.ExtensionContext): void {
    active = new MetricsInEditor(new ExecutePython(context));
    active.register(context);
    context.subscriptions.push({ dispose: () => { active = undefined; } });
}
