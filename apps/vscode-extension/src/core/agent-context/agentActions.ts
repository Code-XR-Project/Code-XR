import type { McpTool, McpToolHandler, McpToolResult } from './mcpProtocol';

/**
 * The Code-XR MCP tools that ACT (#1103, epic #1100): start or refresh the
 * analysis, open the XR scene and fly it to a file. The read-only queries
 * (#632) answer from an analysis that already exists; these let an agent
 * bring one up from the chat, with no VS Code extension or IDE.
 *
 * Shared by every host: the tools (names, descriptions, schemas, annotations)
 * are defined once here; each host passes its own `AgentActions`. The Agent
 * Kit's headless runtime (`apps/agent-kit`) is the first implementation.
 *
 * Safety: every tool here is annotated `readOnlyHint: false`, so clients ask
 * the person before running it. Scenes are served on this computer only
 * (127.0.0.1); nothing here opens LAN access or a tunnel. Creating the Python
 * environment downloads packages, so `analyze_project` only does it when the
 * agent passes `setup_python: true`, which the description reserves for after
 * the person agreed.
 */

export type AnalysisDepth = 'quick' | 'deep';

/** The scene view an agent can ask for (#1124); absent keeps the scene's default mode. */
export type AgentSceneView = 'agent-flow';

export interface AnalyzeRequest {
    /** Folder to analyse, absolute or relative to the project; the project when empty. */
    readonly path: string | null;
    readonly depth: AnalysisDepth;
    /** The person agreed to create the Python environment (downloads packages). */
    readonly setupPython: boolean;
    /** Open the scene in a browser when it is ready. */
    readonly open: boolean;
    /** Open the scene in this view: 'agent-flow' follows an agent session (#1124). Default: the scene's own default. */
    readonly view?: AgentSceneView | null;
    /** With view 'agent-flow': which session to follow ('current', 'claude-code', 'codex', 'newest', or a session/source id). */
    readonly follow?: string | null;
}

/** How `open_scene` shows the running scene. */
export interface OpenSceneRequest {
    readonly open: boolean;
    readonly view?: AgentSceneView | null;
    readonly follow?: string | null;
}

/** The agent session the scene follows in Agent Flow, as an agent relays it. */
export interface AgentFlowFollowInfo {
    /** The trace source opened (`claude-code:<id>`, `codex:rollout-…`), or null when none was. */
    readonly sourceId: string | null;
    readonly agent: string | null;
    readonly label: string | null;
    readonly live: boolean;
    /** One sentence for the agent: what is followed, and why not what was asked when it differs. */
    readonly summary: string;
}

/** What `stop_scene` did. */
export interface StopInfo {
    /** True when a scene was running and is stopped now. */
    readonly stopped: boolean;
    /** The URL of the scene that was stopped. */
    readonly url: string | null;
    /** Who served it: 'this' process (the MCP server), or another codexr process (its pid). */
    readonly servedBy: 'this' | number | null;
}

export interface SceneInfo {
    /** The scene's URL on this computer. */
    readonly url: string;
    /** The analysed folder (absolute). */
    readonly target: string;
    /** The analysis folder the read tools answer from. */
    readonly analysisDir: string | null;
    readonly depth: AnalysisDepth;
    /** Files measured, when known. */
    readonly files: number | null;
    /** Whether a browser was asked to open it. */
    readonly opened: boolean;
    /** Set when Agent Flow was asked for (#1124). */
    readonly agentFlow?: AgentFlowFollowInfo | null;
}

/** What `focus_file` points at (#1141). */
export interface FocusFileOptions {
    /** Also ask a browser to open the scene. */
    readonly open: boolean;
    /** The function talked about: Agent Flow marks its floor. */
    readonly function?: string | null;
}

/** What `focus_file` did: where the scene is and whether anyone sees it, nothing about the code. */
export interface PointInfo {
    readonly url: string;
    /** The file pointed at, relative to the analysed folder. */
    readonly path: string;
    readonly function: string | null;
    readonly opened: boolean;
    /** Pages showing the scene when it was asked. */
    readonly viewers: number;
}

/** What went wrong, in words an agent can relay; `needsPythonSetup` asks for consent first. */
export class AgentActionError extends Error {
    public readonly needsPythonSetup: boolean;
    /**
     * A state the agent is expected to meet and act on (no scene yet, the
     * Python environment to create), not a failure: answered without isError,
     * so clients do not show the step as failed (#1110).
     */
    public readonly expected: boolean;

    public constructor(message: string, options: { needsPythonSetup?: boolean; expected?: boolean } = {}) {
        super(message);
        this.name = 'AgentActionError';
        this.needsPythonSetup = options.needsPythonSetup ?? false;
        this.expected = this.needsPythonSetup || (options.expected ?? false);
    }
}

