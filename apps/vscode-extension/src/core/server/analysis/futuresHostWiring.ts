/**
 * Alternative futures on an analysis server (#1006): one FuturesSceneService
 * per XR session of a folder, its datasets under the static root, its
 * entity published to the room on every change. A file analysis has no city
 * to compare, so it gets the reason instead.
 *
 * Kept out of AnalysisFeatureHost so the host only holds one slot for the mode.
 */
import { FuturesSceneService, type FuturesEntity } from '../../futures/futuresSceneService';
import { analysisRefreshCoordinator } from '../../analysis/refresh/analysisRefreshCoordinator';

export interface FuturesSlot {
    readonly service: FuturesSceneService | null;
    readonly reason: string;
}

export const FUTURES_NOT_ATTACHED: FuturesSlot = Object.freeze({
    service: null,
    reason: 'Alternative futures are not available for this server.',
});

export const FUTURES_FILE_REASON = 'Alternative futures need a folder or project analysis.';

export interface FuturesWiringInput {
    /** False when the server's capabilities leave the mode out. */
    readonly enabled: boolean;
    readonly target: { readonly targetType: string; readonly targetPath: string } | null | undefined;
    readonly sessionId: string;
    readonly staticRoot: string;
    /** Upserts the entity into the room (no-op without one). */
    readonly publish: (entity: FuturesEntity) => void;
    readonly disposables: Array<() => void>;
}

export function wireFutures(input: FuturesWiringInput): FuturesSlot {
    if (!input.enabled || !input.target) {
        return FUTURES_NOT_ATTACHED;
    }
    if (input.target.targetType === 'file') {
        return { service: null, reason: FUTURES_FILE_REASON };
    }
    const service = new FuturesSceneService({ root: input.target.targetPath, staticRoot: input.staticRoot });
    input.disposables.push(
        service.onEntity((entity) => {
            analysisRefreshCoordinator.setSnapshotAvailable(input.sessionId, 'futures', typeof entity.datasetUrl === 'string');
            input.publish(entity);
        }),
        // A save changes the base city: refresh the classic analysis, then
        // rebuild the cities over it (the futures themselves live in their
        // worktrees and are watched through the session file).
        analysisRefreshCoordinator.registerHandler(input.sessionId, 'futures', async () => {
            await analysisRefreshCoordinator.refreshMode(input.sessionId, 'single');
            await service.refresh();
        }),
        () => service.dispose(),
    );
    return { service, reason: '' };
}

/** The `futures` entry of the server's availability snapshot. */
export function futuresAvailability(slot: FuturesSlot): { enabled: boolean; reason: string | null } {
    return slot.service ? { enabled: true, reason: null } : { enabled: false, reason: slot.reason };
}

export function releaseFutures(slot: FuturesSlot): FuturesSlot {
    slot.service?.dispose();
    return FUTURES_NOT_ATTACHED;
}
