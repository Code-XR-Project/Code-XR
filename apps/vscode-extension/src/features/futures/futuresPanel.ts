import * as fs from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { ExecutePython } from '../../core/analysis/python/executePython';
import { isSupportedExtension } from '../../core/analysis/languages/supportedLanguages';
import { sourcePathCheck } from '../../core/metrics/branchMetricsCompare';
import { claudeCodeFutureAgent } from '../../core/futures/claudeCodeFutureAgent';
import { compareFutures, futuresMarkdown } from '../../core/futures/futuresCompare';
import type { FuturesSession } from '../../core/futures/futuresModels';
import { DEFAULT_FUTURE_STRATEGIES } from '../../core/futures/futuresPlan';
import { branchMetricsMeasure, FuturesController, gitTextIn, shellTestRunner, worktreeWorkspaces, type FuturesPorts } from '../../core/futures/futuresOrchestrator';
import { futuresPageHtml, parseFuturesAction, type FuturesPageAction, type FuturesPageState } from '../../core/futures/futuresPage';
import { latestFuturesSession, resolveFuturesDir } from '../../core/futures/futuresStore';
import { getActiveServerRegistry } from '../../core/server/registry/activeServerRegistry';
import { claudeOnPath } from '../../core/voice/claudeCodeInterpreter';
import { getLogger } from '../../platform/logging/sink';

/**
 * #1003 (FU3): the Alternative futures panel of the VS Code extension. The
 * page is the shared core's (core/futures/futuresPage.ts); this file maps its
 * actions onto VS Code and runs the shared `FuturesController` with the
 * extension's ports: headless Claude Code sessions as the agents (one
 * `claude -p --session-id` per future, so each is a real Claude Code session
 * that `claude --resume` continues), the Python backend through the branch
 * comparison (#946) as the measure, the person's test command, and worktrees
 * kept in the extension's global storage, outside every project.
 *
 * The session file in the git common dir is the source of truth: the panel
 * watches it, so an adoption made from the XR scene (the analysis server
 * writes the file) or a session run by the Code-XR IDE shows up here.
 */

const logger = getLogger('FUTURES');
/** By id, not by import (a feature never imports another): features/analysis/commands/revealInSceneCommand.ts. */
const REVEAL_IN_SCENE_COMMAND = 'codeXR.analysis.revealInScene';
const ANALYZE_DIRECTORY_XR_COMMAND = 'codeXR.analysis.analyzeDirectoryXR';
export const CLAUDE_MISSING_MESSAGE = 'Alternative futures run Claude Code, and the claude command was not found on PATH. Install Claude Code (https://claude.com/claude-code), sign in once in a terminal, then reopen this panel.';

interface PanelState {
    panel: vscode.WebviewPanel;
    root: string;
    controller: FuturesController | null;
    /** The session shown when no controller of this window owns it (read from the file). */
    stored: FuturesSession | null;
    dir: string | null;
    busy: string | null;
    error: string | null;
    watcher: fs.FSWatcher | null;
    reloadTimer: NodeJS.Timeout | null;
}

let current: PanelState | null = null;

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function sessionOf(state: PanelState): FuturesSession | null {
    return state.controller?.current ?? state.stored;
}

function pageState(state: PanelState): FuturesPageState {
    const session = sessionOf(state);
    const claude = claudeOnPath();
    return {
        folderName: path.basename(state.root),
        session,
        comparison: session ? compareFutures(session) : null,
        defaults: DEFAULT_FUTURE_STRATEGIES,
        agentAvailable: claude !== null,
        agentMissingMessage: claude ? null : CLAUDE_MISSING_MESSAGE,
        busy: state.busy,
        error: state.error,
        sceneRunning: getActiveServerRegistry().getRunningServerCount() > 0,
    };
}

function render(state: PanelState): void {
    void state.panel.webview.postMessage({ type: 'state', state: pageState(state) });
}

function ports(context: vscode.ExtensionContext): FuturesPorts {
    const launch = claudeOnPath();
    if (!launch) {
        throw new Error(CLAUDE_MISSING_MESSAGE);
    }
    const storage = path.join(context.globalStorageUri.fsPath, 'worktrees');
    fs.mkdirSync(storage, { recursive: true });
    const python = new ExecutePython(context);
    return {
        agent: claudeCodeFutureAgent({ launch }),
        measure: branchMetricsMeasure((target, files) => python.executeFunctionMetricsForFiles(target, files), sourcePathCheck(isSupportedExtension)),
        tests: shellTestRunner,
        workspaces: worktreeWorkspaces(storage),
    };
}

