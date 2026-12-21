import * as fs from 'node:fs';
import * as path from 'node:path';
import { AgentActionError, type AgentActions, type SceneInfo } from '@codexr/core/agent-context/agentActions';
import type { McpToolHandler, McpToolResult } from '@codexr/core/agent-context/mcpProtocol';
import { cleanChats, chatsOf, failedClause, keptClause } from './cleanChats';

/**
 * `/code-xr`, `/code-xr stop` and `/code-xr clean-chats` in Claude Code,
 * answered without a model turn (#1144): the plugin's hooks catch the command
 * before it reaches Claude and call this tool, which does the work and gives
 * the text to print. The tool is served only with `codexr mcp --launcher` and
 * marked as an app's (`_meta.ui.visibility`), so Claude is not offered it.
 *
 * Two callers (plugin/hooks/):
 * - `launcher.js`, a hooks module (Claude Code with mods): reads the answer
 *   as JSON (`reply: "answer"`), prints the text,
 *   asks `confirm.question` in a dialog and calls again with `confirmed`;
 * - the `UserPromptExpansion` hook, on older versions (`reply: "hook"`): the
 *   answer is the hook's own JSON, which blocks the command and shows the
 *   text. It has no dialog, so a question names the argument that agrees.
 */

export const LAUNCHER_TOOL = 'run_command';

/** What Claude reads with the person's next message after a scene opened, so it can point at buildings (#1141). */
export const POINTING_NOTE = 'The person opened the Code-XR scene of this repository with /code-xr. While it is open, when an answer of yours is mainly about one file of this repository, call the code-xr tool focus_file once with its path (and function, if it is about one function): its building lights up in their scene. Do not announce it, and do not call it for every file you read or edit.';

export interface LauncherAnswer {
    /** What the person reads. */
    readonly text: string;
    /** Nothing was done yet: the person has to agree first. */
    readonly confirm?: {
        readonly question: string;
        readonly yes: string;
        /** It cannot be undone: the dialog offers Cancel first. */
        readonly destructive?: boolean;
        /** What agrees by typing, where no dialog can be shown. */
        readonly typed: string;
    };
    /** For Claude, with the person's next message; never starts a turn. */
    readonly note?: string;
}

export interface LauncherRequest {
    /** Everything after `/code-xr`, as typed. */
    readonly args: string;
    readonly sessionId: string | null;
    /** The person answered yes to `confirm`. */
    readonly confirmed: boolean;
}

/** The runtime's actions, and following a chat whose transcript does not exist yet. */
export interface LauncherActions extends AgentActions {
    followWhenStarted(sessionId: string): void;
}

export interface LauncherOptions {
    readonly root: string;
    readonly runtime: LauncherActions;
    readonly claudeDir?: string;
}

const USAGE = 'Usage: /code-xr opens the scene, /code-xr stop stops it, /code-xr clean-chats deletes this repository\'s old Claude Code chats.';

/** Whether a folder is inside a Git repository (`.git` is a file in a worktree or a submodule). */
export function insideGitRepository(folder: string): boolean {
    for (let current = path.resolve(folder); ; current = path.dirname(current)) {
        if (fs.existsSync(path.join(current, '.git'))) {
            return true;
        }
        if (path.dirname(current) === current) {
            return false;
        }
    }
}

/** Whether Agent Flow follows this very chat, not a stand-in. */
const followsChat = (scene: SceneInfo, sessionId: string): boolean => scene.agentFlow?.sourceId === `claude-code:${sessionId}`;

function describeOpened(scene: SceneInfo, waiting: boolean): string {
    const where = `Code-XR scene of ${path.basename(scene.target)}: ${scene.url}${scene.opened ? ' (opened in the browser)' : ' (open this address in a browser)'}`;
    if (waiting) {
        return `${where}\nAgent Flow: it switches to this chat in a moment.`;
    }
    return scene.agentFlow ? `${where}\n${scene.agentFlow.summary}` : where;
}

