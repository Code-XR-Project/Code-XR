import { spawn } from 'child_process';
import type { BranchMetricsReport } from '../metrics/branchMetricsDelta';
import { compareBranchMetrics, type GitTextRunner } from '../metrics/branchMetricsCompare';
import type { FileSetMetricsRunner } from '../metrics/fileVersionMeasure';
import { runWorktreeGit } from '../worktrees/worktreeGit';
import {
    canUseWorktrees, commitAll, createWorktree, mergeIntoCurrent, removeWorktree,
    type MergeResult, type WorktreeInfo,
} from '../worktrees/worktreeManager';
import {
    deriveSessionStatus, isFutureActive, isFutureAdoptable,
    type FutureRecord, type FutureStrategy, type FutureTestRun, type FuturesHost, type FuturesSession,
} from './futuresModels';
import { createFuturesSession, futureTitle, futureWorktreeId, sessionPrompts, withFuture } from './futuresPlan';
import { pruneFuturesSessions, resolveFuturesDir, saveFuturesSession } from './futuresStore';

/**
 * Running a futures session (#997): one worktree per future, one agent per
 * worktree, all in parallel; then each result is committed on its branch,
 * measured against the base commit (#946) and, when asked, tested. The
 * person adopts one future (merged into their branch) or discards them all;
 * either way every worktree and branch of the session is removed.
 *
 * Host-free: the agent, the metrics backend and the worktree storage come in
 * as ports. The VS Code extension runs headless Claude Code sessions
 * (claudeCodeFutureAgent.ts); the Code-XR IDE runs one Claude Code chat per
 * future. A failing future never stops the others. Every change is written
 * to the session file (futuresStore.ts) and reported through `onChange`.
 */

export interface FutureAgentRun {
    readonly sessionId: string;
    readonly future: FutureRecord;
    readonly title: string;
    readonly prompt: string;
    /** The person's test command, which the agent may run itself (#1003), or null. */
    readonly testCommand: string | null;
    /** Where the agent works: the future's worktree (plus the project's sub-folder). */
    readonly cwd: string;
    readonly worktree: WorktreeInfo;
    readonly signal: AbortSignal;
    /** Live progress: what the agent is doing, and its session / chat ids as soon as they are known. */
    readonly report: (change: { readonly activity?: string | null; readonly agentSessionId?: string | null; readonly chatId?: string | null }) => void;
}

export interface FutureAgentResult {
    readonly ok: boolean;
    readonly summary?: string | null;
    readonly error?: string | null;
    readonly costUsd?: number | null;
    readonly agentSessionId?: string | null;
}

export type FutureAgentRunner = (run: FutureAgentRun) => Promise<FutureAgentResult>;
export type FutureMeasure = (cwd: string, baseCommit: string, signal: AbortSignal) => Promise<BranchMetricsReport>;
export type FutureTestRunner = (cwd: string, command: string, signal: AbortSignal) => Promise<FutureTestRun>;

/** The worktree operations; the default is the shared worktree manager. */
export interface FuturesWorkspaces {
    create(input: { readonly projectRoot: string; readonly worktreeId: string; readonly label: string }): Promise<WorktreeInfo>;
    commit(info: WorktreeInfo, message: string): Promise<void>;
    merge(info: WorktreeInfo, message: string): Promise<MergeResult>;
    remove(info: WorktreeInfo): Promise<void>;
}

export interface FuturesPorts {
    readonly agent: FutureAgentRunner;
    readonly measure: FutureMeasure;
    readonly tests?: FutureTestRunner;
    readonly workspaces: FuturesWorkspaces;
    readonly now?: () => number;
}

/** The shared worktree manager as the futures' workspaces, worktrees kept in `storageDir` (outside every project). */
export function worktreeWorkspaces(storageDir: string): FuturesWorkspaces {
    return {
        create: ({ projectRoot, worktreeId, label }) => createWorktree({ projectRoot, storageDir, sessionId: worktreeId, label }),
        commit: async (info, message) => {
            await commitAll(info, message);
        },
        merge: (info, message) => mergeIntoCurrent(info, { strategy: 'merge', message }),
        remove: async (info) => {
            await removeWorktree(info, { deleteBranch: true });
        },
    };
}

/** git in one folder, as the branch comparison wants it. */
export function gitTextIn(cwd: string): GitTextRunner {
    return async (args) => (await runWorktreeGit(cwd, args, { timeoutMs: 120_000 })).stdout;
}

