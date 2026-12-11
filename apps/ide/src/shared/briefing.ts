/**
 * #646: the Project Briefing as it crosses the IPC boundary. The core runs in
 * the main process only (#15): main reads the window's analysis, builds the
 * shared briefing (`@codexr/core/briefing/projectBriefing`) and its page
 * (`@codexr/core/briefing/briefingPage`) in the workbench's colours, and keeps
 * it per window, so each action the page posts is checked there
 * (`isBriefingAction`) against the briefing that window shows. The renderer
 * only frames the page and runs the commands main answers with.
 */

import type { RevealSceneMode } from './riskLens.ts';

/** The tab's id (a scheme id, so it never collides with a workspace file). */
export const BRIEFING_TAB_ID = 'briefing:project';

/** The workbench's colours for the page: `--vscode-*` variables, and whether the theme is dark. */
export interface BriefingTheme {
    readonly vars: Readonly<Record<string, string>>;
    readonly dark: boolean;
}

export type ProjectBriefingResult =
    | {
        readonly ok: true;
        /** The shared page, for a frame sandboxed to scripts only. */
        readonly html: string;
        /** How many items it ranks. */
        readonly items: number;
        /** The tab's title in the briefing's language (`briefingStrings(locale).panel.tabTitle`). */
        readonly title: string;
        /** The briefing's language: the IDE's display language ('es' for Spanish, else 'en'). */
        readonly locale: 'en' | 'es';
    }
    | { readonly ok: false; readonly reason: 'no-analysis' | 'unreadable'; readonly message?: string };

/** What the IDE does for one action of the page. */
export type BriefingCommand =
    | { readonly kind: 'open'; readonly path: string }
    /** #646: `mode` is the analysis the item belongs to (its `xrMode`), opened before the file is shown. */
    | { readonly kind: 'xr'; readonly path: string; readonly mode: RevealSceneMode | null }
    /** #646: "Tour in XR": the Briefing tour in the window's scene, asked through the first item with a file. */
    | { readonly kind: 'tour'; readonly path: string }
    | { readonly kind: 'agent'; readonly text: string }
    /** `text` is the English briefing (what agents get); `message` the status line in the page's language. */
    | { readonly kind: 'copy'; readonly text: string; readonly message: string }
    | { readonly kind: 'refresh' };

/** Validates a theme that came over IPC (anything else is dropped). */
export function toBriefingTheme(value: unknown): BriefingTheme {
    const record = value && typeof value === 'object' ? value as { vars?: unknown; dark?: unknown } : {};
    const vars: Record<string, string> = {};
    if (record.vars && typeof record.vars === 'object') {
        for (const [name, entry] of Object.entries(record.vars as Record<string, unknown>)) {
            if (/^--vscode-[A-Za-z0-9-]+$/.test(name) && typeof entry === 'string' && entry.length < 200) {
                vars[name] = entry;
            }
        }
    }
    return { vars, dark: record.dark === true };
}

/** An item's file as a workspace path, or null when the item has none or its folder is outside the open one. */
export function briefingWorkspacePath(folder: string | null, itemPath: string | undefined): string | null {
    if (folder === null || !itemPath) {
        return null;
    }
    const relative = itemPath.replace(/\\/g, '/').replace(/^\.?\/+/, '');
    if (!relative || relative.split('/').includes('..')) {
        return null;
    }
    return folder ? `${folder.replace(/\/+$/, '')}/${relative}` : relative;
}
