/**
 * Refactor with your hands (epic #1015, HR1 #1016): in the Agent Flow city a
 * person picks up a floor (a function) and drops it on another building (a
 * file). The gesture never edits code: it produces a *refactor proposal*
 * that the host shows with its impact and, once the person confirms, hands to
 * their agent as a request. The agent does the work through its normal
 * permission flow. Design: docs/agent-flow/hands-refactor.md.
 *
 * This module is the one definition both hosts share: the shape of a
 * proposal as the scene sends it (checked here), the impact preview's shape,
 * the waiting proposals, the scene markers and the prompt text the agent
 * receives. The Code-XR IDE sends the prompt in the active agent chat; the
 * VS Code extension, which has no agent chat yet (#216), copies it.
 *
 * Pure and host-neutral on purpose (no `vscode`, no Node, no DOM): the IDE's
 * renderer loads it. The prompt is English whatever the display language: it
 * is addressed to the agent, not shown as UI. The server side (placing the
 * paths on disk, computing the preview) is core/server/analysis/handsRefactor.ts.
 */

import { getLanguageForFile } from '../analysis/languages/languageMetadata';
import { codeSpan } from './hotspotPrompt';

/** Room message, scene to server: `{ requestId, proposal }`, asks for the impact preview. */
export const REFACTOR_PREVIEW_MESSAGE = 'scene-refactor-preview';
/** Room message, server to scene: `{ requestId, ok, preview?, reason? }`. */
export const REFACTOR_PREVIEW_RESULT_MESSAGE = 'scene-refactor-preview-result';
/** Room message, scene to server: `{ proposal }`, the person pressed "Send to agent". */
export const REFACTOR_PROPOSE_MESSAGE = 'scene-refactor';
/** Room message, server to scene: `{ id }` once the host took the proposal. */
export const REFACTOR_ADDED_MESSAGE = 'scene-refactor-added';
/** Room message, server to scene: `{ reason }` when it did not. */
export const REFACTOR_REFUSED_MESSAGE = 'scene-refactor-refused';
/** Room message, server to scene: `{ items: [{ source, name, target }] }`, proposals still waiting (paths relative to the analysed folder). */
export const REFACTOR_MARKERS_MESSAGE = 'scene-refactor-markers';

/** Proposals waiting at once; the oldest gives way past it. */
export const REFACTOR_MAX_PROPOSALS = 10;
/** How many of the files that mention the function the preview and the prompt name. */
export const REFACTOR_MAX_NAMED_CALLERS = 8;
const MAX_PATH_LENGTH = 4096;
const MAX_NAME_LENGTH = 200;
const MAX_LINE = 10_000_000;

/** The only refactoring the gesture asks for today. */
export type RefactorOperation = 'move-function';

/** The function picked up: its file (relative to the analysed folder), name and lines as the scene drew them. */
export interface RefactorSource {
    readonly path: string;
    readonly name: string;
    /** 1-based, inclusive. */
    readonly lineStart: number;
    readonly lineEnd: number;
}

/**
 * Where it was dropped: a file, and between which of its functions (the
 * floors the insertion bar stood between). `after` is the function below the
 * bar, `before` the one above it; both null when the scene showed no
 * functions there (the agent picks the place).
 */
export interface RefactorTarget {
    readonly path: string;
    readonly after: string | null;
    readonly before: string | null;
}

/** A proposal as the scene sends it. */
export interface RefactorProposalInput {
    readonly op: RefactorOperation;
    readonly source: RefactorSource;
    readonly target: RefactorTarget;
}

/** A proposal once the host took it: paths relative to the project folder, forward slashes. */
export interface RefactorProposal extends RefactorProposalInput {
    readonly id: string;
    /** The impact the person saw before confirming, when the host computed it. */
    readonly preview?: RefactorPreview | undefined;
}

/** A warning the preview raises; it does not stop the proposal. */
export type RefactorWarning =
    | { readonly kind: 'name-clash'; readonly detail: string }
    | { readonly kind: 'large'; readonly detail: string };

/** What the host found on disk before the person confirms. */
export interface RefactorPreview {
    /** Lines the function spans now (from disk, or the scene's span when they still match). */
    readonly lines: number;
    readonly sourceLanguage: string | null;
    readonly targetLanguage: string | null;
    /** Files other than the source that mention the function's name as a whole word. */
    readonly callerCount: number;
    /** Up to REFACTOR_MAX_NAMED_CALLERS of them, relative to the project folder. */
    readonly callers: readonly string[];
    /** True when the search stopped at its file cap (the count is a floor). */
    readonly callersCapped: boolean;
    readonly sourceLinesBefore: number;
    readonly sourceLinesAfter: number;
    readonly targetLinesBefore: number;
    readonly targetLinesAfter: number;
    readonly warnings: readonly RefactorWarning[];
}

/** Why the host would not take a proposal (shown in the scene). */
export type RefactorRefusal =
    | 'malformed'
    | 'not-local'
    | 'outside-project'
    | 'missing-file'
    | 'same-file'
    | 'stale'
    | 'cross-language';

