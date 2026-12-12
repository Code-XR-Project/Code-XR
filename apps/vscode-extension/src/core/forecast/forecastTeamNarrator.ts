/**
 * Team ghosts (#1012, TG4): the optional AI narrator of the newcomer tour.
 * The script (forecastTeamTour.ts) is deterministic and always there; when
 * the person turns `team.aiNarrator` on, the host's AI (CodeXRHost.
 * interpretWithAi: Claude Code or the editor's model) rewrites each stop's
 * narration in a warmer guide's voice, and every rewrite is **checked
 * against the stop's facts** before it replaces the script: a number, a file
 * or a person the stop does not state is a hallucination, and that stop keeps
 * the script's words. The narrated history is written next to the scripted
 * one (`team-<rev>.ai.json`, `.ai.es.json`) and the entity points to it.
 *
 * What the AI sees: the stops' titles, texts and facts (paths, numbers,
 * dates) with people as `{@n}` tokens. No name, email or commit message
 * leaves the machine through this.
 *
 * Pure apart from the `ask` callback; vscode-free, shared by both hosts.
 */
import type { TeamHistory, TeamLocale, TeamTourStop } from './forecastTeamModels';

export const TEAM_NARRATOR_TIMEOUT_MS = 90_000;
/** A narration longer than this is not a stop of a walk any more. */
export const TEAM_NARRATION_MAX_CHARS = 420;

export interface TeamNarratorAsk {
    (request: { system: string; prompt: string; schema: Readonly<Record<string, unknown>>; timeoutMs: number }):
        Promise<{ ok: true; text: string; provider: string } | { ok: false; reason: string; detail: string }>;
}

export const TEAM_NARRATOR_SYSTEM = [
    'You narrate a guided walk through a software project for someone who has just joined it.',
    'For each stop you get its title, its scripted narration, its card rows and the facts it may state.',
    'Rewrite each narration as a friendly, concrete guide would say it aloud: one to three short sentences, at most 60 words.',
    'Use ONLY the facts given for that stop. Never add a number, a date, a file, a folder or a person that is not in them.',
    'People appear as tokens like {@0}: copy the tokens exactly, never guess or write a name.',
    'Write in the language you are told. Answer with JSON only.',
].join(' ');

export function teamNarratorSchema(): Readonly<Record<string, unknown>> {
    return {
        type: 'object',
        additionalProperties: false,
        required: ['stops'],
        properties: {
            stops: {
                type: 'array',
                items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['id', 'narration'],
                    properties: { id: { type: 'string' }, narration: { type: 'string' } },
                },
            },
        },
    };
}

export function buildTeamNarratorPrompt(stops: readonly TeamTourStop[], locale: TeamLocale, projectName: string): string {
    const language = locale === 'es' ? 'Spanish (Spain)' : 'English';
    const payload = stops.map((stop) => ({
        id: stop.id,
        kind: stop.kind,
        title: stop.title,
        narration: stop.narration,
        rows: stop.rows.map((row) => `${row.label}: ${row.text}`),
        facts: stop.facts,
        people: stop.people.map((author) => `{@${author}}`),
    }));
    return [
        `Project: ${projectName}. Language: ${language}.`,
        'Return {"stops":[{"id": "<the stop id>", "narration": "<new narration>"}]} with one entry per stop, in the same order.',
        JSON.stringify(payload),
    ].join('\n');
}

