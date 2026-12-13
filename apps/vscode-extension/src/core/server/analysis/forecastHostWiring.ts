/**
 * Code Forecast on an analysis server (#618): one ForecastService per XR
 * session of a folder, its datasets under the static root, its entity
 * published to the room on every change. A file analysis has no city to
 * forecast, so it gets the reason instead.
 *
 * Kept out of AnalysisFeatureHost so the host only holds one slot for the mode.
 */
import { ForecastService } from '../../forecast/forecastService';
import type { ForecastEntity } from '../../forecast/forecastModels';
import { analysisRefreshCoordinator } from '../../analysis/refresh/analysisRefreshCoordinator';
import { writeForecastBriefing } from './forecastBriefing';
import { getScenePreferences } from '../../charts/scenePreferences';
import { teamAuthorNamesOf } from '../../forecast/forecastTeamModels';
import { writeTeamNarration } from './forecastTeamNarration';
import { getHost } from '../../host/hostRegistry';
import type { TeamNarratorAsk } from '../../forecast/forecastTeamNarrator';

/** #1013: the `team.authorNames` preference the host handed the core (packages/user-preferences), default initials. */
export function currentAuthorNames(): ReturnType<typeof teamAuthorNamesOf> {
    const team = (getScenePreferences() as { team?: { authorNames?: unknown } }).team;
    return teamAuthorNamesOf(team?.authorNames);
}

/** #1012: the `team.aiNarrator` preference (off by default: it sends the tour's facts to the person's AI). */
export function aiNarratorEnabled(): boolean {
    const team = (getScenePreferences() as { team?: { aiNarrator?: unknown } }).team;
    return team?.aiNarrator === true;
}

/** The host's AI as the narrator's `ask`, or null when the host has none. */
function hostNarratorAsk(): TeamNarratorAsk | null {
    try {
        const host = getHost();
        return host.interpretWithAi ? (request) => host.interpretWithAi!(request) : null;
    } catch {
        return null;
    }
}

export interface ForecastSlot {
    readonly service: ForecastService | null;
    readonly reason: string;
}

export const FORECAST_NOT_ATTACHED: ForecastSlot = Object.freeze({
    service: null,
    reason: 'Code forecast is not available for this server.',
});

export const FORECAST_FILE_REASON = 'Code forecast needs a folder or project analysis.';

export interface ForecastWiringInput {
    /** False when the server's capabilities leave the forecast out. */
    readonly enabled: boolean;
    readonly target: { readonly targetType: string; readonly targetPath: string } | null | undefined;
    readonly sessionId: string;
    readonly staticRoot: string;
    /** Upserts the entity into the room (no-op without one). */
    readonly publish: (entity: ForecastEntity) => void;
    readonly disposables: Array<() => void>;
    /** Builds and writes the briefing of a ready revision (tests replace it); returns its URL or null. */
    readonly writeBriefing?: typeof writeForecastBriefing;
    /** Narrates the newcomer tour of a ready revision (tests replace it); returns its URL or null. */
    readonly writeNarration?: (staticRoot: string, revision: number) => Promise<string | null>;
    /** Whether the AI narrator is on (tests replace it; default the `team.aiNarrator` preference). */
    readonly aiNarrator?: () => boolean;
}

function defaultNarration(staticRoot: string, revision: number): Promise<string | null> {
    const ask = hostNarratorAsk();
    return ask ? writeTeamNarration(staticRoot, revision, ask) : Promise.resolve(null);
}

export function wireForecast(input: ForecastWiringInput): ForecastSlot {
    if (!input.enabled || !input.target) {
        return FORECAST_NOT_ATTACHED;
    }
    if (input.target.targetType === 'file') {
        return { service: null, reason: FORECAST_FILE_REASON };
    }
    const service = new ForecastService({ root: input.target.targetPath, staticRoot: input.staticRoot, authorNames: currentAuthorNames });
    const writeBriefing = input.writeBriefing ?? writeForecastBriefing;
    // The revision whose briefing was asked for: once per forecast, never a loop
    // (attaching it publishes the entity again).
    let briefed = 0;
    let narrated = 0;
    const writeNarration = input.writeNarration ?? defaultNarration;
    const aiNarrator = input.aiNarrator ?? aiNarratorEnabled;
    input.disposables.push(
        service.onEntity((entity) => {
            analysisRefreshCoordinator.setSnapshotAvailable(input.sessionId, 'forecast', typeof entity.datasetUrl === 'string');
            input.publish(entity);
            if (entity.status === 'ready' && entity.datasetUrl && entity.revision > briefed) {
                // The Briefing tour (#646): the same pure core call as the
                // Project Briefing panel, served next to the dataset.
                briefed = entity.revision;
                const revision = entity.revision;
                void writeBriefing(input.staticRoot, revision, service.getDataset()).then((url) => {
                    if (url) { service.attachBriefing(revision, url); }
                });
            }
            if (entity.status === 'ready' && entity.teamUrl && entity.revision > narrated && aiNarrator()) {
                // TG4: the newcomer tour in the person's AI's words, checked
                // against each stop's facts; the script stays until it lands.
                narrated = entity.revision;
                const revision = entity.revision;
                void writeNarration(input.staticRoot, revision).then((url) => {
                    if (url) { service.attachTeamNarration(revision, url); }
                });
            }
        }),
        // A save does not change the history the forecast learns from: while
        // the forecast is on the table the classic analysis keeps refreshing
        // in the background, so it is current when the person goes back.
        analysisRefreshCoordinator.registerHandler(input.sessionId, 'forecast', async () => {
            await analysisRefreshCoordinator.refreshMode(input.sessionId, 'single');
        }),
    );
    return { service, reason: '' };
}

/** The `forecast` entry of the server's availability snapshot. */
export function forecastAvailability(slot: ForecastSlot): { enabled: boolean; reason: string | null } {
    return slot.service ? { enabled: true, reason: null } : { enabled: false, reason: slot.reason };
}

export function releaseForecast(slot: ForecastSlot): ForecastSlot {
    slot.service?.dispose();
    return FORECAST_NOT_ATTACHED;
}
