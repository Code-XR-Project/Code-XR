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

export interface AnalyzeRequest {
    /** Folder to analyse, absolute or relative to the project; the project when empty. */
    readonly path: string | null;
    readonly depth: AnalysisDepth;
    /** The person agreed to create the Python environment (downloads packages). */
    readonly setupPython: boolean;
    /** Open the scene in a browser when it is ready. */
    readonly open: boolean;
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
    openScene(options: { readonly open: boolean }): Promise<SceneInfo>;
    /** Flies the running scene to a file (absolute or project-relative); returns the scene. */
    focusFile(path: string, options: { readonly open: boolean }): Promise<SceneInfo>;
}

const ACTING = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

const OPEN_PARAMETER = {
    type: 'boolean',
    description: 'Open the scene in the browser on this computer (default true). Pass false when the person only wants the URL, e.g. to open it in the Claude desktop Browser pane or a headset.',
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
        inputSchema: { type: 'object', properties: { open: OPEN_PARAMETER } },
        annotations: ACTING,
    },
    {
        name: 'focus_file',
        title: 'Show a file in the Code-XR scene',
        description: '[Code-XR] Opens the running XR scene on one file: the camera flies to its building and highlights it. Use it to show the person the file you are talking about.',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'The file, absolute or relative to the project root.' },
                open: OPEN_PARAMETER,
            },
            required: ['path'],
        },
        annotations: ACTING,
    },
];

const optionalString = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const flag = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);

/** The answer an agent reads for a running scene. */
export function describeScene(scene: SceneInfo, verb: string, options: { readonly launchOnly?: boolean } = {}): string {
    if (options.launchOnly) {
        // #1120: where the scene is, and nothing about the code.
        return `${verb}: ${scene.target}\nScene: ${scene.url}${scene.opened ? ' (opened in the browser)' : ' (not opened: give the person this URL)'}`;
    }
    const lines = [
        `${verb}: ${scene.target}${scene.files !== null ? ` (${scene.files} files, ${scene.depth})` : ` (${scene.depth})`}`,
        `Scene: ${scene.url}${scene.opened ? ' (opened in the browser)' : ''}`,
        'In the scene: buildings are files grouped by folder, height is complexity; click a building for its metrics. For VR, open the URL in a headset browser on the same network after enabling LAN access (codexr analyze --lan).',
        'The read tools (get_project_briefing, get_file_risk, get_hotspots, get_dependencies…) now answer from this analysis.',
    ];
    return lines.join('\n');
}

function sceneResult(scene: SceneInfo, verb: string, launchOnly: boolean): McpToolResult {
    if (launchOnly) {
        return {
            content: [{ type: 'text', text: describeScene(scene, verb, { launchOnly }) }],
            structuredContent: { url: scene.url, target: scene.target, opened: scene.opened },
        };
    }
    return {
        content: [{ type: 'text', text: describeScene(scene, verb) }],
        structuredContent: { url: scene.url, target: scene.target, analysisDir: scene.analysisDir, depth: scene.depth, files: scene.files, opened: scene.opened },
    };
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
        })),
        refresh_analysis: run('Refreshed', () => actions.refresh()),
        open_scene: run('Scene of', (args) => actions.openScene({ open: flag(args['open'], true) })),
        focus_file: run('Showing a file of', (args) => actions.focusFile(String(args['path']), { open: flag(args['open'], true) })),
    };
    return AGENT_ACTION_TOOLS.map((tool) => ({ tool, call: calls[tool.name] as McpToolHandler['call'] }));
}
