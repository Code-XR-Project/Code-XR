import fs from 'node:fs';
import path from 'node:path';
import type { BranchCompareView, ChangeDiffView, CompareBasesView, ChatChanges, PendingEditView } from '../../shared/agentSession.ts';
import { applyDiffs, pendingDiffs } from './pendingEdit.ts';
import { normalizeProjectPath } from '../checkpoints/checkpointStore.ts';
import { compareBranchMetrics, isCommitHash, listCompareBases, readBaseVersion, sourcePathCheck, type GitTextRunner } from '@codexr/core/metrics/branchMetricsCompare';
import { isSupportedExtension } from '@codexr/core/analysis/languages/supportedLanguages';
import type { FileSetMetricsRunner } from '@codexr/core/metrics/fileVersionMeasure';
import { errorMessage } from './acpMapping.ts';
import type { AgentSessionServiceOptions, ChangeReview, WindowPort } from './agentSessionPorts.ts';
import { MAX_READ_FILE, requireString } from './agentCalls.ts';
import type { ChatHost, Live } from './liveChat.ts';
import { decodeText } from '../workspace/textEncoding.ts';

const MAX_REVIEW_PATHS = 5000;
const MAX_HUNK_IDS = 5000;

/** #521: hunk ids from the renderer (core/agent-review `hunkId`): a non-empty list of short strings. */
function hunkIds(value: unknown): readonly string[] {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_HUNK_IDS) {
        throw new Error('Invalid list of changes.');
    }
    return [...new Set(value.map((entry) => requireString(entry, 'change id', 64)))];
}

/** Paths from the renderer: an array of project-relative paths (normalised), or 'all'. */
function reviewPaths(value: unknown): readonly string[] | 'all' {
    if (value === 'all') {
        return 'all';
    }
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_REVIEW_PATHS) {
        throw new Error('Invalid list of files.');
    }
    return [...new Set(value.map((entry) => normalizeProjectPath(requireString(entry, 'file path'))))];
}

type ReviewHost = Pick<ChatHost, 'open' | 'assertContinuable' | 'workRoot' | 'insideRoot' | 'setPendingCount'>;

/**
 * What the person reviews of a chat's work: its pending changes and
 * checkpoints (AF5, AF6), the edit a tool call asks permission for (#948), and
 * the chat's folder against the last commit or a branch (#946).
 */
export class ChatReview {
    private readonly options: AgentSessionServiceOptions;
    private readonly host: ReviewHost;

    constructor(options: AgentSessionServiceOptions, host: ReviewHost) {
        this.options = options;
        this.host = host;
    }

    async changes(window: WindowPort, sessionId: unknown): Promise<ChatChanges> {
        const { live, review } = await this.reviewOf(window, sessionId, false);
        return this.refresh(live, review);
    }

    async changeDiff(window: WindowPort, sessionId: unknown, filePath: unknown): Promise<ChangeDiffView> {
        const { live, review } = await this.reviewOf(window, sessionId, false);
        const relative = normalizeProjectPath(requireString(filePath, 'file path'));
        const { oldText, newText } = await review.diff(live.state.id, this.host.workRoot(live), relative);
        return { path: relative, oldText, newText };
    }

    async keep(window: WindowPort, sessionId: unknown, paths: unknown): Promise<ChatChanges> {
        const { live, review } = await this.reviewOf(window, sessionId, true);
        await review.keep(live.state.id, this.host.workRoot(live), reviewPaths(paths));
        return this.refresh(live, review);
    }

    async undo(window: WindowPort, sessionId: unknown, paths: unknown): Promise<ChatChanges> {
        const { live, review } = await this.reviewOf(window, sessionId, true);
        await review.undo(live.state.id, this.host.workRoot(live), reviewPaths(paths));
        return this.refresh(live, review);
    }

    /** #521: keeps some hunks of one file (its base takes them). */
    async keepHunks(window: WindowPort, sessionId: unknown, filePath: unknown, ids: unknown): Promise<ChatChanges> {
        const { live, review } = await this.reviewOf(window, sessionId, true);
        const relative = normalizeProjectPath(requireString(filePath, 'file path'));
        const chosen = hunkIds(ids);
        if (!review.keepHunks) {
            throw new Error('Keeping part of a file is not available here.');
        }
        await review.keepHunks(live.state.id, this.host.workRoot(live), relative, chosen);
        return this.refresh(live, review);
    }

    /** #521: undoes some hunks of one file (written to disk). */
    async undoHunks(window: WindowPort, sessionId: unknown, filePath: unknown, ids: unknown): Promise<ChatChanges> {
        const { live, review } = await this.reviewOf(window, sessionId, true);
        const relative = normalizeProjectPath(requireString(filePath, 'file path'));
        const chosen = hunkIds(ids);
        if (!review.undoHunks) {
            throw new Error('Undoing part of a file is not available here.');
        }
        await review.undoHunks(live.state.id, this.host.workRoot(live), relative, chosen);
        return this.refresh(live, review);
    }

