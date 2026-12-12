/**
 * #1027: experiment mode, the IPC contract. The study logic is the shared
 * package's (`@codexr/experiment-mode`): the main process runs its
 * controller (one for the app: sessions are the researcher's, not a
 * folder's), stores sessions in the IDE's own user data, opens the file
 * pickers, and reports the IDE's own events (agent prompts and turns,
 * analyses opened, Enter XR). The renderer shows the shared screens, sends
 * their messages here, and reports what only it sees: files activated in
 * the editor and the scene panel shown or hidden. Every window hears the
 * model and the status (the recording indicator and the feature gate).
 */

import type { ExperimentStatus } from '@codexr/experiment-mode/controller.js';
import type { ExperimentViewMessage, ExperimentViewModel } from '@codexr/experiment-mode/viewModel.js';

export type { ExperimentStatus, ExperimentViewMessage, ExperimentViewModel };

/** The events the renderer may report (the rest come from the main process). */
export const RENDERER_EXPERIMENT_EVENTS = ['file.opened', 'scene.shown', 'scene.hidden'] as const;
export type RendererExperimentEvent = (typeof RENDERER_EXPERIMENT_EVENTS)[number];

export interface ExperimentSnapshot {
    readonly model: ExperimentViewModel;
    readonly status: ExperimentStatus;
}

export interface ExperimentApi {
    snapshot(): Promise<ExperimentSnapshot>;
    send(message: ExperimentViewMessage): Promise<void>;
    record(kind: RendererExperimentEvent, data?: { readonly path?: string }): Promise<void>;
    onModel(listener: (model: ExperimentViewModel) => void): () => void;
    onStatus(listener: (status: ExperimentStatus) => void): () => void;
}

export const EXPERIMENT_IPC_CHANNELS = {
    experimentSnapshot: 'codexr:experiment:snapshot',
    experimentSend: 'codexr:experiment:send',
    experimentRecord: 'codexr:experiment:record',
} as const;

export const EXPERIMENT_IPC_EVENTS = {
    experimentModel: 'codexr:experiment:model',
    experimentStatus: 'codexr:experiment:status',
} as const;
