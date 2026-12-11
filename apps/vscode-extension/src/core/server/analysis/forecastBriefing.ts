/**
 * The Project briefing (#646) for the forecast city's Briefing tour: built
 * with the same pure core call as the Project Briefing panel and the
 * `get_project_briefing` tool, from the analysis under the static root, and
 * written next to the forecast datasets so the scene fetches it the way it
 * fetches the forecast (the entity's `briefingUrl`). No new endpoint.
 */
import * as fs from 'fs';
import * as path from 'path';
import { readRiskSources } from '../../agent-context/riskLens';
import { buildProjectBriefing } from '../../briefing/projectBriefing';
import type { BriefingInputs, ProjectBriefing } from '../../briefing/briefingModels';
import { FORECAST_FOLDER, type ForecastDataset } from '../../forecast/forecastModels';

/** Stops on the tour: the caption cards stay readable and the walk stays under a minute. */
export const TOUR_BRIEFING_LIMIT = 8;

/**
 * The briefing of the analysis in `staticRoot`. Without a data.json (the
 * reader rejects) it still briefs from the forecast just computed, so the
 * tour exists whenever the city does.
 */
export async function buildForecastBriefing(staticRoot: string, forecast: ForecastDataset | null): Promise<ProjectBriefing> {
    let inputs: BriefingInputs;
    try {
        const sources = await readRiskSources(staticRoot);
        inputs = { records: sources.records, forecast: sources.forecast ?? forecast, graph: sources.graph, movie: sources.movie };
    } catch {
        inputs = { records: [], forecast, graph: null, movie: null };
    }
    return buildProjectBriefing(inputs, { limit: TOUR_BRIEFING_LIMIT });
}

/**
 * Writes `forecast/briefing-<revision>.json` under the static root and
 * returns its URL, or null when nothing could be built or written (the tour
 * then stays hidden; the forecast itself is unaffected).
 */
export async function writeForecastBriefing(staticRoot: string, revision: number, forecast: ForecastDataset | null): Promise<string | null> {
    try {
        const briefing = await buildForecastBriefing(staticRoot, forecast);
        const folder = path.join(staticRoot, FORECAST_FOLDER);
        await fs.promises.mkdir(folder, { recursive: true });
        const name = `briefing-${revision}.json`;
        await fs.promises.writeFile(path.join(folder, name), JSON.stringify(briefing));
        return `/${FORECAST_FOLDER}/${name}`;
    } catch {
        return null;
    }
}
