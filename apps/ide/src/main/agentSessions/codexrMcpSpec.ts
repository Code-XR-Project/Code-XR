import path from 'node:path';
import { AGENT_DATA_VARIABLE } from '@codexr/core/agent-context/agentDataTools';

/**
 * The stdio MCP server spec that hands Code-XR's analysis to an external
 * agent (AF10). The IDE passes it in ACP `session/new` (`mcpServers`), and
 * the agent (Claude Code, Codex, Gemini CLI) starts the server itself.
 *
 * The server is the IDE's own bundle out/codexrMcp/index.cjs, run by the
 * IDE's own Node (the sidecar's `execPath`): no system Node is needed, and
 * ACP wants an absolute command, which `execPath` is.
 *
 * `appPath` (app.getAppPath()) is the folder that holds out/, in the source
 * tree and in the installed resources alike, so both layouts resolve the same
 * way. `isPackaged` is accepted so a caller passes the whole picture and a
 * future layout difference has a place to go.
 */

export interface CodexrMcpSpecOptions {
    /** process.execPath of the sidecar: the Node it runs on (CODEXR_NODE, or the bundled one). */
    readonly execPath: string;
    /** app.getAppPath(): the folder that holds out/. */
    readonly appPath: string;
    /** The project open in the window (absolute). */
    readonly root: string;
    /** The window's analysis output folder, or null when no analysis has run. */
    readonly analysisDir: string | null;
    /**
     * O22 (#524): the project's live state file, rewritten by the IDE as the
     * scene opens, refreshes and closes; the server reads it on every call.
     * `--analysis` stays as the fallback until the file is first written.
     */
    readonly stateFile?: string | null;
    readonly isPackaged: boolean;
    /** #1215: CODEXR_AGENT_DATA, the kinds of data the person lets agents ask for; absent: the server's default (all). */
    readonly agentData?: string;
}

/** ACP's McpServerStdio: `env` is a list of name/value pairs, not a map. */
export interface CodexrMcpServerSpec {
    readonly name: string;
    readonly command: string;
    readonly args: string[];
    readonly env: { name: string; value: string }[];
}

export const CODEXR_MCP_SERVER_NAME = 'code-xr';

/** The bundle's path inside `appPath` (see the build target in scripts/viteConfigs.mjs). */
export function codexrMcpEntry(appPath: string): string {
    return path.join(appPath, 'out', 'codexrMcp', 'index.cjs');
}

export function codexrMcpServerSpec(options: CodexrMcpSpecOptions): CodexrMcpServerSpec {
    return {
        name: CODEXR_MCP_SERVER_NAME,
        command: options.execPath,
        args: [
            codexrMcpEntry(options.appPath), '--root', options.root, '--analysis', options.analysisDir ?? '',
            ...(options.stateFile ? ['--state', options.stateFile] : []),
        ],
        env: options.agentData === undefined ? [] : [{ name: AGENT_DATA_VARIABLE, value: options.agentData }],
    };
}
