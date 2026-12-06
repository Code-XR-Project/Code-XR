/**
 * #536 (O33): the pure part of the VS Code adapters for "Ask agent" (#514)
 * and the prompt library (#528). Everything here only calls the shared core
 * (core/agent-prompts, core/metrics) that the Code-XR IDE uses too; it adds
 * what is specific to this host's commands: reading their arguments, mapping
 * a file to the analysed root and fitting the library's placeholder values.
 *
 * No `vscode` import, so test/ai_agents runs it in Node.
 */

import * as path from 'path';
import {
    DEFAULT_HOTSPOT_INTENT, codeSpan, functionAtLine, hotspotPrompt, hotspotTarget, isHotspotIntent, topHotspot, topHotspots,
    type HotspotIntent, type HotspotTarget,
} from '../../../core/agent-prompts/hotspotPrompt';
import { MAX_NEXT_PROMPTS, nextPromptLabel, nextPromptSuggestions } from '../../../core/agent-prompts/nextPrompts';
import { CONTEXT_BUDGET_CHARS } from '../../../core/agent-prompts/contextMentions';
import {
    MAX_PROMPT_FILES, PROMPT_LIBRARY_DIR, expandPrompt, mergePromptLibrary, parsePromptFile,
    type PromptPlaceholder, type PromptTemplate,
} from '../../../core/agent-prompts/promptLibrary';
import type { FileFunctionMetrics, FunctionMetricsSnapshot, MetricThresholds } from '../../../core/metrics/functionMetrics';

/** What the metric checks of this window measured, and the Problems limits. */
export interface MeasuredFunctions {
    readonly snapshot: FunctionMetricsSnapshot | null;
    readonly thresholds: MetricThresholds;
}

/** A drafted prompt and the function it is about. */
export interface AskAgentDraft {
    readonly target: HotspotTarget;
    readonly text: string;
}

/** The arguments `codeXR.agents.askAboutFunction` accepts from a CodeLens or a code action. */
export interface AskAboutFunctionArgs {
    /** The document's URI, as a string. */
    readonly uri?: string;
    /** 1-based. */
    readonly line?: number;
    readonly intent?: HotspotIntent;
}

/**
 * Reads the command's positional arguments `(uri, line, intent)`. A menu
 * passes the clicked resource (a Uri object) instead: it is ignored, so the
 * command falls back to the active editor's cursor.
 */
export function parseAskAboutFunctionArgs(args: readonly unknown[]): AskAboutFunctionArgs {
    const [uri, line, intent] = args;
    return {
        uri: typeof uri === 'string' && uri.length > 0 ? uri : undefined,
        line: typeof line === 'number' && Number.isInteger(line) && line >= 1 ? line : undefined,
        intent: isHotspotIntent(intent) ? intent : undefined,
    };
}

/** A file under the analysed root as the snapshot names it (forward slashes), or null outside it. */
export function relativeToRoot(root: string, filePath: string): string | null {
    const relative = path.relative(root, filePath);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        return null;
    }
    return relative.split(path.sep).join('/');
}

function filesOf(measured: MeasuredFunctions): readonly FileFunctionMetrics[] {
    return measured.snapshot?.files ?? [];
}

/** The draft about the measured function holding `line` of `relativePath` (the innermost), or null. */
export function draftForLine(measured: MeasuredFunctions, relativePath: string, line: number, intent: HotspotIntent = DEFAULT_HOTSPOT_INTENT): AskAgentDraft | null {
    const file = filesOf(measured).find((candidate) => candidate.path === relativePath);
    const fn = file ? functionAtLine(file.functions, line) : null;
    if (!file || !fn) {
        return null;
    }
    const target = hotspotTarget(file.path, fn);
    return { target, text: hotspotPrompt(target, intent, measured.thresholds) };
}

/** The draft about the project's top hotspot, or null before any measurement. */
export function draftForTopHotspot(measured: MeasuredFunctions, intent: HotspotIntent = DEFAULT_HOTSPOT_INTENT): AskAgentDraft | null {
    const target = topHotspot(filesOf(measured));
    return target ? { target, text: hotspotPrompt(target, intent, measured.thresholds) } : null;
}

/** #586: one entry of "Suggest next prompts": what the QuickPick shows and the draft it opens. */
export interface NextPromptDraft {
    readonly label: string;
    readonly target: HotspotTarget;
    /** True when the function is in the active editor's file. */
    readonly inActiveFile: boolean;
    readonly text: string;
}

/**
 * #586 (D2): the core's next-prompt suggestions for this window. The
 * extension sees no agent turns, so they come from the measured hotspots:
 * the active file's first (`activeRelative`, relative to the analysed root),
 * then the project's. Empty before any measurement.
 */
export function nextPromptDrafts(measured: MeasuredFunctions, activeRelative: string | null = null, limit = MAX_NEXT_PROMPTS + 1): NextPromptDraft[] {
    const files = filesOf(measured);
    const active = activeRelative === null ? [] : topHotspots(files.filter((file) => file.path === activeRelative), limit);
    const hotspots = [...active, ...topHotspots(files, limit)];
    return nextPromptSuggestions({ kind: 'hotspots', hotspots, thresholds: measured.thresholds }, limit).map((suggestion) => ({
        label: nextPromptLabel(suggestion),
        target: suggestion.target,
        inActiveFile: suggestion.target.path === activeRelative,
        text: suggestion.prompt,
    }));
}

/** The `.md` entries of the library folder to read, by name, at most MAX_PROMPT_FILES. */
export function promptFileNames(entries: readonly { readonly name: string; readonly isFile: boolean }[]): string[] {
    return entries
        .filter((entry) => entry.isFile && /\.md$/i.test(entry.name))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b))
        .slice(0, MAX_PROMPT_FILES);
}

/** The library: the core's built-in prompts merged with the project's readable files (`name` -> text). */
export function promptLibraryFrom(files: readonly { readonly name: string; readonly text: string }[]): PromptTemplate[] {
    const project = files
        .map((file) => parsePromptFile(`${PROMPT_LIBRARY_DIR}/${file.name}`, file.text))
        .filter((prompt): prompt is PromptTemplate => prompt !== null);
    return mergePromptLibrary(project);
}

/** `{{selection}}`: where the text is and the text itself, fenced so backticks inside survive. */
export function selectionValue(relativePath: string, startLine: number, endLine: number, text: string): string {
    if (!text.trim()) {
        return '';
    }
    const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    const lines = endLine > startLine ? `lines ${startLine}-${endLine}` : `line ${startLine}`;
    return `${codeSpan(relativePath)} (${lines}):\n${fence}\n${text.replace(/\r\n?/g, '\n')}\n${fence}`;
}

const TRUNCATED = '\n... (truncated to fit the context budget)';

/**
 * The prompt with its placeholders filled: every value together stays within
 * the core's context budget (each placeholder gets an equal share, a longer
 * value is cut with a note), then the core expands it.
 */
export function expandLibraryPrompt(prompt: PromptTemplate, values: Partial<Record<PromptPlaceholder, string>>, input = '', budget = CONTEXT_BUDGET_CHARS): string {
    const share = Math.floor(budget / Math.max(1, prompt.placeholders.length));
    const fitted: Partial<Record<PromptPlaceholder, string>> = {};
    for (const placeholder of prompt.placeholders) {
        const value = values[placeholder];
        if (value !== undefined) {
            fitted[placeholder] = value.length > share ? `${value.slice(0, share)}${TRUNCATED}` : value;
        }
    }
    return expandPrompt(prompt, fitted, input);
}
