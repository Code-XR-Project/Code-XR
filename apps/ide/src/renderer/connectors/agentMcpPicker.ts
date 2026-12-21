import { catalogEntry } from '@codexr/mcp-config/catalog.js';
import type { AgentMcpServerView, AgentMcpView, AgentsApi } from '../../shared/agents.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el } from '../dom.ts';
import { monogramOf } from '../agents/mcpPanelModel.ts';
import { badge, errorText, status, switchInput, tile } from '../agents/mcpUi.ts';
import { switchUsable, unsupportedText } from './agentMcpPickerModel.ts';
// The extension's own logo, for the Code-XR row (a "CX" monogram would read as Codex).
import codeXrLogoUrl from '../../../../vscode-extension/resources/icon.svg?url';
import '../agents/mcp.css';
import './agentMcpPicker.css';

/**
 * #824: "MCP servers for this agent", for a coding agent's card on the
 * Connectors page (mounted by the page, which passes the agent's ACP ref).
 *
 * - Code-XR first, always on: every chat already gets the project's analysis.
 * - One switch per server of the MCP panel, off by default. A remote server
 *   the agent cannot take says why (it advertised no `mcpCapabilities.http`,
 *   or it has not started yet so nobody knows).
 * - Tools turned off in the panel are not filtered through ACP: the row says
 *   so next to its switch.
 * - The page never sees a secret: the main process resolves env values and
 *   tokens when a chat starts.
 *
 * A toggle updates its own row in place, so keyboard focus stays on the
 * switch; `refresh()` redraws and puts focus back on the same server's switch.
 */

export interface AgentMcpPicker {
    readonly element: HTMLElement;
    refresh(): Promise<void>;
}

type PickerApi = Pick<AgentsApi, 'agentMcpServers' | 'setAgentMcpServer'>;

let pickers = 0;

