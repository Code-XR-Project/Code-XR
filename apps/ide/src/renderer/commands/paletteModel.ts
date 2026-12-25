import { t } from '../../shared/i18n/i18n.ts';
import { commandLabel, type CommandDefinition } from './commandRegistry.ts';
import { fuzzyMatch, fuzzyMatchNeedle, fuzzyNeedle } from './fuzzy.ts';

/**
 * What the quick-input box shows for a given text (#18, #164), as data:
 * - `>` then a filter: the commands, recently used first while the filter is empty;
 * - `:` then `line[:column]`: go to that place in the active editor;
 * - `@`: the symbols of the active editor (handed to Monaco's own outline);
 * - `#` then a name: the symbols of the whole workspace, from the language
 *   servers' `workspace/symbol` (#287);
 * - anything else: quick open (#164), the workspace's files by fuzzy name,
 *   recently opened first while the text is empty.
 * Pure module, unit-tested in Node; quickInput.ts draws it.
 */

export const COMMAND_PREFIX = '>';
export const LINE_PREFIX = ':';
export const SYMBOL_PREFIX = '@';
export const WORKSPACE_SYMBOL_PREFIX = '#';
/** #287: at most this many workspace symbols are listed. */
export const MAX_SYMBOL_RESULTS = 200;
/** Quick open shows at most this many matches; the box is not a file browser. */
export const MAX_FILE_RESULTS = 200;

export interface PaletteEntry {
    readonly id: string;
    readonly label: string;
    /** Indexes of `label`'s matched characters. */
    readonly highlights: readonly number[];
    readonly description?: string;
    readonly keybinding?: string;
    /** "recently used" for the first group while the filter is empty. */
    readonly group?: string;
    /** False for a hint row, which runs nothing on Enter. */
    readonly runnable: boolean;
    /** A hint row's text to put in the field on Enter (its prefix). */
    readonly fill?: string;
    /** A file row: the name its icon is picked from. */
    readonly fileIcon?: string;
}

export type PaletteAction =
    | { readonly kind: 'command'; readonly id: string }
    | { readonly kind: 'line'; readonly line: number; readonly column?: number }
    | { readonly kind: 'pick'; readonly id: string }
    | { readonly kind: 'file'; readonly path: string }
    | { readonly kind: 'symbols' }
    /** #287: a workspace symbol, 1-based, selecting its name. */
    | { readonly kind: 'symbol'; readonly path: string; readonly line: number; readonly column: number; readonly length: number }
    | { readonly kind: 'none' };

export interface PaletteContext {
    readonly commands: readonly CommandDefinition[];
    readonly isEnabled: (id: string) => boolean;
    readonly recent: readonly string[];
    readonly formatKey: (binding: string) => string;
    /** A command's key in force, the user's rules applied (#18, part 3); without it, the built-in key. */
    readonly keybindingOf?: (id: string) => string | undefined;
    /** Lines of the active editor, or null without one. */
    readonly lineCount: number | null;
    /** #164: the workspace's files; null while they are being listed or without a folder. */
    readonly files?: readonly string[] | null;
    /** The walk stopped at its limit (shown as a note). */
    readonly filesTruncated?: boolean;
    /** Files opened recently, newest first. */
    readonly recentFiles?: readonly string[];
    /** The file of the active editor (left out of the recent list). */
    readonly activeFile?: string | null;
    readonly hasFolder?: boolean;
    /** #287: what the language servers found for the "#" query; asked for by the caller as the text changes. */
    readonly workspaceSymbols?: WorkspaceSymbolsState;
}

/** #287: one workspace symbol (renderer/lsp/lspConvert.ts `WorkspaceSymbolItem`). */
export interface PaletteSymbol {
    readonly name: string;
    readonly container: string;
    readonly path: string;
    readonly line: number;
    readonly column: number;
}

/** #287: the answer to a "#" query: null items while the servers are asked. */
export interface WorkspaceSymbolsState {
    readonly query: string;
    readonly items: readonly PaletteSymbol[] | null;
}

export interface PaletteView {
    readonly entries: readonly PaletteEntry[];
    readonly action: (entry: PaletteEntry) => PaletteAction;
    /** Shown when `entries` is empty. */
    readonly empty: string;
    /** Run at once, without waiting for Enter (the `@` hand-over to Monaco). */
    readonly immediate?: PaletteAction;
}

