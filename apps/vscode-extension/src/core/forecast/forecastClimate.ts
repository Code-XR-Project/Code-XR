/**
 * Attaches the city climate (#988) to a Code Forecast dataset: the climate
 * block, and each file's own climate. Pure: the host passes what it read
 * (the coverage report, the external predictions file).
 */
import type { ForecastCommit, ForecastDataset, ForecastFile } from './forecastModels';
import { buildCityClimate } from './cityClimate';
import type { ClimateTestsInfo, CoverageReport } from './climateModels';
import { chooseRiskSource } from './riskSources';
import { testEvidence } from './testEvidence';

export interface ClimateHostInput {
    commits: ReadonlyArray<ForecastCommit>;
    scopePrefix?: string;
    trackedFiles?: Iterable<string>;
    coverage?: { report: CoverageReport; roots: ReadonlyArray<string> } | null;
    /** The coverage report's path as the scene shows it (relative to the analysed folder when inside it). */
    coverageLabel?: string;
    /** Stems the repository's test files refer to (testReferences.ts). */
    testReferences?: ReadonlySet<string>;
    /** Text of `.codexr/predictions/failure-risk.json`, or null when there is none. */
    externalRiskText?: string | null;
}

const FORMAT_LABEL: Record<string, string> = {
    lcov: 'LCOV', cobertura: 'Cobertura XML', istanbul: 'Istanbul JSON', 'istanbul-summary': 'Istanbul summary', jacoco: 'JaCoCo XML',
};

/** Where the sunshine came from, as the panel and the agents tell it. */
function testsInfoOf(source: 'coverage' | 'history' | 'none', input: ClimateHostInput, lastCommitAt: number | null | undefined, mixed = false): ClimateTestsInfo {
    const report = input.coverage?.report;
    if (source === 'coverage' && report) {
        return {
            source: 'coverage',
            label: `${FORMAT_LABEL[report.format] ?? report.format} coverage report${mixed ? ' (the Git history for the languages it does not cover)' : ''}`,
            report: input.coverageLabel ?? report.file,
            format: report.format,
            reportAt: report.modifiedAt,
            stale: !!(report.modifiedAt && lastCommitAt && report.modifiedAt < lastCommitAt),
            files: 0,
        };
    }
    return source === 'history'
        ? { source: 'history', label: 'test files and test co-changes in the Git history', files: 0 }
        : { source: 'none', label: 'no test evidence found', files: 0 };
}

function knowledgeOf(file: ForecastFile): { main: number; orphaned: boolean; activeOwners: number } | null {
    return file.knowledge ? { main: file.knowledge.main, orphaned: file.knowledge.orphaned, activeOwners: file.knowledge.activeOwners } : null;
}

/** Adds `climate` to a ready dataset (in place) and returns it; datasets without a forecast are left alone. */
export function attachCityClimate(dataset: ForecastDataset, input: ClimateHostInput): ForecastDataset {
    if (dataset.status !== 'ready' || !dataset.files.length) { return dataset; }
    const paths = dataset.files.map((file) => file.path);
    const evidence = testEvidence({
        files: paths,
        scopePrefix: input.scopePrefix,
        trackedFiles: input.trackedFiles,
        commits: input.commits,
        coverage: input.coverage ?? null,
        testReferences: input.testReferences,
    });
    const testsInfo = testsInfoOf(evidence.source, input, dataset.history.lastCommitAt, evidence.mixed);
    const knowledge = dataset.knowledge;
    const { files, climate } = buildCityClimate({
        files: dataset.files.map((file) => ({ path: file.path, loc: file.loc, knowledge: knowledgeOf(file) })),
        risk: chooseRiskSource(dataset.files, input.externalRiskText, dataset.learned),
        tests: evidence.byFile,
        testsInfo,
        authors: knowledge ? { initials: knowledge.authors.map((author) => author.initials), active: knowledge.authors.filter((author) => author.active).length } : null,
        scopePrefix: input.scopePrefix,
    });
    dataset.files.forEach((file) => { file.climate = files.get(file.path); });
    dataset.climate = climate;
    return dataset;
}
