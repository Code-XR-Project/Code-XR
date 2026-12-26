import fs from 'node:fs';
import path from 'node:path';
import {
    cleanTerminalOutput, CONTEXT_BUDGET_CHARS, contextMentionLabel, type ContextMentionKind,
} from '@codexr/core/agent-prompts/contextMentions';
import {
    expandPrompt, matchPromptCommand, MAX_PROMPT_FILE_CHARS, MAX_PROMPT_FILES, mergePromptLibrary, parsePromptFile, PROMPT_LIBRARY_DIR,
    type PromptPlaceholder, type PromptTemplate,
} from '@codexr/core/agent-prompts/promptLibrary';
import type { PromptCommandView } from '../../shared/agentSession.ts';
import { ANALYSIS_QUERIES, NO_ANALYSIS } from '../agents/tools/analysisQueries.ts';
import type { GitRunner } from '../git/gitRunner.ts';
import { errorText } from '../../shared/errorText.ts';

/**
 * #522 (O20) and #528 (O26): the main-process half of a chat's live context.
 * The `@hotspots`, `@metrics:<file>` and `@diff` mentions and the prompt
 * library's `{{hotspots}}` / `{{diff}}` placeholders are resolved here, from
 * the analysis the window has open and from git; `@problems` and `@terminal`
 * arrive as the window's snapshots and are only cleaned here. Parsing,
 * formatting and the size cap are the core's (`agent-prompts/`), shared with
 * the VS Code extension; this file is the IDE's sources behind them, injected
 * into the chat service so the tests use fakes.
 */

/** Where the live data comes from. Each method answers text or throws a readable Error. */
export interface ContextSources {
    /** The project's top files by complexity, from the analysis open on `root`. */
    hotspots(root: string): Promise<string>;
    /** One file's (or folder's) metrics, from the analysis open on `root`. */
    metrics(root: string, file: string): Promise<string>;
    /** The uncommitted changes of the folder the agent works in. */
    diff(workRoot: string): Promise<string>;
}

/** The two folders a chat has: its project (the analysis follows it) and the one its agent works in (a worktree, AF12). */
export interface ContextRoots {
    readonly root: string;
    readonly workRoot: string;
}

const MAX_DIFF_CHARS = 100_000;
const HOTSPOT_LIMIT = 10;

/**
 * The IDE's sources: the analysis queries the agents' Code-XR tools use
 * (AF10), over the static folder of the window that has the project open,
 * and git in the chat's folder.
 */
export function ideContextSources(analysisDir: (root: string) => string | null, git: GitRunner): ContextSources {
    const query = async (name: string, root: string, args: Record<string, unknown>): Promise<string> => {
        const dir = analysisDir(root);
        if (!dir) {
            throw new Error(NO_ANALYSIS);
        }
        const found = ANALYSIS_QUERIES.find((candidate) => candidate.name === name);
        if (!found) {
            throw new Error(`Unknown analysis query ${name}.`);
        }
        return found.run(args, dir);
    };
    return {
        hotspots: (root) => query('get_hotspots', root, { limit: HOTSPOT_LIMIT }),
        metrics: (root, file) => query('get_metrics', root, { path: file }),
        diff: async (workRoot) => gitDiff(git, workRoot),
    };
}

/** `git diff HEAD` plus the names of untracked files; a repository without commits diffs the index. */
export async function gitDiff(git: GitRunner, cwd: string): Promise<string> {
    const flags = ['--no-ext-diff', '--no-textconv', '--no-color'];
    // #537: only a repository without commits diffs the index. A `diff HEAD` that fails for
    // another reason (a timeout, a diff past the runner's output cap) says so, instead of
    // quietly sending the staged changes alone, or claiming there is no repository.
    const hasHead = await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD']).then(() => true, () => false);
    let diff: string;
    if (hasHead) {
        diff = (await git(cwd, ['diff', ...flags, 'HEAD', '--'])).stdout;
    } else {
        try {
            diff = (await git(cwd, ['diff', ...flags, '--cached', '--'])).stdout;
        } catch {
            throw new Error('The project is not a Git repository, so it has no diff.');
        }
    }
    const untracked = (await git(cwd, ['ls-files', '--others', '--exclude-standard']).catch(() => ({ stdout: '' }))).stdout
        .split(/\r?\n/).filter(Boolean);
    const parts: string[] = [];
    if (diff.trim()) {
        parts.push(diff.length > MAX_DIFF_CHARS ? `${diff.slice(0, MAX_DIFF_CHARS)}\n... (diff cut at ${MAX_DIFF_CHARS / 1000}k characters)` : diff.trimEnd());
    }
    if (untracked.length) {
        parts.push(`Untracked files:\n${untracked.slice(0, 200).map((file) => `  ${file}`).join('\n')}${untracked.length > 200 ? `\n  ... and ${untracked.length - 200} more` : ''}`);
    }
    return parts.length ? parts.join('\n\n') : 'No uncommitted changes.';
}