/** What a host does for the action tools. */
export interface AgentActions {
    analyze(request: AnalyzeRequest): Promise<SceneInfo>;
    /** Analyses the current target again; rejects when none ran. */
    refresh(): Promise<SceneInfo>;
    /** The running scene; `open` asks a browser to show it. Rejects when none runs. */
    openScene(options: OpenSceneRequest): Promise<SceneInfo>;
    /** Points the running scene at a file (absolute or project-relative): marks it, without moving the camera. */
    focusFile(path: string, options: FocusFileOptions): Promise<PointInfo>;
    /** Stops the project's scene and its servers (#1126); resolves with stopped: false when none runs. */
    stopScene(): Promise<StopInfo>;
}

const ACTING = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

const OPEN_PARAMETER = {
    type: 'boolean',
    description: 'Open the scene in the browser on this computer (default true). Pass false when the person only wants the URL, e.g. to open it in the Claude desktop Browser pane or a headset.',
};

const VIEW_PARAMETER = {
    type: 'string',
    enum: ['agent-flow'],
    description: 'Open the scene in this view. agent-flow: the city with an agent session moving through it live (which files it reads, edits and runs). Omit for the default view.',
};

const FOLLOW_PARAMETER = {
    type: 'string',
    description: 'With view agent-flow: the agent session to follow. "current" (default): the session of this chat (in Claude Code pass its session id); "claude-code" or "codex": the newest live session of that agent in this project; "newest": the newest of any agent; or a session id.',
};

export const AGENT_ACTION_TOOLS: readonly McpTool[] = [
    {
        name: 'analyze_project',
        title: 'Analyse the project in Code-XR',
        description: '[Code-XR] Measures the project (or one of its folders) and serves its XR city on this computer: buildings are files, height is complexity. Returns the scene URL and makes every read tool (get_project_briefing, get_file_risk, get_hotspots…) answer from this analysis. Takes a few seconds; the dependency graph follows in the background. The first run needs a Python environment: if the answer says so, ask the person whether to create it (it downloads the analysis packages from PyPI) and only then call again with setup_python: true.',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'Folder to analyse, absolute or relative to the project root. Default: the whole project.' },
                depth: { type: 'string', enum: ['deep', 'quick'], description: 'deep (default) also measures functions inside each file; quick is faster on very large projects.' },
                setup_python: { type: 'boolean', description: 'true only after the person agreed to create the Code-XR Python environment (downloads packages). Default false.' },
                open: OPEN_PARAMETER,
                view: VIEW_PARAMETER,
                follow: FOLLOW_PARAMETER,
            },
        },
        annotations: ACTING,
    },
    {
        name: 'refresh_analysis',
        title: 'Refresh the Code-XR analysis',
        description: '[Code-XR] Measures the analysed folder again, e.g. after you edited files, so the read tools and the scene show the new numbers. Returns the scene URL.',
        inputSchema: { type: 'object', properties: {} },
        annotations: ACTING,
    },
    {
        name: 'open_scene',
        title: 'Open the Code-XR scene',
        description: '[Code-XR] Returns the URL of the running XR scene and opens it in the browser unless open is false. Call analyze_project first if no analysis runs.',
        inputSchema: { type: 'object', properties: { open: OPEN_PARAMETER, view: VIEW_PARAMETER, follow: FOLLOW_PARAMETER } },
        annotations: ACTING,
    },
    {
        name: 'focus_file',
        title: 'Point at a file in the Code-XR scene',
        description: '[Code-XR] Points at one file in the XR scene the person has open: its building lights up (their camera does not move), so they see which file you are talking about. Call it when your answer is mainly about one file (or one function of it). It only points: it returns no metrics, never starts an analysis and does not open the browser unless open is true.',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'The file, absolute or relative to the project root.' },
                function: { type: 'string', description: 'The function of the file you are talking about, by name. Agent Flow marks its floor of the building.' },
                open: { type: 'boolean', description: 'Also open the scene in the browser (default false). Only when the person asks to see it and has no page open.' },
            },
            required: ['path'],
        },
        annotations: ACTING,
    },
    {
        name: 'stop_scene',
        title: 'Stop the Code-XR scene',
        description: '[Code-XR] Stops the XR scene of this project and its local servers, also when another codexr process serves it. Call it when the person says they are done with the scene.',
        inputSchema: { type: 'object', properties: {} },
        annotations: { ...ACTING, destructiveHint: false, idempotentHint: true },
    },
];

const optionalString = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const flag = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);

