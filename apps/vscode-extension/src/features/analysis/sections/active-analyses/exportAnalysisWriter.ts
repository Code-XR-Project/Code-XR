/**
 * Writes the copy of an analysis folder that the person asked for
 * (exportAnalysisPlan.ts): staged, completed and published in one step.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { analysisRefreshCoordinator } from '../../../../core/analysis/refresh/analysisRefreshCoordinator';
import type { UnifiedAnalysisSession } from '../../../../core/analysis/session/analysisSession';
import {
    buildExportManifest,
    configureOfflineExportHtml,
    isXrSceneFolder,
    refreshRuntimeCopies,
    relativizeExportArtifacts,
    writeExportReadme,
} from '../../../../core/export/exportManifest';
import {
    abortExportPackage,
    beginExportPackageTransaction,
    type ExportPackageTransaction,
    pruneExportPackage,
    publishExportPackage,
    validateExportPackage,
} from '../../../../core/export/exportPackageTransaction';
import type { GitRevisionExportRequest } from '../../../../core/export/gitExportOptions';
import type { GitExportOutcome } from '../../../../core/export/gitRevisionExportCore';
import { exportGitRevisionData } from '../../../../core/export/gitRevisionExporter';
import { hideLocalPaths } from '../../../../core/common/localPaths';
import { measureAgain } from '../../../../core/server/analysis/openScene';
import type { ExportPlan } from './exportAnalysisPlan';

class ExportCancelledError extends Error {
    public constructor() {
        super('export-cancelled');
    }
}

/** A refresh that takes longer than this is given up, and the export with it. */
const REFRESH_TIMEOUT_MS = 600_000;
const DEPENDENCIES_TITLE = 'Code-XR: preparing export (analyzing dependencies)…';

/** Waits for a refresh of the open scene, which goes on if the person cancels the export. */
async function waitOrCancel(title: string, refresh: () => Promise<unknown>): Promise<void> {
    await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title, cancellable: true },
        async (_progress, token) => {
            let listener: vscode.Disposable | undefined;
            try {
                await Promise.race([refresh(), new Promise<never>((_resolve, reject) => {
                    listener = token.onCancellationRequested(() => reject(new ExportCancelledError()));
                })]);
            } finally {
                listener?.dispose();
            }
        },
    );
}

/**
 * Stage, post-process and atomically publish the copy, then report. Any
 * failure or cancellation aborts the transaction, so nothing partial is
 * ever published.
 */
