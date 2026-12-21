/** Experiment mode: declarations of controller.js (see the module comment there). */

import type { ExportBundle } from './export';
import type { EnvKind, SessionPhase, SessionState } from './session';
import type { ExperimentViewMessage, ExperimentViewModel } from './viewModel';

/** What the recording indicator and the feature gates read. */
export interface ExperimentStatus {
    readonly recording: boolean;
    readonly paused: boolean;
    readonly participantId: string | null;
    readonly phase: SessionPhase | null;
    /** False while a block's condition turns the Code-XR views off. */
    readonly sceneAllowed: boolean;
    readonly agentAllowed: boolean;
    readonly conditionId: string | null;
}

export interface ExperimentStorage {
    list(): Promise<SessionState[]>;
    save(state: SessionState): Promise<void>;
    remove(id: string): Promise<void>;
}

export interface ExperimentControllerOptions {
    /** "ide" or "vscode", written into each session. */
    readonly host: string;
    readonly hostVersion?: string;
    /** Language of the researcher's setup screen. */
    readonly language: 'en' | 'es';
    readonly storage: ExperimentStorage;
    /** Remembers the last protocol between runs (its JSON). */
    readonly protocolStore?: { load(): Promise<string | null>; save(json: string): Promise<void> };
    readonly pickers: {
        openProtocol(): Promise<{ readonly text: string; readonly source: string } | null>;
        saveProtocol(json: string, suggestedName: string): Promise<void>;
        /** Writes the files (e.g. into a folder the researcher picks); returns where, or null if cancelled. */
        saveExport(bundle: ExportBundle & Readonly<Record<string, string>>): Promise<string | null>;
    };
    /**
     * Extra files for the export (#1129): the host returns, by flat file name,
     * the Agent Flow process metrics of the sessions open in its scenes
     * (core `agentFlowExperimentFiles`). Names are checked; a throw attaches nothing.
     */
    readonly exportAttachments?: () => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>;
    onModel(model: ExperimentViewModel): void;
    onStatus(status: ExperimentStatus): void;
    onNotice?(kind: 'exported', detail: string): void;
    onError?(error: unknown): void;
    readonly now?: () => number;
    readonly random?: () => number;
}

export interface ExperimentController {
    init(): Promise<void>;
    handle(message: ExperimentViewMessage): Promise<void>;
    record(kind: EnvKind, data?: Readonly<Record<string, unknown>>): Promise<void>;
    model(): ExperimentViewModel;
    status(): ExperimentStatus;
    sessions(): SessionState[];
    flush(): Promise<void>;
}

export declare function createExperimentController(options: ExperimentControllerOptions): ExperimentController;
