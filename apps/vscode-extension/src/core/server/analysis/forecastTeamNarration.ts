/**
 * Team ghosts (#1012, TG4): writes the AI-narrated newcomer tour next to the
 * scripted one. Reads `forecast/team-<rev>.json` and its Spanish twin, asks
 * the host's AI (CodeXRHost.interpretWithAi) to narrate each through the
 * grounded core call (forecastTeamNarrator.ts), and writes
 * `team-<rev>.ai.json` / `team-<rev>.ai.es.json`. A language the AI could not
 * narrate keeps a copy of the script, so the runtime's Spanish fallback never
 * lands on the other language. Returns the English URL, or null when no
 * language got a grounded narration (the scripted tour stays in place).
 */
import * as fs from 'fs';
import * as path from 'path';
import { FORECAST_FOLDER } from '../../forecast/forecastModels';
import { teamFileName, type TeamHistory, type TeamLocale } from '../../forecast/forecastTeamModels';
import { narrateTeamTour, type TeamNarratorAsk } from '../../forecast/forecastTeamNarrator';

const LOCALES: readonly TeamLocale[] = ['en', 'es'];

async function readTeam(file: string): Promise<TeamHistory | null> {
    try {
        return JSON.parse(await fs.promises.readFile(file, 'utf8')) as TeamHistory;
    } catch {
        return null;
    }
}

export async function writeTeamNarration(staticRoot: string, revision: number, ask: TeamNarratorAsk): Promise<string | null> {
    try {
        const folder = path.join(staticRoot, FORECAST_FOLDER);
        const written: Array<[string, TeamHistory]> = [];
        let narrated = 0;
        for (const locale of LOCALES) {
            const team = await readTeam(path.join(folder, teamFileName(revision, locale)));
            if (!team) { continue; }
            const result = await narrateTeamTour(team, ask);
            if (result.team) { narrated += 1; }
            written.push([teamFileName(revision, locale, true), result.team ?? team]);
        }
        if (!narrated) { return null; }
        for (const [name, team] of written) {
            await fs.promises.writeFile(path.join(folder, name), JSON.stringify(team));
        }
        return `/${FORECAST_FOLDER}/${teamFileName(revision, 'en', true)}`;
    } catch {
        return null;
    }
}
