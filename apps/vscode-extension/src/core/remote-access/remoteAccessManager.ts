import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { HostDisposable } from '../host/codeXRHost';
import { CollaborationProfileManager } from '../collaboration/collaborationProfileManager';
import { ActiveServer } from '../server/registry/activeServerModel';
import { getActiveServerRegistry } from '../server/registry/activeServerRegistry';
import { ServerControl } from '../server/serverControl';
import { ServerSettingsManager } from '../server/serverSettingsManager';
import { DEFAULT_REMOTE_ACCESS_STATE, RemoteAccessState, tunnelOriginUrl } from './remoteAccessModel';
import {
    PairingFailureEvent,
    PairingRequestCreatedEvent,
    RemoteSessionAuthority,
} from './remoteSessionAuthority';
import { CloudflaredBinaryManager, type CloudflaredDownload } from './cloudflaredBinaryManager';
import { NoTunnelAddressError, quickTunnelAddress } from './quickTunnelAddress';
import { invitationTokenOf, isWholeInvitationToken } from './invitationLink';
import { linkAdvice, watchPublicLink, type LinkNews } from './publicLinkCheck';
import { getLogger } from '../../platform/logging/sink';
import { getHost } from '../host/hostRegistry';
import type { CoreContext } from '../host/hostPaths';

const logger = getLogger('REMOTE_ACCESS');

interface ShareRecord {
    process: ChildProcessWithoutNullStreams;
    stopping: boolean;
    disposePairingListener: () => void;
    disposePendingListener: () => void;
    disposeFailureListener: () => void;
}

/** How long a guest's page has to learn that the session ended before the tunnel goes. */
const GOODBYE_MS = 300;

/** A link that takes longer to open is written to the log whatever its level. */
const SLOW_LINK_S = 30;

const NOTHING = (): void => { /* a share on demand shows its codes itself */ };

export interface StartSharingOptions {
    /**
     * The person agreed to this one share and to its download already
     * (`/code-xr share internet on`, #1166). The application shows the codes
     * itself: this manager notifies nothing.
     */
    readonly onDemand?: boolean;
}

interface RemoteCapableServer {
    endRemoteSessions?(): number;
    createInvitation(): string;
    getRemoteSessionAuthority(): RemoteSessionAuthority;
    setRemotePublicUrl(publicUrl: string | null): void;
    setRemoteChatVisible?(visible: boolean): void;
}

interface GuestConnection {
    origin: string;
    extensionToken: string;
    profileSubscription: HostDisposable;
}

/** Mirrors the authority's per-request attempt budget. */
const MAX_PAIRING_CODE_PROMPTS = 5;

export class RemoteAccessManager implements HostDisposable {
    private static instance: RemoteAccessManager | null = null;
    private readonly binaryManager: CloudflaredBinaryManager;
    private readonly shares = new Map<string, ShareRecord>();
    private readonly guestConnections = new Map<string, GuestConnection>();
    private readonly registrySubscription: HostDisposable;
    private readonly beforeStopSubscription: HostDisposable;
    /** Says when the link opens and when it stops (#1179); replaced in tests, where no link is real. */
    public watchLink: typeof watchPublicLink = watchPublicLink;
    private disposed = false;
    private autoStartSuppressed = false;

    private constructor(private readonly context: CoreContext) {
        this.binaryManager = new CloudflaredBinaryManager(context);
        // The guests are told and the tunnel ends while the server still answers.
        this.beforeStopSubscription = ServerControl.onBeforeStop(async (serverId) => {
            if (this.shares.has(serverId)) {
                await this.stopSharing(serverId, false);
            }
        });
        this.registrySubscription = getActiveServerRegistry().onRegistryChange((event) => {
            if (event.type === 'serverRemoved' && event.serverId) {
                void this.stopSharing(event.serverId, false);
            }
            // With an internet link for every analysis (off by default, #1226), a
            // freshly launched server starts sharing on its own. serverAdded fires exactly once per
            // server, so this cannot feed back on itself.
            if (event.type === 'serverAdded' && event.serverId) {
                void this.autoStartSharing(event.serverId);
            }
        });
    }

    /** `subscriptions`: the application disposes the manager with it (the extension: `ExtensionContext.subscriptions`). */
    public static initialize(context: CoreContext & { readonly subscriptions: HostDisposable[] }): RemoteAccessManager {
        if (!RemoteAccessManager.instance) {
            RemoteAccessManager.instance = new RemoteAccessManager(context);
            context.subscriptions.push(RemoteAccessManager.instance);
        }
        return RemoteAccessManager.instance;
    }

