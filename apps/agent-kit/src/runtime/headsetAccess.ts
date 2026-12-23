import { AgentActionError } from '@codexr/core/agent-context/agentActions';
import { NO_NETWORK, closeToLan, openToLan, type LanLink } from '@codexr/core/server/lanLinks';
import { lanAddresses } from '@codexr/core/server/lanAddress';
import { createNetworkKey, type NetworkCertificate } from '@codexr/core/server/networkListener';
import { getActiveServerRegistry } from '@codexr/core/server/registry/activeServerRegistry';
import type { KitSettings } from '../settings/kitSettings';

/**
 * The scene on the local network (`/code-xr`, `/code-xr share`; #1148, #1151,
 * #1181), for who has its link. WebXR needs a secure page and 127.0.0.1 is
 * only one on this computer, so the network gets its own HTTPS address, with
 * a certificate made here; the pages open now keep theirs, in the same scene.
 */
export class HeadsetAccess {
    /** The path of the link: the same for this chat's next scene, new after the network or the scene was closed. */
    private key: string | null = null;
    /** What the network was opened with: another one is seen by opening it again. */
    private certificate = '';

    /** Opens it, or brings its link up to date when it is open already. */
    public async open(serverId: string, settings: KitSettings): Promise<LanLink> {
        // Asked each time: the computer may be on another network since.
        const addresses = lanAddresses();
        if (addresses.length === 0) {
            throw new AgentActionError(NO_NETWORK, { expected: true });
        }
        const key = this.key ??= createNetworkKey();
        const server = getActiveServerRegistry().getServer(serverId);
        if (!server?.serverInstance?.openToNetwork) {
            throw new AgentActionError('This scene cannot be opened to the network. Run /code-xr stop and /code-xr again.');
        }
        const certificate = networkCertificate(settings);
        if (server.lan && this.certificate !== JSON.stringify(certificate)) {
            closeToLan(serverId);
        }
        const link = await openToLan(serverId, { addresses, key, certificate });
        // Files that could not be used may be right the next time.
        this.certificate = link.problem ? '' : JSON.stringify(certificate);
        return link;
    }

    /** `/code-xr share off` (#1181): this computer keeps the scene, if there is one, and the link that was given is worth nothing. */
    public close(serverId: string | undefined): void {
        this.key = null;
        if (serverId && getActiveServerRegistry().getServer(serverId)?.lan) {
            closeToLan(serverId);
        }
    }
}

function networkCertificate(settings: KitSettings): NetworkCertificate {
    switch (settings['certificate']) {
        case 'own':
            return { kind: 'own', certPath: String(settings['certificateFile']), keyPath: String(settings['certificateKey']) };
        case 'none':
            return { kind: 'none' };
        default:
            return { kind: 'generated' };
    }
}
