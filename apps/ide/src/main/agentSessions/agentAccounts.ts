import fs from 'node:fs';
import { detectLocalServers, listLocalModels, type FetchFn } from '@codexr/local-models/discovery.ts';
import { isLocalServerId, normalizeLocalBaseUrl } from '@codexr/local-models/servers.ts';
import type { InitializeResponse } from '@agentclientprotocol/sdk';
import type { AgentSessionMessage, AgentView, InstallDescription, LoginTerminal, DetectedLocalServer, LocalModelList } from '../../shared/agentSession.ts';
import type { AcpClientHandlers, AcpConnection, AgentLaunch } from './acpConnection.ts';
import { errorMessage, isAuthRequiredError, mapAuthMethods } from './acpMapping.ts';
import { loginProgram, nativeLoginProgram } from './agentCatalog.ts';
import { parsePresetId, type AgentInstaller } from './agentInstaller.ts';
import type { AgentSessionServiceOptions, WindowPort } from './agentSessionPorts.ts';
import { REFUSING_HANDLERS, requireString, withTimeout } from './agentCalls.ts';

/** #297: how often to ask `auth/status` again while the agent answers `unknown`. */
const AUTH_STATUS_ATTEMPTS = 4;
const AUTH_STATUS_RETRY_MS = 750;
const LOGIN_TIMEOUT_MS = 10 * 60_000;

/** What the agent accounts need from the chat service. */
export interface AgentAccountsHost {
    broadcast(message: AgentSessionMessage): void;
    /** Starts an agent process (refused when agents may not start). */
    connectAgent(launch: AgentLaunch, cwd: string, handlers: AcpClientHandlers): AcpConnection;
    /** #953: the agent with the state of its chat sync. */
    withChatSync(view: AgentView): Promise<AgentView>;
}

/**
 * The agents a person can chat with: finding and probing them, custom agents
 * and local models, signing in, and installing presets (AF2). It never touches
 * an open chat; `AgentSessionService` offers these calls to the windows.
 */
export class AgentAccounts {
    private readonly options: AgentSessionServiceOptions;
    private readonly host: AgentAccountsHost;
    private readonly platform: NodeJS.Platform;

    constructor(options: AgentSessionServiceOptions, host: AgentAccountsHost) {
        this.options = options;
        this.host = host;
        this.platform = options.platform ?? process.platform;
    }

    async listAgents(): Promise<readonly AgentView[]> {
        return Promise.all((await this.options.catalog.list()).map((view) => this.host.withChatSync(view)));
    }

