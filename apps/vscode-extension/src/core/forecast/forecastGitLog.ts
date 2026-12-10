/**
 * Reads the history Code Forecast learns from: one `git log --numstat
 * --summary` pass (docs/forecast/README.md). Parsing is pure so the tests
 * feed it text; `forecastGitArgs` is the command the service streams.
 */
import type { ForecastCommit, ForecastFileChange } from './forecastModels';

/** Record and field separators of the pretty format (ASCII RS / US). */
const RECORD = '\x1e';
const FIELD = '\x1f';

/** Rename detection is skipped silently past this many candidates; the monorepo move alone needs ~4,400. */
const RENAME_LIMIT = 10000;

/**
 * The `git log` arguments, oldest commit first. `revision` pins the history
 * (the evaluation harness reads repositories at fixed commits); the service
 * reads HEAD.
 */
export function forecastGitArgs(maxCommits: number, revision?: string): string[] {
    return [
        '-c', `diff.renameLimit=${RENAME_LIMIT}`, '-c', 'core.quotePath=false',
        'log', '--no-merges', '--numstat', '--summary', '-M', '--reverse',
        `--max-count=${Math.max(1, Math.floor(maxCommits))}`,
        // The name goes last so logs written without it (tests, older fixtures) still parse.
        `--format=${RECORD}%H${FIELD}%at${FIELD}%ae${FIELD}%s${FIELD}%an`,
        ...(revision ? [revision, '--'] : []),
    ];
}

/**
 * Commit messages that announce a bug fix. A heuristic, as in the SZZ
 * family of defect studies: it misses silent fixes and counts a few
 * "fix typo" commits (docs/forecast/README.md, limitations).
 */
const FIX_PATTERN = /\b(fix(e[sd]|ing)?|bug(s|fix(es)?)?|hotfix(es)?|regression|crash(es|ed)?|broken|repair(s|ed)?)\b/i;

export function isFixMessage(subject: string): boolean {
    return FIX_PATTERN.test(subject);
}

/** A revert undoes a change that turned out wrong: the files it touches needed repair. */
const REVERT_PATTERN = /^\s*(revert|roll(ing)? ?back)\b/i;

/**
 * The v2 fix label (#626): the subject keywords, plus reverts. A "fixes #N"
 * issue reference is deliberately NOT a fix: GitHub closes any issue with
 * it, and on jsoup two thirds of such commits add features
 * (docs/forecast/README.md, threats to validity).
 */
export function isFixCommit(subject: string): boolean {
    return FIX_PATTERN.test(subject) || REVERT_PATTERN.test(subject);
}

/**
 * The two shapes numstat prints a rename in: `old => new` and
 * `dir/{old => new}/rest` (either side of the braces may be empty).
 */
export function parseRenamePath(raw: string): { path: string; previousPath?: string } {
    const braces = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(raw);
    if (braces) {
        const [, prefix, before, after, suffix] = braces;
        const join = (middle: string) => `${prefix}${middle}${suffix}`.replace(/\/{2,}/g, '/');
        return { path: join(after), previousPath: join(before) };
    }
    const plain = raw.split(' => ');
    if (plain.length === 2) {
        return { path: plain[1], previousPath: plain[0] };
    }
    return { path: raw };
}

function parseHeader(line: string): ForecastCommit {
    const [hash, time, author, ...rest] = line.slice(1).split(FIELD);
    // Five fields: the author name (#640) follows the subject.
    const name = rest.length >= 2 ? rest.pop() : undefined;
    const commit: ForecastCommit = { hash: hash ?? '', time: Number(time) || 0, author: (author ?? '').toLowerCase(), subject: rest.join(FIELD), files: [], deleted: [] };
    if (name !== undefined) { commit.name = name.trim(); }
    return commit;
}

/** Incremental parser: feed lines (as streamed), then `finish()`. */
export class ForecastLogParser {
    private readonly commits: ForecastCommit[] = [];
    private current: ForecastCommit | null = null;

    public push(line: string): void {
        if (line.startsWith(RECORD)) {
            this.flush();
            this.current = parseHeader(line);
            return;
        }
        if (this.current && line.trim()) {
            this.pushBody(this.current, line);
        }
    }

    private pushBody(current: ForecastCommit, line: string): void {
        const numstat = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
        if (numstat) {
            const binary = numstat[1] === '-' || numstat[2] === '-';
            const change: ForecastFileChange = {
                ...parseRenamePath(numstat[3]),
                added: binary ? 0 : Number(numstat[1]),
                deleted: binary ? 0 : Number(numstat[2]),
                binary,
            };
            current.files.push(change);
            return;
        }
        const deletion = /^ delete mode \d+ (.+)$/.exec(line);
        if (deletion) {
            current.deleted.push(deletion[1]);
        }
    }

    public finish(): ForecastCommit[] {
        this.flush();
        return this.commits;
    }

    private flush(): void {
        if (this.current) {
            this.commits.push(this.current);
            this.current = null;
        }
    }
}

export function parseForecastLog(text: string): ForecastCommit[] {
    const parser = new ForecastLogParser();
    for (const line of text.split(/\r?\n/)) {
        parser.push(line);
    }
    return parser.finish();
}
