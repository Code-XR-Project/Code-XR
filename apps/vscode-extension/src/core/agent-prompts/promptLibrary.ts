/**
 * #528 (O26): the prompt library. A team keeps prompts in
 * `.codexr/prompts/*.md`, each a Markdown file with a small front-matter
 * (`name`, `description`); a chat offers them as slash commands, and the
 * placeholders (`{{hotspots}}`, `{{selection}}`, `{{problems}}`, `{{diff}}`,
 * `{{file}}`) are filled from the live analysis and editor just before the
 * message goes to the agent. Two prompts ship built in.
 *
 * Pure and host-neutral on purpose: no `vscode`, no Node, no DOM and no
 * runtime imports. The host reads the files and resolves each placeholder
 * its own way (the IDE reuses its `@` mention resolvers, #522); this module
 * parses, matches and expands.
 */

/** The live values a prompt may ask for. */
export type PromptPlaceholder = 'hotspots' | 'selection' | 'problems' | 'diff' | 'file';

export const PROMPT_PLACEHOLDERS: readonly PromptPlaceholder[] = ['hotspots', 'selection', 'problems', 'diff', 'file'];

/** Where the library's prompts live, relative to the project root. */
export const PROMPT_LIBRARY_DIR = '.codexr/prompts';

/** The most prompt files read from the folder, and the largest one. */
export const MAX_PROMPT_FILES = 100;
export const MAX_PROMPT_FILE_CHARS = 64 * 1024;

export interface PromptTemplate {
    /** The slash command, without the `/`. */
    readonly name: string;
    readonly description: string;
    /** The text sent, with its `{{placeholders}}`. */
    readonly body: string;
    readonly source: 'builtin' | 'project';
    /** Project prompts: the file, relative to the project root. */
    readonly file?: string;
    /** The placeholders the body uses, in order of first use. */
    readonly placeholders: readonly PromptPlaceholder[];
}

const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** A valid command name: letters, digits, `.`, `_` and `-`, starting with a letter or digit. */
export function isPromptName(value: string): boolean {
    return NAME.test(value);
}

/**
 * A `---` front-matter of `key: value` lines (values may be quoted) and the
 * text after it. Without one, the data is empty and the body is the whole text.
 */
export function parseFrontMatter(text: string): { readonly data: Readonly<Record<string, string>>; readonly body: string } {
    const normalized = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
    const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
    if (!match) {
        return { data: {}, body: normalized };
    }
    const data: Record<string, string> = {};
    for (const line of (match[1] ?? '').split('\n')) {
        const pair = /^\s*([A-Za-z][\w-]*)\s*:\s*(.*?)\s*$/.exec(line);
        if (!pair) {
            continue;
        }
        data[(pair[1] ?? '').toLowerCase()] = unquote(pair[2] ?? '');
    }
    return { data, body: normalized.slice(match[0].length) };
}

