import { randomUUID } from 'node:crypto';
import { parseMcpConfig, type McpImportEntry } from '@codexr/mcp-config/importConfig.js';
import type {
    AgentMcpServerView, McpEnvView, McpImportOutcome, McpImportPreview, McpImportSkip, McpServerInput, McpServerLog, McpServerStatus, McpServerView, McpTestResult, McpToolView, McpTransport as TransportKind,
} from '../../../shared/agents.ts';
import type { JsonKeyValueStore } from '../../core/jsonStore.ts';
import type { KeyVault } from '../keyVault.ts';
import { clip, type AgentTool } from '../tools/toolTypes.ts';
import type { McpServer } from '@agentclientprotocol/sdk';
import { acpServerName, acpServerSpec, unsupportedReason, type AgentMcpCapabilities, type AgentMcpUnsupported } from './acpMcpSpec.ts';
import { McpClient, type McpToolDescription, type McpTransport } from './mcpClient.ts';
import { McpLog } from './mcpLog.ts';
import { httpTransport, SESSION_ENDED, stdioTransport, type Fetch, type SpawnProcess } from './mcpTransports.ts';
import { errorText } from '../../../shared/errorText.ts';

/**
 * The person's MCP servers (A12, #709, #710): their settings, one connection
 * each, and their tools exposed to agents as `mcp__<server>__<tool>`, all
 * with risk `network` so every call goes through the approval card.
 *
 * Secrets live in the OS secret store, never in mcp.json and never in a view:
 * the bearer token of a remote server under `mcp:<id>`, each environment
 * variable of a local one under `mcp-env:<id>:<NAME>` (the view only says
 * which names have a value). Nothing connects at start-up: a server is
 * contacted when it is saved, refreshed or tested, and when an agent calls
 * one of its tools. A local command only ever runs after the person
 * confirmed that exact command line and the names of its variables, in a
 * native dialog; an import confirms all its commands in one dialog.
 */

const KEY = 'servers';
const MAX_SERVERS = 32;
const MAX_ARGS = 64;
const MAX_ENV = 32;
const MAX_TEXT = 2000;
const MAX_ENV_VALUE = 8192;
const MAX_IMPORT_TEXT = 256 * 1024;
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/**
 * Variables that change what a confirmed command runs (preloaded libraries,
 * interpreter start-up code, the search path): refused, since their values
 * are not part of what the person confirms.
 */
const UNSAFE_ENV = /^(LD_.*|DYLD_.*|NODE_OPTIONS|NODE_PATH|BASH_ENV|ENV|PROMPT_COMMAND|SHELLOPTS|PS4|PYTHONSTARTUP|PYTHONPATH|PYTHONHOME|PERL5OPT|PERL5LIB|RUBYOPT|RUBYLIB|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|PATH|PATHEXT|COMSPEC|SYSTEMROOT)$/i;

interface StoredServer {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly transport: TransportKind;
    readonly command: string;
    readonly args: readonly string[];
    readonly url: string;
    readonly enabled: boolean;
    /** The tools as last listed, so agent forms show them without connecting. */
    readonly tools: readonly McpToolDescription[];
    /** #710: names of its environment variables; values are in the vault. */
    readonly envNames: readonly string[];
    /** #710: server tool names the person turned off; kept across refreshes. */
    readonly disabledTools: readonly string[];
    readonly catalogId?: string;
    readonly serverInfo?: string;
}

interface Connection {
    status: McpServerStatus;
    error?: string;
    client?: McpClient;
    connecting?: Promise<McpClient>;
}

/** One local command for the person to confirm. */
export interface CommandToConfirm {
    readonly name: string;
    readonly commandLine: string;
    /** Names only: their values are secrets and are not shown. */
    readonly envNames: readonly string[];
}

export interface McpRegistryOptions {
    readonly store: JsonKeyValueStore;
    readonly vault: KeyVault;
    /** Asks the person, in one native dialog, before new or changed local commands are saved; resolves true to go on. */
    confirmCommands(servers: readonly CommandToConfirm[]): Promise<boolean>;
    /** Where stdio servers start, and their environment. */
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    readonly spawn?: SpawnProcess;
    readonly fetch?: Fetch;
    /** Builds the transport; tests replace it. */
    readonly transport?: (server: StoredServer, token: () => string | undefined, env: Readonly<Record<string, string>>, log: McpLog) => McpTransport;
    /** Time source for the test timings; tests replace it. */
    readonly now?: () => number;
}

