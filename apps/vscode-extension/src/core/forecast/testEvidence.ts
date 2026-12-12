/**
 * Test evidence per source file, for the city climate's sunshine (#990).
 *
 * With a coverage report: the file's line coverage, matched to the city's
 * paths by their longest unambiguous suffix (reports write absolute paths,
 * paths under a source root, or package paths).
 *
 * Without one, from what the repository already holds:
 *   - a paired test file, by the naming conventions of the common test
 *     runners (foo.test.ts, foo.spec.js, test_foo.py, foo_test.go,
 *     FooTest.java, FooSpec.scala, ...), or a test that names the file in
 *     an import, a require or a path string (referencedStems);
 *   - test co-evolution: the share of the file's commits that also touched
 *     a test file (Zaidman et al., "Studying the co-evolution of production
 *     and test code in open source and industrial developer test processes
 *     through repository mining", EMSE 2011), relative to the project's own
 *     share: where nearly every commit adds a test, co-change alone says
 *     little, so it only grades the evidence, it never makes it.
 * Both are evidence that tests exist and are kept up, not proof of quality;
 * the scene says which source the sunshine comes from.
 */
import { isTestPath } from './forecastMiner';
import type { ForecastCommit } from './forecastModels';
import type { ClimateFileTests, CoverageReport } from './climateModels';

/** Commits touching more files than this are mass moves or formatting: they say nothing about tests. */
const BULK_COMMIT_FILES = 60;
/** A co-change share at or above this counts as fully kept-up tests. */
export const TEST_CO_CHANGE_FULL = 0.4;
/** Fewer commits than this and the co-change share is noise. */
export const TEST_CO_CHANGE_MIN_COMMITS = 3;
/** Files named like this stand for their folder (index.ts is tested by foo.test.ts in folder foo). */
const FOLDER_NAMED = /^(index|__init__|mod|main|lib)$/i;

