/**
 * The city climate (#988/#989, docs/forecast/climate.md): fuses three
 * signals into one sky per file and per folder (district).
 *
 *   storm  failure risk concentration, relative to the project's own mean
 *   fog    share of the code that one active person, or nobody active, knows
 *   sun    test evidence (coverage, or pairing + co-change from Git)
 *
 * Every intensity is 0..1 and relative to the project, the way the Code
 * Forecast weather is: a project-wide calm is fair weather, not sunshine
 * everywhere, and a district needs to stand out to get a storm. Folders
 * weigh their files by sqrt(lines), the same weight the city's treemap
 * gives them, so a district's sky matches the area it covers.
 *
 * Pure and host-neutral.
 */
import { isTestPath } from './forecastMiner';
import {
    CLIMATE_CALM_THRESHOLD,
    CLIMATE_CONDITION_THRESHOLD,
    type ClimateCondition,
    type ClimateEntry,
    type ClimateFile,
    type ClimateFileTests,
    type ClimateFolder,
    type ClimateTestsInfo,
    type ForecastClimate,
} from './climateModels';
import type { RiskSource } from './riskSources';

/** Files ranked this high by risk, and this far above the mean, are storm files. */
const STORM_TOP = 10;
const STORM_RATIO = 2;
/** A district whose storm files cover this share of its weight gets a storm, whatever its mean. */
const STORM_FILE_SHARE = 0.1;
const REASONS = 3;

export interface ClimateInputFile {
    path: string;
    loc: number;
    /** The Knowledge layer's view of the file (#640); absent when unknown. */
    knowledge?: { main: number; orphaned: boolean; activeOwners: number } | null;
}

export interface CityClimateInput {
    files: ReadonlyArray<ClimateInputFile>;
    risk: RiskSource;
    tests: Map<string, ClimateFileTests | null>;
    testsInfo: ClimateTestsInfo;
    /** Initials of the Knowledge layer's authors (index = author), and how many are active; null without the layer. */
    authors: { initials: string[]; active: number } | null;
    /** The analysed folder relative to the repository root, to tell test files apart. */
    scopePrefix?: string;
}

export function clamp01(value: number): number {
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function round(value: number): number {
    return Math.round(value * 1000) / 1000;
}

function percentText(value: number): string {
    return `${Math.round(value * 100)}%`;
}

/** The condition three intensities make: storms win, fog joins a storm, sunshine needs calm. */
export function climateCondition(storm: number, fog: number, sun: number): ClimateCondition {
    const t = CLIMATE_CONDITION_THRESHOLD;
    if (storm >= t && fog >= t) { return 'storm-fog'; }
    if (storm >= t) { return 'storm'; }
    if (fog >= t) { return 'fog'; }
    if (sun >= t && storm < CLIMATE_CALM_THRESHOLD) { return 'sun'; }
    return 'fair';
}

/** A file's storm: a top-ranked file far above the mean is a storm; otherwise a share of its excess. */
export function fileStorm(p: number, rank: number, mean: number): number {
    const ratio = p / Math.max(1e-6, mean);
    if (rank <= STORM_TOP && ratio >= STORM_RATIO) {
        return 0.6 + 0.4 * clamp01((ratio - STORM_RATIO) / 3);
    }
    return 0.5 * clamp01((ratio - 1.25) / 1.5);
}

/** A file's fog: orphaned is thick, one active owner is fog unless the whole project has one author. */
export function fileFog(knowledge: ClimateInputFile['knowledge'], solo: boolean): number {
    if (!knowledge) { return 0; }
    if (knowledge.orphaned || knowledge.activeOwners <= 0) { return 1; }
    if (knowledge.activeOwners === 1) { return solo ? 0 : 0.75; }
    return 0;
}

/** A file's sunshine from its test score: 0.4 and below is none, 0.85 and above is full sun. */
export function fileSun(tests: ClimateFileTests | null | undefined): number {
    return tests ? clamp01((tests.score - 0.4) / 0.45) : 0;
}

function weightOf(loc: number): number {
    return Math.sqrt(Math.max(12, Number(loc) || 0));
}

interface Scored {
    file: ClimateInputFile;
    climate: ClimateFile;
    weight: number;
}

function folderOf(path: string): string {
    const slash = path.lastIndexOf('/');
    return slash < 0 ? '' : path.slice(0, slash);
}

/** '' and every ancestor folder of a path. */
function ancestors(path: string): string[] {
    const out = [''];
    const parts = folderOf(path).split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i += 1) { out.push(parts.slice(0, i).join('/')); }
    return out;
}