export class McpRegistry {
    private readonly options: McpRegistryOptions;
    private readonly connections = new Map<string, Connection>();
    private readonly logs = new Map<string, McpLog>();

    constructor(options: McpRegistryOptions) {
        this.options = options;
    }

    list(): readonly McpServerView[] {
        return this.stored().map((server) => this.view(server));
    }

    async save(input: unknown, id?: unknown): Promise<McpServerView> {
        const servers = this.stored();
        const existing = id === undefined || id === null ? undefined : servers.find((server) => server.id === id);
        if (id !== undefined && id !== null && !existing) {
            throw new Error('Unknown MCP server.');
        }
        if (!existing && servers.length >= MAX_SERVERS) {
            throw new Error(`At most ${MAX_SERVERS} MCP servers.`);
        }
        const parsed = parseInput(input);
        const envNames = parsed.env === undefined ? (existing?.transport === 'stdio' ? existing.envNames : []) : Object.keys(parsed.env);
        if (parsed.transport === 'stdio' && (!existing || existing.transport !== 'stdio' || commandLine(existing) !== commandLine(parsed) || !sameNames(existing.envNames, envNames))) {
            const confirmed = await this.options.confirmCommands([{ name: parsed.name, commandLine: commandLine(parsed), envNames }]);
            if (!confirmed) {
                throw new Error('Cancelled: the command was not approved.');
            }
        }
        const serverId = existing?.id ?? randomUUID();
        const catalogId = parsed.catalogId ?? existing?.catalogId;
        const sameEndpoint = existing !== undefined && existing.transport === parsed.transport && commandLine(existing) === commandLine(parsed) && existing.url === parsed.url;
        const server: StoredServer = {
            id: serverId,
            name: parsed.name,
            slug: uniqueSlug(parsed.name, this.stored().filter((other) => other.id !== serverId)),
            transport: parsed.transport,
            command: parsed.command,
            args: parsed.args,
            url: parsed.url,
            enabled: parsed.enabled,
            tools: sameEndpoint ? existing.tools : [],
            envNames: parsed.transport === 'stdio' ? envNames : [],
            disabledTools: sameEndpoint ? existing.disabledTools : [],
            ...(catalogId ? { catalogId } : {}),
            ...(sameEndpoint && existing.serverInfo ? { serverInfo: existing.serverInfo } : {}),
        };
        await this.storeSecrets(server, existing, parsed.token, parsed.env);
        // Read again: while the person looked at the dialog, another server may have listed its tools or been added.
        const latest = this.stored();
        await this.write(existing ? latest.map((other) => (other.id === serverId ? server : other)) : [...latest, server]);
        await this.disconnect(serverId);
        return server.enabled ? this.refresh(serverId) : this.view(server);
    }

    async remove(id: unknown): Promise<void> {
        const servers = this.stored();
        const server = servers.find((candidate) => candidate.id === id);
        if (!server) {
            return;
        }
        await this.disconnect(server.id);
        this.connections.delete(server.id);
        this.logs.delete(server.id);
        await this.options.vault.delete(`mcp:${server.id}`);
        for (const name of server.envNames) {
            await this.options.vault.delete(envKey(server.id, name));
        }
        await this.write(this.stored().filter((other) => other.id !== server.id));
    }

    /** Reconnects and lists the tools again; a failure is shown on the server, not thrown. */
    async refresh(id: unknown): Promise<McpServerView> {
        const server = this.find(id);
        await this.disconnect(server.id);
        if (!server.enabled) {
            return this.view(server);
        }
        await this.connectAndList(server);
        return this.view(this.find(server.id));
    }

