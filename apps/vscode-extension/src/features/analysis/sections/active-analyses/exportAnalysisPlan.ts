/**
 * What the export of an analysis folder asks before it copies anything: which
 * analyses, how much Git history, how fast, and where to.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import type { UnifiedAnalysisSession } from '../../../../core/analysis/session/analysisSession';
import { type AnalysisServerCapabilities, resolveAnalysisServerCapabilities } from '../../../../core/server/analysisServerCapabilities';
import { buildExportModeItems, type ExportSelection, interpretExportSelection } from '../../../../core/export/exportModeSelection';
import { inspectGitRevisionExport } from '../../../../core/export/gitRevisionExporter';
import {
    calculateGitExportWorkerPlan,
    type GitExportPerformanceProfile,
    type GitRevisionExportRequest,
    type GitRevisionScope,
    validateGitRevisionScope,
} from '../../../../core/export/gitExportOptions';

/** The Git steps of the export wizard: a request to run, or the wizard stops. */
type GitExportPrompt =
    | { kind: 'cancelled' }
    | { kind: 'request'; request: GitRevisionExportRequest };

/** What the wizard decided; gitExportRequest is set exactly when selection.gitTimeline is. */
export interface ExportPlan {
    sourcePath: string;
    destinationPath: string;
    selection: ExportSelection;
    capabilities: AnalysisServerCapabilities;
    gitExportRequest: GitRevisionExportRequest | undefined;
}

/** Every question in order; undefined when one is dismissed or cannot go on (already reported). */
export async function askExportPlan(
    context: vscode.ExtensionContext,
    session: UnifiedAnalysisSession,
    sourcePath: string,
): Promise<ExportPlan | undefined> {
    // The modal comes first: what goes into the copy decides how long the
    // export takes, so the user chooses before picking a destination.
    const capabilities = resolveAnalysisServerCapabilities(session.analysisMode);
    const selection = interpretExportSelection(await vscode.window.showQuickPick(
        buildExportModeItems(capabilities),
        {
            canPickMany: true,
            title: 'Export Analysis Folder: choose the analyses to include',
            placeHolder: 'Normal is always included; the git analyses pre-compute the whole timeline',
        },
    ));
    if (selection.cancelled) {
        return undefined;
    }

    let gitExportRequest: GitRevisionExportRequest | undefined;
    if (selection.gitTimeline) {
        const gitPrompt = await promptGitExportRequest(context, session, selection);
        if (gitPrompt.kind === 'cancelled') {
            return undefined;
        }
        gitExportRequest = gitPrompt.request;
    }

    const destinationPath = await chooseExportDestination(session, sourcePath);
    if (!destinationPath) {
        return undefined;
    }
    return { sourcePath, destinationPath, selection, capabilities, gitExportRequest };
}

/**
 * The Git timeline steps of the export wizard: preflight, history range,
 * N, performance and the modal 'Continue Export'. Every dismissal and
 * every failure (already reported) is `cancelled`.
 */
async function promptGitExportRequest(
    context: vscode.ExtensionContext,
    session: UnifiedAnalysisSession,
    selection: ExportSelection,
): Promise<GitExportPrompt> {
    try {
        const preflight = await inspectGitRevisionExport(context, session);
        if (preflight.commitCount < 1) {
            void vscode.window.showErrorMessage(
                'Historical comparison and Project evolution need at least one Git commit to export.',
            );
            return { kind: 'cancelled' };
        }
        const scope = await promptGitRevisionScope(preflight.commitCount);
        if (!scope) {
            return { kind: 'cancelled' };
        }

        const balancedPlan = calculateGitExportWorkerPlan('balanced');
        const maximumPlan = calculateGitExportWorkerPlan('maximum');
        const performanceItem = await vscode.window.showQuickPick([
            {
                label: `Balanced — ${balancedPlan.workerCount} workers`,
                description: 'Keeps CPU and memory available for VS Code',
                profile: 'balanced' as GitExportPerformanceProfile,
            },
            {
                label: `Maximum speed — ${maximumPlan.workerCount} workers`,
                description: 'Uses the highest safe local concurrency',
                profile: 'maximum' as GitExportPerformanceProfile,
            },
        ], {
            title: 'Export Git timeline: choose performance',
            placeHolder: 'Workers are persistent and analyze distinct Git files in parallel',
        });
        if (!performanceItem) {
            return { kind: 'cancelled' };
        }

        const selectedCount = scope.kind === 'all'
            ? preflight.commitCount
            : scope.count;
        const selectedPlan = performanceItem.profile === 'maximum'
            ? maximumPlan
            : balancedPlan;
        if (!(await confirmGitExport(selection, selectedCount, selectedPlan.workerCount))) {
            return { kind: 'cancelled' };
        }
        return { kind: 'request', request: { scope, performanceProfile: performanceItem.profile } };
    } catch (error) {
        void vscode.window.showErrorMessage(
            `The Git timeline cannot be exported: ${error instanceof Error ? error.message : String(error)}`,
        );
        return { kind: 'cancelled' };
    }
}

