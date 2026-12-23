import * as fs from 'fs';
import * as path from 'path';
import type { AgentTraceEvent } from '../../agent-flow/agentFlowModels';
import { claudeConfigDir, claudeSubagentTranscripts } from '../../agent-flow/agentTraceSources';
import { ClaudeCodeTranscriptParser } from '../../agent-flow/claudeCodeTranscript';
import type { FileVersions } from '../../metrics/fileVersionMetrics';

/**
 * What the chat's last turn did to the files (#1148, `/code-xr turn`; #1221,
 * the extension's command). In the Agent Kit, only for a turn its
 * turnSnapshots.ts did not keep (one older than the first /code-xr). Read
 * from the transcript Claude Code writes: every Edit and Write records the
 * whole file as it was before it, so the turn's "before" needs no Git and no
 * snapshot of ours. "After" is the file on disk now.
 */

export interface LastTurn {
    /** What the person typed (empty when unknown). */
    readonly prompt: string;
    /** The files whose earlier text the transcript has, relative to the root. */
    readonly files: readonly FileVersions[];
    /** Files the turn wrote another way (a shell command, a notebook): their earlier text is unknown. */
    readonly unmeasured: readonly string[];
    /** False when a shell command may have changed files that are not here. */
    readonly complete: boolean;
}

/** A chat's transcript (`<config>/projects/<folder>/<id>.jsonl`), or null while Claude Code has not written it. */
export function claudeCodeTranscriptFile(sessionId: string, configDir: string = claudeConfigDir()): string | null {
    const projects = path.join(configDir, 'projects');
    try {
        return fs.readdirSync(projects)
            .map((folder) => path.join(projects, folder, `${sessionId}.jsonl`))
            .find((file) => fs.existsSync(file)) ?? null;
    } catch {
        return null;
    }
}

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null);

/** Collects one turn; a new one starts over. */
class TurnFiles {
    public prompt = '';
    public startedAt = 0;
    public started = false;
    /** Absolute path -> its text before the turn (null: the turn created it). */
    private readonly before = new Map<string, string | null>();
    /** Write steps by call id: the paths they name, dropped when the call fails. */
    private readonly written = new Map<string, string[]>();

    public start(prompt: string, at: number): void {
        this.prompt = prompt;
        this.startedAt = at;
        this.started = true;
        this.before.clear();
        this.written.clear();
    }

    public step(event: Extract<AgentTraceEvent, { type: 'step' }>): void {
        if (event.status === 'failed') {
            this.written.delete(event.id);
            return;
        }
        const paths = [
            ...(event.kind === 'write' ? (event.locations ?? []).map((location) => location.path) : []),
            ...(event.created ?? []), ...(event.deleted ?? []),
        ];
        if (paths.length) {
            this.written.set(event.id, [...(this.written.get(event.id) ?? []), ...paths]);
        }
    }

    /** The first edit of a file in the turn carries the text the turn found. */
    public result(value: unknown): void {
        const result = asObject(value);
        const file = result?.['filePath'];
        if (!result || typeof file !== 'string' || this.before.has(file)) {
            return;
        }
        if (typeof result['originalFile'] === 'string') {
            this.before.set(file, result['originalFile']);
        } else if (result['type'] === 'create') {
            this.before.set(file, null);
        }
    }

    public finish(root: string): LastTurn | null {
        if (!this.started) {
            return null;
        }
        const files: FileVersions[] = [];
        for (const [file, before] of this.before) {
            const relative = insideRoot(root, file);
            const after = readText(path.resolve(root, file));
            if (relative && before !== after) {
                files.push({ path: relative, before, after });
            }
        }
        const known = new Set([...this.before.keys()].map((file) => insideRoot(root, file)));
        const others = [...this.written.values()].flat().map((file) => insideRoot(root, file))
            .filter((file): file is string => file !== null && !known.has(file));
        return { prompt: this.prompt, complete: false, files, unmeasured: [...new Set(others)].sort() };
    }
}

function insideRoot(root: string, file: string): string | null {
    const relative = path.relative(path.resolve(root), path.resolve(root, file));
    return relative === '' || relative.startsWith('..') || path.isAbsolute(relative) ? null : relative.split(path.sep).join('/');
}

function readText(file: string): string | null {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return null;
    }
}

function parseLine(line: string): Json | null {
    try {
        return asObject(JSON.parse(line));
    } catch {
        return null;
    }
}

/** The chat's own transcript: a prompt starts the turn over, so the last one stays. */
function readMain(file: string, turn: TurnFiles): void {
    const parser = new ClaudeCodeTranscriptParser();
    for (const line of (readText(file) ?? '').split('\n')) {
        const entry = parseLine(line);
        for (const event of entry ? parser.pushEntry(entry) : []) {
            if (event.type === 'turn-start') {
                turn.start(event.prompt ?? '', event.at);
            } else if (event.type === 'step') {
                turn.step(event);
            }
        }
        turn.result(entry?.['toolUseResult']);
    }
}

/** What a sub-agent did since the turn started. */
function readSubagent(companion: ReturnType<typeof claudeSubagentTranscripts>[number], turn: TurnFiles): void {
    const parser = companion.createParser();
    for (const line of (readText(companion.file) ?? '').split('\n')) {
        const entry = parseLine(line);
        const events = parser.pushLine(line);
        if (!(Date.parse(String(entry?.['timestamp'] ?? '')) >= turn.startedAt)) {
            continue;
        }
        for (const event of events) {
            if (event.type === 'step') {
                turn.step(event);
            }
        }
        turn.result(entry?.['toolUseResult']);
    }
}

/** The last turn of a chat, its sub-agents' edits included; null when no turn is written yet. */
export function readLastTurn(root: string, sessionId: string, configDir?: string): LastTurn | null {
    const file = claudeCodeTranscriptFile(sessionId, configDir);
    if (!file) {
        return null;
    }
    const turn = new TurnFiles();
    readMain(file, turn);
    if (turn.started) {
        claudeSubagentTranscripts(file).forEach((companion) => readSubagent(companion, turn));
    }
    return turn.finish(root);
}
