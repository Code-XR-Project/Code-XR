import * as fs from 'fs';
import * as path from 'path';
import { getHost } from '../../host/hostRegistry';
import { getActiveServerRegistry } from '../registry/activeServerRegistry';
import { getLogger } from '../../../platform/logging/sink';
import {
    REFACTOR_ADDED_MESSAGE, REFACTOR_MAX_NAMED_CALLERS, REFACTOR_PREVIEW_RESULT_MESSAGE, REFACTOR_REFUSED_MESSAGE,
    RefactorProposalCollection, normalizeRefactorPath, refactorRefusalText, toRefactorProposalInput,
    type RefactorMarker, type RefactorPreview, type RefactorProposal, type RefactorProposalInput, type RefactorRefusal, type RefactorWarning,
} from '../../agent-prompts/handsRefactor';
import { placeSceneNote, type SceneNotePlace } from './sceneNotes';
import { scenePathOf } from './sceneReveal';
import type { OpenInEditorSender } from './editorNavigation';
import { getLanguageForFile } from '../../analysis/languages/languageMetadata';

const logger = getLogger('HANDS_REFACTOR');

/**
 * Refactor with your hands (epic #1015, HR1 #1016): the server's side, shared
 * by every host. The pure contract (shape, prompt, collection) is
 * core/agent-prompts/handsRefactor.ts; this module touches the disk.
 *
 * - `scene-refactor-preview`: the scene asks what a move would do. The paths
 *   are placed like a scene note's (inside the analysed folder and an open
 *   workspace folder, also after following links) and the preview is read
 *   from the files: the function still where the scene drew it, the
 *   languages, the files that mention its name, line counts.
 * - `scene-refactor`: the person pressed "Send to agent". The same checks,
 *   then the proposal waits in `pendingRefactors()` until the host sends it
 *   to the agent (IDE) or copies it (VS Code).
 * - `showRefactorMarkers` tells the scenes which proposals are waiting.
 *
 * Only a peer on this machine may do either, never a guest through a tunnel
 * or the LAN: a proposal becomes a prompt that leads an agent to edit code.
 */

/** Folders never searched for callers. */
const SKIPPED_FOLDERS = new Set([
    'node_modules', '.git', '.hg', '.svn', 'dist', 'out', 'build', 'target', 'vendor', 'coverage',
    '.venv', 'venv', 'env', '__pycache__', '.mypy_cache', '.pytest_cache', '.tox', '.next', '.nuxt',
    '.gradle', '.idea', '.vscode-test', 'bin', 'obj', '.dart_tool', 'Pods',
]);
/** The caller search reads at most this many files... */
export const CALLER_SEARCH_MAX_FILES = 4000;
/** ...of at most this size each. */
/** Files read at once by the caller search. */
const CALLER_SEARCH_PARALLEL = 16;
const CALLER_SEARCH_MAX_BYTES = 1_000_000;
/** A function longer than this gets a "large" warning. */
const LARGE_FUNCTION_LINES = 150;
/** The function's name must appear in this many lines from its first one (decorators, a wrapped signature). */
const NAME_WINDOW = 4;

/** A proposal's two files on disk. */
export interface RefactorPlaces {
    readonly source: SceneNotePlace;
    readonly target: SceneNotePlace;
    /** The workspace folder holding both (callers are searched there). */
    readonly workspaceRoot: string;
}

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

/** A whole-word matcher for a function name (names may hold `$` or `.`, so not `\b` alone). */
export function nameMatcher(name: string): RegExp {
    const simple = name.split('.').pop() ?? name;
    return new RegExp(`(^|[^A-Za-z0-9_$])${escapeRegExp(simple)}(?![A-Za-z0-9_$])`);
}

function lineCount(text: string): number {
    if (text === '') {
        return 0;
    }
    const lines = text.split(/\r\n|\r|\n/);
    return lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
}

