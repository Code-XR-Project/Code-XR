import * as fs from 'fs';
import * as vscode from 'vscode';
import { ExecutePython } from '../../core/analysis/python/executePython';
import { crossedHotspots, formatSigned, metricImpactSummary, type MetricImpactResult } from '../../core/agent-review/metricImpact';
import { measureTextImpact } from '../../core/agent-review/metricImpactRunner';
import type { FileVersionDelta } from '../../core/metrics/fileVersionMetrics';
import { complexityChange, type FunctionDelta } from '../../core/metrics/functionMetricsDelta';
import { ExtensionCommandRegistration } from '../../platform/commands/commandRegistry';
import { currentFunctionMetrics } from './metricsInEditor';

/**
 * #948 (M8): "Code-XR: Show Metric Impact of Unsaved Changes". The active
 * editor's unsaved text against the file on disk, measured with the shared
 * core (core/agent-review/metricImpact*, the same numbers as the Code-XR
 * IDE's permission card for an agent's pending edit): total complexity, lines
 * of code, function count, and the functions pushed past the complexity limit
 * (`codeXR.problems.metrics.maxComplexity`). "Show functions" lists the
 * functions that moved and jumps to the one picked. Nothing is written.
 */

export const SHOW_UNSAVED_IMPACT_COMMAND = 'codeXR.metrics.showUnsavedImpact';

async function savedText(uri: vscode.Uri): Promise<string | null> {
    if (uri.scheme !== 'file') {
        return null;
    }
    try {
        return await fs.promises.readFile(uri.fsPath, 'utf8');
    } catch {
        return null;
    }
}

function showNotMeasured(result: Exclude<MetricImpactResult, { status: 'ready' }>, relative: string): void {
    if (result.status === 'unsupported') {
        void vscode.window.showInformationMessage(`Code-XR does not measure ${relative}: its language is not one the analysis supports.`);
        return;
    }
    const why = result.reason === 'timeout' ? 'the analysis did not answer in time'
        : result.reason === 'too-large' ? 'the file is too large'
            : result.message ?? 'the analysis failed';
    void vscode.window.showWarningMessage(`Code-XR could not measure the unsaved changes of ${relative}: ${why}.`);
}

async function showUnsavedImpact(context: vscode.ExtensionContext): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        void vscode.window.showInformationMessage('Open a file to see the metric impact of its unsaved changes.');
        return;
    }
    const document = editor.document;
    if (!document.isDirty && !document.isUntitled) {
        void vscode.window.showInformationMessage(`${vscode.workspace.asRelativePath(document.uri)} has no unsaved changes.`);
        return;
    }
    const relative = vscode.workspace.asRelativePath(document.uri, false);
    const before = await savedText(document.uri);
    const executor = new ExecutePython(context);
    const result = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: 'Code-XR: measuring the unsaved changes' },
        () => measureTextImpact({
            path: document.isUntitled ? `untitled.${document.languageId}` : relative,
            before,
            after: document.getText(),
            // #946's runner: exactly the two versions in the temporary folder.
            run: (target, files) => executor.executeFunctionMetricsForFiles(target, files),
        }),
    );
    if (result.status !== 'ready') {
        showNotMeasured(result, relative);
        return;
    }
    await showImpact(editor, relative, result.impact);
}

/** One function in the QuickPick: "new · CCN 14", "CCN 9 to 12 (+3)". */
function describeDelta(delta: FunctionDelta): string {
    const before = delta.before?.complexity ?? 0;
    const after = delta.after?.complexity ?? 0;
    if (delta.status === 'added') {
        return `new · CCN ${after}`;
    }
    return delta.status === 'removed' ? `removed · CCN ${before}` : `CCN ${before} to ${after} (${formatSigned(complexityChange(delta))})`;
}

async function showImpact(editor: vscode.TextEditor, relative: string, impact: FileVersionDelta): Promise<void> {
    const threshold = currentFunctionMetrics().thresholds.complexity;
    const [headline, hotspots] = metricImpactSummary(impact, threshold);
    const message = `${relative}: ${headline ?? ''}${hotspots ? `. ${hotspots}` : ''}`;
    const functions = impact.functions;
    const show = crossedHotspots(functions, threshold).length > 0 ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    const action = functions.length > 0 ? await show(message, 'Show functions') : await show(message);
    if (action !== 'Show functions') {
        return;
    }
    const picked = await vscode.window.showQuickPick(
        functions.map((delta) => ({ label: delta.name, description: describeDelta(delta), detail: `Line ${delta.lineStart}`, delta })),
        { title: `Functions the unsaved changes move in ${relative}` },
    );
    if (picked && picked.delta.status !== 'removed') {
        const position = new vscode.Position(Math.max(0, picked.delta.lineStart - 1), 0);
        editor.selection = new vscode.Selection(position, position);
        editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
    }
}

export function getUnsavedImpactCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    return [
        {
            id: SHOW_UNSAVED_IMPACT_COMMAND,
            module: 'METRICS_IN_EDITOR',
            description: 'Show the metric impact (complexity, lines of code, functions) of the active editor\'s unsaved changes',
            handler: () => showUnsavedImpact(context),
            errorMessage: 'The metric impact could not be measured',
        },
    ];
}
