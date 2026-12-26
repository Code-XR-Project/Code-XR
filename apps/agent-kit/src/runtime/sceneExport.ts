import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AgentActionError } from '@codexr/core/agent-context/agentActions';
import { analysisRefreshCoordinator } from '@codexr/core/analysis/refresh/analysisRefreshCoordinator';
import type { UnifiedAnalysisSession } from '@codexr/core/analysis/session/analysisSession';
import { buildExportManifest, configureOfflineExportHtml, refreshRuntimeCopies, relativizeExportArtifacts, writeExportReadme } from '@codexr/core/export/exportManifest';
import type { ExportSelection } from '@codexr/core/export/exportModeSelection';
import { abortExportPackage, beginExportPackageTransaction, pruneExportPackage, publishExportPackage, validateExportPackage, type ExportPackageTransaction } from '@codexr/core/export/exportPackageTransaction';
import { hideLocalPaths } from '@codexr/core/common/localPaths';
import { resolveAnalysisServerCapabilities } from '@codexr/core/server/analysisServerCapabilities';

/**
 * The scene as a folder that opens without Code-XR (#1148, `/code-xr export`
 * and `codexr export`, K7 #1108): the package the extension's "Export
 * Analysis Folder" writes, with the city and the dependency graph. The Git
 * timeline is left to the extension, which asks how far back to go: it
 * analyses one revision after another.
 */

const SELECTION: ExportSelection = {
    cancelled: false, normal: true, dependencyGraph: true, historicalComparison: false, projectEvolution: false, gitTimeline: false,
};

const DEPENDENCIES_TIMEOUT_MS = 600_000;

function hasDependencyDataset(sourcePath: string): boolean {
    try {
        return fs.readdirSync(path.join(sourcePath, 'dependencies')).some((name) => /^dependency-graph-\d+\.json$/.test(name));
    } catch {
        return false;
    }
}

/** `~/codexr-exports/<project>-<date>-<time>`: outside the repository, so it never ends up in a commit. */
export function defaultExportFolder(target: string, now: Date = new Date(), home: string = os.homedir()): string {
    const two = (value: number): string => String(value).padStart(2, '0');
    const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
    return path.join(home, 'codexr-exports', `${path.basename(target) || 'project'}-${stamp}`);
}

/** Writes the package to `destination`, which must not exist; nothing partial is left behind. */
export async function exportSession(session: UnifiedAnalysisSession, destination: string, installRoot: string): Promise<string> {
    const source = [session.savedFilesPath, session.outputPath].find((folder) => folder && fs.existsSync(folder));
    if (!source) {
        throw new AgentActionError('The analysis has no files to export yet. Try again in a moment.');
    }
    if (fs.existsSync(destination)) {
        throw new AgentActionError(`${destination} already exists. Name a new folder.`);
    }
    if (!hasDependencyDataset(source)) {
        await analysisRefreshCoordinator.forceRefreshModeAndWait(session.id, 'dependency-graph', DEPENDENCIES_TIMEOUT_MS);
    } else {
        // The graph follows each save on its own, and may still be reading the last one.
        await analysisRefreshCoordinator.refreshMode(session.id, 'dependency-graph', DEPENDENCIES_TIMEOUT_MS);
    }
    await fs.promises.mkdir(path.dirname(destination), { recursive: true });
    let transaction: ExportPackageTransaction | undefined;
    try {
        transaction = await beginExportPackageTransaction(source, destination);
        const staging = transaction.stagingPath;
        await pruneExportPackage(staging, SELECTION);
        await configureOfflineExportHtml(staging);
        await relativizeExportArtifacts(staging);
        await refreshRuntimeCopies(staging, installRoot);
        const manifest = await buildExportManifest(staging, {
            target: {
                name: session.targetName || path.basename(session.targetPath || '') || 'analysis',
                type: session.targetType || 'directory',
                analysisMode: session.analysisMode || 'XR',
            },
            serverCapabilities: resolveAnalysisServerCapabilities(session.analysisMode),
            // It opens on the city: Agent Flow, where /code-xr leaves the scene, is not in an export.
            viewState: { mode: 'single' },
            gitDataSelected: false,
            selectedModes: SELECTION,
        });
        await writeExportReadme(staging, manifest);
        await validateExportPackage(staging, manifest);
        await hideLocalPaths(staging, session);
        await publishExportPackage(transaction);
    } catch (error) {
        await abortExportPackage(transaction);
        throw error;
    }
    return destination;
}
