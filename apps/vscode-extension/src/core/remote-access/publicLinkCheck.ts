import { Resolver } from 'dns/promises';
import * as https from 'https';

/**
 * Whether a Quick Tunnel link can be opened, and for how long it can (#1174,
 * #1179). cloudflared prints the address in about 5 s, but Cloudflare opens it
 * when it wants: from seconds to more than two minutes later. Whoever looks the
 * name up before it exists is told so, and their system, router or provider
 * repeats that for a while. So until it exists only the zone's own name servers
 * are asked, never the resolver of this computer.
 */

/**
 * - `ok`: it opens from this computer.
 * - `publishing`: Cloudflare does not serve it (yet, or any more).
 * - `no-dns`: the name exists, but this computer's DNS does not find it.
 * - `unreachable`: the name is found, but nothing answers there.
 */
export type LinkReach = 'ok' | 'publishing' | 'no-dns' | 'unreachable';

export interface LinkProbes {
    /** Whether the zone's name servers have `host`; null when they cannot be asked. */
    listed(host: string): Promise<boolean | null>;
    /** Opens `url` as a browser here would. */
    open(url: string): Promise<LinkReach>;
    sleep(ms: number): Promise<void>;
    now(): number;
}

/** What changed for the person who shares: `advice` is null once the link opens. */
export interface LinkNews {
    readonly advice: string | null;
    /** Seconds since the watch began. */
    readonly after: number;
    /** It had opened before. */
    readonly lost: boolean;
}

const POLL_MS = 2000;
/** Between two checks of a link that opens, and of one that takes unusually long. */
const STEADY_MS = 60_000;
const SLOW_POLL_MS = 10_000;
const SLOW_AFTER_MS = 10 * 60_000;
/** Where the name servers cannot be asked (a network that keeps DNS to itself), a wait stands in for the answer. */
const BLIND_WAIT_MS = 25_000;
/** One bad answer is not a fall, nor a firewall. */
const SURE_AFTER = 3;

/** One look at the link, `age` ms after it was given. */
async function reachOf(publicUrl: string, age: number, probes: LinkProbes): Promise<LinkReach> {
    const listed = await probes.listed(new URL(publicUrl).hostname);
    if (listed === false || (listed === null && age < BLIND_WAIT_MS)) {
        return 'publishing';
    }
    return probes.open(new URL('/join', publicUrl).toString());
}

/** Once a link is lost, why hardly matters: only that it opens again. */
function isNews(reach: LinkReach, told: LinkReach, opened: boolean): boolean {
    return reach !== told && (reach === 'ok' || told === 'ok' || !opened);
}

/** Between two checks of a link that does not open. */
function pollAfter(opened: boolean, age: number): number {
    return opened || age > SLOW_AFTER_MS ? SLOW_POLL_MS : POLL_MS;
}

/** Follows the link while the tunnel lives, and tells each change: why it does not open, that it opens, that it stopped. */
export async function watchPublicLink(publicUrl: string, alive: () => boolean, tell: (news: LinkNews) => void, probes: LinkProbes = realProbes): Promise<void> {
    const started = probes.now();
    let told: LinkReach = 'publishing';
    let opened = false;
    let seen: LinkReach = 'publishing';
    let times = 0;
    while (alive()) {
        const age = probes.now() - started;
        const reach = await reachOf(publicUrl, age, probes);
        if (!alive()) {
            return;
        }
        times = reach === seen ? times + 1 : 1;
        seen = reach;
        const lost = opened && reach !== 'ok';
        if (isNews(reach, told, opened) && (reach === 'ok' || times >= SURE_AFTER)) {
            told = reach;
            tell({ advice: lost ? LOST_ADVICE : linkAdvice(reach), after: Math.round((probes.now() - started) / 1000), lost });
        }
        opened ||= reach === 'ok';
        await probes.sleep(reach === 'ok' ? STEADY_MS : pollAfter(opened, age));
    }
}

const LOST_ADVICE = 'The link stopped working: this computer slept or lost its connection, or Cloudflare closed it. It may come back by itself, and Code-XR tells you if it does. If it does not, stop sharing and share again for a new link.';

/** What to tell the person about a link that does not open from here; null when it does. */
export function linkAdvice(reach: LinkReach): string | null {
    switch (reach) {
        case 'ok':
            return null;
        case 'publishing':
            return 'Cloudflare is still opening this link, which can take a few minutes. Do not open or send it yet: opened too early, it fails for a while. Code-XR tells you when it works.';
        case 'no-dns':
            return 'The DNS of this computer does not find this address yet. It may already work on other networks, such as a phone on mobile data. Code-XR tells you when it works here.';
        case 'unreachable':
            return 'The address exists, but it does not answer from this computer. A firewall, a VPN or the internet provider may be blocking it (in Spain some block Cloudflare during football matches). Try a phone on mobile data; the tunnel itself needs port 7844 open to the internet. Code-XR tells you when it works here.';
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
                // 5xx is Cloudflare without the tunnel behind it: 530 on a new link.
                resolve((response.statusCode ?? 500) < 500 ? 'ok' : 'publishing');
            });
            request.once('timeout', () => request.destroy(new Error('timeout')));
            request.once('error', (error: NodeJS.ErrnoException) => resolve(DNS_CODES.has(error.code ?? '') ? 'no-dns' : 'unreachable'));
        });
    },
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); }),
    now: () => Date.now(),
};
