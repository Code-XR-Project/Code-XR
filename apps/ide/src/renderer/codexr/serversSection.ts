import type { CodeXrViewApi, ParticipantInfo, ServerAction, ServerInfo, ServersSnapshot } from '../../shared/codexr.ts';
import { closeIcon, el, icon } from '../dom.ts';
import { showContextMenu } from '../contextMenu.ts';
import { ipcErrorMessage } from '../sceneHeaderModel.ts';
import type { CodeXrSection } from './codexrView.ts';
import {
    actionDone, canRemove, connectedLabel, participantDetail, removeOutcome, removeQuestion, serverActions, serverDescription,
    shareBadge, sortParticipants, sortServers, stopAllOutcome, stopAllQuestion, userCountLabel,
} from './serversModel.ts';

/**
 * #397 (CI5): the Servers section of the Code-XR view: each running Code-XR
 * server, expandable to the people connected to it. It shows the snapshots
 * the main process pushes (no polling) and asks it to act; a guest is removed
 * and a server stopped only after a confirmation.
 */

const CHEVRON = 'M9 6l6 6-6 6';
const OPEN_ICON = 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6';
const COPY_ICON = 'M9 9h11v11H9z M5 15H4V4h11v1';
const MORE_ICON = 'M5 12h.01M12 12h.01M19 12h.01';
const STOP_ICON = 'M6 6h12v12H6z';
/** The "connected N min ago" labels move on without a new snapshot. */
const TICK_MS = 30_000;

export interface ServersSection {
    /** The servers last shown (the Scene section names its own). */
    readonly servers: readonly ServerInfo[];
    /** Whether Settings allows sharing beyond this computer (#400). */
    readonly sharingAllowed: boolean;
}

