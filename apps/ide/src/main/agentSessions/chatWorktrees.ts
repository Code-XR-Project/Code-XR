import fs from 'node:fs';
import path from 'node:path';
import type { SessionWorktree, WorktreeAvailabilityView, WorktreeCommitView, WorktreeMergeView, WorktreeStatusView } from '../../shared/agentSession.ts';
import { isSameOrInside } from '../trust/trustModel.ts';
import { errorMessage } from './acpMapping.ts';
import type { AgentSessionServiceOptions, WindowPort } from './agentSessionPorts.ts';
import type { ChatHost, Live } from './liveChat.ts';
import { canUseWorktrees, commitAll, createWorktree, mergeIntoCurrent, removeWorktree, worktreeStatus, WorktreeError, type WorktreeInfo } from '@codexr/core/worktrees/worktreeManager';
import { runWorktreeGit } from '@codexr/core/worktrees/worktreeGit';

/** #1004: why the Worktree bar cannot commit, merge or discard an alternative future's worktree. */
export const FUTURES_OWNED_WORKTREE = 'This worktree belongs to an alternative futures session. Adopt or discard it from the Futures board.';

/** AF12: the project's current branch (where a merge lands), or null when detached or unknown. */
async function currentBranch(repoRoot: string): Promise<string | null> {
    try {
        const result = await runWorktreeGit(repoRoot, ['symbolic-ref', '-q', '--short', 'HEAD'], { okExitCodes: [1] });
        return result.exitCode === 0 ? result.stdout.trim() || null : null;
    } catch {
        return null;
    }
}

/**
 * AF12: a chat's own git worktree: making it, its status, commit, merge and
 * discard, and the folder the chat's agent works in. A worktree record is only
 * acted on when it lies in the IDE's own worktree folder.
 */
export class ChatWorktrees {
    private readonly options: AgentSessionServiceOptions;
    private readonly host: Pick<ChatHost, 'open' | 'stopAgent' | 'worktreeRemoved'>;
    private readonly platform: NodeJS.Platform;
    /** AF12: the real path of the worktree folder, once it exists (links followed). */
    private storageReal: string | null | undefined = undefined;

    constructor(options: AgentSessionServiceOptions, host: Pick<ChatHost, 'open' | 'stopAgent' | 'worktreeRemoved'>) {
        this.options = options;
        this.host = host;
        this.platform = options.platform ?? process.platform;
    }

    /** Whether a new chat of the window's folder can have its own worktree. */
    async availability(window: WindowPort): Promise<WorktreeAvailabilityView> {
        const root = this.options.rootOf(window);
        if (!root) {
            return { ok: false, message: 'Open a folder to start a chat in a worktree.' };
        }
        if (!this.options.worktreeStorageDir) {
            return { ok: false, message: 'Worktrees are not available here.' };
        }
        if (!this.options.isTrusted(window)) {
            return { ok: false, message: 'Trust this folder to start chats in their own worktree.' };
        }
        const availability = await canUseWorktrees(root);
        return availability.ok ? { ok: true, message: null } : { ok: false, message: availability.message };
    }

    async status(window: WindowPort, sessionId: unknown): Promise<WorktreeStatusView> {
        const { live, worktree } = await this.open(window, sessionId);
        const into = await currentBranch(worktree.repoRoot);
        if (worktree.removed) {
            return { branch: worktree.branch, into, exists: false, removed: true, files: [], ahead: 0, behind: 0, hasUncommitted: false };
        }
        const status = await this.call(() => worktreeStatus(this.info(live)));
        return {
            branch: worktree.branch,
            into,
            exists: status.exists,
            removed: false,
            files: status.files.map((file) => ({ path: file.path, status: file.status, committed: file.committed, uncommitted: file.uncommitted })),
            ahead: status.ahead,
            behind: status.behind,
            hasUncommitted: status.hasUncommitted,
        };
    }

    async commit(window: WindowPort, sessionId: unknown, message: unknown): Promise<WorktreeCommitView> {
        const { live } = await this.open(window, sessionId, true);
        const text = typeof message === 'string' ? message.trim() : '';
        if (!text || text.length > 10_000 || text.includes('\0')) {
            throw new Error('A commit needs a message of at most 10,000 characters.');
        }
        const result = await this.call(() => commitAll(this.info(live), text));
        return { commit: result?.commit ?? null, fileCount: result?.fileCount ?? 0 };
    }

    async merge(window: WindowPort, sessionId: unknown, strategy: unknown): Promise<WorktreeMergeView> {
        const { live } = await this.open(window, sessionId, true);
        if (strategy !== 'merge' && strategy !== 'squash') {
            throw new Error('Unknown merge strategy.');
        }
        // The merge into the person's branch runs their hooks: only in a trusted folder.
        if (!this.options.isTrusted(window)) {
            throw new Error('This folder is in Restricted Mode. Trust it to merge an agent\'s branch into it.');
        }
        const message = strategy === 'squash' ? live.state.title : undefined;
        const result = await this.call(() => mergeIntoCurrent(this.info(live), { strategy, message }));
        return { strategy: result.strategy, into: result.into, commit: result.commit, nothingToMerge: result.nothingToMerge };
    }

