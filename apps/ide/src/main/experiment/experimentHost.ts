import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog, type IpcMainInvokeEvent, type WebContents } from '../host/desktop.ts';
import { createExperimentController, type ExperimentController, type ExperimentStatus } from '@codexr/experiment-mode/controller.js';
import { createFileStorage, writeExportBundle } from '@codexr/experiment-mode/fileStorage.js';
import { toViewMessage, type ExperimentViewModel } from '@codexr/experiment-mode/viewModel.js';
import type { EnvKind } from '@codexr/experiment-mode/session.js';
import { agentFlowExperimentFiles } from '@codexr/core/agent-flow/agentFlowReportArchive';
import { EXPERIMENT_IPC_CHANNELS, EXPERIMENT_IPC_EVENTS, RENDERER_EXPERIMENT_EVENTS, type ExperimentSnapshot } from '../../shared/experiment.ts';
import { getLocale } from '../../shared/i18n/i18n.ts';
import { channelLog } from '../log.ts';

type Handle = (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => void;

const log = channelLog('ide');

/** What the rest of the main process needs: report its own events, and ask whether the Code-XR views are allowed now. */
export interface ExperimentHost {
    record(kind: EnvKind, data?: Readonly<Record<string, unknown>>): void;
    sceneAllowed(): boolean;
    status(): ExperimentStatus;
}

function broadcast(channel: string, payload: unknown): void {
    for (const win of BrowserWindow.getAllWindows()) {
        if (!win.webContents.isDestroyed()) {
            win.webContents.send(channel, payload);
        }
    }
}

function ownerOf(contents: WebContents | null): BrowserWindow | null {
    return contents ? BrowserWindow.fromWebContents(contents) : null;
}

/**
 * #1027: experiment mode in the IDE. One controller for the app; sessions
 * in `<userData>/experiments` (a temporary folder in the smoke run). The
 * page's messages are checked by the shared `toViewMessage`; the pickers
 * open on the window that asked.
 */
export function registerExperimentHandlers(handle: Handle, isSmoke: boolean): ExperimentHost {
    const dir = isSmoke ? path.join(os.tmpdir(), `codexr-ide-smoke-experiments-${process.pid}`) : path.join(app.getPath('userData'), 'experiments');
    const protocolFile = path.join(dir, 'last-protocol.json');
    /** The window whose message is being handled: the pickers open on it. */
    let asking: WebContents | null = null;
    const controller: ExperimentController = createExperimentController({
        host: 'ide',
        hostVersion: app.getVersion(),
        language: getLocale() === 'es' ? 'es' : 'en',
        // #1129: the process metrics of the Agent Flow sessions open in the IDE's scenes.
        exportAttachments: () => agentFlowExperimentFiles(),
        storage: createFileStorage({ dir: path.join(dir, 'sessions'), fs, join: path.join }),
        protocolStore: {
            load: () => fs.readFile(protocolFile, 'utf8').catch(() => null),
            save: async (json) => {
                await fs.mkdir(dir, { recursive: true });
                await fs.writeFile(protocolFile, json, 'utf8');
            },
        },
        pickers: {
            async openProtocol() {
                const owner = ownerOf(asking);
                const options = { title: 'Open experiment protocol', properties: ['openFile' as const], filters: [{ name: 'Protocol', extensions: ['json'] }] };
                const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
                const file = result.canceled ? undefined : result.filePaths[0];
                return file ? { text: await fs.readFile(file, 'utf8'), source: file } : null;
            },
            async saveProtocol(json, suggestedName) {
                const owner = ownerOf(asking);
                const options = { title: 'Save experiment protocol', defaultPath: suggestedName, filters: [{ name: 'Protocol', extensions: ['json'] }] };
                const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
                if (!result.canceled && result.filePath) {
                    await fs.writeFile(result.filePath, json, 'utf8');
                }
            },
            async saveExport(bundle) {
                const owner = ownerOf(asking);
                const options = { title: 'Export experiment data into…', properties: ['openDirectory' as const, 'createDirectory' as const] };
                const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
                const parent = result.canceled ? undefined : result.filePaths[0];
                return parent ? writeExportBundle(parent, bundle, { fs, join: path.join }) : null;
            },
        },
        onModel: (model: ExperimentViewModel) => broadcast(EXPERIMENT_IPC_EVENTS.experimentModel, model),
        onStatus: (status) => broadcast(EXPERIMENT_IPC_EVENTS.experimentStatus, status),
        onNotice: (_kind, where) => log.info(`Experiment data exported to ${where}`),
        onError: (error) => log.error(`Experiment mode: ${error instanceof Error ? error.message : String(error)}`),
    });
    const ready = controller.init().catch((error: unknown) => log.error(`Experiment mode could not start: ${String(error)}`));
    const C = EXPERIMENT_IPC_CHANNELS;
    handle(C.experimentSnapshot, async (): Promise<ExperimentSnapshot> => {
        await ready;
        return { model: controller.model(), status: controller.status() };
    });
    handle(C.experimentSend, async (event, raw) => {
        await ready;
        const message = toViewMessage(raw);
        if (!message) {
            throw new Error('Not an experiment message.');
        }
        asking = event.sender;
        try {
            await controller.handle(message);
        } finally {
            asking = null;
        }
    });
    handle(C.experimentRecord, async (_event, kind, data) => {
        await ready;
        if (typeof kind !== 'string' || !(RENDERER_EXPERIMENT_EVENTS as readonly string[]).includes(kind)) {
            throw new Error('Not an experiment event.');
        }
        const filePath = typeof data === 'object' && data !== null && typeof (data as { path?: unknown }).path === 'string' ? (data as { path: string }).path : undefined;
        await controller.record(kind as EnvKind, filePath === undefined ? undefined : { path: filePath });
    });
    return {
        record: (kind, data) => {
            void ready.then(() => controller.record(kind, data)).catch((error: unknown) => log.error(`Experiment event ${kind}: ${String(error)}`));
        },
        sceneAllowed: () => controller.status().sceneAllowed,
        status: () => controller.status(),
    };
}