function workspaceFolderOf(workspaceFolders: readonly string[], absolutePath: string): string | null {
    const real = (() => {
        try {
            return fs.realpathSync(absolutePath);
        } catch {
            return path.resolve(absolutePath);
        }
    })();
    for (const folder of workspaceFolders) {
        let root: string;
        try {
            root = fs.realpathSync(folder);
        } catch {
            root = path.resolve(folder);
        }
        const relative = path.relative(root, real);
        if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
            return root;
        }
    }
    return null;
}

/** Why a proposal's paths could not be placed: outside the analysed folder (said first, never looked up), else a missing file. */
function unplacedReason(analysisRoot: string, input: RefactorProposalInput): 'outside-project' | 'missing-file' {
    const paths = [input.source.path, input.target.path].map((requested) => path.resolve(analysisRoot, requested));
    const inside = (file: string): boolean => {
        const relative = path.relative(path.resolve(analysisRoot), file);
        return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
    };
    if (!paths.every(inside)) {
        return 'outside-project';
    }
    return paths.every((file) => fs.existsSync(file)) ? 'outside-project' : 'missing-file';
}

/**
 * Places both files of a proposal, or says why not. Paths in `input` are as
 * the scene names them: relative to the analysed folder (or absolute).
 */
export function placeRefactor(analysisRoot: string, workspaceFolders: readonly string[], input: RefactorProposalInput): RefactorPlaces | RefactorRefusal {
    const source = placeSceneNote(analysisRoot, workspaceFolders, 'file', input.source.path);
    const target = placeSceneNote(analysisRoot, workspaceFolders, 'file', input.target.path);
    if (!source || !target) {
        return unplacedReason(analysisRoot, input);
    }
    const workspaceRoot = workspaceFolderOf(workspaceFolders, source.absolutePath);
    if (!workspaceRoot || workspaceFolderOf(workspaceFolders, target.absolutePath) !== workspaceRoot) {
        return 'outside-project';
    }
    if (path.resolve(source.absolutePath) === path.resolve(target.absolutePath) || source.workspacePath === target.workspacePath) {
        return 'same-file';
    }
    if (!sameLanguageFamily(source.workspacePath, target.workspacePath)) {
        return 'cross-language';
    }
    return { source, target, workspaceRoot };
}

/**
 * True when `line` defines `name` rather than using it: before the name there
 * are only keywords, modifiers and types (`export async function`, `def`,
 * `public static List<String>`, `const name =`), never an `=`, a `(` or a `,`
 * that would make it a call or an argument. A Go method's receiver
 * (`func (r *Reader) name(`) is the one parenthesis allowed.
 */