export async function writeExportPackage(context: vscode.ExtensionContext, session: UnifiedAnalysisSession, plan: ExportPlan): Promise<void> {
    const { sourcePath, destinationPath, selection, capabilities } = plan;
    const capturedViewState = analysisRefreshCoordinator.getViewState(session.id);
    let transaction: ExportPackageTransaction | undefined;
    try {
        // With another analysis on show, or during the delay of auto-analysis, what was saved is not in data.json yet.
        await waitOrCancel('Code-XR: preparing export (last saved files)…', () => measureAgain(session.id, { force: false, timeoutMs: REFRESH_TIMEOUT_MS }));
        if (
            selection.dependencyGraph
            && capabilities.dependencyGraph
            && !hasDependencyDataset(sourcePath)
        ) {
            const dependencyFailure = await pregenerateDependencyDataset(
                session.id,
                sourcePath,
            );
            if (dependencyFailure) {
                throw new Error(dependencyFailure);
            }
        } else if (selection.dependencyGraph) {
            // The graph follows each save on its own, and may still be reading the last one.
            await waitOrCancel(DEPENDENCIES_TITLE, () => analysisRefreshCoordinator.refreshMode(session.id, 'dependency-graph', REFRESH_TIMEOUT_MS));
        }

        transaction = await beginExportPackageTransaction(sourcePath, destinationPath);
        const stagingPath = transaction.stagingPath;
        await pruneExportPackage(stagingPath, selection);
        await configureOfflineExportHtml(stagingPath);

        // Everything below touches the DESTINATION copy only.
        await relativizeExportArtifacts(stagingPath);
        let gitCounts = { analyzedRevisions: 0, partialGitSources: 0 };
        if (isXrSceneFolder(stagingPath)) {
            gitCounts = await completeXrExport(context, session, stagingPath, plan, capturedViewState);
        }

        await hideLocalPaths(stagingPath, session);
        await publishExportPackage(transaction);
        reportExportPublished(destinationPath, gitCounts.analyzedRevisions, gitCounts.partialGitSources);
    } catch (error) {
        await abortExportPackage(transaction);
        if (error instanceof ExportCancelledError) {
            void vscode.window.showInformationMessage(
                'Analysis export cancelled. No partial folder was published.',
            );
        } else {
            void vscode.window.showErrorMessage(
                `Failed to export analysis folder: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }
}

/**
 * XR scene staging: fresh runtimes, the shared Git timeline pass (one pass
 * serves both historical comparison and project evolution offline), then
 * the manifest, README and package validation.
 */
async function completeXrExport(
    context: vscode.ExtensionContext,
    session: UnifiedAnalysisSession,
    stagingPath: string,
    plan: ExportPlan,
    capturedViewState: ReturnType<typeof analysisRefreshCoordinator.getViewState>,
): Promise<{ analyzedRevisions: number; partialGitSources: number }> {
    const { selection, capabilities, gitExportRequest } = plan;
    await refreshRuntimeCopies(stagingPath, context.extensionPath);

    // gitExportRequest is set exactly when selection.gitTimeline is (askExportPlan).
    const gitOutcome = gitExportRequest
        ? await exportGitTimeline(context, session, stagingPath, gitExportRequest)
        : undefined;

    const manifest = await buildExportManifest(stagingPath, {
        target: {
            name: session.targetName || path.basename(session.targetPath || '') || 'analysis',
            type: session.targetType || 'directory',
            analysisMode: session.analysisMode || 'XR',
        },
        serverCapabilities: capabilities,
        viewState: {
            mode: String(capturedViewState.mode || 'single'),
            controllerView: capturedViewState.controllerView,
        },
        gitData: gitOutcome?.gitData,
        gitDataFailureReason: gitOutcome?.failureReason,
        gitDataSelected: selection.gitTimeline,
        selectedModes: selection,
    });
    await writeExportReadme(stagingPath, manifest);
    await validateExportPackage(stagingPath, manifest);
    return {
        analyzedRevisions: gitOutcome?.gitData?.analyzedRevisionCount || 0,
        partialGitSources: gitOutcome?.gitData?.skippedRevisions?.length || 0,
    };
}

/**
 * Git timeline pre-analysis: one shared pass serves both historical
 * comparison and project evolution offline. A cancelled pass, or one
 * without usable revisions, aborts the whole export.
 */
async function exportGitTimeline(
    context: vscode.ExtensionContext,
    session: UnifiedAnalysisSession,
    stagingPath: string,
    gitExportRequest: GitRevisionExportRequest,
): Promise<GitExportOutcome> {
    const gitOutcome = await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: 'Code-XR: analyzing the complete Git timeline for the export…',
            cancellable: true,
        },
        (progress, token) => exportGitRevisionData(
            context,
            session,
            stagingPath,
            gitExportRequest,
            { progress, token },
        ),
    );
    if (gitOutcome.cancelled) {
        throw new ExportCancelledError();
    }
    if (!gitOutcome.gitData) {
        throw new Error(
            gitOutcome.failureReason
            || 'The Git timeline did not produce enough usable revisions.',
        );
    }
    return gitOutcome;
}

function reportExportPublished(destinationPath: string, analyzedRevisions: number, partialGitSources: number): void {
    const revisionsNote = analyzedRevisions
        ? ` ${analyzedRevisions} git revisions travel with it.`
        : '';
    const partialNote = partialGitSources
        ? ` ${partialGitSources} revision source(s) were discarded because they had no usable data; details are listed in the manifest.`
        : '';
    const completionMessage = `Analysis folder exported to ${destinationPath}.${revisionsNote}${partialNote} `
        + 'Serve it with any static HTTP server (e.g. "npx serve") to open it outside VS Code.';
    if (partialGitSources) {
        void vscode.window.showWarningMessage(completionMessage);
    } else {
        void vscode.window.showInformationMessage(completionMessage);
    }
}

function hasDependencyDataset(sourcePath: string): boolean {
    const dependenciesDir = path.join(sourcePath, 'dependencies');
    if (!fs.existsSync(dependenciesDir)) {
        return false;
    }
    return fs.readdirSync(dependenciesDir)
        .some((name) => /^dependency-graph-\d+\.json$/.test(name));
}

/**
 * Run the same dependency analysis the in-scene "dependency graph" mode
 * would trigger, and wait for it, so the export ships a usable dataset.
 * Returns a reason string when the dataset could not be produced. A
 * selected mode is a package invariant, so the transaction then aborts.
 */
async function pregenerateDependencyDataset(
    sessionId: string,
    sourcePath: string,
): Promise<string | undefined> {
    try {
        await waitOrCancel(DEPENDENCIES_TITLE, () => analysisRefreshCoordinator.forceRefreshModeAndWait(
            sessionId,
            'dependency-graph',
            REFRESH_TIMEOUT_MS,
        ));
        if (!hasDependencyDataset(sourcePath)) {
            return 'The dependency analysis completed without producing an exportable dataset.';
        }
        return undefined;
    } catch (error) {
        if (error instanceof ExportCancelledError) {
            throw error;
        }
        return `The dependency analysis failed during export: ${error instanceof Error ? error.message : String(error)}`;
    }
}
