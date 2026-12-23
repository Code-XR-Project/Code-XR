import { AgentActionError } from '@codexr/core/agent-context/agentActions';
import type { CloudflaredDownload } from '@codexr/core/remote-access/cloudflaredBinaryManager';
import { RemoteAccessManager } from '@codexr/core/remote-access/remoteAccessManager';
import type { PairingFailureEvent, PairingRequestCreatedEvent } from '@codexr/core/remote-access/remoteSessionAuthority';
import { getActiveServerRegistry } from '@codexr/core/server/registry/activeServerRegistry';
import type { ActiveServerRuntime } from '@codexr/core/server/registry/activeServerModel';

/**
 * `/code-xr share internet` (#1166): the running scene for people on other networks,
 * through the core's temporary Cloudflare tunnel. The tunnel, the invitation,
 * the codes and what a guest may see are the core's
 * (docs/remote-access/CLOUDFLARE_REMOTE_ACCESS.md); this keeps what the
 * person needs to run it from a chat: who waits with which code, who is
 * inside, and what happened since they were last told.
 *
 * Nothing here ever reaches Claude: a code lets somebody in.
 */

export interface WaitingGuest {
    readonly name: string;
    /** Null once they failed it too often: they have to ask to enter again. */
    readonly code: string | null;
}

export interface ShareStatus {
    readonly url: string;
    /** Why the link does not open (yet, or any more), or null while it opens from this computer (publicLinkCheck.ts). */
    readonly advice: string | null;
    /** Guests see the words of this chat in Agent Flow. */
    readonly chat: boolean;
    readonly guests: readonly string[];
    readonly waiting: readonly WaitingGuest[];
}

/** What the plugin's hooks show while the scene is shared (plugin/hooks/share.js). */
export interface ShareNews {
    /** The scene is still shared: ask again. */
    readonly active: boolean;
    /** Another caller took over: stop asking. */
    readonly superseded?: boolean;
    readonly notices: readonly string[];
    /** One line for the status bar. */
    readonly status: string;
    /** Who waits with a code that works, for the row above the prompt (plugin/hooks/links.js). */
    readonly waiting: readonly { readonly name: string; readonly code: string }[];
}

interface Waiting {
    name: string;
    code: string | null;
    expiresAt: number;
    failures: number;
}

interface Share {
    readonly serverId: string;
    readonly server: ActiveServerRuntime;
    readonly url: string;
    advice: string | null;
    readonly waiting: Map<string, Waiting>;
    readonly release: (() => void)[];
    chat: boolean;
    /** Names of the people inside, by their id. */
    inside: Map<string, string>;
}

/** New codes a guest gets on their own after typing a wrong one. */
const MAX_NEW_CODES = 3;
const MAX_NOTICES = 20;

/** A guest writes their own name: shown on one line, without what a terminal would obey. */
export function plainName(name: string): string {
    return name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069]/g, '').trim().slice(0, 40) || 'Somebody';
}

export class SceneShare {
    private share: Share | null = null;
    private notices: string[] = [];
    private listener: ((why: 'news' | 'superseded') => void) | null = null;

    public missingDownload(): Promise<CloudflaredDownload | null> {
        return this.manager().missingDownload();
    }

    private manager(): RemoteAccessManager {
        const manager = RemoteAccessManager.getInstance();
        if (!manager) {
            throw new AgentActionError('Sharing is not ready yet. Try again in a moment.');
        }
        return manager;
    }

