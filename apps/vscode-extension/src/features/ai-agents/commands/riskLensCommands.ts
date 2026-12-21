import * as vscode from 'vscode';
import { findingLabel, riskAgentPrompt, riskBriefingMarkdown, weatherText } from '../../../core/agent-context/riskLens';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { currentRiskLens, SHOW_RISK_COMMAND, type FileRisk } from '../services/riskLens';
import { deliverDraft } from './askAgentCommands';
import { isFeaturePaused, pausedFeatureMessage } from '../../../core/analysis/launch/pausedFeatures';

/**
 * #637: what the risk lens does when clicked. "Show the risk" lists the
 * reasons and the precautions of the file's briefing with three actions:
 * "Show in XR" (the Reveal in XR command of features/analysis, reached by id
 * with `{ mode: 'forecast' }`: the open scene switches to the Code Forecast
 * and focuses the file), "Ask agent about this risk" (a prompt with the
 * briefing, drafted like every "Ask agent") and the full briefing as
 * Markdown. Each command takes a file URI, else the active editor's file.
 */

export const SHOW_RISK_IN_XR_COMMAND = 'codeXR.editor.riskLens.showInXR';
export const ASK_ABOUT_FILE_RISK_COMMAND = 'codeXR.agents.askAboutFileRisk';
/** features/analysis/commands/revealInSceneCommand.ts, by id (a feature never imports another). */
const REVEAL_IN_SCENE_COMMAND = 'codeXR.analysis.revealInScene';

export const NO_RISK_MESSAGE = 'Code-XR has no risk for this file: run an XR analysis of a folder that holds it (for example "Code-XR: Analyze Project (XR)"), and keep it open.';

type RiskAction = 'xr' | 'agent' | 'briefing';

interface RiskPickItem extends vscode.QuickPickItem {
    readonly action?: RiskAction;
}

function uriOf(value: unknown): vscode.Uri | undefined {
    if (value instanceof vscode.Uri) {
        return value;
    }
    if (typeof value === 'string' && value) {
        return vscode.Uri.parse(value);
    }
    return vscode.window.activeTextEditor?.document.uri;
}

async function riskOf(value: unknown): Promise<FileRisk | null> {
    // #1119: paused to focus on Agent Flow; the commands stay registered (hidden from the palette) and say so.
    if (isFeaturePaused('fileRisk')) {
        void vscode.window.showInformationMessage(pausedFeatureMessage('fileRisk'));
        return null;
    }
    const uri = uriOf(value);
    const lens = currentRiskLens();
    const found = uri && lens ? await lens.riskOf(uri) : null;
    if (!found) {
        void vscode.window.showInformationMessage(NO_RISK_MESSAGE);
    }
    return found;
}

const separator = (label: string): RiskPickItem => ({ label, kind: vscode.QuickPickItemKind.Separator });

/** A precaution: its first clause as the label, the whole text below it when there is more. */
function adviceItem(text: string): RiskPickItem {
    const head = text.split(/[:;]/)[0].trim();
    return { label: `$(lightbulb) ${head}`, ...(head.replace(/\.$/, '') !== text.replace(/\.$/, '') ? { detail: text } : {}), action: 'briefing' };
}

/** The quick pick of a file's risk: reasons, precautions, then the actions. */
export function riskPickItems(found: FileRisk): RiskPickItem[] {
    const { risk } = found;
    const reasons: RiskPickItem[] = risk.findings.length > 0
        ? [separator('Be careful because'), ...risk.findings.map((finding) => ({ label: findingLabel(finding), detail: finding.why, action: 'briefing' as const }))]
        : [{ label: '$(pass) Nothing in the analysis flags this file', detail: 'No forecast storm, smell, complexity outlier or unusual history.', action: 'briefing' }];
    const advice: RiskPickItem[] = risk.advice.length > 0
        ? [separator('Before editing'), ...risk.advice.map(adviceItem)]
        : [];
    return [
        ...reasons,
        ...advice,
        separator('Actions'),
        { label: '$(eye) Show in XR', description: 'Code Forecast, focused on this file', action: 'xr' },
        { label: '$(sparkle) Ask agent about this risk', description: 'Drafts a prompt with this briefing', action: 'agent' },
        { label: '$(book) Open the full briefing', description: 'Markdown, the same text agents get', action: 'briefing' },
    ];
}

async function openBriefing(found: FileRisk): Promise<void> {
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: riskBriefingMarkdown(found.risk) });
    await vscode.window.showTextDocument(document, { preview: true, viewColumn: vscode.ViewColumn.Beside });
}

async function showInXr(uri: vscode.Uri): Promise<void> {
    // #1113: while Code Forecast is paused the file is shown in the analysis that is open.
    await vscode.commands.executeCommand(REVEAL_IN_SCENE_COMMAND, uri, isFeaturePaused('forecast') ? {} : { mode: 'forecast' });
}

async function askAgent(found: FileRisk): Promise<void> {
    await deliverDraft(riskAgentPrompt(found.risk), `the risk of ${found.risk.path}`);
}

export async function showFileRisk(value?: unknown): Promise<void> {
    const found = await riskOf(value);
    if (!found) {
        return;
    }
    const picked = await vscode.window.showQuickPick(riskPickItems(found), {
        title: `Code-XR risk of ${found.risk.path}: ${found.risk.level} · ${weatherText(found.risk)}`,
        placeHolder: 'Why this file is risky, what to do before editing it, and where to look next',
        matchOnDetail: true,
    });
    if (picked?.action === 'xr') {
        await showInXr(uriOf(value) as vscode.Uri);
    } else if (picked?.action === 'agent') {
        await askAgent(found);
    } else if (picked?.action === 'briefing') {
        await openBriefing(found);
    }
}

export function getRiskLensCommandRegistrations(): ExtensionCommandRegistration[] {
    return [
        {
            id: SHOW_RISK_COMMAND,
            module: 'AI_AGENTS',
            description: 'Show the Code-XR risk of a file (the risk lens): reasons, precautions and actions',
            handler: (value?: unknown) => showFileRisk(value),
            errorMessage: 'The risk of the file could not be shown',
        },
        {
            id: SHOW_RISK_IN_XR_COMMAND,
            module: 'AI_AGENTS',
            description: 'Show a file in the Code Forecast of the running XR scene',
            handler: async (value?: unknown) => {
                const uri = uriOf(value);
                if (uri) {
                    await showInXr(uri);
                }
            },
            errorMessage: 'The file could not be shown in the XR scene',
        },
        {
            id: ASK_ABOUT_FILE_RISK_COMMAND,
            module: 'AI_AGENTS',
            description: 'Draft a prompt asking an agent about the Code-XR risk of a file',
            handler: async (value?: unknown) => {
                const found = await riskOf(value);
                if (found) {
                    await askAgent(found);
                }
            },
            errorMessage: 'The prompt about the risk of the file could not be drafted',
        },
    ];
}