/** The answer an agent reads for a running scene. */
export function describeScene(scene: SceneInfo, verb: string, options: { readonly launchOnly?: boolean } = {}): string {
    if (options.launchOnly) {
        // #1120: where the scene is, and nothing about the code. #1124: which agent session Agent Flow follows is not code data.
        const where = `${verb}: ${scene.target}\nScene: ${scene.url}${scene.opened ? ' (opened in the browser)' : ' (not opened: give the person this URL)'}`;
        return scene.agentFlow ? `${where}\n${scene.agentFlow.summary}` : where;
    }
    const lines = [
        `${verb}: ${scene.target}${scene.files !== null ? ` (${scene.files} files, ${scene.depth})` : ` (${scene.depth})`}`,
        `Scene: ${scene.url}${scene.opened ? ' (opened in the browser)' : ''}`,
        'In the scene: buildings are files grouped by folder, height is complexity; click a building for its metrics. For VR, open the URL in a headset browser on the same network after enabling LAN access (codexr analyze --lan).',
        'The read tools (get_project_briefing, get_file_risk, get_hotspots, get_dependencies…) now answer from this analysis.',
    ];
    if (scene.agentFlow) {
        lines.splice(2, 0, scene.agentFlow.summary);
    }
    return lines.join('\n');
}

function sceneResult(scene: SceneInfo, verb: string, launchOnly: boolean): McpToolResult {
    if (launchOnly) {
        return {
            content: [{ type: 'text', text: describeScene(scene, verb, { launchOnly }) }],
            structuredContent: {
                url: scene.url, target: scene.target, opened: scene.opened,
                ...(scene.agentFlow ? { agentFlow: { ...scene.agentFlow } } : {}),
            },
        };
    }
    return {
        content: [{ type: 'text', text: describeScene(scene, verb) }],
        structuredContent: {
            url: scene.url, target: scene.target, analysisDir: scene.analysisDir, depth: scene.depth, files: scene.files, opened: scene.opened,
            ...(scene.agentFlow ? { agentFlow: { ...scene.agentFlow } } : {}),
        },
    };
}

/** The answer an agent reads after focus_file (#1141). */
export function describePoint(point: PointInfo): string {
    const what = point.function ? `${point.function} in ${point.path}` : point.path;
    if (point.viewers === 0 && !point.opened) {
        return `The scene is running but no page shows it, so nobody saw ${what} marked. The person can open ${point.url}`;
    }
    return `Pointing at ${what} in the scene.`;
}

/** The answer an agent reads after stop_scene. */
export function describeStop(stop: StopInfo): string {
    if (!stop.stopped) {
        return 'No Code-XR scene was running for this project.';
    }
    const by = typeof stop.servedBy === 'number' ? ` (served by codexr process ${stop.servedBy})` : '';
    return `Stopped the Code-XR scene${stop.url ? ` ${stop.url}` : ''}${by}: its local servers are closed.`;
}

/** The view and session to follow, only when the agent asked for a view (absent keys keep the old requests unchanged). */
function viewArgs(args: Record<string, unknown>): { view?: AgentSceneView; follow?: string | null } {
    if (args['view'] !== 'agent-flow') {
        return {};
    }
    return { view: 'agent-flow', follow: optionalString(args['follow']) };
}

function failure(error: unknown): McpToolResult {
    const message = error instanceof Error ? error.message : String(error);
    const consent = error instanceof AgentActionError && error.needsPythonSetup
        ? '\nAsk the person whether to create it; if they agree, call analyze_project again with setup_python: true.'
        : '';
    const expected = error instanceof AgentActionError && error.expected;
    return { content: [{ type: 'text', text: `${message}${consent}` }], ...(expected ? {} : { isError: true }) };
}

/** The action tools as MCP handlers over a host's `AgentActions`. */
export function agentActionHandlers(actions: AgentActions, options: { readonly launchOnly?: boolean } = {}): McpToolHandler[] {
    const launchOnly = options.launchOnly ?? false;
    const run = (verb: string, action: (args: Record<string, unknown>) => Promise<SceneInfo>) => async (args: Record<string, unknown>): Promise<McpToolResult> => {
        try {
            return sceneResult(await action(args), verb, launchOnly);
        } catch (error) {
            return failure(error);
        }
    };
    const calls: Record<string, (args: Record<string, unknown>) => Promise<McpToolResult>> = {
        analyze_project: run('Analysed', (args) => actions.analyze({
            path: optionalString(args['path']),
            depth: args['depth'] === 'quick' ? 'quick' : 'deep',
            setupPython: flag(args['setup_python'], false),
            open: flag(args['open'], true),
            ...viewArgs(args),
        })),
        refresh_analysis: run('Refreshed', () => actions.refresh()),
        open_scene: run('Scene of', (args) => actions.openScene({ open: flag(args['open'], true), ...viewArgs(args) })),
        focus_file: async (args) => {
            try {
                const point = await actions.focusFile(String(args['path']), { open: flag(args['open'], false), function: optionalString(args['function']) });
                return { content: [{ type: 'text', text: describePoint(point) }], structuredContent: { ...point } };
            } catch (error) {
                return failure(error);
            }
        },
        stop_scene: async () => {
            try {
                const stop = await actions.stopScene();
                return { content: [{ type: 'text', text: describeStop(stop) }], structuredContent: { ...stop } };
            } catch (error) {
                return failure(error);
            }
        },
    };
    return AGENT_ACTION_TOOLS.map((tool) => ({ tool, call: calls[tool.name] as McpToolHandler['call'] }));
}
