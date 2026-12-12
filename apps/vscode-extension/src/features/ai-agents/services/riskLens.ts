import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { UnifiedSessionRegistry } from '../../../core/analysis/session/sessionRegistry';
import { fileRiskOrNull, readRiskSources, riskLensTitle, riskLensTooltip, type RiskSources } from '../../../core/agent-context/riskLens';
import type { FileRiskAssessment } from '../../../core/agent-context/riskReports';
import { pickAnalysisForFile, type FileAnalysis, type SessionSummary } from '../../../core/agent-context/sessionStatePicker';
import { getLogger } from '../../../platform/logging/sink';
import { sessionSummaries } from './codexrMcpProvider';

/**
 * The risk lens (#637): on line 1 of every file a live Code-XR analysis
 * covers, a CodeLens with the file's risk from the SAME briefing agents get
 * from `get_file_risk` (core/agent-context/riskReports.ts, through the
 * editor-neutral core/agent-context/riskLens.ts): forecast weather and
 * probability, cycle / hub membership, unusual history. Clicking it opens
 * the reasons, the precautions, "Show in XR" and "Ask agent about this risk"
 * (commands/riskLensCommands.ts).
 *
 * It only reads what the analysis wrote (data.json, dependency-graph.json,
 * forecast/forecast.json, the evolution manifest), once per analysis, and
 * reads again when the analysis sessions change (the events the MCP
 * provider follows) or when one of those files is rewritten (the forecast
 * appears when someone opens the Forecast mode). No polling, no Git.
 */

const logger = getLogger('AGENT_CONTEXT');

export const RISK_LENS_SECTION = 'codeXR.editor.riskLens';
export const SHOW_RISK_COMMAND = 'codeXR.editor.riskLens.show';
/** The metric lenses' switch (metrics-in-editor): off, it silences every Code-XR lens. */
const METRICS_SECTION = 'codeXR.problems.metrics';
/** What the lens reads in an analysis folder: a rewrite of any of them refreshes it. */
const WATCHED_FILES = '{data.json,dependency-graph.json,forecast/forecast.json,evolution/*/manifest.json}';

export interface RiskLensHost {
    /** The analysis sessions, as the MCP provider summarises them. */
    readonly sessions: () => readonly SessionSummary[];
    /** Fires when a session starts, refreshes or closes. */
    readonly onSessionsChanged: (listener: () => void) => vscode.Disposable;
    readonly hasData?: (analysisDir: string) => boolean;
    readonly readSources?: (analysisDir: string) => Promise<RiskSources>;
}

export interface FileRisk {
    readonly risk: FileRiskAssessment;
    readonly analysis: FileAnalysis;
}

/** Whether the lens is on: its own setting, and the metric lenses' switch it sits beside. */
export function riskLensEnabled(): boolean {
    return vscode.workspace.getConfiguration(RISK_LENS_SECTION).get<boolean>('enabled', true)
        && vscode.workspace.getConfiguration(METRICS_SECTION).get<boolean>('showInEditor', true);
}

export class RiskLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
    private readonly changed = new vscode.EventEmitter<void>();
    private readonly sources = new Map<string, Promise<RiskSources | null>>();
    private readonly watchers = new Map<string, vscode.Disposable>();
    private readonly subscriptions: vscode.Disposable[] = [];

    readonly onDidChangeCodeLenses = this.changed.event;

    constructor(private readonly host: RiskLensHost) {
        this.subscriptions.push(
            host.onSessionsChanged(() => this.invalidate()),
            vscode.workspace.onDidChangeConfiguration((event) => {
                if (event.affectsConfiguration(RISK_LENS_SECTION) || event.affectsConfiguration(METRICS_SECTION)) {
                    this.changed.fire();
                }
            }),
        );
    }

    async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
        if (!riskLensEnabled()) {
            return [];
        }
        const found = await this.riskOf(document.uri);
        if (!found) {
            return [];
        }
        return [new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
            title: riskLensTitle(found.risk),
            command: SHOW_RISK_COMMAND,
            arguments: [document.uri.toString()],
            tooltip: riskLensTooltip(found.risk),
        })];
    }

    /** The live analysis that covers a file (#1005 asks the file through it), or null. */
    analysisOf(uri: vscode.Uri): FileAnalysis | null {
        return uri.scheme === 'file' ? pickAnalysisForFile(uri.fsPath, this.host.sessions(), this.host.hasData ?? hasDataJson) : null;
    }

    /** The file's risk, or null when no live analysis covers it (or does not know the file). */
    async riskOf(uri: vscode.Uri): Promise<FileRisk | null> {
        const analysis = this.analysisOf(uri);
        if (!analysis) {
            return null;
        }
        const sources = await this.sourcesOf(analysis.analysisDir);
        const risk = sources ? fileRiskOrNull(sources, analysis.relativePath) : null;
        return risk ? { risk, analysis } : null;
    }

    /** Forgets what was read and asks the editors for new lenses. */
    invalidate(): void {
        this.sources.clear();
        this.changed.fire();
    }

    dispose(): void {
        this.subscriptions.forEach((item) => item.dispose());
        this.watchers.forEach((watcher) => watcher.dispose());
        this.watchers.clear();
        this.sources.clear();
        this.changed.dispose();
    }

    private sourcesOf(analysisDir: string): Promise<RiskSources | null> {
        let pending = this.sources.get(analysisDir);
        if (!pending) {
            const read = this.host.readSources ?? readRiskSources;
            pending = read(analysisDir).catch((error: unknown) => {
                logger.debug(`Risk lens: could not read the analysis in ${analysisDir}: ${String(error)}`);
                return null;
            });
            this.sources.set(analysisDir, pending);
            this.watch(analysisDir);
        }
        return pending;
    }

    private watch(analysisDir: string): void {
        if (this.watchers.has(analysisDir)) {
            return;
        }
        const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(analysisDir), WATCHED_FILES));
        const reread = (): void => {
            this.sources.delete(analysisDir);
            this.changed.fire();
        };
        this.watchers.set(analysisDir, vscode.Disposable.from(watcher, watcher.onDidCreate(reread), watcher.onDidChange(reread), watcher.onDidDelete(reread)));
    }
}

function hasDataJson(analysisDir: string): boolean {
    return fs.existsSync(path.join(analysisDir, 'data.json'));
}

let active: RiskLensProvider | undefined;

/** The lens of this window, for its commands (nothing before activation). */
export function currentRiskLens(): RiskLensProvider | undefined {
    return active;
}

export function registerRiskLens(context: vscode.ExtensionContext, host?: RiskLensHost): RiskLensProvider {
    const registry = host ? null : UnifiedSessionRegistry.getInstance(context);
    const provider = new RiskLensProvider(host ?? {
        sessions: () => sessionSummaries(registry as UnifiedSessionRegistry),
        onSessionsChanged: (listener) => (registry as UnifiedSessionRegistry).onSessionChanged(() => listener()),
    });
    active = provider;
    context.subscriptions.push(
        provider,
        vscode.languages.registerCodeLensProvider({ scheme: 'file' }, provider),
        { dispose: () => { active = undefined; } },
    );
    return provider;
}