    public static getInstance(): RemoteAccessManager | null {
        return RemoteAccessManager.instance;
    }

    /** The download a share needs on this computer, or null when cloudflared is here; throws where there is none to download. */
    public missingDownload(): Promise<CloudflaredDownload | null> {
        return this.binaryManager.missingDownload();
    }

    /** Shares one server, because the person asked or because every one is shared (`autoStartSharing`, the only reader of the setting, #1226). */
    public async startSharing(serverId: string, { onDemand = false }: StartSharingOptions = {}): Promise<RemoteAccessState> {
        const settings = ServerSettingsManager.getInstance(this.context);
        await settings.ensureInitialized();
        const registry = getActiveServerRegistry();
        const server = registry.getServer(serverId);
        if (!server) {
            throw new Error('The active server no longer exists.');
        }
        if (this.shares.has(serverId)) {
            return this.stateOf(serverId);
        }
        const remoteServer = this.asRemoteCapableServer(server);
        const binaryPath = await this.binaryManager.resolveBinary(true);
        if (!binaryPath) {
            await this.declined(settings, onDemand);
            return { ...DEFAULT_REMOTE_ACCESS_STATE };
        }

        // #1219: before anybody can come in, however the share started and whatever the last one allowed.
        remoteServer.setRemoteChatVisible?.(false);
        this.updateState(serverId, { status: 'starting', pendingRequests: 0 });
        const authority = remoteServer.getRemoteSessionAuthority();
        const record: ShareRecord = { process: this.spawnTunnel(binaryPath, server.url), stopping: false, ...this.listenToPairing(serverId, authority, onDemand) };
        this.shares.set(serverId, record);
        this.failWithTunnel(serverId, record);

        try {
            const publicUrl = await this.tunnelAddress(serverId, record, () => this.spawnTunnel(binaryPath, server.url));
            remoteServer.setRemotePublicUrl(publicUrl);
            if (this.shares.get(serverId) !== record) {
                // Stopped, or fallen, before anybody had the link.
                return this.stateOf(serverId);
            }
            const state = this.sharedState(remoteServer, publicUrl);
            this.updateState(serverId, state);
            // The link is given at once; whether it opens is told as it is known.
            void this.watchLink(publicUrl, () => this.shares.get(serverId) === record, (news) => this.linkChanged(serverId, news, onDemand))
                .catch((error: unknown) => logger.warn('The link is not followed any more:', error));
            return state;
        } catch (error) {
            await this.stopSharing(serverId, false);
            const message = error instanceof Error ? error.message : String(error);
            logger.warn(`The scene was not shared: ${message}`);
            this.updateState(serverId, { status: 'error', pendingRequests: 0, error: message });
            throw error;
        }
    }

    /** Ends the share when its tunnel falls; one that was replaced ends nothing. */
    private failWithTunnel(serverId: string, record: ShareRecord): void {
        const child = record.process;
        child.once('error', (error) => {
            if (record.process === child) {
                this.failShare(serverId, error.message);
            }
        });
        child.once('exit', (code, signal) => {
            if (!record.stopping && record.process === child) {
                this.failShare(serverId, `cloudflared exited unexpectedly (${signal || code || 'no exit code'}).`);
            }
        });
    }

    /** The address of the share's tunnel. One that has none, seen now and then, is replaced once without a word. */
    private async tunnelAddress(serverId: string, record: ShareRecord, another: () => ChildProcessWithoutNullStreams): Promise<string> {
        try {
            return await quickTunnelAddress(record.process);
        } catch (error) {
            if (!(error instanceof NoTunnelAddressError) || this.shares.get(serverId) !== record) {
                throw error;
            }
            logger.warn(`${error.message}\nOpening another tunnel.`);
            const old = record.process;
            record.process = another();
            this.failWithTunnel(serverId, record);
            old.kill();
            return quickTunnelAddress(record.process);
        }
    }