const FILE_LIKE = /(?:^|[\s("'])((?:[\w.-]+\/)*[\w-]+\.[a-z][a-z0-9]{0,5})(?=$|[\s)"',.;:!?])/gi;

function numbersIn(text: string): string[] {
    return text.match(/\d+(?:[.,]\d+)?/g)?.map((value) => value.replace(',', '.')) ?? [];
}

/** Everything a stop states: its texts, their numbers, file names and path segments (lower case). */
function allowedTokens(stop: TeamTourStop): Set<string> {
    const allowed = new Set<string>();
    const sources = [...stop.facts, stop.title, stop.subtitle, stop.narration, ...stop.rows.flatMap((row) => [row.label, row.text])];
    for (const source of sources) {
        allowed.add(source.toLowerCase());
        numbersIn(source).forEach((number) => allowed.add(number));
        for (const match of source.matchAll(FILE_LIKE)) {
            allowed.add(match[1].toLowerCase());
            allowed.add(baseName(match[1]));
        }
        source.split('/').forEach((part) => allowed.add(part.toLowerCase()));
    }
    return allowed;
}

function baseName(file: string): string {
    return (file.split('/').pop() ?? '').toLowerCase();
}

function personProblems(text: string, stop: TeamTourStop): string[] {
    const people = new Set([...stop.people, ...[...stop.narration.matchAll(/\{@(\d+)\}/g)].map((match) => Number(match[1]))]);
    const problems = [...text.matchAll(/\{@(\d+)\}/g)]
        .filter((match) => !people.has(Number(match[1])))
        .map((match) => `unknown person ${match[0]}`);
    if (/\{@[^}]*\}/.test(text.replace(/\{@\d+\}/g, ''))) { problems.push('broken person token'); }
    return problems;
}

/**
 * Why an AI narration may not replace the script, or [] when it may: every
 * number, file and person token it states must be one the stop states.
 */
export function narrationProblems(text: string, stop: TeamTourStop): string[] {
    const clean = text.trim();
    if (!clean) { return ['empty']; }
    const problems: string[] = clean.length > TEAM_NARRATION_MAX_CHARS ? ['too long'] : [];
    const allowed = allowedTokens(stop);
    // The person tokens' digits are not numbers of the text.
    const prose = clean.replace(/\{@\d+\}/g, ' ');
    for (const number of numbersIn(prose)) {
        if (!allowed.has(number)) { problems.push(`number ${number}`); }
    }
    for (const match of prose.matchAll(FILE_LIKE)) {
        if (!allowed.has(match[1].toLowerCase()) && !allowed.has(baseName(match[1]))) { problems.push(`file ${match[1]}`); }
    }
    return [...problems, ...personProblems(clean, stop)];
}

export interface TeamNarrationResult {
    readonly team: TeamHistory | null;
    readonly accepted: number;
    readonly rejected: number;
    readonly reason?: string;
}

function parseAnswer(text: string): Map<string, string> | null {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) { return null; }
    try {
        const parsed = JSON.parse(text.slice(start, end + 1)) as { stops?: unknown };
        if (!Array.isArray(parsed.stops)) { return null; }
        const out = new Map<string, string>();
        for (const entry of parsed.stops) {
            const record = entry as { id?: unknown; narration?: unknown };
            if (typeof record?.id === 'string' && typeof record.narration === 'string') { out.set(record.id, record.narration.trim()); }
        }
        return out;
    } catch {
        return null;
    }
}

/**
 * The team history with the AI's narrations where they are grounded (the
 * script's elsewhere), or `team: null` when the AI gave nothing usable.
 * Never throws; the scripted history is left untouched.
 */
export async function narrateTeamTour(team: TeamHistory, ask: TeamNarratorAsk): Promise<TeamNarrationResult> {
    const stops = team.tour.stops;
    if (!stops.length) { return { team: null, accepted: 0, rejected: 0, reason: 'no stops' }; }
    let answer: Awaited<ReturnType<TeamNarratorAsk>>;
    try {
        answer = await ask({
            system: TEAM_NARRATOR_SYSTEM,
            prompt: buildTeamNarratorPrompt(stops, team.tour.locale, team.rootName),
            schema: teamNarratorSchema(),
            timeoutMs: TEAM_NARRATOR_TIMEOUT_MS,
        });
    } catch (error) {
        return { team: null, accepted: 0, rejected: 0, reason: error instanceof Error ? error.message : String(error) };
    }
    if (!answer.ok) { return { team: null, accepted: 0, rejected: 0, reason: `${answer.reason}: ${answer.detail}` }; }
    const narrations = parseAnswer(answer.text);
    if (!narrations) { return { team: null, accepted: 0, rejected: 0, reason: 'the AI did not answer with the expected JSON' }; }
    let accepted = 0;
    const rejected: string[] = [];
    const narrated = stops.map((stop) => {
        const text = narrations.get(stop.id);
        if (text === undefined) { return stop; }
        if (narrationProblems(text, stop).length) {
            rejected.push(stop.id);
            return stop;
        }
        accepted += 1;
        return { ...stop, narration: text };
    });
    if (!accepted) { return { team: null, accepted, rejected: rejected.length, reason: 'no narration was grounded in its stop' }; }
    return {
        team: { ...team, tour: { ...team.tour, stops: narrated, narrator: 'ai', model: answer.provider, rejected } },
        accepted,
        rejected: rejected.length,
    };
}