const REFUSAL_TEXT: Readonly<Record<RefactorRefusal, string>> = {
    'malformed': 'The scene sent an incomplete request.',
    'not-local': 'Only the person on this computer can send a refactor to the agent.',
    'outside-project': 'Both files must be inside the analysed folder and the open project.',
    'missing-file': 'One of the files does not exist any more.',
    'same-file': 'Drop the function on another building (file).',
    'stale': 'The file changed since the scene was drawn: the function is not where the scene shows it. Let the scene refresh and try again.',
    'cross-language': 'The two files are in different languages: the function cannot simply move.',
};

/** The sentence the scene shows for a refusal. */
export function refactorRefusalText(reason: RefactorRefusal): string {
    return REFUSAL_TEXT[reason];
}

export function isRefactorRefusal(value: unknown): value is RefactorRefusal {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(REFUSAL_TEXT, value);
}

function cleanPath(value: unknown): string | null {
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH || value.includes('\0')) {
        return null;
    }
    return value;
}

function cleanName(value: unknown): string | null {
    if (typeof value !== 'string' || value.includes('\0')) {
        return null;
    }
    const name = value.replace(/\s+/g, ' ').trim();
    return name.length > 0 && name.length <= MAX_NAME_LENGTH ? name : null;
}

function cleanLine(value: unknown): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value < MAX_LINE ? value : null;
}

function toSource(value: unknown): RefactorSource | null {
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    const record = value as Record<string, unknown>;
    const path = cleanPath(record['path']);
    const name = cleanName(record['name']);
    const lineStart = cleanLine(record['lineStart']);
    const lineEnd = cleanLine(record['lineEnd']);
    if (!path || !name || lineStart === null || lineEnd === null || lineEnd < lineStart) {
        return null;
    }
    return { path, name, lineStart, lineEnd };
}

/** A function name, null when absent, undefined when malformed. */
function toAnchor(raw: unknown): string | null | undefined {
    return raw === null || raw === undefined ? null : cleanName(raw) ?? undefined;
}

function toTarget(value: unknown): RefactorTarget | null {
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    const record = value as Record<string, unknown>;
    const path = cleanPath(record['path']);
    const after = toAnchor(record['after']);
    const before = toAnchor(record['before']);
    return path && after !== undefined && before !== undefined ? { path, after, before } : null;
}

/** The proposal if `value` is a well-formed one from a scene, else null. */
export function toRefactorProposalInput(value: unknown): RefactorProposalInput | null {
    if (typeof value !== 'object' || value === null || (value as Record<string, unknown>)['op'] !== 'move-function') {
        return null;
    }
    const source = toSource((value as Record<string, unknown>)['source']);
    const target = toTarget((value as Record<string, unknown>)['target']);
    return source && target ? { op: 'move-function', source, target } : null;
}

/** Forward slashes, no leading './' or trailing slash. */
export function normalizeRefactorPath(path: string): string {
    return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
}

/**
 * The language family a file belongs to for a move: a JavaScript function may
 * go to a TypeScript file (and into a Vue component), a C one to C++, else
 * the language itself. Null for a file Code-XR does not know.
 */
export function languageFamilyOf(path: string): string | null {
    const language = getLanguageForFile(path)?.name ?? null;
    if (language === 'JavaScript' || language === 'TypeScript' || language === 'Vue') {
        return 'JavaScript/TypeScript';
    }
    if (language === 'C' || language === 'C++' || language === 'Objective-C') {
        return 'C/C++';
    }
    return language;
}

/** The language name the preview shows. */
export function languageNameOf(path: string): string | null {
    return getLanguageForFile(path)?.name ?? null;
}

/** True when a function of `sourcePath` may move to `targetPath` (same family, or a file Code-XR does not know on either side). */
export function sameLanguageFamily(sourcePath: string, targetPath: string): boolean {
    const a = languageFamilyOf(sourcePath);
    const b = languageFamilyOf(targetPath);
    return a === null || b === null || a === b;
}

/** "Move parseRows() to src/io/csv.ts": the chip's, the notification's and the card's title. */
export function refactorLabel(proposal: Pick<RefactorProposalInput, 'source' | 'target'>): string {
    return `Move ${proposal.source.name}() to ${normalizeRefactorPath(proposal.target.path)}`;
}

function placeText(target: RefactorTarget): string {
    if (target.after !== null && target.before !== null) {
        return `between ${codeSpan(target.after)} and ${codeSpan(target.before)}`;
    }
    if (target.after !== null) {
        return `after ${codeSpan(target.after)}`;
    }
    if (target.before !== null) {
        return `before ${codeSpan(target.before)}`;
    }
    return 'where it fits best in that file';
}

