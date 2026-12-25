import type { RemoteControlView, SessionEvent } from '../../shared/agentSession.ts';
import { errorMessage } from './acpMapping.ts';
import {
    isRemoteControlInFlight,
    isRemoteControlPrompt,
    needsClaudeAiSignIn,
    offersRemoteControl,
    parseRemoteControlReply,
    remoteControlPrompt,
    type RemoteControlReply,
} from '@codexr/core/claude-sessions/claudeSessionContinuity';
import type { AgentSessionServiceOptions, WindowPort } from './agentSessionPorts.ts';
import type { ChatHost, Live } from './liveChat.ts';

/** #987: how long a chat waits for Claude Code to finish connecting Remote Control by itself. */
const REMOTE_STARTUP_WAIT_MS = 20_000;

type Host = Pick<ChatHost, 'open' | 'assertContinuable' | 'ensureAgent' | 'emit'>;

/** #431, #456, #987: a Claude Code chat shared with claude.ai and the Claude mobile app (`/remote-control`). */
export class RemoteControl {
    private readonly options: AgentSessionServiceOptions;
    private readonly host: Host;

    constructor(options: AgentSessionServiceOptions, host: Host) {
        this.options = options;
        this.host = host;
    }

    /**
     * #431: shares the chat with claude.ai/code and the Claude mobile app, or
     * stops sharing it. Claude Code's ACP adapter serves `/remote-control`
     * itself and answers without a model turn.
     *
     * #986: the person is asked only while the setting is `ask` (once: "every
     * chat" stores `always`, and later chats start shared); `never` refuses.
     *
     * #987: the command never enters the transcript and its refusal is never a
     * chat error. A chat whose agent starts with Remote Control waits for the
     * adapter's own connection instead of sending the command into it, and a
     * command refused because a change is in flight waits for that change.
     */
    async set(window: WindowPort, sessionId: unknown, on: unknown, consent: () => Promise<'once' | 'always' | false>): Promise<RemoteControlView | false> {
        const live = await this.host.open(window, sessionId);
        this.host.assertContinuable(live, window);
        if (live.state.remoteControl?.available === false || (!live.state.remoteControl && !this.startsAsClaude(live))) {
            throw new Error(`${live.state.agentName} cannot open this chat on claude.ai. It needs Claude Code's ACP adapter 0.110 or later (Update it in the agent setup) and a claude.ai sign-in.`);
        }
        const turnOn = on === true;
        if (turnOn && !live.state.remoteControl?.active) {
            const mode = (await this.options.claudeRemoteControl?.mode()) ?? 'ask';
            if (mode === 'never') {
                throw new Error('Opening chats on claude.ai is off. Turn it on in Settings > Agents > Continue Claude Code chats on claude.ai.');
            }
            if (mode === 'ask') {
                const answer = await consent();
                if (!answer) {
                    return false;
                }
                if (answer === 'always') {
                    await this.options.claudeRemoteControl?.remember('always');
                }
            }
        }
        live.remoteChange ??= this.change(live, window, turnOn).finally(() => {
            live.remoteChange = null;
        });
        return live.remoteChange;
    }

    /** #987: whether a chat that has not reported its commands yet belongs to Claude Code (whose adapter serves Remote Control). */
    private startsAsClaude(live: Live): boolean {
        return this.options.catalog.definition(live.state.agentRef)?.preset === 'claude';
    }

    /** #987: runs one Remote Control change and returns the chat's state after it. */
    private async change(live: Live, window: WindowPort, on: boolean): Promise<RemoteControlView> {
        const agent = await this.host.ensureAgent(live, window);
        const current = (): RemoteControlView => live.state.remoteControl ?? { available: true, active: false, url: null };
        if (on && current().active) {
            return current();
        }
        if (on && live.remoteAtStartup) {
            // Claude Code connects Remote Control by itself right after the session opens and holds commands meanwhile.
            const settled = await this.nextState(live, REMOTE_STARTUP_WAIT_MS);
            if (settled?.active) {
                return settled;
            }
        }
        await live.ending;
        for (let attempt = 0; ; attempt += 1) {
            if (live.turnActive) {
                throw new Error('The agent is still answering; wait for it or stop it first.');
            }
            if (live.agent !== agent || agent.connection.isClosed) {
                throw new Error('The agent stopped. Try again.');
            }
            const command = { text: '' };
            live.turnActive = true;
            live.remoteCommand = command;
            let reply: RemoteControlReply;
            try {
                await agent.connection.prompt(agent.sessionId, [{ type: 'text', text: remoteControlPrompt(on) }]);
                reply = parseRemoteControlReply(command.text) ?? { state: 'failed', reason: command.text.trim() || 'Claude Code did not answer.' };
            } catch (error) {
                const message = errorMessage(error);
                if (attempt === 0 && isRemoteControlInFlight(message)) {
                    live.turnActive = false;
                    live.remoteCommand = null;
                    const settled = await this.nextState(live, REMOTE_STARTUP_WAIT_MS);
                    if (settled && settled.active === on && !settled.error) {
                        return settled;
                    }
                    continue;
                }
                reply = { state: 'failed', reason: message };
            } finally {
                live.turnActive = false;
                live.remoteCommand = null;
            }
            this.applyReply(live, reply);
            return current();
        }
    }

