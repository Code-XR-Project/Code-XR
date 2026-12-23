import type { UnifiedAnalysisSession } from '../session/analysisSession';
import { liveChannelHub } from '../../server/live/liveChannelHub';
import { getLogger } from '../../../platform/logging/sink';
import { analysisUpdateEvents } from './analysisUpdateEvents';

const logger = getLogger('PUBLISH_ANALYSIS_DATA');

/**
 * A session has a new data.json: tells the host, and its open pages unless
 * `notifyClients` is false (the refresh coordinator tells an XR scene itself).
 */
export function publishAnalysisData(session: UnifiedAnalysisSession, options: { notifyClients?: boolean }): void {
    analysisUpdateEvents.emit({
        sessionId: session.id,
        targetPath: session.targetPath,
        updatedAt: new Date().toISOString(),
    });
    if (options.notifyClients === false) {
        return;
    }
    // Live channels are keyed by session id, so two sessions on one target
    // (two modes, or XR and XR-deep) each refresh only their own page
    // (LAUNCHER-3).
    try {
        if (session.analysisMode === 'XR') {
            liveChannelHub.publishDataRefresh(session.id);
        } else {
            liveChannelHub.publishAnalysisUpdated(session.id);
        }
    } catch (error) {
        logger.error('Live channel notification failed:', error);
    }
}
