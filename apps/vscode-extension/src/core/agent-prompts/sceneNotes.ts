/**
 * #591 (D7): notes on scene nodes. A person picks a building (a file) or a
 * district (a folder) of the live Code-XR scene, writes a short note, and the
 * note travels with their next message to the agent: the node's path, its
 * metrics as the scene shows them, and the note.
 *
 * This module is the one definition both hosts share: the shape of a note as
 * the scene sends it (checked here), the collection of notes waiting to be
 * sent, and the prompt text the agent receives. The Code-XR IDE attaches the
 * notes to its chat composer and builds the agent's context block with
 * `sceneNotesPrompt`; the VS Code extension, which has no agent chat yet
 * (#216), collects them and copies the same text ("Code-XR: Copy Scene Notes
 * as Prompt").
 *
 * Pure and host-neutral on purpose: no `vscode`, no Node, no DOM, because
 * the IDE's sandboxed renderer loads it. The prompt is English whatever the
 * display language: it is addressed to the agent, not shown as UI.
 */

import { codeSpan } from './hotspotPrompt';

/** Room message, scene to server: `{ kind, path, metrics, text }` (VS Code, and scenes opened outside the IDE's view). */
export const SCENE_NOTE_MESSAGE = 'scene-note';
/** Room message, server to scene: `{ paths }`, files (relative to the analysed folder) that carry a note not sent yet. */
export const SCENE_NOTE_MARKERS_MESSAGE = 'scene-note-markers';

export const SCENE_NOTE_MAX_TEXT = 2000;
export const SCENE_NOTE_MAX_METRICS = 8;
export const SCENE_NOTE_MAX_METRIC_LENGTH = 120;
/** Notes waiting at once; the oldest gives way past it. */
export const SCENE_NOTE_MAX_NOTES = 20;
const MAX_PATH_LENGTH = 4096;

export type SceneNoteKind = 'file' | 'folder';

/** A note as the scene sends it: `path` as the scene names the node (relative to the analysed folder, or absolute). */
export interface SceneNoteInput {
    readonly kind: SceneNoteKind;
    readonly path: string;
    /** "field (dimension): value" lines, as the scene's card shows them. */
    readonly metrics: readonly string[];
    /** The person's note; empty when it was added from a headset, which has no keyboard. */
    readonly text: string;
}

/** A note once the host placed it: `path` relative to the project folder, forward slashes ('.' for the folder itself). */
export interface SceneNote extends SceneNoteInput {
    readonly id: string;
}

