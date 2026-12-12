import * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { sceneNotesPrompt } from '../../../core/agent-prompts/sceneNotes';
import { pendingSceneNotes } from '../../../core/server/analysis/sceneNotes';

/**
 * #591 (D7): notes on scene nodes in VS Code. The extension has no agent chat
 * yet (#216), so a note added in a scene ("Add note" on a building's or a
 * district's card) waits in the shared core's collection
 * (core/server/analysis/sceneNotes.ts), its file marked in the scene, and
 * "Code-XR: Copy Scene Notes as Prompt" turns the waiting notes into the same
 * text the Code-XR IDE sends its agent (core/agent-prompts/sceneNotes.ts): it
 * goes to the clipboard and opens in an untitled Markdown editor, and the
 * notes and their markers are cleared.
 */

export const COPY_SCENE_NOTES_COMMAND = 'codeXR.agents.copySceneNotesPrompt';

const COPY_ACTION = 'Copy as Prompt';

async function copySceneNotesPrompt(): Promise<void> {
    const pending = pendingSceneNotes();
    if (pending.notes.size === 0) {
        void vscode.window.showInformationMessage('No scene notes yet. In a Code-XR scene, click a building or a district and choose Add note.');
        return;
    }
    const notes = pending.notes.take();
    const text = sceneNotesPrompt(notes);
    await vscode.env.clipboard.writeText(text);
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: text });
    await vscode.window.showTextDocument(document, { preview: false });
    void vscode.window.showInformationMessage(notes.length === 1
        ? 'Copied 1 scene note as a prompt. Paste it into your agent.'
        : `Copied ${notes.length} scene notes as a prompt. Paste them into your agent.`);
}

/** Says when a scene adds a note, with the copy at hand. */
function announceNewNotes(): vscode.Disposable {
    const pending = pendingSceneNotes();
    let seen = new Set(pending.notes.list().map((note) => note.id));
    const unsubscribe = pending.notes.onDidChange(() => {
        const notes = pending.notes.list();
        const added = notes.filter((note) => !seen.has(note.id));
        seen = new Set(notes.map((note) => note.id));
        const latest = added.at(-1);
        if (!latest) {
            return;
        }
        const waiting = notes.length === 1 ? '1 note waiting' : `${notes.length} notes waiting`;
        void vscode.window.showInformationMessage(`Scene note added on ${latest.path === '.' ? 'the project folder' : latest.path} (${waiting}).`, COPY_ACTION).then((choice) => {
            if (choice === COPY_ACTION) {
                void vscode.commands.executeCommand(COPY_SCENE_NOTES_COMMAND);
            }
        });
    });
    return { dispose: unsubscribe };
}

export function getSceneNotesCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    context.subscriptions.push(announceNewNotes());
    return [
        {
            id: COPY_SCENE_NOTES_COMMAND,
            module: 'AI_AGENTS',
            description: 'Copy the notes added on scene buildings and districts as a prompt for an agent (clipboard and an untitled Markdown editor)',
            handler: () => copySceneNotesPrompt(),
            errorMessage: 'The scene notes could not be copied',
        },
    ];
}