/** The modal confirmation; true only on 'Continue Export'. */
async function confirmGitExport(
    selection: ExportSelection,
    selectedCount: number,
    workerCount: number,
): Promise<boolean> {
    const gitModeNames = [
        selection.historicalComparison ? 'Historical comparison' : '',
        selection.projectEvolution ? 'Project evolution' : '',
    ].filter(Boolean).join(' and ');
    const confirmation = await vscode.window.showWarningMessage(
        `${gitModeNames} will export ${selectedCount.toLocaleString()} Git commits`
        + ` plus the working copy using ${workerCount} persistent workers. `
        + 'Unchanged Git files are analyzed once and shared across revisions.',
        { modal: true },
        'Continue Export',
    );
    return confirmation === 'Continue Export';
}

/** History range, then N for "latest"; undefined when either is dismissed. */
async function promptGitRevisionScope(commitCount: number): Promise<GitRevisionScope | undefined> {
    const scopeItem = await vscode.window.showQuickPick([
        {
            label: `Entire history of the checked-out branch — ${commitCount.toLocaleString()} commits`,
            description: 'Every commit of HEAD from the first one (first parent: a merge is one step)',
            scope: { kind: 'all' } as GitRevisionScope,
        },
        {
            label: 'Only the latest N commits…',
            description: 'The newest commits of the checked-out branch; the working copy is added separately',
            scope: { kind: 'latest', count: 1 } as GitRevisionScope,
        },
    ], {
        title: 'Export Git timeline: choose history range',
        placeHolder: `${commitCount.toLocaleString()} commits on the checked-out branch. Other branches, stashes and notes are not exported.`,
    });
    if (!scopeItem) {
        return undefined;
    }
    if (scopeItem.scope.kind !== 'latest') {
        return scopeItem.scope;
    }
    const rawCount = await vscode.window.showInputBox({
        title: 'Export Git timeline: number of latest commits',
        prompt: `Enter a value from 1 to ${commitCount.toLocaleString()}.`
            + ' The working copy is included in addition to this number.',
        value: String(Math.min(100, commitCount)),
        validateInput: (value) => {
            const count = Number(value);
            return Number.isInteger(count)
                && count >= 1
                && count <= commitCount
                ? undefined
                : `Enter a whole number between 1 and ${commitCount}.`;
        },
    });
    if (rawCount === undefined) {
        return undefined;
    }
    return validateGitRevisionScope(
        { kind: 'latest', count: Number(rawCount) },
        commitCount,
    );
}

/** The destination picker; refuses (and reports) a folder that already exists. */
async function chooseExportDestination(
    session: UnifiedAnalysisSession,
    sourcePath: string,
): Promise<string | undefined> {
    const selectedFolder = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Select Export Destination',
        title: 'Choose where to copy the analysis folder',
    });

    if (!selectedFolder || selectedFolder.length === 0) {
        return undefined;
    }

    const exportFolderName = session.outputDirectory || path.basename(sourcePath);
    const destinationPath = path.join(selectedFolder[0].fsPath, exportFolderName);

    if (fs.existsSync(destinationPath)) {
        void vscode.window.showWarningMessage(
            `The destination folder already exists: ${destinationPath}. Choose a different location or remove the existing folder first.`,
        );
        return undefined;
    }
    return destinationPath;
}