    async probeAgent(ref: unknown): Promise<AgentView> {
        const agentRef = requireString(ref, 'agent', 200);
        const builtin = agentRef.startsWith('builtin:') ? await this.options.catalog.builtinView(agentRef) : null;
        if (builtin) {
            return builtin;
        }
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Unknown agent.');
        }
        const resolution = await this.options.catalog.resolve(definition);
        if (!resolution.found || !this.options.spawnAllowed) {
            return this.host.withChatSync(await this.options.catalog.view(definition));
        }
        const connection = await this.openScratchConnection(resolution.launch);
        try {
            await this.checkLogin(agentRef, connection);
        } finally {
            connection.close();
        }
        this.host.broadcast({ kind: 'agents-changed' });
        return this.host.withChatSync(await this.options.catalog.view(definition));
    }

    async saveCustomAgent(input: unknown, id: unknown, confirm: (commandLine: string) => Promise<boolean>): Promise<AgentView> {
        const existing = typeof id === 'string' ? this.options.catalog.customAgents().find((agent) => agent.id === id) : undefined;
        const parsedLine = (() => {
            const value = input as { command?: unknown; args?: unknown } | null;
            const parts = [String(value?.command ?? ''), ...(Array.isArray(value?.args) ? value.args.map(String) : [])];
            return parts.map((part) => (/\s|^$/.test(part) ? `"${part}"` : part)).join(' ');
        })();
        // The command line came from the page: the person confirms it in a dialog the page cannot answer,
        // unless it is exactly what was confirmed before.
        const unchanged = existing && JSON.stringify([existing.command, existing.args, existing.env ?? {}]) === JSON.stringify([(input as { command?: unknown })?.command, (input as { args?: unknown })?.args ?? [], (input as { env?: unknown })?.env ?? {}]);
        if (!unchanged && !(await confirm(parsedLine))) {
            throw new Error('The agent was not saved.');
        }
        const definition = await this.options.catalog.saveCustom(input, id);
        this.host.broadcast({ kind: 'agents-changed' });
        return this.options.catalog.view(definition);
    }

    async removeCustomAgent(id: unknown): Promise<void> {
        await this.options.catalog.removeCustom(id);
        this.host.broadcast({ kind: 'agents-changed' });
    }

    /** #313: local models run the IDE's own agent bundle, so no command line needs confirming. */
    async saveLocalModel(input: unknown, id: unknown): Promise<AgentView> {
        const definition = await this.options.catalog.saveLocal(input, id);
        this.host.broadcast({ kind: 'agents-changed' });
        return this.options.catalog.view(definition);
    }

    async removeLocalModel(id: unknown): Promise<void> {
        await this.options.catalog.removeLocal(id);
        this.host.broadcast({ kind: 'agents-changed' });
    }

    private localFetch(): FetchFn {
        return this.options.localFetch ?? ((input, init) => fetch(input, init));
    }

    /** #311: the models a local server offers; a saved model's stored key is used when none is typed. */
    async listLocalModels(server: unknown, baseUrl: unknown, apiKey: unknown, id: unknown): Promise<LocalModelList> {
        if (!isLocalServerId(server)) {
            return { ok: false, error: 'Pick the server that runs the model.' };
        }
        let url: string;
        try {
            url = normalizeLocalBaseUrl(typeof baseUrl === 'string' && baseUrl.length <= 2048 ? baseUrl : '');
        } catch (error) {
            return { ok: false, error: errorMessage(error) };
        }
        const typed = typeof apiKey === 'string' && apiKey.trim() && apiKey.length <= 4096 ? apiKey.trim() : undefined;
        const stored = !typed && typeof id === 'string' ? this.options.catalog.localKey(id) : undefined;
        return listLocalModels(url, { fetch: this.localFetch(), apiKey: typed ?? stored, serverId: server });
    }

    /** #314: probes the known servers' default ports on this machine, only now that the person asked. */
    async detectLocalServers(): Promise<DetectedLocalServer[]> {
        const found = await detectLocalServers(this.localFetch());
        return found.map((entry) => ({ server: entry.serverId, label: entry.label, baseUrl: entry.baseUrl, models: entry.models }));
    }

    async login(window: WindowPort, ref: unknown, methodId: unknown, cols?: unknown, rows?: unknown): Promise<LoginTerminal | null> {
        const agentRef = requireString(ref, 'agent', 200);
        const method = requireString(methodId, 'login method', 200);
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Only an ACP agent signs in here; the built-in agent uses the keys of the Agents view.');
        }
        if (!this.options.spawnAllowed) {
            throw new Error('Agents cannot start in this mode.');
        }
        const resolution = await this.options.catalog.resolve(definition);
        if (!resolution.found) {
            throw new Error(resolution.detail);
        }
        if (!this.options.catalog.state(agentRef)?.authMethods) {
            await this.probeAgent(agentRef);
        }
        const spec = this.options.catalog.state(agentRef)?.authMethods?.find((candidate) => candidate.view.id === method);
        if (!spec) {
            throw new Error('The agent does not offer that login method.');
        }
        if (spec.view.type === 'env') {
            throw new Error(`${spec.view.name}: put the key in the agent's environment (a custom agent's environment, or the environment the IDE starts with), then try again.`);
        }
        if (spec.view.type === 'terminal') {
            const launch = resolution.launch;
            const program = await nativeLoginProgram(loginProgram(launch, spec), {
                platform: this.platform,
                arch: process.arch,
                env: launch.env,
                exists: (file) => fs.promises.stat(file).then((stat) => stat.isFile(), () => false),
            });
            const cwd = this.options.rootOf(window) ?? this.options.homeDir;
            const size = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 1000 ? value : fallback);
            const opened = await this.options.openTerminal(window, {
                ...program,
                cwd,
                env: { ...launch.env, ...(spec.env ?? {}) },
                title: `${definition.name}: ${spec.view.name}`,
                cols: size(cols, 100),
                rows: size(rows, 30),
            });
            // Once the login command ends, the agent is probed again; the picker hears `agents-changed`.
            void opened.exited
                .then(() => this.probeAgent(agentRef))
                .catch((error: unknown) => this.options.log?.(`Could not check ${definition.name} after its login: ${errorMessage(error)}`));
            return opened.terminal;
        }
        const connection = await this.openScratchConnection(resolution.launch);
        try {
            // ACP: `initialize` first; Gemini CLI loads its configuration there and Codex starts its server.
            const init = await withTimeout(connection.initialize(), this.options.startTimeoutMs ?? 60_000, 'The agent did not answer initialize in time.');
            await withTimeout(connection.authenticate(method), LOGIN_TIMEOUT_MS, 'The login took too long.');
            await this.checkLogin(agentRef, connection, init);
        } finally {
            connection.close();
        }
        this.host.broadcast({ kind: 'agents-changed' });
        return null;
    }

    /**
     * #297: an `api-key` method. The key is kept by the catalog (OS secret
     * store) and given to this agent alone as its provider's environment
     * variable, then the agent authenticates with that method in a scratch
     * connection started with it. The key never reaches the page again.
     */
    async signInWithKey(ref: unknown, methodId: unknown, apiKey: unknown): Promise<AgentView> {
        const agentRef = requireString(ref, 'agent', 200);
        const method = requireString(methodId, 'login method', 200);
        const key = typeof apiKey === 'string' ? apiKey.trim() : '';
        if (!key || key.length > 1000 || /\s/.test(key)) {
            throw new Error('Paste the key: one line, with no spaces.');
        }
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Only an ACP agent signs in here; the built-in agent uses the keys of the Agents view.');
        }
        if (!this.options.spawnAllowed) {
            throw new Error('Agents cannot start in this mode.');
        }
        if (!this.options.catalog.state(agentRef)?.authMethods) {
            await this.probeAgent(agentRef);
        }
        const spec = this.options.catalog.state(agentRef)?.authMethods?.find((candidate) => candidate.view.id === method);
        if (!spec || spec.view.type !== 'api-key' || !spec.view.provider) {
            throw new Error('The agent does not take a key with that login method.');
        }
        await this.options.catalog.saveKey(agentRef, spec.view.provider, key);
        const resolution = await this.options.catalog.resolve(definition);
        if (!resolution.found) {
            throw new Error(resolution.detail);
        }
        const connection = await this.openScratchConnection(resolution.launch);
        try {
            await withTimeout(connection.initialize(), this.options.startTimeoutMs ?? 60_000, 'The agent did not answer initialize in time.');
            await withTimeout(connection.authenticate(method), LOGIN_TIMEOUT_MS, 'The login took too long.');
        } catch (error) {
            connection.close();
            // A key the agent refused is not kept.
            await this.options.catalog.forgetKey(agentRef);
            this.host.broadcast({ kind: 'agents-changed' });
            throw new Error(`${definition.name} did not accept the key: ${errorMessage(error)}`);
        }
        connection.close();
        return this.probeAgent(agentRef);
    }

    /** #297: the agent starts without the key it was given from now on. */
    async forgetKey(ref: unknown): Promise<AgentView> {
        const agentRef = requireString(ref, 'agent', 200);
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Unknown agent.');
        }
        await this.options.catalog.forgetKey(agentRef);
        this.host.broadcast({ kind: 'agents-changed' });
        return this.probeAgent(agentRef);
    }

    private requireInstaller(): AgentInstaller {
        if (!this.options.installer) {
            throw new Error('Installing agents is not available in this mode.');
        }
        return this.options.installer;
    }

    /** What installing a preset would download: read from the registry now, because the person asked. */
    describeInstall(presetId: unknown): Promise<InstallDescription> {
        const id = parsePresetId(presetId);
        return this.requireInstaller().describe(id);
    }

    /**
     * Installs or updates a preset after `confirm` (a native dialog the page
     * cannot answer) accepted the description. npm's output streams to every
     * window as `install-progress`; the agents list hears `agents-changed`.
     */
    async installAgent(presetIdInput: unknown, confirm: (description: InstallDescription) => Promise<boolean>): Promise<boolean> {
        const presetId = parsePresetId(presetIdInput);
        const installer = this.requireInstaller();
        const progress = (extra: { line?: string; done?: boolean; error?: string }): void => this.host.broadcast({ kind: 'install-progress', presetId, action: 'install', ...extra });
        let started = false;
        try {
            const done = await installer.install(presetId, async (description) => {
                started = await confirm(description);
                return started;
            }, (line) => progress({ line }));
            if (started) {
                progress({ done: true });
            }
            return done;
        } catch (error) {
            if (started) {
                progress({ done: true, error: errorMessage(error) });
            }
            throw error;
        } finally {
            if (started) {
                this.options.catalog.forget(`acp:${presetId}`);
                this.host.broadcast({ kind: 'agents-changed' });
            }
        }
    }

    /** Removes a preset the IDE installed, after `confirm`. */
    async uninstallAgent(presetIdInput: unknown, confirm: (packageName: string, version: string) => Promise<boolean>): Promise<boolean> {
        const presetId = parsePresetId(presetIdInput);
        const installer = this.requireInstaller();
        const progress = (extra: { line?: string; done?: boolean; error?: string }): void => this.host.broadcast({ kind: 'install-progress', presetId, action: 'uninstall', ...extra });
        let started = false;
        try {
            const done = await installer.uninstall(presetId, async (packageName, version) => {
                started = await confirm(packageName, version);
                return started;
            }, (line) => progress({ line }));
            if (started) {
                progress({ done: true });
            }
            return done;
        } catch (error) {
            if (started) {
                progress({ done: true, error: errorMessage(error) });
            }
            throw error;
        } finally {
            if (started) {
                this.options.catalog.forget(`acp:${presetId}`);
                this.host.broadcast({ kind: 'agents-changed' });
            }
        }
    }

    /** Starts an agent in the IDE's own empty folder; the caller initialises it and closes it. */
    private async openScratchConnection(launch: AgentLaunch): Promise<AcpConnection> {
        await fs.promises.mkdir(this.options.probeDir, { recursive: true });
        const connection = this.host.connectAgent(launch, this.options.probeDir, REFUSING_HANDLERS);
        return connection;
    }

    /** `initialize` then `session/new`: ready, needs a login, or failing (and why). */
    private async checkLogin(agentRef: string, connection: AcpConnection, initialized?: InitializeResponse): Promise<void> {
        const timeout = this.options.startTimeoutMs ?? 60_000;
        let init: InitializeResponse;
        try {
            init = initialized ?? (await withTimeout(connection.initialize(), timeout, 'The agent did not answer initialize in time.'));
        } catch (error) {
            this.options.catalog.setState(agentRef, { availability: 'error', detail: errorMessage(error) });
            return;
        }
        const authMethods = mapAuthMethods(init.authMethods ?? []);
        // #297: an agent may open a session while signed out and only refuse the
        // first prompt (Claude Code does), so ask who is signed in when it can say.
        const status = await readAuthStatus(connection, init, timeout);
        if (status.state === 'unauthenticated') {
            this.options.catalog.setState(agentRef, { availability: 'needs-login', detail: 'Not signed in. Use one of its sign-in buttons.', authMethods });
            return;
        }
        try {
            await withTimeout(connection.newSession(this.options.probeDir, []), timeout, 'The agent did not open a session in time.');
            this.options.catalog.setState(agentRef, { availability: 'ready', authMethods, ...(status.account ? { detail: `Signed in as ${status.account}.` } : {}) });
        } catch (error) {
            this.options.catalog.setState(agentRef, isAuthRequiredError(error)
                ? { availability: 'needs-login', detail: 'Log in to use this agent.', authMethods }
                : { availability: 'error', detail: errorMessage(error), authMethods });
        }
    }
}

