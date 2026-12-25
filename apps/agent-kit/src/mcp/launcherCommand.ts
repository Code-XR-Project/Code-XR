import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AgentActionError, type AgentActions, type SceneInfo } from '@codexr/core/agent-context/agentActions';
import { AgentVoiceMailbox } from '@codexr/core/voice/agentVoiceMailbox';
import type { McpToolHandler, McpToolResult } from '@codexr/core/agent-context/mcpProtocol';
import type { FileMetrics } from '@codexr/core/agent-context/analysisFiles';
import type { FunctionMetric } from '@codexr/core/metrics/functionMetrics';
import type { LanLink } from '@codexr/core/server/lanLinks';
import type { KitRuntime, MeasuredTurn, RuntimeStatus } from '../runtime/kitRuntime';
import { defaultExportFolder } from '../runtime/sceneExport';
import type { SceneLinkRequest } from '../runtime/sceneLink';
import type { ShareNews, ShareStatus } from '../runtime/sceneShare';
import { differing, launchFingerprint, normalizeSettings, type KitSettings, type SettingValue } from '../settings/kitSettings';
import { chatsOf, failedClause, keptClause } from '@codexr/core/agent-flow/claudeCodeChats';
import { cleanChats } from './cleanChats';
import { runConfig, showValue } from './launcherConfig';
import { describeHeadset, describeSharing, runShare, SHARE_ENDED, SHARE_USAGE, SHARE_WILL_END, shareLine } from './launcherShare';
import { completionTable } from './launcherCompletion';
import { helpText, hotspotsText, isCommand, matchFile, metricsText, turnText } from './launcherReports';
import { sessionOf, unquote } from '../cli/typedText';

/**
 * `/code-xr` and its arguments (launcherReports.ts lists them) in Claude Code,
 * answered without a model turn (#1144, #1148): the plugin's hooks catch the command
 * before it reaches Claude and call this tool, which does the work and gives
 * the text to print. The tool is served only with `codexr mcp --launcher` and
 * marked as an app's (`_meta.ui.visibility`), so Claude is not offered it.
 *
 * What a command prints is for the person: some of it is analysis data, which
 * agents are not given (#1120). Only `note` ever reaches Claude; it never
 * carries any.
 *
 * Two callers (plugin/hooks/):
 * - `launcher.js`, a hooks module (Claude Code with mods): reads the answer
 *   as JSON (`reply: "answer"`), prints the text,
 *   asks `confirm.question` in a dialog and calls again with `confirmed`;
 * - the `UserPromptExpansion` hook, on older versions (`reply: "hook"`): the
 *   answer is the hook's own JSON, which blocks the command and shows the
 *   text. It has no dialog, so a question names the argument that agrees.
 *
 * What nobody typed goes to a tool of its own, `plugin_event` (#1162): the
 * plugin can be updated under an open chat, whose server is still the old
 * one. Told of an event it does not know, `run_command` of an old server ran
 * a bare /code-xr and opened the browser; a tool it does not have only fails.
 * A new event therefore never goes through `run_command`.
 *
 * The `UserPromptSubmit` hook sends each prompt there before Claude
 * reads it (`event: "prompt"`), so `turn` knows how the files were (#1152).
 * Its answer is empty: anything else would reach Claude.
 *
 * Settings (#1154): Claude Code stores them and starts the server with them,
 * but does not tell a running one. `launcher.js` sends them with each command
 * (`settings`), and when one changes in `/config` (`event: "settings"`).
 */

export const LAUNCHER_TOOL = 'run_command';
export const EVENT_TOOL = 'plugin_event';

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
        /** Doing it takes a while: what the status line says meanwhile. */
        readonly busy?: string;
        /** What agrees by typing, where no dialog can be shown. */
        readonly typed: string;
    };
    /** For Claude, with the person's next message; never starts a turn. */
    readonly note?: string;
    /** Settings `/code-xr config` changed, for Claude Code to store. */
    readonly set?: Readonly<Record<string, SettingValue>>;
    /** For the clipboard: the plugin's hooks put `value` there (links.js) and print `done`; `text` is for where they cannot. */
    readonly copy?: { readonly value: string; readonly done: string };
    /** The scene is shared: the plugin's hooks show who wants to enter (share.js). */
    readonly shared?: true;
}