    /** Removes the chat's worktree and deletes its branch; the chat stays, read-only. */
    async discard(window: WindowPort, sessionId: unknown): Promise<void> {
        const { live, worktree } = await this.open(window, sessionId, true);
        this.host.stopAgent(live);
        await this.call(() => removeWorktree(this.info(live), { deleteBranch: true }));
        await this.host.worktreeRemoved(live, worktree);
    }

    /** AF12: a worktree and branch for a new chat; only a trusted folder gets one. */
    async create(window: WindowPort, root: string, id: string, label: string): Promise<{ worktree: SessionWorktree; dirty: boolean }> {
        // AF12: git creates the worktree with no hook of the repository; still, only a trusted folder gets one.
        if (!this.options.isTrusted(window)) {
            throw new Error('This folder is in Restricted Mode. Trust it to start a chat in its own worktree.');
        }
        const created = await this.call(() => createWorktree({ projectRoot: root, storageDir: this.requireStorage(), sessionId: id, label }));
        return { worktree: { branch: created.branch, path: created.path, cwd: created.cwd, baseCommit: created.baseCommit, repoRoot: created.repoRoot }, dirty: created.dirty };
    }

    /** The chat and its worktree, for a worktree call of a window that has the chat's folder open. */
    private async open(window: WindowPort, sessionId: unknown, mutating = false): Promise<{ live: Live; worktree: SessionWorktree }> {
        const live = await this.host.open(window, sessionId);
        if (this.options.rootOf(window) !== live.root) {
            throw new Error(`This chat belongs to ${live.root}; open that folder to manage its worktree.`);
        }
        const worktree = live.state.worktree;
        if (!worktree) {
            throw new Error('This chat does not have a worktree.');
        }
        if (mutating) {
            if (worktree.removed) {
                throw new Error('The worktree of this chat was discarded.');
            }
            if (worktree.owner === 'futures') {
                throw new Error(FUTURES_OWNED_WORKTREE);
            }
            await live.ending;
            if (live.turnActive) {
                throw new Error('The agent is still working. Stop it or wait for it to finish, then try again.');
            }
        }
        this.checkLocation(worktree);
        return { live, worktree };
    }

    /** #531: what worktreeManager needs for a worktree made for a chat that is not tracked yet. */
    infoOf(sessionId: string, label: string, worktree: SessionWorktree): WorktreeInfo {
        this.checkLocation(worktree);
        return { sessionId, label, repoRoot: worktree.repoRoot, path: worktree.path, cwd: worktree.cwd, branch: worktree.branch, baseCommit: worktree.baseCommit, createdAt: 0 };
    }

    /** What worktreeManager needs, rebuilt from the chat's stored record (never from the page). */
    info(live: Live): WorktreeInfo {
        const worktree = live.state.worktree;
        if (!worktree) {
            throw new Error('This chat does not have a worktree.');
        }
        return this.infoOf(live.state.id, live.state.title, worktree);
    }

    /** A worktree record is only acted on when it lies in the IDE's own worktree folder. */
    checkLocation(worktree: SessionWorktree): void {
        const storage = this.options.worktreeStorageDir;
        const inside = (dir: string): boolean => isSameOrInside(dir, worktree.path, this.platform) && path.resolve(worktree.path) !== path.resolve(dir);
        if (!storage || !(inside(path.resolve(storage)) || inside(this.realStorageDir(storage))) || !isSameOrInside(worktree.path, worktree.cwd, this.platform)) {
            throw new Error('The worktree of this chat is not one the IDE created.');
        }
    }

    private realStorageDir(storage: string): string {
        if (this.storageReal === undefined) {
            try {
                this.storageReal = fs.realpathSync.native(storage);
            } catch {
                // Not created yet: try again next time.
                return path.resolve(storage);
            }
        }
        return this.storageReal ?? path.resolve(storage);
    }

    private requireStorage(): string {
        if (!this.options.worktreeStorageDir) {
            throw new Error('Worktrees are not available here.');
        }
        return this.options.worktreeStorageDir;
    }

    /** Runs a worktreeManager call; its refusals reach the page as plain errors with the files involved. */
    async call<T>(run: () => Promise<T>): Promise<T> {
        try {
            return await run();
        } catch (error) {
            if (error instanceof WorktreeError) {
                const files = error.files.length === 0 ? '' : ` Files: ${error.files.slice(0, 8).join(', ')}${error.files.length > 8 ? ` and ${error.files.length - 8} more` : ''}.`;
                throw new Error(`${error.message}${files}`);
            }
            throw new Error(errorMessage(error));
        }
    }

    /** The folder the chat's agent works in: its worktree (AF12), or the project. */
    workRoot(live: Live): string {
        const worktree = live.state.worktree;
        if (!worktree) {
            return live.root;
        }
        if (worktree.removed) {
            throw new Error('The worktree of this chat was discarded, so it cannot continue. Start a new chat.');
        }
        this.checkLocation(worktree);
        return worktree.cwd;
    }
}
