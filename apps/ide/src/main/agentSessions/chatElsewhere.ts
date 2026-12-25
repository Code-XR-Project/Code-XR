import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { LoginTerminal } from '../../shared/agentSession.ts';
import { diskProbe, findOnPath, loginProgram, nativeLoginProgram } from './agentCatalog.ts';
import { commandLine, parseCloudSessionRef, resumeArgs, teleportArgs } from '@codexr/core/claude-sessions/claudeSessionContinuity';
import { CHAT_SYNC_TOOLS, continueCommand, type ChatSyncToolId } from '@codexr/core/chat-sync/chatSync';
import { isOpenTargetId, openTarget } from '@codexr/core/chat-sync/openTargets';
import type { AgentSessionServiceOptions, WindowPort } from './agentSessionPorts.ts';
import { requireString, syncToolOf, terminalSize } from './agentCalls.ts';
import type { ChatHost, Live } from './liveChat.ts';

type Host = Pick<ChatHost, 'open' | 'assertContinuable' | 'workRoot' | 'stopAgent' | 'emit'>;

/**
 * A chat continued outside the IDE, or brought into it: the agent's own command
 * line in a terminal, its official app, and claude.ai (#431, #953). The IDE lets
 * go of the chat first, so only one process writes its session.
 */
export class ChatElsewhere {
    private readonly options: AgentSessionServiceOptions;
    private readonly host: Host;
    private readonly platform: NodeJS.Platform;

    constructor(options: AgentSessionServiceOptions, host: Host) {
        this.options = options;
        this.host = host;
        this.platform = options.platform ?? process.platform;
    }

    /**
     * #431: brings a claude.ai/code session into the folder with `claude
     * --teleport <id>`, run by the agent's own Claude CLI (the adapter's
     * `--cli`) in a new terminal of the window. Once there it is a local
     * session the person adds with Import chats (#298).
     */
    async importFromWeb(window: WindowPort, ref: unknown, link: unknown, cols: unknown, rows: unknown, confirm: (commandLine: string) => Promise<boolean>): Promise<LoginTerminal | null> {
        const agentRef = requireString(ref, 'agent', 200);
        const cloudId = typeof link === 'string' && link.length <= 2000 ? parseCloudSessionRef(link) : null;
        if (!cloudId) {
            throw new Error('Paste a claude.ai/code session link or its id (session_...).');
        }
        if (!this.options.rootOf(window)) {
            throw new Error('Open a folder to import a chat into it.');
        }
        const args = teleportArgs(cloudId);
        if (!(await confirm(commandLine(args)))) {
            return null;
        }
        return this.openClaudeCli(window, agentRef, args, 'Claude Code: import from claude.ai', cols, rows);
    }

    /**
     * #431: continues the chat in a terminal with the Claude CLI (`claude
     * --resume`). The IDE lets go of the chat's agent first, so only one
     * process writes the session; the next message here starts it again and
     * reads what was done meanwhile.
     */
    async continueInTerminal(window: WindowPort, sessionId: unknown, cols: unknown, rows: unknown): Promise<LoginTerminal> {
        const live = await this.host.open(window, sessionId);
        this.host.assertContinuable(live, window);
        const agentSessionId = live.state.agentSessionId;
        if (!agentSessionId) {
            throw new Error('This chat has not reached Claude Code yet: send a first message.');
        }
        await live.ending;
        if (live.turnActive) {
            throw new Error('The agent is still answering; wait for it or stop it first.');
        }
        // #953: Codex and Gemini CLI continue in their own CLI (`codex resume <id>`, `gemini --resume <id>`), found on PATH.
        const tool = syncToolOf(this.options.catalog, live.state.agentRef);
        if (tool && tool !== 'claude') {
            const name = CHAT_SYNC_TOOLS[tool].name;
            const opened = await this.openToolCli(window, live, tool, agentSessionId, cols, rows);
            this.host.stopAgent(live);
            this.host.emit(live, { type: 'notice', id: randomUUID(), level: 'info', text: `Continued in ${name} in a terminal. The next message here picks up what was done there; close that ${name} session first.` });
            return opened;
        }
        const args = resumeArgs(agentSessionId);
        const opened = await this.openClaudeCli(window, live.state.agentRef, args, `Claude Code: ${live.state.title}`, cols, rows, this.host.workRoot(live));
        this.host.stopAgent(live);
        this.host.emit(live, { type: 'notice', id: randomUUID(), level: 'info', text: 'Continued in a terminal. The next message here picks up what was done there; close that terminal session first.' });
        return opened;
    }

