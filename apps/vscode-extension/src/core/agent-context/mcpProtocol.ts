/**
 * A minimal Model Context Protocol server (#632): JSON-RPC 2.0 with the
 * `initialize`, `ping`, `tools/list` and `tools/call` methods, over any
 * transport that moves whole JSON messages. Written here rather than taken
 * from `@modelcontextprotocol/sdk` so the extension ships the server with no
 * new runtime dependency (the SDK and zod are ~4 MB and not in the
 * extension's tree). It speaks the same wire format: the SDK's own client
 * drives it unchanged (docs/agents/code-xr-mcp.md, "Interoperability").
 *
 * Tools, plus read-only resources when a host registers some (#1106: the
 * `ui://` view of the MCP Apps extension). No prompts, sampling or
 * subscriptions, so the server never sends a request of its own and holds no
 * state between calls beyond what the client said in `initialize`.
 */

import { asRecord } from '../common/jsonRecord';

export const LATEST_PROTOCOL_VERSION = '2025-06-18';
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export const JSONRPC_PARSE_ERROR = -32700;
export const JSONRPC_INVALID_REQUEST = -32600;
export const JSONRPC_METHOD_NOT_FOUND = -32601;
export const JSONRPC_INVALID_PARAMS = -32602;
export const JSONRPC_INTERNAL_ERROR = -32603;

export type JsonRpcId = string | number;

export interface JsonRpcMessage {
    readonly jsonrpc: '2.0';
    readonly id?: JsonRpcId | null;
    readonly method?: string;
    readonly params?: unknown;
    readonly result?: unknown;
    readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown };
}

/** Moves whole messages; the stdio one frames them as newline-delimited JSON. */
export interface McpTransport {
    send(message: JsonRpcMessage): Promise<void>;
    /** Registers the receiver (one per transport). */
    onMessage(handler: (message: unknown) => void): void;
    close(): Promise<void>;
}

export interface McpToolAnnotations {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint?: boolean;
}

export interface McpTool {
    readonly name: string;
    readonly title?: string;
    readonly description: string;
    readonly inputSchema: { readonly type: 'object'; readonly properties: Readonly<Record<string, unknown>>; readonly required?: readonly string[] };
    readonly annotations?: McpToolAnnotations;
    /** Extension metadata, e.g. `{ ui: { resourceUri: 'ui://…' } }` for an MCP App view (#1106). */
    readonly _meta?: Readonly<Record<string, unknown>>;
}

export interface McpToolResult {
    readonly content: ReadonlyArray<{ readonly type: 'text'; readonly text: string }>;
    /** Machine-readable result; an MCP App view receives it with the tool result (#1106). */
    readonly structuredContent?: Readonly<Record<string, unknown>>;
    readonly isError?: boolean;
}

/** A read-only resource the server offers (#1106: the MCP App view of the Agent Kit). */
export interface McpResource {
    readonly uri: string;
    readonly name: string;
    readonly title?: string;
    readonly description?: string;
    readonly mimeType: string;
    readonly _meta?: Readonly<Record<string, unknown>>;
    /** The resource's text, read on every `resources/read`. */
    read(): Promise<string>;
}

export interface McpServerInfo {
    readonly name: string;
    readonly title?: string;
    readonly version: string;
    readonly instructions?: string;
}

export interface McpToolHandler {
    readonly tool: McpTool;
    call(args: Record<string, unknown>): Promise<McpToolResult>;
}

class RpcError extends Error {
    public readonly code: number;

