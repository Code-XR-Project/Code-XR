import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { setLocale } from '../src/shared/i18n/i18n.ts';
import { ALLOWED_IPC_CHANNELS, IPC_CHANNELS, IPC_EVENTS } from '../src/shared/api.ts';
import {
    FAILURE_PREDICTOR_IPC_CHANNELS, FAILURE_PREDICTOR_IPC_EVENTS, failurePredictorOutcome, fractionToPercent, isFailurePredictorPhase, type FailurePredictorProgressEvent, type FailurePredictorResult,
} from '../src/shared/failurePredictor.ts';
import { consentChoice, failureConsentPrompt, forecastsToRefresh, pickFailureRoot } from '../src/main/analysis/failurePredictorPrompt.ts';
import { failurePredictorProgressMessage, runFailurePredictorTraining } from '../src/renderer/failurePredictorRun.ts';
import { workbenchCommands, type WorkbenchCommandTargets } from '../src/renderer/commands/workbenchCommands.ts';

afterEach(() => setLocale('en'));

const MODEL = { label: 'SmolLM2-135M-Instruct', licence: 'Apache-2.0' };
const root = path.resolve('/work/project');

describe('failure predictor: the project (#1037)', () => {
    it('trains on the window\'s folder first', () => {
        assert.equal(pickFailureRoot(root, [path.resolve('/elsewhere')]), root);
    });

    it('without a folder, trains on the one live forecast, and refuses to guess among several', () => {
        assert.equal(pickFailureRoot(null, [root, `${root}${path.sep}`]), root);
        assert.equal(pickFailureRoot(null, [root, path.resolve('/other')]), null);
        assert.equal(pickFailureRoot(null, []), null);
    });

    it('refreshes the forecasts of the trained folder and of the same repository only', () => {
        const services = [{ root }, { root: path.join(root, 'sub') }, { root: path.resolve('/work/project-two') }, { root: path.resolve('/other') }];
        assert.deepEqual(forecastsToRefresh(services, root, root).map((service) => service.root), [root, path.join(root, 'sub')]);
    });
});

describe('failure predictor: consent (#1037)', () => {
    it('names the downloads it needs, the CPU time and that nothing leaves the machine', () => {
        const { options, choices } = failureConsentPrompt({ project: 'project', needsEnvironment: true, needsModel: true, model: MODEL });
        assert.match(options.message, /project/);
        assert.match(options.detail, /torch, transformers and peft/);
        assert.match(options.detail, /250 MB/);
        assert.match(options.detail, /SmolLM2-135M-Instruct \(Apache-2\.0, about 270 MB, checked by SHA-256\)/);
        assert.match(options.detail, /10 to 30 minutes/);
        assert.match(options.detail, /Nothing about your code or history is sent anywhere/);
        assert.deepEqual(options.buttons, ['Train and back-test', 'Train only (faster)', 'Cancel']);
        assert.equal(choices[options.defaultId], 'full');
        assert.equal(choices[options.cancelId], null);
    });

    it('says nothing is downloaded when the environment and the model are there', () => {
        const { options } = failureConsentPrompt({ project: 'p', needsEnvironment: false, needsModel: false, model: MODEL });
        assert.doesNotMatch(options.detail, /250 MB|270 MB/);
        assert.match(options.detail, /already installed/);
        const onlyModel = failureConsentPrompt({ project: 'p', needsEnvironment: false, needsModel: true, model: MODEL });
        assert.doesNotMatch(onlyModel.options.detail, /250 MB/);
        assert.match(onlyModel.options.detail, /270 MB/);
    });

    it('asks in Spanish too', () => {
        setLocale('es');
        const { options } = failureConsentPrompt({ project: 'p', needsEnvironment: true, needsModel: true, model: MODEL });
        assert.match(options.detail, /instalará torch, transformers y peft .* y descargará el modelo base/s);
        assert.deepEqual(options.buttons, ['Entrenar y validar con el historial', 'Solo entrenar (más rápido)', 'Cancelar']);
    });

    it('maps each button to its mode, and anything else to a refusal', () => {
        const prompt = failureConsentPrompt({ project: 'p', needsEnvironment: false, needsModel: false, model: MODEL });
        assert.equal(consentChoice(prompt, 0), 'full');
        assert.equal(consentChoice(prompt, 1), 'fast');
        assert.equal(consentChoice(prompt, 2), null);
        assert.equal(consentChoice(prompt, 7), null);
        assert.equal(consentChoice(prompt, -1), null);
        assert.equal(consentChoice(prompt, Number.NaN), null);
    });
});