/** A front-matter value without the quotes around it, if it has a matching pair. */
function unquote(value: string): string {
    return /^(["']).*\1$/.test(value) && value.length >= 2 ? value.slice(1, -1) : value;
}

/** The placeholders `body` uses, in order of first use, each once (unknown names are left as written). */
export function placeholdersOf(body: string): PromptPlaceholder[] {
    const found: PromptPlaceholder[] = [];
    for (const match of body.matchAll(/\{\{\s*([a-z]+)\s*\}\}/gi)) {
        const name = (match[1] ?? '').toLowerCase() as PromptPlaceholder;
        if (PROMPT_PLACEHOLDERS.includes(name) && !found.includes(name)) {
            found.push(name);
        }
    }
    return found;
}

/**
 * One prompt file (`file` relative to the project root, e.g.
 * `.codexr/prompts/review.md`): the command name is the front-matter's
 * `name`, else the file's name without `.md`. Null when the name is not a
 * valid command, or the body is empty.
 */
export function parsePromptFile(file: string, text: string): PromptTemplate | null {
    const { data, body } = parseFrontMatter(text.slice(0, MAX_PROMPT_FILE_CHARS));
    const stem = (file.replace(/\\/g, '/').split('/').pop() ?? '').replace(/\.md$/i, '');
    const name = (data['name'] ?? stem).replace(/^\//, '').trim();
    const trimmed = body.trim();
    if (!isPromptName(name) || !trimmed) {
        return null;
    }
    const description = (data['description'] ?? '').trim() || (trimmed.split('\n')[0] ?? '').replace(/^#+\s*/, '').slice(0, 120);
    return { name, description, body: trimmed, source: 'project', file: file.replace(/\\/g, '/'), placeholders: placeholdersOf(trimmed) };
}

function builtin(name: string, description: string, body: string): PromptTemplate {
    return { name, description, body, source: 'builtin', placeholders: placeholdersOf(body) };
}

/** The prompts every project has; a project file with the same name replaces one. */
export const BUILTIN_PROMPTS: readonly PromptTemplate[] = [
    builtin('xr-review-turn', 'Review the changes of the last turn against the project\'s metrics', [
        'Review the changes you made in your last turn.',
        '',
        'The uncommitted changes in the project:',
        '{{diff}}',
        '',
        'The project\'s complexity hotspots, as Code-XR measures them:',
        '{{hotspots}}',
        '',
        'For each change: say whether it is correct, whether it made a function more complex or longer than it needs to be, and what you would change. Point at file and line. Do not edit anything yet.',
    ].join('\n')),
    builtin('xr-refactor-hotspot', 'Refactor the top complexity hotspot of the project', [
        'Refactor the file at the top of the project\'s complexity hotspots, as Code-XR measures them:',
        '{{hotspots}}',
        '',
        'Reduce the complexity of its most complex functions without changing their behaviour: extract helpers, simplify conditionals, remove duplication. Keep the public interface. Run the tests if the project has any, and summarise how the complexity changed.',
    ].join('\n')),
];

/** The library: the built-in prompts, then the project's, a project prompt replacing a built-in one of the same name; sorted by name. */
export function mergePromptLibrary(project: readonly PromptTemplate[], builtins: readonly PromptTemplate[] = BUILTIN_PROMPTS): PromptTemplate[] {
    const byName = new Map<string, PromptTemplate>();
    for (const prompt of [...builtins, ...project]) {
        byName.set(prompt.name.toLowerCase(), prompt);
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The library prompt a message runs, or null: the message starts with
 * `/name` (then white space or its end) and no command the agent itself
 * offers has that name (the agent's own commands are never shadowed).
 * `input` is what follows the command.
 */
export function matchPromptCommand(text: string, prompts: readonly PromptTemplate[], agentCommands: readonly string[] = []): { readonly prompt: PromptTemplate; readonly input: string } | null {
    const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (!match) {
        return null;
    }
    const name = (match[1] ?? '').toLowerCase();
    if (agentCommands.some((command) => command.toLowerCase() === name)) {
        return null;
    }
    const prompt = prompts.find((candidate) => candidate.name.toLowerCase() === name);
    return prompt ? { prompt, input: (match[2] ?? '').trim() } : null;
}

/** What a placeholder becomes when the host has nothing for it. */
export const EMPTY_PLACEHOLDER: Readonly<Record<PromptPlaceholder, string>> = {
    hotspots: '(no Code-XR analysis is open, so there are no hotspots)',
    selection: '(nothing is selected in the editor)',
    problems: '(no problems are reported)',
    diff: '(no uncommitted changes)',
    file: '(no file is open in the editor)',
};

/**
 * The prompt's text with each placeholder replaced by its value (or by the
 * `EMPTY_PLACEHOLDER` note), and what the person typed after the command
 * appended as a last paragraph. Values are inserted literally: a value that
 * itself contains `{{diff}}` is not expanded again.
 */
export function expandPrompt(prompt: Pick<PromptTemplate, 'body'>, values: Partial<Record<PromptPlaceholder, string>>, input = ''): string {
    const expanded = prompt.body.replace(/\{\{\s*([a-z]+)\s*\}\}/gi, (whole, raw: string) => {
        const name = raw.toLowerCase() as PromptPlaceholder;
        if (!PROMPT_PLACEHOLDERS.includes(name)) {
            return whole;
        }
        const value = values[name];
        return value?.trim() ? value : EMPTY_PLACEHOLDER[name];
    });
    return input.trim() ? `${expanded}\n\n${input.trim()}` : expanded;
}
