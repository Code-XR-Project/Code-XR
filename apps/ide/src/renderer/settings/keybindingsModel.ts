import { canonicalKeybinding, keysChanged, keySource, menuAccelerator } from '../../shared/keybindings.ts';
import { IDE_COMMANDS } from '../../shared/api.ts';

/**
 * The Keyboard Shortcuts view (#18, part 3) as data: which commands a filter
 * shows, what keys each has and whether the user changed them, which other
 * commands a new key would take from, and what a key recorder has captured.
 * Pure, unit-tested in Node.
 */

/** CI14 (#406): the id of the keybindings.json editor tab (settings/keybindingsJsonTab.ts). */
export const KEYBINDINGS_JSON_TAB_ID = 'keybindings:json';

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
export function keybindingRows(source: KeybindingSource, filter: KeybindingFilter, formatKey: (key: string) => string, platform = 'linux'): KeybindingRow[] {
    const recorded = filterKey(filter);
    const wanted = recorded === null ? null : canonicalKeybinding(recorded, platform);
    const terms = recorded === null && typeof filter === 'string' ? filter.toLowerCase().split(/\s+/).filter(Boolean) : [];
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
        const haystack = `${label} ${command.id} ${keys.join(' ')} ${labels.join(' ')}`.toLowerCase();
        if (!terms.every((term) => haystack.includes(term))) {
            continue;
        }
        const sources = keys.map((key) => keySource(key, defaults, platform));
        rows.push({ id: command.id, label, category, title: command.title, keys, labels, defaults, sources, modified: keysChanged(defaults, keys) });
    }
    return rows.sort((a, b) => a.label.localeCompare(b.label));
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
