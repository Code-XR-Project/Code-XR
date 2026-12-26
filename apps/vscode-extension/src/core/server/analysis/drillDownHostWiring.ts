/**
 * Drill-down on an analysis server (#335): one DrillDownService per XR
 * session, analysing with the session's own Python runner and drawing with
 * the user's configured chart defaults. No session, server or watcher is
 * created for a drilled target; its dataset is a file under the static root,
 * refreshed when the session's own watcher sees a change (even while drilled).
 *
 * Kept out of AnalysisFeatureHost so the host only holds one slot for it.
 */
import * as fs from 'fs';
import * as path from 'path';
import { DrillDownService } from '../../drilldown/drillDownService';
import type { DrillChartResolver } from '../../drilldown/drillDownService';
import type { DrillAnalyzer, DrillSessionSeed } from '../../drilldown/drillDownDatasetBuilder';
import type { DrillDownEntity, DrillTargetKind } from '../../drilldown/drillDownModels';
import { analysisUpdateEvents } from '../../analysis/refresh/analysisUpdateEvents';
import { analysisRefreshCoordinator } from '../../analysis/refresh/analysisRefreshCoordinator';
import { ExecutePython } from '../../analysis/python/executePython';
import { getFileStatSnapshot, scanDirectoryScope, PAUSED_RETRY_MS } from '../../analysis/watchers/directorySnapshot';
import { isMetricAnalysisFile, shouldIgnoreDirectoryName } from '../../analysis/watchers/analysisFilePolicy';
import { renormalizeHeat, type AnalysisFileEntry } from '../../analysis/watchers/directoryReanalysisData';
import { watchFolder } from '../../analysis/watchers/folderWatch';
import { ConfigurationConverter } from '../../analysis/watchers/configurationConverter';
import { toAbsolute } from '../../drilldown/drillDownPaths';
import { SHA256Generator } from '../../analysis/utils/sha256Generator';
import { UnifiedSessionRegistry } from '../../analysis/session/sessionRegistry';
import { runWithLaunchSignal } from '../../analysis/launch/launchControl';
import { AnalysisConfigurationStorage } from '../../analysis/configuration/analysisConfigurationStorage';
import { XRFieldSchemaService } from '../../analysis/python/xrFieldSchemaService';
import { buildMappingUiSchema } from '../../charts/processing/mappingUiSchema';
import type { UnifiedAnalysisSession } from '../../analysis/session/analysisSession';
import { getHost } from '../../host/hostRegistry';
import type { CoreContext } from '../../host/hostPaths';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('DRILL_DOWN');

/** Debounce between a save and the refresh of a drilled view. */
const SOURCE_CHANGE_DEBOUNCE_MS = 300;

export interface DrillDownSlot {
    readonly service: DrillDownService | null;
    readonly reason: string;
}

export const DRILL_DOWN_NOT_ATTACHED: DrillDownSlot = Object.freeze({
    service: null,
    reason: 'Drill-down is not available for this server.',
});

export interface DrillDownWiringInput {
    /** False when the server's capabilities leave drill-down out. */
    readonly enabled: boolean;
    readonly session: Pick<UnifiedAnalysisSession, 'targetType' | 'targetPath' | 'isDeep' | 'savedFilesPath' | 'filesToHash'> | null | undefined;
    readonly sessionId: string;
    readonly staticRoot: string;
    readonly context: CoreContext;
    readonly publish: (entity: DrillDownEntity) => void;
    readonly activate: (mode: 'drill-down' | 'single') => void | Promise<void>;
    readonly disposables: Array<() => void>;
    /** Tests replace the Python run, the settings lookup and the session seed. */
    readonly analyzer?: DrillAnalyzer;
    readonly readSessionSeed?: () => DrillSessionSeed | null;
    readonly resolveChart?: DrillChartResolver;
    readonly workspaceFolders?: readonly string[];
    /** Tests replace the watcher of the drilled target. */
    readonly watchTarget?: typeof watchDrillTarget;
}

