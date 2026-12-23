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
 * - the VS Code extension registers no MCP server (codexrMcpProvider.ts), so
 *   Copilot and other chats in VS Code get no Code-XR tools;
 * - the Agent Kit offers no show_city and no ui:// view;
 * - the IDE gives its agent chats no Code-XR MCP server and its built-in
 *   agent no analysis tools (the person's own @hotspots / @metrics stay).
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