    /**
     * #710 "Test connection": connects afresh, lists the tools and times it.
     * The person asked for it, so a server that is off is tested too, and
     * closed again afterwards.
     */
    async test(id: unknown): Promise<McpTestResult> {
        const server = this.find(id);
        await this.disconnect(server.id);
        const now = this.options.now ?? (() => performance.now());
        const started = now();
        const failure = await this.connectAndList(server);
        const ms = Math.max(0, Math.round(now() - started));
        const latest = this.find(server.id);
        if (!latest.enabled) {
            // A server that is off does not stay running; a failure stays on its card.
            await this.disconnect(server.id);
            const connection = this.connections.get(server.id);
            if (failure !== null && connection) {
                connection.status = 'error';
                connection.error = messageOf(failure).slice(0, 500);
            }
        }
        const view = this.view(latest);
        if (failure !== null) {
            return { ok: false, toolCount: 0, ms, error: messageOf(failure), server: view };
        }
        return { ok: true, toolCount: latest.tools.length, ms, ...(latest.serverInfo ? { serverInfo: latest.serverInfo } : {}), server: view };
    }

    /** #710: turns one tool, or all of them (`tool` null), on or off for agents. */
    async setToolEnabled(id: unknown, tool: unknown, enabled: unknown): Promise<McpServerView> {
        const server = this.find(id);
        if (typeof enabled !== 'boolean' || (tool !== null && (typeof tool !== 'string' || !tool || tool.length > 256))) {
            throw new Error('Invalid tool switch.');
        }
        let disabled: string[];
        if (tool === null) {
            disabled = enabled ? [] : server.tools.map((candidate) => candidate.name);
        } else {
            const others = server.disabledTools.filter((name) => name !== tool);
            disabled = enabled ? others : [...others, tool];
        }
        const latest = this.stored();
        await this.write(latest.map((other) => (other.id === server.id ? { ...other, disabledTools: disabled.slice(0, 1024) } : other)));
        return this.view(this.find(server.id));
    }

    /** #710: the recent stderr and connection notes of a server. */
    log(id: unknown): McpServerLog {
        const server = this.find(id);
        const log = this.logs.get(server.id);
        return log ? { text: log.text(), lineCount: log.lineCount, truncated: log.truncated } : { text: '', lineCount: 0, truncated: false };
    }

    /** #709: what a pasted configuration would add, without any env value or token. */
    previewImport(json: unknown): McpImportPreview {
        const result = parseMcpConfig(importText(json), this.stored().map((server) => ({ name: server.name, command: server.command, args: server.args, url: server.url })));
        return {
            format: result.format,
            ...(result.error ? { error: result.error } : {}),
            entries: result.entries.map((entry) => {
                const check = checkImport(entry);
                const refusal = !check.ok && entry.importable
                    ? [{ code: check.code, severity: 'error' as const, message: check.reason, ...(check.subject ? { subject: check.subject } : {}) }]
                    : [];
                const server = entry.server;
                return {
                    key: entry.key,
                    name: check.ok ? check.parsed.name : server?.name ?? entry.key,
                    transport: server?.transport ?? null,
                    target: check.ok ? (check.parsed.transport === 'stdio' ? commandLine(check.parsed) : check.parsed.url) : server ? (server.transport === 'stdio' ? commandLine(server) : server.url) : '',
                    envNames: check.ok ? check.envNames : server ? Object.keys(server.env) : [],
                    hasToken: server?.token !== undefined,
                    enabled: server?.enabled ?? true,
                    importable: check.ok,
                    ...(entry.duplicateOf ? { duplicateOf: entry.duplicateOf } : {}),
                    problems: [...refusal, ...entry.problems.map((problem) => ({ code: problem.code, severity: problem.severity, message: problem.message, ...(problem.subject ? { subject: problem.subject } : {}) }))],
                };
            }),
        };
    }