/**
 * The managed Python runner, cancellable through the signal: per-file
 * summaries for folders (the incremental re-analysis' coordinator), the XR
 * file analysis for one file, and the scan of the watcher to list a
 * folder.
 */
export function createPythonDrillAnalyzer(context: CoreContext): DrillAnalyzer {
    return {
        listFolderFiles: async (folder, deep) => (await scanDirectoryScope(folder, deep)).files.map((file) => file.filePath),
        measures: isMetricAnalysisFile,
        analyzeFiles: async (files, signal) => {
            if (!files.length) {
                return [];
            }
            const rows = await runWithLaunchSignal(signal, () => new ExecutePython(context).executeFileReanalysis([...files]));
            return Array.isArray(rows) ? rows : [];
        },
        scaleHeat: (rows) => renormalizeHeat(rows as AnalysisFileEntry[]),
        analyzeFunctions: async (absolutePath, signal) => {
            // ExecutePython only reads these four fields; this is not a registered session.
            const pseudoSession = {
                analysisMode: 'XR',
                targetType: 'file',
                targetPath: absolutePath,
                isDeep: false,
            } as unknown as UnifiedAnalysisSession;
            const rows = await runWithLaunchSignal(signal, () =>
                new ExecutePython(context).executeAnalysis(pseudoSession, { silent: true }));
            if (!Array.isArray(rows)) {
                throw new Error('The analysis returned no rows.');
            }
            return rows;
        },
        io: {
            stat: (absolutePath) => getFileStatSnapshot(absolutePath),
            hash: (absolutePath) => SHA256Generator.generateFileHash(absolutePath),
        },
    };
}

/**
 * The chart and mapping configured for file or folder analyses (Analysis
 * settings), plus the controller schema of that kind: the charts and fields
 * the corner controller offers when the table is drilled into the other kind.
 */
export function createConfiguredChartResolver(context: CoreContext): DrillChartResolver {
    return async (kind: DrillTargetKind) => {
        const storage = AnalysisConfigurationStorage.getInstance(context);
        const chartId = String((kind === 'file' ? await storage.getChartTypeFile() : await storage.getDirectoryChartType()) || 'boats');
        const mapping = { ...((kind === 'file' ? await storage.getDimensionMappingFile() : await storage.getDimensionMappingDirectory()) as Record<string, string>) };
        let controllerSchema = null;
        try {
            const schemaService = XRFieldSchemaService.getInstance(context);
            const fieldTypeMap = await schemaService.getFieldTypeMap(kind);
            const fieldKindMap = await schemaService.getFieldKindMap(kind);
            controllerSchema = fieldTypeMap ? buildMappingUiSchema(chartId, mapping, kind === 'directory', fieldTypeMap, fieldKindMap) : null;
        } catch (error) {
            logger.warn(`[CodeXR][DrillDown] No controller schema for ${kind}:`, error);
        }
        return { chartId, mapping, controllerSchema };
    };
}

function workspaceFoldersOf(input: DrillDownWiringInput): readonly string[] {
    if (input.workspaceFolders) {
        return input.workspaceFolders;
    }
    try {
        return getHost().workspaceFolders();
    } catch {
        return [];
    }
}

/** Whether saves re-analyse (Analysis settings > auto-analysis) and after how long. */
async function autoRefreshDelay(context: CoreContext): Promise<number | null> {
    try {
        const storage = AnalysisConfigurationStorage.getInstance(context);
        if (!await storage.getAutoAnalysisEnabled()) {
            return null;
        }
        const config = await storage.loadConfiguration();
        return Math.max(SOURCE_CHANGE_DEBOUNCE_MS, ConfigurationConverter.convertToMilliseconds(config.autoAnalysisDelay));
    } catch {
        return SOURCE_CHANGE_DEBOUNCE_MS;
    }
}

/**
 * Watches the drilled target itself: the file (through its folder, so an
 * editor's save-by-rename is seen too) or the folder and everything under it.
 * The session's own watcher covers only the analysed folder, and only drives
 * this view through the classic refresh; this one follows the table wherever
 * it is. `ignored` are folders whose writes are ours (datasets, data.json).
 */
