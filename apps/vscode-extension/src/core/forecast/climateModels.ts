/**
 * City climate (#988, docs/forecast/climate.md): one sky per district of the
 * Code Forecast city, fused from three health signals the code alone does
 * not show:
 *
 *   storm  predicted failures   (a swappable risk source; Code Forecast's bug-fix risk by default)
 *   fog    knowledge held by one active person, or by nobody active (the Knowledge layer, #640)
 *   sun    test evidence        (a coverage report when there is one, the Git history otherwise)
 *
 * Pure types and constants, vscode-free: both hosts bundle src/core.
 */

/** The sky a district (or a file) shows, from the three intensities. */
export type ClimateCondition = 'storm-fog' | 'storm' | 'fog' | 'sun' | 'fair';

/** Three intensities in 0..1, the condition they make, and why, in short sentences. */
export interface ClimateEntry {
    storm: number;
    fog: number;
    sun: number;
    condition: ClimateCondition;
    reasons: string[];
}

/** Where a file's test evidence came from. */
export type ClimateTestSource = 'coverage' | 'history';

export interface ClimateFileTests {
    /** 0..1: line coverage, or the history estimate. */
    score: number;
    source: ClimateTestSource;
    /** Line coverage from the report (0..1). */
    coverage?: number;
    /** A test file named after this one exists. */
    pairedTest?: boolean;
    /** A test file names this one (import, require, path string). */
    referencedByTest?: boolean;
    /** Share of this file's commits that also touched a test file (0..1). */
    testCoChange?: number;
    /** Commits of this file the co-change share was measured on. */
    commits?: number;
}

/** The climate of one file (the building's tint and its card). */
export interface ClimateFile extends ClimateEntry {
    /** The failure probability the storm comes from (risk source), 0..1. */
    risk: number;
    /** 1 = the riskiest file. */
    riskRank: number;
    /** Test evidence; null for test files themselves and when nothing is known. */
    tests: ClimateFileTests | null;
    /** Active significant authors (the Knowledge layer); null when unknown. */
    activeOwners: number | null;
    orphaned: boolean;
    isTest: boolean;
}

/** The climate of one folder (district) of the city. */
export interface ClimateFolder extends ClimateEntry {
    /** Relative to the analysed root, forward slashes; '' is the root. */
    path: string;
    /** Source files under it (all depths). */
    files: number;
    loc: number;
}

/** Which source the storms come from (#992). */
export interface ClimateRiskInfo {
    id: 'forecast-fix' | 'lm-lora' | 'external';
    /** lm-lora: commits made after the model was trained (null when unknown). */
    commitsSince?: number | null;
    label: string;
    /** For an external file: its path relative to the analysed root. */
    path?: string;
    /** The model the external file names. */
    model?: string;
    /** Files of the city the source gave a probability for. */
    files: number;
    /** Why an external file was ignored (the forecast risk is used instead). */
    rejected?: string;
}

/** Where the sunshine comes from (#990). */
export interface ClimateTestsInfo {
    source: ClimateTestSource | 'none';
    label: string;
    /** The coverage report, relative to the analysed root (or absolute when outside it). */
    report?: string;
    format?: CoverageFormat;
    /** The report is older than the newest commit of the history. */
    stale?: boolean;
    reportAt?: number | null;
    /** Source files with test evidence. */
    files: number;
}

export type CoverageFormat = 'lcov' | 'cobertura' | 'istanbul' | 'istanbul-summary' | 'jacoco';

export interface ForecastClimate {
    model: 'climate-v1';
    risk: ClimateRiskInfo;
    tests: ClimateTestsInfo;
    knowledge: {
        available: boolean;
        activeAuthors: number;
        /** One active author: single ownership is no signal, only orphaned files bring fog. */
        solo: boolean;
    };
    /** The whole analysed folder. */
    project: ClimateEntry;
    /** Every folder with source files under it, sorted by path. */
    folders: ClimateFolder[];
    /** The thresholds the conditions use (documented in docs/forecast/climate.md). */
    thresholds: { condition: number; calm: number };
}

/** An intensity at or above this makes the condition. */
export const CLIMATE_CONDITION_THRESHOLD = 0.45;
/** Sunshine needs the storm below this. */
export const CLIMATE_CALM_THRESHOLD = 0.25;

/** Where the external failure predictions are read from, relative to the analysed folder (#992). */
export const EXTERNAL_RISK_FILE = '.codexr/predictions/failure-risk.json';

/** One file of an external predictions file. */
export interface ExternalRiskFile {
    path: string;
    /** Probability of a failure (bug fix) in the next period, 0..1. */
    pFailure: number;
    reasons?: string[];
}

/** The external predictions file (#992): what a repo-trained predictor writes. */
export interface ExternalRiskDocument {
    schemaVersion: 1;
    /** Short model name shown in the scene, e.g. "fine-tuned failure predictor v1". */
    model: string;
    generatedAt?: string | number;
    files: ExternalRiskFile[];
}

/** A coverage report reduced to line coverage per file. */
export interface CoverageReport {
    format: CoverageFormat;
    /** Path of the report file itself. */
    file: string;
    /** Modification time of the report (ms). */
    modifiedAt: number | null;
    /** Paths as the report writes them (absolute, or relative to a source root). */
    entries: Array<{ path: string; covered: number; total: number }>;
}