function normalise(value: string): string {
    return String(value || '').replace(/\\/g, '/').replace(/^[A-Za-z]:\//, '/').replace(/\/{2,}/g, '/').replace(/^(?:\.\/)+/, '');
}

function baseName(path: string): string {
    const clean = normalise(path);
    return clean.slice(clean.lastIndexOf('/') + 1);
}

/** The name a test file tests: foo.test.ts, test_foo.py, FooTest.java -> "foo". */
export function testStem(path: string): string {
    let name = baseName(path);
    // Drop the extension only: the inner dot marks the test (foo.test.ts -> foo.test -> foo).
    if (name.lastIndexOf('.') > 0) { name = name.slice(0, name.lastIndexOf('.')); }
    name = name.replace(/[._-](test|spec|tests|specs|it)$/i, '')
        .replace(/^(test|spec|tests)[._-]/i, '')
        .replace(/(Test|Tests|Spec|Specs|IT)$/, '');
    return name.toLowerCase();
}

/** The names a source file can be tested under: its own, and its folder's for index-like files. */
export function sourceStems(path: string): string[] {
    const clean = normalise(path);
    const name = baseName(clean);
    const stem = name.lastIndexOf('.') > 0 ? name.slice(0, name.lastIndexOf('.')) : name;
    const stems = [stem.toLowerCase()];
    if (FOLDER_NAMED.test(stem)) {
        const parts = clean.split('/');
        if (parts.length >= 2) { stems.push(parts[parts.length - 2].toLowerCase()); }
    }
    return stems;
}

/** Test stems of the repository, from its tracked paths. */
export function testStemsOf(paths: Iterable<string>): Set<string> {
    const stems = new Set<string>();
    for (const path of paths) {
        if (isTestPath(normalise(path))) {
            const stem = testStem(path);
            if (stem) { stems.add(stem); }
        }
    }
    return stems;
}

/** Per repository path: commits touching it, and how many of those also touched a test file. */
export function testCoChange(commits: ReadonlyArray<ForecastCommit>): Map<string, { commits: number; withTests: number }> {
    const counts = new Map<string, { commits: number; withTests: number }>();
    for (const commit of commits) {
        const files = commit.files ?? [];
        if (!files.length || files.length > BULK_COMMIT_FILES) { continue; }
        const touchesTests = files.some((file) => isTestPath(normalise(file.path)));
        for (const file of files) {
            const path = normalise(file.path);
            if (isTestPath(path)) { continue; }
            const entry = counts.get(path) ?? { commits: 0, withTests: 0 };
            entry.commits += 1;
            if (touchesTests) { entry.withTests += 1; }
            counts.set(path, entry);
        }
    }
    return counts;
}

/**
 * Stems a test file's text refers to: module paths in imports, requires and
 * path strings ('../src/parser.js' -> "parser"), Python and Java imports
 * (`from pkg.store import` -> "store", `import com.acme.Foo;` -> "foo").
 */
export function referencedStems(text: string): Set<string> {
    const stems = new Set<string>();
    const add = (value: string) => {
        const last = value.replace(/\\/g, '/').split('/').pop() ?? '';
        const stem = last.replace(/(\.[A-Za-z0-9]{1,5})+$/, '').toLowerCase();
        if (stem.length >= 3 && /^[\w$-]+$/.test(stem)) { stems.add(stem); }
    };
    const source = String(text);
    for (const match of source.matchAll(/['"`]([^'"`\n]{1,200})['"`]/g)) {
        // Path-like strings only: a slash, or a file extension.
        if (/[/\\]|\.[A-Za-z]{1,5}$/.test(match[1])) { add(match[1]); }
    }
    for (const match of source.matchAll(/^\s*(?:from|import)\s+([\w.]+)/gm)) {
        const parts = match[1].split('.');
        add(parts[parts.length - 1] === '*' ? parts[parts.length - 2] ?? '' : parts[parts.length - 1]);
        if (parts.length > 1) { add(parts[parts.length - 2]); }
    }
    return stems;
}

/** The project's share of commits that touched a test file (bulk commits left out). */
export function projectTestShare(commits: ReadonlyArray<ForecastCommit>): number {
    let counted = 0;
    let withTests = 0;
    for (const commit of commits) {
        const files = commit.files ?? [];
        if (!files.length || files.length > BULK_COMMIT_FILES) { continue; }
        counted += 1;
        if (files.some((file) => isTestPath(normalise(file.path)))) { withTests += 1; }
    }
    return counted ? withTests / counted : 0;
}

/**
 * The history estimate. Evidence that a test exercises the file (a paired
 * test, or a test that names it) gives 0.55; kept-up co-change, relative to
 * the project's own share, adds up to 0.45. Without that evidence co-change
 * alone stays under the sunshine threshold (0.25 at most).
 */
export function historyTestScore(paired: boolean, coChange: { commits: number; withTests: number } | undefined, options: { referenced?: boolean; projectShare?: number } = {}): ClimateFileTests {
    const commits = coChange?.commits ?? 0;
    const share = commits ? (coChange!.withTests / commits) : 0;
    const enough = commits >= TEST_CO_CHANGE_MIN_COMMITS;
    const evidence = paired || !!options.referenced;
    const co = enough ? Math.min(1, share / Math.max(TEST_CO_CHANGE_FULL, options.projectShare ?? 0)) : 0.5;
    const score = evidence ? 0.55 + 0.45 * co : (enough ? 0.25 * co : 0);
    return {
        score: round(score),
        source: 'history',
        pairedTest: paired,
        ...(options.referenced !== undefined ? { referencedByTest: options.referenced } : {}),
        ...(enough ? { testCoChange: round(share), commits } : { commits }),
    };
}

/**
 * Matches a report's entries to the city's files (paths relative to the
 * analysed root): every file is indexed by each of its path suffixes; an
 * entry takes the longest suffix of its own path that names exactly one
 * file and is either that file's whole path or at least two segments long
 * (a bare "index.ts" is never enough).
 */
export function matchCoverage(entries: CoverageReport['entries'], files: ReadonlyArray<string>, roots: ReadonlyArray<string> = []): Map<string, { covered: number; total: number }> {
    const bySuffix = suffixIndex(files);
    const cleanRoots = roots.map((root) => normalise(root).toLowerCase().replace(/\/+$/, '')).filter(Boolean);
    const result = new Map<string, { covered: number; total: number }>();
    for (const entry of entries) {
        const target = coverageTarget(entry.path, cleanRoots, bySuffix);
        if (target) {
            const previous = result.get(target) ?? { covered: 0, total: 0 };
            result.set(target, { covered: previous.covered + entry.covered, total: previous.total + entry.total });
        }
    }
    return result;
}

/** Every path suffix (lower case) of every file, to the files that end with it. */
function suffixIndex(files: ReadonlyArray<string>): Map<string, string[]> {
    const bySuffix = new Map<string, string[]>();
    for (const file of files) {
        const parts = normalise(file).toLowerCase().split('/');
        for (let i = 0; i < parts.length; i += 1) {
            const key = parts.slice(i).join('/');
            bySuffix.set(key, [...(bySuffix.get(key) ?? []), file]);
        }
    }
    return bySuffix;
}

/** The city file a report path names: the longest suffix naming one file, whole or of two segments at least. */
function coverageTarget(entryPath: string, roots: ReadonlyArray<string>, bySuffix: Map<string, string[]>): string | null {
    let path = normalise(entryPath).toLowerCase();
    const root = roots.find((candidate) => path.startsWith(`${candidate}/`));
    if (root) { path = path.slice(root.length + 1); }
    const parts = path.replace(/^\/+/, '').split('/');
    for (let i = 0; i < parts.length; i += 1) {
        const key = parts.slice(i).join('/');
        const list = bySuffix.get(key);
        if (list) {
            const whole = parts.length - i >= 2 || normalise(list[0]).toLowerCase() === key;
            return list.length === 1 && whole ? list[0] : null;
        }
    }
    return null;
}

export interface TestEvidenceInput {
    /** City files, relative to the analysed root. */
    files: ReadonlyArray<string>;
    /** The analysed folder relative to the repository root ('' at the root). */
    scopePrefix?: string;
    /** Tracked repository paths (for the test pairing). */
    trackedFiles?: Iterable<string>;
    commits: ReadonlyArray<ForecastCommit>;
    coverage?: { report: CoverageReport; roots: ReadonlyArray<string> } | null;
    /** Stems the repository's test files refer to (referencedStems over their text), when the host read them. */
    testReferences?: ReadonlySet<string>;
}

/** The file's extension, lower case ('' when it has none). */
function extensionOf(file: string): string {
    const name = normalise(file).split('/').pop() ?? '';
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

/**
 * Fills `byFile` from the coverage report for the files of the languages it
 * covers, and returns those files. A report covers a language when it lists
 * at least one city file with that extension: a file of such a language the
 * report does not list was loaded by no test (0%), while a file of another
 * language (a coverage.py report in a project with TypeScript too) says
 * nothing about it and is left to the history.
 */
function coverageEvidence(input: TestEvidenceInput, sourceFiles: readonly string[], byFile: Map<string, ClimateFileTests | null>): Set<string> {
    const done = new Set<string>();
    const coverage = input.coverage?.report;
    if (!coverage?.entries.length) { return done; }
    const matched = matchCoverage(coverage.entries, sourceFiles, input.coverage?.roots ?? []);
    const languages = new Set(Array.from(matched.keys(), extensionOf));
    for (const file of sourceFiles) {
        if (!languages.has(extensionOf(file))) { continue; }
        const entry = matched.get(file);
        const ratio = entry && entry.total > 0 ? entry.covered / entry.total : 0;
        byFile.set(file, { score: round(ratio), source: 'coverage', coverage: round(ratio) });
        done.add(file);
    }
    return done;
}

export interface TestEvidenceResult {
    byFile: Map<string, ClimateFileTests | null>;
    /** Where most of the evidence comes from: the report when there is one that matched. */
    source: 'coverage' | 'history' | 'none';
    /** The report covers some languages and the history the rest. */
    mixed: boolean;
}

/** Test evidence per city file (null for test files and for files nothing is known about). */
export function testEvidence(input: TestEvidenceInput): TestEvidenceResult {
    const prefix = normalise(input.scopePrefix ?? '').replace(/\/+$/, '');
    const repoPath = (file: string) => (prefix ? `${prefix}/${normalise(file)}` : normalise(file));
    const byFile = new Map<string, ClimateFileTests | null>();
    const sourceFiles = input.files.filter((file) => !isTestPath(repoPath(file)));
    input.files.forEach((file) => { byFile.set(file, null); });
    const covered = coverageEvidence(input, sourceFiles, byFile);
    const rest = sourceFiles.filter((file) => !covered.has(file));
    const fromReport = covered.size > 0;
    if (!rest.length) {
        return { byFile, source: fromReport ? 'coverage' : 'none', mixed: false };
    }
    if (!historyEvidence(input, rest, repoPath, byFile)) {
        return { byFile, source: fromReport ? 'coverage' : 'none', mixed: false };
    }
    return { byFile, source: fromReport ? 'coverage' : 'history', mixed: fromReport };
}

/** Fills `byFile` from the Git history for `files`; false when there is no history to read. */
function historyEvidence(input: TestEvidenceInput, files: readonly string[], repoPath: (file: string) => string, byFile: Map<string, ClimateFileTests | null>): boolean {
    const tracked = input.trackedFiles ? Array.from(input.trackedFiles) : input.files.map(repoPath);
    const stems = testStemsOf(tracked);
    if (!stems.size && !input.commits.length) { return false; }
    const coChange = testCoChange(input.commits);
    const projectShare = projectTestShare(input.commits);
    const references = input.testReferences;
    for (const file of files) {
        const own = sourceStems(file);
        const paired = own.some((stem) => stems.has(stem));
        const referenced = references ? own.slice(0, 1).some((stem) => references.has(stem)) : undefined;
        byFile.set(file, historyTestScore(paired, coChange.get(repoPath(file)), { referenced, projectShare }));
    }
    return true;
}

function round(value: number): number {
    return Math.round(value * 1000) / 1000;
}