export function definesName(line: string, name: string): boolean {
    const simple = name.split('.').pop() ?? name;
    const match = nameMatcher(simple).exec(line);
    if (!match) {
        return false;
    }
    const before = line.slice(0, match.index + match[1]!.length).replace(/^\s*func\s*\([^()]*\)/, 'func');
    return !/[=(,;{}"'`]|\breturn\b|\bnew\b|\bawait\b/.test(before);
}

/** True when the function is defined on one of its first lines in `text` (the scene's span still matches the file). */
export function functionStillAt(text: string, name: string, lineStart: number): boolean {
    const lines = text.split(/\r\n|\r|\n/);
    for (let line = lineStart; line < lineStart + NAME_WINDOW && line <= lines.length; line++) {
        if (definesName(lines[line - 1] ?? '', name)) {
            return true;
        }
    }
    return false;
}

/** Files of a known language under `root`, skipping build output and dependency folders. */
async function* sourceFiles(root: string, budget: { left: number }): AsyncGenerator<string> {
    const queue = [root];
    while (queue.length) {
        const folder = queue.shift()!;
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(folder, { withFileTypes: true });
        } catch {
            continue;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            const full = path.join(folder, entry.name);
            if (entry.isDirectory()) {
                if (!SKIPPED_FOLDERS.has(entry.name) && !entry.name.startsWith('.')) {
                    queue.push(full);
                }
            } else if (entry.isFile() && getLanguageForFile(entry.name)) {
                if (budget.left <= 0) {
                    return;
                }
                budget.left--;
                yield full;
            }
        }
    }
}

/** Whether one file mentions the name; a file too big, vanished or unreadable does not. */
async function mentions(file: string, matcher: RegExp): Promise<boolean> {
    try {
        const stat = await fs.promises.stat(file);
        if (stat.size > CALLER_SEARCH_MAX_BYTES) {
            return false;
        }
        return matcher.test(await fs.promises.readFile(file, 'utf8'));
    } catch {
        return false;
    }
}

/** The files under `root` other than `exclude` that mention `name` (whole word), relative to `root`. */
export async function findMentions(root: string, name: string, exclude: readonly string[], maxFiles = CALLER_SEARCH_MAX_FILES): Promise<{ files: string[]; capped: boolean }> {
    const matcher = nameMatcher(name);
    // Compared relative to the root, through real paths: a temp or symlinked
    // folder (/var -> /private/var on macOS) names the same file two ways.
    const real = (file: string): string => {
        try {
            return fs.realpathSync(file);
        } catch {
            return path.resolve(file);
        }
    };
    const realRoot = real(root);
    const skip = new Set(exclude.map((file) => path.relative(realRoot, real(file))));
    const budget = { left: maxFiles };
    const candidates: string[] = [];
    for await (const file of sourceFiles(root, budget)) {
        if (!skip.has(path.relative(root, file))) {
            candidates.push(file);
        }
    }
    // Read a few files at a time: the walk is cheap, the reads are the cost,
    // and the order of the answer stays the walk's (slot per candidate).
    const hits: boolean[] = new Array(candidates.length).fill(false);
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < candidates.length) {
            const index = next++;
            hits[index] = await mentions(candidates[index], matcher);
        }
    };
    await Promise.all(Array.from({ length: Math.min(CALLER_SEARCH_PARALLEL, candidates.length) }, worker));
    const files = candidates.filter((_, index) => hits[index]).map((file) => path.relative(root, file).split(path.sep).join('/'));
    return { files, capped: budget.left <= 0 };
}

/**
 * The impact preview of a placed proposal, read from disk; 'stale' when the
 * function is not on the lines the scene drew it at.
 */
export async function handsRefactorPreview(input: RefactorProposalInput, places: RefactorPlaces, maxFiles = CALLER_SEARCH_MAX_FILES): Promise<RefactorPreview | 'stale' | 'missing-file'> {
    let sourceText: string;
    let targetText: string;
    try {
        [sourceText, targetText] = await Promise.all([
            fs.promises.readFile(places.source.absolutePath, 'utf8'),
            fs.promises.readFile(places.target.absolutePath, 'utf8'),
        ]);
    } catch {
        return 'missing-file';
    }
    const { name, lineStart, lineEnd } = input.source;
    const sourceLinesBefore = lineCount(sourceText);
    if (lineStart > sourceLinesBefore || !functionStillAt(sourceText, name, lineStart)) {
        return 'stale';
    }
    const lines = Math.min(lineEnd, sourceLinesBefore) - lineStart + 1;
    const targetLinesBefore = lineCount(targetText);
    const warnings: RefactorWarning[] = [];
    if (nameMatcher(name).test(targetText)) {
        warnings.push({ kind: 'name-clash', detail: `${places.target.workspacePath} already mentions ${name} (an import of it, or another function with that name).` });
    }
    if (lines > LARGE_FUNCTION_LINES) {
        warnings.push({ kind: 'large', detail: `${name} is ${lines} lines long; consider splitting it before or after the move.` });
    }
    const mentions = await findMentions(places.workspaceRoot, name, [places.source.absolutePath, places.target.absolutePath], maxFiles);
    // The target is a caller too when it mentions the name: it is not counted
    // as one (the clash warning says so), the rest of the project is.
    return {
        lines,
        sourceLanguage: languageNameOf(places.source.workspacePath),
        targetLanguage: languageNameOf(places.target.workspacePath),
        callerCount: mentions.files.length,
        callers: mentions.files.slice(0, REFACTOR_MAX_NAMED_CALLERS),
        callersCapped: mentions.capped,
        sourceLinesBefore,
        sourceLinesAfter: Math.max(0, sourceLinesBefore - lines),
        targetLinesBefore,
        targetLinesAfter: targetLinesBefore + lines + (targetLinesBefore > 0 ? 1 : 0),
        warnings,
    };
}