    /**
     * #948 (M8): the file edit a tool call asks permission for, against the
     * file as it is now. Only a file inside the chat's project is read; any
     * other path, or a call without a file edit, is null.
     */
    async pendingEdit(window: WindowPort, sessionId: unknown, toolCallId: unknown): Promise<PendingEditView | null> {
        const live = await this.host.open(window, sessionId);
        const diffs = pendingDiffs(live.state.items, requireString(toolCallId, 'tool call id', 500));
        const first = diffs[0];
        if (!first) {
            return null;
        }
        const file = await this.host.insideRoot(live, first.path).catch(() => null);
        if (!file) {
            return null;
        }
        const stat = await fs.promises.stat(file).catch(() => null);
        if (stat && (!stat.isFile() || stat.size > MAX_READ_FILE)) {
            return null;
        }
        const current = stat ? await this.options.readText(file) : null;
        const relativePath = path.relative(this.host.workRoot(live), file).split(path.sep).join('/');
        return { path: first.path, relativePath, before: current, after: applyDiffs(current, diffs) };
    }

    async previewRestore(window: WindowPort, sessionId: unknown, checkpointId: unknown): Promise<readonly string[]> {
        const { live, review } = await this.reviewOf(window, sessionId, false);
        return review.previewRestore(this.host.workRoot(live), this.checkpointOf(live, checkpointId));
    }

    async restoreCheckpoint(window: WindowPort, sessionId: unknown, checkpointId: unknown): Promise<readonly string[]> {
        const { live, review } = await this.reviewOf(window, sessionId, true);
        const written = await review.restoreCheckpoint(this.host.workRoot(live), this.checkpointOf(live, checkpointId));
        await this.refresh(live, review).catch((error: unknown) => this.options.log?.(`Could not refresh the changes of ${live.state.id}: ${errorMessage(error)}`));
        return written;
    }

    /** Only a checkpoint recorded on one of the chat's own messages can be restored. */
    private checkpointOf(live: Live, checkpointId: unknown): string {
        const id = requireString(checkpointId, 'checkpoint', 128);
        if (!live.state.items.some((item) => item.kind === 'user' && item.checkpoint === id)) {
            throw new Error('That checkpoint is not part of this chat.');
        }
        return id;
    }

    /** The review calls: the window must have the chat's folder open, and the review must exist. */
    private async reviewOf(window: WindowPort, sessionId: unknown, mutating: boolean): Promise<{ live: Live; review: ChangeReview }> {
        const live = await this.host.open(window, sessionId);
        this.host.assertContinuable(live, window);
        const review = this.options.review;
        if (!review) {
            throw new Error('Checkpoints are not available here.');
        }
        if (mutating) {
            await live.ending;
        }
        if (mutating && live.turnActive) {
            throw new Error('The agent is still working. Stop it or wait for it to finish, then try again.');
        }
        return { live, review };
    }

    /** Refreshes the chat's pending count after a review action and returns the list. */
    async refresh(live: Live, review: ChangeReview): Promise<ChatChanges> {
        const changes = await review.pending(live.state.id, this.host.workRoot(live));
        if (changes.disabledReason === null) {
            this.host.setPendingCount(live, changes.files.length);
        }
        return changes;
    }

    /** The chat's folder and a git runner in it, for the comparison calls. */
    private async compareContext(window: WindowPort, sessionId: unknown): Promise<{ readonly root: string; readonly git: GitTextRunner; readonly measure: FileSetMetricsRunner; readonly maxFiles?: number }> {
        const live = await this.host.open(window, sessionId);
        const compare = this.options.branchCompare;
        if (!compare) {
            throw new Error('Comparing against a branch is not available here.');
        }
        const root = this.host.workRoot(live);
        const git: GitTextRunner = async (args) => (await compare.git(root, args, { timeoutMs: 60_000 })).stdout;
        return { root, git, measure: compare.measure, ...(compare.maxFiles !== undefined ? { maxFiles: compare.maxFiles } : {}) };
    }

    async compareBases(window: WindowPort, sessionId: unknown): Promise<CompareBasesView> {
        const { git } = await this.compareContext(window, sessionId);
        return listCompareBases(git);
    }

    async compareChanges(window: WindowPort, sessionId: unknown, request: unknown): Promise<BranchCompareView> {
        const record = request && typeof request === 'object' ? request as { mode?: unknown; ref?: unknown } : {};
        if (record.mode !== 'commit' && record.mode !== 'branch') {
            throw new Error('Choose what to compare against.');
        }
        const ref = record.mode === 'branch' ? requireString(record.ref, 'branch', 250) : null;
        const { root, git, measure, maxFiles } = await this.compareContext(window, sessionId);
        return compareBranchMetrics({ mode: record.mode, ref }, { git, run: measure, root, isSource: sourcePathCheck(isSupportedExtension), ...(maxFiles !== undefined ? { maxFiles } : {}) });
    }

    async compareDiff(window: WindowPort, sessionId: unknown, commit: unknown, filePath: unknown, oldPath: unknown): Promise<ChangeDiffView> {
        if (!isCommitHash(commit)) {
            throw new Error('Not a commit to compare against.');
        }
        const relative = normalizeProjectPath(requireString(filePath, 'file path'));
        const previous = oldPath === null || oldPath === undefined ? relative : normalizeProjectPath(requireString(oldPath, 'file path'));
        const { root, git } = await this.compareContext(window, sessionId);
        const [oldText, newText] = await Promise.all([
            readBaseVersion(git, commit, previous),
            fs.promises.readFile(path.join(root, ...relative.split('/'))).then(decodeText).catch(() => null),
        ]);
        return { path: relative, oldText, newText };
    }
}
