/**
 * Agent Flow replay files (#1128, docs/agent-flow/record-and-share.md): a
 * session saved as one self-contained JSON file (`.codexr-replay.json`) that
 * another Code-XR scene can open and replay without the transcript, for a
 * tutor, a thesis or a colleague.
 *
 * Pure and host-free: the canonical definition of the file's shape, of the
 * privacy pass (no turn prompts, no absolute paths) and of the checks a file
 * must pass before a scene draws it. The XR runtime cannot import this
 * module (runtimes never import host code), so
 * templates/components/codexr/agent-flow/agentFlowRuntime/replayFile.js
 * mirrors it; test/analysis/agentFlowReplay.test.cjs runs both on the same
 * inputs and requires the same output.
 */
import { AGENT_FLOW_SCHEMA_VERSION, type AgentFlowDataset } from './agentFlowModels';
import { asRecord, type JsonRecord as Json } from '../common/jsonRecord';

export const AGENT_FLOW_REPLAY_KIND = 'codexr-agent-flow-replay';
export const AGENT_FLOW_REPLAY_SCHEMA_VERSION = 1;
export const AGENT_FLOW_REPLAY_EXTENSION = '.codexr-replay.json';
/** The largest replay file a scene opens (bytes of JSON text). */
export const AGENT_FLOW_REPLAY_MAX_BYTES = 50 * 1024 * 1024;
/** Sanity caps on what a replay may ask the scene to draw. */
export const AGENT_FLOW_REPLAY_LIMITS = Object.freeze({ files: 50_000, steps: 200_000, turns: 20_000, actors: 500 });

export interface AgentFlowReplayFile {
    kind: typeof AGENT_FLOW_REPLAY_KIND;
    schemaVersion: number;
    /** ISO time of the export. */
    exportedAt: string;
    /** The app that wrote it. */
    app: { name: string; version: string | null };
    /** `redacted`: the prompts and absolute paths were taken out. */
    privacy: { redacted: boolean };
    dataset: AgentFlowDataset;
}

export interface BuildReplayOptions {
    /** Take out the turn prompts, the session's title and every absolute path (default true). */
    privacy?: boolean;
    exportedAt?: Date;
    appName?: string;
    appVersion?: string | null;
}

export type ReplayRejection =
    | 'too-large'
    | 'not-json'
    | 'not-a-replay'
    | 'newer-version'
    | 'bad-dataset'
    | 'too-big-dataset'
    | 'absolute-path';

export type ReplayValidation =
    | { ok: true; replay: AgentFlowReplayFile }
    | { ok: false; reason: ReplayRejection; message: string };

const REJECTION_TEXT: Readonly<Record<ReplayRejection, string>> = Object.freeze({
    'too-large': 'The file is too large for a replay (50 MB at most).',
    'not-json': 'The file is not valid JSON.',
    'not-a-replay': 'The file is not a Code-XR Agent Flow replay (.codexr-replay.json).',
    'newer-version': 'The replay was written by a newer Code-XR: update Code-XR to open it.',
    'bad-dataset': 'The replay does not hold a valid Agent Flow session.',
    'too-big-dataset': 'The replay holds more files or steps than a scene can draw.',
    'absolute-path': 'The replay names a file by an absolute path: it was not written by Code-XR.',
});

/** The sentence a person reads when a file is refused. */
export function replayRejectionText(reason: ReplayRejection): string {
    return REJECTION_TEXT[reason];
}

// A path that starts at a root: `/home/me/x`, `C:\Users\me`, `~/x`,
// `file:///x`, `\\server\share`. It must start a word (so `src/a.ts` and the
// `//host` of a URL never match) or follow a redirection, an operator or a
// quote or a flag (`2>/home/me/x`, `-I/data/inc`). After any other sign
// (`@/home/me/x`) only a folder that systems have at their root counts:
// `@/components/x` is an import. It is only taken out when it has two segments
// or more.
const ABSOLUTE_PATH = /(^|[\s"'`“”‘«(\[{<>=,;:&|]|(?<!#)[^\w\s./\\#*$%)}\]~-](?=(?:file:\/\/)?(?:\\\\|~[\\/]|[A-Za-z]:[\\/]|\/(?:home|Users|root|tmp|var|private|opt|usr|etc|mnt|media|srv|Volumes|workspaces?)\/))|(?<=^|[\s"'`(\[{=,])-[A-Za-z]+(?=(?:file:\/\/)?(?:\\\\|~[\\/]|[A-Za-z]:[\\/]|\/)))((?:file:\/\/)?(?:\\\\(?=[^\\/\s])|(?:~|[A-Za-z]:)?[\\/](?![\\/\s]))[^\s"'`“”«»<>|]*)/g;
// A folder name with a space in it (`C:\Users\Ana Lopez\Desktop`): the word
// after the space carries on the path when a separator follows it, unless it
// is a flag with its own path (`-L/data/lib`).
const PATH_CONTINUATION = /^ (?!-[A-Za-z]+[\\/])[^\s"'`<>|\\/]+[\\/][^\s"'`<>|]*/;
const TRAILING_PUNCTUATION = /[.,;:)\]}]+$/;
const FILE_NAME = /^[^.\s][^\s]*\.[A-Za-z0-9]{1,8}$/;