/** A proposal with its paths made relative to the workspace folder (what the agent and the host see). */
export function workspaceProposal(input: RefactorProposalInput, places: RefactorPlaces): RefactorProposalInput {
    return {
        op: input.op,
        source: { ...input.source, path: places.source.workspacePath },
        target: { ...input.target, path: places.target.workspacePath },
    };
}

/** The outcome of checking a proposal from a scene: placed and previewed, or refused. */
export type CheckedRefactor =
    | { readonly ok: true; readonly proposal: RefactorProposalInput; readonly preview: RefactorPreview; readonly places: RefactorPlaces }
    | { readonly ok: false; readonly reason: RefactorRefusal };

/** Validates, places and previews `payload` for a scene whose analysed folder is `analysisRoot`. */
export async function checkSceneRefactor(local: boolean, payload: unknown, analysisRoot: string | null, workspaceFolders: readonly string[], maxFiles = CALLER_SEARCH_MAX_FILES): Promise<CheckedRefactor> {
    if (!local) {
        return { ok: false, reason: 'not-local' };
    }
    const input = toRefactorProposalInput(payload);
    if (!input || analysisRoot === null) {
        return { ok: false, reason: 'malformed' };
    }
    const places = placeRefactor(analysisRoot, workspaceFolders, input);
    if (typeof places === 'string') {
        return { ok: false, reason: places };
    }
    const preview = await handsRefactorPreview(input, places, maxFiles);
    if (typeof preview === 'string') {
        return { ok: false, reason: preview };
    }
    return { ok: true, proposal: workspaceProposal(input, places), preview, places };
}

/** The proposals waiting in this process, with where each file is on disk (for the markers). */
export class PendingRefactors {
    readonly proposals = new RefactorProposalCollection();
    /**
     * Whether the scenes' markers follow these proposals (VS Code). A host
     * that hands them on and marks them itself (the Code-XR IDE) turns it off.
     */
    markersFollowProposals = true;
    private readonly places = new Map<string, { source: string; target: string }>();

    constructor() {
        this.proposals.onDidChange(() => {
            const ids = new Set(this.proposals.list().map((proposal) => proposal.id));
            for (const id of [...this.places.keys()]) {
                if (!ids.has(id)) {
                    this.places.delete(id);
                }
            }
            if (this.markersFollowProposals) {
                showRefactorMarkers(this.markerEntries());
            }
        });
    }

    add(input: RefactorProposalInput, preview: RefactorPreview, places: RefactorPlaces): RefactorProposal {
        // The change listener ran before the place was known: the markers follow now.
        const proposal = this.proposals.add(input, preview);
        this.places.set(proposal.id, { source: places.source.absolutePath, target: places.target.absolutePath });
        if (this.markersFollowProposals) {
            showRefactorMarkers(this.markerEntries());
        }
        return proposal;
    }

    /** Takes every proposal out with where its files are on disk (the IDE routes each to its window). */
    takeWithPlaces(): { proposal: RefactorProposal; source: string; target: string }[] {
        const placed = this.proposals.list()
            .map((proposal) => ({ proposal, ...(this.places.get(proposal.id) ?? { source: '', target: '' }) }))
            .filter((entry) => entry.source !== '');
        this.proposals.take();
        return placed;
    }