function isClosed(session: FuturesSession | null): boolean {
    return session?.status === 'adopted' || session?.status === 'discarded';
}

/** The session file changed on disk: show it unless this window is running it. */
async function reloadFromDisk(state: PanelState): Promise<void> {
    if (!state.dir) {
        return;
    }
    const latest = await latestFuturesSession(state.dir);
    const live = state.controller?.current;
    const sameSession = !!live && latest?.id === live.id;
    if (sameSession && !isClosed(latest)) {
        return;
    }
    if (sameSession) {
        // Closed elsewhere (the XR scene adopted or discarded it): the file wins.
        state.controller = null;
    }
    if (!state.controller) {
        state.stored = latest;
    }
    render(state);
}

function watch(state: PanelState): void {
    if (!state.dir || state.watcher) {
        return;
    }
    try {
        fs.mkdirSync(state.dir, { recursive: true });
        state.watcher = fs.watch(state.dir, () => {
            if (state.reloadTimer) {
                clearTimeout(state.reloadTimer);
            }
            state.reloadTimer = setTimeout(() => void reloadFromDisk(state), 300);
        });
    } catch (error) {
        logger.debug(() => `[CodeXR][Futures] cannot watch ${state.dir}: ${message(error)}`);
    }
}

async function withBusy(state: PanelState, label: string, task: () => Promise<void>): Promise<void> {
    state.busy = label;
    state.error = null;
    render(state);
    try {
        await task();
    } catch (error) {
        state.error = message(error);
    } finally {
        state.busy = null;
        render(state);
    }
}

async function start(context: vscode.ExtensionContext, state: PanelState, action: Extract<FuturesPageAction, { type: 'start' }>): Promise<void> {
    await withBusy(state, 'Creating the worktrees…', async () => {
        const controller = await FuturesController.start({
            projectRoot: state.root,
            task: action.task,
            strategies: action.strategies,
            testCommand: action.testCommand,
            host: 'vscode',
        }, ports(context));
        state.controller = controller;
        state.stored = null;
        state.dir = controller.folder;
        watch(state);
        controller.onChange(() => render(state));
        void controller.run().then((session) => {
            const ready = session.futures.filter((future) => future.status === 'ready').length;
            void vscode.window.showInformationMessage(`Code-XR: alternative futures finished, ${ready} of ${session.futures.length} ready to compare.`, 'Show').then((choice) => {
                if (choice) {
                    state.panel.reveal();
                }
            });
        });
    });
}

/** A controller for the shown session: the live one, or one reopened from the file (to adopt or discard it). */
function controllerFor(context: vscode.ExtensionContext, state: PanelState): FuturesController {
    if (state.controller) {
        return state.controller;
    }
    if (!state.stored || !state.dir) {
        throw new Error('There is no futures session to act on.');
    }
    const reopened = FuturesController.open(state.stored, state.dir, ports(context));
    state.controller = reopened;
    reopened.onChange(() => render(state));
    return reopened;
}

async function showDiff(state: PanelState, futureId: string): Promise<void> {
    const session = sessionOf(state);
    const future = session?.futures.find((entry) => entry.id === futureId);
    if (!session || !future?.commit) {
        return;
    }
    const diff = await gitTextIn(session.repoRoot)(['diff', '--stat', '--patch', '-M', session.baseCommit, future.commit, '--']);
    const document = await vscode.workspace.openTextDocument({ language: 'diff', content: `# Future ${future.id} · ${future.strategy.label}\n# ${future.branch}\n\n${diff}` });
    await vscode.window.showTextDocument(document, { preview: true });
}

function openSession(state: PanelState, futureId: string): void {
    const session = sessionOf(state);
    const future = session?.futures.find((entry) => entry.id === futureId);
    if (!session || !future?.agentSessionId) {
        return;
    }
    const cwd = future.cwd && fs.existsSync(future.cwd) ? future.cwd : null;
    if (!cwd) {
        void vscode.window.showInformationMessage(`Future ${future.id}'s worktree was removed, so its Claude Code session (${future.agentSessionId}) can no longer be resumed in place. It stays in Claude Code's history.`);
        return;
    }
    const terminal = vscode.window.createTerminal({ name: `Future ${future.id} · Claude Code`, cwd });
    terminal.show();
    terminal.sendText(`claude --resume ${future.agentSessionId}`);
}