/** One context mention as the attachment the window sent, checked. */
export interface ContextRequest {
    readonly context: ContextMentionKind;
    readonly path?: string;
    /** `problems` / `terminal`: the window's snapshot. */
    readonly text?: string;
}

/**
 * One mention's `{ label, body }`, never throwing: a source that fails (no
 * analysis open, no git) becomes a body saying why, so the message still goes
 * and the agent knows what it lacks.
 */
export async function resolveContext(request: ContextRequest, roots: ContextRoots, sources: ContextSources | undefined): Promise<{ readonly label: string; readonly body: string }> {
    const label = contextMentionLabel(request.context === 'metrics' ? { kind: 'metrics', argument: request.path ?? '' } : { kind: request.context });
    try {
        switch (request.context) {
            case 'problems':
                return { label, body: (request.text ?? '').trim() || 'No problems are reported.' };
            case 'terminal':
                return { label, body: cleanTerminalOutput(request.text ?? '') };
            case 'hotspots':
            case 'metrics':
            case 'diff': {
                if (!sources) {
                    throw new Error('Live context is not available here.');
                }
                const body = request.context === 'hotspots'
                    ? await sources.hotspots(roots.root)
                    : request.context === 'diff' ? await sources.diff(roots.workRoot) : await sources.metrics(roots.root, request.path ?? '');
                return { label, body };
            }
        }
    } catch (error) {
        return { label, body: `(unavailable: ${errorText(error)})` };
    }
}

// ---- Prompt library (#528) ----------------------------------------------------

/** The project's `.codexr/prompts/*.md` (unreadable or invalid files are skipped), merged with the built-in prompts. */
export async function readPromptLibrary(root: string): Promise<PromptTemplate[]> {
    const dir = path.join(root, ...PROMPT_LIBRARY_DIR.split('/'));
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    const project: PromptTemplate[] = [];
    for (const entry of entries.filter((candidate) => candidate.isFile() && /\.md$/i.test(candidate.name)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_PROMPT_FILES)) {
        const file = path.join(dir, entry.name);
        const stat = await fs.promises.stat(file).catch(() => null);
        if (!stat || stat.size > MAX_PROMPT_FILE_CHARS * 4) {
            continue;
        }
        const text = await fs.promises.readFile(file, 'utf8').catch(() => null);
        const parsed = text === null ? null : parsePromptFile(`${PROMPT_LIBRARY_DIR}/${entry.name}`, text);
        if (parsed) {
            project.push(parsed);
        }
    }
    return mergePromptLibrary(project);
}

export function promptCommandViews(prompts: readonly PromptTemplate[]): PromptCommandView[] {
    return prompts.map((prompt) => ({ name: prompt.name, description: prompt.description, source: prompt.source, placeholders: prompt.placeholders }));
}

/** What the window sent for the placeholders it holds (the editor, the Problems panel). */
export interface PlaceholderSnapshots {
    readonly selection?: string;
    readonly file?: string;
    readonly problems?: string;
}

/**
 * The message as the agent receives it: a library command (`/name input`)
 * expanded with live values, or the text unchanged when it runs none.
 * `hotspots` and `diff` come from `sources`; the rest from the window's
 * snapshots. Every value together stays within the context budget.
 */
export async function expandLibraryCommand(
    text: string,
    prompts: readonly PromptTemplate[],
    agentCommands: readonly string[],
    roots: ContextRoots,
    sources: ContextSources | undefined,
    snapshots: PlaceholderSnapshots,
): Promise<{ readonly text: string; readonly prompt: PromptTemplate | null }> {
    const match = matchPromptCommand(text, prompts, agentCommands);
    if (!match) {
        return { text, prompt: null };
    }
    const share = Math.floor(CONTEXT_BUDGET_CHARS / Math.max(1, match.prompt.placeholders.length));
    const values: Partial<Record<PromptPlaceholder, string>> = {};
    for (const placeholder of match.prompt.placeholders) {
        let value: string | undefined;
        if (placeholder === 'hotspots' || placeholder === 'diff') {
            const resolved = await resolveContext({ context: placeholder }, roots, sources);
            value = resolved.body;
        } else {
            value = snapshots[placeholder];
        }
        if (value !== undefined) {
            values[placeholder] = value.length > share ? `${value.slice(0, share)}\n... (truncated to fit the context budget)` : value;
        }
    }
    return { text: expandPrompt(match.prompt, values, match.input), prompt: match.prompt };
}
