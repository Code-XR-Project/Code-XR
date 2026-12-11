import * as fs from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { UnifiedSessionRegistry } from '../../../core/analysis/session/sessionRegistry';
import { readRiskSources } from '../../../core/agent-context/riskLens';
import { pickAnalysisState, type SessionSummary } from '../../../core/agent-context/sessionStatePicker';
import { briefingPageHtml, isBriefingAction, type BriefingAction } from '../../../core/briefing/briefingPage';
import type { BriefingItem, ProjectBriefing } from '../../../core/briefing/briefingModels';
import { buildProjectBriefing } from '../../../core/briefing/projectBriefing';
import { briefingAgentPrompt, briefingGoThrough, briefingText } from '../../../core/briefing/briefingText';
import { BRIEFING_STRINGS, briefingLocaleOf, briefingStrings, type BriefingLocale } from '../../../core/briefing/briefingLocale';
import { getLogger } from '../../../platform/logging/sink';
import { sessionSummaries } from './codexrMcpProvider';

/**
 * #646: "Code-XR: Project Briefing" in VS Code. Picks the live folder
 * analysis the agents' MCP server would read (the widest analysis of a
 * workspace folder, else any live one), reads it with the agent-context
 * readers the risk lens uses (data.json, dependency-graph.json,
 * forecast/forecast.json, the evolution manifest), builds the shared
 * briefing (core/briefing) and shows the shared page in a webview. The page
 * posts actions; this file maps them onto VS Code: open the file, reveal it
 * in the running scene (`{ mode: 'forecast' }` when the item is a forecast
 * one), draft an agent prompt, copy the agent text, rebuild.
 *
 * #646 (N29): the page, the messages and the agent drafts follow VS Code's
 * display language (`vscode.env.language`: Spanish for es-*, else English).
 * "Copy for an agent" stays English, byte for byte what get_project_briefing
 * returns by default.
 */

const logger = getLogger('AGENT_CONTEXT');

/** The English message; the panel shows `briefingStrings(locale).panel.noAnalysis`. */
export const NO_BRIEFING_ANALYSIS = BRIEFING_STRINGS.en.panel.noAnalysis;
/** features/analysis/commands/revealInSceneCommand.ts, by id (a feature never imports another). */
const REVEAL_IN_SCENE_COMMAND = 'codeXR.analysis.revealInScene';

export interface BriefingTarget {
    readonly analysisDir: string;
    readonly targetRoot: string;
}

/** The analysis to brief from: the widest live one of a workspace folder, else of any folder. */
export function pickBriefingTarget(
    folders: readonly string[],
    sessions: readonly SessionSummary[],
    hasData: (dir: string) => boolean,
): BriefingTarget | null {
    for (const folder of [...folders, path.parse(path.resolve(folders[0] ?? process.cwd())).root]) {
        const state = pickAnalysisState(folder, sessions, hasData, 0);
        if (state.analysisDir && state.targetRoot) {
            return { analysisDir: state.analysisDir, targetRoot: state.targetRoot };
        }
    }
    return null;
}

export interface BriefingPanelHost {
    readonly sessions: () => readonly SessionSummary[];
    /** Drafts a prompt for the person's agent (askAgentCommands.deliverDraft). */
    readonly deliverDraft: (text: string, what: string) => Promise<void>;
}

interface Shown {
    readonly panel: vscode.WebviewPanel;
    target: BriefingTarget;
    briefing: ProjectBriefing;
    /** The same briefing in English: "Copy for an agent" (get_project_briefing's default text). */
    agentBriefing: ProjectBriefing;
}

let shown: Shown | undefined;

/** The panel's language: VS Code's display language. */
function panelLocale(): BriefingLocale {
    return briefingLocaleOf(vscode.env.language);
}

/** The briefing in `locale`, plus the English one agents get. */
async function build(target: BriefingTarget, locale: BriefingLocale): Promise<{ briefing: ProjectBriefing; agentBriefing: ProjectBriefing }> {
    const sources = await readRiskSources(target.analysisDir);
    const named = (briefing: ProjectBriefing): ProjectBriefing =>
        briefing.projectName ? briefing : { ...briefing, projectName: path.basename(target.targetRoot) };
    const briefing = named(buildProjectBriefing(sources, { locale }));
    return { briefing, agentBriefing: locale === 'en' ? briefing : named(buildProjectBriefing(sources, { locale: 'en' })) };
}