    /** Call only after the person agreed, the download included when one is missing. */
    public async start(serverId: string): Promise<ShareStatus> {
        const server = getActiveServerRegistry().getServer(serverId)?.serverInstance;
        const authority = server?.getRemoteSessionAuthority?.();
        if (!server?.setRemoteChatVisible || !authority) {
            throw new AgentActionError('This scene cannot be shared. Run /code-xr stop and /code-xr again.');
        }
        // Before anybody can come in.
        server.setRemoteChatVisible(false);
        const state = await this.manager().startSharing(serverId, { onDemand: true });
        if (state.status !== 'shared' || !state.invitationUrl) {
            throw new AgentActionError(`The scene was not shared: ${state.error?.split('\n', 1)[0] ?? 'it was stopped while it started, or cloudflared is missing'}. /code-xr share internet on tries again.`);
        }
        const share: Share = { serverId, server, url: state.invitationUrl, advice: state.linkAdvice ?? null, waiting: new Map(), release: [], chat: false, inside: new Map() };
        const changes = getActiveServerRegistry().onRegistryChange((event) => {
            if (event.serverId !== serverId) {
                return;
            }
            const now = getActiveServerRegistry().getServer(serverId)?.remoteAccess;
            if (now?.status !== 'shared') {
                this.ended(share);
            } else if (share.advice !== (now.linkAdvice ?? null)) {
                share.advice = now.linkAdvice ?? null;
                const notice = share.advice ?? 'The link is active: you can open it and send it now. /code-xr share shows it again.';
                server.notifyLocalViews?.(notice);
                this.tell(notice);
            }
        });
        share.release.push(
            authority.onPairingRequest((event) => this.asked(share, event)),
            authority.onPairingFailed((event) => this.failed(share, event)),
            server.onConnectedParticipantsChanged?.(() => this.moved(share)) ?? (() => undefined),
            () => changes.dispose(),
        );
        this.share = share;
        this.notices = [];
        return this.status() as ShareStatus;
    }

    /** Lets the guests read the chat's words in Agent Flow, until the share ends. */
    public showChat(): void {
        if (this.share) {
            this.share.server.setRemoteChatVisible?.(true);
            this.share.chat = true;
        }
    }

    public status(): ShareStatus | null {
        const share = this.share;
        if (!share) {
            return null;
        }
        this.forgetExpired(share);
        return {
            url: share.url,
            advice: share.advice,
            chat: share.chat,
            guests: [...share.inside.values()],
            waiting: [...share.waiting.values()].map(({ name, code }) => ({ name, code })),
        };
    }

    /** Puts out the guest `typed` names (every one of that very name); the names inside when it names none, or several. */
    public remove(typed: string): { readonly removed: readonly string[] } | { readonly candidates: readonly string[] } {
        const wanted = typed.trim().toLowerCase();
        const guests = [...this.share?.inside ?? []];
        const exact = guests.filter(([, name]) => name.toLowerCase() === wanted);
        const near = guests.filter(([, name]) => wanted && name.toLowerCase().includes(wanted));
        const found = exact.length ? exact : near.length === 1 ? near : [];
        const removed = found.filter(([id]) => this.share?.server.removeParticipant?.(id).removed).map(([, name]) => name);
        return removed.length ? { removed } : { candidates: guests.map(([, name]) => name) };
    }

    /** Closes the tunnel and its link for good; false when nothing was shared. `notice` when the person did not ask for it. */
    public async stop(notice: string | null = null): Promise<boolean> {
        const share = this.share;
        if (!share) {
            return false;
        }
        if (notice) {
            this.notices.push(notice);
        }
        this.close(share);
        await this.manager().stopSharing(share.serverId, false);
        return true;
    }

    /** What happened since the last call; waits up to `waitMs` for something to. One caller at a time: the newest. */
    public async news(waitMs: number): Promise<ShareNews> {
        this.listener?.('superseded');
        if (this.share && !this.notices.length && waitMs > 0) {
            const why = await new Promise<'news' | 'superseded' | 'time'>((resolve) => {
                const timer = setTimeout(() => done('time'), waitMs);
                const done = (reason: 'news' | 'superseded' | 'time'): void => {
                    clearTimeout(timer);
                    if (this.listener === done) {
                        this.listener = null;
                    }
                    resolve(reason);
                };
                this.listener = done;
            });
            if (why === 'superseded') {
                return { active: false, superseded: true, notices: [], status: '', waiting: [] };
            }
        }
        const notices = this.notices;
        this.notices = [];
        return { active: this.share !== null, notices, status: this.statusLine(), waiting: this.withCode() };
    }

