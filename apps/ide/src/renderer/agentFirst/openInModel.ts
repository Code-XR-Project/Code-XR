/**
 * "Open in" on a chat (Adrián, 12-dic): the official apps of the chat's
 * agent that can open it here, as the chat header's menu lists them. The
 * apps come from `openTargets` / `usableOpenTargets` in the shared core
 * (main sends them with the agent, #984); this module only words them and
 * adds the chat's own claude.ai state. No DOM.
 */

import type { OpenInTargetView } from '../../shared/agentSession.ts';
import type { MessageKey } from '../../shared/i18n/i18n.ts';

const KEYS: Readonly<Record<string, { readonly label: MessageKey; readonly why: MessageKey }>> = {
    'claude-cli': { label: 'chat.openIn.app.claudeCli', why: 'chat.openIn.why.claudeCli' },
    'claude-vscode': { label: 'chat.openIn.app.claudeVscode', why: 'chat.openIn.why.claudeVscode' },
    'claude-web': { label: 'chat.openIn.app.claudeWeb', why: 'chat.openIn.why.claudeWeb' },
    'codex-cli': { label: 'chat.openIn.app.codexCli', why: 'chat.openIn.why.codexCli' },
    'codex-app': { label: 'chat.openIn.app.codexApp', why: 'chat.openIn.why.codexApp' },
    'gemini-cli': { label: 'chat.openIn.app.geminiCli', why: 'chat.openIn.why.geminiCli' },
};

export type OpenInAction = 'terminal' | 'link' | 'share' | 'open-shared' | 'sign-in';

export interface OpenInEntry {
    readonly id: string;
    readonly action: OpenInAction;
    /** The app's name, translated when the IDE knows the target. */
    readonly label: string;
    /** What it does (the entry's tooltip), or, for `sign-in`, what to do. */
    readonly why: string;
    /** False when it cannot run now (no session id yet, the agent is answering, no terminal). */
    readonly enabled: boolean;
}

export interface OpenInContext {
    /** The chat reached its agent (it has the agent's session id). */
    readonly hasSession: boolean;
    /** A turn is running: nothing may take the session from the agent. */
    readonly busy: boolean;
    /** The window can run a terminal in its panel. */
    readonly canRunTerminal: boolean;
    /** The window can open web links (claude.ai). */
    readonly canOpenLinks: boolean;
    /**
     * Claude Code's Remote Control for this chat: `ready`, `shared` (on now),
     * `sign-in` (it failed for want of a claude.ai account) or `none` (the
     * agent does not offer it: the entry is left out).
     */
    readonly claudeAi: 'ready' | 'shared' | 'sign-in' | 'none';
}

/**
 * #984: the menu entries, in the core's order. Main already left out what
 * cannot work on this computer; this leaves out claude.ai when the chat's
 * agent does not offer Remote Control, and turns it into one disabled line
 * when it needs a claude.ai sign-in.
 */
export function openInEntries(targets: readonly OpenInTargetView[], context: OpenInContext, translate: (key: MessageKey) => string): OpenInEntry[] {
    const entries: OpenInEntry[] = [];
    const ready = context.hasSession && !context.busy;
    for (const target of targets) {
        const keys = KEYS[target.id];
        const label = keys ? translate(keys.label) : target.label;
        const why = keys ? translate(keys.why) : target.why;
        switch (target.kind) {
            case 'terminal':
                entries.push({ id: target.id, action: 'terminal', label, why, enabled: ready && context.canRunTerminal });
                break;
            case 'link':
                entries.push({ id: target.id, action: 'link', label, why, enabled: ready });
                break;
            case 'share':
            case 'unavailable':
                if (target.id !== 'claude-web' || context.claudeAi === 'none' || !context.canOpenLinks) {
                    break;
                }
                if (target.kind === 'unavailable' || context.claudeAi === 'sign-in') {
                    entries.push({ id: target.id, action: 'sign-in', label: translate('chat.openIn.claudeWebSignIn'), why: translate('chat.openIn.why.claudeWebSignIn'), enabled: false });
                } else if (context.claudeAi === 'shared') {
                    entries.push({ id: target.id, action: 'open-shared', label: translate('chat.openIn.claudeWebShared'), why, enabled: true });
                } else {
                    entries.push({ id: target.id, action: 'share', label, why, enabled: context.hasSession && !context.busy });
                }
                break;
            default:
                break;
        }
    }
    return entries;
}
