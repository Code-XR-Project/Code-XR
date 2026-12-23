import { normalize, percent } from '../artefacts/readings';
import type { ForecastDataset, ForecastFile } from '../forecast/forecastModels';
import type { ClimateCondition, ClimateEntry, ClimateFile, ClimateFolder, ForecastClimate } from '../forecast/climateModels';
import { inScope } from './analysisFiles';

/**
 * get_city_climate (#993): the city climate of Code Forecast (#988) for an AI
 * agent, as plain text. Reads only what the analysis already wrote into
 * forecast.json.
 */

export const NO_CLIMATE = 'This Code Forecast predates the city climate: run Code Forecast again to get storms, fog and sun per folder.';

const CONDITION_TEXT: Record<ClimateCondition, string> = {
    'storm-fog': 'STORM IN FOG (predicted failures that only one person, or nobody active, understands)',
    storm: 'STORM (predicted failures)',
    fog: 'FOG (knowledge held by one active person, or by nobody active)',
    sun: 'SUN (well tested, calm)',
    fair: 'fair',
};

/** How bad a sky is, for sorting: the worst first. */
const SEVERITY: Record<ClimateCondition, number> = { 'storm-fog': 4, storm: 3, fog: 2, fair: 1, sun: 0 };

function intensities(entry: ClimateEntry): string {
    return `storm ${entry.storm.toFixed(2)}, fog ${entry.fog.toFixed(2)}, sun ${entry.sun.toFixed(2)}`;
}

function entryLine(label: string, entry: ClimateEntry): string {
    const why = entry.reasons.length ? ` ${entry.reasons.join('; ')}.` : '';
    return `${label}: ${CONDITION_TEXT[entry.condition]} [${intensities(entry)}].${why}`;
}

function riskLine(risk: ForecastClimate['risk']): string {
    if (risk.rejected) { return `Storms: ${risk.label} (the external predictions file was ignored: ${risk.rejected}).`; }
    if (risk.id === 'lm-lora') {
        const age = typeof risk.commitsSince === 'number' ? `, ${risk.commitsSince} commits ago` : '';
        return `Storms: the fine-tuned failure predictor "${risk.label}", trained on this project${age}, for ${risk.files} files; the rest from Code Forecast.`;
    }
    return `Storms: ${risk.label}${risk.model ? ` (model "${risk.model}")` : ''}.`;
}

function sourcesLines(climate: ForecastClimate): string[] {
    const risk = riskLine(climate.risk);
    const tests = `Sun: ${climate.tests.label}${climate.tests.stale ? ' (the coverage report is older than the newest commit)' : ''}; ${climate.tests.files} files with test evidence.`;
    const fog = !climate.knowledge.available
        ? 'Fog: no knowledge data.'
        : climate.knowledge.solo
            ? 'Fog: one active author, so only orphaned files (nobody active) bring fog.'
            : `Fog: ${climate.knowledge.activeAuthors} active authors; single-owner and orphaned files bring fog.`;
    return [risk, tests, fog];
}

/** The deepest folder of the climate holding `file`. */
function folderOf(climate: ForecastClimate, file: string): ClimateFolder | undefined {
    let best: ClimateFolder | undefined;
    for (const folder of climate.folders) {
        if (inScope(file, folder.path) && (!best || folder.path.length > best.path.length)) {
            best = folder;
        }
    }
    return best;
}

function testsText(climate: ClimateFile): string {
    const tests = climate.tests;
    if (!tests) {
        return climate.isTest ? 'a test file' : 'no test evidence';
    }
    if (tests.source === 'coverage') {
        return `line coverage ${percent(tests.coverage ?? tests.score)}`;
    }
    const named = [tests.pairedTest ? ', has a test named after it' : '', tests.referencedByTest ? ', named by a test' : ''].join('');
    return `test evidence ${tests.score.toFixed(2)} from the history${named}`;
}

function ownersText(climate: ClimateFile): string {
    if (climate.orphaned) {
        return 'orphaned (no active owner)';
    }
    return climate.activeOwners === null ? 'owners unknown' : `${climate.activeOwners} active owner${climate.activeOwners === 1 ? '' : 's'}`;
}

function fileLine(file: ForecastFile): string | null {
    const climate = file.climate;
    if (!climate) {
        return null;
    }
    const tests = testsText(climate);
    const owners = ownersText(climate);
    return `${entryLine(`File ${file.path}`, climate)} Failure probability ${percent(climate.risk)} (rank ${climate.riskRank}); ${owners}; ${tests}.`;
}

