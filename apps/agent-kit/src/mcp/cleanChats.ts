import { deleteClaudeCodeChats, type DeleteClaudeCodeChatsResult } from '@codexr/core/agent-flow/claudeCodeChats';
import type { McpToolHandler } from '@codexr/core/agent-context/mcpProtocol';

/**
 * Deleting this repository's Claude Code chats (#1139): `/code-xr clean-chats`
 * (through the `clean_chats` tool) and `codexr clean-chats`. Both ask the
 * person first: the tool answers with the count until it is called with
 * `confirm: true`, the command line asks y/N unless --yes. The chat asking
 * and the live ones are always kept.
 */

export interface CleanChatsOptions {
    readonly root: string;
    readonly exceptSessionId: string | null;
    readonly confirm: boolean;
    readonly claudeDir?: string;
}

/** The kit's one call into the core (a thin adapter, so the core's signature can move without touching the callers). */
export function cleanChats(options: CleanChatsOptions): DeleteClaudeCodeChatsResult {
    return deleteClaudeCodeChats({
        root: options.root,
        sessionIds: 'all',
        exceptSessionId: options.exceptSessionId,
        dryRun: !options.confirm,
        ...(options.claudeDir ? { claudeDir: options.claudeDir } : {}),
    });
}

export const chatsOf = (count: number): string => `${count} Claude Code chat${count === 1 ? '' : 's'}`;

/** What was kept, in one clause; empty when nothing was. */
export function keptClause(result: DeleteClaudeCodeChatsResult): string {
    const live = result.skipped.filter((skip) => skip.reason === 'live').length;
    const parts = [
        ...(result.skipped.some((skip) => skip.reason === 'excepted') ? ['this chat'] : []),
        ...(live ? [`${live} live one${live === 1 ? '' : 's'}`] : []),
    ];
    return parts.length ? ` Kept: ${parts.join(' and ')}.` : '';
}

/** The chats that could not be deleted (not live, not this one), with why. */
function failures(result: DeleteClaudeCodeChatsResult): DeleteClaudeCodeChatsResult['skipped'] {
    return result.skipped.filter((skip) => skip.reason === 'failed' || skip.reason === 'unsafe');
}

/** The chats that could not be deleted, in one clause; empty when none. */
export function failedClause(result: DeleteClaudeCodeChatsResult): string {
    const list = failures(result);
    return list.length ? ` ${list.length} could not be deleted: ${list.map((entry) => `${entry.sessionId} (${entry.detail ?? entry.reason})`).join(', ')}.` : '';
}

/** The answer after a dry run (confirmed: false) or a deletion (confirmed: true). */
export function describeCleanChats(result: DeleteClaudeCodeChatsResult, root: string, confirmed: boolean): string {
    const failed = failedClause(result);
    if (!confirmed) {
        return result.deleted.length
            ? `${chatsOf(result.deleted.length)} of ${root} would be deleted (their transcripts, which Agent Flow and claude --resume read).${keptClause(result)} Nothing is deleted until the person confirms.`
            : `No Claude Code chat of ${root} to delete.${keptClause(result)}`;
    }
    return result.deleted.length
        ? `Deleted ${chatsOf(result.deleted.length)} of ${root}.${keptClause(result)}${failed}`
        : `No Claude Code chat of ${root} was deleted.${keptClause(result)}${failed}`;
}

export function cleanChatsHandler(root: string, envSessionId: () => string | null): McpToolHandler {
    return {
        tool: {
            name: 'clean_chats',
            title: 'Delete the Claude Code chats of this project',
            description: '[Code-XR] Deletes the Claude Code chats (transcripts) of this project, except the chat calling it and live ones. Without confirm it only says how many it would delete: tell the person and ask; call it with confirm: true only after they agree.',
            inputSchema: {
                type: 'object',
                properties: {
                    confirm: { type: 'boolean', description: 'true deletes; only after the person agreed. Default false: only count.' },
                    except_session: { type: 'string', description: 'The session id of the chat calling this tool: it is kept.' },
                },
            },
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        },
        async call(args) {
            const confirm = args['confirm'] === true;
            const except = typeof args['except_session'] === 'string' && args['except_session'].trim() ? args['except_session'].trim() : envSessionId();
            try {
                const result = cleanChats({ root, exceptSessionId: except, confirm });
                return {
                    content: [{ type: 'text', text: describeCleanChats(result, root, confirm) }],
                    // A count is not a deletion: before confirm the ids are `toDelete`, not `deleted`.
                    structuredContent: confirm
                        ? { confirmed: true, ...result }
                        : { confirmed: false, toDelete: result.deleted, skipped: result.skipped },
                    ...(confirm && failures(result).length ? { isError: true } : {}),
                };
            } catch (error) {
                return { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true };
            }
        },
    };
}
