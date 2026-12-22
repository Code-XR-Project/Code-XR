import { Resolver } from 'dns/promises';
import * as https from 'https';

/**
 * Whether a new Quick Tunnel link can be opened yet (#1174). cloudflared prints
 * the address before the name exists in DNS, which takes from seconds to more
 * than a minute. Whoever looks it up too early is told that it does not exist,
 * and their system, router or provider repeats that for a while (a minute in the
 * resolvers measured; a browser or a router may keep it longer). So until then
 * only the zone's own name servers are asked, never the resolver of this computer.
 */

/**
 * - `ok`: it opens from this computer.
 * - `unlisted`: the name did not appear in DNS in time.
 * - `no-dns`: the name exists, but this computer's DNS does not find it.
 * - `unreachable`: the name is found, but nothing answers there.
 */
export type LinkReach = 'ok' | 'unlisted' | 'no-dns' | 'unreachable';

export interface LinkProbes {
    /** Whether the zone's name servers have `host`; null when they cannot be asked. */
    listed(host: string): Promise<boolean | null>;
    /** Opens `url` as a browser here would. */
    open(url: string): Promise<'ok' | 'no-dns' | 'unreachable'>;
    sleep(ms: number): Promise<void>;
    now(): number;
}

const LISTED_TIMEOUT_MS = 75_000;
const POLL_MS = 2000;
/** Name servers have many sites: the others get it a moment later. */
const SETTLE_MS = 3000;
/** Where the name servers cannot be asked (a network that keeps DNS to itself), a wait stands in for the answer. */
const BLIND_WAIT_MS = 25_000;
const OPEN_TRIES = 4;

/** `alive`: whether the tunnel is still up; the wait ends when it is not. */
export async function checkPublicLink(publicUrl: string, alive: () => boolean, probes: LinkProbes = realProbes): Promise<LinkReach> {
    const { hostname } = new URL(publicUrl);
    const deadline = probes.now() + LISTED_TIMEOUT_MS;
    for (;;) {
        const listed = await probes.listed(hostname);
        if (listed !== false) {
            await probes.sleep(listed ? SETTLE_MS : BLIND_WAIT_MS);
            break;
        }
        if (probes.now() >= deadline || !alive()) {
            return 'unlisted';
        }
        await probes.sleep(POLL_MS);
    }
    let reach: LinkReach = 'unreachable';
    for (let tries = OPEN_TRIES; tries > 0 && alive(); tries--) {
        reach = await probes.open(new URL('/join', publicUrl).toString());
        // A name that was not found stays so for a while: asking again only prolongs it.
        if (reach !== 'unreachable') {
            return reach;
        }
        await probes.sleep(POLL_MS);
    }
    return reach;
}

/** What to tell the person about a link that did not open from here; null when it did. */
export function linkAdvice(reach: LinkReach): string | null {
    switch (reach) {
        case 'ok':
            return null;
        case 'unlisted':
            return 'Cloudflare has not published this address yet, so do not send it: opened too early, it fails for a while. Code-XR keeps checking and tells you when it works.';
        case 'no-dns':
            return 'The DNS of this computer does not find this address yet. It may already work on other networks, such as a phone on mobile data. Code-XR keeps checking and tells you when it works here.';
        case 'unreachable':
            return 'The address exists, but it does not answer from this computer. A firewall, a VPN or the internet provider may be blocking it (in Spain some block Cloudflare during football matches). Try a phone on mobile data; the tunnel itself needs port 7844 open to the internet. Code-XR keeps checking and tells you when it works here.';
    }
}

const DNS_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ENODATA']);

/** The answer of one name server: true, false (it does not know the name), or null (no answer). */
async function ask(server: string, host: string): Promise<boolean | null> {
    const resolver = new Resolver({ timeout: 2000, tries: 1 });
    resolver.setServers([server]);
    try {
        return (await resolver.resolve4(host)).length > 0;
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return code === 'ENOTFOUND' || code === 'ENODATA' ? false : null;
    }
}

/** The addresses of the zone's name servers. Names that exist, so asking this computer's DNS for them is safe. */
async function nameServersOf(host: string): Promise<string[]> {
    const resolver = new Resolver({ timeout: 2000, tries: 2 });
    try {
        const names = await resolver.resolveNs(host.split('.').slice(-2).join('.'));
        const found = await Promise.allSettled(names.map((name) => resolver.resolve4(name)));
        return found.flatMap((result) => (result.status === 'fulfilled' ? result.value.slice(0, 1) : []));
    } catch {
        return [];
    }
}

const realProbes: LinkProbes = {
    async listed(host) {
        const servers = await nameServersOf(host);
        const answers = (await Promise.all(servers.map((server) => ask(server, host)))).filter((answer) => answer !== null);
        return answers.length ? answers.every(Boolean) : null;
    },
    open(url) {
        return new Promise((resolve) => {
            const request = https.get(url, { agent: false, timeout: 6000 }, (response) => {
                response.resume();
                // 5xx is Cloudflare without the tunnel behind it yet.
                resolve((response.statusCode ?? 500) < 500 ? 'ok' : 'unreachable');
            });
            request.once('timeout', () => request.destroy(new Error('timeout')));
            request.once('error', (error: NodeJS.ErrnoException) => resolve(DNS_CODES.has(error.code ?? '') ? 'no-dns' : 'unreachable'));
        });
    },
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    now: () => Date.now(),
};
