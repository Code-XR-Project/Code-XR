import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { GitRepositoryService } from '../history/gitRepositoryService';
import { GitExportOutcome, runGitRevisionExport } from './gitRevisionExportCore';
import {
    calculateGitExportWorkerPlan,
    GitRevisionExportRequest,
} from './gitExportOptions';
import { GitTimelineBlobAnalyzer } from './gitTimelineBlobAnalyzer';
import { withRepositorySizes } from '../history/workingCopySizes';
import { isRecord } from '../common/jsonRecord';
import { GIT_EXPORT_STORAGE_FOLDER } from '../analysis/launch/storageFolders';
import { pythonWorkFolder } from '../analysis/launch/workFolders';
import { VenvManager } from '../python-env/venvManager';
import { resolveBackendScriptPath } from '../host/backendScriptPath';
import { hostPathsFromContext, privateStorageRoot, type CoreContext } from '../host/hostPaths';
import type { HostCancellation, HostProgress } from '../host/codeXRHost';

/**
 * VS Code-side wrapper for the export-time Git analysis. It resolves the
 * private Python environment, chooses the requested adaptive worker count,
 * wires the content-addressed blob analyzer, and reads the destination copy's
 * data.json as the working-copy payload.
 */

interface ExportableSession {
    id: string;
    targetPath: string;
    targetType?: string;
    analysisMode?: string;
    isDeep?: boolean;
}

export interface GitExportPreflight {
    commitCount: number;
}

/**
 * Inspect the repository without materializing or analyzing revisions. The
 * command uses this before asking for a destination so a potentially long
 * export is always an informed user decision.
 */
export async function inspectGitRevisionExport(
    context: CoreContext,
    session: ExportableSession,
): Promise<GitExportPreflight> {
    const storageRoot = privateStorageRoot(hostPathsFromContext(context));
    const sessionRoot = path.join(storageRoot, GIT_EXPORT_STORAGE_FOLDER, session.id);
    const inspectionRoot = path.join(sessionRoot, `preflight-${randomUUID()}`);
    const gitService = new GitRepositoryService(session.targetPath, inspectionRoot);
    try {
        // countTimelineCommits resolves (and validates) the repository root itself.
        const commitCount = await gitService.countTimelineCommits();
        return { commitCount };
    } finally {
        await gitService.dispose();
        await removeIfEmpty(sessionRoot);
    }
}

/** The session's export folder goes with its last temporary folder; one still in use by another export stays. */
async function removeIfEmpty(folder: string): Promise<void> {
    await fs.promises.rmdir(folder).catch(() => undefined);
}

export async function exportGitRevisionData(
    context: CoreContext,
    session: ExportableSession,
    destinationPath: string,
    request: GitRevisionExportRequest,
    ui: { progress: HostProgress; token: HostCancellation },
): Promise<GitExportOutcome> {
    const storageRoot = privateStorageRoot(hostPathsFromContext(context));
    const sessionRoot = path.join(storageRoot, GIT_EXPORT_STORAGE_FOLDER, session.id);
    // Its own folder: two exports of one analysis can run at once.
    const snapshotRoot = pythonWorkFolder(sessionRoot, [`snapshots-${randomUUID()}`]);
    const gitService = new GitRepositoryService(session.targetPath, snapshotRoot);
    const pythonExecutable = new VenvManager(context).getPythonExecutablePath();
    if (!pythonExecutable) {
        await gitService.dispose();
        return {
            cancelled: false,
            failureReason: 'The Code-XR Python environment is unavailable.',
        };
    }
    const workerFile = path.join('export', 'git_export_analysis_worker.py');
    // The shipped dist copy, or in ExtensionMode.Development only the monorepo
    // sources at <repo>/backend/src (see backendScriptPath.ts).
    const workerScriptPath = resolveBackendScriptPath(hostPathsFromContext(context), workerFile);
    const workerPlan = calculateGitExportWorkerPlan(request.performanceProfile);

    const readWorkingCopyPayload = async (): Promise<unknown> => {
        try {
            const raw: unknown = JSON.parse(await fs.promises.readFile(path.join(destinationPath, 'data.json'), 'utf8'));
            return Array.isArray(raw)
                ? await withRepositorySizes(gitService, raw.filter(isRecord), session.targetPath, session.targetType || 'directory')
                : raw;
        } catch {
            return undefined;
        }
    };

    const outcome = await runGitRevisionExport(
        {
            gitService,
            prepareRevisionStore: async (sources) => {
                const references = await gitService.listReferences();
                const analyzer = new GitTimelineBlobAnalyzer({
                    repositoryRoot: references.repositoryRoot,
                    targetRelativePath: references.targetRelativePath,
                    originalTargetPath: session.targetPath,
                    targetType: session.targetType === 'file' ? 'file' : 'directory',
                    recursive: session.isDeep === true,
                    pythonExecutable,
                    workerScriptPath,
                    workerCount: workerPlan.workerCount,
                    temporaryRoot: path.join(snapshotRoot, 'blob-pipeline'),
                    token: ui.token,
                    progress: ui.progress,
                });
                return analyzer.prepare(sources);
            },
            readWorkingCopyPayload,
        },
        {
            targetPath: session.targetPath,
            targetType: session.targetType || 'directory',
            destinationPath,
            request,
            token: ui.token,
            progress: ui.progress,
        },
    );
    await removeIfEmpty(sessionRoot);
    return outcome;
}