    /**
     * #709: adds the chosen entries of a pasted configuration. The text is
     * parsed again here (the page is not trusted with what it previewed);
     * every local command is confirmed in one native dialog, then each server
     * is stored with its secrets in the vault and connected.
     */
    async importServers(json: unknown, keys: unknown): Promise<McpImportOutcome> {
        if (!Array.isArray(keys) || keys.some((key) => typeof key !== 'string')) {
            throw new Error('Invalid selection.');
        }
        const wanted = new Set(keys as string[]);
        const servers = this.stored();
        const result = parseMcpConfig(importText(json), servers.map((server) => ({ name: server.name, command: server.command, args: server.args, url: server.url })));
        if (result.error) {
            throw new Error(result.error);
        }
        const skipped: McpImportSkip[] = [];
        const chosen: { key: string; parsed: ParsedInput; envNames: string[] }[] = [];
        for (const entry of result.entries) {
            if (!wanted.has(entry.key)) {
                continue;
            }
            const check = checkImport(entry);
            if (!check.ok) {
                skipped.push({ key: entry.key, code: check.code, reason: check.reason, ...(check.subject ? { subject: check.subject } : {}) });
                continue;
            }
            chosen.push({ key: entry.key, parsed: check.parsed, envNames: check.envNames });
        }
        const room = MAX_SERVERS - servers.length;
        for (const extra of chosen.splice(Math.max(0, room))) {
            skipped.push({ key: extra.key, code: 'server-limit', reason: `At most ${MAX_SERVERS} MCP servers.` });
        }
        // The confirmed command lines are built from the very servers stored below.
        const commands = chosen.filter((item) => item.parsed.transport === 'stdio')
            .map((item) => ({ name: item.parsed.name, commandLine: commandLine(item.parsed), envNames: item.envNames }));
        if (commands.length > 0 && !await this.options.confirmCommands(commands)) {
            return { imported: [], skipped, cancelled: true };
        }
        const added: StoredServer[] = [];
        for (const item of chosen) {
            const parsed = item.parsed;
            const server: StoredServer = {
                id: randomUUID(),
                name: parsed.name,
                slug: uniqueSlug(parsed.name, [...this.stored(), ...added]),
                transport: parsed.transport,
                command: parsed.command,
                args: parsed.args,
                url: parsed.url,
                enabled: parsed.enabled,
                tools: [],
                envNames: item.envNames,
                disabledTools: [],
            };
            await this.storeSecrets(server, undefined, parsed.token, parsed.env);
            added.push(server);
        }
        await this.write([...this.stored(), ...added]);
        const imported = await Promise.all(added.map((server) => (server.enabled ? this.refresh(server.id) : Promise.resolve(this.view(server)))));
        return { imported, skipped };
    }

    /**
     * #824: the person's servers as a coding agent's picker shows them: which
     * are on for it (`chosen`, in that order) and which it cannot take. No
     * secret: values are only read by `acpServers`, when a chat starts.
     */
    agentViews(chosen: readonly string[], capabilities: AgentMcpCapabilities | null): AgentMcpServerView[] {
        return this.stored().map((server) => {
            const reason = unsupportedReason(server.transport, capabilities);
            return {
                id: server.id,
                name: server.name,
                transport: server.transport,
                target: server.transport === 'stdio' ? commandLine(server) : server.url,
                ...(server.catalogId ? { catalogId: server.catalogId } : {}),
                chosen: chosen.includes(server.id),
                ...(reason ? { unsupported: reason } : {}),
                disabledTools: server.disabledTools.length,
            };
        });
    }

    /**
     * #824: the chosen servers as ACP `McpServer`s for `session/new`, with the
     * env values and bearer tokens read from the vault here, in the main
     * process. A server the agent cannot take (remote, without
     * `mcpCapabilities.http`) or that no longer exists is skipped and named.
     * Each command line was confirmed natively when it was saved; the agent
     * starts it, with the agent's own permissions.
     */
    acpServers(chosen: readonly string[], capabilities: AgentMcpCapabilities, taken: readonly string[] = []): { specs: McpServer[]; skipped: { id: string; name: string; reason: AgentMcpUnsupported | 'missing' }[] } {
        const servers = this.stored();
        const specs: McpServer[] = [];
        const skipped: { id: string; name: string; reason: AgentMcpUnsupported | 'missing' }[] = [];
        const names = [...taken];
        for (const id of chosen) {
            const server = servers.find((candidate) => candidate.id === id);
            if (!server) {
                skipped.push({ id, name: id, reason: 'missing' });
                continue;
            }
            const name = acpServerName(server.slug, names);
            const result = acpServerSpec(server, {
                env: server.transport === 'stdio' ? this.envOf(server) : {},
                token: server.transport === 'http' ? this.options.vault.get(`mcp:${server.id}`) : undefined,
            }, capabilities, name);
            if (result.ok) {
                names.push(name);
                specs.push(result.spec);
            } else {
                skipped.push({ id, name: server.name, reason: result.reason });
            }
        }
        return { specs, skipped };
    }

