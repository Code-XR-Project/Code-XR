import type { AgentMcpServerView } from '../../shared/agents.ts';
import { t } from '../../shared/i18n/i18n.ts';

/** #824: the picker's decisions, apart from the DOM so the unit tests read them. */

export function unsupportedText(reason: AgentMcpServerView['unsupported']): string | null {
    if (reason === 'http-unsupported') {
        return t('mcp.agent.httpUnsupported');
    }
    if (reason === 'http-unknown') {
        return t('mcp.agent.httpUnknown');
    }
    return null;
}

/** A switch is usable unless the agent cannot take the server; a server already on can always be turned off. */
export function switchUsable(server: AgentMcpServerView): boolean {
    return server.chosen || server.unsupported !== 'http-unsupported';
}