/** "after loadFile()" / "between a() and b()" for the card and the chip. */
export function refactorPlaceLabel(target: RefactorTarget): string {
    return placeText(target).replace(/`([^`]+)`/g, '$1()');
}

/**
 * The text the agent receives for one proposal. It names the function, where
 * it is, where it goes, what Code-XR found, and the limits of the request:
 * keep behaviour, update callers and imports, stop and explain rather than
 * break things, leave the change uncommitted for review.
 */
export function handsRefactorPrompt(proposal: RefactorProposalInput & { readonly preview?: RefactorPreview | undefined }): string {
    const source = normalizeRefactorPath(proposal.source.path);
    const target = normalizeRefactorPath(proposal.target.path);
    const preview = proposal.preview;
    const lines = [
        'Refactor requested from the Code-XR scene (the person picked up a function in the code city and dropped it on another file):',
        `move the function ${codeSpan(proposal.source.name)} from ${codeSpan(source)} (lines ${proposal.source.lineStart}-${proposal.source.lineEnd}) to ${codeSpan(target)}, ${placeText(proposal.target)}.`,
        '',
        '- Keep its behaviour and its name. Update every caller and every import or export it needs, in this file and in the others.',
    ];
    if (preview) {
        if (preview.callerCount > 0) {
            const named = preview.callers.map((file) => codeSpan(file)).join(', ');
            const more = preview.callerCount > preview.callers.length ? `, and ${preview.callerCount - preview.callers.length} more` : '';
            const count = preview.callersCapped ? `at least ${preview.callerCount}` : String(preview.callerCount);
            lines.push(`- Code-XR found ${count} other file${preview.callerCount === 1 ? '' : 's'} that mention ${codeSpan(proposal.source.name)}: ${named}${more}. Check each one; a mention is not always a call.`);
        } else {
            lines.push(`- Code-XR found no other file that mentions ${codeSpan(proposal.source.name)}${preview.callersCapped ? ' among the files it read' : ''}.`);
        }
        for (const warning of preview.warnings) {
            lines.push(`- Note: ${warning.detail}`);
        }
    }
    lines.push(
        '- If the move would create an import cycle, break a public API, or needs more than moving this function, stop and explain the problem instead of editing.',
        '- Make it one change I can review before anything else; do not commit.',
    );
    return lines.join('\n');
}

/** One entry of the `scene-refactor-markers` payload (paths relative to the scene's analysed folder). */
export interface RefactorMarker {
    readonly source: string;
    readonly name: string;
    readonly target: string;
}

/** The markers for `proposals` whose paths are relative to the same folder as the scene's. */
export function refactorMarkers(proposals: readonly RefactorProposalInput[]): RefactorMarker[] {
    return proposals.map((proposal) => ({
        source: normalizeRefactorPath(proposal.source.path),
        name: proposal.source.name,
        target: normalizeRefactorPath(proposal.target.path),
    }));
}

function sameMove(a: RefactorProposalInput, b: RefactorProposalInput): boolean {
    return normalizeRefactorPath(a.source.path) === normalizeRefactorPath(b.source.path) && a.source.name === b.source.name;
}

/**
 * Proposals waiting for the person (VS Code) or for the chat (IDE), oldest
 * first. A second proposal for the same function replaces the first: the
 * function can only go to one place.
 */
export class RefactorProposalCollection {
    private proposals: RefactorProposal[] = [];
    private nextId = 1;
    private readonly listeners = new Set<() => void>();
    private readonly idPrefix: string;

    constructor(idPrefix = 'scene-refactor') {
        this.idPrefix = idPrefix;
    }

    list(): readonly RefactorProposal[] {
        return this.proposals;
    }

    get size(): number {
        return this.proposals.length;
    }

    add(input: RefactorProposalInput, preview?: RefactorPreview): RefactorProposal {
        const proposal: RefactorProposal = {
            id: `${this.idPrefix}-${this.nextId++}`,
            op: input.op,
            source: { ...input.source, path: normalizeRefactorPath(input.source.path) },
            target: { ...input.target, path: normalizeRefactorPath(input.target.path) },
            ...(preview ? { preview } : {}),
        };
        this.proposals = [...this.proposals.filter((other) => !sameMove(other, proposal)), proposal];
        while (this.proposals.length > REFACTOR_MAX_PROPOSALS) {
            this.proposals = this.proposals.slice(1);
        }
        this.changed();
        return proposal;
    }

    remove(id: string): boolean {
        const before = this.proposals.length;
        this.proposals = this.proposals.filter((proposal) => proposal.id !== id);
        if (this.proposals.length === before) {
            return false;
        }
        this.changed();
        return true;
    }

    /** Takes every proposal out (sent, copied or discarded); returns them. */
    take(): RefactorProposal[] {
        const taken = this.proposals;
        this.proposals = [];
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

/** Several proposals as one prompt (VS Code's copy), numbered; '' for none. */
export function handsRefactorsPrompt(proposals: readonly (RefactorProposalInput & { readonly preview?: RefactorPreview | undefined })[]): string {
    if (proposals.length <= 1) {
        return proposals.length ? handsRefactorPrompt(proposals[0]!) : '';
    }
    return [
        `${proposals.length} refactors requested from the Code-XR scene. Do them one at a time, in this order, and stop at the first one that cannot be done cleanly.`,
        ...proposals.map((proposal, index) => `\n## ${index + 1}. ${refactorLabel(proposal)}\n\n${handsRefactorPrompt(proposal)}`),
    ].join('\n');
}