async function openInXr(state: PanelState): Promise<void> {
    const session = sessionOf(state);
    if (getActiveServerRegistry().getRunningServerCount() > 0 && session) {
        const changed = session.futures.flatMap((future) => future.report?.files ?? []).find((file) => file.status !== 'deleted');
        const file = path.join(session.projectRoot, changed?.path ?? '');
        await vscode.commands.executeCommand(REVEAL_IN_SCENE_COMMAND, vscode.Uri.file(file), { mode: 'futures' });
        return;
    }
    await vscode.commands.executeCommand(ANALYZE_DIRECTORY_XR_COMMAND, vscode.Uri.file(state.root));
    void vscode.window.showInformationMessage('Code-XR: the XR scene is starting. Choose "Alternative futures" in the analysis table to see one city per future.');
}

async function openReport(state: PanelState): Promise<void> {
    const session = sessionOf(state);
    if (!session) {
        return;
    }
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: futuresMarkdown(session) });
    await vscode.commands.executeCommand('markdown.showPreview', document.uri);
}

async function adopt(context: vscode.ExtensionContext, state: PanelState, futureId: string): Promise<void> {
    await withBusy(state, `Merging future ${futureId}…`, async () => {
        const result = await controllerFor(context, state).adopt(futureId);
        void vscode.window.showInformationMessage(`Code-XR: future ${futureId} merged into ${result.into}.`);
    });
}

function startOver(state: PanelState): void {
    state.controller = null;
    state.stored = null;
    state.error = null;
    render(state);
}

type Handlers = { readonly [K in FuturesPageAction['type']]: (action: Extract<FuturesPageAction, { type: K }>) => Promise<void> | void };

function handlers(context: vscode.ExtensionContext, state: PanelState): Handlers {
    return {
        ready: () => render(state),
        start: (action) => start(context, state, action),
        cancel: () => state.controller?.cancel(),
        adopt: (action) => adopt(context, state, action.futureId),
        discard: () => withBusy(state, 'Removing every worktree…', () => controllerFor(context, state).discard()),
        diff: (action) => showDiff(state, action.futureId),
        session: (action) => openSession(state, action.futureId),
        xr: () => openInXr(state),
        report: () => openReport(state),
        new: () => startOver(state),
    };
}

async function handle(table: Handlers, action: FuturesPageAction): Promise<void> {
    const run = table[action.type] as (value: FuturesPageAction) => Promise<void> | void;
    await run(action);
}

async function pickRoot(): Promise<string | undefined> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length <= 1) {
        return folders[0]?.uri.fsPath;
    }
    return (await vscode.window.showWorkspaceFolderPick({ placeHolder: 'The folder whose futures to explore' }))?.uri.fsPath;
}

/** Opens (or reveals) the panel on a folder, showing its latest open session if there is one. */
export async function openFuturesPanel(context: vscode.ExtensionContext): Promise<void> {
    if (current) {
        current.panel.reveal();
        return;
    }
    const root = await pickRoot();
    if (!root) {
        void vscode.window.showInformationMessage('Open a folder under Git to explore alternative futures.');
        return;
    }
    const dir = await resolveFuturesDir(root);
    if (!dir) {
        void vscode.window.showWarningMessage(`${path.basename(root)} is not inside a Git repository: alternative futures run in git worktrees.`);
        return;
    }
    const latest = await latestFuturesSession(dir);
    const panel = vscode.window.createWebviewPanel('codeXR.futures', 'Alternative futures', vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
    const state: PanelState = {
        panel, root, controller: null, dir, busy: null, error: null, watcher: null, reloadTimer: null,
        stored: latest && !isClosed(latest) ? latest : null,
    };
    if (state.stored && state.stored.host === 'vscode' && state.stored.status === 'running') {
        // This window is not running it: VS Code closed while it ran.
        state.stored = FuturesController.open(state.stored, dir, { agent: async () => ({ ok: false }), measure: async () => { throw new Error('unused'); }, workspaces: worktreeWorkspaces(dir) }).current;
    }
    current = state;
    watch(state);
    panel.webview.html = futuresPageHtml({ nonce: randomBytes(16).toString('hex') });
    const table = handlers(context, state);
    panel.webview.onDidReceiveMessage((raw: unknown) => {
        const action = parseFuturesAction(raw);
        if (action) {
            void handle(table, action).catch((error: unknown) => {
                state.error = message(error);
                render(state);
            });
        }
    }, undefined, context.subscriptions);
    panel.onDidDispose(() => {
        state.watcher?.close();
        if (state.reloadTimer) {
            clearTimeout(state.reloadTimer);
        }
        if (current === state) {
            current = null;
        }
    }, undefined, context.subscriptions);
}
