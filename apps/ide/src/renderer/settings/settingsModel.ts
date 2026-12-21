import { isFeaturePaused } from '../../shared/pausedFeatures.ts';
import { COLOR_THEMES, SETTINGS, type ColorTheme, type SettingDefinition, type SettingScope, type SettingsSnapshot, type SettingValue } from '../../shared/settings.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { localizedSetting } from '../../shared/i18n/settingsText.ts';
import { orderCategories } from './settingsCategories.ts';
import { withHints } from './settingsHints.ts';
import { preferredAgentRef } from '../../shared/workbenchPreferences.ts';

/**
 * The Settings editor (#18, #711) as data: which settings a search shows,
 * grouped by category and ranked, what each row says about where its value
 * comes from, the counts of the navigation, the marks of a match and the
 * control each setting gets. Pure, unit-tested in Node.
 */

export interface SettingRow {
    /** The setting in the display language, with the editor's hints (settingsHints.ts). */
    readonly setting: SettingDefinition;
    /** The value the control shows: this scope's own, else the one in force below it. */
    readonly value: SettingValue;
    /** This scope sets the value itself (the row can be reset). */
    readonly modified: boolean;
    /** Shown under the title: a folder value hiding the user's, or a user value the folder inherits. */
    readonly note: string | null;
    /** The scope cannot set it (a user-only setting on the Folder tab): the control is disabled. */
    readonly readOnly: boolean;
}

export interface SettingGroup {
    /** #711: the category's English id (shared/settings.ts), what the navigation keys on. */
    readonly id: string;
    /** The category in the display language. */
    readonly category: string;
    readonly rows: readonly SettingRow[];
}

const words = (text: string): string => text.toLowerCase();

/**
 * #711: what the search box asks for. `@modified` (VS Code's filter) is the
 * Modified chip typed; the other words must each match.
 */
export interface SettingsQuery {
    readonly terms: readonly string[];
    readonly modifiedOnly: boolean;
}

export function parseSettingsQuery(text: string, modifiedOnly = false): SettingsQuery {
    const tokens = words(text).split(/\s+/).filter(Boolean);
    const modified = tokens.includes('@modified');
    return { terms: tokens.filter((token) => token !== '@modified'), modifiedOnly: modifiedOnly || modified };
}

/** How strongly each field counts when a word is found in it. */
const FIELD_WEIGHTS = { title: 8, key: 5, keywords: 4, category: 3, options: 2, description: 1 } as const;
type Field = keyof typeof FIELD_WEIGHTS;

function fields(setting: SettingDefinition): Record<Field, string> {
    const options = setting.type === 'enum' ? [...setting.options, ...(setting.optionLabels ?? [])].join(' ') : '';
    return {
        title: words(setting.title),
        key: words(setting.key),
        keywords: words((setting.keywords ?? []).join(' ')),
        category: words(setting.category),
        options: words(options),
        description: words(setting.description),
    };
}

/**
 * #711: how well a setting matches the search words, 0 when one of them is
 * nowhere. Each word counts once, by the strongest field it is found in (the
 * title over the key over the keywords...), in the display language or in
 * English (`english`, the schema's own text), so a Spanish window still finds
 * "font". A word at the start of the title counts a little more.
 */
export function searchScore(setting: SettingDefinition, terms: readonly string[], english: SettingDefinition = setting): number {
    if (terms.length === 0) {
        return 1;
    }
    const sets = english === setting ? [fields(setting)] : [fields(setting), fields(english)];
    let score = 0;
    for (const term of terms) {
        let best = 0;
        for (const set of sets) {
            for (const field of Object.keys(FIELD_WEIGHTS) as Field[]) {
                const at = set[field].indexOf(term);
                if (at >= 0) {
                    const weight = FIELD_WEIGHTS[field] + (field === 'title' && at === 0 ? 2 : 0);
                    best = Math.max(best, weight);
                }
            }
        }
        if (best === 0) {
            return 0;
        }
        score += best;
    }
    return score;
}

/** Every word of the filter must appear in the key, title, description, category, keywords or option labels. */
export function matchesFilter(setting: SettingDefinition, filter: string): boolean {
    return searchScore(setting, parseSettingsQuery(filter).terms) > 0;
}