    /** The tools of every enabled server, as agent tools; turned-off tools are left out. */
    tools(): readonly AgentTool[] {
        const result: AgentTool[] = [];
        for (const server of this.stored()) {
            if (server.enabled) {
                for (const tool of server.tools) {
                    if (!server.disabledTools.includes(tool.name)) {
                        result.push(this.agentTool(server, tool));
                    }
                }
            }
        }
        return result;
    }

    /** Stops every server process and closes every connection (on quit). */
    async closeAll(): Promise<void> {
        await Promise.all([...this.connections.keys()].map((id) => this.disconnect(id)));
    }

    private find(id: unknown): StoredServer {
        const server = this.stored().find((candidate) => candidate.id === id);
        if (!server) {
            throw new Error('Unknown MCP server.');
        }
        return server;
    }

    /** Connects and stores the tool list; returns the failure (also shown on the server), or null. */
    private async connectAndList(server: StoredServer): Promise<unknown> {
        try {
            const client = await this.client(server);
            const tools = await client.listTools();
            const latest = this.stored();
            await this.write(latest.map((other) => (other.id === server.id ? { ...other, tools, ...(client.serverInfo ? { serverInfo: client.serverInfo } : {}) } : other)));
            this.logOf(server.id).note(`Connected${client.serverInfo ? ` to ${client.serverInfo}` : ''}: ${tools.length} tool${tools.length === 1 ? '' : 's'}.`);
            return null;
        } catch (failure) {
            this.setFailed(server.id, failure);
            return failure;
        }
    }

    private async storeSecrets(server: StoredServer, existing: StoredServer | undefined, token: string | undefined, env: Readonly<Record<string, string | null>> | undefined): Promise<void> {
        const vault = this.options.vault;
        if (server.transport === 'http') {
            if (token !== undefined) {
                await vault.set(`mcp:${server.id}`, token);
            }
        } else {
            await vault.delete(`mcp:${server.id}`);
        }
        const keep = new Set(server.envNames);
        for (const name of existing?.envNames ?? []) {
            if (!keep.has(name)) {
                await vault.delete(envKey(server.id, name));
            }
        }
        if (server.transport === 'stdio' && env) {
            for (const [name, value] of Object.entries(env)) {
                if (typeof value === 'string') {
                    await vault.set(envKey(server.id, name), value);
                }
            }
        }
    }

    private agentTool(server: StoredServer, tool: McpToolDescription): AgentTool {
        const target = server.transport === 'stdio' ? commandLine(server) : server.url;
        return {
            name: agentToolName(server.slug, tool.name),
            title: `${tool.title ?? tool.name} (${server.name})`,
            description: `[MCP server "${server.name}"] ${tool.description}`.slice(0, 1024),
            risk: 'network',
            parameters: { type: 'object', properties: {}, ...tool.inputSchema },
            preview: (args) => ({
                summary: `${server.name}: ${tool.name}`,
                detail: clip(`MCP server "${server.name}" (${target})\ntool: ${tool.name}\n\narguments:\n${JSON.stringify(args, null, 2)}`, MAX_TEXT),
            }),
            run: async (args, context) => {
                const current = this.stored().find((candidate) => candidate.id === server.id);
                if (!current || !current.enabled) {
                    throw new Error(`The MCP server "${server.name}" was removed or turned off.`);
                }
                if (current.disabledTools.includes(tool.name)) {
                    throw new Error(`The tool ${tool.name} of "${server.name}" is turned off.`);
                }
                try {
                    const call = async (): Promise<string> => clip(await (await this.client(current)).callTool(tool.name, args, context.signal));
                    // A server that forgot the session did not run the tool: it is asked again in a new one.
                    return await call().catch((failure: unknown) => (messageOf(failure) === SESSION_ENDED ? call() : Promise.reject(failure)));
                } catch (failure) {
                    if (this.connections.get(server.id)?.client?.closed) {
                        this.setFailed(server.id, failure);
                    }
                    throw failure;
                }
            },
        };
    }

