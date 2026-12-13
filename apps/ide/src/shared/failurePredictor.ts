/**
 * #1037: "Train failure predictor on this project" as it crosses the IPC
 * boundary. The renderer only starts it (no argument: main picks the calling
 * window's project) and may cancel the job it started; main asks for consent
 * natively, runs the shared core's job (core/forecast/failurePredictorJob.ts)
 * and reports its progress to that window alone.
 */
import type { MessageKey } from './i18n/messages.en.ts';

export const FAILURE_PREDICTOR_IPC_CHANNELS = {
    forecastTrainFailurePredictor: 'codexr:forecast:train-failure-predictor',
    forecastCancelFailurePredictor: 'codexr:forecast:cancel-failure-predictor',
} as const;

export const FAILURE_PREDICTOR_IPC_EVENTS = {
    forecastFailurePredictorProgress: 'codexr:forecast:failure-predictor-progress',
} as const;

/** The job's phases (the core's `FailurePredictorProgress.phase`), plus 'history' while the Git history is read. */
export const FAILURE_PREDICTOR_PHASES = ['history', 'environment', 'model', 'backtest', 'final', 'predict'] as const;
export type FailurePredictorPhase = (typeof FAILURE_PREDICTOR_PHASES)[number];

export interface FailurePredictorProgressEvent {
    /** A known phase, or null for one the core added later (`message` then says what it is). */
    readonly phase: FailurePredictorPhase | null;
    /** The core's own message (English). */
    readonly message: string;
    /** 0-100 over the whole job, absent while unknown. */
    readonly percent?: number | undefined;
}

export type FailurePredictorResult =
    | { readonly ok: true }
    | {
        readonly ok: false;
        /** no-project: no folder and no forecast to train on; declined: the consent was refused. */
        readonly reason: 'no-project' | 'no-python' | 'declined' | 'busy' | 'cancelled' | 'failed';
        /** The core's reason (English), for `failed`. */
        readonly message?: string | undefined;
    };

export function isFailurePredictorPhase(value: unknown): value is FailurePredictorPhase {
    return typeof value === 'string' && (FAILURE_PREDICTOR_PHASES as readonly string[]).includes(value);
}

/** 0..1 from the core to a whole 0-100, or undefined when unknown or not a number. */
export function fractionToPercent(fraction: number | undefined): number | undefined {
    if (typeof fraction !== 'number' || !Number.isFinite(fraction)) {
        return undefined;
    }
    return Math.round(Math.min(1, Math.max(0, fraction)) * 100);
}

/** What the renderer tells the person when the job ends: nothing for a refusal or a cancel. */
export function failurePredictorOutcome(result: FailurePredictorResult): { readonly severity: 'info' | 'warning' | 'error'; readonly key: MessageKey; readonly detail?: string } | null {
    if (result.ok) {
        return { severity: 'info', key: 'failurePredictor.trained' };
    }
    switch (result.reason) {
        case 'declined':
        case 'cancelled':
            return null;
        case 'no-project':
            return { severity: 'info', key: 'failurePredictor.noProject' };
        case 'no-python':
            return { severity: 'warning', key: 'failurePredictor.noPython' };
        case 'busy':
            return { severity: 'info', key: 'failurePredictor.busy' };
        case 'failed':
        default:
            return result.message ? { severity: 'error', key: 'failurePredictor.failed', detail: result.message } : { severity: 'error', key: 'failurePredictor.failed' };
    }
}

/** The progress line: the phase in the display language when known, else the core's message. */
export function failurePredictorPhaseKey(phase: FailurePredictorPhase): MessageKey {
    return `failurePredictor.phase.${phase}`;
}