function settingRow(snapshot: SettingsSnapshot, scope: SettingScope, setting: SettingDefinition): SettingRow {
    const readOnly = scope === 'folder' && setting.userOnly === true;
    const own = scope === 'user' ? snapshot.user[setting.key] : readOnly ? undefined : snapshot.folder?.[setting.key];
    const user = snapshot.user[setting.key];
    const folder = snapshot.folder?.[setting.key];
    const inherited = scope === 'folder' ? user ?? setting.default : setting.default;
    let note: string | null = null;
    if (setting.userOnly && scope === 'folder') {
        note = t('settings.note.userOnly');
    } else if (scope === 'user' && folder !== undefined && !setting.userOnly) {
        note = t('settings.note.folderWins');
    } else if (scope === 'folder' && own === undefined && user !== undefined) {
        note = t('settings.note.userApplies');
    }
    return { setting, value: own ?? inherited, modified: own !== undefined, note, readOnly };
}

/** #1113: the settings the editor shows: the Team ones belong to the Code Forecast, paused to focus on Agent Flow. */
function shownSettings(): readonly SettingDefinition[] {
    return isFeaturePaused('forecast') ? SETTINGS.filter((definition) => definition.category !== 'Team') : SETTINGS;
}

/**
 * The rows a filter shows, grouped by category in the navigation's order
 * (settingsCategories.ts). While searching, a group's rows come best match
 * first; `modifiedOnly` keeps only what this scope sets itself.
 */
export function settingRows(snapshot: SettingsSnapshot, scope: SettingScope, filter: string, options: { readonly modifiedOnly?: boolean } = {}): SettingGroup[] {
    const query = parseSettingsQuery(filter, options.modifiedOnly);
    const groups = new Map<string, { category: string; rows: { row: SettingRow; score: number }[] }>();
    for (const definition of shownSettings()) {
        const english = withHints(definition);
        // CI13 (#405): titles, descriptions and categories in the display language; the search also matches the English.
        const setting = localizedSetting(english);
        const score = searchScore(setting, query.terms, english);
        if (score === 0) {
            continue;
        }
        const row = settingRow(snapshot, scope, setting);
        if (query.modifiedOnly && !row.modified) {
            continue;
        }
        const group = groups.get(definition.category) ?? { category: setting.category, rows: [] };
        group.rows.push({ row, score });
        groups.set(definition.category, group);
    }
    const searching = query.terms.length > 0;
    return orderCategories([...groups.keys()]).map((id) => {
        const group = groups.get(id)!;
        const rows = searching ? [...group.rows].sort((a, b) => b.score - a.score) : group.rows;
        return { id, category: group.category, rows: rows.map((entry) => entry.row) };
    });
}

/** #711: every category of the schema, in the navigation's order, with its label and how many settings this scope sets itself. */
export function settingCategories(snapshot: SettingsSnapshot, scope: SettingScope): { readonly id: string; readonly label: string; readonly total: number; readonly modified: number }[] {
    const counts = new Map<string, { label: string; total: number; modified: number }>();
    for (const definition of shownSettings()) {
        const entry = counts.get(definition.category) ?? { label: localizedSetting(definition).category, total: 0, modified: 0 };
        entry.total += 1;
        if (settingRow(snapshot, scope, definition).modified) {
            entry.modified += 1;
        }
        counts.set(definition.category, entry);
    }
    return orderCategories([...counts.keys()]).map((id) => ({ id, ...counts.get(id)! }));
}

/**
 * #711: where the search words are in a text, as [start, end) ranges sorted
 * and merged, for the <mark>s of the results. Case-insensitive.
 */
export function highlightRanges(text: string, terms: readonly string[]): [number, number][] {
    const lower = words(text);
    const ranges: [number, number][] = [];
    for (const term of terms) {
        if (!term) {
            continue;
        }
        for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + term.length)) {
            ranges.push([at, at + term.length]);
        }
    }
    ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged: [number, number][] = [];
    for (const range of ranges) {
        const last = merged.at(-1);
        if (last && range[0] <= last[1]) {
            last[1] = Math.max(last[1], range[1]);
        } else {
            merged.push([range[0], range[1]]);
        }
    }
    return merged;
}