export function watchDrillTarget(
    absolutePath: string,
    kind: DrillTargetKind,
    onChange: () => void,
    ignored: readonly string[] = [],
): () => void {
    const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
    const key = (value: string): string => (caseInsensitive ? path.resolve(value).toLowerCase() : path.resolve(value));
    const ignoredKeys = ignored.filter(Boolean).map((folder) => key(folder) + path.sep);
    const folder = kind === 'file' ? path.dirname(absolutePath) : absolutePath;
    const fileName = kind === 'file' ? key(path.basename(absolutePath)) : '';
    const relevant = (name: string | null): boolean => {
        if (!name) {
            return true; // which one is not known: the system lost count, or told only the folder
        }
        const full = key(path.join(folder, name));
        if (ignoredKeys.some((prefix) => full.startsWith(prefix))) {
            return false;
        }
        if (kind === 'file') {
            return key(path.basename(name)) === fileName && path.dirname(full) === key(folder);
        }
        return !name.split(/[\\/]/).some((segment) => segment && shouldIgnoreDirectoryName(segment));
    };
    return watchFolder(folder, kind === 'directory', (name) => {
        if (relevant(name)) {
            onChange();
        }
    });
}

/** One pending refresh of the drilled view at a time: the latest request wins. */
function debouncedRefresh(service: DrillDownService): { schedule: (delayMs: number, reason: string) => void; cancel: () => void } {
    let timer: NodeJS.Timeout | null = null;
    const cancel = (): void => {
        if (timer) {
            clearTimeout(timer);
        }
        timer = null;
    };
    const schedule = (delayMs: number, reason: string): void => {
        cancel();
        timer = setTimeout(() => {
            timer = null;
            logger.info(`[CodeXR][DrillDown] Refreshing ${service.current.relativePath || '(root)'} (${reason}).`);
            service.handleSourcesChanged().catch((error) => logger.warn('[CodeXR][DrillDown] Live refresh failed:', error));
        }, delayMs);
    };
    return { schedule, cancel };
}

/**
 * Keeps one watcher on whatever the table shows: re-aimed on each published
 * entity, none at home. A change schedules a refresh after the auto-analysis
 * delay, unless auto-analysis is off.
 */
function followDrillTarget(
    service: DrillDownService,
    input: DrillDownWiringInput,
    ignored: () => readonly string[],
    scheduleRefresh: (delayMs: number, reason: string) => void,
): { follow: (entity: DrillDownEntity) => void; stop: () => void } {
    const watchTarget = input.watchTarget ?? watchDrillTarget;
    let watchedKey = '';
    let stopWatching: () => void = () => undefined;
    const stop = (): void => {
        stopWatching();
        stopWatching = () => undefined;
        watchedKey = '';
    };
    const follow = (entity: DrillDownEntity): void => {
        const target = service.current;
        const absolute = toAbsolute(service.root, target.relativePath);
        const nextKey = entity.atHome ? '' : `${target.kind}|${absolute}`;
        if (nextKey === watchedKey) {
            return;
        }
        stop();
        watchedKey = nextKey;
        if (!nextKey) {
            return;
        }
        let paused: NodeJS.Timeout | undefined;
        const changed = (): void => {
            clearTimeout(paused);
            void autoRefreshDelay(input.context).then((delay) => {
                if (watchedKey !== nextKey) {
                    return;
                }
                if (delay !== null) {
                    scheduleRefresh(delay, 'the drilled target changed on disk');
                    return;
                }
                // Auto-analysis is off: what changed meanwhile shows when it is on again, as in the analysis.
                clearTimeout(paused);
                paused = setTimeout(changed, PAUSED_RETRY_MS);
                paused.unref();
            });
        };
        stopWatching = watchTarget(absolute, target.kind, changed, ignored());
    };
    return { follow, stop };
}

