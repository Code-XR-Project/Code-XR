import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { describePoint } from '../../../core/agent-context/agentActions';
import { openSceneOf } from '../../../core/server/analysis/openScene';
import { revealInScene, scenePathOf, sceneViewerCount } from '../../../core/server/analysis/sceneReveal';
import { getLogger } from '../../../platform/logging/sink';

/**
 * #1223: VS Code's own AI chat points at the building of the file it talks
 * about, as Claude does with the kit's `focus_file` (#1141). A language model
 * tool runs in here, next to the scene. It only points: what it answers has
 * no measurement of the code (#1120). The setting `codeXR.agents.pointing`
 * hides it from the chat (`when` in package.json) and stops it.
 */

const logger = getLogger('AGENT_POINTING');

export const POINTING_TOOL = 'codexr_point_at_file';
const POINTING_SETTING = 'agents.pointing';
/** The tool is not told which model calls it. */
const BY = 'The AI';

interface PointingInput {
    readonly path?: unknown;
    readonly function?: unknown;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function existingFile(typed: string): string | null {
    const roots = path.isAbsolute(typed) ? [''] : (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    return roots.map((root) => path.resolve(root, typed)).find((file) => {
        try {
            return fs.statSync(file).isFile();
        } catch {
            return false;
        }
    }) ?? null;
}

/** Points the open scene at a file; the sentence the model reads. */
export function pointAtFile(input: PointingInput): string {
    if (vscode.workspace.getConfiguration('codeXR').get<boolean>(POINTING_SETTING, true) === false) {
        return 'The person turned pointing off. Just answer, and do not call this tool again.';
    }
    const typed = text(input.path);
    const file = typed ? existingFile(typed) : null;
    if (!file) {
        return `There is no file "${typed}" in the workspace. Nothing was marked; just answer.`;
    }
    const scene = openSceneOf(file);
    if (!scene) {
        return 'No Code-XR scene with this file is open. Nothing was marked; just answer, and do not ask the person to open one.';
    }
    const named = text(input.function) || null;
    revealInScene(file, [scene.serverId], { by: BY, ...(named ? { function: named } : {}) });
    return describePoint({
        url: scene.url, path: scenePathOf(scene.target, file) ?? typed, function: named, opened: false, viewers: sceneViewerCount([scene.serverId]),
    });
}

/** The tool of VS Code's chat; a VS Code without the API gets nothing. */
export function registerPointingTool(context: vscode.ExtensionContext): void {
    if (typeof vscode.lm?.registerTool !== 'function') {
        logger.debug('This VS Code has no language model tools; its chat cannot point at the scene.');
        return;
    }
    context.subscriptions.push(vscode.lm.registerTool<PointingInput>(POINTING_TOOL, {
        invoke: (options) => new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(pointAtFile(options.input))]),
        prepareInvocation: (options) => ({ invocationMessage: `Pointing at ${text(options.input.path) || 'a file'} in the Code-XR scene` }),
    }));
}
