import * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { connectorsChanged, detectConnectors, setUpAgent } from '../services/connectorsStatus';

/**
 * #782: the commands of the Connectors group in the AI AGENTS view. Setting
 * up an agent only opens the vendor's own install or sign-in command in a
 * terminal, after a modal confirmation that shows it; checking again is a
 * local PATH and file lookup.
 */
export function getConnectorsCommandRegistrations(): ExtensionCommandRegistration[] {
    return [
        {
            id: 'codeXR.connectors.setUpAgent',
            module: 'AI_AGENTS',
            description: 'Install or sign in to an AI agent CLI with the vendor\'s own command, in a terminal, after confirmation',
            handler: async (id?: unknown) => {
                const agent = id ?? await pickAgent();
                if (agent) {
                    await setUpAgent(agent);
                }
            },
            errorMessage: 'The agent could not be set up',
        },
        {
            id: 'codeXR.connectors.refresh',
            module: 'AI_AGENTS',
            description: 'Check again which AI agent CLIs are installed and signed in',
            handler: () => connectorsChanged(),
            errorMessage: 'The connectors could not be checked',
        },
    ];
}

/** From the command palette: the agents that have something to do (install or sign in). */
async function pickAgent(): Promise<string | undefined> {
    const report = await detectConnectors();
    const items = report.agents.map((agent) => ({
        label: agent.spec.name,
        description: agent.word,
        detail: agent.step ? agent.step.command : 'Nothing to do: it is installed and shows a sign-in.',
        id: agent.spec.id,
    }));
    const picked = await vscode.window.showQuickPick(items, { title: 'Set up an AI agent', placeHolder: 'Pick the agent to install or sign in to' });
    return picked?.id;
}
