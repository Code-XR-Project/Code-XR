import * as vscode from 'vscode';
import * as path from 'path';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { listAgentTraceSources, summarizeSource } from '../../../core/agent-flow/agentTraceSources';
import { hasAgentFlowScene, openAgentFlowInScenes, waitForAgentFlowScene } from '../../../core/agent-flow/agentFlowService';
import type { AgentTraceSourceSummary } from '../../../core/agent-flow/agentFlowModels';
import { followNewestAgent, talkToFollowedChat } from '../../../core/server/analysis/followNewestAgent';
import { withFirstView } from '../../../core/server/analysis/firstView';
import { listActiveAnalyses } from '../../../core/analysis/session/activeAnalyses';
import { activityInbox, markSessionSeen, needingInput, nextNeedingInput, parseSeenSessions, type InboxSession, type SeenSessions } from '../../../core/agent-board/sessionInbox';

/** How long "Watch in XR" waits for the project XR analysis it started. */
const SCENE_WAIT_MS = 4 * 60 * 1000;

/** The whole project, every folder: without "Deep" the city would only have the files of the root folder (#1218). */
const ANALYZE_PROJECT_COMMAND = 'codeXR.analysis.analyzeProjectXRDeep';

/** #1218: what `/code-xr` does in Claude Code. */
export const AGENT_FLOW_OPEN_PROJECT_COMMAND = 'codeXR.agentFlow.openProject';
export const AGENT_FLOW_WATCH_COMMAND = 'codeXR.agentFlow.watch';
/** #942 (M1): the shared next-chat order, over the workspace's agent sessions. */
export const NEXT_AGENT_SESSION_COMMAND = 'codeXR.agentSessions.nextNeedingInput';
/** workspaceState: when the person last looked at each agent session (`SeenSessions`). */
const SEEN_KEY = 'codeXR.agentSessions.seen';

let workspaceState: vscode.Memento | undefined;
/** The session shown last, where "next" starts from. */
let lastShownId: string | null = null;
/** The order the last walk saw: a session it opened is then seen and leaves the order (`nextNeedingInput`). */
let lastWalkOrder: string[] = [];

function seenSessions(): SeenSessions {
    const now = Date.now();
    const stored = workspaceState?.get<unknown>(SEEN_KEY);
    const seen = parseSeenSessions(stored, now);
    if (stored === undefined) {
        // The first run starts the clock: activity before it counts as seen.
        void workspaceState?.update(SEEN_KEY, seen);
    }
    return seen;
}

function markSeen(id: string): void {
    lastShownId = id;
    void workspaceState?.update(SEEN_KEY, markSessionSeen(seenSessions(), id, Date.now()));
}

/**
 * #942 (M1): the workspace's agent sessions as inbox chats. The agents'
 * history says whether a session still runs, not whether it waits for an
 * approval, so "needs you" here means a finished session not seen since it changed.
 */
export function workspaceInbox(sessions: AgentTraceSourceSummary[] = listWorkspaceAgentSessions()): InboxSession[] {
    return activityInbox(sessions, seenSessions());
}

/** How many sessions of the workspace need the person (the tree's row shows it). */
export function countSessionsNeedingInput(sessions: AgentTraceSourceSummary[]): number {
    return needingInput(workspaceInbox(sessions)).length;
}

/** The workspace folder Agent Flow looks at: the first one (the project analysis' target). */
export function agentFlowWorkspaceRoot(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

export function listWorkspaceAgentSessions(): AgentTraceSourceSummary[] {
    const root = agentFlowWorkspaceRoot();
    return root ? listAgentTraceSources(root).map(summarizeSource) : [];
}

export function describeAge(updatedAt: number, now = Date.now()): string {
    const minutes = Math.max(0, Math.round((now - updatedAt) / 60000));
    if (minutes < 1) { return 'just now'; }
    if (minutes < 60) { return `${minutes} min ago`; }
    const hours = Math.round(minutes / 60);
    if (hours < 48) { return `${hours} h ago`; }
    return `${Math.round(hours / 24)} days ago`;
}

async function pickSession(sessions: AgentTraceSourceSummary[]): Promise<AgentTraceSourceSummary | undefined> {
    const picked = await vscode.window.showQuickPick(
        sessions.map((session) => ({
            label: session.label,
            description: `${session.agent}${session.live ? ' - live' : ''}`,
            detail: describeAge(session.updatedAt),
            session,
        })),
        { title: 'Watch an agent in XR', placeHolder: 'Pick the agent session to show on the analysis table' },
    );
    return picked?.session;
}

/**
 * "Watch agent flow in XR": pick an agent session of the workspace (Claude
 * Code or Codex, live or finished), make sure the project has an XR scene
 * (starting the project analysis when it has none), open the session there
 * and switch the scene to the Agent Flow analysis. The scene logic is the
 * shared core service; this is only the VS Code adapter.
 */
export async function watchAgentFlow(sourceId?: string): Promise<void> {
    const root = agentFlowWorkspaceRoot();
    if (!root) {
        void vscode.window.showWarningMessage('Open a folder first: Agent Flow shows the agent sessions of the workspace folder.');
        return;
    }
    const sessions = listWorkspaceAgentSessions();
    if (sessions.length === 0) {
        void vscode.window.showInformationMessage(
            `No agent sessions were found for ${path.basename(root)}. Code-XR looks for Claude Code transcripts in ~/.claude/projects and Codex sessions in ~/.codex/sessions whose working folder is this workspace.`,
        );
        return;
    }
    const session = sourceId ? sessions.find((candidate) => candidate.id === sourceId) : await pickSession(sessions);
    if (!session) {
        return;
    }
    if (!hasAgentFlowScene(root)) {
        await vscode.commands.executeCommand(ANALYZE_PROJECT_COMMAND);
        const ready = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'Code-XR: waiting for the project XR scene...' },
            () => waitForAgentFlowScene(root, SCENE_WAIT_MS),
        );
        if (!ready) {
            void vscode.window.showWarningMessage('The project XR scene did not start, so the agent session could not be shown. Run "Code-XR: Analyze Project (XR Deep)" and try again.');
            return;
        }
    }
    const reached = openAgentFlowInScenes(root, session.id);
    if (reached === 0) {
        void vscode.window.showWarningMessage('That agent session is no longer available.');
        return;
    }
    await talkToFollowedChat(root, session.id);
    markSeen(session.id);
    void vscode.window.showInformationMessage(`Agent Flow: showing "${session.label}" on the analysis table.`);
}

