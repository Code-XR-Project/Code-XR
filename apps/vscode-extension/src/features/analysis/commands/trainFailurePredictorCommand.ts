/**
 * #1037: "Code-XR: Train Failure Predictor on This Project". The VS Code
 * adapter of the shared job (core/forecast/failurePredictorJob.ts): it picks
 * the project, asks for consent, shows progress and refreshes the open Code
 * Forecast. Everything else is the shared core the IDE calls too.
 */
import * as path from 'path';
import * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { ForecastService, getFailurePredictorHome, liveForecastServices, setFailurePredictorHome } from '../../../core/forecast/forecastService';
import { FAILURE_BASE_MODEL, isEnvironmentReady, isModelReady, trainFailurePredictor } from '../../../core/forecast/failurePredictorJob';
import { VenvManager } from '../../../core/python-env/venvManager';
import { resolveBackendScriptPath } from '../../../core/host/backendScriptPath';
import { hostPathsFromContext } from '../../../core/host/hostPaths';
import { isFeaturePaused, pausedFeatureMessage } from '../../../core/analysis/launch/pausedFeatures';

export const TRAIN_FAILURE_PREDICTOR_COMMAND = 'codeXR.forecast.trainFailurePredictor';
const CONSENT_KEY = 'codeXR.forecast.failurePredictor.consent';

async function pickRoot(): Promise<string | undefined> {
    const live = liveForecastServices().map((service) => service.root);
    const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    const candidates = Array.from(new Set([...live, ...folders]));
    if (candidates.length <= 1) {
        return candidates[0];
    }
    const picked = await vscode.window.showQuickPick(candidates.map((root) => ({ label: path.basename(root), description: root, root })), {
        title: 'Train the failure predictor on which project?',
    });
    return picked?.root;
}

/** The consent text: what is installed, downloaded and run, and that nothing leaves the machine. */
export async function askConsent(context: vscode.ExtensionContext, home: string): Promise<'full' | 'fast' | undefined> {
    const needsEnv = !(await isEnvironmentReady(home));
    const needsModel = !isModelReady(path.join(home, 'models', FAILURE_BASE_MODEL.id));
    const downloads = [
        needsEnv ? 'install torch, transformers and peft into a separate Python environment (about 250 MB from PyPI)' : null,
        needsModel ? `download the base model ${FAILURE_BASE_MODEL.label} (${FAILURE_BASE_MODEL.licence}, about 270 MB, checked by SHA-256)` : null,
    ].filter(Boolean);
    const detail = [
        'A small language model learns from this repository\'s own history (file paths, activity and commit subjects) which files are likely to need a bug fix next, and is checked on the project\'s last windows first.',
        downloads.length ? `First it will ${downloads.join(' and ')}.` : 'The environment and the base model are already installed.',
        'Training runs on your CPU (about 10 to 30 minutes). Nothing about your code or history is sent anywhere.',
    ].join('\n\n');
    const full = 'Train and back-test';
    const fast = 'Train only (faster)';
    const answer = await vscode.window.showInformationMessage('Train the Code-XR failure predictor on this project?', { modal: true, detail }, full, fast);
    if (answer) {
        await context.globalState.update(CONSENT_KEY, true);
    }
    return answer === full ? 'full' : answer === fast ? 'fast' : undefined;
}

async function train(context: vscode.ExtensionContext): Promise<void> {
    const home = getFailurePredictorHome();
    const root = await pickRoot();
    if (!home || !root) {
        void vscode.window.showInformationMessage('Open a folder (or run an XR analysis of one) to train the failure predictor on it.');
        return;
    }
    const python = new VenvManager(context).getPythonExecutablePath();
    if (!python) {
        void vscode.window.showWarningMessage('The failure predictor needs the Code-XR Python environment: set it up first (Code-XR: Setup Python Environment).');
        return;
    }
    const mode = await askConsent(context, home);
    if (!mode) {
        return;
    }
    const open = liveForecastServices().find((candidate) => candidate.root === root);
    // No forecast open for this folder: a temporary service only prepares the job.
    const service = open ?? new ForecastService({ root, staticRoot: home });
    try {
        await trainWithProgress(context, { root, home, python, mode, service, temporary: open ? undefined : service });
    } finally {
        if (!open) { service.dispose(); }
    }
}

interface TrainRequest {
    root: string;
    home: string;
    python: string;
    mode: 'full' | 'fast';
    service: ForecastService;
    temporary: ForecastService | undefined;
}

async function trainWithProgress(context: vscode.ExtensionContext, { root, home, python, mode, service, temporary }: TrainRequest): Promise<void> {
    const packageDir = path.dirname(resolveBackendScriptPath(hostPathsFromContext(context), path.join('failure_prediction', '__init__.py')));
    const configured = vscode.workspace.getConfiguration('codeXR').get<string>('forecast.failurePredictor.baseModelPath')?.trim();
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Code-XR failure predictor', cancellable: true }, async (progress, token) => {
        const abort = new AbortController();
        token.onCancellationRequested(() => abort.abort());
        let reported = 0;
        const report = (message: string, fraction?: number) => {
            const increment = fraction === undefined ? undefined : Math.max(0, fraction * 100 - reported);
            if (increment) { reported += increment; }
            progress.report({ message, increment });
        };
        report('Reading the Git history...');
        const prepared = await service.prepareFailureJob(abort.signal);
        if ('error' in prepared) {
            void vscode.window.showWarningMessage(prepared.error);
            return;
        }
        try {
            await trainFailurePredictor({
                home,
                python,
                backendRoot: path.dirname(packageDir),
                jobFolder: prepared.folder,
                baseModelPath: configured || undefined,
                skipBacktest: mode === 'fast',
                signal: abort.signal,
                onProgress: (event) => report(event.message, event.fraction),
            });
        } catch (error) {
            if (!abort.signal.aborted) {
                void vscode.window.showErrorMessage(`The failure predictor could not be trained: ${error instanceof Error ? error.message : String(error)}`);
            }
            return;
        }
        // The open forecasts of this repository pick the predictions up on their next run.
        await Promise.all(liveForecastServices().filter((candidate) => candidate !== temporary).filter((candidate) => candidate.root === root || candidate.root.startsWith(prepared.repositoryRoot)).map((candidate) => candidate.run()));
        void vscode.window.showInformationMessage('The failure predictor is trained. Code Forecast now shows its predictions beside v2 (the "Fine-tuned" button in the forecast panel).');
    });
}

export function getTrainFailurePredictorRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    setFailurePredictorHome(path.join(context.globalStorageUri.fsPath, 'failure-predictor'));
    return [{
        id: TRAIN_FAILURE_PREDICTOR_COMMAND,
        module: 'ANALYSIS',
        description: 'Fine-tune the failure predictor (a small language model) on the project\'s own Git history',
        // #1113: Code Forecast is paused; the command stays registered (hidden from the palette) and says so.
        handler: () => isFeaturePaused('forecast')
            ? void vscode.window.showInformationMessage(pausedFeatureMessage('forecast'))
            : train(context),
        errorMessage: 'The failure predictor could not be trained',
    }];
}