    /** The link opened, stopped working, or does not open for another reason. */
    private linkChanged(serverId: string, { advice, after, lost }: LinkNews, onDemand: boolean): void {
        const { linkAdvice: _before, ...state } = this.stateOf(serverId);
        this.updateState(serverId, advice ? { ...state, linkAdvice: advice } : state);
        const line = advice ? `The link ${lost ? 'stopped working' : 'does not open'} after ${after} s: ${advice}` : `The link opens after ${after} s.`;
        logger[advice || after > SLOW_LINK_S ? 'warn' : 'info'](line);
        if (!onDemand) {
            this.notifyLink(advice, state.invitationUrl);
        }
    }

    private notifyLink(advice: string | null, invitationUrl: string | undefined): void {
        if (advice) {
            void getHost().notifier.notify('warning', advice);
        } else {
            void getHost().notifier.notify('info', 'The invitation link works now: you can send it.', 'Copy invitation link').then((answer) => {
                if (answer === 'Copy invitation link' && invitationUrl) {
                    void getHost().clipboardWrite(invitationUrl);
                }
            });
        }
    }

    private stateOf(serverId: string): RemoteAccessState {
        return getActiveServerRegistry().getServer(serverId)?.remoteAccess ?? { ...DEFAULT_REMOTE_ACCESS_STATE };
    }

    private sharedState(server: RemoteCapableServer, publicUrl: string): RemoteAccessState {
        const invitationUrl = new URL('/join', publicUrl);
        invitationUrl.searchParams.set('invite', server.createInvitation());
        return {
            status: 'shared',
            publicUrl,
            invitationUrl: invitationUrl.toString(),
            pendingRequests: server.getRemoteSessionAuthority().getPendingRequestCount(),
            linkAdvice: linkAdvice('publishing') ?? undefined,
        };
    }

    /** Keeps the server's pending count, and tells the person who knocks unless the application does. */
    private listenToPairing(serverId: string, authority: RemoteSessionAuthority, onDemand: boolean): Omit<ShareRecord, 'process' | 'stopping'> {
        return {
            disposePairingListener: onDemand ? NOTHING : authority.onPairingRequest((event) => this.handlePairingRequest(serverId, event)),
            disposePendingListener: authority.onPendingRequestsChanged((pendingRequests) => {
                const current = getActiveServerRegistry().getServer(serverId)?.remoteAccess;
                if (current) {
                    this.updateState(serverId, { ...current, pendingRequests });
                }
            }),
            disposeFailureListener: onDemand ? NOTHING : authority.onPairingFailed((event) => this.handlePairingFailure(serverId, event)),
        };
    }

    /**
     * Declining the cloudflared download means "not right now": treat it the
     * same as an explicit disable, so the Server Configuration row reflects
     * reality instead of sitting on a silently broken Enabled state. Re-enabling
     * later (which calls startAllEligible) offers the download again. A share on demand,
     * or one asked for with the setting off, changes no setting.
     */
    private async declined(settings: ServerSettingsManager, onDemand: boolean): Promise<void> {
        if (onDemand || !settings.getServerSettings().remoteAccess.enabled) {
            return;
        }
        await settings.updateServerSettings({
            remoteAccess: { ...settings.getServerSettings().remoteAccess, enabled: false },
        });
        void getHost().notifier.notify('info',
            '"Internet link with every analysis" was turned off: cloudflared was not installed. '
            + 'You can still share one scene from Active Servers.',
        );
    }

    /** cloudflared with a home of its own, never the person's; it ends with this process. Synchronous, so its first event finds a listener. */
    private spawnTunnel(binaryPath: string, serverUrl: string): ChildProcessWithoutNullStreams {
        const isolatedHome = path.join(this.context.globalStorageUri.fsPath, 'remote-access', 'quick-tunnel-home');
        fs.mkdirSync(isolatedHome, { recursive: true });
        const args = ['tunnel', '--no-autoupdate', '--url', tunnelOriginUrl(serverUrl)];
        if (serverUrl.startsWith('https://')) {
            args.push('--no-tls-verify');
        }
        const child = spawn(binaryPath, args, {
            shell: false,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: { ...process.env, HOME: isolatedHome, USERPROFILE: isolatedHome },
        });
        child.stdin.end();
        // Why a link is slow or falls later; cloudflared never sees an invitation or a code.
        child.stderr.on('data', (chunk: Buffer) => {
            for (const line of chunk.toString('utf8').split(/\r?\n/)) {
                const text = `cloudflared: ${line.trim().slice(0, 300)}`;
                if (line.includes(' WRN ') || line.includes(' ERR ')) {
                    logger.warn(text);
                } else if (line.includes('egistered tunnel connection')) {
                    logger.info(text);
                }
            }
        });
        const killWithProcess = (): void => { child.kill(); };
        process.once('exit', killWithProcess);
        child.once('exit', () => process.off('exit', killWithProcess));
        return child;
    }

