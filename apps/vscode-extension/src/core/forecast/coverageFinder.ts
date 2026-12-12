/**
 * Finds and reads the newest coverage report of the analysed folder or its
 * repository (#990). Only files already on disk: Code-XR never runs the
 * tests. Both hosts call it from the shared forecast service.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { CoverageReport } from './climateModels';
import { parseCoverageReport } from './coverageParsers';

/** Where the common tools write their reports, relative to a project folder. */
export const COVERAGE_CANDIDATES: ReadonlyArray<string> = Object.freeze([
    'coverage/lcov.info',
    'lcov.info',
    'coverage/lcov/lcov.info',
    'coverage/coverage-final.json',
    'coverage/coverage-summary.json',
    'coverage/cobertura-coverage.xml',
    'coverage/coverage.cobertura.xml',
    'coverage.xml',
    'cobertura.xml',
    'target/site/jacoco/jacoco.xml',
    'build/reports/jacoco/test/jacocoTestReport.xml',
]);

/** Larger reports are skipped (a city never needs one). */
export const MAX_COVERAGE_BYTES = 64 * 1024 * 1024;

export interface FoundCoverage {
    report: CoverageReport;
    /** Absolute folders the report's paths may be relative to. */
    roots: string[];
}

/** The candidate report files that exist under `folders`, once each. */
function coverageCandidates(folders: ReadonlyArray<string>): Array<{ file: string; modifiedAt: number }> {
    const files = new Set(folders.flatMap((folder) => COVERAGE_CANDIDATES.map((candidate) => path.resolve(folder, candidate))));
    const found: Array<{ file: string; modifiedAt: number }> = [];
    for (const file of files) {
        try {
            const stat = fs.statSync(file);
            if (stat.isFile() && stat.size > 0 && stat.size <= MAX_COVERAGE_BYTES) {
                found.push({ file, modifiedAt: stat.mtimeMs });
            }
        } catch {
            // Not there: the usual case.
        }
    }
    return found;
}

/** The newest readable report under any of `folders` (deduplicated), or null. */
export function findCoverageReport(folders: ReadonlyArray<string>): FoundCoverage | null {
    const found = coverageCandidates(folders);
    found.sort((a, b) => b.modifiedAt - a.modifiedAt);
    for (const candidate of found) {
        try {
            const parsed = parseCoverageReport(candidate.file, fs.readFileSync(candidate.file, 'utf8'));
            if (!parsed?.entries.length) { continue; }
            const reportDir = path.dirname(candidate.file);
            const roots = [...folders, reportDir, ...parsed.sources.map((source) => path.resolve(reportDir, source))];
            return {
                report: { format: parsed.format, file: candidate.file, modifiedAt: Math.round(candidate.modifiedAt), entries: parsed.entries },
                roots: Array.from(new Set(roots.map((root) => path.resolve(root)))),
            };
        } catch {
            // Unreadable: try the next one.
        }
    }
    return null;
}
