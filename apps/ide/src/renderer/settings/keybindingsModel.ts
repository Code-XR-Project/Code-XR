import { canonicalKeybinding, keysChanged, keySource, menuAccelerator, type UserKeybinding } from '../../shared/keybindings.ts';
import { IDE_COMMANDS } from '../../shared/api.ts';
import { defaultKeybindingEntry } from '../../shared/defaultKeybindings.ts';

/**
 * The Keyboard Shortcuts view (#18, part 3) as data: which commands a filter
 * shows, what keys each has and whether the user changed them, which other
 * commands a new key would take from, and what a key recorder has captured.
 * Pure, unit-tested in Node.
 */

/** CI14 (#406): the id of the keybindings.json editor tab (settings/keybindingsJsonTab.ts). */
export const KEYBINDINGS_JSON_TAB_ID = 'keybindings:json';
/** #765: the id of the Keyboard Shortcuts editor tab (settings/keybindingsEditor.ts). */
export const KEYBINDINGS_TAB_ID = 'keybindings:editor';

export interface KeybindingCommand {
    readonly id: string;
    readonly title: string;
    readonly category?: string;
}

/** What the view needs from the command registry. */
export interface KeybindingSource {
    list(): readonly KeybindingCommand[];
    keybindings(id: string): readonly string[];
    defaultKeybindings(id: string): readonly string[];
}

export interface KeybindingRow {
    readonly id: string;
    readonly label: string;
    readonly category: string;
    readonly title: string;
    /** The keys in force, raw (accelerators). */
    readonly keys: readonly string[];
    /** The same keys as the user reads them ("Ctrl+Shift+P"). */
    readonly labels: readonly string[];
    readonly defaults: readonly string[];
    /** CI14 (#406): where each key in force comes from, in the order of `keys`. */
    readonly sources: readonly ('default' | 'user')[];
    /** The keys differ from the built-in ones (the row can be reset). */
    readonly modified: boolean;
    /** #765: the context of each key, in the order of `keys`: the `when` of the user's rule, or of the built-in key (null: everywhere). */
    readonly whens: readonly (string | null)[];
    /** #765: for each key, the other commands that hold the same key in an overlapping context. */
    readonly conflicts: readonly (readonly string[])[];
}

/** #765: what the Keyboard Shortcuts tab narrows the rows to, besides the search. */
export interface KeybindingRowOptions {
    /** The user's rules (keybindings.json), for each key's `when`. */
    readonly entries?: readonly UserKeybinding[];
    /** Only the commands whose keys differ from the built-in ones. */
    readonly modifiedOnly?: boolean;
    /** Only the commands with a key another command also holds. */
    readonly conflictsOnly?: boolean;
}

/**
 * CI14 (#406): what the filter asks for. Words match a command's label, ID
 * or keys; a recorded key (the search box's record mode, or a filter written
 * in quotes, `"ctrl+k ctrl+s"`) matches only commands that have that key.
 */
export type KeybindingFilter = string | { readonly key: string };

/** The recorded key a filter asks for, or null for a plain word search. */
function filterKey(filter: KeybindingFilter): string | null {
    if (typeof filter !== 'string') {
        return filter.key;
    }
    const quoted = /^\s*"([^"]+)"\s*$/.exec(filter);
    return quoted?.[1] ?? null;
}

/**
 * Every command (with or without a key) whose label, ID or keys hold every
 * word of the filter, sorted by label. Keys match as written or as shown, so
 * `ctrl+s` finds Save; a recorded key matches exactly (CI14, #406).
 */
export function keybindingRows(source: KeybindingSource, filter: KeybindingFilter, formatKey: (key: string) => string, platform = 'linux', options: KeybindingRowOptions = {}): KeybindingRow[] {
    const recorded = filterKey(filter);
    const wanted = recorded === null ? null : canonicalKeybinding(recorded, platform);
    const terms = recorded === null && typeof filter === 'string' ? filter.toLowerCase().split(/\s+/).filter(Boolean) : [];
    const entries = options.entries ?? [];
    // A user rule's `when`, or for a built-in key the context it is built for (Find: editor or terminal).
    const whenOf = (id: string, key: string): string | null => {
        const canonical = canonicalKeybinding(key, platform);
        const rule = entries.find((entry) => entry.command === id && entry.key !== undefined && canonicalKeybinding(entry.key, platform) === canonical && entry.when);
        if (rule?.when?.trim()) {
            return rule.when.trim();
        }
        const builtIn = source.defaultKeybindings(id).some((other) => canonicalKeybinding(other, platform) === canonical);
        return builtIn ? defaultKeybindingEntry(id)?.when ?? null : null;
    };
    const holders = keyHolders(source, platform, whenOf);
    const rows: KeybindingRow[] = [];
    for (const command of source.list()) {
        const keys = source.keybindings(command.id);
        const defaults = source.defaultKeybindings(command.id);
        if (recorded !== null && !keys.some((key) => canonicalKeybinding(key, platform) === wanted)) {
            continue;
        }
        const labels = keys.map(formatKey);
        const category = command.category ?? '';
        const label = category ? `${category}: ${command.title}` : command.title;
        const whens = keys.map((key) => whenOf(command.id, key));
        const haystack = `${label} ${command.id} ${keys.join(' ')} ${labels.join(' ')} ${whens.filter(Boolean).join(' ')}`.toLowerCase();
        if (!terms.every((term) => haystack.includes(term))) {
            continue;
        }
        const modified = keysChanged(defaults, keys);
        if (options.modifiedOnly && !modified) {
            continue;
        }
        const conflicts = keys.map((key, index) => (holders.get(canonicalKeybinding(key, platform) ?? '') ?? [])
            .filter((other) => other.id !== command.id && whensOverlap(other.when, whens[index] ?? null))
            .map((other) => other.id));
        if (options.conflictsOnly && !conflicts.some((list) => list.length > 0)) {
            continue;
        }
        const sources = keys.map((key) => keySource(key, defaults, platform));
        rows.push({ id: command.id, label, category, title: command.title, keys, labels, defaults, sources, modified, whens, conflicts });
    }
    return rows.sort((a, b) => a.label.localeCompare(b.label));
}