/** #297: `auth/status` when the agent advertises it; unknown otherwise or on any failure. */
async function readAuthStatus(connection: AcpConnection, init: InitializeResponse, timeout: number): Promise<{ readonly state: 'authenticated' | 'unauthenticated' | 'unknown'; readonly account?: string }> {
    const capabilities = init.agentCapabilities as { readonly auth?: { readonly status?: unknown } } | undefined;
    if (!capabilities?.auth?.status) {
        return { state: 'unknown' };
    }
    // The first answer may be `unknown` while the agent still reads its login:
    // Codex answers at once and reads in the background, and Claude Code's read
    // of `claude auth status` can outlast its own 5 s bound on a cold start.
    // Asking again starts a new read, so ask a few times before giving up.
    const until = Date.now() + Math.min(timeout, 20_000);
    let status: { readonly state: 'authenticated' | 'unauthenticated' | 'unknown'; readonly account?: string } = { state: 'unknown' };
    for (let attempt = 0; attempt < AUTH_STATUS_ATTEMPTS; attempt += 1) {
        const left = until - Date.now();
        if (left <= 0) {
            break;
        }
        try {
            status = await withTimeout(connection.authStatus(), left, 'The agent did not say whether it is signed in.');
        } catch {
            return { state: 'unknown' };
        }
        if (status.state !== 'unknown') {
            return status;
        }
        await new Promise((resolve) => setTimeout(resolve, AUTH_STATUS_RETRY_MS));
    }
    return status;
}