/** The shared branch comparison (#946) as the futures' measure: the worktree against the base commit. */
export function branchMetricsMeasure(run: FileSetMetricsRunner, isSource: (relativePath: string) => boolean, maxFiles?: number): FutureMeasure {
    return (cwd, baseCommit, signal) => compareBranchMetrics(
        { mode: 'branch', ref: baseCommit },
        { git: gitTextIn(cwd), run, root: cwd, isSource, signal, ...(maxFiles !== undefined ? { maxFiles } : {}) },
    );
}

const TEST_TIMEOUT_MS = 10 * 60_000;
const TEST_TAIL_BYTES = 4000;

/** Runs the person's test command through their shell in the worktree; never throws. */
export const shellTestRunner: FutureTestRunner = (cwd, command, signal) => new Promise((resolve) => {
    const started = Date.now();
    let output = '';
    const keep = (chunk: Buffer | string): void => {
        output = (output + chunk.toString()).slice(-TEST_TAIL_BYTES * 2);
    };
    let child;
    try {
        child = spawn(command, { cwd, shell: true, windowsHide: true, env: { ...process.env, CI: '1' } });
    } catch (error) {
        resolve({ command, passed: false, exitCode: null, durationMs: 0, outputTail: error instanceof Error ? error.message : String(error) });
        return;
    }
    const timer = setTimeout(() => child.kill(), TEST_TIMEOUT_MS);
    const onAbort = (): void => {
        child.kill();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const finish = (code: number | null, extra = ''): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve({ command, passed: code === 0, exitCode: code, durationMs: Date.now() - started, outputTail: (output + extra).slice(-TEST_TAIL_BYTES) });
    };
    child.on('error', (error) => finish(null, `\n${error.message}`));
    child.on('close', (code) => finish(code));
});

export interface StartFuturesInput {
    readonly projectRoot: string;
    readonly task: string;
    readonly strategies?: readonly Partial<FutureStrategy>[] | null;
    readonly testCommand?: string | null;
    readonly host: FuturesHost;
}

async function gitLine(cwd: string, args: readonly string[]): Promise<string | null> {
    try {
        return (await runWorktreeGit(cwd, args, { okExitCodes: [1] })).stdout.trim() || null;
    } catch {
        return null;
    }
}

