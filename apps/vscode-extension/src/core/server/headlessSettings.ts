import type { CoreContext } from '../host/hostPaths';
import { ServerSettingsManager } from './serverSettingsManager';

/**
 * The server settings of a host without VS Code (the Code-XR IDE, `/code-xr`),
 * whatever its file says. `lateralPanel` serves a scene over plain HTTP, with
 * no certificate to accept, and with `autoOpen` the launch notifier hears of
 * each one that is up. Nothing is shared on the internet by itself: older
 * versions of the IDE could leave that on.
 */
export async function prepareHeadlessSettings(context: CoreContext): Promise<void> {
    const manager = ServerSettingsManager.getInstance(context);
    await manager.ensureInitialized();
    const { launch, remoteAccess } = manager.getServerSettings();
    if (launch.openMode !== 'lateralPanel' || !launch.autoOpen || remoteAccess.enabled) {
        await manager.updateServerSettings({
            launch: { ...launch, openMode: 'lateralPanel', autoOpen: true },
            remoteAccess: { ...remoteAccess, enabled: false },
        });
    }
}
