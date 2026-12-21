/**
 * #950 (M10): automations as they cross the IPC boundary. The trigger
 * engine, the schedule, the commit rules, the metric thresholds and the
 * prompt templates are the shared core's (`@codexr/core/automations/*`); the
 * main process keeps one engine per window with a folder, stores each
 * project's automations in the IDE's own user data (never in the
 * repository), and sends the prompts through the agent chats (the agent's
 * own ACP session). The renderer lists, edits and starts them.
 */

import type { Automation, AutomationRun } from '@codexr/core/automations/automations';

export type { Automation, AutomationRun, AutomationTarget, AutomationTrigger, MetricKind, RunOutcome } from '@codexr/core/automations/automations';

export interface AutomationItemView {
    readonly automation: Automation;
    /** Epoch ms; null for commit triggers and paused automations. */
    readonly nextRunAt: number | null;
    readonly lastRun: AutomationRun | null;
    readonly running: boolean;
    /** Newest first, at most 20. */
    readonly runs: readonly AutomationRun[];
}

export interface AutomationsSnapshot {
    /** The folder open in the window, or null (no automations without one). */
    readonly root: string | null;
    /** False while the folder is not trusted: nothing runs. */
    readonly trusted: boolean;
    /** Whether the folder is in a Git repository (commit and metric triggers need one). */
    readonly git: boolean;
    readonly items: readonly AutomationItemView[];
}

/** What the page sends to create or edit one (the id is null for a new one). */
export interface AutomationInput {
    readonly name: string;
    readonly trigger: unknown;
    readonly agentRef: string;
    readonly target: unknown;
    readonly prompt: string;
    readonly paused?: boolean;
}

export interface AutomationsApi {
    list(): Promise<AutomationsSnapshot>;
    save(id: string | null, input: AutomationInput): Promise<AutomationsSnapshot>;
    remove(id: string): Promise<AutomationsSnapshot>;
    setPaused(id: string, paused: boolean): Promise<AutomationsSnapshot>;
    runNow(id: string): Promise<AutomationsSnapshot>;
    onDidChange(listener: (snapshot: AutomationsSnapshot) => void): () => void;
}

export const AUTOMATION_IPC_CHANNELS = {
    automationsList: 'codexr:automations:list',
    automationsSave: 'codexr:automations:save',
    automationsRemove: 'codexr:automations:remove',
    automationsSetPaused: 'codexr:automations:set-paused',
    automationsRunNow: 'codexr:automations:run-now',
} as const;

export const AUTOMATION_IPC_EVENTS = {
    automationsChanged: 'codexr:automations:changed',
} as const;

/** The editor tab of the Automations view. */
export const AUTOMATIONS_TAB_ID = 'automations:project';