function pathSegments(found: string): string[] {
    const pathText = found.slice(0, found.length - ((TRAILING_PUNCTUATION.exec(found) ?? [''])[0].length));
    return pathText.replace(/^file:\/\//, '').replace(/^(?:~|[A-Za-z]:)/, '').split(/[\\/]+/).filter(Boolean);
}

/**
 * `text` with every absolute path replaced by `<path>/name.ext` (a file name
 * is kept: it says what was read) or `<path>` (a folder could be a user name).
 * A path whose folder names hold spaces is taken whole as long as each word
 * after a space is followed by a separator; a last folder name with a space
 * and nothing after it keeps its last word.
 */
export function redactAbsolutePaths(text: string): string {
    if (typeof text !== 'string' || !text) { return typeof text === 'string' ? text : ''; }
    const pattern = new RegExp(ABSOLUTE_PATH.source, 'g');
    let out = '';
    let last = 0;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
        const start = match.index + match[1].length;
        const found = wholePath(text, start, match[2]);
        const segments = pathSegments(found);
        pattern.lastIndex = start + found.length;
        if (segments.length < 2) { continue; }
        const trailing = (TRAILING_PUNCTUATION.exec(found) ?? [''])[0];
        const base = segments[segments.length - 1];
        out += text.slice(last, start) + (FILE_NAME.test(base) ? `<path>/${base}` : '<path>') + trailing;
        last = start + found.length;
    }
    return out + text.slice(last);
}

/** `found` (at `start` of `text`) carried on over the spaces inside its folder names, until a file name. */
function wholePath(text: string, start: number, found: string): string {
    let path = found;
    while (!FILE_NAME.test(pathSegments(path).pop() ?? '')) {
        const more = PATH_CONTINUATION.exec(text.slice(start + path.length));
        if (!more) { break; }
        path += more[0];
    }
    return path;
}

/** True for a path that starts at a root (never the case in a dataset Code-XR wrote). */
export function isAbsolutePathLike(value: string): boolean {
    return /^(?:~[\\/]|[\\/]|[A-Za-z]:[\\/]|file:)/.test(value);
}

/** A short stable tag for an id (FNV-1a, hex): the replay keeps no transcript name. */
export function replayIdTag(value: string): string {
    let hash = 0x811c9dc5;
    const text = String(value || '');
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

/** Every string in `value`, at any depth, with its absolute paths taken out (in place). */
function redactDeep(value: unknown): unknown {
    if (typeof value === 'string') { return redactAbsolutePaths(value); }
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) { value[i] = redactDeep(value[i]); }
        return value;
    }
    if (value && typeof value === 'object') {
        const record = value as Json;
        for (const key of Object.keys(record)) { record[key] = redactDeep(record[key]); }
    }
    return value;
}

/**
 * A deep copy of `dataset` without what a shared replay should not carry:
 * the person's prompts (every turn's `prompt` emptied), the session's title
 * and transcript id (often the first prompt and a file name), and any
 * absolute path in any text of it (step titles, commands, agents' labels,
 * test commands of a turn summary, warnings, the forecast, and whatever a
 * later dataset adds). File and folder paths are root-relative already (the
 * builder drops anything outside the analysed folder) and stay as they are.
 */
export function sanitizeReplayDataset(dataset: AgentFlowDataset): AgentFlowDataset {
    const copy = JSON.parse(JSON.stringify(dataset)) as Json;
    const session = asRecord(copy['session']);
    if (session) { anonymizeSession(session); }
    if (Array.isArray(copy['turns'])) {
        for (const turn of copy['turns'] as unknown[]) {
            const record = asRecord(turn);
            if (record) { record['prompt'] = ''; }
        }
    }
    redactDeep(copy);
    return copy as unknown as AgentFlowDataset;
}

/** The session's title becomes `<agent> session`, its transcript id a hash. */
function anonymizeSession(session: Json): void {
    const agent = typeof session['agent'] === 'string' && session['agent'] ? session['agent'] : 'Agent';
    session['label'] = `${agent} session`;
    session['id'] = `replay-${replayIdTag(String(session['id'] ?? ''))}`;
}

/** The replay file for `dataset`, privacy on unless asked otherwise. */
export function buildReplayFile(dataset: AgentFlowDataset, options: BuildReplayOptions = {}): AgentFlowReplayFile {
    const privacy = options.privacy !== false;
    return {
        kind: AGENT_FLOW_REPLAY_KIND,
        schemaVersion: AGENT_FLOW_REPLAY_SCHEMA_VERSION,
        exportedAt: (options.exportedAt ?? new Date()).toISOString(),
        app: { name: options.appName || 'Code-XR', version: options.appVersion || null },
        privacy: { redacted: privacy },
        dataset: privacy ? sanitizeReplayDataset(dataset) : JSON.parse(JSON.stringify(dataset)) as AgentFlowDataset,
    };
}