export function createAgentMcpPicker(api: PickerApi, agentRef: string): AgentMcpPicker {
    const id = `agent-mcp-${++pickers}`;
    const list = el('ul', { className: 'agent-mcp-list', attrs: { 'data-testid': 'agent-mcp-list' } });
    const live = el('p', { className: 'sr-only', attrs: { role: 'status' } });
    const error = el('p', { className: 'mcp-form-error', attrs: { hidden: '', role: 'alert' } });
    // One footnote, and only once there is a server of the person's to run (Code-XR is the IDE's own).
    const permissions = el('p', { className: 'mcp-muted mcp-small agent-mcp-foot', text: t('mcp.agent.permissions'), attrs: { hidden: '' } });
    const element = el('section', { className: 'agent-mcp-picker', attrs: { 'aria-labelledby': `${id}-title`, 'data-testid': 'agent-mcp-picker', 'data-agent-ref': agentRef } }, [
        el('h4', { className: 'agent-mcp-title', text: t('mcp.agent.title'), attrs: { id: `${id}-title` } }),
        el('p', { className: 'mcp-muted mcp-small', text: t('mcp.agent.hint') }),
        list,
        error,
        permissions,
        live,
    ]);

    const codexrRow = (): HTMLElement => {
        const logo = el('span', { className: 'mcp-tile-logo' });
        logo.style.setProperty('--logo-url', `url("${codeXrLogoUrl}")`);
        // Not a switch: nothing can turn it off, so it says so instead of drawing a dead control.
        return el('li', { className: 'agent-mcp-row', attrs: { 'data-server': 'code-xr', 'data-always': 'true' } }, [
            el('span', { className: 'mcp-tile', attrs: { 'aria-hidden': 'true' } }, [logo]),
            el('div', { className: 'agent-mcp-text' }, [
                el('span', { className: 'mcp-card-name', text: t('mcp.agent.codexr') }),
                el('span', { className: 'mcp-muted mcp-small', text: t('mcp.agent.codexrText') }),
            ]),
            el('span', { className: 'agent-mcp-always', attrs: { 'data-testid': 'agent-mcp-always' } }, [badge(t('mcp.agent.alwaysOn'), 'ok')]),
        ]);
    };

    const row = (server: AgentMcpServerView): HTMLElement => {
        const toggle = switchInput(t('mcp.agent.switch', { name: server.name }), server.chosen);
        toggle.dataset['serverId'] = server.id;
        toggle.disabled = !switchUsable(server);
        const reason = unsupportedText(server.unsupported);
        const notes: HTMLElement[] = [];
        if (reason) {
            notes.push(el('div', { className: 'mcp-small', attrs: { 'data-testid': 'agent-mcp-unsupported' } }, [status('idle', reason)]));
        }
        if (server.disabledTools > 0) {
            notes.push(el('p', { className: 'mcp-muted mcp-small', attrs: { 'data-testid': 'agent-mcp-tools-note' }, text: server.disabledTools === 1 ? t('mcp.agent.disabledToolsOne') : t('mcp.agent.disabledTools', { count: server.disabledTools }) }));
        }
        const item = el('li', { className: 'agent-mcp-row', attrs: { 'data-server': server.id, 'data-chosen': String(server.chosen), ...(server.unsupported ? { 'data-unsupported': server.unsupported } : {}) } }, [
            tile(monogramOf(server.name, server.catalogId ? catalogEntry(server.catalogId)?.monogram : undefined)),
            el('div', { className: 'agent-mcp-text' }, [
                el('div', { className: 'mcp-card-title' }, [
                    el('span', { className: 'mcp-card-name', text: server.name }),
                    badge(server.transport === 'stdio' ? t('mcp.transport.stdio') : t('mcp.transport.http')),
                ]),
                el('code', { className: 'mcp-target', text: server.target, attrs: { title: server.target } }),
                ...notes,
            ]),
            toggle,
        ]);
        toggle.addEventListener('change', () => {
            const wanted = toggle.checked;
            toggle.setAttribute('aria-busy', 'true');
            error.hidden = true;
            api.setAgentMcpServer(agentRef, server.id, wanted).then((view) => {
                const next = view.servers.find((candidate) => candidate.id === server.id);
                toggle.checked = next?.chosen ?? false;
                item.dataset['chosen'] = String(toggle.checked);
                live.textContent = t(toggle.checked ? 'mcp.agent.on' : 'mcp.agent.off', { name: server.name });
            }, (failure: unknown) => {
                toggle.checked = !wanted;
                error.hidden = false;
                error.textContent = errorText(failure);
            }).finally(() => toggle.removeAttribute('aria-busy'));
        });
        return item;
    };

    const render = (view: AgentMcpView): void => {
        const active = element.ownerDocument.activeElement;
        const focused = active instanceof HTMLElement && list.contains(active) ? active.dataset['serverId'] : undefined;
        list.removeAttribute('aria-busy');
        list.replaceChildren(codexrRow(), ...view.servers.map(row));
        permissions.hidden = view.servers.length === 0;
        if (view.servers.length === 0) {
            list.append(el('li', { className: 'agent-mcp-empty mcp-muted mcp-small', text: t('mcp.agent.empty') }));
        }
        if (focused) {
            [...list.querySelectorAll<HTMLInputElement>('input[data-server-id]')].find((input) => input.dataset['serverId'] === focused && !input.disabled)?.focus();
        }
    };

    const refresh = async (): Promise<void> => {
        try {
            render(await api.agentMcpServers(agentRef));
            error.hidden = true;
        } catch (failure) {
            error.hidden = false;
            error.textContent = errorText(failure);
        }
    };

    // Until the first answer: Code-XR (known without asking) and one loading row, not an empty box.
    list.setAttribute('aria-busy', 'true');
    list.replaceChildren(codexrRow(), el('li', { className: 'agent-mcp-empty agent-mcp-loading mcp-muted mcp-small', attrs: { 'data-testid': 'agent-mcp-loading' } }, [
        el('span', { className: 'ui-spinner', attrs: { 'aria-hidden': 'true' } }),
        el('span', { text: t('mcp.agent.loading') }),
    ]));
    void refresh();
    return { element, refresh };
}