export function paletteView(value: string, context: PaletteContext): PaletteView {
    if (value.startsWith(COMMAND_PREFIX)) {
        return commandView(value.slice(COMMAND_PREFIX.length), context);
    }
    if (value.startsWith(LINE_PREFIX)) {
        return lineView(value.slice(LINE_PREFIX.length), context.lineCount);
    }
    if (value.startsWith(SYMBOL_PREFIX)) {
        return context.lineCount === null
            ? { entries: [], action: () => ({ kind: 'none' }), empty: 'Open a file first to see its symbols.' }
            : { entries: [], action: () => ({ kind: 'none' }), empty: '', immediate: { kind: 'symbols' } };
    }
    if (value.startsWith(WORKSPACE_SYMBOL_PREFIX)) {
        return workspaceSymbolView(value.slice(WORKSPACE_SYMBOL_PREFIX.length), context);
    }
    return fileView(value, context);
}

/** CI13 (#405): built when shown, in the display language. */
const hints = (): readonly PaletteEntry[] => [
    hint('help.commands', t('palette.hint.commands'), COMMAND_PREFIX),
    hint('help.line', t('palette.hint.line'), LINE_PREFIX),
    hint('help.symbols', t('palette.hint.symbols'), SYMBOL_PREFIX),
    hint('help.workspaceSymbols', t('palette.hint.workspaceSymbols'), WORKSPACE_SYMBOL_PREFIX),
];

/**
 * #287: the workspace's symbols matching the query. The servers already
 * filtered them by name; they are ranked again by the same fuzzy match as the
 * rest of the box, so the highlights show why each one matched.
 */
function workspaceSymbolView(text: string, context: PaletteContext): PaletteView {
    const query = text.trim();
    const symbols = new Map<string, PaletteSymbol>();
    const action = (entry: PaletteEntry): PaletteAction => {
        const symbol = symbols.get(entry.id);
        return symbol ? { kind: 'symbol', path: symbol.path, line: symbol.line, column: symbol.column, length: symbol.name.length } : { kind: 'none' };
    };
    if (!context.hasFolder) {
        return { entries: [], action, empty: 'Open a folder to search its symbols.' };
    }
    if (query === '') {
        return { entries: [], action, empty: 'Type the name of a function, class or variable to find it in the workspace.' };
    }
    const state = context.workspaceSymbols;
    if (!state || state.items === null || state.query !== query) {
        return { entries: [], action, empty: 'Searching the workspace for symbols…' };
    }
    // A symbol the server matched in its own way (a qualified name, a looser rule) stays, after the others.
    const matches = state.items.map((symbol, order) => {
        const match = fuzzyMatch(query, symbol.name);
        return { symbol, order, score: match ? match.score : -1e9, highlights: match ? match.positions : [] };
    });
    matches.sort((a, b) => b.score - a.score || a.order - b.order);
    const entries = matches.slice(0, MAX_SYMBOL_RESULTS).map(({ symbol, highlights }, index): PaletteEntry => {
        const id = `${symbol.path}:${symbol.line}:${symbol.column}:${index}`;
        symbols.set(id, symbol);
        return { id, label: symbol.name, highlights, description: symbol.container ? `${symbol.container} · ${symbol.path}` : symbol.path, runnable: true };
    });
    return {
        entries,
        action,
        empty: 'No matching symbols. The language servers start with the first file of their language: open one if none is open yet.',
    };
}

function baseName(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
}

function dirName(path: string): string {
    const slash = path.lastIndexOf('/');
    return slash < 0 ? '' : path.slice(0, slash);
}

function fileEntry(path: string, highlights: readonly number[], group?: string): PaletteEntry {
    const name = baseName(path);
    const folder = dirName(path);
    return {
        id: path,
        label: name,
        highlights,
        ...(folder ? { description: folder } : {}),
        ...(group ? { group } : {}),
        runnable: true,
        fileIcon: name,
    };
}

/**
 * Scores a file for quick open: a match inside the file name counts far more
 * than one spread over the folders, so "edgrp" finds `editorGroup.ts` before
 * a long path that happens to contain the letters. Returns the score and the
 * highlights in the name (none when only the path matched).
 */
export function scoreFile(query: string, path: string): { score: number; highlights: readonly number[] } | null {
    return scoreFileNeedle(fuzzyNeedle(query), path, path.toLowerCase());
}