    /**
     * Start sharing every running server that is not already shared.
     * Called when the user enables cross-network connections; runs
     * sequentially so a cold cloudflared download prompts consent only once.
     */
    public async startAllEligible(): Promise<void> {
        this.autoStartSuppressed = false;
        const servers = getActiveServerRegistry().getAllServers()
            .filter((server) => server.status === 'running');
        for (const server of servers) {
            await this.autoStartSharing(server.id);
        }
    }

    /**
     * Best-effort automatic share for one server. Never throws: errors are
     * logged (process failures already surface through failShare's toast),
     * and a declined cloudflared download suppresses further auto-starts so
     * every new server launch does not re-prompt.
     */
    private async autoStartSharing(serverId: string): Promise<void> {
        if (this.disposed || this.autoStartSuppressed) {
            return;
        }
        const settings = ServerSettingsManager.getInstance(this.context);
        await settings.ensureInitialized();
        if (!settings.getServerSettings().remoteAccess.enabled) {
            return;
        }
        const status = getActiveServerRegistry().getServer(serverId)?.remoteAccess?.status;
        if (this.shares.has(serverId) || (status && status !== 'stopped')) {
            return;
        }
        try {
            const state = await this.startSharing(serverId);
            if (state.status === 'stopped') {
                // The cloudflared consent modal was declined; a manual
                // "Start remote connection" re-offers the download.
                this.autoStartSuppressed = true;
                return;
            }
            if (state.status === 'shared' && state.invitationUrl) {
                const server = getActiveServerRegistry().getServer(serverId);
                const label = server?.customName?.trim() || `localhost:${server?.port ?? '?'}`;
                const invitationUrl = state.invitationUrl;
                void getHost().notifier.notify('info',
                    `Server ${label} is now shared across networks.${state.linkAdvice ? ` ${state.linkAdvice}` : ''}`,
                    'Copy invitation link',
                ).then((answer) => {
                    if (answer === 'Copy invitation link') {
                        void getHost().clipboardWrite(invitationUrl);
                    }
                });
            }
        } catch (error) {
            // Unsupported servers and tunnel failures must not break a launch.
            logger.error(`Auto-start failed for ${serverId}:`, error);
        }
    }

    public async stopSharing(serverId: string, notify = true): Promise<void> {
        const share = this.shares.get(serverId);
        const server = getActiveServerRegistry().getServer(serverId);
        if (share) {
            share.stopping = true;
            share.disposePairingListener();
            share.disposePendingListener();
            share.disposeFailureListener();
            this.shares.delete(serverId);
        }
        await this.closeToGuests(server);
        share?.process.kill();
        this.updateState(serverId, { ...DEFAULT_REMOTE_ACCESS_STATE });
        if (notify && (share || server?.remoteAccess?.status === 'shared')) {
            void getHost().notifier.notify('info', 'The remote connection was stopped and its sessions revoked.');
        }
    }

    /** The server answers no guest from here on; those in the scene get a moment to be told. */
    private async closeToGuests(server: Parameters<RemoteAccessManager['getRemoteServer']>[0]): Promise<void> {
        const remoteServer = this.getRemoteServer(server);
        const guests = remoteServer?.endRemoteSessions?.() ?? 0;
        remoteServer?.setRemotePublicUrl(null);
        this.getAuthority(server)?.revokeRemote();
        if (guests > 0 && !this.disposed) {
            await new Promise((resolve) => { setTimeout(resolve, GOODBYE_MS); });
        }
    }

    public async stopAll(): Promise<void> {
        await Promise.all(Array.from(this.shares.keys()).map((serverId) => this.stopSharing(serverId, false)));
    }

    /** Lets the guests of a shared server read the words of the AI chat, or not any more (#1219). The person agreed before. */
    public setGuestsReadChat(serverId: string, visible: boolean): void {
        const server = getActiveServerRegistry().getServer(serverId);
        if (server?.remoteAccess?.status !== 'shared') {
            throw new Error('This server is not shared across networks.');
        }
        this.getRemoteServer(server)?.setRemoteChatVisible?.(visible);
        this.updateState(serverId, { ...server.remoteAccess, guestsReadChat: visible });
    }

