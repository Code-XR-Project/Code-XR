import { shell, type IpcMainInvokeEvent } from 'electron';
import { CODEXR_IPC_CHANNELS, parseParticipantRef, parseServerAction } from '../../shared/codexr.ts';
import type { ServersService } from './serversService.ts';

type Handle = (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => void;

/**
 * #397: the Code-XR view's channels. Every payload is checked here
 * (shared/codexr.ts) before it reaches a service, and the services look the
 * ids up again in the core's registry.
 */
export function registerCodeXrHandlers(handle: Handle, services: { readonly servers: ServersService }): void {
    handle(CODEXR_IPC_CHANNELS.codexrServers, () => services.servers.snapshot());
    handle(CODEXR_IPC_CHANNELS.codexrServerAction, async (_event, serverId, action) => {
        const request = parseServerAction(serverId, action);
        await services.servers.run(request.serverId, request.action, (url) => shell.openExternal(url));
    });
    handle(CODEXR_IPC_CHANNELS.codexrRemoveParticipant, (_event, serverId, peerId) => {
        const ref = parseParticipantRef(serverId, peerId);
        return services.servers.removeParticipant(ref.serverId, ref.peerId);
    });
    handle(CODEXR_IPC_CHANNELS.codexrStopAllServers, () => services.servers.stopAll());
}