describe('failure predictor: IPC and progress (#1037)', () => {
    it('allow-lists its two channels and its event', () => {
        for (const channel of Object.values(FAILURE_PREDICTOR_IPC_CHANNELS)) {
            assert.ok(ALLOWED_IPC_CHANNELS.has(channel), channel);
        }
        assert.equal(IPC_CHANNELS.forecastTrainFailurePredictor, 'codexr:forecast:train-failure-predictor');
        assert.equal(IPC_EVENTS.forecastFailurePredictorProgress, FAILURE_PREDICTOR_IPC_EVENTS.forecastFailurePredictorProgress);
    });

    it('turns the core\'s fraction into a bounded whole percent', () => {
        assert.equal(fractionToPercent(0.426), 43);
        assert.equal(fractionToPercent(1.7), 100);
        assert.equal(fractionToPercent(-1), 0);
        assert.equal(fractionToPercent(undefined), undefined);
        assert.equal(fractionToPercent(Number.NaN), undefined);
    });

    it('knows the core\'s phases and shows an unknown one by its own message', () => {
        assert.ok(isFailurePredictorPhase('backtest'));
        assert.ok(!isFailurePredictorPhase('upload'));
        assert.equal(failurePredictorProgressMessage({ phase: null, message: 'Step 3/9' }), 'Step 3/9');
        setLocale('es');
        assert.equal(failurePredictorProgressMessage({ phase: 'model', message: 'x' }), 'Descargando el modelo base...');
    });

    it('says nothing after a refusal or a cancel, and tells success and failure apart', () => {
        assert.equal(failurePredictorOutcome({ ok: false, reason: 'declined' }), null);
        assert.equal(failurePredictorOutcome({ ok: false, reason: 'cancelled' }), null);
        assert.equal(failurePredictorOutcome({ ok: true })?.severity, 'info');
        assert.deepEqual(failurePredictorOutcome({ ok: false, reason: 'failed', message: 'pip failed' }), { severity: 'error', key: 'failurePredictor.failed', detail: 'pip failed' });
        assert.equal(failurePredictorOutcome({ ok: false, reason: 'no-python' })?.severity, 'warning');
    });

    it('shows progress with Cancel, ends it, and reports the outcome', async () => {
        const shown: Array<{ key: string; message?: string | undefined; percent?: number | undefined; cancel: boolean }> = [];
        const ended: string[] = [];
        const notified: Array<{ severity: string; message: string; detail?: string | undefined }> = [];
        let listener: ((event: FailurePredictorProgressEvent) => void) | null = null;
        let cancelled = 0;
        let finish: (result: FailurePredictorResult) => void = () => undefined;
        const run = runFailurePredictorTraining({
            train: () => new Promise((resolve) => { finish = resolve; }),
            cancel: async () => { cancelled += 1; },
            onProgress: (next) => {
                listener = next;
                return () => { listener = null; };
            },
            notifications: {
                progress: (key, update) => {
                    shown.push({ key, message: update.message, percent: update.percent, cancel: Boolean(update.onCancel) });
                    update.onCancel?.();
                },
                endProgress: (key) => ended.push(key),
                notify: (severity, message, options) => {
                    notified.push({ severity, message, detail: options?.detail });
                    return { close: () => undefined };
                },
            },
        });
        (listener as ((event: FailurePredictorProgressEvent) => void) | null)?.({ phase: 'final', message: 'Training', percent: 60 });
        finish({ ok: false, reason: 'failed', message: 'out of memory' });
        await run;
        assert.deepEqual(shown, [{ key: 'failure-predictor', message: 'Training on the whole history…', percent: 60, cancel: true }]);
        assert.equal(cancelled, 1);
        assert.deepEqual(ended, ['failure-predictor']);
        assert.equal(listener, null, 'the progress listener is removed');
        assert.deepEqual(notified, [{ severity: 'error', message: 'The failure predictor could not be trained.', detail: 'out of memory' }]);
    });

    it('a run refused as busy leaves the running one\'s progress alone', async () => {
        const ended: string[] = [];
        const notified: string[] = [];
        await runFailurePredictorTraining({
            train: async () => ({ ok: false, reason: 'busy' }),
            cancel: async () => undefined,
            onProgress: () => () => undefined,
            notifications: {
                progress: () => undefined,
                endProgress: (key) => ended.push(key),
                notify: (_severity, message) => {
                    notified.push(message);
                    return { close: () => undefined };
                },
            },
        });
        assert.deepEqual(ended, []);
        assert.deepEqual(notified, ['The failure predictor is already being trained.']);
    });

    it('is a Code-XR command of the palette', () => {
        let ran = 0;
        const targets = new Proxy({}, { get: (_target, name) => (name === 'trainFailurePredictor' ? () => { ran += 1; } : () => false) }) as unknown as WorkbenchCommandTargets;
        const command = workbenchCommands(targets).find((candidate) => candidate.id === 'codexr.forecast.trainFailurePredictor');
        assert.ok(command);
        assert.equal(command.title, 'Train Failure Predictor on This Project');
        void command.run();
        assert.equal(ran, 1);
    });
});
