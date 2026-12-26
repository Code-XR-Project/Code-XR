import * as fs from 'fs';
import * as path from 'path';

/**
 * #1215: the answers of the two queries that read what only Code-XR knows,
 * not the code: what the person last clicked in the scene, and what each
 * turn of the agent's own chat changed (Agent Flow). Paths are relative to
 * the analysed folder. Each answer exists as compact text (what the agents
 * get, like every other Code-XR answer) and as one JSON object: measured on
 * the same real answers on 2026-12-23, JSON cost about 46% more tokens for
 * the turns and 17% more for a selection (AGENT_DATA_FORMAT).
 */

export type AgentDataFormat = 'text' | 'json';

/** The form the agents get (#1215): text, until measurements say otherwise. */
export const AGENT_DATA_FORMAT: AgentDataFormat = 'text';

/** Where the analysis server keeps the last selection, inside the analysis folder. */
export const SCENE_SELECTION_FILE = 'scene-selection.json';

/** The analyses a selection can come from. */
export const SELECTION_VIEWS: readonly string[] = Object.freeze(['city', 'agent-flow', 'dependency-graph', 'drill-down', 'evolution', 'livepanel']);

export interface SceneSelection {
    /** Relative to the analysed folder, forward slashes. */
    readonly path: string;
    /** A folder (a district of the city); a file when absent. */
    readonly kind?: 'folder';
    /** 1-based, when the selection is one function or line. */
    readonly line?: number;
    /** The function, when the selection is one. */
    readonly function?: string;
    /** The analysis it was made in. */
    readonly view: string;
    /** Epoch milliseconds. */
    readonly at: number;
}

const MAX_NAME = 200;

/** The view, line and function of a selection as the scene (or the file) gives them; malformed ones are left out. */
export function selectionDetails(raw: Record<string, unknown>): { view: string; line?: number; function?: string } {
    const view = typeof raw['view'] === 'string' && SELECTION_VIEWS.includes(raw['view']) ? raw['view'] : 'city';
    const line = raw['line'];
    const name = typeof raw['function'] === 'string' ? raw['function'].trim().slice(0, MAX_NAME) : '';
    const lineOk = typeof line === 'number' && Number.isInteger(line) && line > 0 && line < 10_000_000;
    return { view, ...(lineOk ? { line } : {}), ...(name ? { function: name } : {}) };
}

/** A path a selection may carry: relative, inside its folder. */
const isRelativeInside = (file: unknown): file is string => typeof file === 'string' && file.length > 0 && file.length <= 4096
    && !file.includes('\0') && !path.isAbsolute(file) && !file.split(/[\\/]/).includes('..');

/** The selection if `value` is a well-formed one, else null. */
export function parseSceneSelection(value: unknown): SceneSelection | null {
    if (typeof value !== 'object' || value === null || !isRelativeInside((value as Record<string, unknown>)['path'])) {
        return null;
    }
    const raw = value as Record<string, unknown>;
    const at = typeof raw['at'] === 'number' && Number.isFinite(raw['at']) ? raw['at'] : 0;
    const { view, ...detail } = selectionDetails(raw);
    return raw['kind'] === 'folder'
        ? { path: raw['path'] as string, kind: 'folder', view, at }
        : { path: raw['path'] as string, view, at, ...detail };
}

export async function readSceneSelection(analysisDir: string): Promise<SceneSelection | null> {
    try {
        return parseSceneSelection(JSON.parse(await fs.promises.readFile(path.join(analysisDir, SCENE_SELECTION_FILE), 'utf8')));
    } catch {
        return null;
    }
}

const ago = (at: number, now: number): string => {
    const seconds = Math.max(0, Math.round((now - at) / 1000));
    return seconds < 90 ? `${seconds}s` : seconds < 5400 ? `${Math.round(seconds / 60)}m` : `${Math.round(seconds / 3600)}h`;
};

export const NO_SELECTION = 'Nothing is selected in the Code-XR scene: the person has not clicked a building, function or record since the scene opened. Ask them which one they mean.';

