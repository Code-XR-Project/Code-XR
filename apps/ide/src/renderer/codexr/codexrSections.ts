/**
 * #396 (CI4): the sections of the Code-XR view and which of them the person
 * folded. Pure, so the stored state is unit-tested; codexrView.ts draws them.
 */

export const CODEXR_SECTIONS = [
    { id: 'analyse', title: 'Analyse' },
    { id: 'scene', title: 'Scene' },
    { id: 'servers', title: 'Servers' },
    { id: 'analyses', title: 'Active analyses' },
    { id: 'settings', title: 'Settings' },
    { id: 'python', title: 'Python environment' },
] as const;

export type CodeXrSectionId = (typeof CODEXR_SECTIONS)[number]['id'];

/** Where the folded sections are remembered (the renderer's localStorage). */
export const COLLAPSED_KEY = 'codexr.view.collapsed';

/** Folded until the person opens them: the sections a first look does not need. */
const DEFAULT_COLLAPSED: readonly CodeXrSectionId[] = ['settings'];

const IDS: ReadonlySet<string> = new Set(CODEXR_SECTIONS.map((section) => section.id));

/** The folded sections stored under `COLLAPSED_KEY`; anything unreadable gives the defaults. */
export function parseCollapsed(stored: string | null): Set<CodeXrSectionId> {
    if (stored === null) {
        return new Set(DEFAULT_COLLAPSED);
    }
    try {
        const value: unknown = JSON.parse(stored);
        if (Array.isArray(value)) {
            return new Set(value.filter((id): id is CodeXrSectionId => typeof id === 'string' && IDS.has(id)));
        }
    } catch {
        // A hand-edited or truncated value falls back to the defaults.
    }
    return new Set(DEFAULT_COLLAPSED);
}

/** The value stored for `collapsed`, in the sections' own order so it does not churn. */
export function serializeCollapsed(collapsed: ReadonlySet<CodeXrSectionId>): string {
    return JSON.stringify(CODEXR_SECTIONS.map((section) => section.id).filter((id) => collapsed.has(id)));
}
