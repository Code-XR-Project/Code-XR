import * as vscode from 'vscode';
import { FIRST_VIEWS, SCENE_DEFAULT_VIEW, firstViewLabel, getFirstView } from '../../../../../core/server/analysis/firstView';
import type { ExtensionCommandRegistration } from '../../../../../platform/commands/commandRegistry';
import { CHOOSE_FIRST_VIEW_COMMAND, opensByItself } from './firstView';

const SECTION = 'codeXR';
const KEY = 'analysis.firstView';

const HINTS: Readonly<Record<string, string>> = {
    [SCENE_DEFAULT_VIEW]: 'As the scene always started',
    'historical-compare': 'Needs Git history',
    'project-evolution': 'Needs Git history, XR only',
    'agent-flow': 'Follows your Claude Code or Codex chat, XR only',
};

interface FirstViewPick extends vscode.QuickPickItem {
    readonly view?: string;
    readonly toggleOpening?: true;
}

function picks(opens: boolean): FirstViewPick[] {
    const current = getFirstView();
    const view = (id: string): FirstViewPick => ({
        label: `${id === current ? '$(check) ' : ''}${firstViewLabel(id)}`,
        description: HINTS[id],
        view: id,
    });
    return [
        { label: 'When an analysis starts, show', kind: vscode.QuickPickItemKind.Separator },
        view(SCENE_DEFAULT_VIEW),
        ...FIRST_VIEWS.map(({ id }) => view(id)),
        { label: 'The page', kind: vscode.QuickPickItemKind.Separator },
        opens
            ? { label: '$(circle-slash) Open nothing', description: 'The analysis only starts; open it from Active Servers when you want (Auto-Open off)', toggleOpening: true }
            : { label: '$(link-external) Open the page by itself', description: 'Now nothing opens (Auto-Open on)', toggleOpening: true },
    ];
}

/** Written where the value in force is: a workspace value would hide one written for the user. */
async function saveFirstView(view: string): Promise<void> {
    const configuration = vscode.workspace.getConfiguration(SECTION);
    const inWorkspace = configuration.inspect(KEY)?.workspaceValue !== undefined;
    await configuration.update(KEY, view, inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
}

async function chooseFirstView(refresh: () => void): Promise<void> {
    const picked = await vscode.window.showQuickPick(picks(opensByItself()), {
        title: 'What opens when an analysis starts',
        placeHolder: `Now: ${firstViewLabel(getFirstView())}${opensByItself() ? '' : ', and nothing opens by itself'}`,
    });
    if (picked?.toggleOpening) {
        await vscode.commands.executeCommand('codexr.server.config.autoOpen');
    } else if (picked?.view) {
        await saveFirstView(picked.view);
    }
    if (picked) {
        refresh();
    }
}

export function getFirstViewCommandRegistrations(refresh: () => void): ExtensionCommandRegistration[] {
    return [{
        id: CHOOSE_FIRST_VIEW_COMMAND,
        module: 'ANALYSIS',
        handler: () => chooseFirstView(refresh),
        description: 'Choose what a new analysis shows first, and whether its page opens by itself',
    }];
}