/** The answer of get_scene_selection. */
export function sceneSelectionReport(selection: SceneSelection | null, now = Date.now(), format: AgentDataFormat = AGENT_DATA_FORMAT): string {
    if (!selection) {
        return NO_SELECTION;
    }
    const { at, ...rest } = selection;
    const when = at ? ago(at, now) : null;
    if (format === 'json') {
        return JSON.stringify({ selected: rest, ago: when });
    }
    const what = rest.kind === 'folder' ? `folder ${rest.path}` : rest.function ? `${rest.path}, function ${rest.function}` : rest.path;
    return `Selected in the scene (${rest.view}${when ? `, ${when} ago` : ''}): ${what}${rest.line ? ` at line ${rest.line}` : ''}.`;
}

/**
 * The part of Agent Flow's dataset (core/agent-flow/agentFlowModels.ts, AgentFlowDataset) these answers read,
 * declared here: agent-context reads the file Agent Flow writes and does not import Agent Flow.
 */
export interface AgentFlowTurnsData {
    /** The chat Agent Flow follows: `claude-code:<session>`, `codex:<rollout>`... */
    readonly session?: { readonly id: string; readonly agent: string; readonly label: string };
    readonly files: readonly { readonly path: string }[];
    readonly turns: readonly AgentFlowTurnRecord[];
}

interface AgentFlowTurnRecord {
    readonly index: number;
    readonly prompt: string;
    readonly endedAt: number | null;
    readonly delta: { readonly codeLines: number; readonly complexity: number } | null;
    readonly summary?: {
        readonly closed: boolean;
        readonly files: readonly {
            readonly file: number;
            readonly change: string;
            readonly from?: number;
            readonly added?: number;
            readonly removed?: number;
            readonly floors?: {
                readonly added: readonly string[];
                readonly removed: readonly string[];
                readonly changed: readonly string[];
                readonly counts: { readonly added: number; readonly removed: number; readonly changed: number };
            };
        }[];
        readonly testRuns: number;
        readonly testResult: string;
        readonly failures: number;
    };
}

/** Where Agent Flow keeps the dataset of the chat it follows, inside the analysis folder. */
export const AGENT_FLOW_DATASET = path.join('agent-flow', 'agent-flow.json');

export async function readAgentFlowDataset(analysisDir: string): Promise<AgentFlowTurnsData | null> {
    try {
        const dataset = JSON.parse(await fs.promises.readFile(path.join(analysisDir, AGENT_FLOW_DATASET), 'utf8')) as AgentFlowTurnsData;
        return Array.isArray(dataset?.turns) && Array.isArray(dataset.files) ? dataset : null;
    } catch {
        return null;
    }
}

export const NO_AGENT_TURNS = 'Code-XR has no Agent Flow record of this chat yet: it starts once Agent Flow follows the chat (/code-xr in Claude Code, "Open Project in Agent Flow" in VS Code, any chat of the Code-XR IDE). Read the code (or git diff) instead.';

/** Read before the turns: what they are and what they are not. */
export const TURNS_NOTE = 'Starting point, not a review: these are the files your own turns wrote through tools, as Agent Flow recorded them. Files not listed were not changed by you in those turns (edits by hand or by other tools are not here). Read the changed code before you conclude anything about it.';

/** The same when they are of another chat (#1281): an agent that takes them for its own answers wrong. */
export const otherChatNote = (session: { readonly agent: string; readonly label: string }): string => `These are NOT your turns: Agent Flow follows another chat of this project, "${session.label}" (${session.agent}), and what this chat changed is not recorded. Say so if you use them. Files not listed were not changed by that chat in those turns. Read the changed code before you conclude anything about it.`;

const MAX_PROMPT = 160;
const MAX_FUNCTIONS = 8;

