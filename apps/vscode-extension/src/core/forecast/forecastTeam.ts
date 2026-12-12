/**
 * Team ghosts (#1008, TG1): the team history of a forecast city. From the
 * commits the forecast already read (one `git log` pass, forecastService.ts)
 * and the dataset it built, this works out who touched which city file and
 * when (the replay the ghosts act out, TG2), each file's birth and creator,
 * the folder areas with who to ask about each, and the newcomer tour's
 * script (TG3) in one locale.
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
    type TeamTourRow, type TeamTourStop,
} from './forecastTeamModels';
import { TEAM_TEXT, teamDate, type TeamStrings } from './forecastTeamText';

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
/** Commits that make someone more than a drive-by contributor, for the tour's counts and its people. */
const REGULAR_EVENTS = 3;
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

/** The team's authors: the Knowledge layer's first (same index), then everyone else by commits. */
function authorTable(commits: ReadonlyArray<ForecastCommit>, dataset: ForecastDataset): AuthorTable & { groupOf: (commit: ForecastCommit) => number } {
    const identities = resolveAuthorIdentities(commits);
    const groupCount = identities.names.length;
    const commitsOf = new Array<number>(groupCount).fill(0);
    const fixesOf = new Array<number>(groupCount).fill(0);
    const firstOf = new Array<number | null>(groupCount).fill(null);
    const lastOf = new Array<number | null>(groupCount).fill(null);
    const groupOf = (commit: ForecastCommit): number => identities.groupOf(authorIdentity(commit));
    for (const commit of commits) {
        const group = groupOf(commit);
        if (group < 0) { continue; }
        commitsOf[group] += 1;
        if (isFixCommit(commit.subject)) { fixesOf[group] += 1; }
        const t = commit.time * 1000;
        firstOf[group] = firstOf[group] === null ? t : Math.min(firstOf[group]!, t);
        lastOf[group] = lastOf[group] === null ? t : Math.max(lastOf[group]!, t);
    }
    const knowledge = dataset.knowledge?.authors ?? [];
    const groupByName = new Map<string, number>();
    identities.names.forEach((name, group) => { if (!groupByName.has(name)) { groupByName.set(name, group); } });
    const indexOfGroup = new Map<number, number>();
    const authors: TeamAuthor[] = [];
    const activeSince = dataset.knowledge?.activeSince ?? null;
    const make = (group: number, name: string, initials: string, knowledgeIndex: number, active: boolean): TeamAuthor => ({
        name, initials, knowledge: knowledgeIndex,
        commits: group >= 0 ? commitsOf[group] : 0,
        events: 0,
        fixes: group >= 0 ? fixesOf[group] : 0,
        firstAt: group >= 0 ? firstOf[group] : null,
        lastAt: group >= 0 ? lastOf[group] : null,
        active,
        areas: [],
    });
    knowledge.forEach((author, index) => {
        const group = groupByName.get(author.name) ?? -1;
        if (group >= 0 && !indexOfGroup.has(group)) { indexOfGroup.set(group, index); }
        authors.push(make(group, author.name, author.initials, index, author.active));
    });
    const taken = new Set(authors.map((author) => author.initials));
    const rest = identities.names.map((_, group) => group).filter((group) => !indexOfGroup.has(group) && commitsOf[group] > 0)
        .sort((a, b) => (commitsOf[b] - commitsOf[a]) || (identities.names[a] < identities.names[b] ? -1 : 1));
    for (const group of rest) {
        const name = identities.names[group];
        let initials = initialsOf(name);
        for (let n = 2; taken.has(initials); n += 1) { initials = `${initialsOf(name)}${n}`; }
        taken.add(initials);
        const active = activeSince !== null && lastOf[group] !== null ? lastOf[group]! >= activeSince : false;
        indexOfGroup.set(group, authors.length);
        authors.push(make(group, name, initials, -1, active));
    }
    return { authors, indexOfGroup, groupOf };
}