/** Aggregates the files of one district (or the whole project) into its climate and reasons. */
export function aggregateClimate(scored: ReadonlyArray<Scored>, context: { mean: number; solo: boolean; authors: CityClimateInput['authors']; tests: ClimateTestsInfo; riskLabel: string }): ClimateEntry {
    const { storm, concentration, stormFiles } = stormOf(scored, context.mean);
    const known = scored.filter((entry) => entry.file.knowledge);
    const fog = clamp01((weightedMean(known, (entry) => entry.climate.fog) - 0.3) / 0.45);
    // Sun: the mean test score of the source files with evidence.
    const tested = scored.filter((entry) => !entry.climate.isTest && entry.climate.tests);
    const meanScore = weightedMean(tested, (entry) => entry.climate.tests?.score ?? 0);
    const sun = clamp01((meanScore - 0.45) / 0.35);

    const reasons: Array<{ weight: number; text: string }> = [];
    if (storm >= 0.2) {
        const files = stormFiles ? `, ${stormFiles} storm ${stormFiles === 1 ? 'file' : 'files'}` : '';
        reasons.push({ weight: storm, text: `Storm: ${concentration.toFixed(1)}x the average failure risk${files}` });
    }
    if (fog >= 0.2) {
        reasons.push({ weight: fog, text: fogReason(known, context) });
    }
    if (sun >= 0.2 || (tested.length && meanScore < 0.25 && storm >= 0.2)) {
        reasons.push({ weight: Math.max(sun, 0.21), text: sunReason(tested, meanScore, context.tests) });
    }
    const condition = climateCondition(storm, fog, sun);
    // The reasons for what the sky shows come first, then the rest by strength.
    reasons.sort((a, b) => (Number(shownBy(condition, b.text)) - Number(shownBy(condition, a.text))) || (b.weight - a.weight));
    return {
        storm: round(storm),
        fog: round(fog),
        sun: round(sun),
        condition,
        reasons: reasons.length ? reasons.slice(0, REASONS).map((reason) => reason.text) : ['Fair: no signal stands out from the rest of the project'],
    };
}

/** Storm: how much more failure risk than its share, and whether storm files sit here. */
function stormOf(scored: ReadonlyArray<Scored>, mean: number): { storm: number; concentration: number; stormFiles: number } {
    const total = scored.reduce((sum, entry) => sum + entry.weight, 0) || 1;
    const concentration = weightedMean(scored, (entry) => entry.climate.risk) / Math.max(1e-6, mean);
    const stormFiles = scored.filter((entry) => entry.climate.storm >= 0.6);
    const stormShare = stormFiles.reduce((sum, entry) => sum + entry.weight, 0) / total;
    let storm = clamp01((concentration - 1.2) / 1.3);
    if (stormFiles.length && stormShare >= STORM_FILE_SHARE) {
        storm = Math.max(storm, Math.min(1, 0.5 + 0.15 * (stormFiles.length - 1) + stormShare));
    }
    return { storm, concentration, stormFiles: stormFiles.length };
}

/** The area-weighted mean of `value`; 0 for no entries. */
function weightedMean(entries: ReadonlyArray<Scored>, value: (entry: Scored) => number): number {
    const weight = entries.reduce((sum, entry) => sum + entry.weight, 0);
    return weight ? entries.reduce((sum, entry) => sum + entry.weight * value(entry), 0) / weight : 0;
}

/** Whether a reason explains the sky the district shows. */
function shownBy(condition: ClimateCondition, text: string): boolean {
    return (condition.includes('storm') && text.startsWith('Storm'))
        || (condition.includes('fog') && text.startsWith('Fog'))
        || (condition === 'sun' && text.startsWith('Sun'));
}

function fogReason(known: ReadonlyArray<Scored>, context: { solo: boolean; authors: CityClimateInput['authors'] }): string {
    const singles = known.filter((entry) => !entry.climate.orphaned && entry.climate.activeOwners === 1);
    const orphaned = known.filter((entry) => entry.climate.orphaned).length;
    const parts: string[] = [];
    if (singles.length && !context.solo) {
        const owner = mainOwner(singles, context.authors);
        parts.push(`${singles.length} of ${known.length} files known by one person${owner ? ` (${owner})` : ''}`);
    }
    if (orphaned) { parts.push(`${orphaned} orphaned`); }
    return `Fog: ${parts.join(', ') || 'knowledge held by few'}`;
}

