import { app, BrowserWindow, dialog, ipcMain } from '../host/desktop.ts';
import path from 'node:path';
import { refactorLabel, refactorRefusalText, toRefactorProposalInput } from '@codexr/core/agent-prompts/handsRefactor';
import { toSceneNoteInput } from '@codexr/core/agent-prompts/sceneNotes';
import { pendingRefactors, showRefactorMarkers } from '@codexr/core/server/analysis/handsRefactor';
import { pendingSceneNotes } from '@codexr/core/server/analysis/sceneNotes';
import { relativeInside } from '@codexr/core/common/containment';
import { IPC_EVENTS } from '../../shared/api.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { SCENE_NOTE_CHANNEL, SCENE_OPEN_IN_EDITOR_CHANNEL, SCENE_REFACTOR_CHANNEL, SCENE_SAVE_FILE_CHANNEL, toSceneEditorTarget, toSceneSaveFile } from '../../shared/sceneBridge.ts';
import { log } from '../log.ts';
import { currentWorkspaceInfo } from '../workspace/workspaceWindows.ts';
import type { AnalysisService } from './analysisService.ts';
import { saveSceneFile, writeSceneFile } from './sceneSaveFile.ts';
import { windowOfScene } from './sceneView.ts';

/** What a scene sends: from a window's own scene view through its bridge, or from one in a browser over the room. */
export function registerSceneMessages(analysis: AnalysisService): void {
    // #16: the one message an analysis page may send, from the scene view's
    // own bridge (src/sceneBridge). It is not a `window.codexr` channel: the sender must be a
    // scene view's main frame, and the main process resolves and checks the
    // path before the window's renderer opens anything.
    ipcMain.on(SCENE_OPEN_IN_EDITOR_CHANNEL, (event, value) => {
        const win = windowOfScene(event.sender);
        const target = toSceneEditorTarget(value);
        if (!win || win.isDestroyed() || !target || event.senderFrame !== event.sender.mainFrame) {
            return;
        }
        const request = analysis.openFromScene(win, currentWorkspaceInfo(win.webContents)?.root, target);
        if (request) {
            win.webContents.send(IPC_EVENTS.analysisOpenInEditor, request);
            win.focus();
            win.webContents.focus();
        }
    });
    // #591: a note on a scene node, placed inside the open folder, for the window's active chat.
    ipcMain.on(SCENE_NOTE_CHANNEL, (event, value) => {
        const win = windowOfScene(event.sender);
        const input = toSceneNoteInput(value);
        if (!win || win.isDestroyed() || !input || event.senderFrame !== event.sender.mainFrame) {
            return;
        }
        const note = analysis.placeSceneNote(win, currentWorkspaceInfo(win.webContents)?.root, input);
        if (note) {
            win.webContents.send(IPC_EVENTS.analysisSceneNote, note);
        }
    });
    routeRoomSceneNotes();
    // #1021: a function floor dropped on another building and sent: to the window's active chat.
    ipcMain.on(SCENE_REFACTOR_CHANNEL, (event, value) => {
        const win = windowOfScene(event.sender);
        if (!win || win.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
            return;
        }
        void analysis.checkSceneRefactor(win, currentWorkspaceInfo(win.webContents)?.root, value).then((checked) => {
            if (win.isDestroyed()) {
                return;
            }
            if (checked.ok) {
                win.webContents.send(IPC_EVENTS.analysisSceneRefactor, { proposal: checked.proposal, preview: checked.preview });
                return;
            }
            const asked = toRefactorProposalInput(value);
            win.webContents.send(IPC_EVENTS.analysisSceneRefactor, { refused: refactorRefusalText(checked.reason), label: asked ? refactorLabel(asked) : 'Move a function' });
        });
    });
    routeRoomRefactors();
    // #1128: an Agent Flow video or replay from the scene, saved where the person picks.
    ipcMain.on(SCENE_SAVE_FILE_CHANNEL, (event, value) => {
        const win = windowOfScene(event.sender);
        const file = toSceneSaveFile(value);
        if (!win || win.isDestroyed() || !file || event.senderFrame !== event.sender.mainFrame) {
            return;
        }
        void saveSceneFile(file, {
            showSaveDialog: (options) => dialog.showSaveDialog(win, options),
            writeFile: writeSceneFile,
            defaultFolder: () => app.getPath('home'),
        }).then((result) => {
            if (result.status === 'saved') {
                log.info(`Scene view: saved ${path.basename(result.filePath)}`);
            } else if (result.status === 'failed') {
                log.warn(`Scene view: could not save ${file.name}: ${result.message}`);
                void dialog.showMessageBox(win, { type: 'error', title: 'Code-XR', message: `${file.name} could not be saved.`, detail: result.message, buttons: [t('dialog.ok')] });
            }
        });
    });
}

/**
 * #591: a scene page on this machine outside a window's own view (the scene
 * opened in a browser) adds its notes over the room, and the core keeps them
 * (core sceneNotes.ts, as VS Code does). In the IDE they belong in a chat: each
 * goes to the window whose folder holds the node, as if its own scene had sent it.
 */
function routeRoomSceneNotes(): void {
    const pending = pendingSceneNotes();
    // Each window marks the notes waiting in its own chats (sceneNotesStore.ts).
    pending.markersFollowNotes = false;
    pending.notes.onDidChange(() => {
        // After the core has recorded where the node is (it does so right after adding).
        setImmediate(() => {
            if (pending.notes.size === 0) {
                return;
            }
            for (const { note, absolutePath } of pending.takeWithPlaces()) {
                const owner = windowHolding(absolutePath);
                owner?.win.webContents.send(IPC_EVENTS.analysisSceneNote, { kind: note.kind, path: owner.relative === '' ? '.' : owner.relative.split(path.sep).join('/'), metrics: note.metrics, text: note.text });
            }
        });
    });
}

/**
 * #1021: a scene page on this machine outside a window's own view (opened in
 * a browser) sends its refactor proposals over the room, and the core keeps
 * them (core handsRefactor.ts, as VS Code does). In the IDE they go to a chat:
 * each to the window whose folder holds the source file. The IDE delivers at
 * once, so the scene's "waiting" frames are cleared again.
 */
function routeRoomRefactors(): void {
    const pending = pendingRefactors();
    pending.markersFollowProposals = false;
    pending.proposals.onDidChange(() => {
        setImmediate(() => {
            if (pending.proposals.size === 0) {
                return;
            }
            for (const { proposal, source } of pending.takeWithPlaces()) {
                const owner = windowHolding(source);
                const { id: _id, preview, ...input } = proposal;
                if (owner && owner.relative !== '' && preview) {
                    owner.win.webContents.send(IPC_EVENTS.analysisSceneRefactor, { proposal: input, preview });
                }
            }
            showRefactorMarkers([]);
        });
    });
}

/** The first window whose open folder holds `absolutePath`, and that path inside it ('' for the folder itself). */
function windowHolding(absolutePath: string): { win: BrowserWindow; relative: string } | null {
    for (const win of BrowserWindow.getAllWindows()) {
        const root = win.isDestroyed() ? undefined : currentWorkspaceInfo(win.webContents)?.root;
        const relative = root ? relativeInside(path.resolve(root), absolutePath) : null;
        if (relative !== null) {
            return { win, relative };
        }
    }
    return null;
}