/** The longest option label a segmented control still holds. */
const SEGMENT_LABEL_MAX = 16;

/**
 * #711: how an enum is drawn: the schema's `control` when it says, else a
 * segmented control for up to four options whose labels are all short, else
 * a list.
 */
export function enumControl(setting: SettingDefinition): 'segmented' | 'select' {
    if (setting.type !== 'enum') {
        return 'select';
    }
    if (setting.control) {
        return setting.control;
    }
    const labels = setting.options.map((option, index) => setting.optionLabels?.[index] ?? option);
    return labels.length <= 4 && labels.every((label) => label.length <= SEGMENT_LABEL_MAX) ? 'segmented' : 'select';
}

/** #711: what is wrong with a control's text, or null when it fits (the row says it under the field). */
export function controlProblem(setting: SettingDefinition, input: string): string | null {
    if (parseControlValue(setting, input) !== null) {
        return null;
    }
    if (setting.type === 'number') {
        return setting.integer && Number.isFinite(Number(input)) && input.trim() !== '' && !Number.isInteger(Number(input))
            ? t('settings.wholeNumber', { min: setting.min, max: setting.max })
            : t('settings.numberRange', { min: setting.min, max: setting.max });
    }
    return setting.type === 'string' ? t('settings.tooLong') : null;
}

/** A typed value from a control's text, or null when it does not fit the setting. */
export function parseControlValue(setting: SettingDefinition, input: string | boolean): SettingValue | null {
    switch (setting.type) {
        case 'boolean':
            return typeof input === 'boolean' ? input : null;
        case 'number': {
            const value = typeof input === 'string' && input.trim() !== '' ? Number(input) : Number.NaN;
            if (!Number.isFinite(value) || value < setting.min || value > setting.max || (setting.integer && !Number.isInteger(value))) {
                return null;
            }
            return value;
        }
        case 'enum':
            return typeof input === 'string' && setting.options.includes(input) ? input : null;
        case 'string':
            return typeof input === 'string' && input.length <= setting.maxLength ? input : null;
    }
}

/** #171: the theme picker's rows, the one in use marked. */
export function themeChoices(current: ColorTheme): { readonly id: ColorTheme; readonly label: string; readonly description?: string }[] {
    const labels: Record<ColorTheme, string> = { system: t('theme.system'), dark: t('theme.dark'), light: t('theme.light') };
    return COLOR_THEMES.map((theme) => ({ id: theme, label: labels[theme], ...(theme === current ? { description: t('picker.current') } : {}) }));
}

/**
 * #579: the reason a change was refused, as a sentence. An IPC rejection is an
 * Error whose message is "Error invoking remote method '<channel>': Error:
 * <reason>"; `String(error)` adds another "Error: " in front, which the strip
 * used to miss, so the whole plumbing reached the person.
 */
export function settingErrorReason(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    return text.replace(/^(Error: )?Error invoking remote method '[^']*': (Error: )?/, '');
}

/** #713: an agent the Default Agent list offers. */
export interface AgentChoice {
    readonly ref: string;
    readonly name: string;
}

/**
 * #713: the options of the Default Agent list: Automatic (the empty value),
 * then each agent a chat can start (an ACP agent that is not missing), and a
 * stored value that names none of them, kept as its own option so it is
 * neither lost nor shown as something else. `selected` is the option the
 * list shows for `value` (a name or an id picks its agent's option).
 */
export function defaultAgentOptions(agents: readonly AgentChoice[], value: string): { readonly options: readonly { readonly value: string; readonly label: string }[]; readonly selected: string } {
    const options: { value: string; label: string }[] = [{ value: '', label: t('settings.defaultAgent.auto') }];
    for (const agent of agents) {
        if (!options.some((option) => option.value === agent.ref)) {
            options.push({ value: agent.ref, label: agent.name });
        }
    }
    const trimmed = value.trim();
    if (trimmed === '') {
        return { options, selected: '' };
    }
    const match = preferredAgentRef(trimmed, agents);
    if (match) {
        return { options, selected: match };
    }
    options.push({ value: trimmed, label: t('settings.defaultAgent.unavailable', { agent: trimmed }) });
    return { options, selected: trimmed };
}
