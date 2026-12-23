import * as path from 'path';
import { listActiveAnalyses, type ActiveAnalysisSummary } from '../../analysis/session/activeAnalyses';
import { UnifiedSessionRegistry } from '../../analysis/session/sessionRegistry';
import { SessionWatcherManager } from '../../analysis/watchers/sessionWatcherManager';
import { analysisRefreshCoordinator } from '../../analysis/refresh/analysisRefreshCoordinator';
import { sceneViewerCount } from './sceneReveal';

/**
 * What a person asks of the scene that is open (#1148 `/code-xr`, #1221 the
 * extension's commands): measured again now, in place, and shown in a page.
 */

/** A running XR analysis of a folder. */
export interface OpenScene {
    readonly sessionId: string;
    readonly serverId: string;
    readonly url: string;
    /** The analysed folder. */
    readonly target: string;
    /** Where its data files are. */
    readonly analysisDir: string;
}

const holds = (folder: string, file: string): boolean => {
    const relative = path.relative(folder, file);
    return !relative.startsWith('..') && !path.isAbsolute(relative);
};

/** The newest running scene of a folder, or of the one that holds `file`; null without one. */
export function openSceneOf(file?: string, analyses: readonly ActiveAnalysisSummary[] = listActiveAnalyses()): OpenScene | null {
    const found = analyses.find((analysis) => analysis.analysisMode === 'XR' && analysis.targetType === 'directory'
        && analysis.serverId !== null && (file === undefined || holds(analysis.targetPath, file)));
    const analysisDir = found && UnifiedSessionRegistry.getInstance(null).getSession(found.id)?.outputPath;
    return found?.serverId && found.url && analysisDir
        ? { sessionId: found.id, serverId: found.serverId, url: found.url, target: found.targetPath, analysisDir }
        : null;
}

/** Measures an analysis again without waiting for its watcher; `force`: also when no file seems changed. */
export async function measureAgain(sessionId: string, options: { readonly force: boolean; readonly timeoutMs?: number }): Promise<void> {
    await SessionWatcherManager.reconcileSession(sessionId);
    if (options.force) {
        await analysisRefreshCoordinator.forceRefreshModeAndWait(sessionId, 'single', options.timeoutMs ?? 300_000);
    } else {
        await analysisRefreshCoordinator.refreshMode(sessionId, 'single');
    }
}

/** `/code-xr refresh`: the open scene measured again, same address, its pages updating in place. */
export async function refreshInPlace(sessionId: string, timeoutMs?: number): Promise<void> {
    await measureAgain(sessionId, { force: true, timeoutMs });
    // Agent Flow's city is laid out from the same measurements.
    await analysisRefreshCoordinator.forceRefreshMode(sessionId, 'agent-flow').catch(() => undefined);
}

/** A page opened by a command joins the scene's room some seconds later: what it has to see is sent again then. */
export const PAGE_JOIN_RETRIES_MS = [3000, 7000] as const;

/**
 * Sends something to the pages of a scene, opening one with `open` when none
 * shows it. `send` null: it waits in the scene's state, a page that opens now
 * finds it.
 */
export async function showInPages(serverId: string, open: () => Promise<boolean>, send: (() => unknown) | null): Promise<{ opened: boolean; viewers: number }> {
    const viewers = sceneViewerCount([serverId]);
    const opened = viewers === 0 && await open();
    send?.();
    for (const delay of opened && send ? PAGE_JOIN_RETRIES_MS : []) {
        setTimeout(send as () => unknown, delay).unref();
    }
    return { opened, viewers };
}
