import * as fs from 'fs';
import * as path from 'path';
import { isSameOrInside } from '../../common/containment';
import { getScenePreferences } from '../../charts/scenePreferences';
import { replaceFile } from '../../common/replaceFile';
import { KeyedSerialQueue } from '../../common/serialTasks';
import { SCENE_SELECTION_FILE, selectionDetails, type SceneSelection } from '../../agent-context/agentDataReports';
import type { OpenInEditorSender } from './editorNavigation';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('SCENE_SELECTION');

/**
 * #1215: the scene tells the server what the person clicked (a building, a
 * function's floor, a record), and the server keeps the last one in the
 * analysis folder, where get_scene_selection reads it for the person's AI
 * chat. Shared by every host: the scene sends `scene-selection` over the room.
 *
 * Only a peer on this machine counts, never a guest through a tunnel or the
 * LAN: the chat is the person's own. The path must name an existing file
 * or folder inside the analysed folder, and nothing is kept while the person has
 * turned `agentData.sceneSelection` off (the file is removed then).
 */
export const SCENE_SELECTION_MESSAGE = 'scene-selection';

/** Whether the host's settings let the scene's selection reach the AI chat (on when the host set nothing). */
export function sceneSelectionAllowed(preferences: object = getScenePreferences()): boolean {
    const agentData = (preferences as { agentData?: { sceneSelection?: unknown } }).agentData;
    return agentData?.sceneSelection !== false;
}

/** The existing file or folder `requested` names inside `analysedFolder`, also after following links; null else. */
function placeInside(analysedFolder: string, requested: string): { relative: string; folder: boolean } | null {
    const candidate = path.isAbsolute(requested)
        ? path.resolve(requested)
        : path.resolve(analysedFolder, ...requested.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.'));
    if (!isSameOrInside(analysedFolder, candidate)) {
        return null;
    }
    try {
        const real = fs.realpathSync(candidate);
        const realRoot = fs.realpathSync(analysedFolder);
        const stat = fs.statSync(real);
        if (!isSameOrInside(realRoot, real) || (!stat.isFile() && !stat.isDirectory())) {
            return null;
        }
        return { relative: path.relative(realRoot, real).split(path.sep).join('/'), folder: stat.isDirectory() };
    } catch {
        return null;
    }
}

/**
 * The selection to keep, or null. `payload.path` is relative to the
 * analysed folder or absolute; it must be an existing file or folder inside
 * it. The stored path is relative, with forward slashes.
 */
export function selectionToKeep(analysedFolder: string, payload: unknown, now: number): SceneSelection | null {
    const raw = typeof payload === 'object' && payload !== null ? payload as Record<string, unknown> : {};
    const requested = raw['path'];
    if (typeof requested !== 'string' || !requested || requested.length > 4096 || requested.includes('\0')) {
        return null;
    }
    const place = placeInside(analysedFolder, requested);
    if (!place) {
        return null;
    }
    const { view, ...detail } = selectionDetails(raw);
    return place.folder
        ? { path: place.relative || '.', kind: 'folder', view, at: now }
        : { path: place.relative, view, at: now, ...detail };
}

/** Two clicks at once: the last one is the one that stays, whole. */
const writes = new KeyedSerialQueue<string>();

/** Answers a `scene-selection` room message: keeps it in `analysisDir`, or does nothing. Never replies. */
export async function handleSceneSelectionMessage(
    sender: Pick<OpenInEditorSender, 'local'>,
    payload: unknown,
    analysedFolder: string | null,
    analysisDir: string | null,
    now = Date.now(),
): Promise<boolean> {
    if (!sender.local || !analysedFolder || !analysisDir) {
        return true;
    }
    const file = path.join(analysisDir, SCENE_SELECTION_FILE);
    if (!sceneSelectionAllowed()) {
        await writes.run(file, () => fs.promises.rm(file, { force: true })).catch(() => undefined);
        return true;
    }
    const selection = selectionToKeep(analysedFolder, payload, now);
    if (!selection) {
        return true;
    }
    await writes.run(file, () => replaceFile(file, `${JSON.stringify(selection)}\n`)).catch((error: unknown) => {
        logger.warn('Could not keep the scene selection:', error);
    });
    return true;
}
