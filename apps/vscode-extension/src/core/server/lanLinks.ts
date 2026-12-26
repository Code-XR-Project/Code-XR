import { getLogger } from '../../platform/logging/sink';
import { KeyedSerialQueue } from '../common/serialTasks';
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

/** One at a time for each server: two at once would open two addresses, and only the last could be closed. */
const openings = new KeyedSerialQueue<string>();
/** How many times each server was closed to the network: one that was still opening then does not stay open. */
const closings = new Map<string, number>();

/** Opens a server to the network, or brings its link up to date: the computer may have changed network since. */
export function openToLan(serverId: string, options: LanOptions = {}): Promise<LanLink> {
    const before = closings.get(serverId);
    return openings.run(serverId, () => openNow(serverId, options, () => closings.get(serverId) !== before));
}

async function openNow(serverId: string, { addresses = lanAddresses(), key: given, certificate: asked }: LanOptions, closed: () => boolean): Promise<LanLink> {
    const registry = getActiveServerRegistry();
    const server = registry.getServer(serverId);
    if (!server?.serverInstance?.openToNetwork) {
        throw new Error('This server cannot be opened to the network.');
    }
    if (!addresses.length) {
        throw new Error(NO_NETWORK);
    }
    const key = given ?? server.lan?.key ?? createNetworkKey();
    const opening = await server.serverInstance.openToNetwork(key, addresses.map(({ address }) => address), asked);
    if (closed()) {
        server.serverInstance.closeToNetwork?.();
        throw new Error('The network was closed while the scene was being opened to it.');
    }
    const link = linkOf(opening, key, addresses);
    registry.updateLanLink(serverId, link);
    return link;
}

function linkOf({ port, certificate, problem, names }: NetworkOpening, key: string, addresses: readonly LanAddress[]): LanLink {
    const at = (host: string): string => `${certificate === 'none' ? 'http' : 'https'}://${host}:${port}/${key}`;
    const [url, ...others] = addresses.map((entry) => ({ ...entry, url: at(entry.address) }));
    return { url: url!.url, key, certificate, named: names.map(at), others, ...(problem ? { problem } : {}) };
}

/** The link of a server as it is now; null when it is closed to the network, or this computer is on none. */
export async function currentLanLink(serverId: string): Promise<LanLink | null> {
    return getActiveServerRegistry().getServer(serverId)?.lan ? openToLan(serverId).catch(() => null) : null;
}

/** Ends the visits from the network; the link given is worth nothing any more. */
export function closeToLan(serverId: string): void {
    closings.set(serverId, (closings.get(serverId) ?? 0) + 1);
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

/** How many times the setting changed: only the last one goes on (#1360). */
let changes = 0;

/** The setting changed: the servers that run follow it. */
export async function openAllToLan(open: boolean): Promise<void> {
    const change = changes += 1;
    for (const { id } of getActiveServerRegistry().getAllServers()) {
        if (change !== changes) {
            return;
        }
        if (open) {
            await openToLan(id).catch((error) => logger.warn('The server is not open to the network:', error));
        } else {
            closeToLan(id);
        }
    }
}