    public constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

function typeProblem(key: string, value: unknown, type: string | undefined): string | null {
    if (type === 'string' && typeof value !== 'string') {
        return `Argument "${key}" must be a string.`;
    }
    if (type === 'integer' && !(typeof value === 'number' && Number.isInteger(value))) {
        return `Argument "${key}" must be an integer.`;
    }
    if (type === 'boolean' && typeof value !== 'boolean') {
        return `Argument "${key}" must be true or false.`;
    }
    return null;
}

function argumentProblem(key: string, value: unknown, property: { type?: string; enum?: readonly string[] } | undefined): string | null {
    if (!property || value === undefined || value === null) {
        return null;
    }
    const wrongType = typeProblem(key, value, property.type);
    if (wrongType) {
        return wrongType;
    }
    return property.enum && !property.enum.includes(String(value)) ? `Argument "${key}" must be one of ${property.enum.join(', ')}.` : null;
}

/** Checks `args` against a tool's flat schema (strings, integers, enums, required); the message names the argument. */
export function validateArguments(schema: McpTool['inputSchema'], args: Record<string, unknown>): string | null {
    const missing = (schema.required ?? []).find((key) => args[key] === undefined || args[key] === null || args[key] === '');
    if (missing) {
        return `Missing argument "${missing}".`;
    }
    for (const [key, value] of Object.entries(args)) {
        const problem = argumentProblem(key, value, schema.properties[key] as { type?: string; enum?: readonly string[] } | undefined);
        if (problem) {
            return problem;
        }
    }
    return null;
}

function describeResource(resource: McpResource): Record<string, unknown> {
    const { uri, name, title, description, mimeType, _meta } = resource;
    return { uri, name, mimeType, ...(title ? { title } : {}), ...(description ? { description } : {}), ...(_meta ? { _meta } : {}) };
}

function isJsonRpc(message: unknown): message is JsonRpcMessage {
    return !!message && typeof message === 'object' && (message as JsonRpcMessage).jsonrpc === '2.0';
}

function errorOf(error: unknown): { code: number; message: string } {
    return { code: error instanceof RpcError ? error.code : JSONRPC_INTERNAL_ERROR, message: error instanceof Error ? error.message : String(error) };
}

/**
 * The MCP resources methods. Built from the namespace so the packaging suites,
 * which read every quoted `resources/...` string as a file under the shipped
 * resources/ folder, do not take a JSON-RPC method name for a missing asset.
 */
const RESOURCES_NAMESPACE = 'resources';
const RESOURCE_METHODS = {
    list: `${RESOURCES_NAMESPACE}/list`,
    templates: `${RESOURCES_NAMESPACE}/templates/list`,
    read: `${RESOURCES_NAMESPACE}/read`,
} as const;

/** `initialize`'s clientInfo, when it names the client. */
function clientInfoOf(value: unknown): { readonly name: string; readonly version: string | null } | null {
    const info = value && typeof value === 'object' ? value as { name?: unknown; version?: unknown } : null;
    if (!info || typeof info.name !== 'string') {
        return null;
    }
    return { name: info.name, version: typeof info.version === 'string' ? info.version : null };
}

export class McpToolServer {
    private readonly info: McpServerInfo;
    private readonly handlers = new Map<string, McpToolHandler>();
    private readonly resources = new Map<string, McpResource>();
    private transport: McpTransport | null = null;
    private clientCapabilitiesSeen: Readonly<Record<string, unknown>> = {};
    private clientInfoSeen: { readonly name: string; readonly version: string | null } | null = null;

    public constructor(info: McpServerInfo, handlers: readonly McpToolHandler[], resources: readonly McpResource[] = []) {
        this.info = info;
        for (const handler of handlers) {
            this.handlers.set(handler.tool.name, handler);
        }
        for (const resource of resources) {
            this.resources.set(resource.uri, resource);
        }
    }

    /** What the client declared in `initialize` (`{}` before it): e.g. `extensions['io.modelcontextprotocol/ui']`. */
    public clientCapabilities(): Readonly<Record<string, unknown>> {
        return this.clientCapabilitiesSeen;
    }

    /** Who the client said it is in `initialize` (`claude-code`, `codex-mcp-client`…), null before it. */
    public clientInfo(): { readonly name: string; readonly version: string | null } | null {
        return this.clientInfoSeen;
    }

    public async connect(transport: McpTransport): Promise<void> {
        this.transport = transport;
        transport.onMessage((message) => {
            // The client may be gone by the time there is an answer: the host closes, and that has to finish (#1332).
            void this.handle(message).then((reply) => (reply ? transport.send(reply) : undefined)).catch(() => undefined);
        });
    }

    public async close(): Promise<void> {
        await this.transport?.close();
        this.transport = null;
    }

    /** The reply to one incoming message, or null for a notification or a response. */
    public async handle(message: unknown): Promise<JsonRpcMessage | null> {
        if (!isJsonRpc(message)) {
            return { jsonrpc: '2.0', id: null, error: { code: JSONRPC_INVALID_REQUEST, message: 'Not a JSON-RPC 2.0 message.' } };
        }
        if (typeof message.method !== 'string') {
            return null;
        }
        const id = message.id ?? null;
        try {
            const result = await this.dispatch(message.method, message.params);
            return id === null ? null : { jsonrpc: '2.0', id, result };
        } catch (error) {
            return id === null ? null : { jsonrpc: '2.0', id, error: errorOf(error) };
        }
    }

