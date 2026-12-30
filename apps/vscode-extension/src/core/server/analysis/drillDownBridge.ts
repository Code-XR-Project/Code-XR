import {
    CollaborationApplicationMessageContext,
    CollaborationMessage,
} from '../collaboration/collaborationRoomServer';
import type { DrillDownService } from '../../drilldown/drillDownService';
import { DRILL_DOWN_MESSAGES } from '../../drilldown/drillDownModels';
import type { DrillTargetKind, HistoryDrillMode } from '../../drilldown/drillDownModels';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('DRILL_DOWN_BRIDGE');

/**
 * Drill-down feature bridge (#335): the room messages that open a file or
 * folder of the analysis on the table, move through the history and go
 * home. The service publishes the shared `drill-down` entity, so every peer
 * (and a late joiner) follows the same view, like any analysis mode; any peer
 * may drive it, as with the mode selector, since it only reads the project.
 *
 * Protocol (client -> server): `drilldown-open` {path, kind},
 * `drilldown-goto` {relativePath, kind}, `drilldown-back` {},
 * `drilldown-forward` {}, `drilldown-home` {}, `drilldown-state-request` {}
 * (a scene that joined before any jump asks for the entity).
 * Reply on failure: `drilldown-error` {message} to the requester.
 */
export class DrillDownBridge {
    /**
     * `getHistoryDrill` is the drill-down of the movie or the comparison while
     * one of them is on the table (null when it has none), undefined otherwise:
     * the same buttons move whatever the room is looking at.
     */
    constructor(
        private readonly getService: () => DrillDownService | null,
        private readonly getHistoryDrill: () => DrillNavigator | null | undefined = () => undefined,
    ) {}

    public async handleMessage(messageContext: CollaborationApplicationMessageContext, message: CollaborationMessage): Promise<boolean> {
        const isStateRequest = message.type === DRILL_DOWN_MESSAGES.state;
        const handler = HANDLERS.get(message.type);
        if (!handler && !isStateRequest) {
            return false;
        }
        const history = isStateRequest ? undefined : this.getHistoryDrill();
        const service = history === undefined ? this.getService() : history;
        if (!service) {
            sendError(messageContext, 'Drill-down is not available for this analysis.');
            return true;
        }
        try {
            if (handler) {
                await handler(service, message);
            } else {
                this.getService()?.publishCurrent();
            }
        } catch (error) {
            logger.debug(() => `[CodeXR][DrillDown] ${message.type} refused: ${error instanceof Error ? error.message : String(error)}`);
            sendError(messageContext, error instanceof Error ? error.message : String(error));
        }
        return true;
    }
}

function sendError(messageContext: CollaborationApplicationMessageContext, message: string): void {
    messageContext.send({ type: DRILL_DOWN_MESSAGES.error, payload: { message } });
}

function kindOf(message: CollaborationMessage): DrillTargetKind {
    return message.payload?.kind === 'file' ? 'file' : 'directory';
}

/** What the buttons of the bar and the cards ask for, in any analysis. */
export type DrillNavigator = {
    [Move in 'open' | 'goto' | 'back' | 'forward' | 'goHome']: (...args: Parameters<DrillDownService[Move]>) => Promise<unknown>;
};

type Handler = (service: DrillNavigator, message: CollaborationMessage) => Promise<unknown>;

// A Map, not an object literal: a message type like `toString` must not find a handler.
const HANDLERS: ReadonlyMap<string, Handler> = new Map<string, Handler>([
    [DRILL_DOWN_MESSAGES.open, (service, message) => service.open(String(message.payload?.path ?? ''), kindOf(message))],
    [DRILL_DOWN_MESSAGES.goto, (service, message) => service.goto(String(message.payload?.relativePath ?? ''), kindOf(message))],
    [DRILL_DOWN_MESSAGES.back, (service) => service.back()],
    [DRILL_DOWN_MESSAGES.forward, (service) => service.forward()],
    [DRILL_DOWN_MESSAGES.home, (service) => service.goHome()],
]);

/** The drill-down of the analysis on the table, when it is one of these two; undefined otherwise. */
export function historyDrillOf(slot: Readonly<Record<HistoryDrillMode, DrillNavigator | null>> | undefined, mode: string | undefined): DrillNavigator | null | undefined {
    return mode === 'project-evolution' || mode === 'historical-compare' ? slot?.[mode] ?? null : undefined;
}
