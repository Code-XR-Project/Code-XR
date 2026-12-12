import path from 'node:path';
import { ForecastService, getFailurePredictorHome, liveForecastServices } from '@codexr/core/forecast/forecastService';
import { FAILURE_BASE_MODEL, isEnvironmentReady, isModelReady, trainFailurePredictor } from '@codexr/core/forecast/failurePredictorJob';
import { resolveBackendScriptPath } from '@codexr/core/host/backendScriptPath';
import { getHost } from '@codexr/core/host/hostRegistry';
import { fractionToPercent, isFailurePredictorPhase, type FailurePredictorProgressEvent, type FailurePredictorResult } from '../../shared/failurePredictor.ts';
import { channelLog } from '../log.ts';
import { consentChoice, failureConsentPrompt, forecastsToRefresh, pickFailureRoot, type FailureConsentPrompt } from './failurePredictorPrompt.ts';

const log = channelLog('core');

/** The key VS Code records the consent under (trainFailurePredictorCommand.ts), kept the same. */
const CONSENT_KEY = 'codeXR.forecast.failurePredictor.consent';

export interface FailurePredictorDeps<W> {
    /** The calling window's open folder, or null. */
    workspaceRoot(window: W): string | null;
    /** The managed venv's interpreter (PythonEnvironmentService), null when it is not set up. */
    python(): string | null;
    /** Asks the consent question natively on the calling window; answers the button pressed. */
    ask(window: W, options: FailureConsentPrompt['options']): Promise<number>;
    /** Sends the progress to the calling window only. */
    progress(window: W, event: FailurePredictorProgressEvent): void;
}

/**
 * #1037: the IDE adapter of the shared failure-predictor job, the twin of the
 * VS Code command (features/analysis/commands/trainFailurePredictorCommand.ts):
 * pick the project, ask for consent, run `prepareFailureJob` and
 * `trainFailurePredictor`, then re-run the live forecasts of that repository.
 * One job at a time; only the window that started it may cancel it.
 */
export class FailurePredictorService<W> {
    private readonly deps: FailurePredictorDeps<W>;
    private running: { readonly window: W; readonly abort: AbortController } | null = null;

    constructor(deps: FailurePredictorDeps<W>) {
        this.deps = deps;
    }

    cancel(window: W): void {
        if (this.running?.window === window) {
            this.running.abort.abort();
        }
    }

    async train(window: W): Promise<FailurePredictorResult> {
        if (this.running) {
            return { ok: false, reason: 'busy' };
        }
        const home = getFailurePredictorHome();
        const root = pickFailureRoot(this.deps.workspaceRoot(window), liveForecastServices().map((service) => service.root));
        if (!home || !root) {
            return { ok: false, reason: 'no-project' };
        }
        const python = this.deps.python();
        if (!python) {
            return { ok: false, reason: 'no-python' };
        }
        const prompt = failureConsentPrompt({
            project: path.basename(root),
            needsEnvironment: !(await isEnvironmentReady(home)),
            needsModel: !isModelReady(path.join(home, 'models', FAILURE_BASE_MODEL.id)),
            model: FAILURE_BASE_MODEL,
        });
        const mode = consentChoice(prompt, await this.deps.ask(window, prompt.options));
        if (!mode) {
            return { ok: false, reason: 'declined' };
        }
        if (this.running) {
            return { ok: false, reason: 'busy' };
        }
        await getHost().globalState.update(CONSENT_KEY, true);
        const abort = new AbortController();
        this.running = { window, abort };
        // A project without a live forecast gets a service of its own for the job, dropped after.
        const live = liveForecastServices().find((candidate) => candidate.root === root);
        const service = live ?? new ForecastService({ root, staticRoot: home });
        let percent: number | undefined;
        const report = (event: FailurePredictorProgressEvent): void => {
            percent = event.percent ?? percent;
            this.deps.progress(window, { ...event, percent });
        };
        try {
            report({ phase: 'history', message: 'Reading the Git history...' });
            const prepared = await service.prepareFailureJob(abort.signal);
            if ('error' in prepared) {
                return abort.signal.aborted ? { ok: false, reason: 'cancelled' } : { ok: false, reason: 'failed', message: prepared.error };
            }
            // The folder that holds failure_prediction/: backend/src in the repository, the shipped copy when packaged.
            const packageDir = path.dirname(resolveBackendScriptPath(getHost().paths, path.join('failure_prediction', '__init__.py')));
            log.info(`Training the failure predictor on ${root} (${mode === 'full' ? 'with' : 'without'} back-test).`);
            await trainFailurePredictor({
                home,
                python,
                backendRoot: path.dirname(packageDir),
                jobFolder: prepared.folder,
                skipBacktest: mode === 'fast',
                signal: abort.signal,
                onProgress: (event) => report({ phase: isFailurePredictorPhase(event.phase) ? event.phase : null, message: event.message, percent: fractionToPercent(event.fraction) }),
            });
            // The open forecasts of this repository pick the predictions up on their next run
            // (not the job's own service, which no scene shows).
            const open = liveForecastServices().filter((candidate) => live !== undefined || candidate !== service);
            await Promise.all(forecastsToRefresh(open, root, prepared.repositoryRoot).map((candidate) => candidate.run()));
            log.info('The failure predictor is trained.');
            return { ok: true };
        } catch (error) {
            if (abort.signal.aborted) {
                log.info('Failure predictor training cancelled.');
                return { ok: false, reason: 'cancelled' };
            }
            const message = error instanceof Error ? error.message : String(error);
            log.error('The failure predictor could not be trained.', error);
            return { ok: false, reason: 'failed', message };
        } finally {
            if (!live) {
                service.dispose();
            }
            this.running = null;
        }
    }
}
