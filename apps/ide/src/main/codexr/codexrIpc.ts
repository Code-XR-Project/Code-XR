import { shell, type IpcMainInvokeEvent } from '../host/desktop.ts';
import { CODEXR_IPC_CHANNELS, parseAnalysisAction, parseParticipantRef, parseSceneMode, parseServerAction, parseSettingsPatch } from '../../shared/codexr.ts';
import type { AnalysisService } from '../analysis/analysisService.ts';
import type { AnalysesService } from './analysesService.ts';
import type { ServersService } from './serversService.ts';
import type { SettingsService } from './settingsService.ts';

type Handle = (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => void;

/**
 * #397: the Code-XR view's channels. Every payload is checked here
 * (shared/codexr.ts) before it reaches a service, and the services look the
 * ids up again in the core's registry.
 */
export function registerCodeXrHandlers(handle: Handle, services: {
    readonly servers: ServersService;
    readonly codexrSettings: SettingsService;
    readonly analysis: AnalysisService;
    readonly analyses: AnalysesService;
}): void {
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
    // #400: settings, checked field by field (parseSettingsPatch, then the core's own rules).
    handle(CODEXR_IPC_CHANNELS.codexrSettings, () => services.codexrSettings.snapshot());
    handle(CODEXR_IPC_CHANNELS.codexrUpdateSettings, (_event, patch) => services.codexrSettings.update(parseSettingsPatch(patch)));
    handle(CODEXR_IPC_CHANNELS.codexrResetSettings, () => services.codexrSettings.reset());
    // #399: the calling window's own scene; the renderer never names its server.
    handle(CODEXR_IPC_CHANNELS.codexrSceneModes, (event) => services.analysis.sceneModes(event.sender));
    handle(CODEXR_IPC_CHANNELS.codexrSwitchSceneMode, (event, mode) => services.analysis.switchSceneMode(event.sender, parseSceneMode(mode)));
    handle(CODEXR_IPC_CHANNELS.codexrAnalyses, () => services.analyses.list());
    handle(CODEXR_IPC_CHANNELS.codexrAnalysisAction, async (_event, sessionId, action) => {
        const request = parseAnalysisAction(sessionId, action);
        await services.analyses.run(request.sessionId, request.action, (url) => shell.openExternal(url));
    });
}
