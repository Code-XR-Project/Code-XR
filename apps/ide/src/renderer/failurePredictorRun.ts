import { t } from '../shared/i18n/i18n.ts';
import { failurePredictorOutcome, failurePredictorPhaseKey, type FailurePredictorProgressEvent, type FailurePredictorResult } from '../shared/failurePredictor.ts';

/**
 * #1037: "Train failure predictor on this project" in the window. Main does
 * the work (project, native consent, the shared core's job); this shows its
 * progress as one notification with Cancel, and how it ended.
 */
export interface FailurePredictorRunDeps {
    train(): Promise<FailurePredictorResult>;
    cancel(): Promise<void>;
    onProgress(listener: (event: FailurePredictorProgressEvent) => void): () => void;
    /** The window's notification center (notifications.ts), the part this needs; DOM-free so Node tests type-check it. */
    readonly notifications: {
        progress(key: string, update: { title: string; message?: string | undefined; percent?: number | undefined; onCancel?: (() => void) | undefined }): void;
        endProgress(key: string): void;
        notify(severity: 'info' | 'warning' | 'error', message: string, options?: { detail?: string | undefined }): unknown;
    };
}

const PROGRESS_KEY = 'failure-predictor';

/** The progress line: the phase in the display language when known, else the core's message. */
export function failurePredictorProgressMessage(event: FailurePredictorProgressEvent): string {
    return event.phase ? t(failurePredictorPhaseKey(event.phase)) : event.message;
}

export async function runFailurePredictorTraining(deps: FailurePredictorRunDeps): Promise<FailurePredictorResult> {
    // A second run while one trains is refused as busy: it must not end the first one's toast.
    let shown = false;
    const stop = deps.onProgress((event) => {
        shown = true;
        deps.notifications.progress(PROGRESS_KEY, {
            title: t('failurePredictor.progressTitle'),
            message: failurePredictorProgressMessage(event),
            percent: event.percent,
            onCancel: () => void deps.cancel().catch(() => undefined),
        });
    });
    let result: FailurePredictorResult;
    try {
        result = await deps.train();
    } catch (error) {
        result = { ok: false, reason: 'failed', message: error instanceof Error ? error.message : String(error) };
    }
    stop();
    if (shown && (result.ok || result.reason !== 'busy')) {
        deps.notifications.endProgress(PROGRESS_KEY);
    }
    const outcome = failurePredictorOutcome(result);
    if (outcome) {
        deps.notifications.notify(outcome.severity, t(outcome.key), outcome.detail ? { detail: outcome.detail } : undefined);
    }
    return result;
}
