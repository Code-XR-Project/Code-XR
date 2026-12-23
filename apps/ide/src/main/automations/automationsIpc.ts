import os from 'node:os';
import path from 'node:path';
import { app, type IpcMainInvokeEvent, type WebContents } from '../host/desktop.ts';
import { AUTOMATION_IPC_CHANNELS, AUTOMATION_IPC_EVENTS } from '../../shared/automations.ts';
import type { AgentSessionsRuntime } from '../agentSessions/agentSessionsRuntime.ts';
import { runGit } from '../git/gitRunner.ts';
import { channelLog } from '../log.ts';
import type { PythonEnvironmentService } from '../python/pythonEnvironment.ts';
import { addTrustChangeListener, isWorkspaceTrusted } from '../trust/workspaceTrust.ts';
import { addFolderChangeListener, currentWorkspaceInfo } from '../workspace/workspaceWindows.ts';
import { AutomationService, type AutomationWindow } from './automationService.ts';

type Handle = (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => void;

const log = channelLog('ide');

/**
 * #950 (M10): the main-process side of `window.codexr.automations`,
 * registered through ipc.ts's `handle` (trusted frames only). The calling
 * window decides the project; everything the page sends is validated by the
 * shared core's `parseAutomation`. Each window with a folder joins its
 * project's engine as soon as the folder opens, so automations run without
 * the view being open.
 */
export function registerAutomationHandlers(handle: Handle, agentSessions: AgentSessionsRuntime, python: () => Pick<PythonEnvironmentService, 'functionMetrics' | 'dependencyGraph'>, isSmoke: boolean): AutomationService {
    const storageDir = isSmoke ? path.join(os.tmpdir(), `codexr-ide-smoke-automations-${process.pid}`) : path.join(app.getPath('userData'), 'automations');
    const service = new AutomationService({
        storageDir,
        git: runGit,
        measure: {
            measureFiles: (target, files, signal) => python().functionMetrics(target, 'directory', target, signal, files),
            dependencyGraph: (root, signal) => python().dependencyGraph(root, signal),
        },
        runsAllowed: !isSmoke,
        log: (line) => log.info(line),
    });
    const windows = new Map<number, AutomationWindow>();
    const windowOf = (contents: WebContents): AutomationWindow => {
        let window = windows.get(contents.id);
        if (!window) {
            const { service: chats, portOf } = agentSessions;
            const port = () => portOf(contents);
            const created: AutomationWindow = {
                id: contents.id,
                root: () => (contents.isDestroyed() ? null : currentWorkspaceInfo(contents)?.root ?? null),
                trusted: () => !contents.isDestroyed() && isWorkspaceTrusted(contents),
                isDestroyed: () => contents.isDestroyed(),
                send: (snapshot) => {
                    if (!contents.isDestroyed()) {
                        contents.send(AUTOMATION_IPC_EVENTS.automationsChanged, snapshot);
                    }
                },
                chats: {
                    create: (agentRef) => chats.create(port(), agentRef),
                    rename: (sessionId, title) => chats.rename(port(), sessionId, title),
                    prompt: (sessionId, text) => chats.prompt(port(), sessionId, text, []),
                    get: (sessionId) => chats.get(port(), sessionId),
                },
            };
            window = created;
            windows.set(contents.id, created);
            contents.once('destroyed', () => {
                windows.delete(created.id);
                service.windowClosed(created);
            });
        }
        return window;
    };
    addFolderChangeListener((contents) => {
        if (!contents.isDestroyed()) {
            service.windowFolderChanged(windowOf(contents));
        }
    });
    addTrustChangeListener((contents) => {
        if (!contents.isDestroyed()) {
            service.trustChanged(windowOf(contents));
        }
    });
    const C = AUTOMATION_IPC_CHANNELS;
    handle(C.automationsList, (event) => {
        const window = windowOf(event.sender);
        if (window.root()) {
            service.windowFolderChanged(window);
        }
        return service.snapshot(window);
    });
    handle(C.automationsSave, (event, id, input) => service.save(windowOf(event.sender), id ?? null, input));
    handle(C.automationsRemove, (event, id) => service.remove(windowOf(event.sender), id));
    handle(C.automationsSetPaused, (event, id, paused) => service.setPaused(windowOf(event.sender), id, paused));
    handle(C.automationsRunNow, (event, id) => service.runNow(windowOf(event.sender), id));
    return service;
}