    /** #987: resolves with the next Remote Control state the chat reports, or null after `ms` or when its agent ends. */
    private nextState(live: Live, ms: number): Promise<RemoteControlView | null> {
        return new Promise((resolve) => {
            const timer = setTimeout(() => finish(null), ms);
            const finish = (view: RemoteControlView | null): void => {
                clearTimeout(timer);
                live.remoteWaiters = live.remoteWaiters.filter((waiter) => waiter !== finish);
                resolve(view);
            };
            live.remoteWaiters.push(finish);
        });
    }

    /**
     * #431: keeps the chat's Remote Control state in step with the agent: its
     * commands (available or not), its answer to `/remote-control`, and the
     * notice Claude Code sends when Remote Control starts with the session.
     */
    track(live: Live, event: SessionEvent): void {
        const current = live.state.remoteControl;
        if (event.type === 'commands') {
            const available = offersRemoteControl(event.commands);
            if (current?.available !== available) {
                this.host.emit(live, { type: 'remote-control', remote: { available, active: available && (current?.active ?? false), url: available ? current?.url ?? null : null } });
            }
            return;
        }
        let reply: RemoteControlReply | null = null;
        if (event.type === 'notice') {
            reply = parseRemoteControlReply(event.text);
        } else if (event.type === 'turn-end') {
            const items = live.state.items;
            let userIndex = -1;
            for (let index = items.length - 1; index >= 0; index -= 1) {
                if (items[index]?.kind === 'user') {
                    userIndex = index;
                    break;
                }
            }
            const user = items[userIndex];
            if (!user || user.kind !== 'user' || user.remote || !isRemoteControlPrompt(user.text)) {
                return;
            }
            const answer = items.slice(userIndex + 1).map((item) => (item.kind === 'assistant' ? item.text : '')).join('\n');
            reply = parseRemoteControlReply(answer) ?? (event.stopReason === 'error' ? { state: 'failed', reason: 'Claude Code did not answer.' } : null);
        }
        if (!reply) {
            return;
        }
        this.applyReply(live, reply);
    }

    /** #431, #987: records how a Remote Control change went and tells whoever waits for it. */
    private applyReply(live: Live, reply: RemoteControlReply): void {
        const available = live.state.remoteControl?.available ?? true;
        const next: RemoteControlView = reply.state === 'on'
            ? { available, active: true, url: reply.url }
            : reply.state === 'off'
              ? { available, active: false, url: null }
              : { available, active: false, url: null, error: reply.reason, ...(needsClaudeAiSignIn(reply.reason) ? { signIn: true } : {}) };
        this.host.emit(live, { type: 'remote-control', remote: next });
        for (const waiter of [...live.remoteWaiters]) {
            waiter(next);
        }
    }

    /**
     * #456: whether this chat's agent starts with Remote Control: only Claude
     * Code chats, only with `always`. #986: nothing is asked when a chat
     * starts; `ask` waits until the person first opens a chat on claude.ai.
     */
    async startsWithAgent(preset: string | undefined): Promise<boolean> {
        const policy = this.options.claudeRemoteControl;
        if (!policy || preset !== 'claude') {
            return false;
        }
        return (await policy.mode()) === 'always';
    }

    /** #431: the agent ended, and its Remote Control with it. */
    end(live: Live): void {
        live.remoteAtStartup = false;
        for (const waiter of [...live.remoteWaiters]) {
            waiter(null);
        }
        const current = live.state.remoteControl;
        if (current?.active) {
            this.host.emit(live, { type: 'remote-control', remote: { available: current.available, active: false, url: null } });
        }
    }
}
