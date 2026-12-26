/**
 * The switch for the analysis data Code-XR gives AI agents (#1120).
 *
 * Adrián, 2026-12-21: for now Code-XR offers agents one thing only, the
 * launcher. `/code-xr` (the Agent Kit) analyses the project and opens the
 * scene in the browser, and gives the agent nothing to read: no metrics,
 * briefing, file risk, hot spots, city or dependency queries. Every host
 * asks this switch, and none of that code is deleted:
 *
 * - createCodexrMcpServer (codexrMcpServer.ts) offers no analysis query and
 *   only the launch actions (analyze_project, open_scene, stop_scene), whose answers say
 *   where the scene is and nothing about the code, focus_file (#1141), which
 *   points the scene at a file the agent names and reads nothing, and the Agent Kit's
 *   clean_chats (#1139), which deletes chat transcripts and reads no code, and
 *   run_command (#1144) and plugin_event (#1162), which the kit's own plugin calls;
 * - the VS Code extension offers its MCP server (codexrMcpProvider.ts) only
 *   for the kinds of data #1215 lifts (below); with all of them off, Copilot
 *   and other chats in VS Code get no Code-XR tools;
 * - the Agent Kit offers no show_city and no ui:// view;
 * - the IDE gives its agent chats no Code-XR MCP server and its built-in
 *   agent no analysis tools (the person's own @hotspots / @metrics stay).
 *
 * #1215 lifts it for three kinds of data the person chooses in settings
 * (below); everything else stays paused.
 *
 * To give the agents the data again, set it to false. CODEXR_AGENT_DATA_TOOLS=1
 * in the environment turns them on for one process (the tests of the paused
 * code, a developer trying them).
 */
export const AGENT_DATA_TOOLS_PAUSED = true;

/**
 * The action tools a launcher-only server offers while the data tools are paused (clean_chats, run_command,
 * plugin_event and the voice tools only where the host serves them: the Agent Kit). The voice tools (#1159) carry the
 * person's own words from the scene to the chat and its answer back; they are hidden from the model.
 */
export const LAUNCH_ACTION_TOOLS: readonly string[] = Object.freeze(['analyze_project', 'open_scene', 'focus_file', 'stop_scene', 'clean_chats', 'run_command', 'plugin_event', 'voice_listen', 'voice_reply', 'voice_leave']);

export function agentDataToolsPaused(env: NodeJS.ProcessEnv = process.env): boolean {
    return AGENT_DATA_TOOLS_PAUSED && env['CODEXR_AGENT_DATA_TOOLS'] !== '1';
}

/**
 * #1215: the data Claude (or any agent) may ask Code-XR for while the rest is
 * paused, chosen by the person in each host's settings (`agentData.*` of
 * packages/user-preferences). The kinds come from the experiments of
 * 2026-12-23 (round 2): each one is something the agent cannot work out by
 * itself from the code, and each one changed what it did.
 *
 * - sceneSelection: the building or record the person last clicked in the scene;
 * - agentTurns: what each turn of the agent's chat changed (Agent Flow);
 * - metrics: complexity hot spots and per-file (and, where measured, per-function) metrics.
 */
export type AgentDataKind = 'sceneSelection' | 'agentTurns' | 'metrics';

export const AGENT_DATA_KINDS: readonly AgentDataKind[] = Object.freeze(['sceneSelection', 'agentTurns', 'metrics']);

/** The query tools each kind opens. */
export const AGENT_DATA_TOOLS: Readonly<Record<AgentDataKind, readonly string[]>> = Object.freeze({
    sceneSelection: Object.freeze(['get_scene_selection']),
    agentTurns: Object.freeze(['get_agent_turns']),
    metrics: Object.freeze(['get_hotspots', 'get_metrics', 'get_functions']),
});

/** The environment variable a host hands its MCP server: the kinds on, separated by commas (`none` for none). */
export const AGENT_DATA_VARIABLE = 'CODEXR_AGENT_DATA';

const isKind = (value: string): value is AgentDataKind => (AGENT_DATA_KINDS as readonly string[]).includes(value);

/** The kinds a process may serve: from CODEXR_AGENT_DATA, or all three when nothing says otherwise. */
export function agentDataKinds(env: NodeJS.ProcessEnv = process.env): readonly AgentDataKind[] {
    const given = env[AGENT_DATA_VARIABLE];
    if (given === undefined) {
        return AGENT_DATA_KINDS;
    }
    return AGENT_DATA_KINDS.filter((kind) => given.split(',').map((part) => part.trim()).filter(isKind).includes(kind));
}

/** The kinds a host's scene preferences (`scenePreferencesPayload`, `agentData`) turn on; all of them when it set none. */
export function agentDataKindsOfPreferences(preferences: object): readonly AgentDataKind[] {
    const agentData = (preferences as { agentData?: Partial<Record<AgentDataKind, unknown>> }).agentData;
    return AGENT_DATA_KINDS.filter((kind) => agentData?.[kind] !== false);
}

/** The value of CODEXR_AGENT_DATA for the kinds a host's settings turn on. */
export function agentDataVariable(enabled: (kind: AgentDataKind) => boolean): string {
    const kinds = AGENT_DATA_KINDS.filter(enabled);
    return kinds.length ? kinds.join(',') : 'none';
}

/** The kind a query tool belongs to; undefined for a tool no kind opens. */
export function agentDataKindOf(tool: string): AgentDataKind | undefined {
    return AGENT_DATA_KINDS.find((kind) => AGENT_DATA_TOOLS[kind].includes(tool));
}

/** Whether a host offers a query tool: every one when nothing is paused, else only those of the kinds on. */
export function agentDataToolAllowed(tool: string, kinds: readonly AgentDataKind[] = agentDataKinds(), env: NodeJS.ProcessEnv = process.env): boolean {
    if (!agentDataToolsPaused(env)) {
        return true;
    }
    const kind = agentDataKindOf(tool);
    return kind !== undefined && kinds.includes(kind);
}