/** Replays the commits onto the city: events, births and creators. */
function replay(input: TeamBuildInput, table: ReturnType<typeof authorTable>, cityIndex: Map<string, number>, prefix: string) {
    const { commits } = input;
    const finals = finalPaths(commits);
    const fileCount = cityIndex.size;
    const born = new Array<number | null>(fileCount).fill(null);
    const creator = new Array<number>(fileCount).fill(-1);
    const touches = new Array<number>(fileCount).fill(0);
    const bulkThreshold = input.bulkThreshold ?? 50;
    const events: TeamEvent[] = [];
    let skipped = 0;
    commits.forEach((commit, i) => {
        const author = table.indexOfGroup.get(table.groupOf(commit)) ?? -1;
        const touched: number[] = [];
        finals[i].forEach((path) => {
            if (path === DELETED || !path.startsWith(prefix)) { return; }
            const index = cityIndex.get(path.slice(prefix.length));
            if (index === undefined || touched.includes(index)) { return; }
            touched.push(index);
        });
        if (!touched.length || author < 0) {
            skipped += 1;
            return;
        }
        const t = commit.time * 1000;
        for (const index of touched) {
            touches[index] += 1;
            if (born[index] === null) {
                born[index] = t;
                creator[index] = author;
            }
        }
        const event: TeamEvent = { t, a: author, f: touched.slice(0, TEAM_LIMITS.filesPerEvent) };
        if (touched.length > event.f.length) { event.more = touched.length - event.f.length; }
        if (isFixCommit(commit.subject)) { event.fix = 1; }
        if (commit.files.length > bulkThreshold) { event.bulk = 1; }
        const subject = commit.subject.trim();
        if (subject) { event.s = subject.length > TEAM_LIMITS.subjectChars ? `${subject.slice(0, TEAM_LIMITS.subjectChars - 3)}...` : subject; }
        if (commit.hash) { event.h = commit.hash.slice(0, 8); }
        events.push(event);
    });
    const maxEvents = Math.max(1, input.maxEvents ?? TEAM_LIMITS.events);
    return { born, creator, touches, cityCommits: events.length, events: events.length > maxEvents ? events.slice(events.length - maxEvents) : events, skipped };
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
        const counts = new Map<number, number>();
        let orphaned = 0;
        let hot = -1;
        let hotScore = -1;
        for (const index of files) {
            const file = dataset.files[index];
            if (file.knowledge?.orphaned) { orphaned += 1; }
            (file.knowledge?.owners ?? []).filter((owner) => owner.significant && owner.author >= 0)
                .forEach((owner) => counts.set(owner.author, (counts.get(owner.author) ?? 0) + 1));
            const score = (file.recent?.changes ?? 0) + file.pChange;
            if (score > hotScore) { hotScore = score; hot = index; }
        }
        const people = [...counts.entries()].sort((a, b) => (b[1] - a[1]) || (a[0] - b[0]));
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

// ------------------------------------------------------------------ the newcomer tour (TG3)

const token = (author: number): string => `{@${author}}`;
const baseName = (path: string): string => path.split('/').pop() || path;

interface TourContext {
    dataset: ForecastDataset;
    team: Omit<TeamHistory, 'tour'>;
    text: TeamStrings;
    keys: readonly string[];
}

function areaLabel(path: string, text: TeamStrings): string {
    return path || text.root;
}

/** Every token a stop's texts may state: numbers, paths, file names, areas, dates. */
function factsOf(values: ReadonlyArray<string | number>): string[] {
    const facts = new Set<string>();
    for (const value of values) {
        const textValue = String(value);
        if (!textValue) { continue; }
        facts.add(textValue);
        if (textValue.includes('/')) { facts.add(baseName(textValue)); }
        // A date or a file name carries numbers of its own ("March 2021", "v2.ts").
        for (const number of textValue.match(/\d+/g) ?? []) { facts.add(number); }
    }
    return [...facts];
}

function introStop(context: TourContext, stops: number, areaCount: number): TeamTourStop {
    const { team, text } = context;
    // The city's own history: commits and people that touched its files.
    const commits = team.cityCommits;
    const people = team.authors.filter((author) => author.events > 0).length;
    // "Active now": committed in the recent windows AND more than a drive-by (three city commits).
    const active = team.authors.filter((author) => author.active && author.events >= REGULAR_EVENTS).length;
    const from = teamDate(team.span.from, text);
    const to = teamDate(team.span.to, text);
    const root = team.rootName || text.root;
    return {
        id: 'intro', kind: 'intro', framing: 'wide',
        title: text.intro.title(root),
        subtitle: text.intro.subtitle,
        rows: [
            { label: text.labels.history, text: text.intro.history(commits, from, to), tone: 'accent' },
            { label: text.labels.team, text: text.intro.team(people, active), tone: 'accent' },
            { label: text.labels.tour, text: text.intro.plan(stops, areaCount), tone: 'accent' },
        ],
        paths: [],
        guide: -1,
        narration: text.intro.narration(root, commits, from, people, active),
        facts: factsOf([root, commits, from, to, people, active, stops, areaCount, 90]),
        people: [],
    };
}

function originsStop(context: TourContext): TeamTourStop | null {
    const { team, text } = context;
    const order = team.born.map((t, index) => ({ t, index })).filter((entry) => entry.t !== null)
        .sort((a, b) => (a.t! - b.t!) || (a.index - b.index));
    if (!order.length) { return null; }
    const firstAt = order[0].t!;
    // "The first files": born in the first month of the city's life.
    const first = order.filter((entry) => entry.t! - firstAt <= 30 * DAY_MS).slice(0, TEAM_LIMITS.originFiles);
    const founder = team.creator[order[0].index];
    const date = teamDate(team.span.from ?? firstAt, text);
    const names = first.map((entry) => baseName(team.files[entry.index]));
    const founderLabel = founder >= 0 ? token(founder) : '?';
    return {
        id: 'origins', kind: 'origins', framing: first.length > 1 ? 'group' : 'building',
        title: text.origins.title,
        subtitle: text.origins.subtitle(date),
        rows: [
            { label: text.labels.founded, text: text.origins.founded(founderLabel, date), tone: 'person', ...(founder >= 0 ? { author: founder } : {}) },
            { label: text.labels.stillHere, text: text.origins.stillHere(first.length, text.join(names)), tone: 'accent' },
        ],
        paths: first.map((entry) => team.files[entry.index]),
        guide: founder,
        narration: text.origins.narration(date, founderLabel, first.length),
        facts: factsOf([date, first.length, ...first.map((entry) => team.files[entry.index])]),
        people: founder >= 0 ? [founder] : [],
    };
}

function areaStop(context: TourContext, area: TeamArea, position: number, total: number): TeamTourStop {
    const { team, text } = context;
    const label = areaLabel(area.path, text);
    const askText = text.join(area.ask.map(token));
    const rows: TeamTourRow[] = [];
    rows.push(area.ask.length
        ? { label: text.labels.ask, text: text.area.ask(askText), tone: 'person', author: area.ask[0] }
        : { label: text.labels.ask, text: text.area.nobody, tone: 'warn' });
    const date = teamDate(area.lastAt, text);
    rows.push({ label: text.labels.lately, text: area.lastAt === null ? text.area.never : area.recent ? text.area.busy(area.recent, date) : text.area.quiet(date) });
    const hotPath = area.hot >= 0 ? team.files[area.hot] : '';
    if (hotPath && area.files.length > 1) { rows.push({ label: text.labels.hot, text: text.area.hot(baseName(hotPath)) }); }
    if (area.orphaned) { rows.push({ label: text.labels.orphaned, text: text.area.orphaned(area.orphaned), tone: 'warn' }); }
    return {
        id: `area:${area.path}`, kind: 'area', framing: area.files.length > 1 ? 'group' : 'building',
        title: label,
        subtitle: text.area.subtitle(position, total, area.files.length),
        rows,
        paths: area.files.map((index) => team.files[index]),
        guide: area.ask[0] ?? area.people[0]?.[0] ?? -1,
        narration: area.ask.length
            ? text.area.narration(label, area.files.length, askText, area.recent)
            : text.area.narrationNobody(label, area.files.length),
        facts: factsOf([label, area.files.length, area.recent, area.orphaned, date, hotPath, position, total, 90]),
        people: area.ask.slice(),
    };
}

function hotspotStop(context: TourContext): TeamTourStop | null {
    const { dataset, team, text } = context;
    let best = -1;
    let score = 0;
    dataset.files.forEach((file, index) => {
        const value = (file.recent?.changes ?? 0) + file.pChange;
        if ((file.recent?.changes ?? 0) > 0 && value > score) { score = value; best = index; }
    });
    if (best < 0) { return null; }
    const file = dataset.files[best];
    const owners = (file.knowledge?.owners ?? []).filter((owner) => owner.author >= 0 && team.authors[owner.author]?.active).map((owner) => owner.author).slice(0, 2);
    const commits = file.recent?.changes ?? 0;
    const people = file.recent?.authors ?? owners.length;
    const name = baseName(file.path);
    const ask = text.join(owners.map(token));
    const rows: TeamTourRow[] = [{ label: text.labels.why, text: text.hotspot.why(commits, people), tone: 'warn' }];
    if (owners.length) { rows.push({ label: text.labels.ask, text: text.area.ask(ask), tone: 'person', author: owners[0] }); }
    return {
        id: `hotspot:${file.path}`, kind: 'hotspot', framing: 'building',
        title: name,
        subtitle: text.hotspot.subtitle,
        rows,
        paths: [file.path],
        guide: owners[0] ?? -1,
        narration: owners.length ? text.hotspot.narration(name, commits, ask) : text.hotspot.narrationNobody(name, commits),
        facts: factsOf([file.path, commits, people]),
        people: owners,
    };
}

function orphansStop(context: TourContext): TeamTourStop | null {
    const { dataset, text } = context;
    const orphaned = dataset.files.map((file, index) => ({ file, index })).filter((entry) => entry.file.knowledge?.orphaned);
    if (!orphaned.length) { return null; }
    const largest = orphaned.slice().sort((a, b) => (b.file.loc - a.file.loc) || (a.index - b.index)).slice(0, TEAM_LIMITS.orphanFiles);
    const share = `${Math.round((orphaned.length / Math.max(1, dataset.files.length)) * 100)}%`;
    const shown = largest.slice(0, 3).map((entry) => baseName(entry.file.path));
    return {
        id: 'orphans', kind: 'orphans', framing: 'wide',
        title: text.orphans.title,
        subtitle: text.orphans.subtitle(orphaned.length, share),
        rows: [
            { label: text.labels.careful, text: text.orphans.careful, tone: 'warn' },
            { label: text.labels.largest, text: text.join(shown) },
        ],
        paths: orphaned.map((entry) => entry.file.path),
        guide: -1,
        narration: text.orphans.narration(orphaned.length),
        facts: factsOf([orphaned.length, share, ...largest.map((entry) => entry.file.path)]),
        people: [],
    };
}

function isTestFile(path: string): boolean {
    return /(^|\/)(tests?|__tests__|spec)\//i.test(path) || /\.(test|spec)\.[^.]+$/i.test(path);
}

/** Good first reads: small, alive, an active owner, not risky; one per area when it can (pure scoring). */
function startStop(context: TourContext): TeamTourStop | null {
    const { dataset, team, text, keys } = context;
    const fixRankCut = Math.max(1, Math.ceil(dataset.files.length * 0.5));
    const candidates = dataset.files.map((file, index) => ({ file, index })).filter(({ file }) => {
        const owner = file.knowledge?.owners.find((entry) => entry.significant && entry.author >= 0 && team.authors[entry.author]?.active);
        return !!owner && !file.knowledge?.orphaned && file.loc >= 10 && !isTestFile(file.path) && file.rankFix >= fixRankCut;
    }).map((entry) => ({
        ...entry,
        // Smaller first, then recently touched (still alive), then safest.
        score: Math.log1p(entry.file.loc) - 0.25 * Math.min(4, entry.file.recent?.changes ?? 0) - (entry.file.rankFix / dataset.files.length),
    })).sort((a, b) => (a.score - b.score) || (a.index - b.index));
    const chosen: typeof candidates = [];
    const usedAreas = new Set<string>();
    for (const candidate of candidates) {
        if (chosen.length >= TEAM_LIMITS.startFiles) { break; }
        if (usedAreas.has(keys[candidate.index])) { continue; }
        usedAreas.add(keys[candidate.index]);
        chosen.push(candidate);
    }
    for (const candidate of candidates) {
        if (chosen.length >= TEAM_LIMITS.startFiles) { break; }
        if (!chosen.includes(candidate)) { chosen.push(candidate); }
    }
    if (!chosen.length) { return null; }
    const people: number[] = [];
    const rows = chosen.map(({ file }): TeamTourRow => {
        const owner = file.knowledge!.owners.find((entry) => entry.significant && entry.author >= 0 && team.authors[entry.author]?.active)!;
        if (!people.includes(owner.author)) { people.push(owner.author); }
        return { label: baseName(file.path), text: text.start.row(token(owner.author)), tone: 'person', author: owner.author };
    });
    const names = chosen.map(({ file }) => baseName(file.path));
    return {
        id: 'start', kind: 'start', framing: chosen.length > 1 ? 'group' : 'building',
        title: text.start.title,
        subtitle: text.start.subtitle,
        rows,
        paths: chosen.map(({ file }) => file.path),
        guide: people[0] ?? -1,
        narration: text.start.narration(text.join(names)),
        facts: factsOf(chosen.map(({ file }) => file.path)),
        people,
    };
}

function peopleStop(context: TourContext): TeamTourStop | null {
    const { team, text } = context;
    const active = team.authors.map((author, index) => ({ author, index }))
        .filter(({ author }) => author.active && author.events >= REGULAR_EVENTS && author.areas.length)
        .sort((a, b) => (b.author.events - a.author.events) || (a.index - b.index))
        .slice(0, TEAM_LIMITS.people);
    if (!active.length) { return null; }
    const label = (path: string): string => areaLabel(path, text);
    return {
        id: 'people', kind: 'people', framing: 'wide',
        title: text.people.title,
        subtitle: text.people.subtitle,
        rows: active.map(({ author, index }): TeamTourRow => ({ label: token(index), text: text.people.knows(author.events, text.join(author.areas.slice(0, 2).map(label))), tone: 'person', author: index }))
            .concat([{ label: text.labels.replay, text: text.people.replay, tone: 'accent' }]),
        paths: [],
        guide: active[0].index,
        narration: text.people.narration(text.join(active.slice(0, 3).map(({ index }) => token(index)))),
        facts: factsOf([...active.flatMap(({ author }) => author.areas.slice(0, 2).map(label)), ...active.map(({ author }) => author.events)]),
        people: active.map(({ index }) => index),
    };
}

/** The newcomer tour's stops, in order (pure). */
export function buildTeamTour(context: TourContext): TeamTourStop[] {
    const areas = context.team.areas.filter((area) => area.files.length >= 2).slice(0, TEAM_LIMITS.tourAreas);
    const middle: Array<TeamTourStop | null> = [
        originsStop(context),
        ...areas.map((area, i) => areaStop(context, area, i + 1, areas.length)),
        hotspotStop(context),
        orphansStop(context),
        startStop(context),
        peopleStop(context),
    ];
    const stops = middle.filter((stop): stop is TeamTourStop => !!stop);
    return [introStop(context, stops.length + 1, areas.length), ...stops];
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
    // Each author's areas: where their replayed commits landed most.
    const areaTouches = table.authors.map(() => new Map<string, number>());
    for (const event of played.events) {
        table.authors[event.a].events += 1;
        for (const index of event.f) {
            const map = areaTouches[event.a];
            map.set(keys[index], (map.get(keys[index]) ?? 0) + 1);
        }
    }
    table.authors.forEach((author, index) => {
        author.areas = [...areaTouches[index].entries()].sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1)).slice(0, 3).map(([key]) => key);
    });
    pruneAuthors(table, played);
    const span = {
        from: input.commits.length ? input.commits[0].time * 1000 : null,
        to: input.commits.length ? input.commits[input.commits.length - 1].time * 1000 : null,
    };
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