    private initializeResult(params: Record<string, unknown>): Record<string, unknown> {
        const asked = typeof params['protocolVersion'] === 'string' ? params['protocolVersion'] : '';
        const capabilities = params['capabilities'];
        this.clientCapabilitiesSeen = asRecord(capabilities) ?? {};
        this.clientInfoSeen = clientInfoOf(params['clientInfo']);
        return {
            protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false }, ...(this.resources.size ? { resources: { listChanged: false } } : {}) },
            serverInfo: { name: this.info.name, version: this.info.version, ...(this.info.title ? { title: this.info.title } : {}) },
            ...(this.info.instructions ? { instructions: this.info.instructions } : {}),
        };
    }

    private async dispatch(method: string, params: unknown): Promise<unknown> {
        const record = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
        const methods: Record<string, () => unknown> = {
            'initialize': () => this.initializeResult(record),
            'ping': () => ({}),
            'tools/list': () => ({ tools: [...this.handlers.values()].map((handler) => handler.tool) }),
            'tools/call': () => this.callTool(record),
            // Without resources the methods do not exist, as before #1106.
            ...(this.resources.size ? {
                [RESOURCE_METHODS.list]: () => ({ resources: [...this.resources.values()].map(describeResource) }),
                [RESOURCE_METHODS.templates]: () => ({ resourceTemplates: [] }),
                [RESOURCE_METHODS.read]: () => this.readResource(record),
            } : {}),
        };
        const run = Object.prototype.hasOwnProperty.call(methods, method) ? methods[method] : undefined;
        if (run) {
            return run();
        }
        if (method.startsWith('notifications/')) {
            return {};
        }
        throw new RpcError(JSONRPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
    }

    private async readResource(params: Record<string, unknown>): Promise<unknown> {
        const uri = params['uri'];
        const resource = typeof uri === 'string' ? this.resources.get(uri) : undefined;
        if (!resource) {
            throw new RpcError(JSONRPC_INVALID_PARAMS, `Unknown resource: ${String(uri)}`);
        }
        const text = await resource.read();
        return { contents: [{ uri: resource.uri, mimeType: resource.mimeType, text, ...(resource._meta ? { _meta: resource._meta } : {}) }] };
    }

    private async callTool(params: Record<string, unknown>): Promise<McpToolResult> {
        const name = params['name'];
        const handler = typeof name === 'string' ? this.handlers.get(name) : undefined;
        if (!handler) {
            throw new RpcError(JSONRPC_INVALID_PARAMS, `Unknown tool: ${String(name)}`);
        }
        const raw = params['arguments'];
        const args = asRecord(raw) ?? {};
        const invalid = validateArguments(handler.tool.inputSchema, args);
        if (invalid) {
            return { content: [{ type: 'text', text: invalid }], isError: true };
        }
        return handler.call(args);
    }
}

/**
 * Two linked transports, for tests and for hosts that run the server in
 * process: what one side sends, the other receives (asynchronously, like a
 * pipe).
 */
export function createLinkedTransports(): [McpTransport, McpTransport] {
    const make = (): McpTransport & { deliver(message: unknown): void; peer: { deliver(message: unknown): void } | null } => {
        let handler: ((message: unknown) => void) | null = null;
        const queued: unknown[] = [];
        let closed = false;
        const transport = {
            peer: null as { deliver(message: unknown): void } | null,
            deliver(message: unknown): void {
                if (closed) {
                    return;
                }
                if (handler) {
                    const receive = handler;
                    setImmediate(() => receive(JSON.parse(JSON.stringify(message)) as unknown));
                } else {
                    queued.push(message);
                }
            },
            async send(message: JsonRpcMessage): Promise<void> {
                if (closed) {
                    throw new Error('Transport closed.');
                }
                transport.peer?.deliver(message);
            },
            onMessage(next: (message: unknown) => void): void {
                handler = next;
                for (const message of queued.splice(0)) {
                    transport.deliver(message);
                }
            },
            async close(): Promise<void> {
                closed = true;
            },
        };
        return transport;
    };
    const left = make();
    const right = make();
    left.peer = right;
    right.peer = left;
    return [left, right];
}
