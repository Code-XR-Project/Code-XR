/**
 * #1037: the pure parts of "Train failure predictor on this project": which
 * project it trains on, and the consent question, as plain data so the
 * wording and the button order are unit-tested without the app (as
 * closePrompt.ts). The job itself is the shared core's
 * (failurePredictorService.ts runs it).
 */
import path from 'node:path';
import { t } from '../../shared/i18n/i18n.ts';

export type FailureTrainingMode = 'full' | 'fast';

/**
 * The project to train on: the window's open folder, else the root of the one
 * live Code Forecast (a scene of a folder this window does not hold). Several
 * live forecasts and no folder is ambiguous: null, and the person is told to
 * open the folder.
 */
export function pickFailureRoot(workspaceRoot: string | null, liveRoots: readonly string[]): string | null {
    if (workspaceRoot) {
        return path.resolve(workspaceRoot);
    }
    const unique = Array.from(new Set(liveRoots.map((root) => path.resolve(root))));
    return unique.length === 1 ? unique[0] ?? null : null;
}

/**
 * The live forecasts a finished training refreshes: those of the trained
 * folder and any other folder inside the same repository.
 */
export function forecastsToRefresh<T extends { readonly root: string }>(services: readonly T[], root: string, repositoryRoot: string): T[] {
    const repository = path.resolve(repositoryRoot);
    return services.filter((service) => {
        const candidate = path.resolve(service.root);
        if (candidate === path.resolve(root)) {
            return true;
        }
        const relative = path.relative(repository, candidate);
        return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
    });
}

export interface FailureConsentFacts {
    /** The project's folder name, shown in the question. */
    readonly project: string;
    /** The ML environment is missing: torch, transformers and peft get installed. */
    readonly needsEnvironment: boolean;
    /** The base model is missing: it gets downloaded. */
    readonly needsModel: boolean;
    readonly model: { readonly label: string; readonly licence: string };
}

export interface FailureConsentPrompt {
    readonly options: {
        readonly type: 'question';
        readonly title: string;
        readonly message: string;
        readonly detail: string;
        readonly buttons: string[];
        readonly defaultId: number;
        readonly cancelId: number;
    };
    /** The mode of each button; null for Cancel. */
    readonly choices: readonly (FailureTrainingMode | null)[];
}

/** The question the VS Code dialog asks, with the same information, in the display language. */
export function failureConsentPrompt(facts: FailureConsentFacts): FailureConsentPrompt {
    const steps = [
        facts.needsEnvironment ? t('failurePredictor.consent.installEnv') : null,
        facts.needsModel ? t('failurePredictor.consent.downloadModel', { model: facts.model.label, licence: facts.model.licence }) : null,
    ].filter((step): step is string => step !== null);
    const detail = [
        t('failurePredictor.consent.what'),
        steps.length ? t('failurePredictor.consent.first', { steps: steps.join(t('failurePredictor.consent.and')) }) : t('failurePredictor.consent.ready'),
        t('failurePredictor.consent.local'),
    ].join('\n\n');
    return {
        options: {
            type: 'question',
            title: 'Code-XR',
            message: t('failurePredictor.consent.message', { project: facts.project }),
            detail,
            buttons: [t('failurePredictor.consent.full'), t('failurePredictor.consent.fast'), t('dialog.cancel')],
            defaultId: 0,
            cancelId: 2,
        },
        choices: ['full', 'fast', null],
    };
}

/** The mode of the button pressed; anything out of range is a Cancel. */
export function consentChoice(prompt: FailureConsentPrompt, response: number): FailureTrainingMode | null {
    return Number.isInteger(response) ? prompt.choices[response] ?? null : null;
}