function scoreFileNeedle(needle: string, path: string, lowerPath: string): { score: number; highlights: readonly number[] } | null {
    const name = baseName(path);
    const lowerName = lowerPath.length === path.length ? lowerPath.slice(path.length - name.length) : name.toLowerCase();
    // The query typed as is, inside the name ("test" in "smoke.test.ts"),
    // beats letters picked across word starts ("terminalService").
    const at = lowerName.indexOf(needle);
    if (needle !== '' && at >= 0) {
        const positions = Array.from({ length: needle.length }, (_, index) => at + index);
        return { score: 200 + needle.length * 2 + (at === 0 ? 20 : 0) - name.length * 0.01, highlights: positions };
    }
    const inName = fuzzyMatchNeedle(needle, name, lowerName);
    if (inName) {
        return { score: inName.score + 100, highlights: inName.positions };
    }
    // "src/edgrp" or "renderer edgrp": the query may name folders too.
    const inPath = fuzzyMatchNeedle(needle, path, lowerPath);
    return inPath ? { score: inPath.score, highlights: [] } : null;
}

/** The folder's paths in lower case, made once per listing: every key typed searches all of them. */
const lowerPaths = new WeakMap<readonly string[], readonly string[]>();
function lowerCased(files: readonly string[]): readonly string[] {
    let lower = lowerPaths.get(files);
    if (!lower) {
        lower = files.map((path) => path.toLowerCase());
        lowerPaths.set(files, lower);
    }
    return lower;
}

/** The `count` best-scored matches and whatever ties with the last one, unordered: only they are worth sorting. */
function bestOf<T extends { readonly score: number }>(matches: T[], count: number): T[] {
    if (matches.length <= count) {
        return matches;
    }
    const worst = Float64Array.from(matches, (match) => match.score).sort().at(-count) ?? -Infinity;
    return matches.filter((match) => match.score >= worst);
}

function fileView(value: string, context: PaletteContext): PaletteView {
    const query = value.trim();
    const action = (entry: PaletteEntry): PaletteAction => (entry.runnable ? { kind: 'file', path: entry.id } : { kind: 'none' });
    if (!context.hasFolder) {
        return { entries: query === '' ? hints() : [], action, empty: t('palette.openFolderForFiles') };
    }
    if (query === '') {
        const recent = (context.recentFiles ?? []).filter((path) => path !== context.activeFile);
        const entries = recent.map((path, index) => fileEntry(path, [], index === 0 ? t('palette.recentlyOpened') : undefined));
        return { entries: [...entries, ...hints()], action, empty: '' };
    }
    const files = context.files;
    if (!files) {
        return { entries: [], action, empty: 'Listing the files of the folder…' };
    }
    const recentRank = new Map((context.recentFiles ?? []).map((path, index) => [path, index]));
    const matches: { path: string; score: number; highlights: readonly number[] }[] = [];
    const needle = fuzzyNeedle(query);
    const lower = lowerCased(files);
    for (let index = 0; index < files.length; index++) {
        const path = files[index] ?? '';
        const match = scoreFileNeedle(needle, path, lower[index] ?? '');
        if (match) {
            // A recently opened file wins a close call.
            const rank = recentRank.get(path);
            matches.push({ path, score: match.score + (rank === undefined ? 0 : 5 - Math.min(rank, 5) * 0.5), highlights: match.highlights });
        }
    }
    const entries = bestOf(matches, MAX_FILE_RESULTS)
        .sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path))
        .slice(0, MAX_FILE_RESULTS)
        .map((match) => fileEntry(match.path, match.highlights));
    return { entries, action, empty: context.filesTruncated ? t('palette.noFilesTruncated') : t('palette.noFiles') };
}

function hint(id: string, label: string, prefix: string): PaletteEntry {
    return { id, label, highlights: [], description: `type ${prefix}`, runnable: false, fill: prefix };
}

