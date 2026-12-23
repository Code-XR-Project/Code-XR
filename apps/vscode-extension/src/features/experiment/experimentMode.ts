import * as fs from 'fs/promises';
import * as path from 'path';
import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { createExperimentController, type ExperimentController, type ExperimentControllerOptions, type ExperimentStatus } from '../../../../../packages/experiment-mode/src/controller.js';
import { createFileStorage, writeExportBundle } from '../../../../../packages/experiment-mode/src/fileStorage.js';
import { toViewMessage, type ExperimentViewModel } from '../../../../../packages/experiment-mode/src/viewModel.js';
import { EXPERIMENT_CSS } from '../../../../../packages/experiment-mode/src/view.js';
import { ExtensionCommandRegistration } from '../../platform/commands/commandRegistry';
import { getLogger } from '../../platform/logging/sink';
import { recordExperimentEvent, setExperimentGate } from '../../core/experiment/sceneGate';
import { watchExternalAgentPrompts } from '../../core/experiment/externalAgentPrompts';
import { agentFlowExperimentFiles } from '../../core/agent-flow/agentFlowReportArchive';

/**
 * #1028: "Code-XR: Open Experiment Mode". The study screens are the shared
 * package's (packages/experiment-mode/src/view.js, bundled by webpack as
 * dist/webview/experiment.js); the controller, its storage and the export
 * are the same as in the Code-XR IDE. This file only supplies what VS Code
 * has: a webview, the status bar indicator, file dialogs, the open editor
 * and the analysis commands' gate (sceneGate.ts).
 *
 * Sessions stay in the extension's global storage folder on this computer.
 * Nothing here touches the network.
 */

export const OPEN_EXPERIMENT_COMMAND = 'codeXR.experiment.open';
const logger = getLogger('EXPERIMENT');

const WORDS = {
    en: {
        panel: 'Code-XR Experiment',
        recording: 'REC {participant}',
        recordingPaused: 'REC {participant} (paused)',
        recordingTitle: 'Experiment mode is recording the session of {participant}. Click to show the study panel.',
        sceneOff: 'Code-XR views are switched off in this part of the study.',
        exported: 'Experiment data exported to {where}',
    },
    es: {
        panel: 'Experimento de Code-XR',
        recording: 'REC {participant}',
        recordingPaused: 'REC {participant} (en pausa)',
        recordingTitle: 'El modo experimento está grabando la sesión de {participant}. Haz clic para ver el panel del estudio.',
        sceneOff: 'Las vistas de Code-XR están desactivadas en esta parte del estudio.',
        exported: 'Datos del experimento exportados a {where}',
    },
} as const;

type Lang = keyof typeof WORDS;

/** VS Code's display language: Spanish for es-*, else English. */
export function experimentLocale(language: string): Lang {
    return /^es\b/i.test(language) ? 'es' : 'en';
}

function say(lang: Lang, key: keyof typeof WORDS.en, values: Record<string, string> = {}): string {
    return WORDS[lang][key].replace(/\{(\w+)\}/g, (_m, name: string) => values[name] ?? '');
}

/** The webview's colours: the shared screens read --xm-*, mapped onto VS Code's theme. */
const THEME_CSS = `
body { padding: 0; color: var(--vscode-foreground); background: var(--vscode-editor-background); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
#app {
  --xm-fg: var(--vscode-foreground);
  --xm-bg: var(--vscode-editor-background);
  --xm-card: var(--vscode-sideBar-background);
  --xm-border: var(--vscode-panel-border, var(--vscode-widget-border));
  --xm-muted: var(--vscode-descriptionForeground);
  --xm-accent: var(--vscode-button-background);
  --xm-on-accent: var(--vscode-button-foreground);
  --xm-danger: var(--vscode-errorForeground);
  --xm-input-bg: var(--vscode-input-background);
  --xm-button-bg: var(--vscode-button-secondaryBackground);
  --xm-button-fg: var(--vscode-button-secondaryForeground);
}`;

export function experimentPageHtml(options: { cspSource: string; bundle: string; nonce: string; lang: Lang }): string {
    const { cspSource, bundle, nonce, lang } = options;
    return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}' ${cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${nonce}">${EXPERIMENT_CSS}${THEME_CSS}</style>