function isWholeNumber(value: unknown, min: number): boolean {
    return typeof value === 'number' && Number.isInteger(value) && value >= min;
}

function rejection(reason: ReplayRejection): ReplayValidation {
    return { ok: false, reason, message: replayRejectionText(reason) };
}

const OPTIONAL_ARRAYS = ['turns', 'actors', 'districts', 'transitions', 'blastRadius', 'dependencies', 'mcpServers', 'warnings'];

function lengthOf(value: unknown): number {
    return Array.isArray(value) ? value.length : 0;
}

/** The dataset's own version and the shape of its top-level fields. */
function datasetShapeProblem(data: Json): ReplayRejection | null {
    if (!isWholeNumber(data['schemaVersion'], 1)) { return 'bad-dataset'; }
    if ((data['schemaVersion'] as number) > AGENT_FLOW_SCHEMA_VERSION) { return 'newer-version'; }
    if (!Array.isArray(data['files']) || !Array.isArray(data['steps'])) { return 'bad-dataset'; }
    if (OPTIONAL_ARRAYS.some((key) => data[key] !== undefined && !Array.isArray(data[key]))) { return 'bad-dataset'; }
    if (data['session'] !== undefined && !asRecord(data['session'])) { return 'bad-dataset'; }
    return null;
}

function datasetTooBig(data: Json): boolean {
    const limits = AGENT_FLOW_REPLAY_LIMITS;
    return lengthOf(data['files']) > limits.files || lengthOf(data['steps']) > limits.steps
        || lengthOf(data['turns']) > limits.turns || lengthOf(data['actors']) > limits.actors;
}

function fileProblem(file: unknown): ReplayRejection | null {
    const record = asRecord(file);
    if (!record || typeof record['path'] !== 'string') { return 'bad-dataset'; }
    return isAbsolutePathLike(record['path']) ? 'absolute-path' : null;
}

function stepIsValid(step: unknown, fileCount: number): boolean {
    const record = asRecord(step);
    if (!record) { return false; }
    const named = record['files'];
    return named === undefined || (Array.isArray(named) && named.every((index) => isWholeNumber(index, 0) && (index as number) < fileCount));
}

/** What a dataset inside a replay must look like before a scene draws it; null when it does. */
function datasetProblem(value: unknown): ReplayRejection | null {
    const data = asRecord(value);
    if (!data) { return 'bad-dataset'; }
    const shape = datasetShapeProblem(data);
    if (shape) { return shape; }
    if (datasetTooBig(data)) { return 'too-big-dataset'; }
    const files = data['files'] as unknown[];
    for (const file of files) {
        const problem = fileProblem(file);
        if (problem) { return problem; }
    }
    return (data['steps'] as unknown[]).every((step) => stepIsValid(step, files.length)) ? null : 'bad-dataset';
}

/** The envelope's own checks (kind, version), then the dataset's. */
function replayProblem(file: Json): ReplayRejection | null {
    if (file['kind'] !== AGENT_FLOW_REPLAY_KIND || !isWholeNumber(file['schemaVersion'], 1)) { return 'not-a-replay'; }
    if ((file['schemaVersion'] as number) > AGENT_FLOW_REPLAY_SCHEMA_VERSION) { return 'newer-version'; }
    return datasetProblem(file['dataset']);
}

function stringOr<T>(value: unknown, fallback: T): string | T {
    return typeof value === 'string' ? value : fallback;
}

/**
 * Checks a parsed replay file (and, when known, the size of its text) and
 * answers the replay or the reason it is refused. Never throws.
 */
export function validateReplayFile(value: unknown, byteLength?: number): ReplayValidation {
    if (typeof byteLength === 'number' && byteLength > AGENT_FLOW_REPLAY_MAX_BYTES) { return rejection('too-large'); }
    const file = asRecord(value);
    if (!file) { return rejection('not-a-replay'); }
    const problem = replayProblem(file);
    if (problem) { return rejection(problem); }
    const app = asRecord(file['app']) ?? {};
    return {
        ok: true,
        replay: {
            kind: AGENT_FLOW_REPLAY_KIND,
            schemaVersion: file['schemaVersion'] as number,
            exportedAt: stringOr(file['exportedAt'], ''),
            app: { name: stringOr(app['name'], 'Code-XR'), version: stringOr(app['version'], null) },
            privacy: { redacted: asRecord(file['privacy'])?.['redacted'] === true },
            dataset: file['dataset'] as AgentFlowDataset,
        },
    };
}

/** Parses and checks the text of a replay file (its size is measured in UTF-8 bytes). */
export function parseReplayText(text: string): ReplayValidation {
    const bytes = typeof text === 'string' ? new TextEncoder().encode(text).length : 0;
    if (bytes > AGENT_FLOW_REPLAY_MAX_BYTES) { return rejection('too-large'); }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return rejection('not-json');
    }
    return validateReplayFile(parsed, bytes);
}

/** `agent-flow-<root>-<YYYY-MM-DD>` (local date): the stem of a video or a replay file. */
export function replayFileStem(rootName: string, date: Date): string {
    const slug = String(rootName || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '') || 'session';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `agent-flow-${slug}-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
