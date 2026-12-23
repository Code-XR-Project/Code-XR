import * as os from 'node:os';

/**
 * The address a headset on the same network opens (#1148, `/code-xr share`).
 * Computers list more addresses than the one that works: WSL, Hyper-V,
 * Docker and VPN adapters come first on many Windows machines.
 */

export interface LanAddress {
    readonly name: string;
    readonly address: string;
}

const VIRTUAL = /vethernet|wsl|hyper-v|docker|^br-|^veth|virbr|vmware|vmnet|virtualbox|vboxnet|tailscale|zerotier|wireguard|^wg\d|^utun|^tun|^tap|vpn|loopback|bluetooth/i;

/** The IPv4 addresses of this computer's networks, the likeliest one first; link-local ones never. */
export function lanAddresses(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): LanAddress[] {
    const found: LanAddress[] = [];
    for (const [name, entries] of Object.entries(interfaces)) {
        for (const entry of entries ?? []) {
            if (entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.')) {
                found.push({ name, address: entry.address });
            }
        }
    }
    const rank = ({ name }: LanAddress): number => (VIRTUAL.test(name) ? 1 : 0);
    return found.sort((a, b) => rank(a) - rank(b));
}