function render(state: Shown): void {
    const builtAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
    state.panel.webview.html = briefingPageHtml(state.briefing, { nonce: randomBytes(16).toString('hex'), builtAt });
}

function agentDraft(state: Shown, item: BriefingItem | undefined): { text: string; what: string } {
    return item
        ? { text: briefingAgentPrompt(item, state.briefing), what: `briefing item #${item.rank}` }
        : { text: `${briefingText(state.briefing)}\n\n${briefingGoThrough(state.briefing)}`, what: 'the project briefing' };
}

type ActionHandler = (state: Shown, item: BriefingItem | undefined, host: BriefingPanelHost) => Promise<void>;

function fileUriOf(state: Shown, item: BriefingItem | undefined): vscode.Uri | undefined {
    return item?.path ? vscode.Uri.file(path.join(state.target.targetRoot, item.path)) : undefined;
}

const ACTION_HANDLERS: Readonly<Record<BriefingAction['action'], ActionHandler>> = {
    open: async (state, item) => {
        const uri = fileUriOf(state, item);
        if (uri) {
            await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.One, preview: true });
        }
    },
    xr: async (state, item) => {
        const uri = fileUriOf(state, item);
        if (uri) {
            // #646: the scene opens the item's analysis first (Code Forecast, dependency graph or project evolution).
            await vscode.commands.executeCommand(REVEAL_IN_SCENE_COMMAND, uri, item?.xrMode ? { mode: item.xrMode } : undefined);
        }
    },
    // #646: the whole briefing as a Briefing tour in the running scene (docs/briefing/tour.md).
    tour: async (state) => {
        const anchor = state.briefing.items.find((candidate) => candidate.path);
        const uri = fileUriOf(state, anchor);
        if (uri) {
            await vscode.commands.executeCommand(REVEAL_IN_SCENE_COMMAND, uri, { mode: 'forecast', tour: true });
        }
    },
    agent: async (state, item, host) => {
        const draft = agentDraft(state, item);
        await host.deliverDraft(draft.text, draft.what);
    },
    copy: async (state) => {
        await vscode.env.clipboard.writeText(briefingText(state.agentBriefing));
        vscode.window.setStatusBarMessage(briefingStrings(state.briefing.locale).panel.copied, 3000);
    },
    refresh: async (state) => {
        Object.assign(state, await build(state.target, panelLocale()));
        render(state);
    },
};

function handle(state: Shown, action: BriefingAction, host: BriefingPanelHost): Promise<void> {
    return ACTION_HANDLERS[action.action](state, state.briefing.items.find((candidate) => candidate.id === action.itemId), host);
}

export async function showProjectBriefing(host: BriefingPanelHost): Promise<void> {
    const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    const target = pickBriefingTarget(folders, host.sessions(), (dir) => fs.existsSync(path.join(dir, 'data.json')));
    const locale = panelLocale();
    if (!target) {
        void vscode.window.showInformationMessage(briefingStrings(locale).panel.noAnalysis);
        return;
    }
    const built = await build(target, locale);
    if (shown) {
        shown.target = target;
        Object.assign(shown, built);
        render(shown);
        shown.panel.reveal(vscode.ViewColumn.Active);
        return;
    }
    const panel = vscode.window.createWebviewPanel('codexrProjectBriefing', briefingStrings(locale).panel.tabTitle, vscode.ViewColumn.Active, {
        enableScripts: true,
        localResourceRoots: [],
        retainContextWhenHidden: false,
    });
    const state: Shown = { panel, target, ...built };
    shown = state;
    render(state);
    const subscription = panel.webview.onDidReceiveMessage((message: unknown) => {
        if (!isBriefingAction(message, state.briefing)) {
            return;
        }
        handle(state, message, host).catch((error: unknown) => {
            logger.warn(`Project briefing: the ${message.action} action failed: ${String(error)}`);
            void vscode.window.showWarningMessage(`Code-XR could not ${message.action === 'xr' ? 'show the item in XR' : `run "${message.action}"`}: ${error instanceof Error ? error.message : String(error)}`);
        });
    });
    panel.onDidDispose(() => {
        subscription.dispose();
        if (shown === state) {
            shown = undefined;
        }
    });
}

/** The VS Code host of the panel, over the analysis session registry. */
export function briefingPanelHost(context: vscode.ExtensionContext, deliverDraft: BriefingPanelHost['deliverDraft']): BriefingPanelHost {
    return {
        sessions: () => sessionSummaries(UnifiedSessionRegistry.getInstance(context)),
        deliverDraft,
    };
}
