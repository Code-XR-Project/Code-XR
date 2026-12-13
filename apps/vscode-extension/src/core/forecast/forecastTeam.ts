/**
 * Team ghosts (#1008, TG1): the team history of a forecast city. From the
 * commits the forecast already read (one `git log` pass, forecastService.ts)
 * and the dataset it built, this works out who touched which city file and
 * when (the replay the ghosts act out, TG2), each file's birth and creator,
 * the folder areas with who to ask about each, and the newcomer tour's
 * script (TG3, forecastTeamTour.ts) in one locale.
 *
 * Authors keep the Knowledge layer's indices (#640) and are appended after
 * them, so a person has the same colour in both layers. Renames are
 * followed to the city's current paths; files the city does not draw
 * (deleted, outside the analysed folder, not source) are dropped.
 *
 * Pure: vscode-free, shared by both hosts (the Code-XR IDE imports it
 * through `@codexr/core`). Erasable TypeScript only.
 */
import { isFixCommit } from './forecastGitLog';
import { initialsOf, resolveAuthorIdentities } from './forecastKnowledge';
import { authorIdentity } from './forecastMiner';
import type { ForecastCommit, ForecastDataset } from './forecastModels';
import {
    TEAM_LIMITS, type TeamArea, type TeamAuthor, type TeamAuthorNames, type TeamEvent, type TeamHistory, type TeamLocale,
} from './forecastTeamModels';
import { TEAM_TEXT } from './forecastTeamText';
import { buildTeamTour } from './forecastTeamTour';

export interface TeamBuildInput {
    /** Oldest first, as the forecast read them. */
    commits: ReadonlyArray<ForecastCommit>;
    dataset: ForecastDataset;
    /** The analysed folder relative to the repository root ("" for the root). */
    scopePrefix?: string;
    locale?: TeamLocale;
    authorNames?: TeamAuthorNames;
    now?: number;
    /** A commit touching more files than this is a mass change (the miner's own bulk threshold). */
    bulkThreshold?: number;
    maxEvents?: number;
}

const DELETED = '\u0000deleted';
const DAY_MS = 86_400_000;

function normalisePrefix(prefix: string | undefined): string {
    const clean = String(prefix ?? '').replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');
    return clean ? `${clean}/` : '';
}

/**
 * The path each (commit, file change) has in the newest tree, walking the
 * history backwards: a rename maps the old path to wherever the new one
 * ends up; a deletion maps the path to nothing for every older commit.
 * Returns, per commit, the final paths of its changes (DELETED when gone).
 */
export function finalPaths(commits: ReadonlyArray<ForecastCommit>): string[][] {
    const finalOf = new Map<string, string>();
    const resolve = (path: string): string => finalOf.get(path) ?? path;
    const out: string[][] = new Array(commits.length);
    for (let i = commits.length - 1; i >= 0; i -= 1) {
        const commit = commits[i];
        for (const gone of commit.deleted) { finalOf.set(gone, DELETED); }
        out[i] = commit.files.map((change) => resolve(change.path));
        commit.files.forEach((change, k) => {
            if (change.previousPath && change.previousPath !== change.path) {
                finalOf.set(change.previousPath, out[i][k]);
            }
        });
    }
    return out;
}

/** The areas of a city: top-level folders, the dominant one split one level deeper (pure). */
export function areaKeys(paths: readonly string[]): string[] {
    const depthOf = new Map<string, number>();
    const keyAt = (path: string, depth: number): string => {
        const parts = path.split('/');
        parts.pop();
        return parts.slice(0, depth).join('/');
    };
    let keys = paths.map((path) => keyAt(path, 1));
    // Split an area holding most of the city (a lone "src") while it still has sub-folders.
    for (let round = 0; round < 3; round += 1) {
        const counts = new Map<string, number>();
        keys.forEach((key) => counts.set(key, (counts.get(key) ?? 0) + 1));
        const [biggest, size] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
        if (!biggest || size <= paths.length * 0.6) { break; }
        const depth = (depthOf.get(biggest) ?? 1) + 1;
        const children = new Set<string>();
        paths.forEach((path, i) => { if (keys[i] === biggest) { children.add(keyAt(path, depth)); } });
        if (children.size < 2) { break; }
        keys = keys.map((key, i) => {
            if (key !== biggest) { return key; }
            const child = keyAt(paths[i], depth);
            depthOf.set(child, depth);
            return child;
        });
    }
    return keys;
}

interface AuthorTable {
    authors: TeamAuthor[];
    indexOfGroup: Map<number, number>;
}

