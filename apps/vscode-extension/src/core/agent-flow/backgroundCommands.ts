/**
 * Commands that go on after their call was answered: Claude Code's background
 * tasks and Codex's open terminals. A test left running has no result until
 * the agent hears of its end; anything else (a server, a watcher) was started
 * and that is all there was to do. Pure.
 */
import type { AgentStepStatus } from './agentFlowModels';
import { isTestCommand } from './testCommands';

export interface CommandEnd {
    /** The call that started it. */
    id: string;
    status: AgentStepStatus;
    exitCode?: number;
    /** Stopped before it ended: a test run has no result. */
    printed?: 'unknown';
}

/** What to show of a command whose call was answered while it goes on. */
export function statusInBackground(command: string | undefined): AgentStepStatus {
    return isTestCommand(command) ? 'running' : 'done';
}

const NOTIFICATION = /<task-notification>([\s\S]*?)<\/task-notification>/g;
const ENDS: Record<string, Pick<CommandEnd, 'status' | 'printed'>> = {
    completed: { status: 'done' }, failed: { status: 'failed' }, killed: { status: 'done', printed: 'unknown' }, stopped: { status: 'done', printed: 'unknown' },
};

const tagged = (text: string, tag: string): string => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(text)?.[1].trim() ?? '';

/** The commands a Claude Code notice says are over. */
export function endedCommands(notice: string): CommandEnd[] {
    const ends: CommandEnd[] = [];
    for (const [, body] of notice.matchAll(NOTIFICATION)) {
        const id = tagged(body, 'tool-use-id');
        const end = ENDS[tagged(body, 'status')];
        // The command itself is in the summary: the code is what comes last.
        const code = /exit code (-?\d+)\)?\s*<\/summary>/.exec(body)?.[1];
        if (id && end) { ends.push({ id, ...end, ...(code === undefined ? {} : { exitCode: Number(code) }) }); }
    }
    return ends;
}

/** A server that the agent stopped (SIGINT, SIGKILL, SIGTERM) did not fail. */
export function wasStopped(command: string | undefined, exitCode: number | undefined): boolean {
    return !isTestCommand(command) && [130, 137, 143].includes(exitCode ?? 0);
}

/** Codex: the terminal a command was left running in. */
export function openTerminal(output: unknown): string | undefined {
    const head = typeof output === 'string' ? output.slice(0, 1000).split(/^Output:/m)[0] : '';
    return /^Process running with session ID (\S+)/m.exec(head)?.[1];
}
