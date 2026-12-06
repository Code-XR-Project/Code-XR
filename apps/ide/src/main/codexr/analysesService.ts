import { BrowserWindow } from '../host/desktop.ts';
import { listActiveAnalyses } from '@codexr/core/analysis/session/activeAnalyses';
import { UnifiedSessionRegistry } from '@codexr/core/analysis/session/sessionRegistry';
import type { HostDisposable } from '@codexr/core/host/codeXRHost';
import { getActiveServerRegistry } from '@codexr/core/server/registry/activeServerRegistry';
import { CODEXR_IPC_EVENTS, type AnalysisAction, type AnalysisInfo } from '../../shared/codexr.ts';
import type { AnalysisService } from '../analysis/analysisService.ts';

/** Changes closer together than this reach the renderer as one list. */
const DEBOUNCE_MS = 150;

/**
 * #399 (CI7): the Active analyses section. The list is the core's
 * (`listActiveAnalyses`), pushed to every window when a session or a server
 * changes; closing goes through the core's `closeActiveAnalysis` by way of
 * the AnalysisService, which stops the server the IDE's way.
 */
export class AnalysesService {
    private readonly analysis: AnalysisService;
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(analysis: AnalysisService, subscriptions: HostDisposable[]) {
        this.analysis = analysis;
        subscriptions.push(UnifiedSessionRegistry.getInstance(null).onSessionChanged(() => this.schedule()));
        // A session's server registers after it, and a stopped one leaves it closed.
        subscriptions.push(getActiveServerRegistry().onRegistryChange(() => this.schedule()));
        subscriptions.push({
            dispose: () => {
                if (this.timer) {
                    clearTimeout(this.timer);
                }
            },
        });
    }

    list(): AnalysisInfo[] {
        return listActiveAnalyses();
    }

    async run(sessionId: string, action: AnalysisAction, openExternal: (url: string) => Promise<void>): Promise<void> {
        const analysis = this.list().find((candidate) => candidate.id === sessionId);
        if (!analysis) {
            throw new Error('This analysis is no longer running.');
        }
        if (action === 'open-browser') {
            if (!analysis.serverId) {
                throw new Error('This analysis has no server yet.');
            }
            await this.analysis.openServerInBrowser(analysis.serverId, openExternal);
            return;
        }
        if (!await this.analysis.closeAnalysis(sessionId)) {
            throw new Error(`${analysis.name} did not close cleanly.`);
        }
        this.schedule();
    }

    private schedule(): void {
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => {
            this.timer = null;
            const analyses = this.list();
            for (const win of BrowserWindow.getAllWindows()) {
                if (!win.webContents.isDestroyed()) {
                    win.webContents.send(CODEXR_IPC_EVENTS.codexrAnalysesChanged, analyses);
                }
            }
        }, DEBOUNCE_MS);
    }
}