export interface LauncherRequest {
    /** Everything after `/code-xr`, as typed. */
    readonly args: string;
    readonly sessionId: string | null;
    /** The person answered yes to `confirm`. */
    readonly confirmed: boolean;
    /** When it was typed; now, unless another window asks. */
    readonly at?: number;
}

/** Whether a page shows what a command did: one opened now, or the ones already open; `elsewhere` when another device has it too. */
type PageAnswer = Awaited<ReturnType<KitRuntime['showFile']>>;

/** The runtime's actions, and what only the person's own commands do (KitRuntime). */
export interface LauncherActions extends AgentActions {
    /** Follows a chat whose transcript does not exist yet. */
    followWhenStarted(sessionId: string): void;
    chatGoesOn(from: string, to: string): Promise<boolean>;
    chatNow(sessionId: string, since: number): string;
    status(): Promise<RuntimeStatus>;
    refreshInPlace(): Promise<SceneInfo>;
    fileMetrics(options: { readonly fresh: boolean }): Promise<FileMetrics[]>;
    functionsOf(relativePath: string): Promise<readonly FunctionMetric[]>;
    turn(sessionId: string, back: number): Promise<MeasuredTurn | null>;
    keepTurns(): void;
    promptSent(sessionId: string, prompt: string): Promise<void>;
    forgetTurns(sessionIds: readonly string[]): void;
    showFile(relativePath: string): Promise<PageAnswer>;
    replayTurns(sessionId: string, turns: number): Promise<PageAnswer>;
    openForHeadset(): Promise<LanLink>;
    exportScene(destination: string): Promise<string>;
    shareDownload(): ReturnType<KitRuntime['shareDownload']>;
    share(): Promise<ShareStatus>;
    shareChat(visible: boolean): void;
    removeGuest(name: string): ReturnType<KitRuntime['removeGuest']>;
    stopSharing(): Promise<boolean>;
    shareNews(waitMs: number, chat: string, since: number): Promise<ShareNews>;
    askOwner: KitRuntime['askOwner'];
    hasOtherOwner(): boolean;
    takePlace(): Promise<boolean>;
    currentSettings(): KitSettings;
    takeStoredSettings: KitRuntime['takeStoredSettings'];
    applySettings(settings: KitSettings): Promise<void>;
    made(): Promise<void>;
}

export interface LauncherOptions {
    readonly root: string;
    readonly runtime: LauncherActions;
    readonly claudeDir?: string;
    /** #1164: where the scene learns which chat opened it (tests pass their own). */
    readonly voiceMailbox?: AgentVoiceMailbox;
}

const MAX_REPLAY_TURNS = 50;
const MAX_NEWS_WAIT_MS = 30_000;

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

const seconds = (since: number): string => `${((Date.now() - since) / 1000).toFixed(1)} s`;

/** Where the person sees what a command did in the scene. */
function inPages({ opened, viewers, elsewhere }: PageAnswer): string {
    if (opened) {
        return ' The scene opened in the browser.';
    }
    if (!viewers) {
        return ' No page shows the scene: open it with /code-xr.';
    }
    return elsewhere ? ' On the pages of this computer: other devices keep their own view.' : '';
}