    public async copyInvitation(serverId: string): Promise<void> {
        const state = getActiveServerRegistry().getServer(serverId)?.remoteAccess;
        if (!state?.invitationUrl) {
            throw new Error('This server has no active remote invitation.');
        }
        await getHost().clipboardWrite(state.invitationUrl);
        void getHost().notifier.notify('info', 'Remote invitation link copied.');
    }

    public async joinInvitation(value?: string): Promise<void> {
        const invitationValue = value || await getHost().prompt({
            title: 'Join Remote Session',
            prompt: 'Paste the invitation link generated by Code-XR.',
            placeHolder: 'https://...trycloudflare.com/join?invite=...',
            keepOpen: true,
        });
        if (!invitationValue) {
            return;
        }
        const invitationUrl = this.parseInvitationUrl(invitationValue);
        const profileManager = CollaborationProfileManager.getInstance();
        if (!profileManager) {
            throw new Error('The Code-XR collaboration profile is not available.');
        }
        const configuration = profileManager.getConfiguration();
        const request = await this.postJson(`${invitationUrl.origin}/api/remote/pair/request`, {
            invitationToken: invitationTokenOf(invitationUrl),
            clientKind: 'codexr',
            installationId: profileManager.getInstallationId(),
            profile: configuration.profile,
        });
        // A wrong code burns itself but keeps the request alive, so the host can
        // hand over a new one without the guest pasting the link again.
        const paired = await this.confirmPairingWithRetries(
            invitationUrl.origin,
            String(request.requestId || ''),
        );
        if (!paired) {
            return;
        }
        const extensionToken = String(paired.extensionToken || '');
        const browserUrl = String(paired.browserUrl || '');
        if (!extensionToken || !browserUrl) {
            throw new Error('The pairing response does not contain a valid session.');
        }
        this.trackGuestConnection(invitationUrl.origin, extensionToken, profileManager);
        await getHost().openExternal(browserUrl);
        void getHost().notifier.notify('info', 'Remote session paired and opened with this Code-XR profile.');
    }

    /**
     * Ask for the pairing code until it is accepted, the user cancels, or the
     * server rejects the request itself (expired / out of attempts).
     * Returns null when the user cancelled.
     */
    private async confirmPairingWithRetries(
        origin: string,
        requestId: string,
    ): Promise<Record<string, unknown> | null> {
        let prompt = 'Enter the six-digit code that Code-XR shows to the host.';

        for (let attempt = 0; attempt < MAX_PAIRING_CODE_PROMPTS; attempt += 1) {
            const code = await getHost().prompt({
                title: 'Pairing code',
                prompt,
                placeHolder: '000000',
                validate: (input) => /^\d{6}$/.test(input) ? undefined : 'Enter exactly six digits.',
                keepOpen: true,
            });
            if (!code) {
                return null;
            }

            try {
                return await this.postJson(`${origin}/api/remote/pair/confirm`, { requestId, code });
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                // Only a rejected code is worth retrying: an expired request or
                // an exhausted attempt budget cannot be recovered here.
                if (!/no longer valid|Invalid pairing code/i.test(message)) {
                    throw error;
                }
                prompt = `${message} Ask the host to generate a new code, then enter it here.`;
            }
        }

        throw new Error('Too many invalid pairing codes. Ask the host for a new invitation.');
    }