    /** The values of a server's environment variables that have one (an unset one is inherited, not blanked). */
    private envOf(server: StoredServer): Record<string, string> {
        const env: Record<string, string> = {};
        for (const name of server.envNames) {
            const value = this.options.vault.get(envKey(server.id, name));
            if (value !== undefined) {
                env[name] = value;
            }
        }
        return env;
    }

    private logOf(id: string): McpLog {
        let log = this.logs.get(id);
        if (!log) {
            log = new McpLog();
            this.logs.set(id, log);
        }
        return log;
    }

    /** The open connection, or a new one. */
    private client(server: StoredServer): Promise<McpClient> {
        const connection = this.connections.get(server.id) ?? { status: 'stopped' };
        this.connections.set(server.id, connection);
        if (connection.client && !connection.client.closed) {
            return Promise.resolve(connection.client);
        }
        if (connection.connecting) {
            return connection.connecting;
        }
        connection.status = 'connecting';
        delete connection.error;
        const token = (): string | undefined => this.options.vault.get(`mcp:${server.id}`);
        const log = this.logOf(server.id);
        const secrets = server.transport === 'stdio' ? this.envOf(server) : {};
        log.note(server.transport === 'stdio'
            ? `Starting: ${commandLine(server)}${server.envNames.length > 0 ? ` (env: ${server.envNames.join(', ')})` : ''}`
            : `Connecting to ${server.url}`);
        const transport = this.options.transport?.(server, token, secrets, log) ?? (server.transport === 'stdio'
            ? stdioTransport(server.command, server.args, {
                cwd: this.options.cwd,
                env: { ...this.options.env, ...secrets },
                onStderr: (chunk) => log.write(chunk),
                ...(this.options.spawn ? { spawn: this.options.spawn } : {}),
            })
            : httpTransport(server.url, token, this.options.fetch));
        const client = new McpClient(transport);
        connection.connecting = client.connect().then(() => {
            connection.client = client;
            connection.status = 'ready';
            return client;
        }, async (failure: unknown) => {
            await client.close();
            throw failure;
        }).finally(() => {
            delete connection.connecting;
        });
        return connection.connecting;
    }

    private setFailed(id: string, failure: unknown): void {
        const connection = this.connections.get(id) ?? { status: 'error' };
        connection.status = 'error';
        connection.error = messageOf(failure).slice(0, 500);
        this.connections.set(id, connection);
        this.logOf(id).note(`Failed: ${connection.error}`);
    }

    private async disconnect(id: string): Promise<void> {
        const connection = this.connections.get(id);
        if (!connection) {
            return;
        }
        const client = connection.client ?? await connection.connecting?.catch(() => undefined);
        delete connection.client;
        connection.status = 'stopped';
        delete connection.error;
        if (client && !client.closed) {
            this.logs.get(id)?.note('Stopped.');
        }
        await client?.close();
    }

    private view(server: StoredServer): McpServerView {
        const connection = this.connections.get(server.id);
        const status: McpServerStatus = connection?.client?.closed && connection.status === 'ready' ? 'stopped' : connection?.status ?? 'stopped';
        const disabled = new Set(server.disabledTools);
        const tools: McpToolView[] = server.tools.map((tool) => {
            const agentTool = this.agentTool(server, tool);
            return { name: agentTool.name, toolName: tool.name, title: agentTool.title, description: tool.description, risk: agentTool.risk, enabled: !disabled.has(tool.name) };
        });
        const env: McpEnvView[] = server.envNames.map((name) => ({ name, set: this.options.vault.storageOf(envKey(server.id, name)) !== 'none' }));
        return {
            id: server.id,
            name: server.name,
            transport: server.transport,
            command: server.command,
            args: server.args,
            url: server.url,
            hasToken: this.options.vault.storageOf(`mcp:${server.id}`) !== 'none',
            env,
            ...(server.catalogId ? { catalogId: server.catalogId } : {}),
            enabled: server.enabled,
            status,
            ...(connection?.error ? { error: connection.error } : {}),
            ...(server.serverInfo ? { serverInfo: server.serverInfo } : {}),
            tools,
        };
    }