    /** The waiting proposals as absolute paths, for `showRefactorMarkers`. */
    markerEntries(): AbsoluteRefactorMarker[] {
        return this.proposals.list().flatMap((proposal) => {
            const place = this.places.get(proposal.id);
            return place ? [{ source: place.source, name: proposal.source.name, target: place.target }] : [];
        });
    }
}

let pending: PendingRefactors | null = null;

/** The process's waiting proposals (created on first use). */
export function pendingRefactors(): PendingRefactors {
    pending ??= new PendingRefactors();
    return pending;
}

/** A marker with absolute paths; each scene gets the ones under its analysed folder. */
export interface AbsoluteRefactorMarker {
    readonly source: string;
    readonly name: string;
    readonly target: string;
}

/** The `scene-refactor-markers` payload for a scene whose analysed folder is `analysisRoot`. */
export function refactorMarkersPayload(analysisRoot: string, entries: readonly AbsoluteRefactorMarker[]): { items: RefactorMarker[] } {
    const items: RefactorMarker[] = [];
    for (const entry of entries) {
        const source = scenePathOf(analysisRoot, entry.source);
        const target = scenePathOf(analysisRoot, entry.target);
        if (source !== null && target !== null) {
            items.push({ source: normalizeRefactorPath(source), name: entry.name, target: normalizeRefactorPath(target) });
        }
    }
    return { items };
}

/**
 * Tells the running scenes which proposals are waiting (an empty list clears
 * them). Returns how many scenes were told; the IDE names its window's in `serverIds`.
 */
export function showRefactorMarkers(entries: readonly AbsoluteRefactorMarker[], serverIds?: readonly string[]): number {
    let told = 0;
    for (const server of getActiveServerRegistry().getServersByStatus('running')) {
        if ((!serverIds || serverIds.includes(server.id)) && server.serverInstance?.showRefactorMarkers?.(entries)) {
            told++;
        }
    }
    return told;
}

function refusal(sender: OpenInEditorSender, type: string, reason: RefactorRefusal, extra: Record<string, unknown> = {}): void {
    sender.send({ type, payload: { ...extra, ok: false, reason, message: refactorRefusalText(reason) } });
}

function requestIdOf(payload: unknown): string {
    const id = (payload as { requestId?: unknown } | null)?.requestId;
    return typeof id === 'string' && id.length <= 80 ? id : '';
}

function proposalOf(payload: unknown): unknown {
    return (payload as { proposal?: unknown } | null)?.proposal;
}

/** Answers `scene-refactor-preview` with `scene-refactor-preview-result`. */
export async function handleRefactorPreviewMessage(sender: OpenInEditorSender, payload: unknown, analysisRoot: string | null): Promise<boolean> {
    const requestId = requestIdOf(payload);
    const checked = await checkSceneRefactor(sender.local, proposalOf(payload), analysisRoot, getHost().workspaceFolders());
    if (!checked.ok) {
        logger.info(`refactor preview refused: ${checked.reason}`);
        refusal(sender, REFACTOR_PREVIEW_RESULT_MESSAGE, checked.reason, { requestId });
        return true;
    }
    sender.send({ type: REFACTOR_PREVIEW_RESULT_MESSAGE, payload: { requestId, ok: true, preview: checked.preview } });
    return true;
}

/** Answers `scene-refactor`: the proposal waits for the host, or is refused. */
export async function handleRefactorProposeMessage(sender: OpenInEditorSender, payload: unknown, analysisRoot: string | null): Promise<boolean> {
    const checked = await checkSceneRefactor(sender.local, proposalOf(payload), analysisRoot, getHost().workspaceFolders());
    if (!checked.ok) {
        logger.warn(`scene-refactor refused: ${checked.reason}`);
        refusal(sender, REFACTOR_REFUSED_MESSAGE, checked.reason);
        return true;
    }
    const proposal = pendingRefactors().add(checked.proposal, checked.preview, checked.places);
    sender.send({ type: REFACTOR_ADDED_MESSAGE, payload: { id: proposal.id } });
    return true;
}
