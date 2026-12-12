import type { EnvKind } from '../../../../../packages/experiment-mode/src/session.js';
import type { ExtensionCommandRegistration } from '../../platform/commands/commandRegistry';

/**
 * #1028: the experiment's condition gate, without the VS Code API so the
 * analysis commands can ask it and the tests can drive it. Experiment mode
 * installs the gate when it starts; until then every feature is allowed and
 * nothing is recorded.
 */
export interface ExperimentGate {
    sceneAllowed(): boolean;
    record(kind: EnvKind, data?: Readonly<Record<string, unknown>>): void;
    /** Tells the participant why a command did nothing. */
    refuse(message: 'scene'): void;
}

let gate: ExperimentGate | null = null;

export function setExperimentGate(next: ExperimentGate | null): void {
    gate = next;
}

export function experimentAllowsScene(): boolean {
    return gate ? gate.sceneAllowed() : true;
}

export function recordExperimentEvent(kind: EnvKind, data?: Readonly<Record<string, unknown>>): void {
    gate?.record(kind, data);
}

/**
 * Wraps commands that open a Code-XR view. Each run is recorded as
 * `scene.opened` (the session turns it into a condition violation when the
 * block's condition has no scene); in such a block the command is refused.
 */
export function gateSceneCommands(registrations: readonly ExtensionCommandRegistration[]): ExtensionCommandRegistration[] {
    return registrations.map((registration) => ({
        ...registration,
        handler: async (...args: unknown[]) => {
            const analysis = registration.id.replace(/^codeXR\./, '');
            recordExperimentEvent('scene.opened', { analysis });
            if (!experimentAllowsScene()) {
                gate?.refuse('scene');
                return;
            }
            await registration.handler(...args);
        },
    }));
}
