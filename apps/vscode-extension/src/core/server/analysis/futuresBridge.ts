import {
    CollaborationApplicationMessageContext,
    CollaborationMessage,
} from '../collaboration/collaborationRoomServer';
import type { FuturesSceneService } from '../../futures/futuresSceneService';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('FUTURES_BRIDGE');

export const FUTURES_LOCAL_ONLY_MESSAGE = 'Only the person on the machine that holds the repository can adopt or discard a future.';

const FUTURE_ID = /^[A-D]$/;

/**
 * Alternative futures feature bridge (#1006). The service publishes the
 * shared `futures` entity, so every peer sees the same cities. Any peer may
 * ask for the state (opening the mode does) or pick which stored session is
 * shown: both only read. Adopting merges a branch into the person's checkout
 * and discarding deletes worktrees, so only this machine may send them
 * (`messageContext.local`), whatever its room role.
 *
 * Protocol (client -> server): `futures-state-request` {}, `futures-select`
 * {sessionId: string | null}, `futures-adopt` {futureId}, `futures-discard`
 * {}. Replies to the requester: `futures-state` {entity}, `futures-adopted`
 * {futureId, sessionId, commit, into}, `futures-discarded` {sessionId},
 * `futures-error` {message}.
 */
export class FuturesBridge {
    constructor(
        private readonly getService: () => FuturesSceneService | null,
        private readonly getReason: () => string,
    ) {}

    public async handleMessage(messageContext: CollaborationApplicationMessageContext, message: CollaborationMessage): Promise<boolean> {
        if (!['futures-state-request', 'futures-select', 'futures-adopt', 'futures-discard'].includes(message.type)) {
            return false;
        }
        const service = this.getService();
        if (!service) {
            messageContext.send({ type: 'futures-error', payload: { message: this.getReason() } });
            return true;
        }
        try {
            await this.dispatch(messageContext, message, service);
        } catch (error) {
            const text = error instanceof Error ? error.message : String(error);
            logger.debug(() => `[CodeXR][Futures] ${message.type} failed: ${text}`);
            messageContext.send({ type: 'futures-error', payload: { message: text } });
        }
        return true;
    }

    private async dispatch(messageContext: CollaborationApplicationMessageContext, message: CollaborationMessage, service: FuturesSceneService): Promise<void> {
        if (message.type === 'futures-state-request') {
            messageContext.send({ type: 'futures-state', payload: { entity: await service.start() } });
            return;
        }
        if (message.type === 'futures-select') {
            const sessionId = typeof message.payload?.sessionId === 'string' ? message.payload.sessionId : null;
            messageContext.send({ type: 'futures-state', payload: { entity: await service.selectSession(sessionId) } });
            return;
        }
        if (!messageContext.local) {
            messageContext.send({ type: 'futures-error', payload: { message: FUTURES_LOCAL_ONLY_MESSAGE } });
            return;
        }
        if (message.type === 'futures-adopt') {
            await this.adopt(messageContext, message, service);
            return;
        }
        const sessionId = service.getEntity().sessionId;
        await service.discard();
        messageContext.send({ type: 'futures-discarded', payload: { sessionId } });
    }

    private async adopt(messageContext: CollaborationApplicationMessageContext, message: CollaborationMessage, service: FuturesSceneService): Promise<void> {
        const futureId = String(message.payload?.futureId ?? '');
        if (!FUTURE_ID.test(futureId)) {
            messageContext.send({ type: 'futures-error', payload: { message: `"${futureId}" is not a future (A to D).` } });
            return;
        }
        const sessionId = service.getEntity().sessionId;
        const result = await service.adopt(futureId);
        messageContext.send({ type: 'futures-adopted', payload: { futureId, sessionId, commit: result.commit, into: result.into } });
    }
}