    public dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.registrySubscription.dispose();
        this.beforeStopSubscription.dispose();
        for (const connection of this.guestConnections.values()) {
            connection.profileSubscription.dispose();
        }
        this.guestConnections.clear();
        void this.stopAll();
        RemoteAccessManager.instance = null;
    }

    private asRemoteCapableServer(server: ActiveServer): RemoteCapableServer {
        const instance = server.serverInstance as Partial<RemoteCapableServer> | undefined;
        if (
            !instance
            || typeof instance.createInvitation !== 'function'
            || typeof instance.getRemoteSessionAuthority !== 'function'
            || typeof instance.setRemotePublicUrl !== 'function'
        ) {
            throw new Error('This server does not support remote access.');
        }
        return instance as RemoteCapableServer;
    }

    private getAuthority(server: ActiveServer | undefined): RemoteSessionAuthority | null {
        try {
            return server ? this.asRemoteCapableServer(server).getRemoteSessionAuthority() : null;
        } catch {
            return null;
        }
    }

    private getRemoteServer(server: ActiveServer | undefined): RemoteCapableServer | null {
        try {
            return server ? this.asRemoteCapableServer(server) : null;
        } catch {
            return null;
        }
    }

    private handlePairingRequest(serverId: string, event: PairingRequestCreatedEvent): void {
        const server = getActiveServerRegistry().getServer(serverId);
        const pendingRequests = this.getAuthority(server)?.getPendingRequestCount() || 0;
        if (server?.remoteAccess) {
            this.updateState(serverId, { ...server.remoteAccess, pendingRequests });
        }
        const message = event.regenerated
            ? `New pairing code for ${event.displayName}: ${event.code}`
            : `Remote request from ${event.displayName}. Temporary code: ${event.code}`;
        void getHost().notifier.notify('info', message, 'Copy code').then((answer) => {
            if (answer === 'Copy code') {
                void getHost().clipboardWrite(event.code);
            }
        });
    }

    /**
     * A guest submitted a wrong code: the code is already burnt server-side, so
     * warn the host and offer to mint a replacement in one click.
     */
    private handlePairingFailure(serverId: string, event: PairingFailureEvent): void {
        const server = getActiveServerRegistry().getServer(serverId);
        const authority = this.getAuthority(server);

        if (event.reason === 'attempts-exceeded') {
            void getHost().notifier.notify('warning',
                `${event.displayName} (${event.remoteAddress}) ran out of pairing attempts. `
                + 'They need a new invitation to try again.',
            );
            return;
        }

        void getHost().notifier.notify('warning',
            `Failed pairing attempt from ${event.displayName} (${event.remoteAddress}). `
            + 'That code is no longer valid.',
            'Generate new code',
        ).then((answer) => {
            if (answer !== 'Generate new code') {
                return;
            }
            try {
                authority?.regeneratePairingCode(event.requestId);
            } catch {
                void getHost().notifier.notify('info',
                    `${event.displayName} is no longer waiting to connect.`,
                );
            }
        });
    }

    private failShare(serverId: string, message: string): void {
        const share = this.shares.get(serverId);
        share?.disposePairingListener();
        share?.disposePendingListener();
        share?.disposeFailureListener();
        this.shares.delete(serverId);
        const server = getActiveServerRegistry().getServer(serverId);
        this.getRemoteServer(server)?.setRemotePublicUrl(null);
        this.getAuthority(server)?.revokeRemote();
        this.updateState(serverId, {
            status: 'error',
            pendingRequests: 0,
            error: message,
        });
        void getHost().notifier.notify('error', `Remote connection closed: ${message}`);
    }

    private updateState(serverId: string, state: RemoteAccessState): void {
        getActiveServerRegistry().updateRemoteAccessState(serverId, state);
        getHost().signal({ kind: 'refresh', view: 'activeServers' });
    }

    private parseInvitationUrl(value: string): URL {
        let parsed: URL;
        try {
            parsed = new URL(value.trim());
        } catch {
            throw new Error('The invitation link is not valid.');
        }
        if (
            parsed.protocol !== 'https:'
            || !parsed.hostname.endsWith('.trycloudflare.com')
            || parsed.pathname !== '/join'
            || !isWholeInvitationToken(invitationTokenOf(parsed))
        ) {
            throw new Error('The link is not a valid Code-XR temporary invitation.');
        }
        return parsed;
    }

    private async postJson(url: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });
        const payload = await response.json() as Record<string, unknown>;
        if (!response.ok) {
            throw new Error(String(payload.message || `The remote connection responded with HTTP ${response.status}.`));
        }
        return payload;
    }

    private trackGuestConnection(
        origin: string,
        extensionToken: string,
        profileManager: CollaborationProfileManager,
    ): void {
        this.guestConnections.get(origin)?.profileSubscription.dispose();
        const synchronize = async () => {
            try {
                await fetch(`${origin}/api/remote/profile`, {
                    method: 'PUT',
                    headers: {
                        authorization: `Bearer ${extensionToken}`,
                        'content-type': 'application/json',
                    },
                    body: JSON.stringify({ profile: profileManager.getConfiguration().profile }),
                });
            } catch {
                // A later profile update can retry while the remote session remains active.
            }
        };
        const profileSubscription = profileManager.onDidChange(() => void synchronize());
        this.guestConnections.set(origin, { origin, extensionToken, profileSubscription });
    }
}
