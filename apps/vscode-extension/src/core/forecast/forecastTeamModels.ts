/**
 * Team ghosts (#1008): the contract between the core that builds a project's
 * team history (forecastTeam.ts) and the forecast runtime that replays it
 * as ghosts over the city and walks a newcomer through it
 * (templates/components/codexr/forecast/forecastRuntime/teamLayer.js,
 * teamTour.js). Pure types and constants: vscode-free, shared by both hosts.
 *
 * People are always referenced by index into `TeamHistory.authors`; texts
 * meant for a person to read carry `{@n}` tokens instead of names, which the
 * scene fills with the initials or the name the viewer chose (and the AI
 * narrator must keep untouched, TG4).
 */

/** How authors are shown (the `team.authorNames` preference, packages/user-preferences). */
import type { Lang } from '../common/lang';

export type TeamAuthorNames = 'initials' | 'names' | 'anonymous';

export const TEAM_AUTHOR_NAMES: readonly TeamAuthorNames[] = ['initials', 'names', 'anonymous'];

export function teamAuthorNamesOf(value: unknown): TeamAuthorNames {
    return value === 'names' || value === 'anonymous' ? value : 'initials';
}

export type TeamLocale = Lang;

export interface TeamAuthor {
    /** The name Git records (aliases merged), or a pseudonym ("Dev 3") when anonymised. */
    name: string;
    /** Short and unique within the history ("A.M.", "D3"). */
    initials: string;
    /** Index of the same person in the forecast's Knowledge layer (same colour there), or -1. */
    knowledge: number;
    /** Commits in the whole history read (city files or not). */
    commits: number;
    /** Commits among the replay events. */
    events: number;
    fixes: number;
    /** Author time of the first and last commit (ms). */
    firstAt: number | null;
    lastAt: number | null;
    /** Committed in the Knowledge layer's recent windows (inactive authors have left, as far as Git knows). */
    active: boolean;
    /** The areas this person touched most, most first (at most three). */
    areas: string[];
}

/** One commit of the replay: who touched which city files, when. */
export interface TeamEvent {
    /** Author time (ms). */
    t: number;
    /** Author index. */
    a: number;
    /** Indices into `TeamHistory.files` (at most TEAM_LIMITS.filesPerEvent). */
    f: number[];
    /** City files the commit touched beyond `f`. */
    more?: number;
    /** A bug-fix commit (subject keywords or a revert). */
    fix?: 1;
    /** A mass change (more files than one change usually touches). */
    bulk?: 1;
    /** The commit subject, shortened; absent when anonymised. */
    s?: string;
    /** Short hash. */
    h?: string;
}

/** A folder of the city the tour presents. */
export interface TeamArea {
    /** Path prefix ("src/core"); "" for files at the root. */
    path: string;
    /** Indices into `TeamHistory.files`. */
    files: number[];
    /** Significant authors of the area's files, most files first: [author, files]. */
    people: Array<[number, number]>;
    /** Active people to ask, best first (at most two). */
    ask: number[];
    /** Files no active significant author knows. */
    orphaned: number;
    /** Commits touching the area in the last 90 days of the history. */
    recent: number;
    /** Author time of its last change (ms), or null. */
    lastAt: number | null;
    /** The area's busiest file lately (index into files), or -1. */
    hot: number;
}

export type TeamTourStopKind = 'intro' | 'origins' | 'area' | 'hotspot' | 'orphans' | 'start' | 'people';

export type TeamTourFraming = 'wide' | 'group' | 'building';

export interface TeamTourRow {
    label: string;
    text: string;
    /** A hint for the card's colour: the default accent, a person's colour, or a warning. */
    tone?: 'accent' | 'person' | 'warn' | 'good';
    /** The person a 'person' row is about. */
    author?: number;
}

/** One stop of the newcomer tour; the scene runs it on the Briefing tour's engine. */
export interface TeamTourStop {
    id: string;
    kind: TeamTourStopKind;
    framing: TeamTourFraming;
    title: string;
    subtitle: string;
    rows: TeamTourRow[];
    /** City paths framed and lit. */
    paths: string[];
    /** The person whose ghost presents the stop (stands at its buildings), or -1. */
    guide: number;
    /** What the narrator says (with `{@n}` tokens). */
    narration: string;
    /**
     * Every number, path, file name, area and date the stop states: what an
     * AI rewrite may mention (TG4's grounding check). `{@n}` tokens are
     * checked against `people`.
     */
    facts: string[];
    /** The people the stop may name. */
    people: number[];
}

export interface TeamTour {
    locale: TeamLocale;
    stops: TeamTourStop[];
    /** Who wrote the narration: the deterministic script, or an AI rewrite checked against the facts (TG4). */
    narrator: 'script' | 'ai';
    /** With an AI narrator: the stops whose rewrite failed the check and kept the script. */
    rejected?: string[];
    /** The model that wrote it, when an AI did. */
    model?: string;
}

export interface TeamHistory {
    schemaVersion: 1;
    /** The forecast revision this history belongs to. */
    revision: number;
    rootName: string;
    generatedAt: number;
    authorNames: TeamAuthorNames;
    /** City paths, in the forecast dataset's file order. */
    files: string[];
    /** Birth of each file (first commit that touched it, ms), or null when unknown. */
    born: Array<number | null>;
    /** Author index of who created each file, or -1. */
    creator: number[];
    authors: TeamAuthor[];
    events: TeamEvent[];
    /** Commits that touched a city file (the events before the cap kept the newest). */
    cityCommits: number;
    /** Commits read that touched no city file (docs, other folders) and are not replayed. */
    skipped: number;
    /** Author time of the first and last commit read (ms). */
    span: { from: number | null; to: number | null };
    areas: TeamArea[];
    tour: TeamTour;
}

export const TEAM_LIMITS = Object.freeze({
    /** Replay events kept (the newest). */
    events: 1500,
    filesPerEvent: 12,
    subjectChars: 72,
    /** Areas listed; the tour presents at most `tourAreas`. */
    areas: 12,
    tourAreas: 4,
    /** "Lately", for an area's activity: the last 90 days of the history. */
    recentDays: 90,
    startFiles: 3,
    originFiles: 5,
    orphanFiles: 8,
    people: 5,
});

/** The file names next to the forecast dataset. */
export function teamFileName(revision: number, locale: TeamLocale = 'en', narrated = false): string {
    const base = narrated ? `team-${revision}.ai` : `team-${revision}`;
    return locale === 'en' ? `${base}.json` : `${base}.${locale}.json`;
}
