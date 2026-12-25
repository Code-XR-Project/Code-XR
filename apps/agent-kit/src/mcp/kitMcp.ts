import * as fs from 'node:fs';
import * as path from 'node:path';
import { ANALYSIS_QUERIES } from '@codexr/core/agent-context/analysisQueries';
import { readLiveState } from '@codexr/core/agent-context/analysisState';
import { createAgentMcpServer } from '@codexr/core/agent-context/codexrMcpServer';
import type { McpResource, McpToolHandler, McpToolServer } from '@codexr/core/agent-context/mcpProtocol';
import cityViewScript from '@codexr-kit-view/cityView.js?raw';
import cityViewTemplate from '@codexr-kit-assets/cityView.html?raw';
import type { KitRuntime } from '../runtime/kitRuntime';
import { cityPayload, cityText } from './cityPayload';
import { AGENT_DATA_KINDS, agentDataToolsPaused, type AgentDataKind } from '@codexr/core/agent-context/agentDataTools';
import { DEFAULT_KIT_SETTINGS, sharedPreference, type KitSettings } from '../settings/kitSettings';
import { cleanChatsHandler } from './cleanChats';
import { launcherHandler, pluginEventHandler, tellChatGoesOn } from './launcherCommand';
import { agentVoiceHandlers } from './agentVoice';

/**
 * The Agent Kit's MCP server (#1100): the shared read-only queries (#632),
 * the shared action tools over the headless runtime (#1103), and the in-chat
 * city, an MCP App (#1106): the `show_city` tool names the `ui://codexr/city`
 * view, which hosts that implement the MCP Apps extension render in the chat.
 */

export const UI_EXTENSION_ID = 'io.modelcontextprotocol/ui';
export const CITY_VIEW_URI = 'ui://codexr/city';
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

/** The view's single HTML document: template + inlined script (SDK included), no external resource. */
export function cityViewHtml(template: string = cityViewTemplate, script: string = cityViewScript): string {
    const safe = script.replace(/<\/script/gi, '<\\/script');
    return template.replace('<!--CODEXR_CITY_SCRIPT-->', () => `<script>\n${safe}\n</script>`);
}

export const CITY_VIEW_RESOURCE: McpResource = {
    uri: CITY_VIEW_URI,
    name: 'codexr-city',
    title: 'Code-XR city',
    description: 'The project as an interactive 3D city: folders are districts, files are buildings, height is complexity.',
    mimeType: MCP_APP_MIME_TYPE,
    // Everything is inline: no CSP domain is requested. A border suits a chart-like view.
    _meta: { ui: { prefersBorder: true, csp: {} } },
    read: async () => cityViewHtml(),
};

/** Whether the client said it renders MCP App views. */
export function rendersMcpApps(capabilities: Readonly<Record<string, unknown>>): boolean {
    const extensions = capabilities['extensions'];
    return !!extensions && typeof extensions === 'object' && UI_EXTENSION_ID in (extensions as Record<string, unknown>);
}

export interface KitMcpOptions {
    readonly root: string;
    readonly stateFile: string;
    readonly runtime: KitRuntime | null;
    /** The agent session the server runs in (Claude Code's), kept by clean_chats when the call names none. */
    readonly sessionId?: () => string | null;
    /** Also serve the tool the Claude Code plugin's hooks answer /code-xr with (#1144). */
    readonly launcher?: boolean;
    /** The person's settings when the server started (#1154); the defaults when nothing gave any. */
    readonly settings?: KitSettings | null;
}

/** #1215: the kinds of data the person's settings let Claude ask for. */
export function agentDataKindsOf(settings: KitSettings): readonly AgentDataKind[] {
    return AGENT_DATA_KINDS.filter((kind) => sharedPreference(settings, `agentData.${kind}`) !== false);
}