    /**
     * "Open in" (12-dic): opens the chat in an official app of its agent
     * through that app's deep link (Claude Code for VS Code, the Codex app).
     * The link is built here from the chat's own session id, never taken from
     * the page. Like Continue in terminal, the IDE lets go of the session
     * first, so only one process writes it.
     */
    async openInApp(window: WindowPort, sessionId: unknown, targetId: unknown): Promise<string> {
        if (!isOpenTargetId(targetId)) {
            throw new Error('Unknown app.');
        }
        const live = await this.host.open(window, sessionId);
        this.host.assertContinuable(live, window);
        const tool = syncToolOf(this.options.catalog, live.state.agentRef);
        const agentSessionId = live.state.agentSessionId;
        if (!tool || !agentSessionId) {
            throw new Error('This chat has not reached its agent yet: send a first message.');
        }
        const target = openTarget(tool, targetId, agentSessionId);
        if (!target) {
            throw new Error(`${live.state.agentName} chats do not open in that app.`);
        }
        if (target.kind !== 'link' || !target.link) {
            throw new Error(`${target.label}: ${target.why}`);
        }
        if (!this.options.openExternal) {
            throw new Error('This IDE cannot open other apps\' links in this mode.');
        }
        await live.ending;
        if (live.turnActive) {
            throw new Error('The agent is still answering; wait for it or stop it first.');
        }
        await this.options.openExternal(target.link);
        this.host.stopAgent(live);
        this.host.emit(live, { type: 'notice', id: randomUUID(), level: 'info', text: `Opened in ${target.label}. The next message here picks up what was done there; close the chat there first.` });
        return target.label;
    }

    /** #953: a tool's own CLI (found on PATH) continuing `agentSessionId`, in a new terminal of the window. */
    private async openToolCli(window: WindowPort, live: Live, tool: ChatSyncToolId, agentSessionId: string, cols: unknown, rows: unknown): Promise<LoginTerminal> {
        const command = continueCommand(tool, agentSessionId);
        if (!command) {
            throw new Error(`${CHAT_SYNC_TOOLS[tool].name} cannot continue a session from the command line.`);
        }
        if (!this.options.spawnAllowed) {
            throw new Error('Agents cannot start in this mode.');
        }
        if (!this.options.isTrusted(window)) {
            throw new Error('This folder is in Restricted Mode. Trust it to start an agent.');
        }
        const definition = this.options.catalog.definition(live.state.agentRef);
        const resolution = definition ? await this.options.catalog.resolve(definition) : null;
        const env: Record<string, string> = resolution?.found ? { ...resolution.launch.env } : {};
        const found = await findOnPath(command.bin, { ...process.env, ...env }, this.platform, diskProbe);
        if (!found) {
            throw new Error(`${CHAT_SYNC_TOOLS[tool].name}'s own command line (${command.bin}) is not on PATH. Install it, or run this in a terminal: ${command.line}`);
        }
        const viaShell = this.platform === 'win32' && /\.(cmd|bat)$/i.test(found);
        const opened = await this.options.openTerminal(window, {
            command: viaShell ? (process.env['ComSpec'] ?? 'cmd.exe') : found,
            args: viaShell ? ['/d', '/c', found, ...command.args] : [...command.args],
            cwd: this.host.workRoot(live),
            env: { ...(process.env as Record<string, string>), ...env },
            title: `${CHAT_SYNC_TOOLS[tool].name}: ${live.state.title}`,
            ...terminalSize(cols, rows),
        });
        return opened.terminal;
    }

    /** #431: the Claude CLI that Claude Code's ACP adapter wraps, with `args`, in a new terminal of the window. */
    private async openClaudeCli(window: WindowPort, agentRef: string, args: readonly string[], title: string, cols: unknown, rows: unknown, cwd?: string): Promise<LoginTerminal> {
        const definition = this.options.catalog.definition(agentRef);
        if (!definition || definition.preset !== 'claude') {
            throw new Error('Only Claude Code chats move between claude.ai, the terminal and the IDE.');
        }
        if (!this.options.spawnAllowed) {
            throw new Error('Agents cannot start in this mode.');
        }
        if (!this.options.isTrusted(window)) {
            throw new Error('This folder is in Restricted Mode. Trust it to start an agent.');
        }
        const resolution = await this.options.catalog.resolve(definition);
        if (!resolution.found) {
            throw new Error(resolution.detail);
        }
        const launch = resolution.launch;
        const program = await nativeLoginProgram(loginProgram(launch, { args: ['--cli', ...args] }), {
            platform: this.platform,
            arch: process.arch,
            env: launch.env,
            exists: (file) => fs.promises.stat(file).then((stat) => stat.isFile(), () => false),
        });
        const opened = await this.options.openTerminal(window, {
            ...program,
            cwd: cwd ?? this.options.rootOf(window) ?? this.options.homeDir,
            env: { ...launch.env },
            title,
            ...terminalSize(cols, rows),
        });
        return opened.terminal;
    }
}
