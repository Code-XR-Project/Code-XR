/**
 * #711: the Settings editor's categories: the order of its navigation and an
 * icon for each. A category is named by its English id (the `category` of
 * shared/settings.ts); the label shown is the localized one. A category this
 * list does not know (a setting added later) sorts after the known ones, in
 * the order the schema first mentions it, with a neutral icon. Pure.
 */

/** The navigation order, top to bottom. */
export const CATEGORY_ORDER: readonly string[] = [
    'Appearance', 'Workbench', 'Editor', 'Chat', 'Agents', 'AI Data', 'XR Scene', 'Agent Flow', 'Voice', 'Team', 'Notifications',
    'Files', 'Analysis', 'Problems', 'Git', 'Terminal', 'Run', 'Outline', 'Breadcrumbs', 'Extensions', 'Application',
];

/** Line icons (24x24 view box, stroked), one per known category. */
const CATEGORY_ICONS: Readonly<Record<string, string>> = {
    Appearance: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 3v18M12 8h6M12 12h8M12 16h6',
    Workbench: 'M3 5h18v14H3zM9 5v14',
    Editor: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14',
    Chat: 'M4 5h16v11H9l-5 4zM8 9h8M8 12h5',
    Agents: 'M6 8h12v11H6zM12 4v4M9.5 13v1M14.5 13v1M3 12v3M21 12v3',
    // #1215: a document handed to the AI (a page with a folded corner and an arrow out of it).
    'AI Data': 'M5 3h9l4 4v6M14 3v4h4M5 3v18h8M8 11h6M8 15h4M16 18h6M19 15l3 3-3 3',
    'XR Scene': 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5',
    // #1154: a step's path from file to file.
    'Agent Flow': 'M6 21a2.5 2.5 0 1 0 0-5a2.5 2.5 0 1 0 0 5zM18 8a2.5 2.5 0 1 0 0-5a2.5 2.5 0 1 0 0 5zM8.5 18.5H15a3.5 3.5 0 0 0 0-7H9a3 3 0 0 1 0-6h6.5',
    Voice: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
    // #1013: the team ghosts (a ghost: rounded head, wavy hem, two eyes).
    Team: 'M6 20V10a6 6 0 0 1 12 0v10l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5zM10 10v1M14 10v1',
    Notifications: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
    Files: 'M6 3h8l4 4v14H6zM14 3v4h4',
    Analysis: 'M4 20h16M6 20v-6h3v6M11 20V5h3v15M16 20v-9h3v9',
    Problems: 'M12 4l9 16H3zM12 10v4M12 17v.5',
    Git: 'M6 3v12M6 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6zM18 9a3 3 0 1 0 0-6a3 3 0 1 0 0 6zM18 9c0 6-12 3-12 6',
    Terminal: 'M4 5h16v14H4zM7 9l3 3-3 3M12 15h5',
    Run: 'M7 4l12 8-12 8z',
    Outline: 'M4 6h2M9 6h11M4 12h2M9 12h11M4 18h2M9 18h11',
    Breadcrumbs: 'M3 12h4M9 8l4 4-4 4M15 12h6',
    Extensions: 'M4 4h7v7H4zM4 13h7v7H4zM13 13h7v7h-7zM16.5 3l4.5 4.5L16.5 12 12 7.5z',
    Application: 'M4 4h16v16H4zM4 9h16M7 6.5h.5M10 6.5h.5',
};

const DEFAULT_ICON = 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z';

export function categoryIcon(category: string): string {
    return CATEGORY_ICONS[category] ?? DEFAULT_ICON;
}

/**
 * Sorts category ids into the navigation order: the known ones by
 * `CATEGORY_ORDER`, any other after them in the order given.
 */
export function orderCategories(categories: readonly string[]): string[] {
    const unique = [...new Set(categories)];
    const rank = (category: string): number => {
        const index = CATEGORY_ORDER.indexOf(category);
        return index < 0 ? CATEGORY_ORDER.length + unique.indexOf(category) : index;
    };
    return unique.sort((a, b) => rank(a) - rank(b));
}

/** A category id as a fragment of a DOM id (`XR Scene` → `xr-scene`). */
export function categorySlug(category: string): string {
    return category.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'other';
}