function showCityHandler(options: KitMcpOptions, server: () => McpToolServer | null): McpToolHandler {
    return {
        tool: {
            name: 'show_city',
            title: 'Show the Code-XR city',
            description: '[Code-XR] Shows the analysed project to the person as an interactive 3D city inside the chat (in clients that render MCP Apps, such as Claude Desktop, claude.ai and VS Code Copilot): folders are districts, files are buildings, height is complexity, colour is maintainability. They can rotate it, hover for metrics and click a building to see its risk. Elsewhere it answers with a short text summary. Needs an analysis (analyze_project).',
            inputSchema: {
                type: 'object',
                properties: { folder: { type: 'string', description: 'Only this folder of the project (relative or absolute). Default: everything analysed.' } },
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            _meta: { ui: { resourceUri: CITY_VIEW_URI }, 'ui/resourceUri': CITY_VIEW_URI },
        },
        async call(args) {
            const state = await readLiveState(options.stateFile);
            const dir = state?.analysisDir ?? null;
            if (!dir) {
                return { content: [{ type: 'text', text: 'No Code-XR analysis is open yet. Call analyze_project first.' }], isError: true };
            }
            let rows: unknown[];
            try {
                const parsed: unknown = JSON.parse(await fs.promises.readFile(path.join(dir, 'data.json'), 'utf8'));
                rows = Array.isArray(parsed) ? parsed : [];
            } catch {
                return { content: [{ type: 'text', text: 'The analysis has no data.json yet. Try again in a moment, or call refresh_analysis.' }], isError: true };
            }
            const target = state?.targetRoot ?? options.root;
            const stat = await fs.promises.stat(path.join(dir, 'data.json')).catch(() => null);
            const payload = cityPayload(rows, {
                project: path.basename(target),
                projectRoot: options.root,
                target,
                analysedAt: stat ? stat.mtime.toISOString() : null,
                sceneUrl: options.runtime?.current()?.url ?? null,
                canAct: !!options.runtime,
                folder: typeof args['folder'] === 'string' && args['folder'].trim() ? args['folder'].trim() : null,
            });
            const shown = rendersMcpApps(server()?.clientCapabilities() ?? {});
            return { content: [{ type: 'text', text: cityText(payload, shown) }], structuredContent: payload };
        },
    };
}

/** The kit's server: read tools (following the runtime's state file), action tools when a runtime is given, and the city. */
export function createKitMcpServer(options: KitMcpOptions): McpToolServer {
    let server: McpToolServer | null = null;
    server = createAgentMcpServer(
        {
            root: options.root, analysisDir: null, stateFile: options.stateFile,
            chat: () => {
                const session = options.runtime?.chatHere() ?? options.sessionId?.() ?? null;
                return session && `claude-code:${session}`;
            },
        },
        ANALYSIS_QUERIES,
        {
            ...(options.runtime ? { actions: options.runtime } : {}),
            // #1215: the data Claude may ask for, as the person set it in /config (or /code-xr config while it runs).
            dataKinds: agentDataKindsOf(options.settings ?? DEFAULT_KIT_SETTINGS),
            // The kit measures no per-function snapshot for the server: get_functions could only say so.
            servesFunctions: false,
            dataAllowed: (kind) => agentDataKindsOf(options.runtime?.currentSettings() ?? options.settings ?? DEFAULT_KIT_SETTINGS).includes(kind),
            handlers: [
                // #1139: an action like the scene's, left out of --read-only with them.
                ...(options.runtime ? [cleanChatsHandler(options.root, options.sessionId ?? (() => null))] : []),
                ...(options.runtime && options.launcher ? [launcherHandler, pluginEventHandler].map((handler) => handler({ root: options.root, runtime: options.runtime as KitRuntime })) : []),
                // #1159: the scene's microphone talks to this Claude Code session, through the plugin's hooks.
                ...(options.runtime && options.launcher ? agentVoiceHandlers({
                    root: options.root, onGoesOn: (from, to) => tellChatGoesOn(options.runtime as KitRuntime, from, to),
                }) : []),
                // #1120: no city (it is analysis data) while the agents' data tools are paused.
                ...(agentDataToolsPaused() ? [] : [showCityHandler(options, () => server)]),
            ],
            ...(agentDataToolsPaused() ? {} : { resources: [CITY_VIEW_RESOURCE] }),
        },
    );
    return server;
}