    /** Who waits with a code to give them, the last one who asked at the end. */
    private withCode(): { readonly name: string; readonly code: string }[] {
        return (this.status()?.waiting ?? []).flatMap(({ name, code }) => (code ? [{ name, code }] : []));
    }

    private statusLine(): string {
        const status = this.status();
        if (!status) {
            return '';
        }
        const waiting = this.withCode().map((guest) => `${guest.name} wants to enter: ${guest.code}`);
        if (!waiting.length && status.advice) {
            return 'Code-XR: share link not open yet, checking';
        }
        return waiting.length ? `Code-XR: ${waiting.join(', ')}` : `Code-XR: share link active, ${status.guests.length} inside`;
    }

    private tell(notice: string | null): void {
        if (notice) {
            this.notices = [...this.notices, notice].slice(-MAX_NOTICES);
        }
        this.listener?.('news');
    }

    private asked(share: Share, event: PairingRequestCreatedEvent): void {
        const before = share.waiting.get(event.requestId);
        const name = plainName(event.displayName);
        share.waiting.set(event.requestId, { name, code: event.code, expiresAt: event.expiresAt, failures: before?.failures ?? 0 });
        const notice = before
            ? `${name} typed a wrong code. New code: ${event.code}`
            : `${name} wants to enter the scene. Give them this code if you know them: ${event.code}`;
        share.server.notifyLocalViews?.(notice, event.code);
        this.tell(notice);
    }

    private failed(share: Share, event: PairingFailureEvent): void {
        const waiting = share.waiting.get(event.requestId);
        if (!waiting) {
            return;
        }
        waiting.failures++;
        if (event.reason === 'invalid-code' && waiting.failures <= MAX_NEW_CODES) {
            // Not from inside the answer to the wrong code: the request is still being settled.
            setImmediate(() => {
                try {
                    share.server.getRemoteSessionAuthority?.().regeneratePairingCode(event.requestId);
                } catch {
                    share.waiting.delete(event.requestId);
                }
            });
            return;
        }
        waiting.code = null;
        this.tell(`${waiting.name} failed too many codes. To enter they have to open the link again.`);
    }

    /** Somebody came in or left. */
    private moved(share: Share): void {
        const before = share.inside;
        const guests = (share.server.getConnectedParticipants?.() ?? []).filter((person) => person.connectionScope === 'remote');
        share.inside = new Map(guests.map((guest) => [guest.peerId, plainName(guest.displayName)]));
        this.forgetExpired(share);
        const names = (from: Map<string, string>, without: Map<string, string>): string[] => [...from].filter(([id]) => !without.has(id)).map(([, name]) => name);
        const came = names(share.inside, before);
        const left = names(before, share.inside);
        if (came.length || left.length) {
            this.tell([...came.map((name) => `${name} is in the scene.`), ...left.map((name) => `${name} left the scene.`)].join(' '));
        }
    }

    /** Requests that were answered or ran out are not waiting any more. */
    private forgetExpired(share: Share): void {
        const pending = new Set(share.server.getRemoteSessionAuthority?.().listPendingPairingRequests().map((request) => request.requestId));
        for (const [id, waiting] of share.waiting) {
            if (!pending.has(id) || waiting.expiresAt <= Date.now()) {
                share.waiting.delete(id);
            }
        }
    }

    /** The tunnel fell, or the scene closed. */
    private ended(share: Share): void {
        if (this.share !== share) {
            return;
        }
        const reason = getActiveServerRegistry().getServer(share.serverId)?.remoteAccess?.error;
        this.close(share);
        this.tell(`The scene is not shared any more${reason ? `: ${reason.split('\n', 1)[0]}` : '.'} /code-xr share internet on makes a new link.`);
    }

    private close(share: Share): void {
        this.share = null;
        share.release.forEach((release) => release());
        // Whoever waits for news learns that there is nothing to wait for.
        this.listener?.('news');
    }
}