interface CommitTally {
    commits: number[];
    fixes: number[];
    first: Array<number | null>;
    last: Array<number | null>;
}

/** Commits, fixes, first and last commit time of each identity group. */
function tallyCommits(commits: ReadonlyArray<ForecastCommit>, groupCount: number, groupOf: (commit: ForecastCommit) => number): CommitTally {
    const tally: CommitTally = {
        commits: new Array<number>(groupCount).fill(0),
        fixes: new Array<number>(groupCount).fill(0),
        first: new Array<number | null>(groupCount).fill(null),
        last: new Array<number | null>(groupCount).fill(null),
    };
    for (const commit of commits) {
        const group = groupOf(commit);
        if (group < 0) { continue; }
        const t = commit.time * 1000;
        tally.commits[group] += 1;
        if (isFixCommit(commit.subject)) { tally.fixes[group] += 1; }
        tally.first[group] = Math.min(tally.first[group] ?? t, t);
        tally.last[group] = Math.max(tally.last[group] ?? t, t);
    }
    return tally;
}

/** Initials not taken yet: "A.B.", then "A.B.2", "A.B.3"... */
function uniqueInitials(name: string, taken: Set<string>): string {
    const base = initialsOf(name);
    let initials = base;
    for (let n = 2; taken.has(initials); n += 1) { initials = `${base}${n}`; }
    taken.add(initials);
    return initials;
}

/** The team's authors: the Knowledge layer's first (same index), then everyone else by commits. */
function authorTable(commits: ReadonlyArray<ForecastCommit>, dataset: ForecastDataset): AuthorTable & { groupOf: (commit: ForecastCommit) => number } {
    const identities = resolveAuthorIdentities(commits);
    const groupOf = (commit: ForecastCommit): number => identities.groupOf(authorIdentity(commit));
    const tally = tallyCommits(commits, identities.names.length, groupOf);
    const groupByName = new Map<string, number>();
    identities.names.forEach((name, group) => { if (!groupByName.has(name)) { groupByName.set(name, group); } });
    const indexOfGroup = new Map<number, number>();
    const authors: TeamAuthor[] = [];
    const activeSince = dataset.knowledge?.activeSince ?? null;
    const make = (group: number, name: string, initials: string, knowledgeIndex: number, active: boolean): TeamAuthor => ({
        name, initials, knowledge: knowledgeIndex,
        commits: tally.commits[group] ?? 0,
        events: 0,
        fixes: tally.fixes[group] ?? 0,
        firstAt: tally.first[group] ?? null,
        lastAt: tally.last[group] ?? null,
        active,
        areas: [],
    });
    (dataset.knowledge?.authors ?? []).forEach((author, index) => {
        const group = groupByName.get(author.name) ?? -1;
        if (group >= 0 && !indexOfGroup.has(group)) { indexOfGroup.set(group, index); }
        authors.push(make(group, author.name, author.initials, index, author.active));
    });
    const taken = new Set(authors.map((author) => author.initials));
    const rest = identities.names.map((_, group) => group).filter((group) => !indexOfGroup.has(group) && tally.commits[group] > 0)
        .sort((a, b) => (tally.commits[b] - tally.commits[a]) || (identities.names[a] < identities.names[b] ? -1 : 1));
    for (const group of rest) {
        const name = identities.names[group];
        const last = tally.last[group];
        const active = activeSince !== null && last !== null && last >= activeSince;
        indexOfGroup.set(group, authors.length);
        authors.push(make(group, name, uniqueInitials(name, taken), -1, active));
    }
    return { authors, indexOfGroup, groupOf };
}

/** The city indices a commit's changes landed on (each once), in change order. */
function touchedIndices(paths: readonly string[], prefix: string, cityIndex: Map<string, number>): number[] {
    const touched: number[] = [];
    for (const path of paths) {
        const index = path !== DELETED && path.startsWith(prefix) ? cityIndex.get(path.slice(prefix.length)) : undefined;
        if (index !== undefined && !touched.includes(index)) { touched.push(index); }
    }
    return touched;
}

function eventOf(commit: ForecastCommit, author: number, touched: number[], bulkThreshold: number): TeamEvent {
    const event: TeamEvent = { t: commit.time * 1000, a: author, f: touched.slice(0, TEAM_LIMITS.filesPerEvent) };
    if (touched.length > event.f.length) { event.more = touched.length - event.f.length; }
    if (isFixCommit(commit.subject)) { event.fix = 1; }
    if (commit.files.length > bulkThreshold) { event.bulk = 1; }
    const subject = commit.subject.trim();
    if (subject) { event.s = subject.length > TEAM_LIMITS.subjectChars ? `${subject.slice(0, TEAM_LIMITS.subjectChars - 3)}...` : subject; }
    if (commit.hash) { event.h = commit.hash.slice(0, 8); }
    return event;
}