function sunReason(tested: ReadonlyArray<Scored>, meanScore: number, tests: ClimateTestsInfo): string {
    const label = meanScore >= 0.6 ? 'Sun' : 'Little sun';
    // A report covers only the languages it lists: a district of those files
    // speaks in line coverage, any other (or a mixed one) in history terms.
    if (tests.source === 'coverage' && tested.every((entry) => entry.climate.tests?.source === 'coverage')) {
        return `${label}: ${percentText(meanScore)} line coverage${tests.stale ? ' (stale report)' : ''}`;
    }
    const covered = tested.filter((entry) => hasTest(entry.climate.tests)).length;
    const mixed = tested.some((entry) => entry.climate.tests?.source === 'coverage');
    const withCo = tested.filter((entry) => entry.climate.tests?.testCoChange !== undefined);
    const co = withCo.length ? withCo.reduce((sum, entry) => sum + (entry.climate.tests!.testCoChange ?? 0), 0) / withCo.length : null;
    return `${label}: ${covered} of ${tested.length} files ${mixed ? 'tested' : 'named by a test'}${co === null ? '' : `, ${percentText(co)} co-changed`}`;
}

/** Whether a test runs (coverage) or names (history) the file. */
function hasTest(tests: Scored['climate']['tests']): boolean {
    return Boolean(tests?.pairedTest || tests?.referencedByTest || (tests?.coverage ?? 0) > 0);
}

function mainOwner(entries: ReadonlyArray<Scored>, authors: CityClimateInput['authors']): string | null {
    if (!authors) { return null; }
    const counts = new Map<number, number>();
    entries.forEach((entry) => {
        const main = entry.file.knowledge?.main;
        if (typeof main === 'number') { counts.set(main, (counts.get(main) ?? 0) + 1); }
    });
    let best = -1;
    let most = 0;
    counts.forEach((count, author) => { if (count > most) { most = count; best = author; } });
    return best >= 0 ? authors.initials[best] ?? null : null;
}

/** The climate of every file and folder of the city. */
export function buildCityClimate(input: CityClimateInput): { files: Map<string, ClimateFile>; climate: ForecastClimate } {
    const prefix = String(input.scopePrefix ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const solo = !!input.authors && input.authors.active <= 1;
    const risks = input.files.map((file) => input.risk.risk.get(file.path)?.p ?? 0);
    const mean = risks.reduce((sum, value) => sum + value, 0) / Math.max(1, risks.length);
    const order = input.files.map((_, index) => index).sort((a, b) => (risks[b] - risks[a]) || (a - b));
    const rankOf = new Array<number>(input.files.length);
    order.forEach((index, rank) => { rankOf[index] = rank + 1; });

    const scored: Scored[] = input.files.map((file, index) => {
        const p = risks[index];
        const tests = input.tests.get(file.path) ?? null;
        const isTest = isTestPath(prefix ? `${prefix}/${file.path}` : file.path);
        const storm = round(fileStorm(p, rankOf[index], mean));
        const fog = round(fileFog(file.knowledge, solo));
        const sun = round(isTest ? 0 : fileSun(tests));
        const reasons = [
            ...(storm >= 0.2 ? [`Failure risk ${percentText(p)}, #${rankOf[index]} of ${input.files.length}`, ...(input.risk.risk.get(file.path)?.reasons ?? []).slice(0, 2)] : []),
        ];
        return {
            file,
            weight: weightOf(file.loc),
            climate: {
                storm, fog, sun,
                condition: climateCondition(storm, fog, sun),
                reasons,
                risk: round(p),
                riskRank: rankOf[index],
                tests: isTest ? null : tests,
                activeOwners: file.knowledge ? file.knowledge.activeOwners : null,
                orphaned: !!file.knowledge?.orphaned,
                isTest,
            },
        };
    });

    const context = { mean, solo, authors: input.authors, tests: input.testsInfo, riskLabel: input.risk.info.label };
    const byFolder = new Map<string, Scored[]>();
    scored.forEach((entry) => {
        ancestors(entry.file.path).forEach((folder) => {
            const list = byFolder.get(folder) ?? [];
            list.push(entry);
            byFolder.set(folder, list);
        });
    });
    const folders: ClimateFolder[] = Array.from(byFolder.keys()).filter((folder) => folder !== '').sort().map((folder) => {
        const entries = byFolder.get(folder)!;
        return {
            path: folder,
            files: entries.length,
            loc: entries.reduce((sum, entry) => sum + (Number(entry.file.loc) || 0), 0),
            ...aggregateClimate(entries, context),
        };
    });
    const files = new Map(scored.map((entry) => [entry.file.path, entry.climate]));
    return {
        files,
        climate: {
            model: 'climate-v1',
            risk: input.risk.info,
            tests: { ...input.testsInfo, files: scored.filter((entry) => entry.climate.tests).length },
            knowledge: { available: !!input.authors, activeAuthors: input.authors?.active ?? 0, solo },
            project: aggregateClimate(scored, context),
            folders,
            thresholds: { condition: CLIMATE_CONDITION_THRESHOLD, calm: CLIMATE_CALM_THRESHOLD },
        },
    };
}
