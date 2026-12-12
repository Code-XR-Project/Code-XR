import * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { handsRefactorsPrompt, refactorLabel } from '../../../core/agent-prompts/handsRefactor';
import { pendingRefactors } from '../../../core/server/analysis/handsRefactor';

/**
 * Refactor with your hands in VS Code (epic #1015, HR5 #1020). A person picks
 * up a function floor in an Agent Flow scene and drops it on another
 * building; once they press "Send to agent" the proposal waits in the shared
 * core's collection (core/server/analysis/handsRefactor.ts), marked in the
 * scene. The extension has no agent chat yet (#216), so nothing is sent
 * anywhere: a notification offers "Copy as Prompt" (the same text the Code-XR
 * IDE sends its agent, core/agent-prompts/handsRefactor.ts, to the clipboard
 * and an untitled Markdown editor) or "Discard". Either clears the proposals
 * and their markers. The agent's edits go through its own permission prompts;
 * Claude Code's /rewind or git undoes them.
 */

export const COPY_REFACTOR_PROPOSALS_COMMAND = 'codeXR.agents.copyRefactorProposalsPrompt';
export const DISCARD_REFACTOR_PROPOSALS_COMMAND = 'codeXR.agents.discardRefactorProposals';

const COPY_ACTION = 'Copy as Prompt';
const DISCARD_ACTION = 'Discard';

async function copyRefactorProposals(): Promise<void> {
    const pending = pendingRefactors();
    if (pending.proposals.size === 0) {
        void vscode.window.showInformationMessage('No refactor proposals yet. In an Agent Flow scene, hold a floor (a function), drop it on another building and choose Send to agent.');
        return;
    }
    const proposals = pending.proposals.take();
    const text = handsRefactorsPrompt(proposals);
    await vscode.env.clipboard.writeText(text);
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: text });
    await vscode.window.showTextDocument(document, { preview: false });
    void vscode.window.showInformationMessage(proposals.length === 1
        ? 'Copied the refactor as a prompt. Paste it into your agent (Claude Code, Codex...); it will ask before editing.'
        : `Copied ${proposals.length} refactors as one prompt. Paste it into your agent; it will ask before editing.`);
}

function discardRefactorProposals(): void {
    const taken = pendingRefactors().proposals.take();
    void vscode.window.showInformationMessage(taken.length ? `Discarded ${taken.length === 1 ? 'the refactor proposal' : `${taken.length} refactor proposals`}. Nothing was sent.` : 'No refactor proposals to discard.');
}

/** Says when a scene proposes a refactor, with the copy and the discard at hand. */
function announceNewProposals(): vscode.Disposable {
    const pending = pendingRefactors();
    let seen = new Set(pending.proposals.list().map((proposal) => proposal.id));
    const unsubscribe = pending.proposals.onDidChange(() => {
        const proposals = pending.proposals.list();
        const latest = proposals.filter((proposal) => !seen.has(proposal.id)).at(-1);
        seen = new Set(proposals.map((proposal) => proposal.id));
        if (!latest) {
            return;
        }
        const callers = latest.preview && latest.preview.callerCount > 0 ? ` (${latest.preview.callerCount} other file${latest.preview.callerCount === 1 ? '' : 's'} mention it)` : '';
        void vscode.window.showInformationMessage(`Refactor proposed from the scene: ${refactorLabel(latest)}${callers}.`, COPY_ACTION, DISCARD_ACTION).then((choice) => {
            if (choice === COPY_ACTION) {
                void vscode.commands.executeCommand(COPY_REFACTOR_PROPOSALS_COMMAND);
            } else if (choice === DISCARD_ACTION) {
                void vscode.commands.executeCommand(DISCARD_REFACTOR_PROPOSALS_COMMAND);
            }
        });
    });
    return { dispose: unsubscribe };
}

export function getSceneRefactorCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    context.subscriptions.push(announceNewProposals());
    return [
        {
            id: COPY_REFACTOR_PROPOSALS_COMMAND,
            module: 'AI_AGENTS',
            description: 'Copy the refactors proposed by dragging function floors in the Agent Flow scene as a prompt for an agent (clipboard and an untitled Markdown editor)',
            handler: () => copyRefactorProposals(),
            errorMessage: 'The refactor proposals could not be copied',
        },
        {
            id: DISCARD_REFACTOR_PROPOSALS_COMMAND,
            module: 'AI_AGENTS',
            description: 'Discard the refactors proposed from the Agent Flow scene (nothing is sent)',
            handler: () => discardRefactorProposals(),
            errorMessage: 'The refactor proposals could not be discarded',
        },
    ];
}