/** Replays the commits onto the city: events, births and creators. */
function replay(input: TeamBuildInput, table: ReturnType<typeof authorTable>, cityIndex: Map<string, number>, prefix: string) {
    const { commits } = input;
    const finals = finalPaths(commits);
    const fileCount = cityIndex.size;
    const born = new Array<number | null>(fileCount).fill(null);
    const creator = new Array<number>(fileCount).fill(-1);
    const bulkThreshold = input.bulkThreshold ?? 50;
    const events: TeamEvent[] = [];
    let skipped = 0;
    commits.forEach((commit, i) => {
        const author = table.indexOfGroup.get(table.groupOf(commit)) ?? -1;
        const touched = touchedIndices(finals[i], prefix, cityIndex);
        if (!touched.length || author < 0) {
            skipped += 1;
            return;
        }
        const event = eventOf(commit, author, touched, bulkThreshold);
        for (const index of touched) {
            if (born[index] === null) {
                born[index] = event.t;
                creator[index] = author;
            }
        }
        events.push(event);
    });
    const maxEvents = Math.max(1, input.maxEvents ?? TEAM_LIMITS.events);
    return { born, creator, cityCommits: events.length, events: events.length > maxEvents ? events.slice(events.length - maxEvents) : events, skipped };
}

function countOwners(owners: ReadonlyArray<{ author: number; significant: boolean }>, counts: Map<number, number>): void {
    for (const owner of owners) {
        if (owner.significant && owner.author >= 0) { counts.set(owner.author, (counts.get(owner.author) ?? 0) + 1); }
    }
}

/** Who owns an area's files (by files owned), how many are orphaned, and its busiest file. */
function areaOwners(dataset: ForecastDataset, files: readonly number[]): { people: Array<[number, number]>; orphaned: number; hot: number } {
    const counts = new Map<number, number>();
    let orphaned = 0;
    let hot = -1;
    let hotScore = -1;
    for (const index of files) {
        const file = dataset.files[index];
        if (file.knowledge?.orphaned) { orphaned += 1; }
        countOwners(file.knowledge?.owners ?? [], counts);
        const score = (file.recent?.changes ?? 0) + file.pChange;
        if (score > hotScore) { hotScore = score; hot = index; }
    }
    return { people: [...counts.entries()].sort((a, b) => (b[1] - a[1]) || (a[0] - b[0])), orphaned, hot };
}

function buildAreas(dataset: ForecastDataset, keys: readonly string[], events: readonly TeamEvent[], lastAt: number | null, authors: readonly TeamAuthor[]): TeamArea[] {
    const byKey = new Map<string, number[]>();
    keys.forEach((key, index) => { byKey.set(key, [...(byKey.get(key) ?? []), index]); });
    const since = lastAt === null ? Infinity : lastAt - TEAM_LIMITS.recentDays * DAY_MS;
    const areaOf = new Map<number, string>();
    keys.forEach((key, index) => areaOf.set(index, key));
    const recent = new Map<string, number>();
    const last = new Map<string, number>();
    for (const event of events) {
        const seen = new Set(event.f.map((index) => areaOf.get(index) ?? ''));
        for (const key of seen) {
            if (event.t >= since) { recent.set(key, (recent.get(key) ?? 0) + 1); }
            last.set(key, Math.max(last.get(key) ?? 0, event.t));
        }
    }
    const areas = [...byKey.entries()].map(([path, files]): TeamArea => {
        const { people, orphaned, hot } = areaOwners(dataset, files);
        return {
            path,
            files,
            people,
            ask: people.filter(([author]) => authors[author]?.active).slice(0, 2).map(([author]) => author),
            orphaned,
            recent: recent.get(path) ?? 0,
            lastAt: last.get(path) ?? null,
            hot,
        };
    });
    return areas.sort((a, b) => (b.files.length - a.files.length) || (a.path < b.path ? -1 : 1)).slice(0, TEAM_LIMITS.areas);
}

/**
 * Drops the people the city never sees (a docs-only contributor, a commit
 * outside the analysed folder): only the Knowledge layer's authors and those
 * with a replayed commit or a file they created stay. The Knowledge authors
 * come first, so their indices do not move; events and creators are remapped.
 */
