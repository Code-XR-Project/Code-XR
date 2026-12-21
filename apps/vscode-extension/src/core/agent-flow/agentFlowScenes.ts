import * as path from 'path';
import type { AgentFlowDataset } from './agentFlowModels';
import type { AgentFlowService } from './agentFlowService';

/**
 * The open XR scenes that can show Agent Flow, for a host that drives them
 * from outside (the IDE's "Watch in XR", the Agent Kit's `/code-xr`). Every
 * scene server registers its AgentFlowService here; hosts import these
 * through agentFlowService.ts.
 */

/** A scene server's Agent Flow, as a host (the IDE) can drive it. */
export interface AgentFlowController {
    readonly service: AgentFlowService;
    /** Switches the scene's room to the Agent Flow analysis. */
    activate(): void;
}

const controllers = new Set<AgentFlowController>();

/** Called by the analysis feature host of each XR server; returns the unregister function. */
export function registerAgentFlowController(controller: AgentFlowController): () => void {
    controllers.add(controller);
    controllerListeners.forEach((listener) => listener());
    return () => { controllers.delete(controller); };
}

const controllerListeners = new Set<() => void>();

/** The datasets of the sessions open in the scenes of this process, one per session (the experiment export, #1129). */
export function openAgentFlowDatasets(): AgentFlowDataset[] {
    const seen = new Set<string>();
    const out: AgentFlowDataset[] = [];
    for (const controller of controllers) {
        const dataset = controller.service.getDataset();
        if (dataset && !seen.has(dataset.session.id)) {
            seen.add(dataset.session.id);
            out.push(dataset);
        }
    }
    return out;
}

/** True when an XR scene of `root` can show Agent Flow right now. */
export function hasAgentFlowScene(root: string): boolean {
    return [...controllers].some((controller) => rootsMatch(controller.service.root, root));
}

/** Resolves when an XR scene of `root` is up (true), or after `timeoutMs` (false). */
export function waitForAgentFlowScene(root: string, timeoutMs: number): Promise<boolean> {
    if (hasAgentFlowScene(root)) { return Promise.resolve(true); }
    return new Promise((resolve) => {
        const done = (value: boolean) => {
            clearTimeout(timer);
            controllerListeners.delete(check);
            resolve(value);
        };
        const check = () => { if (hasAgentFlowScene(root)) { done(true); } };
        const timer = setTimeout(() => done(false), timeoutMs);
        timer.unref?.();
        controllerListeners.add(check);
    });
}

function rootsMatch(a: string, b: string): boolean {
    const norm = (value: string) => {
        const resolved = path.resolve(value).replace(/[\\/]+$/, '');
        return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
    };
    return norm(a) === norm(b);
}

/**
 * #1148: plays the last `turns` turns of a session again in the scenes of
 * `root` (`/code-xr replay`), opening it first where another one is on show.
 * Returns how many scenes it reached.
 */
export function replayAgentFlowInScenes(root: string, sourceId: string, turns: number): number {
    let reached = 0;
    for (const { service, activate } of controllers) {
        if (!rootsMatch(service.root, root)) { continue; }
        try {
            if (service.getEntity().sourceId !== sourceId) { service.open(sourceId); }
            activate();
            service.requestReplay(turns);
            reached += 1;
        } catch {
            // That scene could not open it (source gone): the others still try.
        }
    }
    return reached;
}

/**
 * Opens a source in every open XR scene of `root` and switches those scenes
 * to Agent Flow ("Watch in XR" from a chat). Returns how many scenes it reached.
 */
export function openAgentFlowInScenes(root: string, sourceId: string): number {
    let reached = 0;
    for (const controller of controllers) {
        if (!rootsMatch(controller.service.root, root)) { continue; }
        try {
            controller.service.open(sourceId);
            controller.activate();
            reached += 1;
        } catch {
            // That scene could not open it (source gone): the others still try.
        }
    }
    return reached;
}
