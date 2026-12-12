import { addMetrics, deltaTone, subtractMetrics, ZERO_METRICS, type FileSideMetrics, type FileVersionDelta, type MetricDeltaTone } from './fileVersionMetrics';

export type { FileSideMetrics, MetricDeltaTone } from './fileVersionMetrics';

/**
 * #946 (M6): what a branch did to the code, per file, before it becomes a
 * pull request: every file changed since a base (the last commit, or the
 * merge base with another branch), its line counts, and for each source file
 * the analyser measures the change in total cyclomatic complexity, lines of
 * code and function count, with a total for the branch.
 *
 * Pure on purpose (no Node, no `vscode`): the git output and the backend's
 * `functions` payloads come in as text and values, so the Code-XR IDE (its
 * Changes view) and the VS Code extension (the "Compare Branch Metrics
 * Against..." command) read them with the same rules. The metrics of the two
 * versions of each file come from fileVersionMetrics.ts (shared with #948);
 * branchMetricsCompare.ts runs git and the backend around both.
 */

/** `commit`: the working tree against the last commit (HEAD); `branch`: against the merge base with another branch. */
export type BranchCompareMode = 'commit' | 'branch';

export type BranchFileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface BranchChangedFile {
    /** Relative to the compared folder, forward slashes; the new path of a rename. */
    readonly path: string;
    /** The path at the base, for a rename; else null. */
    readonly oldPath: string | null;
    readonly status: BranchFileStatus;
    readonly additions: number;
    readonly deletions: number;
    readonly binary: boolean;
}

/**
 * - `measured`: the analyser read at least one side;
 * - `unsupported`: a file the analyser does not read (a README, an image, a language it does not cover);
 * - `over-limit`: a source file left out because the branch changed more files than are measured.
 */
export type BranchFileMeasure = 'measured' | 'unsupported' | 'over-limit';

export type BranchDeltaTone = MetricDeltaTone;

export interface BranchFileDelta extends BranchChangedFile {
    readonly measure: BranchFileMeasure;
    /** Null when the file does not exist at the base (or was not measured). */
    readonly before: FileSideMetrics | null;
    /** Null when the file does not exist now (or was not measured). */
    readonly after: FileSideMetrics | null;
    /** `after - before`, a missing side counting as zero; null when not measured. */
    readonly delta: FileSideMetrics | null;
    readonly tone: BranchDeltaTone;
}

export interface BranchCompareBase {
    readonly mode: BranchCompareMode;
    /** What the person picked: "HEAD" for `commit`, a branch name for `branch`. */
    readonly ref: string;
    /** The commit compared against (the merge base for `branch`), full hash. */
    readonly commit: string;
}

export interface BranchMetricsReport {
    readonly base: BranchCompareBase;
    readonly files: readonly BranchFileDelta[];
    readonly totals: {
        readonly before: FileSideMetrics;
        readonly after: FileSideMetrics;
        readonly delta: FileSideMetrics;
        readonly additions: number;
        readonly deletions: number;
        /** Files with metrics on at least one side. */
        readonly measuredFiles: number;
    };
    readonly tone: BranchDeltaTone;
    /** Source files left out over the limit. */
    readonly notMeasured: number;
    /** The limit that was applied. */
    readonly maxFiles: number;
}

/** How many changed source files are measured by default (two backend runs' worth of work, a few seconds). */
export const DEFAULT_MAX_MEASURED_FILES = 80;

function slashes(value: string): string {
    return value.replace(/\\/g, '/');
}

/**
 * `git diff -z --name-status -M <commit>`: one entry per changed path. A copy
 * counts as added; a type change as modified.
 */
export function parseNameStatus(output: string): { readonly path: string; readonly oldPath: string | null; readonly status: BranchFileStatus }[] {
    const tokens = output.split('\0');
    const entries: { path: string; oldPath: string | null; status: BranchFileStatus }[] = [];
    let index = 0;
    const take = (): string => slashes(tokens[index++] ?? '');
    while (index < tokens.length) {
        const letter = take().trim()[0];
        if (!letter) {
            continue;
        }
        const first = take();
        const second = letter === 'R' || letter === 'C' ? take() : '';
        const entry = nameStatusEntry(letter, first, second);
        if (entry) {
            entries.push(entry);
        }
    }
    return entries;
}

/** One entry of the name-status list: a rename has both paths, a copy is a new file. */
function nameStatusEntry(letter: string, first: string, second: string): { path: string; oldPath: string | null; status: BranchFileStatus } | null {
    if (letter === 'R') {
        return second ? { path: second, oldPath: first, status: 'renamed' } : null;
    }
    if (letter === 'C') {
        return second ? { path: second, oldPath: null, status: 'added' } : null;
    }
    if (!first) {
        return null;
    }
    return { path: first, oldPath: null, status: letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : 'modified' };
}

