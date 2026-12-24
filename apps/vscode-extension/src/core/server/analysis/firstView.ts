import { activateSceneMode, sceneModesOf, type SceneModeResult, type SceneModes } from './sceneModeControl';
import { followNewestAgent, type FollowedAgent } from './followNewestAgent';
import { getActiveServerRegistry } from '../registry/activeServerRegistry';
import { UnifiedSessionRegistry } from '../../analysis/session/sessionRegistry';
import { ANALYSIS_TYPES } from '../../analysis/launch/analysisTypes';
import { isFeaturePaused } from '../../analysis/launch/pausedFeatures';

/**
 * What a launched analysis shows first (#1217). Host-neutral: the host hands
 * the person's choice to `setFirstView`, and its launch notifier calls
 * `showFirstView` once the server is up and before its page opens. The view is the server's state, published to the
 * scene's room, so a page opened later lands in it too.
 */

/** The scene's own start: what an analysis opened before this setting existed. */
export const SCENE_DEFAULT_VIEW = 'default';

/** Never the first thing to see: reached from a building, or a paused analysis. */
const NOT_A_FIRST_VIEW: ReadonlySet<string> = new Set(['drill-down', 'forecast', 'futures']);

/** The analyses a launch can open on, in the order of the scene's Analyses menu. */
export const FIRST_VIEWS: ReadonlyArray<{ readonly id: string; readonly label: string }> = ANALYSIS_TYPES
    .filter((type) => !NOT_A_FIRST_VIEW.has(type.id) && !isFeaturePaused(type.id))
    .map(({ id, label }) => ({ id, label }));

/** A stored value as a view id; anything unknown is the scene's default. */
export function parseFirstView(value: unknown): string {
    return FIRST_VIEWS.some((view) => view.id === value) ? value as string : SCENE_DEFAULT_VIEW;
}

export function firstViewLabel(view: string): string {
    return FIRST_VIEWS.find((candidate) => candidate.id === view)?.label ?? 'Scene\'s default';
}

/** The scene, as the rule needs it; the default is the running server's. */
export interface FirstViewPort {
    modes(serverId: string): Promise<SceneModes | null>;
    activate(serverId: string, mode: string): Promise<SceneModeResult>;
    followAgent(root: string): Promise<FollowedAgent>;
}

const RUNNING_SCENE: FirstViewPort = {
    modes: sceneModesOf,
    activate: activateSceneMode,
    followAgent: (root) => followNewestAgent(root),
};

/**
 * Puts the scene of `serverId` in `view`. Answers what the person should be
 * told (why the view is not there, or that the agent session is a past one),
 * or null. A page that never offers that analysis (a 2D panel asked for Agent
 * Flow, an example) keeps its own start and says nothing: nothing failed.
 */
export async function applyFirstView(serverId: string, view: string, root: string | null, port: FirstViewPort = RUNNING_SCENE): Promise<string | null> {
    if (view === SCENE_DEFAULT_VIEW) {
        return null;
    }
    const option = (await port.modes(serverId))?.modes.find((candidate) => candidate.id === view);
    if (!option) {
        return null;
    }
    const notShown = (reason: string | null): string => `${option.label} is not shown first: ${reason ?? 'it is not available here.'}`;
    if (!option.enabled) {
        return notShown(option.reason);
    }
    if (view === 'agent-flow') {
        return root ? (await port.followAgent(root)).note : notShown(null);
    }
    const result = await port.activate(serverId, view);
    return result.ok ? null : notShown(result.message);
}

let chosen: string = SCENE_DEFAULT_VIEW;
/** Folders whose next analysis opens on a view asked for by a command (#1218), over the setting. */
const asked = new Map<string, string>();

/** The person's choice, for every analysis launched from now on. */
export function setFirstView(value: unknown): void {
    chosen = parseFirstView(value);
}

export function getFirstView(): string {
    return chosen;
}

/** Runs `launch`, an analysis of `root` that opens on `view` whatever the setting says. */
export async function withFirstView<T>(root: string, view: string, launch: () => Promise<T>): Promise<T> {
    asked.set(root, view);
    try {
        return await launch();
    } finally {
        asked.delete(root);
    }
}

/** Puts a server that was just launched in its first view; what to tell the person, or null. */
export async function showFirstView(serverId: string): Promise<string | null> {
    if (chosen === SCENE_DEFAULT_VIEW && asked.size === 0) {
        return null;
    }
    const sessionId = getActiveServerRegistry().getServer(serverId)?.metadata?.sessionId;
    const target = sessionId ? UnifiedSessionRegistry.getInstance(null).getSession(sessionId)?.targetPath ?? null : null;
    if (!target) {
        // An example or a page of the person's own: there is no analysis to choose.
        return null;
    }
    return applyFirstView(serverId, asked.get(target) ?? chosen, target);
}