/** The server of the project's running XR analysis with every folder, or null. */
function runningProjectScene(root: string): string | null {
    const scene = listActiveAnalyses().find((analysis) => (
        analysis.analysisMode === 'XR' && analysis.isDeep && analysis.serverId !== null && path.relative(analysis.targetPath, root) === ''
    ));
    return scene?.serverId ?? null;
}

/**
 * "Open Project in Agent Flow" (#1218), what `/code-xr` does in Claude Code:
 * the whole project analysed, Agent Flow following the newest live chat, and
 * the page open. Run again, it opens the scene that is running.
 */
export async function openProjectInAgentFlow(): Promise<void> {
    const root = agentFlowWorkspaceRoot();
    if (!root) {
        void vscode.window.showWarningMessage('Open a folder first: Code-XR analyses the workspace folder and shows its agent sessions.');
        return;
    }
    const serverId = runningProjectScene(root);
    if (!serverId) {
        // The launch opens the page (or not: Auto-Open) already in Agent Flow, and says so when it cannot.
        await withFirstView(root, 'agent-flow', async () => vscode.commands.executeCommand(ANALYZE_PROJECT_COMMAND));
        return;
    }
    const { source, note } = await followNewestAgent(root);
    if (source) {
        markSeen(source.id);
    }
    if (note) {
        void vscode.window.showInformationMessage(`Code-XR: ${note}`);
    }
    await vscode.commands.executeCommand('codeXR.activeServers.open', serverId);
}

/**
 * #942 (M1): "Go to Next Agent Session Needing Input": the session after the
 * one shown last in the shared order (core/agent-board/sessionInbox),
 * wrapping round, opened on the XR analysis table like "Watch in XR".
 */
export async function goToNextAgentSession(): Promise<void> {
    if (!agentFlowWorkspaceRoot()) {
        void vscode.window.showWarningMessage('Open a folder first: Code-XR looks at the agent sessions of the workspace folder.');
        return;
    }
    const inbox = workspaceInbox();
    const next = nextNeedingInput(inbox, lastShownId, lastWalkOrder);
    lastWalkOrder = needingInput(inbox).map((session) => session.id);
    if (!next) {
        void vscode.window.showInformationMessage('No other agent session needs your input.');
        return;
    }
    await watchAgentFlow(next.id);
}

export function getAgentFlowCommandRegistrations(context?: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    workspaceState = context?.workspaceState;
    return [{
        id: AGENT_FLOW_OPEN_PROJECT_COMMAND,
        module: 'AI_AGENTS',
        description: 'Analyse the whole project and open it in Agent Flow on the newest live agent chat, as /code-xr does',
        handler: () => openProjectInAgentFlow(),
        errorMessage: 'The project could not be opened in Agent Flow',
    }, {
        id: AGENT_FLOW_WATCH_COMMAND,
        module: 'AI_AGENTS',
        description: 'Show an agent session (Claude Code, Codex) as the Agent Flow analysis in XR',
        handler: (sourceId?: unknown) => watchAgentFlow(typeof sourceId === 'string' ? sourceId : undefined),
        errorMessage: 'Agent Flow could not be opened',
    }, {
        id: NEXT_AGENT_SESSION_COMMAND,
        module: 'AI_AGENTS',
        description: 'Open the next agent session that needs the person, in the order the Code-XR IDE uses',
        handler: () => goToNextAgentSession(),
        errorMessage: 'The next agent session could not be opened',
    }];
}