function pruneAuthors(table: AuthorTable, played: { events: TeamEvent[]; creator: number[] }): void {
    const created = new Set(played.creator);
    const remap = new Map<number, number>();
    const kept: TeamAuthor[] = [];
    table.authors.forEach((author, index) => {
        if (author.knowledge < 0 && author.events === 0 && !created.has(index)) { return; }
        remap.set(index, kept.length);
        kept.push(author);
    });
    table.authors = kept;
    played.events.forEach((event) => { event.a = remap.get(event.a) ?? -1; });
    played.creator.forEach((author, i) => { played.creator[i] = author < 0 ? -1 : remap.get(author) ?? -1; });
}

// ------------------------------------------------------------------ privacy

/** "Dev 3" / "D3": the pseudonym of author `index` (stable for one history). */
export function pseudonymOf(index: number): { name: string; initials: string } {
    return { name: `Dev ${index + 1}`, initials: `D${index + 1}` };
}

/**
 * Removes every real name, initials and commit subject from a forecast
 * dataset (its Knowledge block) and its team history, in place: the
 * `anonymous` mode of `team.authorNames`. Done before anything is written,
 * so names never reach the analysis folder nor a collaboration guest.
 * Pseudonyms follow the team history's indices, which start with the
 * Knowledge layer's, so both name a person the same way.
 */
export function anonymiseTeam(dataset: ForecastDataset | null, team: TeamHistory | null): void {
    dataset?.knowledge?.authors.forEach((author, index) => {
        const pseudonym = pseudonymOf(index);
        author.name = pseudonym.name;
        author.initials = pseudonym.initials;
    });
    if (!team) { return; }
    team.authorNames = 'anonymous';
    team.authors.forEach((author, index) => {
        const pseudonym = pseudonymOf(index);
        author.name = pseudonym.name;
        author.initials = pseudonym.initials;
    });
    team.events.forEach((event) => { delete event.s; delete event.h; });
}

// ------------------------------------------------------------------ entry point

/** Each author's replayed commits and areas (where those commits landed most). */
function countAuthorEvents(authors: TeamAuthor[], events: readonly TeamEvent[], keys: readonly string[]): void {
    const areaTouches = authors.map(() => new Map<string, number>());
    for (const event of events) {
        authors[event.a].events += 1;
        const map = areaTouches[event.a];
        for (const index of event.f) { map.set(keys[index], (map.get(keys[index]) ?? 0) + 1); }
    }
    authors.forEach((author, index) => {
        author.areas = [...areaTouches[index].entries()].sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1)).slice(0, 3).map(([key]) => key);
    });
}

/** The team history of a forecast (null when the forecast has no city). */
export function buildTeamHistory(input: TeamBuildInput): TeamHistory | null {
    const { dataset } = input;
    if (dataset.status !== 'ready' || !dataset.files.length) { return null; }
    const prefix = normalisePrefix(input.scopePrefix);
    const paths = dataset.files.map((file) => file.path);
    const cityIndex = new Map(paths.map((path, index) => [path, index]));
    const table = authorTable(input.commits, dataset);
    const played = replay(input, table, cityIndex, prefix);
    const keys = areaKeys(paths);
    countAuthorEvents(table.authors, played.events, keys);
    pruneAuthors(table, played);
    const first = input.commits[0];
    const last = input.commits[input.commits.length - 1];
    const span = { from: first ? first.time * 1000 : null, to: last ? last.time * 1000 : null };
    const locale = input.locale ?? 'en';
    const authorNames = input.authorNames ?? 'initials';
    const team: Omit<TeamHistory, 'tour'> = {
        schemaVersion: 1,
        revision: dataset.revision,
        rootName: dataset.rootName,
        generatedAt: input.now ?? Date.now(),
        authorNames,
        files: paths,
        born: played.born,
        creator: played.creator,
        authors: table.authors,
        events: played.events,
        cityCommits: played.cityCommits,
        skipped: played.skipped,
        span,
        areas: buildAreas(dataset, keys, played.events, span.to, table.authors),
    };
    const stops = buildTeamTour({ dataset, team, text: TEAM_TEXT[locale], keys });
    const history: TeamHistory = { ...team, tour: { locale, stops, narrator: 'script' } };
    // The dataset is the caller's to anonymise (forecastService.ts): this stays free of side effects.
    if (authorNames === 'anonymous') { anonymiseTeam(null, history); }
    return history;
}
