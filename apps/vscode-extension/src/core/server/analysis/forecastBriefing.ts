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
import type { BriefingLocale } from '../../briefing/briefingLocale';
import { FORECAST_FOLDER, type ForecastDataset } from '../../forecast/forecastModels';

/** Stops on the tour: the caption cards stay readable and the walk stays under a minute. */
export const TOUR_BRIEFING_LIMIT = 8;

/** The scene's languages: the tour picks `briefing-<rev>.es.json` on a Spanish page (docs/briefing/tour.md). */
const TOUR_LOCALES: readonly BriefingLocale[] = ['en', 'es'];

/** `briefing-<revision>.json` for English, `briefing-<revision>.<locale>.json` otherwise. */
export function forecastBriefingName(revision: number, locale: BriefingLocale): string {
    return locale === 'en' ? `briefing-${revision}.json` : `briefing-${revision}.${locale}.json`;
}

/**
 * What the briefing of the analysis in `staticRoot` reads. Without a
 * data.json (the reader rejects) it still briefs from the forecast just
 * computed, so the tour exists whenever the city does.
 */
async function forecastBriefingInputs(staticRoot: string, forecast: ForecastDataset | null): Promise<BriefingInputs> {
    try {
        const sources = await readRiskSources(staticRoot);
        return { records: sources.records, forecast: sources.forecast ?? forecast, graph: sources.graph, movie: sources.movie };
    } catch {
        return { records: [], forecast, graph: null, movie: null };
    }
}

/** The briefing of the analysis in `staticRoot`, in `locale` (English by default). */
export async function buildForecastBriefing(staticRoot: string, forecast: ForecastDataset | null, locale: BriefingLocale = 'en'): Promise<ProjectBriefing> {
    return buildProjectBriefing(await forecastBriefingInputs(staticRoot, forecast), { limit: TOUR_BRIEFING_LIMIT, locale });
}

/**
 * Writes `forecast/briefing-<revision>.json` (English) and its Spanish twin
 * `briefing-<revision>.es.json` under the static root and returns the
 * English URL, or null when nothing could be built or written (the tour then
 * stays hidden; the forecast itself is unaffected). The runtime derives the
 * Spanish URL from it and falls back to the English file.
 */
export async function writeForecastBriefing(staticRoot: string, revision: number, forecast: ForecastDataset | null): Promise<string | null> {
    try {
        const inputs = await forecastBriefingInputs(staticRoot, forecast);
        const folder = path.join(staticRoot, FORECAST_FOLDER);
        await fs.promises.mkdir(folder, { recursive: true });
        for (const locale of TOUR_LOCALES) {
            const briefing = buildProjectBriefing(inputs, { limit: TOUR_BRIEFING_LIMIT, locale });
            await fs.promises.writeFile(path.join(folder, forecastBriefingName(revision, locale)), JSON.stringify(briefing));
        }
        return `/${FORECAST_FOLDER}/${forecastBriefingName(revision, 'en')}`;
    } catch {
        return null;
    }
}
