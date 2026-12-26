import * as path from 'path';
import * as vscode from 'vscode';
import { readMetrics, type FileMetrics } from '../../../core/agent-context/analysisFiles';
import { followedAgentSessions, replayAgentFlowInScenes } from '../../../core/agent-flow/agentFlowScenes';
import { ExecutePython } from '../../../core/analysis/python/executePython';
import { measureFileVersions } from '../../../core/metrics/fileVersionMeasure';
import { parseFunctionMetrics } from '../../../core/metrics/functionMetrics';
import { newestAgentSession } from '../../../core/server/analysis/followNewestAgent';
import { readLastTurn } from '../../../core/server/analysis/lastTurn';
import { measureAgain, openSceneOf, refreshInPlace, showInPages, type OpenScene } from '../../../core/server/analysis/openScene';
import { revealInScene } from '../../../core/server/analysis/sceneReveal';
import type { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { fileMetricRows, hotspotRows, lastTurnRows, type CodeList } from '../services/sceneReports';
import { agentFlowWorkspaceRoot, listWorkspaceAgentSessions } from './agentFlowCommands';

/**
 * #1221: what `/code-xr focus`, `replay`, `refresh`, `hotspots`, `metrics` and
 * `turn` do in Claude Code, on the scene the extension serves. The work is the
 * core's; these pick what to act on and show the answer.
 */

export const SCENE_COMMANDS_COMMAND = 'codeXR.scene.commands';
const CLAUDE_CODE = 'claude-code:';
const REPLAY_CHOICES = [1, 2, 3, 5, 10] as const;

export const NO_OPEN_SCENE = 'No Code-XR scene of a folder is running. Run "Code-XR: Open Project in Agent Flow" first.';

const say = (message: string): void => { void vscode.window.showInformationMessage(message); };
const working = <T>(title: string, task: () => Promise<T>): Thenable<T> => (
    vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Code-XR: ${title}` }, task)
);

/** The scene of the workspace folder, or the newest one; tells the person when there is none. */
function openScene(file?: string): OpenScene | null {
    const root = agentFlowWorkspaceRoot();
    const scene = file ? openSceneOf(file) : (root ? openSceneOf(root) : null) ?? openSceneOf();
    if (!scene) {
        say(file ? `No running Code-XR scene has ${path.basename(file)}. ${NO_OPEN_SCENE}` : NO_OPEN_SCENE);
    }
    return scene;
}

/** The page of a scene, where analyses open (Auto-Open does not matter: the person asked to see it). */
const openPage = (scene: OpenScene) => async (): Promise<boolean> => {
    await vscode.commands.executeCommand('codeXR.activeServers.open', scene.serverId);
    return true;
};

async function pickCode(list: CodeList, root: string, empty: string): Promise<void> {
    if (list.rows.length === 0) {
        say(empty);
        return;
    }
    const picked = await vscode.window.showQuickPick(list.rows, { title: list.title, placeHolder: list.placeHolder, matchOnDescription: true });
    if (!picked?.file) {
        return;
    }
    const at = new vscode.Position(Math.max(0, (picked.line ?? 1) - 1), 0);
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, picked.file)), { selection: new vscode.Range(at, at) });
}

/** The file's numbers as they are now: the watcher may still be waiting to measure the last change. */
async function freshMetrics(scene: OpenScene): Promise<FileMetrics[]> {
    await measureAgain(scene.sessionId, { force: false }).catch(() => undefined);
    return readMetrics(scene.analysisDir);
}

/** The file the person means: the one the menu was opened on, else the one in the editor. */
function targetFile(resource: unknown): string | null {
    const uri = resource instanceof vscode.Uri ? resource : vscode.window.activeTextEditor?.document.uri;
    if (uri?.scheme === 'file') {
        return uri.fsPath;
    }
    say('Open a file first, or choose one in the explorer.');
    return null;
}

export async function goToFile(resource?: unknown): Promise<void> {
    const file = targetFile(resource);
    const scene = file && openScene(file);
    if (file && scene) {
        await showInPages(scene.serverId, openPage(scene), () => revealInScene(file, [scene.serverId], { moveCamera: true }));
    }
}

export async function replayTurns(): Promise<void> {
    const scene = openScene();
    if (!scene) {
        return;
    }
    // The chat on the table, else the one that would be followed now.
    const session = followedAgentSessions(scene.target).at(-1) ?? newestAgentSession(scene.target).source?.id;
    if (!session) {
        say('There is nothing to replay: no Claude Code or Codex chat was found for this folder.');
        return;
    }
    const picked = await vscode.window.showQuickPick(
        REPLAY_CHOICES.map((turns) => ({ label: turns === 1 ? 'The last turn' : `The last ${turns} turns`, turns })),
        { title: 'Replay in Agent Flow', placeHolder: 'How much of the chat to play again' },
    );
    if (!picked) {
        return;
    }
    if (replayAgentFlowInScenes(scene.target, session, picked.turns) === 0) {
        void vscode.window.showWarningMessage('Agent Flow could not be opened in this scene.');
        return;
    }
    await showInPages(scene.serverId, openPage(scene), null);
}

export async function measureSceneAgain(): Promise<void> {
    const scene = openScene();
    if (scene) {
        await working(`measuring ${path.basename(scene.target)} again...`, () => refreshInPlace(scene.sessionId));
        say(`${path.basename(scene.target)} is measured again. The open scene is up to date.`);
    }
}

export async function showHotspots(): Promise<void> {
    const scene = openScene();
    if (scene) {
        const records = await working('looking for hotspots...', () => freshMetrics(scene));
        await pickCode(hotspotRows(records), scene.target, 'No hotspot: no analysed file has a function with any complexity.');
    }
}

export async function showFileMetrics(context: vscode.ExtensionContext, resource?: unknown): Promise<void> {
    const file = targetFile(resource);
    const scene = file && openScene(file);
    if (!file || !scene) {
        return;
    }
    const relative = path.relative(scene.target, file).split(path.sep).join('/');
    const list = await working(`measuring ${path.basename(file)}...`, async () => {
        const record = (await freshMetrics(scene)).find((candidate) => candidate.relativePath === relative);
        if (!record) {
            return null;
        }
        const payload = await new ExecutePython(context).executeFunctionMetrics(file, 'file', scene.target);
        return fileMetricRows(record, parseFunctionMetrics(payload)[0]?.functions ?? []);
    });
    if (list) {
        await pickCode(list, scene.target, '');
    } else {
        say(`The scene has no metrics of ${relative}: it is not source code Code-XR measures, or it is in an excluded folder.`);
    }
}

/** What the last prompt of the followed Claude Code chat changed, or of the newest one of the folder. Needs no scene. */
export async function showLastTurn(context: vscode.ExtensionContext): Promise<void> {
    const root = agentFlowWorkspaceRoot();
    if (!root) {
        say('Open a folder first: Code-XR looks at the Claude Code chats of the workspace folder.');
        return;
    }
    const session = followedAgentSessions(root).filter((id) => id.startsWith(CLAUDE_CODE)).at(-1)
        ?? listWorkspaceAgentSessions().find((candidate) => candidate.id.startsWith(CLAUDE_CODE))?.id;
    const turn = session ? readLastTurn(root, session.slice(CLAUDE_CODE.length)) : null;
    if (!turn) {
        say('No Claude Code chat of this folder has a prompt yet. Codex does not record what its files were before, so its chats cannot be compared.');
        return;
    }
    const python = new ExecutePython(context);
    const deltas = turn.files.length === 0 ? [] : await working('measuring what the last prompt changed...', () => (
        measureFileVersions(turn.files, (target, files) => python.executeFunctionMetricsForFiles(target, files))
    ));
    await pickCode(lastTurnRows(turn, deltas), root, 'The last prompt changed no file, or only through shell commands, which the chat does not record.');
}

interface SceneCommand {
    readonly id: string;
    /** As in the quick pick; package.json has the palette's title. */
    readonly label: string;
    readonly detail: string;
    readonly run: (context: vscode.ExtensionContext, resource?: unknown) => Promise<void>;
}

export const SCENE_COMMANDS: readonly SceneCommand[] = [
    { id: 'codeXR.scene.goToFile', label: '$(target) Go to this file', detail: 'Takes the camera to the building of the file in the editor', run: (_context, resource) => goToFile(resource) },
    { id: 'codeXR.scene.replay', label: '$(history) Replay the last turns', detail: 'Agent Flow plays again what your AI agent did', run: () => replayTurns() },
    { id: 'codeXR.scene.measureAgain', label: '$(refresh) Measure again now', detail: 'In the scene that is open, without waiting for the automatic refresh', run: () => measureSceneAgain() },
    { id: 'codeXR.scene.hotspots', label: '$(flame) Hotspots', detail: 'The files that are complex and change often', run: () => showHotspots() },
    { id: 'codeXR.scene.fileMetrics', label: '$(graph) Metrics of this file', detail: 'The measurements of the file in the editor and of its functions', run: showFileMetrics },
    { id: 'codeXR.scene.lastTurn', label: '$(diff) What the last prompt changed', detail: 'Files, functions and complexity, from your Claude Code chat', run: (context) => showLastTurn(context) },
];

async function pickSceneCommand(context: vscode.ExtensionContext): Promise<void> {
    const picked = await vscode.window.showQuickPick(SCENE_COMMANDS, { title: 'The open scene', placeHolder: 'What to do' });
    await picked?.run(context);
}

export function getSceneCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    return [{
        id: SCENE_COMMANDS_COMMAND,
        module: 'AI_AGENTS',
        description: 'Choose what to do on the open scene',
        handler: () => pickSceneCommand(context),
        errorMessage: 'The command could not run on the scene',
    }, ...SCENE_COMMANDS.map(({ id, detail, run }): ExtensionCommandRegistration => ({
        id,
        module: 'AI_AGENTS',
        description: detail,
        handler: (resource?: unknown) => run(context, resource),
        errorMessage: 'The command could not run on the scene',
    }))];
}