/** One line for get_file_risk, or null when the forecast has no climate. */
export function climateFact(dataset: ForecastDataset | null, file: ForecastFile | undefined): string | null {
    const climate = dataset?.climate;
    if (!climate || !file) {
        return null;
    }
    const district = folderOf(climate, file.path);
    const own = file.climate ? `the file is ${file.climate.condition}` : null;
    const where = district ? `its folder ${district.path || '(root)'} is ${district.condition}` : null;
    const parts = [own, where].filter((part): part is string => !!part);
    return parts.length ? `City climate (get_city_climate): ${parts.join('; ')}.` : null;
}

function fileClimateLines(climate: ForecastClimate, file: ForecastFile): string[] {
    const district = folderOf(climate, file.path);
    return [
        fileLine(file) ?? `File ${file.path}: no climate (not a source file of the city).`,
        ...(district ? [entryLine(`Its folder ${district.path || '(root)'}`, district)] : []),
    ];
}

function headerLines(dataset: ForecastDataset, climate: ForecastClimate): string[] {
    return [
        `City climate of ${dataset.rootName} (one sky per folder, from three signals: predicted failures bring storms, knowledge held by one person brings fog, test evidence brings sun; an intensity of ${climate.thresholds.condition} or more makes the condition, sun needs the storm under ${climate.thresholds.calm}).`,
        ...sourcesLines(climate),
        entryLine('Whole project', climate.project),
    ];
}

/** The folders under `scope`, worst first, and how many show each sky. */
function worstFolders(climate: ForecastClimate, scope: string, limit: number): { folders: ClimateFolder[]; tally: string } {
    // Leaf-most folders say where to look; parents only repeat their children's mix.
    const folders = climate.folders
        .filter((candidate) => candidate.path && inScope(candidate.path, scope) && candidate.path !== scope)
        // A folder whose files all sit in one subfolder would repeat that subfolder's line.
        .filter((candidate) => !climate.folders.some((child) => child.files === candidate.files && child.path.startsWith(`${candidate.path}/`)))
        .sort((a, b) => (SEVERITY[b.condition] - SEVERITY[a.condition])
            || (Math.max(b.storm, b.fog) - Math.max(a.storm, a.fog))
            || (b.files - a.files)
            || a.path.localeCompare(b.path))
        .slice(0, limit);
    const counts = new Map<ClimateCondition, number>();
    for (const candidate of climate.folders) {
        if (candidate.path && inScope(candidate.path, scope)) {
            counts.set(candidate.condition, (counts.get(candidate.condition) ?? 0) + 1);
        }
    }
    const tally = (['storm-fog', 'storm', 'fog', 'sun', 'fair'] as const)
        .map((condition) => `${counts.get(condition) ?? 0} ${condition}`).join(', ');
    return { folders, tally };
}

/**
 * get_city_climate: the worst folders first (storm in fog, storm, fog), or,
 * with a path, the climate of that file or folder and what drives it.
 */
export function climateReport(dataset: ForecastDataset, scopeArg: string | undefined, limit: number): string {
    if (dataset.status !== 'ready') {
        return `Code Forecast: ${dataset.message ?? 'not enough Git history to learn from.'}`;
    }
    const climate = dataset.climate;
    if (!climate) {
        return NO_CLIMATE;
    }
    const scope = normalize(scopeArg);
    const header = headerLines(dataset, climate);
    const file = scope ? dataset.files.find((candidate) => candidate.path === scope) : undefined;
    if (file) {
        return [...header, ...fileClimateLines(climate, file)].join('\n');
    }
    return [...header, ...folderClimateLines(climate, scope, limit)].join('\n');
}

/** A folder's sky (or the whole city's), then its subfolders worst first. */
function folderClimateLines(climate: ForecastClimate, scope: string, limit: number): string[] {
    const folder = scope ? climate.folders.find((candidate) => candidate.path === scope) : undefined;
    if (scope && !folder && !climate.folders.some((candidate) => inScope(candidate.path, scope))) {
        return [`No file or folder ${scope} in the forecast.`];
    }
    const { folders, tally } = worstFolders(climate, scope, limit);
    return [
        ...(folder ? [entryLine(`Folder ${folder.path}`, folder)] : []),
        `Folders${scope && ` under ${scope}`}: ${tally}.`,
        `Worst ${folders.length} folders first:`,
        ...folders.map((candidate, index) => `${index + 1}. ${entryLine(`${candidate.path} (${candidate.files} files)`, candidate)}`),
    ];
}