function cleanLine(value: unknown, max: number): string | null {
    if (typeof value !== 'string' || value.includes('\0')) {
        return null;
    }
    const line = value.replace(/\s+/g, ' ').trim();
    return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

/** The note text: line breaks kept (a note may have a few lines), the rest trimmed and capped. */
function cleanText(value: unknown): string | null {
    if (value === undefined || value === null) {
        return '';
    }
    if (typeof value !== 'string' || value.includes('\0')) {
        return null;
    }
    const text = value.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return text.length > SCENE_NOTE_MAX_TEXT ? text.slice(0, SCENE_NOTE_MAX_TEXT) : text;
}

function isNotePath(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= MAX_PATH_LENGTH && !value.includes('\0');
}

/** The note if `value` is a well-formed one from a scene, else null. Metrics past the caps are dropped, long ones cut. */
export function toSceneNoteInput(value: unknown): SceneNoteInput | null {
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    const record = value as Record<string, unknown>;
    const kind = record['kind'];
    const path = record['path'];
    if ((kind !== 'file' && kind !== 'folder') || !isNotePath(path)) {
        return null;
    }
    const text = cleanText(record['text']);
    if (text === null) {
        return null;
    }
    const rawMetrics = Array.isArray(record['metrics']) ? record['metrics'] : [];
    const metrics = rawMetrics
        .map((line) => cleanLine(line, SCENE_NOTE_MAX_METRIC_LENGTH))
        .filter((line): line is string => line !== null && line !== '')
        .slice(0, SCENE_NOTE_MAX_METRICS);
    return { kind, path, metrics, text };
}

/** Forward slashes, no leading './' or trailing slash; '.' for the folder itself. */
export function normalizeNotePath(path: string): string {
    const clean = path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
    return clean === '' ? '.' : clean;
}

/** The chip's and the transcript's short label: "Note: src/app.ts". */
export function sceneNoteLabel(note: Pick<SceneNote, 'path'>): string {
    return `Note: ${note.path === '.' ? '(project folder)' : note.path}`;
}

/**
 * The text the agent receives for `notes`, in the order they were added; ''
 * for none. Each note names its node, the metrics the scene showed, and the
 * person's words (or says there are none).
 */
export function sceneNotesPrompt(notes: readonly SceneNoteInput[]): string {
    if (notes.length === 0) {
        return '';
    }
    const lines = [
        notes.length === 1
            ? 'Note pinned on the Code-XR scene of this project (the node, its metrics as the scene shows them, and what the person wrote):'
            : `Notes pinned on the Code-XR scene of this project (${notes.length}; each names the node, its metrics as the scene shows them, and what the person wrote):`,
    ];
    notes.forEach((note, index) => {
        const what = note.kind === 'folder' ? 'Folder' : 'File';
        const where = note.path === '.' ? `${what} ${codeSpan('.')} (the project folder)` : `${what} ${codeSpan(note.path)}`;
        lines.push('', `${index + 1}. ${where}`);
        lines.push(note.metrics.length ? `   Metrics: ${note.metrics.join('; ')}` : '   Metrics: none shown');
        if (note.text) {
            const [first, ...rest] = note.text.split('\n');
            lines.push(`   Note: ${first ?? ''}`, ...rest.map((line) => `   ${line}`));
        } else {
            lines.push('   Note: (no text; the person pointed at this node)');
        }
    });
    return lines.join('\n');
}

/** The files among `notes` (relative paths), for the scene's markers: folders get none. */
export function sceneNoteMarkerPaths(notes: readonly SceneNote[]): string[] {
    return [...new Set(notes.filter((note) => note.kind === 'file' && note.path !== '.').map((note) => note.path))];
}

/**
 * Notes waiting to be sent, oldest first. A second note on the same node
 * replaces the first (the scene shows one marker per file). The IDE keeps one
 * per window; the extension one for the whole editor.
 */
export class SceneNoteCollection {
    private notes: SceneNote[] = [];
    private nextId = 1;
    private readonly listeners = new Set<() => void>();
    private readonly idPrefix: string;

    constructor(idPrefix = 'scene-note') {
        this.idPrefix = idPrefix;
    }

    list(): readonly SceneNote[] {
        return this.notes;
    }

    get size(): number {
        return this.notes.length;
    }

    /** Adds `input` with its path already placed (relative to the project folder); returns the note. */
    add(input: SceneNoteInput): SceneNote {
        const path = normalizeNotePath(input.path);
        const note: SceneNote = { id: `${this.idPrefix}-${this.nextId++}`, kind: input.kind, path, metrics: [...input.metrics], text: input.text };
        this.notes = [...this.notes.filter((other) => !(other.kind === note.kind && other.path === path)), note];
        while (this.notes.length > SCENE_NOTE_MAX_NOTES) {
            this.notes = this.notes.slice(1);
        }
        this.changed();
        return note;
    }

    /** Takes one note out; false when it was not there. */
    remove(id: string): boolean {
        const before = this.notes.length;
        this.notes = this.notes.filter((note) => note.id !== id);
        if (this.notes.length === before) {
            return false;
        }
        this.changed();
        return true;
    }

    /** Takes every note out (they were sent or copied); returns them. */
    take(): SceneNote[] {
        const taken = this.notes;
        this.notes = [];
        if (taken.length) {
            this.changed();
        }
        return taken;
    }

    onDidChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private changed(): void {
        for (const listener of [...this.listeners]) {
            listener();
        }
    }
}