/** Runs one command. One per server: it remembers which chats already got the pointing note. */
export function createLauncher(options: LauncherOptions): (request: LauncherRequest) => Promise<LauncherAnswer> {
    const noted = new Set<string>();

    const open = async (request: LauncherRequest, setupPython: boolean): Promise<LauncherAnswer> => {
        if (!insideGitRepository(options.root)) {
            return { text: '/code-xr needs a chat working in a Git repository.' };
        }
        const view = { view: 'agent-flow' as const, follow: request.sessionId ?? 'current', open: true };
        let scene: SceneInfo;
        try {
            scene = await options.runtime.openScene(view).catch((error: unknown) => {
                if (error instanceof AgentActionError && error.expected) {
                    return options.runtime.analyze({ ...view, path: null, depth: 'deep', setupPython });
                }
                throw error;
            });
        } catch (error) {
            if (error instanceof AgentActionError && error.needsPythonSetup) {
                return {
                    text: error.message,
                    confirm: { question: `${error.message} Create it now?`, yes: 'Create it', typed: '/code-xr setup' },
                };
            }
            throw error;
        }
        const waiting = request.sessionId !== null && !followsChat(scene, request.sessionId);
        if (waiting) {
            options.runtime.followWhenStarted(request.sessionId as string);
        }
        const chat = request.sessionId ?? '';
        const note = noted.has(chat) ? undefined : POINTING_NOTE;
        noted.add(chat);
        return { text: describeOpened(scene, waiting), ...(note ? { note } : {}) };
    };

    const clean = (request: LauncherRequest, agreed: boolean): LauncherAnswer => {
        if (!request.sessionId) {
            // Without its id this chat could not be told apart from an old one.
            return { text: 'Nothing was deleted: Claude Code did not say which chat this is.' };
        }
        const name = path.basename(options.root);
        const run = (confirm: boolean): ReturnType<typeof cleanChats> => cleanChats({
            root: options.root, exceptSessionId: request.sessionId, confirm, ...(options.claudeDir ? { claudeDir: options.claudeDir } : {}),
        });
        const result = run(agreed);
        const count = result.deleted.length;
        if (agreed) {
            return { text: `${count ? `Deleted ${chatsOf(count)} of ${name}.` : `No Claude Code chat of ${name} was deleted.`}${keptClause(result)}${failedClause(result)}` };
        }
        if (!count) {
            return { text: `No Claude Code chat of ${name} to delete.${keptClause(result)}` };
        }
        return {
            text: `${chatsOf(count)} of ${name} can be deleted.${keptClause(result)} Nothing was deleted.`,
            confirm: {
                question: `Delete ${chatsOf(count)} of ${name} for good?${keptClause(result)} Deleted chats cannot be resumed.`,
                yes: 'Delete', destructive: true, typed: '/code-xr clean-chats confirm',
            },
        };
    };

    return async (request) => {
        const command = request.args.trim().toLowerCase().split(/\s+/).join(' ');
        try {
            switch (command) {
                case '':
                    return await open(request, request.confirmed);
                case 'setup':
                    return await open(request, true);
                case 'stop': {
                    const stop = await options.runtime.stopScene();
                    return { text: stop.stopped ? `Code-XR scene stopped${stop.url ? ` (${stop.url})` : ''}.` : 'No Code-XR scene is running for this project.' };
                }
                case 'clean-chats':
                    return clean(request, request.confirmed);
                case 'clean-chats confirm':
                    return clean(request, true);
                default:
                    return { text: `Unknown argument "${request.args.trim()}". ${USAGE}` };
            }
        } catch (error) {
            return { text: `Code-XR: ${error instanceof Error ? error.message : String(error)}` };
        }
    };
}

/** The answer as a blocking `UserPromptExpansion` hook gives it. */
function hookReply(answer: LauncherAnswer): string {
    const reason = answer.confirm ? `${answer.text}\nTo agree, type: ${answer.confirm.typed}` : answer.text;
    return JSON.stringify({
        decision: 'block', reason,
        hookSpecificOutput: { hookEventName: 'UserPromptExpansion', suppressOriginalPrompt: true },
    });
}

export function launcherHandler(options: LauncherOptions): McpToolHandler {
    const run = createLauncher(options);
    return {
        tool: {
            name: LAUNCHER_TOOL,
            title: 'Run /code-xr',
            description: '[Code-XR] Internal: the plugin\'s hooks call it to answer /code-xr. Never call it yourself.',
            inputSchema: {
                type: 'object',
                properties: {
                    args: { type: 'string' },
                    session: { type: 'string' },
                    confirmed: { type: 'boolean' },
                    reply: { type: 'string', enum: ['answer', 'hook'] },
                },
            },
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
            _meta: { ui: { visibility: ['app'] } },
        },
        async call(args): Promise<McpToolResult> {
            const session = typeof args['session'] === 'string' ? args['session'].trim() : '';
            const answer = await run({
                args: typeof args['args'] === 'string' ? args['args'] : '',
                sessionId: session || null,
                confirmed: args['confirmed'] === true,
            });
            // JSON as text both ways: how a client hands structured content to a hook has varied between versions.
            return { content: [{ type: 'text', text: args['reply'] === 'hook' ? hookReply(answer) : JSON.stringify(answer) }] };
        },
    };
}
