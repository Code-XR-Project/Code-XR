import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import fs from 'node:fs';
import { ANALYSIS_QUERIES, NO_ANALYSIS, normalize, type AnalysisQuery } from '../main/agents/tools/analysisQueries.ts';
import { analysisPreamble, functionsFileOf, readFunctionsSnapshot, readLiveState, staleFileWarning, type AnalysisLiveState } from '../main/agents/tools/analysisState.ts';

/**
 * The Code-XR MCP server (AF10): the analysis queries of the built-in agent
 * (get_metrics, get_hotspots, get_dependencies, get_evolution, get_functions), offered over
 * the Model Context Protocol to the external agents the IDE starts (Claude
 * Code, Codex, Gemini CLI over ACP), so they reason over the same
 * measurements the person sees in XR.
 *
 * Kept apart from the stdio entry (index.ts) so the tests can drive it over
 * the SDK's in-memory transport. It is read-only by construction: the only
 * files it opens are those the shared queries read inside the analysis
 * folder (data.json, dependency-graph.json, evolution/revision-N/), it never
 * starts an analysis, and it has no network listener.
 *
 * O22 (#524): with `--state <file>` the analysis folder is not fixed at
 * start-up: the IDE rewrites that file when the scene opens, refreshes or
 * closes, and every call reads it, so a chat started before the analysis
 * finished sees it once it has. Every answer starts with the analysis' age
 * and refresh state, and a call about one file warns when the file changed
 * after it was measured. `--analysis` alone (older IDE builds) still works.
 */

export const CODEXR_MCP_NAME = 'code-xr';
export const CODEXR_MCP_VERSION = '0.1.0';

export interface CodexrMcpOptions {
    /** The project open in the IDE (absolute). Paths in the tools' arguments are relative to it. */
    readonly root: string;
    /** The static folder of the project's XR analysis (absolute), or null when none has run yet. */
    readonly analysisDir: string | null;
    /** O22 (#524): the IDE's live state file (absolute); when it reads, it wins over `analysisDir`. */
    readonly stateFile?: string | null;
}

/** The descriptions external agents see: the built-in agent's, saying where they come from. */
export function mcpDescription(query: AnalysisQuery): string {
    return `[Code-XR] ${query.description}`;
}

/** The zod shape the SDK wants, built from the query's JSON Schema so both surfaces stay identical. */
function inputShape(query: AnalysisQuery): Record<string, z.ZodType> {
    const shape: Record<string, z.ZodType> = {};
    for (const [key, property] of Object.entries(query.parameters.properties)) {
        shape[key] = (property.type === 'integer' ? z.number().int() : z.string()).optional().describe(property.description);
    }
    return shape;
}

/**
 * Parses `--root <dir> --analysis <dir> [--state <file>]`; an empty analysis
 * argument means "no analysis yet" (until the state file says otherwise).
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
    const analysis = value('--analysis') ?? '';
    if (analysis && !path.isAbsolute(analysis)) {
        throw new Error('--analysis must be an absolute path or empty.');
    }
    const state = value('--state');
    if (state !== undefined && state !== '' && !path.isAbsolute(state)) {
        throw new Error('--state must be an absolute path.');
    }
    return { root: path.resolve(root), analysisDir: analysis ? path.resolve(analysis) : null, ...(state ? { stateFile: path.resolve(state) } : {}) };
}

async function modifiedAt(file: string): Promise<Date | null> {
    try {
        return (await fs.promises.stat(file)).mtime;
    } catch {
        return null;
    }
}

/** The file a call is about (a `path` argument naming a file inside the project), or null. */
async function fileOfCall(root: string, args: Record<string, unknown>): Promise<{ relative: string; modified: Date } | null> {
    const relative = typeof args['path'] === 'string' ? normalize(args['path']) : '';
    if (!relative) {
        return null;
    }
    const absolute = path.resolve(root, relative);
    const inside = path.relative(root, absolute);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) {
        return null;
    }
    try {
        const stat = await fs.promises.stat(absolute);
        return stat.isFile() ? { relative, modified: stat.mtime } : null;
    } catch {
        return null;
    }
}

/** The analysis a call reads: the state file's when it reads, else the command line's. */
async function currentAnalysis(options: CodexrMcpOptions): Promise<{ readonly dir: string | null; readonly state: AnalysisLiveState | null }> {
    const state = options.stateFile ? await readLiveState(options.stateFile) : null;
    return { dir: state ? state.analysisDir : options.analysisDir, state };
}

export function createCodexrMcpServer(options: CodexrMcpOptions): McpServer {
    const server = new McpServer(
        { name: CODEXR_MCP_NAME, title: 'Code-XR analysis', version: CODEXR_MCP_VERSION },
        { instructions: `Read-only Code-XR code metrics of the project at ${options.root}: per-file and per-function metrics, complexity hot spots, the dependency graph and the Git evolution, from the analysis the person ran in the Code-XR IDE. Paths are relative to the project root. Each answer starts with the age of the analysis and whether a refresh is pending.` },
    );
    for (const query of ANALYSIS_QUERIES) {
        server.registerTool(query.name, {
            title: query.title,
            description: mcpDescription(query),
            inputSchema: inputShape(query),
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        }, async (args: Record<string, unknown>) => {
            try {
                const { dir, state } = await currentAnalysis(options);
                if (!dir) {
                    throw new Error(NO_ANALYSIS);
                }
                const functionsFile = options.stateFile ? functionsFileOf(options.stateFile) : null;
                const answer = await query.run(args, dir, { functions: () => (functionsFile ? readFunctionsSnapshot(functionsFile) : Promise.resolve(null)) });
                const analysedAt = await modifiedAt(path.join(dir, 'data.json'));
                // get_functions is re-measured file by file on save: its own snapshot time is what a file is compared with.
                const measuredAt = query.name === 'get_functions' && functionsFile ? (await modifiedAt(functionsFile)) ?? analysedAt : analysedAt;
                const file = await fileOfCall(options.root, args);
                const warning = file && measuredAt ? staleFileWarning(file.relative, file.modified, measuredAt) : null;
                const text = [analysisPreamble(analysedAt, state), ...(warning ? [warning] : []), answer].join('\n');
                return { content: [{ type: 'text' as const, text }] };
            } catch (error) {
                return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true };
            }
        });
    }
    return server;
}
