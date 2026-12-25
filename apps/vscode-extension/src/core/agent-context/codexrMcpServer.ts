import { normalize } from '../artefacts/readings';
import * as fs from 'fs';
import * as path from 'path';
import { isSameOrInside } from '../common/containment';
import { analysedFolderOf, NO_ANALYSIS, readMetrics } from './analysisFiles';
import { analysisPreamble, functionsFileOf, readFunctionsSnapshot, readLiveState, staleFileWarning, type AnalysisLiveState } from './analysisState';
import { agentActionHandlers, type AgentActions } from './agentActions';
import { ANALYSIS_QUERIES, type AnalysisQuery } from './analysisQueries';
import { AGENT_DATA_KINDS, agentDataKindOf, agentDataKinds, agentDataToolAllowed, agentDataToolsPaused, LAUNCH_ACTION_TOOLS, type AgentDataKind } from './agentDataTools';
import { McpToolServer, type McpResource, type McpTool, type McpToolHandler } from './mcpProtocol';

/**
 * The Code-XR MCP server (#632; IDE AF10/O22): the analysis queries offered
 * over the Model Context Protocol to external agents (Copilot agent mode in
 * VS Code, Claude Code, Codex, Gemini CLI), so they reason over the same
 * measurements and predictions the person sees in XR.
 *
 * Read-only by construction: the only files it opens are the state file and
 * what the shared queries read inside the analysis folder; it never starts
 * an analysis, runs Git, writes a file or listens on a socket.
 *
 * With `--state <file>` the analysis folder is not fixed at start-up: the
 * host rewrites that file when an analysis opens, refreshes or closes, and
 * every call reads it. Every answer starts with the analysis' age and
 * refresh state, and a call about one file warns when the file changed after
 * it was measured. `--analysis <dir>` alone fixes the folder.
 */

export const CODEXR_MCP_NAME = 'code-xr';
export const CODEXR_MCP_VERSION = '0.2.0';

export interface CodexrMcpOptions {
    /** The project (absolute). Paths in the tools' arguments may be relative to it. */
    readonly root: string;
    /** The static folder of the project's analysis (absolute), or null when none has run yet. */
    readonly analysisDir: string | null;
    /** The host's live state file (absolute); when it reads, it wins over `analysisDir`. */
    readonly stateFile?: string | null;
    /** The chat that asks, as Agent Flow names it (`claude-code:<session>`), when the host knows. */
    readonly chat?: () => string | null;
}

/** The descriptions external agents see: the query's, saying where it comes from. */
export function mcpDescription(query: AnalysisQuery): string {
    return `[Code-XR] ${query.description}`;
}