/** The record fields an agent's progress report changes. */
function progressChange(change: Parameters<FutureAgentRun['report']>[0]): Partial<FutureRecord> {
    return {
        ...(change.activity !== undefined ? { activity: change.activity } : {}),
        ...(change.agentSessionId ? { agentSessionId: change.agentSessionId } : {}),
        ...(change.chatId ? { chatId: change.chatId } : {}),
    };
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * One futures session in a host: create it with `FuturesController.start`,
 * then `run()` (resolves when every future finished), `cancel()`,
 * `adopt(id)` or `discard()`. A host keeps one controller per running
 * session; a stored session is reopened with `FuturesController.open`.
 */
export class FuturesController {
    private session: FuturesSession;
    private readonly abort = new AbortController();
    private writes: Promise<void> = Promise.resolve();
    private running: Promise<FuturesSession> | null = null;
    private readonly listeners = new Set<(session: FuturesSession) => void>();

    private constructor(
        initial: FuturesSession,
        private readonly dir: string,
        private readonly ports: FuturesPorts,
    ) {
        this.session = initial;
    }

    /** Plans a session for the folder and stores it; nothing runs until `run()`. Throws a readable error when the folder cannot have futures. */
    static async start(input: StartFuturesInput, ports: FuturesPorts): Promise<FuturesController> {
        const availability = await canUseWorktrees(input.projectRoot);
        if (!availability.ok) {
            throw new Error(availability.message);
        }
        const dir = await resolveFuturesDir(input.projectRoot);
        if (!dir) {
            throw new Error('This folder is not inside a git work tree.');
        }
        const status = await gitLine(availability.repoRoot, ['status', '--porcelain', '--untracked-files=normal']);
        const session = createFuturesSession({
            task: input.task,
            strategies: input.strategies ?? null,
            testCommand: input.testCommand ?? null,
            host: input.host,
            repoRoot: availability.repoRoot,
            projectRoot: input.projectRoot,
            baseCommit: availability.head,
            baseBranch: await gitLine(availability.repoRoot, ['symbolic-ref', '-q', '--short', 'HEAD']),
            baseDirty: !!status,
            ...(ports.now ? { now: ports.now() } : {}),
        });
        const controller = new FuturesController(session, dir, ports);
        await controller.persist();
        await pruneFuturesSessions(dir).catch(() => 0);
        return controller;
    }

    /** A stored session, to adopt or discard it (a session that was running when its host closed counts its active futures as failed). */
    static open(session: FuturesSession, dir: string, ports: FuturesPorts): FuturesController {
        let current = session;
        for (const future of session.futures) {
            if (isFutureActive(future.status)) {
                current = withFuture(current, future.id, { status: 'failed', error: 'Interrupted: Code-XR was closed while this future was running.', activity: null });
            }
        }
        return new FuturesController({ ...current, status: deriveSessionStatus(current) }, dir, ports);
    }

    get current(): FuturesSession {
        return this.session;
    }

    get folder(): string {
        return this.dir;
    }

    onChange(listener: (session: FuturesSession) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Runs every pending future at once; resolves with the session once none is active. */
    run(): Promise<FuturesSession> {
        if (!this.running) {
            const prompts = sessionPrompts(this.session);
            this.running = Promise.all(this.session.futures
                .filter((future) => future.status === 'pending')
                .map((future) => this.runFuture(future.id, prompts.get(future.id) ?? this.session.task)))
                .then(() => this.session);
        }
        return this.running;
    }

    /** Stops every running agent; their futures become `cancelled`. */
    cancel(): void {
        this.abort.abort();
    }

    /**
     * Merges one ready future into the branch the project has checked out (the
     * shared merge safety: refuses on staged changes, overlapping edits or a
     * predicted conflict, and then nothing changed), then removes every
     * worktree and branch of the session.
     */
    async adopt(futureId: string): Promise<MergeResult> {
        if (this.session.status === 'adopted' || this.session.status === 'discarded') {
            throw new Error('This futures session is already closed.');
        }
        const future = this.session.futures.find((entry) => entry.id === futureId);
        if (!future || !isFutureAdoptable(future)) {
            throw new Error(`Future ${futureId} has no result to adopt.`);
        }
        if (this.session.futures.some((entry) => isFutureActive(entry.status))) {
            throw new Error('Wait for every future to finish (or cancel them) before adopting one.');
        }
        const firstLine = this.session.task.split(/\r?\n/)[0]?.slice(0, 120) ?? '';
        const result = await this.ports.workspaces.merge(this.worktreeOf(future), `Adopt alternative future ${future.id} (${future.strategy.label}): ${firstLine}`);
        await this.update(future.id, { status: 'adopted' });
        await this.removeAll(future.id);
        await this.setSession({ status: 'adopted', adoptedFutureId: future.id });
        return result;
    }

    /** Removes every worktree and branch of the session; nothing is merged. */
    async discard(): Promise<void> {
        if (this.session.futures.some((entry) => isFutureActive(entry.status))) {
            this.cancel();
            await this.running?.catch(() => undefined);
        }
        await this.removeAll(null);
        await this.setSession({ status: 'discarded' });
    }

    // ---- internals --------------------------------------------------------------

    private async runFuture(futureId: string, prompt: string): Promise<void> {
        const now = (): number => (this.ports.now ? this.ports.now() : Date.now());
        const signal = this.abort.signal;
        try {
            await this.update(futureId, { status: 'preparing', startedAt: now() });
            const future = this.futureOf(futureId);
            const worktree = await this.prepare(futureId, future.strategy.label);
            await this.update(futureId, { status: 'running', activity: 'Starting the agent' });
            const result = await this.ports.agent({
                sessionId: this.session.id,
                future: this.futureOf(futureId),
                title: futureTitle(future),
                prompt,
                testCommand: this.session.testCommand,
                cwd: worktree.cwd,
                worktree,
                signal,
                report: (change) => {
                    void this.update(futureId, progressChange(change));
                },
            });
            this.throwIfCancelled();
            await this.update(futureId, {
                summary: result.summary?.slice(0, 4000) ?? null,
                costUsd: typeof result.costUsd === 'number' ? result.costUsd : null,
                ...(result.agentSessionId ? { agentSessionId: result.agentSessionId } : {}),
            });
            if (!result.ok) {
                throw new Error(result.error || 'The agent stopped with an error.');
            }
            await this.measureFuture(futureId, worktree, future.strategy.label, signal);
            this.throwIfCancelled();
            await this.update(futureId, { status: 'ready', activity: null, finishedAt: now() });
        } catch (error) {
            const cancelled = signal.aborted;
            await this.update(futureId, { status: cancelled ? 'cancelled' : 'failed', error: cancelled ? 'Cancelled.' : message(error), activity: null, finishedAt: now() });
        }
    }

    /** Creates the future's worktree from the session's base commit. */
    private async prepare(futureId: string, label: string): Promise<WorktreeInfo> {
        const worktree = await this.ports.workspaces.create({
            projectRoot: this.session.projectRoot,
            worktreeId: futureWorktreeId(this.session.id, futureId),
            label: `future ${futureId} ${label}`,
        });
        await this.update(futureId, { branch: worktree.branch, worktreePath: worktree.path, cwd: worktree.cwd });
        if (worktree.baseCommit !== this.session.baseCommit) {
            throw new Error('The project moved to another commit while the futures were being created; this future does not start from the same base.');
        }
        this.throwIfCancelled();
        return worktree;
    }

    /** Commits the agent's work on the future's branch, measures it against the base and runs the tests. */
    private async measureFuture(futureId: string, worktree: WorktreeInfo, label: string, signal: AbortSignal): Promise<void> {
        await this.update(futureId, { status: 'measuring', activity: 'Committing and measuring the result' });
        await this.ports.workspaces.commit(worktree, `Alternative future ${futureId}: ${label}`);
        const head = await gitLine(worktree.path, ['rev-parse', 'HEAD']);
        if (!head || head === this.session.baseCommit) {
            throw new Error('The agent finished without changing any file.');
        }
        await this.update(futureId, { commit: head });
        const report = await this.ports.measure(worktree.cwd, this.session.baseCommit, signal);
        await this.update(futureId, { report });
        if (this.session.testCommand && this.ports.tests) {
            await this.update(futureId, { activity: `Running ${this.session.testCommand}` });
            const tests = await this.ports.tests(worktree.cwd, this.session.testCommand, signal);
            await this.update(futureId, { tests });
        }
    }

    private throwIfCancelled(): void {
        if (this.abort.signal.aborted) {
            throw new Error('Cancelled.');
        }
    }

    private futureOf(futureId: string): FutureRecord {
        const future = this.session.futures.find((entry) => entry.id === futureId);
        if (!future) {
            throw new Error(`No future ${futureId}.`);
        }
        return future;
    }

    private worktreeOf(future: FutureRecord): WorktreeInfo {
        if (!future.branch || !future.worktreePath) {
            throw new Error(`Future ${future.id} has no worktree.`);
        }
        return {
            sessionId: futureWorktreeId(this.session.id, future.id),
            label: `future ${future.id} ${future.strategy.label}`,
            repoRoot: this.session.repoRoot,
            path: future.worktreePath,
            cwd: future.cwd ?? future.worktreePath,
            branch: future.branch,
            baseCommit: this.session.baseCommit,
            createdAt: future.startedAt ?? this.session.createdAt,
        };
    }

    /** Removes the worktree and branch of every future (`keep`: the adopted one keeps its status). */
    private async removeAll(adopted: string | null): Promise<void> {
        const failures: string[] = [];
        for (const future of this.session.futures) {
            if (future.branch && future.worktreePath) {
                try {
                    await this.ports.workspaces.remove(this.worktreeOf(future));
                } catch (error) {
                    failures.push(`${future.id}: ${message(error)}`);
                    continue;
                }
            }
            if (future.id !== adopted && future.status !== 'discarded') {
                await this.update(future.id, { status: 'discarded', activity: null });
            }
        }
        if (failures.length > 0) {
            throw new Error(`Some worktrees could not be removed: ${failures.join('; ')}`);
        }
    }

    private update(futureId: string, change: Partial<FutureRecord>): Promise<void> {
        const now = this.ports.now ? this.ports.now() : Date.now();
        const next = withFuture(this.session, futureId, change, now);
        this.session = { ...next, status: deriveSessionStatus(next) };
        return this.persist();
    }

    private setSession(change: Partial<Pick<FuturesSession, 'status' | 'adoptedFutureId'>>): Promise<void> {
        this.session = { ...this.session, ...change, updatedAt: this.ports.now ? this.ports.now() : Date.now() };
        return this.persist();
    }

    /** Writes the current session (writes are queued, so the file always ends with the newest state) and tells the listeners. */
    private persist(): Promise<void> {
        const snapshot = this.session;
        for (const listener of this.listeners) {
            try {
                listener(snapshot);
            } catch {
                // A listener's failure is the host's to report.
            }
        }
        this.writes = this.writes.then(() => saveFuturesSession(this.dir, this.session)).catch(() => undefined);
        return this.writes;
    }
}
