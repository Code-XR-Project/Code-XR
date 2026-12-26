/**
 * #178: "CodeXR: Reveal in XR Scene" in the VS Code extension. The editor, its
 * tab and the explorer offer it on a file while an analysis server runs; the
 * core (core/server/analysis/sceneReveal.ts, shared with the Code-XR IDE)
 * asks every running scene whose analysed folder holds the file to mark it.
 * #1013: the team ghosts' three commands ride the same message.
 */
import * as vscode from 'vscode';
import { isFeaturePaused, pausedFeatureMessage } from '../../../core/analysis/launch/pausedFeatures';
import { revealInScene, revealOptionsOf, showTeamInScenes, type TeamSceneAction } from '../../../core/server/analysis/sceneReveal';
import { getActiveServerRegistry } from '../../../core/server/registry/activeServerRegistry';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';

export const REVEAL_IN_SCENE_COMMAND = 'codeXR.analysis.revealInScene';
/** True while an analysis server runs: the menus offer the command only then. */
const SCENE_RUNNING_CONTEXT_KEY = 'codeXR.analysis.sceneRunning';

/** #1013: the team ghosts of the Code forecast, from the command palette. */
export const SHOW_TEAM_COMMAND = 'codeXR.analysis.showTeamGhosts';
export const REPLAY_TEAM_COMMAND = 'codeXR.analysis.replayTeamHistory';
export const NEWCOMER_TOUR_COMMAND = 'codeXR.analysis.newcomerTour';
export const NO_TEAM_SCENE_MESSAGE = 'No Code-XR scene is running. Start an XR analysis of a folder in a Git repository, then try again.';

export const NO_SCENE_MESSAGE = 'No running Code-XR scene shows this file. Start an XR analysis of a folder that holds it.';

function targetPath(resource: unknown): string | undefined {
    const uri = resource instanceof vscode.Uri ? resource : vscode.window.activeTextEditor?.document.uri;
    return uri?.scheme === 'file' ? uri.fsPath : undefined;
}

function publishSceneRunning(): void {
    void vscode.commands.executeCommand('setContext', SCENE_RUNNING_CONTEXT_KEY, getActiveServerRegistry().getRunningServerCount() > 0);
}

export function getRevealInSceneRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    publishSceneRunning();
    context.subscriptions.push(getActiveServerRegistry().onRegistryChange(publishSceneRunning));
    return [{
        id: REVEAL_IN_SCENE_COMMAND,
        module: 'ANALYSIS',
        description: 'Mark a file in the running XR scenes',
        // #637: the risk lens passes `{ mode: 'forecast' }` to show the file in the Code Forecast;
        // #646: the briefing also passes `'dependency-graph'` (cycles) and `'evolution'` (history events).
        handler: async (resource?: unknown, options?: unknown) => {
            const file = targetPath(resource);
            if (!file || revealInScene(file, undefined, revealOptionsOf(options)) === 0) {
                void vscode.window.showInformationMessage(NO_SCENE_MESSAGE);
            }
        },
        errorMessage: 'Failed to reveal the file in the XR scene',
    },
    teamCommand(SHOW_TEAM_COMMAND, 'show', 'Show the team ghosts (the Team layer of the Code forecast) in the running XR scenes'),
    teamCommand(REPLAY_TEAM_COMMAND, 'replay', 'Replay the team history in the Code forecast of the running XR scenes'),
    teamCommand(NEWCOMER_TOUR_COMMAND, 'tour', 'Start the newcomer tour in the Code forecast of the running XR scenes')];
}

function teamCommand(id: string, action: TeamSceneAction, description: string): ExtensionCommandRegistration {
    return {
        id,
        module: 'ANALYSIS',
        description,
        handler: async () => {
            if (isFeaturePaused('forecast')) {
                void vscode.window.showInformationMessage(pausedFeatureMessage('forecast'));
            } else if (showTeamInScenes(action) === 0) {
                void vscode.window.showInformationMessage(NO_TEAM_SCENE_MESSAGE);
            }
        },
        errorMessage: 'The team ghosts could not be shown in the XR scene',
    };
}