function turnEntry(dataset: AgentFlowTurnsData, turn: AgentFlowTurnRecord): Record<string, unknown> {
    const pathOf = (index: number): string => dataset.files[index]?.path ?? `#${index}`;
    const summary = turn.summary;
    const prompt = turn.prompt.replace(/\s+/g, ' ').trim();
    const files = (summary?.files ?? []).map((change) => ({
        path: pathOf(change.file),
        change: change.change,
        ...(change.from === undefined ? {} : { from: pathOf(change.from) }),
        ...(change.added === undefined ? {} : { added: change.added }),
        ...(change.removed === undefined ? {} : { removed: change.removed }),
        ...(change.floors && (change.floors.counts.added || change.floors.counts.removed || change.floors.counts.changed)
            ? {
                functions: Object.fromEntries((['added', 'changed', 'removed'] as const)
                    .filter((kind) => change.floors![kind].length)
                    .map((kind) => [kind, change.floors![kind].slice(0, MAX_FUNCTIONS)])),
            }
            : {}),
    }));
    return {
        turn: turn.index + 1,
        prompt: prompt.length > MAX_PROMPT ? `${prompt.slice(0, MAX_PROMPT - 1)}…` : prompt,
        ended: summary ? summary.closed : turn.endedAt !== null,
        files,
        ...(turn.delta ? { complexityDelta: turn.delta.complexity, codeLinesDelta: turn.delta.codeLines } : {}),
        ...(summary?.testRuns ? { tests: summary.testResult, testRuns: summary.testRuns } : {}),
        ...(summary?.failures ? { failedSteps: summary.failures } : {}),
    };
}

/** One turn as text: a heading line, then one line per file and per fact. */
function turnText(entry: Record<string, unknown>): string {
    const files = entry['files'] as Array<Record<string, unknown>>;
    const fileLine = (file: Record<string, unknown>): string => {
        const lines = file['added'] === undefined ? '' : ` +${String(file['added'])} -${String(file['removed'] ?? 0)}`;
        const functions = file['functions'] as Record<string, string[]> | undefined;
        const named = functions ? `; functions ${Object.entries(functions).map(([kind, names]) => `${kind} ${names.join(', ')}`).join('; ')}` : '';
        return `  ${String(file['change'])} ${String(file['path'])}${file['from'] ? ` (from ${String(file['from'])})` : ''}${lines}${named}`;
    };
    const signed = (value: unknown): string => `${Number(value) >= 0 ? '+' : ''}${String(value)}`;
    return [
        `Turn ${String(entry['turn'])}${entry['ended'] ? '' : ' (still running)'}: "${String(entry['prompt'])}"`,
        ...(files.length ? files.map(fileLine) : ['  no file changed']),
        ...(entry['complexityDelta'] === undefined ? [] : [`  complexity ${signed(entry['complexityDelta'])}, code lines ${signed(entry['codeLinesDelta'])}`]),
        ...(entry['tests'] ? [`  tests: ${String(entry['tests'])} (${String(entry['testRuns'])} runs)`] : []),
        ...(entry['failedSteps'] ? [`  failed steps: ${String(entry['failedSteps'])}`] : []),
    ].join('\n');
}

/** The chat the turns are of, when it is not the one that asks. */
function otherChat(dataset: AgentFlowTurnsData, chat: string | null): AgentFlowTurnsData['session'] {
    return chat && dataset.session && dataset.session.id !== chat ? dataset.session : undefined;
}

/** The answer of get_agent_turns: the last `limit` turns (or the one `turn`, 1-based), newest last. `chat` is the session that asks, when the host knows it. */
export function agentTurnsReport(dataset: AgentFlowTurnsData | null, limit: number, turn?: number, format: AgentDataFormat = AGENT_DATA_FORMAT, chat: string | null = null): string {
    if (!dataset || dataset.turns.length === 0) {
        return NO_AGENT_TURNS;
    }
    const chosen = turn !== undefined
        ? dataset.turns.filter((entry) => entry.index + 1 === turn)
        : dataset.turns.slice(-limit);
    if (chosen.length === 0) {
        return `This chat has ${dataset.turns.length} turns in Code-XR; there is no turn ${turn}.`;
    }
    const other = otherChat(dataset, chat);
    const note = other ? otherChatNote(other) : TURNS_NOTE;
    const entries = chosen.map((entry) => turnEntry(dataset, entry));
    if (format === 'json') {
        return `${note}\n${JSON.stringify({ totalTurns: dataset.turns.length, turns: entries })}`;
    }
    return [note, `${other ? 'That' : 'This'} chat has ${dataset.turns.length} turns; ${entries.length === 1 ? 'this is one' : 'these are the last'}:`, ...entries.map(turnText)].join('\n');
}
