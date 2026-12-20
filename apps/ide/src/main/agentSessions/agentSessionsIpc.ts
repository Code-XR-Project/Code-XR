import type { IpcMainInvokeEvent } from '../host/desktop.ts';
import { AGENT_SESSION_CHANNELS } from '../../shared/agentSession.ts';
import type { AgentSessionsRuntime } from './agentSessionsRuntime.ts';

type Handle = (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => void;

/**
 * AF1: the main-process side of `window.codexr.agentSessions`, registered
 * through ipc.ts's `handle` so the trusted-frame check applies. The renderer
 * is not trusted: every argument goes to the service as `unknown` and is
 * validated there, and the calling window (never an id the page sends) decides
 * which folder a chat belongs to. Only the documented members are returned.
 */
export function registerAgentSessionHandlers(handle: Handle, runtime: AgentSessionsRuntime): void {
    const { service, portOf } = runtime;
    const C = AGENT_SESSION_CHANNELS;
    handle(C.listAgents, (event) => service.listAgents(portOf(event.sender)));
    handle(C.probeAgent, (event, ref) => service.probeAgent(portOf(event.sender), ref));
    handle(C.saveCustomAgent, (event, input, id) => service.saveCustomAgent(portOf(event.sender), input, id, (line) => runtime.confirmCustomAgent(event.sender, line)));
    handle(C.removeCustomAgent, (event, id) => service.removeCustomAgent(portOf(event.sender), id));
    // #313/#314: local models run the IDE's own agent, so saving one needs no command-line confirmation.
    handle(C.saveLocalModel, (event, input, id) => service.saveLocalModel(portOf(event.sender), input, id));
    handle(C.removeLocalModel, (event, id) => service.removeLocalModel(portOf(event.sender), id));
    handle(C.listLocalModels, (event, server, baseUrl, apiKey, id) => service.listLocalModels(portOf(event.sender), server, baseUrl, apiKey, id));
    handle(C.detectLocalServers, (event) => service.detectLocalServers(portOf(event.sender)));
    // #770: the remembered "always" answers: list, revoke one, revoke all.
    handle(C.listDecisions, () => service.listDecisions());
    handle(C.revokeDecision, (_event, agentRef, toolKind) => service.revokeDecision(agentRef, toolKind));
    handle(C.clearDecisions, () => service.clearDecisions());
    handle(C.login, (event, ref, methodId, cols, rows) => service.login(portOf(event.sender), ref, methodId, cols, rows));
    handle(C.signInWithKey, (event, ref, methodId, apiKey) => service.signInWithKey(portOf(event.sender), ref, methodId, apiKey));
    handle(C.forgetKey, (event, ref) => service.forgetKey(portOf(event.sender), ref));
    handle(C.listProjects, (event) => service.listProjects(portOf(event.sender)));
    handle(C.get, (event, id) => service.get(portOf(event.sender), id));
    handle(C.create, (event, ref, options) => service.create(portOf(event.sender), ref, options));
    handle(C.prompt, (event, id, text, attachments) => service.prompt(portOf(event.sender), id, text, attachments));
    handle(C.cancel, (event, id, options) => service.cancel(portOf(event.sender), id, options));
    handle(C.steer, (event, id, text, attachments) => service.steer(portOf(event.sender), id, text, attachments));
    handle(C.askSide, (event, id, question) => service.askSide(portOf(event.sender), id, question));
    handle(C.closeSide, (event, id, sideId) => service.closeSide(portOf(event.sender), id, sideId));
    handle(C.cancelSubagent, (event, id, subagentId) => service.cancelSubagent(portOf(event.sender), id, subagentId));
    handle(C.respondPermission, (event, id, requestId, optionId) => service.respondPermission(portOf(event.sender), id, requestId, optionId));
    handle(C.setMode, (event, id, modeId) => service.setMode(portOf(event.sender), id, modeId));
    handle(C.setConfigOption, (event, id, optionId, valueId) => service.setConfigOption(portOf(event.sender), id, optionId, valueId));
    handle(C.rename, (event, id, title) => service.rename(portOf(event.sender), id, title));
    handle(C.remove, (event, id, options) => service.remove(portOf(event.sender), id, options));
    handle(C.markRead, (event, id) => service.markRead(portOf(event.sender), id));
    handle(C.reconnect, (event, id) => service.reconnect(portOf(event.sender), id));
    // #942: snoozes live beside the chat store; the time is computed in main from the kind.
    handle(C.snooze, (event, id, kind) => service.snooze(portOf(event.sender), id, kind));
    handle(C.unsnooze, (event, id) => service.unsnooze(portOf(event.sender), id));
    handle(C.listPrompts, (event, id) => service.listPrompts(portOf(event.sender), id));
    // #944: the files are found from the chat's own folder in main; no path comes from the page.
    handle(C.contextFiles, (event, id) => service.contextFiles(portOf(event.sender), id));
    // #945: the folder and the analysis are the window's own; the page only names the file (checked in main).
    handle(C.instructionsDraft, (event, file) => runtime.instructionsDraft(event.sender, file));
    // #538: the query is bounded and the chats read in main; the export's text and path never come from the page.
    handle(C.searchChats, (event, query) => service.searchChats(portOf(event.sender), query));
    handle(C.exportMarkdown, (event, id) => runtime.exportMarkdown(event.sender, id));
    handle(C.watchInXr, (event, id) => service.watchInXr(portOf(event.sender), id));
    handle(C.changes, (event, id) => service.changes(portOf(event.sender), id));
    handle(C.changeDiff, (event, id, filePath) => service.changeDiff(portOf(event.sender), id, filePath));
    handle(C.keepChanges, (event, id, paths) => service.keepChanges(portOf(event.sender), id, paths));
    handle(C.undoChanges, (event, id, paths) => service.undoChanges(portOf(event.sender), id, paths));
    handle(C.keepHunks, (event, id, filePath, hunkIds) => service.keepHunks(portOf(event.sender), id, filePath, hunkIds));
    handle(C.undoHunks, (event, id, filePath, hunkIds) => service.undoHunks(portOf(event.sender), id, filePath, hunkIds));
    // #948: the edit and its file are looked up from the tool call id in main.
    handle(C.pendingEdit, (event, id, toolCallId) => service.pendingEdit(portOf(event.sender), id, toolCallId));
    handle(C.pendingEditImpact, (event, id, toolCallId) => runtime.pendingEditImpact(event.sender, id, toolCallId));
    handle(C.previewRestore, (event, id, checkpointId) => service.previewRestore(portOf(event.sender), id, checkpointId));
    handle(C.restoreCheckpoint, (event, id, checkpointId) => service.restoreCheckpoint(portOf(event.sender), id, checkpointId));
    // #946: the folder is the chat's own; the request's branch and the diff's commit and paths are checked in the service.
    handle(C.compareBases, (event, id) => service.compareBases(portOf(event.sender), id));
    handle(C.compareChanges, (event, id, request) => service.compareChanges(portOf(event.sender), id, request));
    handle(C.compareDiff, (event, id, commit, filePath, oldPath) => service.compareDiff(portOf(event.sender), id, commit, filePath, oldPath));
    // #531: the message, the worktree choice and the restore consent are checked in main.
    handle(C.fork, (event, id, messageId, options) => service.fork(portOf(event.sender), id, messageId, options));
    // AF12: the worktree is looked up from the chat id in main; no path from the page is used.
    handle(C.worktreeAvailability, (event) => service.worktreeAvailability(portOf(event.sender)));
    handle(C.worktreeStatus, (event, id) => service.worktreeStatus(portOf(event.sender), id));
    handle(C.worktreeCommit, (event, id, message) => service.worktreeCommit(portOf(event.sender), id, message));
    handle(C.worktreeMerge, (event, id, strategy) => service.worktreeMerge(portOf(event.sender), id, strategy));
    handle(C.worktreeDiscard, (event, id) => service.worktreeDiscard(portOf(event.sender), id));
    handle(C.listImportable, (event, ref) => service.listImportable(portOf(event.sender), ref));
    handle(C.importSessions, (event, ref, sessions) => service.importSessions(portOf(event.sender), ref, sessions));
    // #431, #986: opening a chat on claude.ai asks natively while the setting is "ask"; bringing one in always asks.
    handle(C.setRemoteControl, (event, id, on) => service.setRemoteControl(portOf(event.sender), id, on, () => runtime.confirmRemoteControl(event.sender)));
    handle(C.importFromWeb, (event, ref, link, cols, rows) => service.importFromWeb(portOf(event.sender), ref, link, cols, rows, (line) => runtime.confirmImportFromWeb(event.sender, line)));
    handle(C.continueInTerminal, (event, id, cols, rows) => service.continueInTerminal(portOf(event.sender), id, cols, rows));
    // "Open in": only a target id crosses; main builds the app link from the chat's own session id.
    handle(C.openInApp, (event, id, target) => service.openInApp(portOf(event.sender), id, target));
    // #953, #985: sync is local and reversible; it is on by default and asks nothing.
    handle(C.setChatSync, (event, ref, on) => service.setChatSync(portOf(event.sender), ref, on));
    // AF2: the registry is read only on request; installing and removing ask natively first.
    handle(C.describeInstall, (event, presetId) => service.describeInstall(portOf(event.sender), presetId));
    handle(C.install, (event, presetId) => service.installAgent(portOf(event.sender), presetId, (description) => runtime.confirmInstall(event.sender, description)));
    handle(C.uninstall, (event, presetId) => service.uninstallAgent(portOf(event.sender), presetId, (packageName, version) => runtime.confirmUninstall(event.sender, packageName, version)));
    // #523: only while the calling window is not focused; the text is bounded there.
    handle(C.systemNotify, (event, id, notice) => runtime.systemNotify(event.sender, id, notice));
}