function commandView(filter: string, context: PaletteContext): PaletteView {
    const query = filter.trim();
    const available = context.commands.filter((command) => context.isEnabled(command.id));
    const keyOf = (command: CommandDefinition): string | undefined => (context.keybindingOf ? context.keybindingOf(command.id) : command.keybinding);
    const toEntry = (command: CommandDefinition, highlights: readonly number[], group?: string): PaletteEntry => {
        const key = keyOf(command);
        return {
            id: command.id,
            label: commandLabel(command),
            highlights,
            ...(key ? { keybinding: context.formatKey(key) } : {}),
            ...(group ? { group } : {}),
            runnable: true,
        };
    };
    let entries: PaletteEntry[];
    if (query === '') {
        const byId = new Map(available.map((command) => [command.id, command]));
        const recent = context.recent.flatMap((id) => {
            const command = byId.get(id);
            return command ? [command] : [];
        });
        const recentIds = new Set(recent.map((command) => command.id));
        const rest = available
            .filter((command) => !recentIds.has(command.id))
            .sort((a, b) => commandLabel(a).localeCompare(commandLabel(b)));
        entries = [
            ...recent.map((command, index) => toEntry(command, [], index === 0 ? t('palette.recentlyUsed') : undefined)),
            ...rest.map((command, index) => toEntry(command, [], index === 0 && recent.length > 0 ? t('palette.otherCommands') : undefined)),
        ];
    } else {
        entries = available
            .flatMap((command) => {
                const label = commandLabel(command);
                const match = fuzzyMatch(query, label) ?? fuzzyMatch(query, command.id);
                if (!match) {
                    return [];
                }
                // A match on the ID is real but shows no highlights in the label.
                const highlights = fuzzyMatch(query, label)?.positions ?? [];
                return [{ command, score: match.score, highlights }];
            })
            .sort((a, b) => b.score - a.score || commandLabel(a.command).localeCompare(commandLabel(b.command)))
            .map(({ command, highlights }) => toEntry(command, highlights));
    }
    return {
        entries,
        action: (entry) => (entry.runnable ? { kind: 'command', id: entry.id } : { kind: 'none' }),
        empty: t('palette.noCommands'),
    };
}

/** Parses "120", "120:5", "120,5"; null when it is not a position. */
export function parseLinePosition(text: string): { line: number; column?: number } | null {
    const match = /^\s*(\d+)\s*(?:[:,]\s*(\d+)\s*)?$/.exec(text);
    if (!match) {
        return null;
    }
    const line = Number(match[1]);
    const column = match[2] !== undefined ? Number(match[2]) : undefined;
    if (line < 1 || (column !== undefined && column < 1)) {
        return null;
    }
    return column !== undefined ? { line, column } : { line };
}

function lineView(text: string, lineCount: number | null): PaletteView {
    if (lineCount === null) {
        return { entries: [], action: () => ({ kind: 'none' }), empty: 'Open a file first to go to a line.' };
    }
    const position = parseLinePosition(text);
    if (!position) {
        return {
            entries: [],
            action: () => ({ kind: 'none' }),
            empty: t('palette.lineHelp', { count: lineCount }),
        };
    }
    const line = Math.min(position.line, lineCount);
    const label = position.column !== undefined ? t('palette.goToLineColumn', { line, column: position.column }) : t('palette.goToLine', { line });
    return {
        entries: [{ id: 'goto.line', label, highlights: [], runnable: true }],
        action: () => (position.column !== undefined ? { kind: 'line', line, column: position.column } : { kind: 'line', line }),
        empty: '',
    };
}

/** One choice of a picker (#166: language mode, line endings, indentation). */
export interface PickItem {
    readonly id: string;
    readonly label: string;
    readonly description?: string;
}

/**
 * A picker's view: the items matching the text (fuzzy, best first), or all of
 * them in their own order while the text is empty. Enter picks the item.
 */
export function pickListView(items: readonly PickItem[], value: string, empty = t('palette.noItems')): PaletteView {
    const query = value.trim();
    const entries: PaletteEntry[] = query === ''
        ? items.map((item) => ({ id: item.id, label: item.label, highlights: [], ...(item.description ? { description: item.description } : {}), runnable: true }))
        : items
            .flatMap((item, order) => {
                const match = fuzzyMatch(query, item.label);
                return match ? [{ item, order, match }] : [];
            })
            .sort((a, b) => b.match.score - a.match.score || a.order - b.order)
            .map(({ item, match }) => ({
                id: item.id,
                label: item.label,
                highlights: match.positions,
                ...(item.description ? { description: item.description } : {}),
                runnable: true,
            }));
    return { entries, action: (entry) => ({ kind: 'pick', id: entry.id }), empty };
}
