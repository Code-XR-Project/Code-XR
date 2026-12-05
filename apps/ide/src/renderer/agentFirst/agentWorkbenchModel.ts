/**
 * Pure helpers of the agent-first workbench (AF3, AF4): the layout modes and
 * the ids of chat tabs. No DOM.
 */

import { t } from '../../shared/i18n/i18n.ts';

export type LayoutMode = 'agent' | 'classic';

/** The remembered layout mode; a new install starts in the Agent layout. */
export function parseLayoutMode(value: string | null | undefined): LayoutMode {
    return value === 'classic' ? 'classic' : 'agent';
}

/** Chat tabs live in the editor group under ids with this scheme. */
export const CHAT_ID_PREFIX = 'chat:';

export function chatTabId(sessionId: string): string {
    return `${CHAT_ID_PREFIX}${sessionId}`;
}

/** The session behind a chat tab id, or null for any other tab. */
export function chatIdOf(tabId: string): string | null {
    if (!tabId.startsWith(CHAT_ID_PREFIX)) {
        return null;
    }
    const id = tabId.slice(CHAT_ID_PREFIX.length);
    return id.length > 0 ? id : null;
}

/** #532: where "the live analysis column is hidden" is remembered (the renderer's localStorage). */
export const DOCK_HIDDEN_KEY = 'codexr.layout.dockHidden';

/** #532: the remembered state of the live analysis column; shown unless it was hidden on purpose. */
export function parseDockHidden(value: string | null | undefined): boolean {
    return value === 'true';
}

/** #532: what `DOCK_HIDDEN_KEY` stores for a state. */
export function formatDockHidden(hidden: boolean): string {
    return hidden ? 'true' : 'false';
}

/** #532: the reopen tab's tooltip and accessible name, with the toggle's key when it has one. */
export function dockReopenTitle(key: string): string {
    return key ? t('dock.reopenTitleKey', { key }) : t('dock.reopenTitle');
}
