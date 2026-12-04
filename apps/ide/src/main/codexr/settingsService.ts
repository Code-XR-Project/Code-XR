import { BrowserWindow } from '../host/desktop.ts';
import { DEFAULT_COLLABORATION_PROFILE } from '@codexr/core/collaboration/collaborationProfile';
import { CollaborationProfileManager } from '@codexr/core/collaboration/collaborationProfileManager';
import { ServerSettingsManager } from '@codexr/core/server/serverSettingsManager';
import { CODEXR_IPC_EVENTS, type CodeXrSettings, type CodeXrSettingsPatch } from '../../shared/codexr.ts';
import type { AnalysisService } from '../analysis/analysisService.ts';
import { AVATARS, nextProfile } from './settingsRules.ts';

/**
 * #400 (CI8): the Code-XR view's Settings section. The display name and
 * avatar are the core's collaboration profile (CollaborationProfileManager,
 * the same file and rules as the extension) and the default port is the
 * core's server settings (ServerSettingsManager). Every value is checked
 * here: the renderer's `parseSettingsPatch` only vouches for types.
 *
 * Cross-network connections are the IDE's sharing switch (AnalysisService):
 * the IDE never turns the core's own switch on for longer than one share.
 */

export class SettingsService {
    private readonly analysis: AnalysisService;
    /** Runs when the settings changed (the Servers section shows whether sharing is allowed). */
    private readonly changed: () => void;

    constructor(analysis: AnalysisService, changed: () => void) {
        this.analysis = analysis;
        this.changed = changed;
    }

    async snapshot(): Promise<CodeXrSettings> {
        const server = ServerSettingsManager.getInstance();
        await server.ensureInitialized();
        const profile = profiles().getConfiguration().profile;
        return {
            displayName: profile.identityMode === 'custom' ? profile.customName : '',
            avatarId: profile.avatarId,
            avatars: AVATARS,
            defaultPort: server.getServerSettings().defaultPort,
            crossNetwork: this.analysis.sharingAllowed(),
        };
    }

    async update(patch: CodeXrSettingsPatch): Promise<CodeXrSettings> {
        if (patch.displayName !== undefined || patch.avatarId !== undefined) {
            const manager = profiles();
            const profile = nextProfile(manager.getConfiguration().profile, patch);
            await manager.updateProfile(profile);
        }
        if (patch.defaultPort !== undefined) {
            const server = ServerSettingsManager.getInstance();
            await server.ensureInitialized();
            await server.updateServerSettings({ defaultPort: patch.defaultPort });
        }
        if (patch.crossNetwork !== undefined) {
            await this.analysis.setSharingAllowed(patch.crossNetwork);
        }
        return this.publish();
    }

    async reset(): Promise<CodeXrSettings> {
        await this.analysis.resetServerSettings();
        await profiles().updateProfile({ ...DEFAULT_COLLABORATION_PROFILE });
        await this.analysis.setSharingAllowed(true);
        return this.publish();
    }

    /** Every window's Settings section shows the new values. */
    private async publish(): Promise<CodeXrSettings> {
        const settings = await this.snapshot();
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.webContents.isDestroyed()) {
                win.webContents.send(CODEXR_IPC_EVENTS.codexrSettingsChanged, settings);
            }
        }
        this.changed();
        return settings;
    }
}

function profiles(): CollaborationProfileManager {
    const manager = CollaborationProfileManager.getInstance();
    if (!manager) {
        throw new Error('Collaboration profiles are not available.');
    }
    return manager;
}