<title>${WORDS[lang].panel}</title>
</head>
<body>
<main id="app"></main>
<script nonce="${nonce}" src="${bundle}"></script>
<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const view = CodeXRExperiment.mountExperimentView(document.getElementById('app'), {
    post: (message) => vscode.postMessage({ kind: 'experiment', message })
  });
  window.addEventListener('message', (event) => {
    if (event.data && event.data.kind === 'model') { view.update(event.data.model); }
  });
  vscode.postMessage({ kind: 'ready' });
})();
</script>
</body>
</html>`;
}

/** Status bar text for the recording indicator, or null when nothing is recorded. */
export function recordingIndicator(status: ExperimentStatus, lang: Lang): { text: string; tooltip: string; paused: boolean } | null {
    if (!status.recording) {
        return null;
    }
    const participant = status.participantId ?? '';
    return {
        text: `$(record) ${say(lang, status.paused ? 'recordingPaused' : 'recording', { participant })}`,
        tooltip: say(lang, 'recordingTitle', { participant }),
        paused: status.paused,
    };
}

/** File dialogs for the protocol and the export (the data goes where the researcher picks, nowhere else). */
function experimentPickers(dir: string): ExperimentControllerOptions['pickers'] {
    return {
        async openProtocol() {
            const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Protocol: ['json'] }, title: 'Open experiment protocol' });
            const file = picked?.[0];
            return file ? { text: await fs.readFile(file.fsPath, 'utf8'), source: file.fsPath } : null;
        },
        async saveProtocol(json, suggestedName) {
            const base = vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(dir);
            const file = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.joinPath(base, suggestedName), filters: { Protocol: ['json'] }, title: 'Save experiment protocol' });
            if (file) {
                await fs.writeFile(file.fsPath, json, 'utf8');
            }
        },
        async saveExport(bundle) {
            const picked = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, openLabel: 'Export here', title: 'Export experiment data into…' });
            const parent = picked?.[0];
            return parent ? writeExportBundle(parent.fsPath, bundle, { fs, join: path.join }) : null;
        },
    };
}

function showIndicator(indicator: vscode.StatusBarItem, shown: ReturnType<typeof recordingIndicator>): void {
    if (!shown) {
        indicator.hide();
        return;
    }
    indicator.text = shown.text;
    indicator.tooltip = shown.tooltip;
    indicator.backgroundColor = new vscode.ThemeColor(shown.paused ? 'statusBarItem.warningBackground' : 'statusBarItem.errorBackground');
    indicator.show();
}

/** The page's messages: "ready" asks for the current screen; the rest pass the shared validation first. */
function panelMessageHandler(webview: vscode.Webview, controller: ExperimentController, ready: Promise<void>): (raw: unknown) => Promise<void> {
    return async (raw) => {
        const envelope = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
        if (envelope['kind'] === 'ready') {
            await ready;
            void webview.postMessage({ kind: 'model', model: controller.model() });
            return;
        }
        if (envelope['kind'] !== 'experiment') {
            return;
        }
        const message = toViewMessage(envelope['message']);
        if (!message) {
            logger.warn('Experiment mode: ignored a malformed message from the panel.');
            return;
        }
        await ready;
        await controller.handle(message).catch((error: unknown) => logger.error('Experiment mode:', error));
    };
}

/** Prompts to external agents (Claude Code, Codex), counted from their local transcripts while recording. */
function agentPromptFollower(): (recording: boolean) => void {
    let stop: (() => void) | null = null;
    return (recording) => {
        if (recording && !stop) {
            const roots = (vscode.workspace.workspaceFolders ?? []).filter((folder) => folder.uri.scheme === 'file').map((folder) => folder.uri.fsPath);
            stop = watchExternalAgentPrompts({ roots, since: Date.now(), record: (kind, data) => recordExperimentEvent(kind, data) });
        } else if (!recording && stop) {
            stop();
            stop = null;
        }
    };
}

interface ExperimentMode {
    readonly controller: ExperimentController;
    readonly ready: Promise<void>;
    open(): void;
}

let mode: ExperimentMode | undefined;

function startExperimentMode(context: vscode.ExtensionContext): ExperimentMode {
    const lang = experimentLocale(vscode.env.language);
    const dir = path.join(context.globalStorageUri.fsPath, 'experiments');
    const protocolFile = path.join(dir, 'last-protocol.json');
    let panel: vscode.WebviewPanel | undefined;

    const indicator = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
    indicator.command = OPEN_EXPERIMENT_COMMAND;
    context.subscriptions.push(indicator);

    const followAgents = agentPromptFollower();
    context.subscriptions.push({ dispose: () => followAgents(false) });

    const controller = createExperimentController({
        host: 'vscode',
        hostVersion: String((context.extension.packageJSON as { version?: unknown }).version ?? ''),
        language: lang,
        // #1129: the process metrics of the Agent Flow sessions open in this window's scenes.
        exportAttachments: () => agentFlowExperimentFiles(),
        storage: createFileStorage({ dir: path.join(dir, 'sessions'), fs, join: path.join }),
        protocolStore: {
            load: () => fs.readFile(protocolFile, 'utf8').catch(() => null),
            save: async (json) => {
                await fs.mkdir(dir, { recursive: true });
                await fs.writeFile(protocolFile, json, 'utf8');
            },
        },
        pickers: experimentPickers(dir),
        onModel: (model: ExperimentViewModel) => void panel?.webview.postMessage({ kind: 'model', model }),
        onStatus: (status) => {
            showIndicator(indicator, recordingIndicator(status, lang));
            followAgents(status.recording);
        },
        onNotice: (_kind, where) => void vscode.window.showInformationMessage(say(lang, 'exported', { where })),
        onError: (error) => logger.error('Experiment mode:', error),
    });
    const ready = controller.init().catch((error: unknown) => logger.error('Experiment mode could not start:', error));

    setExperimentGate({
        sceneAllowed: () => controller.status().sceneAllowed,
        record: (kind, data) => void ready.then(() => controller.record(kind, data)).catch((error: unknown) => logger.warn(`Experiment event ${kind}:`, error)),
        refuse: () => void vscode.window.showInformationMessage(say(lang, 'sceneOff')),
    });
    context.subscriptions.push({ dispose: () => setExperimentGate(null) });

    // Files the participant opens, by workspace-relative path; only while recording (the session drops the rest).
    context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor((editor) => {
        const uri = editor?.document.uri;
        if (uri && uri.scheme === 'file' && controller.status().recording) {
            recordExperimentEvent('file.opened', { path: vscode.workspace.asRelativePath(uri, false) });
        }
    }));

    const open = () => {
        if (panel) {
            panel.reveal(vscode.ViewColumn.Beside, false);
            return;
        }
        const created = vscode.window.createWebviewPanel('codeXR.experiment', WORDS[lang].panel, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false }, {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview')],
            retainContextWhenHidden: true,
        });
        panel = created;
        const bundle = created.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'experiment.js')).toString();
        created.webview.html = experimentPageHtml({ cspSource: created.webview.cspSource, bundle, nonce: randomBytes(16).toString('base64'), lang });
        created.onDidDispose(() => {
            if (panel === created) {
                panel = undefined;
            }
        });
        created.webview.onDidReceiveMessage(panelMessageHandler(created.webview, controller, ready));
    };
    return { controller, ready, open };
}

export function openExperimentMode(context: vscode.ExtensionContext): void {
    mode ??= startExperimentMode(context);
    mode.open();
}

/**
 * Starts experiment mode in the background when an unfinished recording is
 * on disk, so its indicator and gate come back after a reload (the session
 * resumes paused, as in the IDE).
 */
export async function resumeExperimentModeIfRecording(context: vscode.ExtensionContext): Promise<void> {
    const sessions = path.join(context.globalStorageUri.fsPath, 'experiments', 'sessions');
    const names = await fs.readdir(sessions).catch(() => [] as string[]);
    if (!names.some((name) => name.endsWith('.session.json'))) {
        return;
    }
    mode ??= startExperimentMode(context);
    await mode.ready;
}

export function getExperimentCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    void resumeExperimentModeIfRecording(context).catch((error: unknown) => logger.warn('Experiment mode could not check for an unfinished session:', error));
    return [
        {
            id: OPEN_EXPERIMENT_COMMAND,
            module: 'EXPERIMENT',
            description: 'Open experiment mode: run a user-study session that measures tasks with and without the Code-XR scene',
            handler: () => openExperimentMode(context),
            errorMessage: 'Experiment mode could not open',
        },
    ];
}
