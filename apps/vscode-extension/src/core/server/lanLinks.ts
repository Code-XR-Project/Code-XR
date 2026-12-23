import { getLogger } from '../../platform/logging/sink';
import { lanAddresses, type LanAddress } from './lanAddress';
import { createNetworkKey, type NetworkCertificate, type NetworkOpening } from './networkListener';
import { getActiveServerRegistry } from './registry/activeServerRegistry';
import { setServerBindHost } from './serverBindHost';

/**
 * The local network of each running server (#1220): its scene is served on
 * this computer, and to the network only through a link that ends in a key
 * (networkListener.ts). Who tries the address without it finds a page that
 * says nothing about the project. Closing it ends the visits, and the next
 * link is another one.
 */

const logger = getLogger('SERVER');

/** What to give to a headset, a phone or another computer of this network. */
export interface LanLink {
    readonly url: string;
    readonly key: string;
    /** What it is served with, and why the person's own certificate is not used. */
    readonly certificate: NetworkOpening['certificate'];
    readonly problem?: string;
    /** The same link by the names the person's certificate is for, when it is not for the address. */
    readonly named: readonly string[];
    /** The same scene at this computer's other networks. */
    readonly others: readonly (LanAddress & { readonly url: string })[];
}

export const NO_NETWORK = 'This computer is not on any network, so no other device can reach the scene.';

let atLaunch: (() => boolean) | null = null;

/** For a host whose servers the network reaches: from now on, only with their link. `openAtLaunch` says whether a server opens to it by itself. */
export function serveNetworkByLink(openAtLaunch: () => boolean): void {
    setServerBindHost('127.0.0.1');
    atLaunch = openAtLaunch;
}

export interface LanOptions {
    readonly addresses?: readonly LanAddress[];
    /** A host that gives the same link from one scene to the next keeps the key itself; without it, the server's own or a new one. */
    readonly key?: string;
    /** Without it the server uses the one of its settings. */
    readonly certificate?: NetworkCertificate;
}

/** Opens a server to the network, or brings its link up to date: the computer may have changed network since. */
export async function openToLan(serverId: string, { addresses = lanAddresses(), key: given, certificate: asked }: LanOptions = {}): Promise<LanLink> {
    const registry = getActiveServerRegistry();
    const server = registry.getServer(serverId);
    if (!server?.serverInstance?.openToNetwork) {
        throw new Error('This server cannot be opened to the network.');
    }
    if (!addresses.length) {
        throw new Error(NO_NETWORK);
    }
    const key = given ?? server.lan?.key ?? createNetworkKey();
    const { port, certificate, problem, names } = await server.serverInstance.openToNetwork(key, addresses.map(({ address }) => address), asked);
    const at = (host: string): string => `${certificate === 'none' ? 'http' : 'https'}://${host}:${port}/${key}`;
    const [url, ...others] = addresses.map((entry) => ({ ...entry, url: at(entry.address) }));
    const link: LanLink = { url: url!.url, key, certificate, named: names.map(at), others, ...(problem ? { problem } : {}) };
    registry.updateLanLink(serverId, link);
    return link;
}

/** The link of a server as it is now; null when it is closed to the network, or this computer is on none. */
export async function currentLanLink(serverId: string): Promise<LanLink | null> {
    return getActiveServerRegistry().getServer(serverId)?.lan ? openToLan(serverId).catch(() => null) : null;
}

/** Ends the visits from the network; the link given is worth nothing any more. */
export function closeToLan(serverId: string): void {
    const registry = getActiveServerRegistry();
    registry.getServer(serverId)?.serverInstance?.closeToNetwork?.();
    registry.updateLanLink(serverId, null);
}

/** A server that has just started; without a network it only serves this computer. */
export async function openToLanAtLaunch(serverId: string): Promise<void> {
    if (atLaunch?.()) {
        await openToLan(serverId).catch((error) => logger.warn('The server is not open to the network:', error));
    }
}

/** The setting changed: the servers that run follow it. */
export async function openAllToLan(open: boolean): Promise<void> {
    for (const { id } of getActiveServerRegistry().getAllServers()) {
        if (open) {
            await openToLan(id).catch((error) => logger.warn('The server is not open to the network:', error));
        } else {
            closeToLan(id);
        }
    }
}
