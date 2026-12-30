import { createHash } from 'crypto';
import type {
    AgentFlowActor,
    AgentFlowDataset,
    AgentFlowFile,
    AgentFlowMcpServer,
    AgentFlowStep,
    AgentFlowTurn,
    AgentTraceSourceSummary,
} from './agentFlowModels';

/**
 * Agent Flow for a guest from another network who was not given the chat
 * (#1166): the city, and which files the agent reads, writes and runs. None
 * of the words of the chat, its commands, its sub-agents' tasks, its MCP
 * servers or its id.
 *
 * Every field is copied by name. A field added to the dataset later is not
 * shown to a guest until it is added here too, so a new one cannot leak.
 */

/** The one session a guest sees, whatever its id is. */
export const GUEST_SOURCE_ID = 'guest-view';
const SESSION_LABEL = 'Session of the host';

/** The step kinds as a guest reads them, in place of the step's own title. */
const STEP_TITLES: Readonly<Record<string, string>> = Object.freeze({
    read: 'Read', write: 'Write', search: 'Search', execute: 'Run a command', think: 'Think', fetch: 'Fetch',
    delegate: 'Start a sub-agent', wait: 'Wait for the host', mcp: 'Call an MCP server',
});

/** Tools every agent has: their names say no more than the step's kind. */
const KNOWN_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'Grep', 'Glob']);

type Json = Record<string, unknown>;

/** `source` with only `keys`, those it has. */
function pick<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
    const copy: Partial<T> = {};
    for (const key of keys) {
        if (source[key] !== undefined) {
            copy[key] = source[key];
        }
    }
    return copy as Pick<T, K>;
}

const guestFile = (file: AgentFlowFile): AgentFlowFile => pick(file, [
    'index', 'path', 'name', 'dir', 'language', 'loc', 'complexity', 'functions', 'baseFunctions', 'x', 'z', 'w', 'd', 'h', 'baseY', 'touches',
    'firstStep', 'lastStep', 'turns', 'created', 'deleted', 'existed', 'outside', 'delta', 'dependents', 'floors',
]);

const guestStep = (step: AgentFlowStep): AgentFlowStep => ({
    ...pick(step, [
        'seq', 'turn', 'at', 'kind', 'status', 'files', 'line', 'exitCode', 'noEffect', 'subagent', 'added', 'removed', 'actor', 'spawns',
        'floors', 'created', 'deleted', 'moves', 'mcp',
    ]),
    tool: KNOWN_TOOLS.has(step.tool) ? step.tool : '',
    title: STEP_TITLES[step.kind] ?? 'Step',
});

const guestActor = (actor: AgentFlowActor): AgentFlowActor => ({
    ...pick(actor, ['index', 'kind', 'parent', 'spawnStep', 'firstSeq', 'lastSeq', 'steps']),
    id: `actor-${actor.index}`,
    label: actor.kind === 'main' ? 'Agent' : `Sub-agent ${actor.index}`,
});

/** The turn's summary card (#1127): counts, and that there were tests, not the commands that ran them. */
interface TurnSummary extends Json {
    readonly tests?: readonly { readonly seq: number; readonly result: string }[];
}

const guestSummary = (summary?: TurnSummary): object => (summary ? {
    summary: {
        ...pick(summary, [
            'closed', 'created', 'edited', 'deleted', 'moved', 'files', 'floors', 'linesAdded', 'linesRemoved',
            'testRuns', 'testResult', 'failures', 'steps', 'durationMs',
        ]),
        tests: (summary.tests ?? []).map(({ seq, result }) => ({ seq, result, command: 'tests' })),
    },
} : {});

const guestTurn = (turn: AgentFlowTurn): AgentFlowTurn => ({
    ...pick(turn, [
        'index', 'startedAt', 'endedAt', 'stepStart', 'stepEnd', 'reads', 'writes', 'searches', 'executes', 'filesTouched', 'delta',
    ]),
    prompt: '',
    ...guestSummary((turn as { summary?: TurnSummary }).summary),
});

const guestServer = (server: AgentFlowMcpServer): AgentFlowMcpServer => ({
    ...pick(server, ['index', 'since', 'calls']),
    name: `mcp-${server.index + 1}`,
    label: `MCP server ${server.index + 1}`,
    tools: [],
});

/** Whether a parsed JSON is an Agent Flow dataset, wherever it was served from. */
export function isAgentFlowDataset(value: unknown): value is AgentFlowDataset {
    const data = value as Json | null;
    return !!data && typeof data === 'object' && !!data['session'] && Array.isArray(data['steps']) && Array.isArray(data['turns']);
}

/**
 * The files a guest may read the name of: those of the analysis, and those a
 * tool of the agent named as a file. A path read off a command line may be a
 * piece of the command (a message, an address, a key), so it stays blank.
 */
function namedFiles(dataset: AgentFlowDataset): Set<number> {
    const named = new Set(dataset.files.filter((file) => file.language !== undefined || file.loc > 0).map((file) => file.index));
    for (const step of dataset.steps) {
        // A permission request names what its command does: it carries the same pieces.
        if (step.command === undefined && step.kind !== 'wait') { step.files.forEach((index) => named.add(index)); }
    }
    return named;
}

export function guestDataset(dataset: AgentFlowDataset): AgentFlowDataset {
    const named = namedFiles(dataset);
    return {
        ...pick(dataset, ['schemaVersion', 'revision', 'generatedAt', 'rootName', 'districts', 'plateHeight', 'transitions', 'metrics', 'blastRadius']),
        session: {
            ...pick(dataset.session, ['source', 'agent', 'startedAt', 'updatedAt', 'live']),
            id: `guest-${createHash('sha256').update(dataset.session.id).digest('hex').slice(0, 12)}`,
            label: SESSION_LABEL,
        },
        files: dataset.files.map((file) => (named.has(file.index) ? guestFile(file) : { ...guestFile(file), path: `file-${file.index}`, name: 'File', dir: '' })),
        steps: dataset.steps.map(guestStep),
        turns: dataset.turns.map(guestTurn),
        actors: (dataset.actors ?? []).map(guestActor),
        mcpServers: (dataset.mcpServers ?? []).map(guestServer),
        warnings: [],
    };
}

/** The room's `agent-flow` entity for a guest. */
export function guestEntity(entity: Json): Json {
    return {
        ...pick(entity, [
            'entityKind', 'entityId', 'status', 'revision', 'datasetUrl', 'live', 'waiting', 'sourcesRevision', 'replay',
            'gestureOwnerPeerId', 'transform', 'updatedAt',
        ]),
        sourceId: entity['sourceId'] ? GUEST_SOURCE_ID : null,
    };
}

/** The room's `agent-flow-sources` answer for a guest. */
export function guestSources(payload: Json): Json {
    const sources = Array.isArray(payload['sources']) ? payload['sources'] as AgentTraceSourceSummary[] : [];
    return {
        sources: sources.slice(0, 1).map((source) => ({
            ...pick(source, ['kind', 'agent', 'updatedAt', 'live']), id: GUEST_SOURCE_ID, label: SESSION_LABEL,
        })),
        activeSourceId: payload['activeSourceId'] ? GUEST_SOURCE_ID : null,
    };
}
