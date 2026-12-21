import { compareFutures } from '@codexr/core/futures/futuresCompare';
import type { FutureRecord, FuturesSession } from '@codexr/core/futures/futuresModels';
import type { FutureView, FuturesSessionView } from '../../shared/futures.ts';

/**
 * #1004: a stored futures session as the board sees it. Everything the core
 * keeps is passed on except the absolute paths (repository, project,
 * worktrees, working folders): the renderer never gets a path it did not
 * send. File paths stay repository-relative, as the branch comparison
 * reports them. Pure.
 */

/** What the IDE's agent port reports while a future's chat waits for the person (see chatFutureAgent.ts). */
export const PERMISSION_ACTIVITY_PREFIX = 'Waiting for your permission';

const MAX_FILES = 200;
const MAX_TEXT = 4000;

function short(commit: string | null): string | null {
    return commit ? commit.slice(0, 10) : null;
}

export function futureView(future: FutureRecord): FutureView {
    const files = (future.report?.files ?? []).slice(0, MAX_FILES).map((file) => ({
        path: file.path,
        status: file.status,
        complexityDelta: file.delta ? file.delta.complexity : null,
    }));
    return {
        id: future.id,
        label: future.strategy.label,
        brief: future.strategy.brief,
        status: future.status,
        activity: future.activity,
        waitingForPermission: future.status === 'running' && (future.activity ?? '').startsWith(PERMISSION_ACTIVITY_PREFIX),
        chatId: future.chatId,
        branch: future.branch,
        commit: short(future.commit),
        summary: future.summary ? future.summary.slice(0, MAX_TEXT) : null,
        error: future.error ? future.error.slice(0, MAX_TEXT) : null,
        tests: future.tests ? { passed: future.tests.passed, exitCode: future.tests.exitCode, durationMs: future.tests.durationMs, outputTail: future.tests.outputTail.slice(-MAX_TEXT) } : null,
        files,
        costUsd: future.costUsd,
        startedAt: future.startedAt,
        finishedAt: future.finishedAt,
    };
}

export function futuresSessionView(session: FuturesSession, live: boolean): FuturesSessionView {
    return {
        id: session.id,
        task: session.task,
        status: session.status,
        host: session.host,
        baseCommit: short(session.baseCommit) ?? '',
        baseBranch: session.baseBranch,
        testCommand: session.testCommand,
        baseDirty: session.baseDirty,
        adoptedFutureId: session.adoptedFutureId,
        futures: session.futures.map(futureView),
        comparison: compareFutures(session),
        live,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
    };
}