function describeStatus(status: RuntimeStatus): string {
    const { scene } = status;
    if (!scene) {
        return `No Code-XR scene is running for this project. /code-xr opens it.${status.pythonReady ? '' : '\nThe Python environment does not exist yet: /code-xr asks before creating it.'}`;
    }
    const started = new Date(scene.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return [
        `Scene of ${path.basename(scene.target)}: ${scene.url} (${scene.files ?? '?'} files, since ${started})`,
        status.servedHere ? `Watching: ${status.viewers === 0 ? 'no page open' : `${status.viewers} ${status.viewers === 1 ? 'page' : 'pages'}`}` : `Served by another chat or terminal (process ${scene.pid})`,
        ...(status.agentFlow ? [status.agentFlow.summary] : []),
        ...(status.headset ? [`Open to this network: ${status.headset.url}`] : status.servedHere && !status.share ? ['Only this computer can open it.'] : []),
        ...(status.share ? [shareLine(status.share)] : []),
    ].join('\n');
}

/** The folder an export goes to: a new one, or a dated one inside a folder that exists. */
export function exportDestination(typed: string, root: string, target: string): string {
    const bare = unquote(typed.replace(/^@/, ''));
    const dated = defaultExportFolder(target);
    if (!bare) {
        return dated;
    }
    const folder = path.resolve(root, bare.replace(/^~(?=$|[\\/])/, os.homedir()));
    return fs.existsSync(folder) ? path.join(folder, path.basename(dated)) : folder;
}

/** Runs one command. One per server: it remembers which chats already got the pointing note. */
export function createLauncher(options: LauncherOptions): (request: LauncherRequest) => Promise<LauncherAnswer> {
    const noted = new Set<string>();

    const open = async (request: LauncherRequest, setupPython: boolean): Promise<LauncherAnswer> => {
        const typedAt = request.at ?? Date.now();
        if (!insideGitRepository(options.root)) {
            return { text: '/code-xr needs a chat working in a Git repository.' };
        }
        const { openBrowser, firstView, pointing } = options.runtime.currentSettings();
        const inAgentFlow = firstView !== 'city';
        const view = { ...(inAgentFlow ? { view: 'agent-flow' as const, follow: request.sessionId ?? 'current' } : {}), open: openBrowser !== false };
        const before = (await options.runtime.status()).share;
        let scene: SceneInfo;
        try {
            const open = await options.runtime.openScene(view).catch((error: unknown) => {
                if (error instanceof AgentActionError && error.expected) {
                    return null;
                }
                throw error;
            });
            if (!open && !await options.runtime.takePlace()) {
                // Another window typed it at the same moment (#1262): its scene is this one's too.
                const args = { args: request.args, session: request.sessionId ?? undefined, confirmed: request.confirmed, reply: 'answer', at: typedAt };
                const theirs = await options.runtime.askOwner({ tool: LAUNCHER_TOOL, args });
                if (theirs !== null) {
                    return JSON.parse(theirs) as LauncherAnswer;
                }
            }
            scene = open ?? await options.runtime.analyze({ ...view, path: null, depth: 'deep', setupPython });
        } catch (error) {
            if (error instanceof AgentActionError && error.needsPythonSetup) {
                return {
                    text: error.message,
                    confirm: { question: `${error.message} Create it now?`, yes: 'Create it', typed: '/code-xr setup' },
                };
            }
            throw error;
        }
        // The window may go on under another id by now (#1337).
        const sessionId = request.sessionId && options.runtime.chatNow(request.sessionId, typedAt);
        // #1164: the scene's voice talks to the chat that typed /code-xr, never to another chat of the same folder.
        if (sessionId) {
            const mailbox = options.voiceMailbox ?? new AgentVoiceMailbox();
            await Promise.all([...new Set([scene.target, options.root])].map((root) => mailbox.setOwner(root, sessionId))).catch(() => undefined);
        }
        const waiting = inAgentFlow && !!sessionId && !followsChat(scene, sessionId);
        if (waiting) {
            options.runtime.followWhenStarted(sessionId);
        }
        const chat = sessionId ?? '';
        const note = noted.has(chat) || pointing === false ? undefined : POINTING_NOTE;
        if (note) {
            noted.add(chat);
        }
        const opened = describeOpened(scene, waiting);
        const sharing = await describeSharing(options.runtime);
        const ended = before && !(await options.runtime.status()).share ? `\n${SHARE_ENDED}` : '';
        return { text: `${opened}${ended}\n\n${sharing}`, ...(note ? { note } : {}) };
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
            options.runtime.forgetTurns(result.deleted.map((chat) => chat.sessionId));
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

    /** The analysed file a command names, or what to answer instead. */
    const withFile = async (typed: string, usage: string, fresh: boolean, run: (record: FileMetrics) => Promise<LauncherAnswer>): Promise<LauncherAnswer> => {
        if (!typed) {
            return { text: `Which file? ${usage}` };
        }
        const records = await options.runtime.fileMetrics({ fresh });
        const { scene } = await options.runtime.status();
        const match = matchFile(records, typed, scene?.target ?? options.root);
        return 'error' in match ? { text: match.error } : run(match.record);
    };

    const replay = async (request: LauncherRequest, typed: string): Promise<LauncherAnswer> => {
        const turns = typed ? Number(typed) : 1;
        if (!Number.isInteger(turns) || turns < 1 || turns > MAX_REPLAY_TURNS) {
            return { text: `How many turns? /code-xr replay, or /code-xr replay 3 (up to ${MAX_REPLAY_TURNS}).` };
        }
        if (!request.sessionId) {
            return { text: 'Claude Code did not say which chat this is, so there is nothing to replay.' };
        }
        const shown = await options.runtime.replayTurns(request.sessionId, turns);
        return { text: `Agent Flow plays the last ${turns === 1 ? 'turn' : `${turns} turns`} of this chat again.${inPages(shown)}` };
    };

    const turn = async (request: LauncherRequest, typed: string): Promise<LauncherAnswer> => {
        const back = typed ? Number(typed) : 1;
        if (!Number.isInteger(back) || back < 1) {
            return { text: 'Which turn? /code-xr turn is the last one, /code-xr turn 2 the one before it.' };
        }
        const done = request.sessionId ? await options.runtime.turn(request.sessionId, back) : null;
        if (done) {
            return { text: turnText(done.turn, done.deltas, back) };
        }
        return { text: back === 1 ? 'This chat has no turn yet.' : 'That turn was not kept: the last 20 are, from the first /code-xr in this repository on.' };
    };

    const refresh = async (): Promise<LauncherAnswer> => {
        const started = Date.now();
        const scene = await options.runtime.refreshInPlace();
        return { text: `Measured ${path.basename(scene.target)} again: ${scene.files ?? '?'} files in ${seconds(started)}. The open scene updates in place.` };
    };

    const save = async (typed: string): Promise<LauncherAnswer> => {
        const { scene } = await options.runtime.status();
        const folder = await options.runtime.exportScene(exportDestination(typed, options.root, scene?.target ?? options.root));
        return { text: `Scene saved in ${folder}\nIt has the city and the dependency graph, without this chat. Open it through any static web server (README-EXPORT.md inside says how).` };
    };

    const config = async (rest: string): Promise<LauncherAnswer> => {
        const before = options.runtime.currentSettings();
        const answer = runConfig(rest, before);
        if (!answer.set) {
            return answer;
        }
        const after = { ...before, ...answer.set };
        await options.runtime.applySettings(after);
        const { headset, share } = await options.runtime.status();
        if (!headset || !changesNetwork(before, after)) {
            return share && launchFingerprint(before) !== launchFingerprint(after) ? { ...answer, text: `${answer.text}\n${SHARE_WILL_END}` } : answer;
        }
        // At once, on the same port: two links that differ in the certificate only confuse.
        const access = await options.runtime.openForHeadset();
        return { ...answer, text: `${Object.entries(answer.set).map(([key, value]) => `${key}: ${showValue(value)}`).join(', ')}.\nThe network is open again on the same port, and who was in from it has to open this link again. The page of this computer stays as it is, and so does a scene shared with /code-xr share.\n${describeHeadset(access)}` };
    };

    const run = async (request: LauncherRequest, command: string, rest: string): Promise<LauncherAnswer | null> => {
        if (!isCommand(command)) {
            return null;
        }
        const { runtime } = options;
        const agreed = request.confirmed || rest.toLowerCase() === 'confirm';
        switch (command) {
            case 'focus':
                return withFile(rest, '/code-xr focus <file>', false, async (record) => ({
                    text: `The camera goes to ${record.relativePath}.${inPages(await runtime.showFile(record.relativePath))}`,
                }));
            case 'metrics':
                return withFile(rest, '/code-xr metrics <file>', true, async (record) => ({
                    text: metricsText(record, await runtime.functionsOf(record.relativePath)),
                }));
            case 'turn':
                return turn(request, rest);
            case 'replay':
                return replay(request, rest);
            case 'export':
                return save(rest);
            case 'config':
                return config(rest);
            case 'share':
                return await runShare(runtime, rest, request.confirmed) ?? { text: SHARE_USAGE };
            case 'clean-chats':
                return rest && !agreed ? null : clean(request, agreed);
        }
        // The rest take no argument: a word more is a mistake, not something to ignore.
        if (rest) {
            return null;
        }
        switch (command) {
            case '':
                return open(request, request.confirmed);
            case 'setup':
                return open(request, true);
            case 'help':
                return { text: helpText() };
            case 'status':
                return { text: describeStatus(await runtime.status()) };
            case 'refresh':
                return refresh();
            case 'hotspots':
                return { text: hotspotsText(await runtime.fileMetrics({ fresh: true })) };
            case 'stop': {
                const stop = await runtime.stopScene();
                return { text: stop.stopped ? `Code-XR scene stopped${stop.url ? ` (${stop.url})` : ''}.` : 'No Code-XR scene is running for this project.' };
            }
            default:
                return null;
        }
    };

    return async (request) => {
        options.runtime.keepTurns();
        const typed = request.args.trim();
        const [word = ''] = typed.split(/\s/, 1);
        try {
            return await run(request, word.toLowerCase(), typed.slice(word.length).trim())
                ?? { text: `Unknown argument "${typed}".\n${helpText()}` };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { text: error instanceof AgentActionError && error.expected ? message : `Code-XR: ${message}` };
        }
    };
}

/** The answer as a blocking `UserPromptExpansion` hook gives it. */
function hookReply(answer: LauncherAnswer): string {
    // This way cannot store a setting: Claude Code's own command does.
    const store = Object.entries(answer.set ?? {}).map(([key, value]) => `/config code-xr.${key}=${value}`);
    const reason = [
        answer.text,
        ...(answer.confirm ? [`To agree, type: ${answer.confirm.typed}`] : []),
        ...(store.length ? ['Only in this chat. To keep it, type:', ...store] : []),
    ].join('\n');
    return JSON.stringify({
        decision: 'block', reason,
        hookSpecificOutput: { hookEventName: 'UserPromptExpansion', suppressOriginalPrompt: true },
    });
}

/** What of the settings decides how the network reaches the scene. */
const changesNetwork = (before: KitSettings, after: KitSettings): boolean => {
    const used = (settings: KitSettings): unknown[] => [settings['certificate'], ...(settings['certificate'] === 'own' ? [settings['certificateFile'], settings['certificateKey']] : [])];
    return JSON.stringify(used(before)) !== JSON.stringify(used(after));
};

/** What the plugin's tools answer to another chat of the project (#1188): the same, in the scene that is open. */
export function answerOtherChats(options: LauncherOptions): (request: SceneLinkRequest) => Promise<string> {
    const handlers = [launcherHandler, pluginEventHandler].map((handler) => handler(options, false));
    return async ({ tool, args }) => {
        const result = await handlers.find((handler) => handler.tool.name === tool)?.call(args);
        return (result?.content ?? []).map((block) => ('text' in block ? block.text : '')).join('');
    };
}

/** These are about the chat they are typed in, not about the scene. */
const OF_THE_CHAT = new Set(['help', 'turn', 'clean-chats']);
/** Neither do these wait for a scene that is being made. */
const WITHOUT_SCENE = new Set([...OF_THE_CHAT, 'status', 'config']);

const wordOf = (typed: string): string => typed.trim().split(/\s/, 1)[0].toLowerCase();

/** What this window knows of its settings, one per server. */
interface SettingsNews {
    /** When each one was last changed, here or by another window: an older change does not undo it (#1335). */
    readonly changedAt: Record<string, number>;
    /** The last ones its hooks brought: Claude Code's as they were when the hooks loaded. */
    brought: KitSettings | null;
    /** Changed here, and the window that has the scene does not know yet. */
    untold: Readonly<Record<string, KitSettings[string]>>;
}
const settingsNews = new WeakMap<LauncherActions, SettingsNews>();

function newsOf(runtime: LauncherActions): SettingsNews {
    const news = settingsNews.get(runtime) ?? { changedAt: {}, brought: null, untold: {} };
    settingsNews.set(runtime, news);
    return news;
}

const asSettings = (value: unknown): object | null => (value && typeof value === 'object' ? value : null);

/**
 * Takes the settings a call brings: all of them from this window's hooks, or
 * the "changed" ones from another window. Only what is new in them counts:
 * the hooks go on bringing what they loaded with, which may be from before
 * another window, or this one, changed something (#1280).
 */
async function takeSettings(runtime: LauncherActions, args: Record<string, unknown>): Promise<void> {
    const known = runtime.currentSettings();
    const all = asSettings(args['settings']);
    const news = newsOf(runtime);
    // First what another chat stored (#1470): what this call brings is on top.
    for (const key of runtime.takeStoredSettings()) {
        news.changedAt[key] = Date.now();
        news.untold = Object.fromEntries(Object.entries(news.untold).filter(([untold]) => untold !== key));
    }
    const before = runtime.currentSettings();
    const times = (asSettings(args['changed_at']) ?? {}) as Record<string, number>;
    const some = Object.entries(asSettings(args['changed']) ?? {}).filter(([key]) => (times[key] ?? Date.now()) >= (news.changedAt[key] ?? 0));
    if (!all && !some.length) {
        return;
    }
    const given = normalizeSettings(all ?? { ...before, ...Object.fromEntries(some) });
    const after = { ...before, ...differing(given, all ? news.brought ?? known : before) };
    for (const key of Object.keys(differing(after, before))) {
        news.changedAt[key] = times[key] ?? Date.now();
    }
    if (all) {
        news.brought = given;
        news.untold = { ...news.untold, ...differing(after, before) };
    }
    await runtime.applySettings(after);
}

/** Asks the window that has the scene, and tells it what changed here until it answers. */
async function askOwnerWithNews(runtime: LauncherActions, tool: string, args: Record<string, unknown>): Promise<string | null> {
    const news = newsOf(runtime);
    const told = news.untold;
    const answer = await runtime.askOwner({ tool, args: { ...args, ...(Object.keys(told).length ? { changed: told, changed_at: news.changedAt } : {}) } });
    if (answer !== null || !runtime.hasOtherOwner()) {
        // Nobody else has the scene, or it knows now.
        news.untold = Object.fromEntries(Object.entries(news.untold).filter(([key, value]) => value !== told[key]));
    }
    return answer;
}

/** This window goes on under another chat id (`/clear`): told to the scene, also when another window serves it (#1304). */
export async function tellChatGoesOn(runtime: LauncherActions, from: string, to: string): Promise<void> {
    if (!await runtime.chatGoesOn(from, to)) {
        await runtime.askOwner({ tool: EVENT_TOOL, args: { event: 'goes-on', session: to, after: from } });
    }
}

/** What the plugin tells its server without anybody typing /code-xr: it can never open a scene (#1162). */
export function pluginEventHandler(options: LauncherOptions, asksOwner = true): McpToolHandler {
    return {
        tool: {
            name: EVENT_TOOL,
            title: 'Code-XR plugin event',
            description: '[Code-XR] Internal: the plugin\'s hooks call it. Never call it yourself.',
            inputSchema: {
                type: 'object',
                properties: {
                    event: { type: 'string', enum: ['prompt', 'settings', 'complete', 'share', 'goes-on'] },
                    after: { type: 'string' },
                    wait_ms: { type: 'number' },
                    since: { type: 'number' },
                    session: { type: 'string' },
                    prompt: { type: 'string' },
                    settings: { type: 'object' },
                    changed: { type: 'object' },
                    changed_at: { type: 'object' },
                },
                required: ['event'],
            },
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
            _meta: { ui: { visibility: ['app'] } },
        },
        async call(args): Promise<McpToolResult> {
            if (args['event'] === 'prompt') {
                await options.runtime.promptSent(sessionOf(args), typeof args['prompt'] === 'string' ? args['prompt'] : '');
            }
            if (args['event'] === 'goes-on') {
                await options.runtime.chatGoesOn(String(args['after'] ?? ''), sessionOf(args));
            }
            const { settings: _settings, changed: _changed, changed_at: _changedAt, ...asked } = args;
            if (args['event'] !== 'prompt') {
                await takeSettings(options.runtime, args);
            }
            // The scene, and who is in it, may be another chat's: it has to know what changes here.
            const forOwner = ['share', 'complete'].includes(String(args['event'])) || (args['event'] === 'settings' && Object.keys(newsOf(options.runtime).untold).length > 0);
            const owner = asksOwner && forOwner ? await askOwnerWithNews(options.runtime, EVENT_TOOL, asked) : null;
            if (owner !== null) {
                return { content: [{ type: 'text', text: owner }] };
            }
            if (args['event'] === 'share') {
                // Shown to the person by share.js; the codes in it never go to Claude.
                const wait = Math.min(Math.max(Number(args['wait_ms']) || 0, 0), MAX_NEWS_WAIT_MS);
                return { content: [{ type: 'text', text: JSON.stringify(await options.runtime.shareNews(wait, sessionOf(args), Number(args['since']) || 0)) }] };
            }
            if (args['event'] === 'complete') {
                // No scene, no files: the commands that name one need it open too.
                const records = await options.runtime.fileMetrics({ fresh: false }).catch(() => []);
                const { share } = await options.runtime.status();
                const table = completionTable(options.runtime.currentSettings(), records.map((record) => record.relativePath), share?.guests);
                return { content: [{ type: 'text', text: JSON.stringify(table) }] };
            }
            // Anything else would reach Claude.
            return { content: [{ type: 'text', text: '{}' }] };
        },
    };
}

/** `asksOwner`: whether a scene of another chat of the project answers, when this one has none (#1188). */
export function launcherHandler(options: LauncherOptions, asksOwner = true): McpToolHandler {
    const run = createLauncher(options);
    /** This chat's settings follow what its command changed in the other one. */
    const adopt = async (answer: LauncherAnswer): Promise<LauncherAnswer> => {
        if (answer.set) {
            await options.runtime.applySettings({ ...options.runtime.currentSettings(), ...answer.set });
        }
        return answer;
    };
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
                    at: { type: 'number' },
                    reply: { type: 'string', enum: ['answer', 'hook'] },
                    settings: { type: 'object' },
                    changed: { type: 'object' },
                    changed_at: { type: 'object' },
                },
            },
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
            _meta: { ui: { visibility: ['app'] } },
        },
        async call(args): Promise<McpToolResult> {
            const typed = args['args'];
            if (typeof typed !== 'string') {
                // Only what the person typed runs, a bare /code-xr included: that one says args: "" (#1162).
                return { content: [{ type: 'text', text: 'Nothing was run: run_command needs args, what was typed after /code-xr.' }], isError: true };
            }
            const at = Number(args['at']) || Date.now();
            await takeSettings(options.runtime, args);
            const word = wordOf(typed);
            const owner = asksOwner && !OF_THE_CHAT.has(word) ? await askOwnerWithNews(options.runtime, LAUNCHER_TOOL, { args: typed, session: args['session'], confirmed: args['confirmed'], reply: 'answer', at }) : null;
            if (owner === null && !WITHOUT_SCENE.has(word)) {
                await options.runtime.made();
            }
            const answer = owner !== null ? await adopt(JSON.parse(owner) as LauncherAnswer) : await run({
                args: typed,
                sessionId: sessionOf(args) || null,
                confirmed: args['confirmed'] === true,
                at,
            });
            if (answer.set) {
                const news = newsOf(options.runtime);
                for (const key of Object.keys(answer.set)) {
                    news.changedAt[key] = at;
                }
                if (owner === null && options.runtime.hasOtherOwner()) {
                    // Another window is making the scene: told with the next thing it is asked (#1335).
                    news.untold = { ...news.untold, ...answer.set };
                }
            }
            // JSON as text both ways: how a client hands structured content to a hook has varied between versions.
            return { content: [{ type: 'text', text: args['reply'] === 'hook' ? hookReply(answer) : JSON.stringify(answer) }] };
        },
    };
}
