import type { HostDisposable } from '../../host/codeXRHost';
import { getLogger } from '../../../platform/logging/sink';
import type { ActiveServer } from './activeServerModel';
import { getActiveServerRegistry } from './activeServerRegistry';

const logger = getLogger('ACTIVE_SERVERS');

/** Subscribes to one server's room; a room that cannot be followed is left out, and the others go on. */
function follow({ id, serverInstance }: ActiveServer, onChange: () => void): (() => void) | undefined {
    try {
        return serverInstance?.onConnectedParticipantsChanged?.(onChange);
    } catch (error) {
        logger.warn(`Could not follow who is in the room of ${id}:`, error);
        return undefined;
    }
}

/**
 * Calls `onChange` when people come into, change in or leave the room of any
 * running server: one subscription per server, made when it joins the
 * registry and let go when it leaves.
 */
export function followRooms(onChange: () => void): HostDisposable {
    const registry = getActiveServerRegistry();
    const following = new Map<string, () => void>();

    const reconcile = (): void => {
        for (const [id, unfollow] of following) {
            if (!registry.getServer(id)) {
                unfollow();
                following.delete(id);
            }
        }
        for (const server of registry.getAllServers()) {
            const unfollow = following.has(server.id) ? undefined : follow(server, onChange);
            if (unfollow) {
                following.set(server.id, unfollow);
            }
        }
    };

    const registrySubscription = registry.onRegistryChange(reconcile);
    reconcile();
    return {
        dispose: () => {
            registrySubscription.dispose();
            following.forEach((unfollow) => unfollow());
            following.clear();
        },
    };
}