export function createServersSection(
    section: CodeXrSection,
    api: CodeXrViewApi,
    hooks: {
        onStatus(message: string): void;
        onError(message: string): void;
        confirm(message: string): boolean;
        rightInset(): number;
    },
): ServersSection {
    const stopAll = el('button', { className: 'icon-button', attrs: { type: 'button', title: 'Stop all servers', 'aria-label': 'Stop all servers', 'data-testid': 'servers-stop-all' } }, [icon(STOP_ICON)]);
    section.actions.append(stopAll);
    const list = el('ul', { className: 'codexr-list', attrs: { 'data-testid': 'servers-list' } });
    const empty = el('p', { className: 'muted small codexr-empty', attrs: { 'data-testid': 'servers-empty' }, text: 'No server is running. Analyse the project: each analysis is served by its own local server.' });
    section.body.replaceChildren(list, empty);

    let servers: ServerInfo[] = [];
    let sharingAllowed = true;
    /** Expanded rows, by server id; a new server with guests opens by itself once. */
    const expanded = new Set<string>();
    const seen = new Set<string>();

    function act(server: ServerInfo, action: ServerAction): void {
        api.serverAction(server.id, action).then(
            () => {
                const done = actionDone(action);
                if (done) { hooks.onStatus(done); }
            },
            (reason: unknown) => hooks.onError(ipcErrorMessage(reason)),
        );
    }

    function runItem(server: ServerInfo, action: ServerAction, question?: string): void {
        if (question !== undefined && !hooks.confirm(question)) {
            return;
        }
        act(server, action);
    }

    function remove(server: ServerInfo, participant: ParticipantInfo): void {
        if (!hooks.confirm(removeQuestion(participant))) {
            return;
        }
        api.removeParticipant(server.id, participant.peerId).then(
            (result) => hooks.onStatus(removeOutcome(participant, result)),
            (reason: unknown) => hooks.onError(ipcErrorMessage(reason)),
        );
    }

    function participantRow(server: ServerInfo, participant: ParticipantInfo, now: number): HTMLElement {
        const dot = el('span', { className: 'codexr-avatar', attrs: { 'aria-hidden': 'true' } });
        if (participant.color) {
            // A colour from the core's fixed avatar palette (#38bdf8...), never text from a page.
            dot.style.setProperty('--avatar', participant.color);
        }
        const row = el('li', { className: 'codexr-participant', attrs: { 'data-testid': 'server-participant', 'data-role': participant.role, 'data-peer': participant.peerId } }, [
            dot,
            el('div', { className: 'codexr-row-text', attrs: { title: `${participant.displayName}\n${participantDetail(participant)}\n${connectedLabel(participant.connectedAt, now)}` } }, [
                el('span', { className: 'codexr-row-name', text: participant.displayName }),
                el('span', { className: 'codexr-row-detail muted', text: participantDetail(participant) }),
                el('span', { className: 'codexr-row-detail muted', text: connectedLabel(participant.connectedAt, now), attrs: { 'data-testid': 'participant-since' } }),
            ]),
        ]);
        if (canRemove(participant)) {
            const label = `Remove ${participant.displayName} from the session`;
            const button = el('button', { className: 'icon-button', attrs: { type: 'button', title: label, 'aria-label': label, 'data-testid': 'participant-remove' } }, [closeIcon()]);
            button.addEventListener('click', () => remove(server, participant));
            row.append(button);
        }
        return row;
    }

    function serverRow(server: ServerInfo, now: number): HTMLElement {
        const open = expanded.has(server.id);
        const participants = sortParticipants(server.participants);
        const groupId = `server-participants-${server.id}`;
        const toggle = el('button', {
            className: 'codexr-row-toggle',
            attrs: { type: 'button', 'aria-expanded': String(open), 'aria-controls': groupId, 'data-testid': 'server-toggle', title: server.localUrl },
        }, [
            icon(CHEVRON, 'tree-chevron'),
            el('div', { className: 'codexr-row-text' }, [
                el('span', { className: 'codexr-row-name', text: server.name }),
                el('span', { className: 'codexr-row-detail muted', text: serverDescription(server) }),
            ]),
        ]);
        toggle.addEventListener('click', () => {
            if (expanded.has(server.id)) {
                expanded.delete(server.id);
            } else {
                expanded.add(server.id);
            }
            render();
        });
        const count = el('span', { className: 'codexr-count', text: userCountLabel(participants.length), attrs: { 'data-testid': 'server-user-count', title: `${userCountLabel(participants.length)} connected` } });
        const openButton = el('button', { className: 'icon-button', attrs: { type: 'button', title: 'Open in browser', 'aria-label': 'Open in browser', 'data-testid': 'server-open' } }, [icon(OPEN_ICON)]);
        openButton.addEventListener('click', () => act(server, 'open-browser'));
        const copyButton = el('button', { className: 'icon-button', attrs: { type: 'button', title: 'Copy local address', 'aria-label': 'Copy local address', 'data-testid': 'server-copy-local' } }, [icon(COPY_ICON)]);
        copyButton.addEventListener('click', () => act(server, 'copy-local'));
        const more = el('button', { className: 'icon-button', attrs: { type: 'button', title: 'More actions', 'aria-label': `More actions for ${server.name}`, 'aria-haspopup': 'menu', 'data-testid': 'server-more' } }, [icon(MORE_ICON)]);
        more.addEventListener('click', () => {
            const rect = more.getBoundingClientRect();
            const items = serverActions(server, sharingAllowed);
            const stop = items.findIndex((item) => item.action === 'stop');
            showContextMenu([
                ...items.slice(0, stop).map((item) => ({ label: item.label, run: () => runItem(server, item.action, item.confirm), testId: `server-action-${item.action}` })),
                { separator: true },
                ...items.slice(stop).map((item) => ({ label: item.label, run: () => runItem(server, item.action, item.confirm), testId: `server-action-${item.action}` })),
            ], rect.left, rect.bottom, { rightInset: hooks.rightInset, label: `Actions for ${server.name}` });
        });

        // The row's buttons show on hover or keyboard focus, as in VS Code's trees, so the name keeps the width.
        const head = el('div', { className: 'codexr-row' }, [toggle, count, el('div', { className: 'codexr-row-actions' }, [openButton, copyButton, more])]);
        const lines: HTMLElement[] = [
            el('div', { className: 'codexr-address' }, [
                el('span', { className: 'codexr-address-label muted', text: 'Local' }),
                el('span', { className: 'codexr-address-value', text: server.localUrl, attrs: { title: server.localUrl, 'data-testid': 'server-local-url' } }),
            ]),
        ];
        lines.push(el('div', { className: 'codexr-address' }, [
            el('span', { className: 'codexr-address-label muted', text: 'Network' }),
            server.lanUrl
                ? el('span', { className: 'codexr-address-value', text: server.lanUrl, attrs: { title: server.lanUrl } })
                : el('span', { className: 'codexr-address-value muted', text: 'This computer only', attrs: { title: 'The IDE serves its scenes on loopback; share a server to reach it from another device.' } }),
        ]));
        const badge = shareBadge(server);
        if (badge !== '') {
            lines.push(el('div', { className: 'codexr-address' }, [
                el('span', { className: 'codexr-chip', text: badge, attrs: { 'data-state': server.share.status, 'data-testid': 'server-shared' } }),
                el('span', { className: 'codexr-address-value', text: server.share.publicUrl ?? server.share.error ?? '', attrs: { title: server.share.publicUrl ?? server.share.error ?? '' } }),
            ]));
        }
        const item = el('li', { className: 'codexr-server', attrs: { 'data-testid': 'server-row', 'data-server': server.id } }, [head, el('div', { className: 'codexr-server-lines' }, lines)]);
        const group = el('ul', { className: 'codexr-participants', attrs: { id: groupId, 'aria-label': `People connected to ${server.name}` } });
        group.hidden = !open;
        if (open) {
            group.append(...(participants.length > 0
                ? participants.map((participant) => participantRow(server, participant, now))
                : [el('li', { className: 'muted small codexr-participant-empty', text: 'Nobody is connected. Open the scene, or share it to invite someone.' })]));
        }
        item.append(group);
        return item;
    }

    function render(): void {
        const now = Date.now();
        list.replaceChildren(...servers.map((server) => serverRow(server, now)));
        list.hidden = servers.length === 0;
        empty.hidden = servers.length > 0;
        stopAll.hidden = servers.length === 0;
        section.setBadge(servers.length > 0 ? String(servers.length) : '');
    }

    function show(snapshot: ServersSnapshot): void {
        servers = sortServers(snapshot.servers);
        sharingAllowed = snapshot.sharingAllowed;
        const ids = new Set(servers.map((server) => server.id));
        for (const id of [...expanded]) {
            if (!ids.has(id)) { expanded.delete(id); }
        }
        for (const server of servers) {
            // A server opens by itself the first time someone besides the host is in it.
            if (!seen.has(server.id) && server.participants.some((participant) => participant.role === 'guest')) {
                seen.add(server.id);
                expanded.add(server.id);
            }
        }
        render();
    }

    stopAll.addEventListener('click', () => {
        if (servers.length === 0 || !hooks.confirm(stopAllQuestion(servers))) {
            return;
        }
        api.stopAllServers().then((result) => hooks.onStatus(stopAllOutcome(result)), (reason: unknown) => hooks.onError(ipcErrorMessage(reason)));
    });

    api.onDidChangeServers(show);
    api.servers().then(show, (reason: unknown) => hooks.onError(`Could not list the servers: ${ipcErrorMessage(reason)}`));
    setInterval(() => {
        if (servers.length > 0 && !document.hidden) {
            render();
        }
    }, TICK_MS);
    render();

    return {
        get servers() {
            return servers;
        },
        get sharingAllowed() {
            return sharingAllowed;
        },
    };
}
