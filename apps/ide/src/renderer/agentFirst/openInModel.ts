/**
 * "Open in" on a chat (Adrián, 12-dic): the official apps of the chat's
 * agent, as the chat header's menu lists them. The apps, their links and the
 * reasons some cannot open a chat come from `openTargets` in the shared core
 * (main sends them with the agent); this module only words them. No DOM.
 */

import type { OpenInTargetView } from '../../shared/agentSession.ts';
import type { MessageKey } from '../../shared/i18n/i18n.ts';

const KEYS: Readonly<Record<string, { readonly label: MessageKey; readonly why: MessageKey }>> = {
    'claude-cli': { label: 'chat.openIn.app.claudeCli', why: 'chat.openIn.why.claudeCli' },
    'claude-vscode': { label: 'chat.openIn.app.claudeVscode', why: 'chat.openIn.why.claudeVscode' },
    'claude-web': { label: 'chat.openIn.app.claudeWeb', why: 'chat.openIn.why.claudeWeb' },
    'claude-desktop': { label: 'chat.openIn.app.claudeDesktop', why: 'chat.openIn.why.claudeDesktop' },
    'codex-cli': { label: 'chat.openIn.app.codexCli', why: 'chat.openIn.why.codexCli' },
    'codex-app': { label: 'chat.openIn.app.codexApp', why: 'chat.openIn.why.codexApp' },
    'codex-vscode': { label: 'chat.openIn.app.codexVscode', why: 'chat.openIn.why.codexVscode' },
    'gemini-cli': { label: 'chat.openIn.app.geminiCli', why: 'chat.openIn.why.geminiCli' },
    antigravity: { label: 'chat.openIn.app.antigravity', why: 'chat.openIn.why.antigravity' },
};

export type OpenInAction = 'terminal' | 'link' | 'share' | 'explain';

export interface OpenInEntry {
    readonly id: string;
    readonly action: OpenInAction;
    /** The app's name, translated when the IDE knows the target. */
    readonly label: string;
    /** What it does, or why it cannot (said in the status bar when chosen). */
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
    /** Claude Code's Remote Control works for this chat (adapter 0.110+ and a claude.ai sign-in). */
    readonly canShare: boolean;
}

/** The menu entries, in the core's order; an app that cannot open the chat stays listed and explains why. */
export function openInEntries(targets: readonly OpenInTargetView[], context: OpenInContext, translate: (key: MessageKey) => string): OpenInEntry[] {
    return targets.map((target) => {
        const keys = KEYS[target.id];
        const label = keys ? translate(keys.label) : target.label;
        const why = keys ? translate(keys.why) : target.why;
        const ready = context.hasSession && !context.busy;
        switch (target.kind) {
            case 'terminal':
                return { id: target.id, action: 'terminal', label, why, enabled: ready && context.canRunTerminal };
            case 'link':
                return { id: target.id, action: 'link', label, why, enabled: ready };
            case 'share':
                return context.canShare
                    ? { id: target.id, action: 'share', label, why, enabled: context.hasSession }
                    : { id: target.id, action: 'explain', label, why: translate('chat.openIn.why.claudeWebUnavailable'), enabled: true };
            default:
                return { id: target.id, action: 'explain', label, why, enabled: true };
        }
    });
}
