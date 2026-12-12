/** Experiment mode: declarations of view.js (see the module comment there). */

import type { ExperimentViewMessage, ExperimentViewModel } from './viewModel';

export interface ExperimentView {
    /** Rebuilds the screen when the model's key changed; otherwise does nothing. */
    update(model: ExperimentViewModel): void;
    dispose(): void;
}

export declare const EXPERIMENT_CSS: string;
export declare function mountExperimentView(root: HTMLElement, host: { post(message: ExperimentViewMessage): void }): ExperimentView;