export function wireDrillDown(input: DrillDownWiringInput): DrillDownSlot {
    if (!input.enabled || !input.session) {
        return DRILL_DOWN_NOT_ATTACHED;
    }
    const session = input.session;
    const sessionDataPath = path.join(session.savedFilesPath || input.staticRoot, 'data.json');
    // The table's own rows and the hashes the watcher keeps current: files of
    // the project analysis are never sent to Python again.
    const readSessionSeed = input.readSessionSeed ?? ((): DrillSessionSeed | null => {
        try {
            const rows = JSON.parse(fs.readFileSync(sessionDataPath, 'utf8'));
            const live = UnifiedSessionRegistry.getInstance(input.context).getSession(input.sessionId);
            return {
                rows: Array.isArray(rows) ? rows : [],
                hashes: live?.filesToHash ?? session.filesToHash ?? [],
                outdated: analysisRefreshCoordinator.getUnappliedFiles(input.sessionId, 'single'),
            };
        } catch {
            return null;
        }
    });
    let followTarget: (entity: DrillDownEntity) => void = () => undefined;
    const service = new DrillDownService({
        targetPath: session.targetPath,
        targetType: session.targetType,
        isDeep: session.isDeep === true,
        staticRoot: input.staticRoot,
        workspaceFolders: workspaceFoldersOf(input),
        analyzer: input.analyzer ?? createPythonDrillAnalyzer(input.context),
        readSessionSeed,
        resolveChart: input.resolveChart ?? createConfiguredChartResolver(input.context),
        publish: (entity) => {
            analysisRefreshCoordinator.setSnapshotAvailable(input.sessionId, 'drill-down', typeof entity.datasetUrl === 'string');
            input.publish(entity);
            followTarget(entity);
        },
        activate: input.activate,
    });
    const refresh = debouncedRefresh(service);
    const scheduleRefresh = refresh.schedule;
    const targetWatch = followDrillTarget(service, input, () => [input.staticRoot, session.savedFilesPath ?? ''], scheduleRefresh);
    followTarget = targetWatch.follow;
    // The session's watcher publishes each change to the refresh coordinator,
    // which runs only the ACTIVE mode's handler. While the table is drilled
    // that mode is 'drill-down', so without a handler of our own a save would
    // wait until the room went home: run the classic refresh in the
    // background instead (data.json, hashes, the seed). It emits the update
    // event below, which refreshes the drilled view; the classic chart, parked
    // meanwhile, picks the new data up from its mode revision when shown again.
    const unregisterRefresh = analysisRefreshCoordinator.registerHandler(input.sessionId, 'drill-down', async () => {
        await analysisRefreshCoordinator.refreshMode(input.sessionId, 'single');
    });
    const unsubscribe = analysisUpdateEvents.on((event) => {
        if (event.sessionId === input.sessionId) {
            scheduleRefresh(SOURCE_CHANGE_DEBOUNCE_MS, 'the analysis was updated');
        }
    });
    // Only a real move from the drilled view to the classic one (the Analyses
    // menu) makes home current. The coordinator emits its state on every
    // change, snapshot availability included, so a bare `mode === 'single'`
    // would also fire while a jump is publishing, before the table switched.
    let lastMode: string | null = null;
    const unsubscribeView = analysisRefreshCoordinator.onStateChanged(input.sessionId, (view) => {
        const previous = lastMode;
        lastMode = view.mode;
        if (view.mode === 'single' && previous === 'drill-down') {
            service.noteHomeShown();
        }
    });
    input.disposables.push(unregisterRefresh, unsubscribe, unsubscribeView, () => {
        targetWatch.stop();
        refresh.cancel();
    });
    return { service, reason: '' };
}

/** The `drillDown` entry of the server's availability snapshot. */
export function drillDownAvailability(slot: DrillDownSlot): { enabled: boolean; reason: string | null } {
    return slot.service ? { enabled: true, reason: null } : { enabled: false, reason: slot.reason };
}

export function releaseDrillDown(slot: DrillDownSlot): DrillDownSlot {
    slot.service?.dispose();
    return DRILL_DOWN_NOT_ATTACHED;
}
