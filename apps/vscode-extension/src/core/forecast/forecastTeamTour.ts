/**
 * Team ghosts (#1008, TG3): the newcomer tour's script. From the team history
 * (forecastTeam.ts) and the forecast dataset it builds, in one locale, the
 * stops a newcomer is walked through: the project at a glance, how it
 * started, its main areas and who to ask about each, the hotspot, the files
 * nobody knows any more, where to start reading, and who is who.
 *
 * People appear as `{@n}` tokens the scene fills with initials or names (so
 * the names setting never needs a new script); each stop lists the facts its
 * texts may state, which the optional AI narrator (TG4) is checked against.
 *
 * Pure: vscode-free, shared by both hosts. Erasable TypeScript only.
 */
import type { ForecastDataset } from './forecastModels';
import { TEAM_LIMITS, type TeamArea, type TeamHistory, type TeamTourRow, type TeamTourStop } from './forecastTeamModels';
import { teamDate, type TeamStrings } from './forecastTeamText';

/** Commits that make someone more than a drive-by contributor, for the tour's counts and its people. */
const REGULAR_EVENTS = 3;
const DAY_MS = 86_400_000;

const token = (author: number): string => `{@${author}}`;
const baseName = (path: string): string => path.split('/').pop() || path;

export interface TourContext {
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

function lately(area: TeamArea, text: TeamStrings, date: string): string {
    if (area.lastAt === null) { return text.area.never; }
    return area.recent ? text.area.busy(area.recent, date) : text.area.quiet(date);
}

function areaRows(area: TeamArea, text: TeamStrings, askText: string, date: string, hotPath: string): TeamTourRow[] {
    const rows: TeamTourRow[] = [area.ask.length
        ? { label: text.labels.ask, text: text.area.ask(askText), tone: 'person', author: area.ask[0] }
        : { label: text.labels.ask, text: text.area.nobody, tone: 'warn' }];
    rows.push({ label: text.labels.lately, text: lately(area, text, date) });
    if (hotPath && area.files.length > 1) { rows.push({ label: text.labels.hot, text: text.area.hot(baseName(hotPath)) }); }
    if (area.orphaned) { rows.push({ label: text.labels.orphaned, text: text.area.orphaned(area.orphaned), tone: 'warn' }); }
    return rows;
}

function areaStop(context: TourContext, area: TeamArea, position: number, total: number): TeamTourStop {
    const { team, text } = context;
    const label = areaLabel(area.path, text);
    const askText = text.join(area.ask.map(token));
    const date = teamDate(area.lastAt, text);
    const hotPath = area.hot >= 0 ? team.files[area.hot] : '';
    const rows = areaRows(area, text, askText, date, hotPath);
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

/** The file changing the most lately (recent commits, then change risk); -1 when nothing moved. */
function hottestFile(dataset: ForecastDataset): number {
    let best = -1;
    let score = 0;
    dataset.files.forEach((file, index) => {
        const recent = file.recent?.changes ?? 0;
        const value = recent + file.pChange;
        if (recent > 0 && value > score) { score = value; best = index; }
    });
    return best;
}

/** The owners of a file still active, in the file's own order. */
function activeOwners(owners: ReadonlyArray<{ author: number }>, team: TourContext['team']): number[] {
    return owners.filter((owner) => owner.author >= 0 && team.authors[owner.author]?.active).map((owner) => owner.author);
}

function hotspotRows(text: TeamStrings, commits: number, people: number, owners: number[], ask: string): TeamTourRow[] {
    const rows: TeamTourRow[] = [{ label: text.labels.why, text: text.hotspot.why(commits, people), tone: 'warn' }];
    if (owners.length) { rows.push({ label: text.labels.ask, text: text.area.ask(ask), tone: 'person', author: owners[0] }); }
    return rows;
}

function hotspotStop(context: TourContext): TeamTourStop | null {
    const { dataset, team, text } = context;
    const best = hottestFile(dataset);
    if (best < 0) { return null; }
    const file = dataset.files[best];
    const owners = activeOwners(file.knowledge?.owners ?? [], team).slice(0, 2);
    const commits = file.recent?.changes ?? 0;
    const people = file.recent?.authors ?? owners.length;
    const name = baseName(file.path);
    const ask = text.join(owners.map(token));
    return {
        id: `hotspot:${file.path}`, kind: 'hotspot', framing: 'building',
        title: name,
        subtitle: text.hotspot.subtitle,
        rows: hotspotRows(text, commits, people, owners, ask),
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