/** Every key in force, by its canonical form, with the commands that hold it and the rule's `when`. */
function keyHolders(source: KeybindingSource, platform: string, whenOf: (id: string, key: string) => string | null): Map<string, { readonly id: string; readonly when: string | null }[]> {
    const holders = new Map<string, { id: string; when: string | null }[]>();
    for (const command of source.list()) {
        for (const key of source.keybindings(command.id)) {
            const canonical = canonicalKeybinding(key, platform);
            if (canonical === null) {
                continue;
            }
            const list = holders.get(canonical) ?? [];
            if (!list.some((entry) => entry.id === command.id)) {
                list.push({ id: command.id, when: whenOf(command.id, key) });
            }
            holders.set(canonical, list);
        }
    }
    return holders;
}

/**
 * #765: whether two keys' contexts can hold at the same time. The IDE does not
 * evaluate `when` clauses, so only two different written clauses are taken
 * as apart; no clause means everywhere, which overlaps anything.
 */
export function whensOverlap(a: string | null, b: string | null): boolean {
    return a === null || b === null || a.replace(/\s+/g, '') === b.replace(/\s+/g, '');
}

/** #765: how many rows have a conflict, and how many differ from the built-in keys (the counts of the filter chips). */
export function keybindingCounts(rows: readonly KeybindingRow[]): { readonly modified: number; readonly conflicts: number } {
    return {
        modified: rows.filter((row) => row.modified).length,
        conflicts: rows.filter((row) => row.conflicts.some((list) => list.length > 0)).length,
    };
}

export type KeybindingSort = 'command' | 'key' | 'source';

/**
 * #765: the rows in the order of a column: by command (label), by key (the
 * first key's label; commands without a key last), or by source (changed by
 * the user first, then built in, then without a key). Ties by label.
 */
export function sortKeybindingRows(rows: readonly KeybindingRow[], by: KeybindingSort, descending = false): KeybindingRow[] {
    const rank = (row: KeybindingRow): number => (row.keys.length === 0 ? 2 : row.modified ? 0 : 1);
    const compare = (a: KeybindingRow, b: KeybindingRow): number => {
        if (by === 'key') {
            if ((a.keys.length === 0) !== (b.keys.length === 0)) {
                return a.keys.length === 0 ? 1 : -1;
            }
            return (a.labels[0] ?? '').localeCompare(b.labels[0] ?? '') || a.label.localeCompare(b.label);
        }
        if (by === 'source') {
            return rank(a) - rank(b) || a.label.localeCompare(b.label);
        }
        return a.label.localeCompare(b.label);
    };
    const sorted = [...rows].sort(compare);
    return descending ? sorted.reverse() : sorted;
}

/**
 * #765: a key as it is shown ("Ctrl+K Z"), split into its strokes and each
 * stroke into its key caps: [["Ctrl", "K"], ["Z"]]. A `+` key keeps its cap
 * ("Ctrl++" is Ctrl and +).
 */
export function keyCaps(label: string): string[][] {
    return label.trim().split(/\s+/).filter(Boolean).map((stroke) => {
        const caps: string[] = [];
        let rest = stroke;
        while (rest.length > 0) {
            const at = rest.indexOf('+', 1);
            if (at < 0) {
                caps.push(rest);
                break;
            }
            caps.push(rest.slice(0, at));
            rest = rest.slice(at + 1);
        }
        return caps;
    });
}

/** The commands other than `id` that hold `key` now (they lose it when `id` takes it). */
export function conflictsOf(source: KeybindingSource, id: string, key: string, platform: string): KeybindingCommand[] {
    const wanted = canonicalKeybinding(key, platform);
    return source.list().filter((command) => command.id !== id
        && source.keybindings(command.id).some((existing) => canonicalKeybinding(existing, platform) === wanted));
}

/**
 * The accelerators the application menu should show, by command ID: each
 * menu command's first single-stroke key, or null when it has none
 * (removed, or only a chord). The menu listens for the ones it owns
 * (`isMenuOwned`) and only shows the rest. `suspended` gives null for all,
 * which frees every menu key while the user records a new one.
 */
export function menuAccelerators(source: Pick<KeybindingSource, 'keybindings'>, suspended = false): Record<string, string | null> {
    return Object.fromEntries(IDE_COMMANDS.map((id) => [id, suspended ? null : menuAccelerator(source.keybindings(id)) ?? null]));
}

/**
 * A key recorder: each stroke the user presses, up to two (a chord); a third
 * starts over. `Enter` accepts and `Escape` cancels, so neither can be
 * recorded alone (with a modifier they can).
 */
export interface KeyRecorder {
    readonly strokes: readonly string[];
    /** The recorded keybinding ("CmdOrCtrl+K Z"), or null before the first stroke. */
    value(): string | null;
    press(stroke: string): void;
    clear(): void;
}

export function createKeyRecorder(): KeyRecorder {
    let strokes: string[] = [];
    return {
        get strokes() { return strokes; },
        value: () => (strokes.length === 0 ? null : strokes.join(' ')),
        press(stroke) {
            strokes = strokes.length >= 2 ? [stroke] : [...strokes, stroke];
        },
        clear() {
            strokes = [];
        },
    };
}