export function mcpToolOf(query: AnalysisQuery): McpTool {
    return {
        name: query.name,
        title: query.title,
        description: mcpDescription(query),
        inputSchema: {
            type: 'object',
            properties: query.parameters.properties,
            ...(query.parameters.required ? { required: query.parameters.required } : {}),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    };
}

/** An optional absolute path argument, resolved; null when absent or empty. */
function optionalAbsolute(value: string | undefined, message: string): string | null {
    if (!value) {
        return null;
    }
    if (!path.isAbsolute(value)) {
        throw new Error(message);
    }
    return path.resolve(value);
}

/**
 * Parses `--root <dir> [--analysis <dir>] [--state <file>]`; an empty
 * analysis argument means "no analysis yet" (until the state file says otherwise).
 */
export function parseArgs(argv: readonly string[]): CodexrMcpOptions {
    const value = (flag: string): string | undefined => {
        const index = argv.indexOf(flag);
        return index >= 0 ? argv[index + 1] : undefined;
    };
    const root = value('--root');
    if (!root || !path.isAbsolute(root)) {
        throw new Error('--root must be an absolute path.');
    }
    const analysis = optionalAbsolute(value('--analysis'), '--analysis must be an absolute path or empty.');
    const state = optionalAbsolute(value('--state'), '--state must be an absolute path.');
    return { root: path.resolve(root), analysisDir: analysis, ...(state ? { stateFile: state } : {}) };
}

/**
 * A `path` argument as the analysis spells it (relative to the analysed
 * folder): agents pass project-relative or absolute paths, and the analysed
 * folder may be a sub-folder of the project.
 */
export function toAnalysisPath(value: string, projectRoot: string, targetRoot: string | null): string {
    const target = targetRoot ?? projectRoot;
    if (path.isAbsolute(value)) {
        const absolute = path.resolve(value);
        return isSameOrInside(target, absolute) ? normalize(path.relative(target, absolute)) : normalize(value);
    }
    const relative = normalize(value);
    const prefix = isSameOrInside(projectRoot, target) ? normalize(path.relative(projectRoot, target)) : '';
    if (prefix && (relative === prefix || relative.startsWith(`${prefix}/`))) {
        return relative.slice(prefix.length + 1);
    }
    return relative;
}

async function modifiedAt(file: string): Promise<Date | null> {
    try {
        return (await fs.promises.stat(file)).mtime;
    } catch {
        return null;
    }
}

async function fileModifiedAt(target: string, relative: string): Promise<Date | null> {
    if (!relative) {
        return null;
    }
    const absolute = path.resolve(target, relative);
    if (!isSameOrInside(target, absolute)) {
        return null;
    }
    try {
        const stat = await fs.promises.stat(absolute);
        return stat.isFile() ? stat.mtime : null;
    } catch {
        return null;
    }
}

interface CurrentAnalysis {
    readonly dir: string | null;
    readonly state: AnalysisLiveState | null;
}

/** The analysis a call reads: the state file's when it reads, else the command line's. */
async function currentAnalysis(options: CodexrMcpOptions): Promise<CurrentAnalysis> {
    const state = options.stateFile ? await readLiveState(options.stateFile) : null;
    return { dir: state ? state.analysisDir : options.analysisDir, state };
}

async function targetRootOf(dir: string, state: AnalysisLiveState | null): Promise<string | null> {
    if (state?.targetRoot) {
        return state.targetRoot;
    }
    return analysedFolderOf(await readMetrics(dir).catch(() => []));
}

/** The warning for a call about one file edited after it was measured, or null. */
async function stalenessOf(query: AnalysisQuery, dir: string, functionsFile: string | null, target: string, relative: string): Promise<{ analysedAt: Date | null; warning: string | null }> {
    const analysedAt = await modifiedAt(path.join(dir, 'data.json'));
    // get_functions is re-measured file by file on save: its own snapshot time is what a file is compared with.
    const functionsAt = query.name === 'get_functions' && functionsFile ? await modifiedAt(functionsFile) : null;
    const measuredAt = functionsAt ?? analysedAt;
    const fileTime = await fileModifiedAt(target, relative);
    return { analysedAt, warning: fileTime && measuredAt ? staleFileWarning(relative, fileTime, measuredAt) : null };
}

async function answer(query: AnalysisQuery, options: CodexrMcpOptions, rawArgs: Record<string, unknown>): Promise<string> {
    const { dir, state } = await currentAnalysis(options);
    if (!dir) {
        throw new Error(NO_ANALYSIS);
    }
    const target = (await targetRootOf(dir, state)) ?? options.root;
    const relative = typeof rawArgs['path'] === 'string' && rawArgs['path'] ? toAnalysisPath(rawArgs['path'], options.root, target) : '';
    const args = relative ? { ...rawArgs, path: relative } : rawArgs;
    const functionsFile = options.stateFile ? functionsFileOf(options.stateFile) : null;
    const text = await query.run(args, dir, { functions: () => (functionsFile ? readFunctionsSnapshot(functionsFile) : Promise.resolve(null)), ...(options.chat ? { chat: options.chat } : {}) });
    if (query.bare) {
        return text;
    }
    const { analysedAt, warning } = await stalenessOf(query, dir, functionsFile, target, relative);
    return [analysisPreamble(analysedAt, state), ...(warning ? [warning] : []), text].join('\n');
}

/** One query as an MCP tool handler, with the preamble, path mapping and staleness warning around it. */
export function queryHandler(query: AnalysisQuery, options: CodexrMcpOptions): McpToolHandler {
    return {
        tool: mcpToolOf(query),
        async call(rawArgs) {
            try {
                return { content: [{ type: 'text', text: await answer(query, options, rawArgs) }] };
            } catch (error) {
                return { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true };
            }
        },
    };
}

/**
 * What a host may add to the read-only server (#1100, the Agent Kit): the
 * action tools over its own `AgentActions` (#1103), more tools and read-only
 * resources (the MCP App view, #1106). Without extras the server is exactly
 * the read-only one of #632.
 */
export interface CodexrMcpExtras {
    readonly actions?: AgentActions;
    readonly handlers?: readonly McpToolHandler[];
    readonly resources?: readonly McpResource[];
    /**
     * #1215: whether the person allows a kind of data now. The tools are chosen when the server starts (from
     * CODEXR_AGENT_DATA); a host whose settings can change while it runs (the Agent Kit) answers here, and a
     * tool of a kind turned off since refuses. Without it, what the server started with holds.
     */
    readonly dataAllowed?: (kind: AgentDataKind) => boolean;
    /** #1215: the kinds of data the server offers, when the host knows them better than CODEXR_AGENT_DATA does. */
    readonly dataKinds?: readonly AgentDataKind[];
    /** #1215: the host writes per-function metrics (the IDE), so get_functions can answer; elsewhere it is not offered. */
    readonly servesFunctions?: boolean;
}

const ACTIONS_INSTRUCTIONS = ' This server can also bring the analysis up itself: analyze_project measures the project and serves its XR city on this computer (call it first when get_analysis_status says no analysis is open), refresh_analysis measures again after edits, open_scene opens the scene in the browser (view: agent-flow shows an agent session moving through the city live), focus_file lights up the file you are discussing and stop_scene stops the scene and its servers.';

const CLEAN_CHATS_INSTRUCTIONS = ' clean_chats deletes the Claude Code chats of this project only after the person confirms: call it first without confirm, tell them how many it would delete, and only if they agree call it with confirm: true.';

/** #1215: what the launcher-only server says about each kind of data it serves. */
const DATA_INSTRUCTIONS: Readonly<Record<AgentDataKind, string>> = {
    sceneSelection: ' get_scene_selection says which building, function or record the person last clicked in the scene: call it when they say "this file", "this one" or "what I selected" without naming it.',
    agentTurns: ' get_agent_turns lists what your own last turns in this chat changed (files, lines, functions, tests), from Agent Flow: use it when asked what you changed or which turn broke something, as a starting point, then read the code.',
    metrics: ' get_hotspots ranks the files by complexity (or another metric) and get_metrics gives one file\'s or folder\'s metrics: use them when the person asks where the complex or risky code is, or to choose among many files; not for a question about one file you can just read.',
};

/** The refusal of a data tool whose kind the person turned off after the server started. */
export const DATA_TURNED_OFF = 'The person turned this Code-XR data off in the settings (agentData). Do not ask for it again in this chat; work from the code.';

/** One data query, refused while its kind is off. */
function gatedQueryHandler(query: AnalysisQuery, options: CodexrMcpOptions, allowed: (kind: AgentDataKind) => boolean): McpToolHandler {
    const handler = queryHandler(query, options);
    const kind = agentDataKindOf(query.name);
    return {
        tool: handler.tool,
        call: (args) => (kind && !allowed(kind) ? Promise.resolve({ content: [{ type: 'text', text: DATA_TURNED_OFF }], isError: true }) : handler.call(args)),
    };
}

const DATA_ONLY_INSTRUCTIONS = 'Read-only Code-XR data for the project at {root}, from the analysis the person opened in Code-XR. Call these tools only when a question needs them.';

const LAUNCHER_INSTRUCTIONS = 'Code-XR launcher for the project at {root}: analyze_project measures the project and opens its XR scene in the person\'s browser; open_scene opens a scene that is already running; stop_scene stops it. Their answers say where the scene is; the analysis itself is for the person, in the scene. While a scene is open and your answer is mainly about one file, call focus_file once with that file (and the function, if it is about one): its building lights up, so the person sees which file you mean. It returns no analysis data. If no scene is open, just answer; do not start one for this.';

/**
 * The server a host offers agents (#1120): the launcher alone while the
 * agents' data tools are paused (agentDataTools.ts), else the full server
 * below. Hosts call this; the full server stays for its tests and for when
 * the switch is turned back.
 */
export function createAgentMcpServer(options: CodexrMcpOptions, queries: readonly AnalysisQuery[] = ANALYSIS_QUERIES, extras: CodexrMcpExtras = {}): McpToolServer {
    if (agentDataToolsPaused()) {
        const launch = [
            ...(extras.actions ? agentActionHandlers(extras.actions, { launchOnly: true }) : []),
            // A host's own launcher tools (the Agent Kit's clean_chats, #1139): only those the switch names.
            ...(extras.handlers ?? []),
        ].filter((handler) => LAUNCH_ACTION_TOOLS.includes(handler.tool.name));
        const cleans = launch.some((handler) => handler.tool.name === 'clean_chats');
        // #1215: and the data the person allows, of the queries no paused feature hides.
        const kinds = extras.dataKinds ?? agentDataKinds();
        const allowed = extras.dataAllowed ?? ((): boolean => true);
        // get_functions only where the host measures functions (the IDE): elsewhere it could only say it has none.
        const data = queries.filter((query) => agentDataKindOf(query.name) && agentDataToolAllowed(query.name, kinds))
            .filter((query) => query.name !== 'get_functions' || extras.servesFunctions === true)
            .map((query) => gatedQueryHandler(query, options, allowed));
        const served = AGENT_DATA_KINDS.filter((kind) => data.some((handler) => agentDataKindOf(handler.tool.name) === kind));
        return new McpToolServer(
            {
                name: CODEXR_MCP_NAME, title: 'Code-XR', version: CODEXR_MCP_VERSION,
                // A host without the launch actions (VS Code) is told only about the data it serves.
                instructions: (launch.some((handler) => handler.tool.name === 'analyze_project') ? LAUNCHER_INSTRUCTIONS : DATA_ONLY_INSTRUCTIONS).replace('{root}', options.root)
                    + (cleans ? CLEAN_CHATS_INSTRUCTIONS : '') + served.map((kind) => DATA_INSTRUCTIONS[kind]).join(''),
            },
            [...launch, ...data],
        );
    }
    return createCodexrMcpServer(options, queries, extras);
}

export function createCodexrMcpServer(options: CodexrMcpOptions, queries: readonly AnalysisQuery[] = ANALYSIS_QUERIES, extras: CodexrMcpExtras = {}): McpToolServer {
    const acting = extras.actions ? agentActionHandlers(extras.actions) : [];
    return new McpToolServer(
        {
            name: CODEXR_MCP_NAME,
            title: 'Code-XR analysis',
            version: CODEXR_MCP_VERSION,
            instructions: `${extras.actions ? "Code-XR" : "Read-only Code-XR"} context of the project at ${options.root}: code metrics, complexity hot spots, the dependency graph and its architecture smells, the Code Forecast (which files are likely to need a bug fix or change next, learned from Git history, with who knows each file and the truck factor) and unusual events in the Git evolution. At the start of a session, get_project_briefing ranks what to look at today across all of them; get_health_timeline says whether the project is getting riskier or healthier over its history. get_city_climate shows the weather per folder: storms where failures are predicted, fog where one person holds the knowledge, sun where tests are good. Before editing a file, call get_file_risk with its path; to learn why a file is the way it is (its history, authors, bug fixes), get_file_story. Paths may be relative to the project root. Each answer starts with the age of the analysis.${extras.actions ? ACTIONS_INSTRUCTIONS : ''}`,
        },
        [...queries.map((query) => queryHandler(query, options)), ...acting, ...(extras.handlers ?? [])],
        extras.resources ?? [],
    );
}