/** `git diff -z --numstat -M <commit>`: lines added and removed per (new) path; binary files have no counts. */
export function parseNumstat(output: string): Map<string, { readonly additions: number; readonly deletions: number; readonly binary: boolean }> {
    const counts = new Map<string, { additions: number; deletions: number; binary: boolean }>();
    const tokens = output.split('\0');
    for (let index = 0; index < tokens.length;) {
        const record = tokens[index] ?? '';
        index += 1;
        const match = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(record.replace(/^\n/, ''));
        if (!match) {
            continue;
        }
        let filePath = match[3] ?? '';
        if (filePath === '') {
            // A rename: the old and the new path follow as their own tokens.
            filePath = tokens[index + 1] ?? '';
            index += 2;
        }
        const binary = match[1] === '-' || match[2] === '-';
        counts.set(slashes(filePath), { additions: binary ? 0 : Number(match[1]), deletions: binary ? 0 : Number(match[2]), binary });
    }
    return counts;
}

/** `git ls-files -z --others --exclude-standard`: the untracked files, which a branch's work includes until committed. */
export function parseUntracked(output: string): string[] {
    return output.split('\0').map((entry) => slashes(entry.trim())).filter(Boolean);
}

/** The changed files of the comparison, sorted by path: tracked changes with their counts, then untracked files as added. */
export function mergeChangedFiles(
    nameStatus: readonly { readonly path: string; readonly oldPath: string | null; readonly status: BranchFileStatus }[],
    numstat: ReadonlyMap<string, { readonly additions: number; readonly deletions: number; readonly binary: boolean }>,
    untracked: readonly { readonly path: string; readonly lines: number; readonly binary: boolean }[],
): BranchChangedFile[] {
    const files = new Map<string, BranchChangedFile>();
    for (const entry of nameStatus) {
        const counts = numstat.get(entry.path) ?? { additions: 0, deletions: 0, binary: false };
        files.set(entry.path, { ...entry, ...counts });
    }
    for (const entry of untracked) {
        if (!files.has(entry.path)) {
            files.set(entry.path, { path: entry.path, oldPath: null, status: 'added', additions: entry.binary ? 0 : entry.lines, deletions: 0, binary: entry.binary });
        }
    }
    return [...files.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Lines of a text, as git counts an added file (a last line without a newline still counts). */
export function countLines(text: string): number {
    if (text === '') {
        return 0;
    }
    const newlines = text.split('\n').length - 1;
    return text.endsWith('\n') ? newlines : newlines + 1;
}

/** A NUL byte in the first 8000 characters, git's own test for a binary file. */
export function looksBinary(text: string): boolean {
    return text.slice(0, 8000).includes('\0');
}

/**
 * The files to measure: the source files (by extension) that are not
 * binary, in path order, up to `max`; the rest of the source files are
 * `skipped`, so the view can say how many were left out.
 */
export function selectMeasured(files: readonly BranchChangedFile[], isSource: (path: string) => boolean, max: number): { readonly measured: readonly BranchChangedFile[]; readonly skipped: readonly BranchChangedFile[] } {
    const candidates = files.filter((file) => !file.binary && (isSource(file.path) || (file.oldPath !== null && isSource(file.oldPath))));
    const limit = Math.max(0, Math.floor(max));
    return { measured: candidates.slice(0, limit), skipped: candidates.slice(limit) };
}

/**
 * The report: each changed file with its metrics when its versions were
 * measured (`deltas`, by path), the files over the limit marked
 * `over-limit`, and the branch's totals over the measured files.
 */
export function buildBranchReport(
    base: BranchCompareBase,
    files: readonly BranchChangedFile[],
    deltas: readonly FileVersionDelta[],
    skipped: readonly BranchChangedFile[],
    maxFiles: number,
): BranchMetricsReport {
    const byPath = new Map(deltas.map((delta) => [delta.path, delta]));
    const left = new Set(skipped.map((file) => file.path));
    let before = ZERO_METRICS;
    let after = ZERO_METRICS;
    let measuredFiles = 0;
    let additions = 0;
    let deletions = 0;
    const rows = files.map((file): BranchFileDelta => {
        additions += file.additions;
        deletions += file.deletions;
        const measured = byPath.get(file.path);
        if (!measured?.measured) {
            return { ...file, measure: left.has(file.path) ? 'over-limit' : 'unsupported', before: null, after: null, delta: null, tone: 'unmeasured' };
        }
        measuredFiles += 1;
        before = addMetrics(before, measured.before);
        after = addMetrics(after, measured.after);
        return { ...file, measure: 'measured', before: measured.before, after: measured.after, delta: measured.delta, tone: measured.tone };
    });
    const delta = subtractMetrics(after, before);
    return {
        base,
        files: rows,
        totals: { before, after, delta, additions, deletions, measuredFiles },
        tone: measuredFiles > 0 ? deltaTone(delta) : 'unmeasured',
        notMeasured: left.size,
        maxFiles,
    };
}

// ---- Bases ---------------------------------------------------------------------

/**
 * `git for-each-ref --format=%(refname) refs/heads refs/remotes`: the
 * branches in git's order, local ones as "main", remote ones as
 * "origin/main", without a remote's HEAD.
 */
export function parseBranches(output: string): string[] {
    const names = output.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.endsWith('/HEAD'))
        .map((line) => line.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\//, ''));
    return [...new Set(names.filter(Boolean))];
}

/**
 * The branch to compare against when the person picked none: the
 * repository's default branch (the remote's HEAD, as a local branch when
 * there is one), else main, master, develop or trunk, else null. Never the
 * current branch.
 */
export function defaultBaseBranch(branches: readonly string[], remoteHead: string | null, current: string | null): string | null {
    const available = branches.filter((name) => name !== current);
    const head = remoteHead?.trim().replace(/^refs\/remotes\//, '') ?? '';
    if (head) {
        const local = head.includes('/') ? head.slice(head.indexOf('/') + 1) : head;
        if (available.includes(local)) {
            return local;
        }
        if (available.includes(head)) {
            return head;
        }
    }
    for (const name of ['main', 'master', 'develop', 'trunk']) {
        if (available.includes(name)) {
            return name;
        }
        const remote = available.find((branch) => branch.endsWith(`/${name}`));
        if (remote) {
            return remote;
        }
    }
    return null;
}

/** A branch name the IDE or the extension may hand to git: no option, no revision syntax. */
export function isSafeRefName(name: string): boolean {
    return name.length > 0 && name.length <= 250 && !name.startsWith('-') && !/[\s~^:?*[\\\0]|\.\.|@\{/.test(name) && !name.endsWith('.lock') && !name.endsWith('/');
}

// ---- Text ----------------------------------------------------------------------

/** "+3", "-2", "0". */
export function signed(value: number): string {
    return value > 0 ? `+${value}` : String(value);
}

/** The base as one line: "main (merge base 1a2b3c4)" or "the last commit (1a2b3c4)". */
export function baseLabel(base: BranchCompareBase): string {
    const short = base.commit.slice(0, 7);
    return base.mode === 'commit' ? `the last commit (${short})` : `${base.ref} (merge base ${short})`;
}

function cell(side: FileSideMetrics | null, key: keyof FileSideMetrics): string {
    return side ? String(side[key]) : '-';
}

function escapeCell(text: string): string {
    return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

const STATUS_LETTER: Readonly<Record<BranchFileStatus, string>> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' };

function plural(count: number): string {
    return count === 1 ? 'file' : 'files';
}

function markdownRow(file: BranchFileDelta): string {
    const name = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
    const counts = file.binary ? 'binary' : `+${file.additions} -${file.deletions}`;
    const lead = `| ${STATUS_LETTER[file.status]} | \`${escapeCell(name)}\` | ${counts} |`;
    if (file.measure !== 'measured' || !file.delta) {
        return `${lead} ${file.measure === 'over-limit' ? 'not measured (over the limit)' : 'no metrics'} | | | | | |`;
    }
    const { before, after, delta } = file;
    return `${lead} ${cell(before, 'complexity')} → ${cell(after, 'complexity')} | ${signed(delta.complexity)} | ${cell(before, 'codeLines')} → ${cell(after, 'codeLines')} | ${signed(delta.codeLines)} | ${cell(before, 'functions')} → ${cell(after, 'functions')} | ${signed(delta.functions)} |`;
}

/**
 * The report as Markdown, the table the VS Code extension shows: one row per
 * changed file (complexity, lines of code and functions, before -> after and
 * the change), a total row, and the note on files left out.
 */
export function branchReportMarkdown(report: BranchMetricsReport, folder: string): string {
    const lines = [
        `# Code-XR branch metrics: ${escapeCell(folder)}`,
        '',
        `Compared against ${baseLabel(report.base)}. ${report.files.length} ${plural(report.files.length)} changed, +${report.totals.additions} -${report.totals.deletions}.`,
        '',
    ];
    if (report.files.length === 0) {
        lines.push('Nothing changed since the base.');
        return `${lines.join('\n')}\n`;
    }
    const { delta } = report.totals;
    lines.push(
        `**Branch total** (${report.totals.measuredFiles} measured ${plural(report.totals.measuredFiles)}): complexity ${signed(delta.complexity)}, lines of code ${signed(delta.codeLines)}, functions ${signed(delta.functions)}.`,
        '',
        '| | File | Lines | Complexity | Δ | LOC | Δ | Functions | Δ |',
        '|---|---|---|---|---|---|---|---|---|',
    );
    lines.push(...report.files.map(markdownRow));
    const { before, after } = report.totals;
    lines.push(`| | **Total** | +${report.totals.additions} -${report.totals.deletions} | ${before.complexity} → ${after.complexity} | **${signed(delta.complexity)}** | ${before.codeLines} → ${after.codeLines} | **${signed(delta.codeLines)}** | ${before.functions} → ${after.functions} | **${signed(delta.functions)}** |`);
    if (report.notMeasured > 0) {
        lines.push('', `${report.notMeasured} ${plural(report.notMeasured)} not measured: only the first ${report.maxFiles} changed source files are analysed.`);
    }
    lines.push('', 'Complexity is the sum of the functions\' cyclomatic complexity; lines of code (LOC) are the analyser\'s NLOC. Files the analyser does not read show their line counts only.');
    return `${lines.join('\n')}\n`;
}
