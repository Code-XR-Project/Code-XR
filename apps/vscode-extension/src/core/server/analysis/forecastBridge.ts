import {
    CollaborationApplicationMessageContext,
    CollaborationMessage,
} from '../collaboration/collaborationRoomServer';
import type { ForecastService } from '../../forecast/forecastService';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('FORECAST_BRIDGE');

export const FORECAST_LOCAL_ONLY_MESSAGE = 'Only the person hosting this room can recompute the forecast.';

/**
 * Code Forecast feature bridge (#618). The service publishes the shared
 * `forecast` entity, so every peer sees the same forecast. Any peer may ask
 * for the first one (opening the mode does), since computing it only reads the
 * project's history; a forced recompute runs git again, so only this machine
 * may ask for it, like Agent Flow's source choice.
 *
 * Protocol (client -> server): `forecast-run` {force?: boolean} computes the
 * forecast (a ready one is kept unless `force`), `forecast-state-request` {}
 * asks for the entity. Replies: `forecast-state` {entity},
 * `forecast-error` {message} to the requester.
 */
export class ForecastBridge {
    constructor(
        private readonly getService: () => ForecastService | null,
        private readonly getReason: () => string,
    ) {}

    public async handleMessage(messageContext: CollaborationApplicationMessageContext, message: CollaborationMessage): Promise<boolean> {
        if (message.type !== 'forecast-run' && message.type !== 'forecast-state-request') {
            return false;
        }
        const service = this.getService();
        if (!service) {
            messageContext.send({ type: 'forecast-error', payload: { message: this.getReason() } });
            return true;
        }
        if (message.type === 'forecast-state-request') {
            messageContext.send({ type: 'forecast-state', payload: { entity: service.getEntity() } });
            return true;
        }
        await this.run(messageContext, service, message.payload?.force === true);
        return true;
    }

    /** A ready forecast is kept unless forced; only this machine may force one. */
    private async run(messageContext: CollaborationApplicationMessageContext, service: ForecastService, force: boolean): Promise<void> {
        if (force && !messageContext.local) {
            messageContext.send({ type: 'forecast-error', payload: { message: FORECAST_LOCAL_ONLY_MESSAGE } });
            return;
        }
        const current = service.getEntity();
        if (current.status === 'ready' && !force) {
            messageContext.send({ type: 'forecast-state', payload: { entity: current } });
            return;
        }
        const entity = await service.run();
        if (entity.status === 'error') {
            logger.debug(() => `[CodeXR][Forecast] run failed: ${entity.message ?? ''}`);
            messageContext.send({ type: 'forecast-error', payload: { message: entity.message ?? 'The forecast could not be computed.' } });
        }
    }
}