    private stored(): readonly StoredServer[] {
        const value = this.options.store.get<unknown>(KEY, []);
        return Array.isArray(value) ? value.filter(isStored).map(normalize) : [];
    }

    private write(servers: readonly StoredServer[]): Promise<void> {
        return this.options.store.update(KEY, servers);
    }
}

/** The exact command line the person approves. */
export function commandLine(server: { readonly command: string; readonly args: readonly string[] }): string {
    return [server.command, ...server.args].map((part) => (/[\s"']/.test(part) || !part ? JSON.stringify(part) : part)).join(' ');
}

/** `mcp__<server>__<tool>` within the providers' 64-character name rule. */
export function agentToolName(slug: string, tool: string): string {
    const name = `mcp__${slug}__${tool.replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 64);
    return TOOL_NAME.test(name) ? name : `mcp__${slug}__tool`;
}

/** Whether an environment variable may be set on a local server (#710). */
export function isAllowedEnvName(name: string): boolean {
    return ENV_NAME.test(name) && !UNSAFE_ENV.test(name);
}

function envKey(id: string, name: string): string {
    return `mcp-env:${id}:${name}`;
}

function messageOf(failure: unknown): string {
    return errorText(failure);
}

function sameNames(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
}

function importText(json: unknown): string {
    if (typeof json !== 'string') {
        throw new Error('Paste the configuration as text.');
    }
    if (json.length > MAX_IMPORT_TEXT) {
        throw new Error('The configuration is too large (over 256 KB).');
    }
    return json;
}

function uniqueSlug(name: string, others: readonly StoredServer[]): string {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'server';
    const taken = new Set(others.map((server) => server.slug));
    let slug = base;
    for (let index = 2; taken.has(slug); index++) {
        slug = `${base}-${index}`;
    }
    return slug;
}

interface ParsedInput {
    readonly name: string;
    readonly transport: TransportKind;
    readonly command: string;
    readonly args: readonly string[];
    readonly url: string;
    readonly token?: string;
    readonly env?: Readonly<Record<string, string | null>>;
    readonly catalogId?: string;
    readonly enabled: boolean;
}

/** A refused server field, with a stable code the page translates (the message stays for logs and the form). */
export class McpInputError extends Error {
    readonly code: string;
    readonly subject: string | undefined;

    constructor(code: string, message: string, subject?: string) {
        super(message);
        this.name = 'McpInputError';
        this.code = code;
        this.subject = subject;
    }
}

type ImportCheck =
    | { readonly ok: true; readonly parsed: ParsedInput; readonly envNames: string[] }
    | { readonly ok: false; readonly code: string; readonly reason: string; readonly subject?: string };

/**
 * #709 review: an imported entry goes through the very validation a manual
 * save does (`parseInput`), so the command line the person confirms is built
 * from the server that is then stored: nothing is clipped after approval.
 * The preview runs the same check, so it never offers what the import refuses.
 */
function checkImport(entry: McpImportEntry): ImportCheck {
    const source = entry.server;
    if (!entry.importable || !source) {
        const problem = entry.problems.find((candidate) => candidate.severity === 'error' || candidate.code === 'duplicate');
        return { ok: false, code: problem?.code ?? 'invalid-entry', reason: problem?.message ?? 'Cannot be imported.', ...(problem?.subject ? { subject: problem.subject } : {}) };
    }
    try {
        const parsed = parseInput({
            name: source.name.trim().slice(0, 60),
            transport: source.transport,
            enabled: source.enabled,
            ...(source.transport === 'stdio' ? { command: source.command, args: source.args, env: source.env } : { url: source.url, ...(source.token !== undefined ? { token: source.token } : {}) }),
        });
        return { ok: true, parsed, envNames: parsed.env ? Object.keys(parsed.env) : [] };
    } catch (failure) {
        if (failure instanceof McpInputError) {
            return { ok: false, code: failure.code, reason: failure.message, ...(failure.subject ? { subject: failure.subject } : {}) };
        }
        throw failure;
    }
}

function parseInput(input: unknown): ParsedInput {
    if (!input || typeof input !== 'object') {
        throw new McpInputError('invalid', 'Invalid MCP server.');
    }
    const record = input as Partial<Record<keyof McpServerInput, unknown>>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!name || name.length > 60) {
        throw new McpInputError('name', 'Give the server a name (up to 60 characters).');
    }
    const transport = record.transport;
    if (transport !== 'stdio' && transport !== 'http') {
        throw new McpInputError('transport', 'Invalid transport.');
    }
    const enabled = record.enabled !== false;
    const catalogId = typeof record.catalogId === 'string' && /^[a-z0-9-]{1,40}$/.test(record.catalogId) ? record.catalogId : undefined;
    const token = typeof record.token === 'string' ? record.token.trim().slice(0, 4096) : undefined;
    if (transport === 'stdio') {
        const command = typeof record.command === 'string' ? record.command.trim() : '';
        const args = record.args ?? [];
        if (!command || command.length > MAX_TEXT || command.includes('\0')) {
            throw new McpInputError('command', 'Give the command that starts the server, e.g. npx.');
        }
        if (!Array.isArray(args) || args.length > MAX_ARGS || args.some((arg) => typeof arg !== 'string' || arg.length > MAX_TEXT || arg.includes('\0'))) {
            throw new McpInputError('args', `Invalid arguments: at most ${MAX_ARGS}, each up to ${MAX_TEXT} characters.`);
        }
        const env = parseEnv(record.env);
        return { name, transport, command, args: args as string[], url: '', ...(env !== undefined ? { env } : {}), ...(catalogId ? { catalogId } : {}), enabled };
    }
    const url = typeof record.url === 'string' ? record.url.trim() : '';
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        throw new McpInputError('url', 'Give the server URL, e.g. https://example.com/mcp.');
    }
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback(parsed.hostname))) {
        throw new McpInputError('url-scheme', 'The URL must be https (plain http only on this computer).');
    }
    if (parsed.username || parsed.password) {
        throw new McpInputError('url-credentials', 'Put the token in its own field, not in the URL.');
    }
    return { name, transport, command: '', args: [], url: parsed.toString(), ...(token !== undefined ? { token } : {}), ...(catalogId ? { catalogId } : {}), enabled };
}

function parseEnv(value: unknown): Readonly<Record<string, string | null>> | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new McpInputError('env', 'Invalid environment variables.');
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > MAX_ENV) {
        throw new McpInputError('env-count', `At most ${MAX_ENV} environment variables.`);
    }
    const env: Record<string, string | null> = {};
    for (const [name, raw] of entries) {
        if (!ENV_NAME.test(name)) {
            throw new McpInputError('env-name', `"${name.slice(0, 40)}" is not a valid environment variable name (letters, digits and _, not starting with a digit).`, name.slice(0, 40));
        }
        if (UNSAFE_ENV.test(name)) {
            throw new McpInputError('env-unsafe', `${name} cannot be set: it changes what the command runs.`, name);
        }
        if (raw !== null && (typeof raw !== 'string' || raw.length > MAX_ENV_VALUE || raw.includes('\0'))) {
            throw new McpInputError('env-value', `Invalid value for ${name}.`, name);
        }
        env[name] = raw as string | null;
    }
    return env;
}

function isLoopback(host: string): boolean {
    return host === 'localhost' || host === '[::1]' || /^127\./.test(host);
}

function isStored(value: unknown): value is StoredServer {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const record = value as Record<string, unknown>;
    return typeof record['id'] === 'string' && typeof record['name'] === 'string' && typeof record['slug'] === 'string'
        && (record['transport'] === 'stdio' || record['transport'] === 'http') && typeof record['command'] === 'string'
        && Array.isArray(record['args']) && typeof record['url'] === 'string' && typeof record['enabled'] === 'boolean' && Array.isArray(record['tools']);
}

/** Servers saved before #710 have no env names or tool switches. */
function normalize(server: StoredServer): StoredServer {
    const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
    return { ...server, envNames: strings(server.envNames).filter((name) => ENV_NAME.test(name)), disabledTools: strings(server.disabledTools) };
}
