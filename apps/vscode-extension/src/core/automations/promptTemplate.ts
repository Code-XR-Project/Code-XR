/**
 * #950 (M10): an automation's prompt template. `{files}`, `{functions}`,
 * `{metric}` and `{commit}` are filled from what fired it; anything else in
 * braces is left as written (a prompt may well contain code). A placeholder
 * with nothing to fill reads "(none)", so the agent never sees a raw token.
 */

import type { MetricFinding } from './metricTrigger';
import { findingLines } from './metricTrigger';

export const PROMPT_PLACEHOLDERS = ['files', 'functions', 'metric', 'commit'] as const;
export type PromptPlaceholder = (typeof PROMPT_PLACEHOLDERS)[number];

export type PromptValues = Readonly<Partial<Record<PromptPlaceholder, string>>>;

const EMPTY = '(none)';

export function fillPromptTemplate(template: string, values: PromptValues): string {
    return template.replace(/\{(files|functions|metric|commit)\}/g, (_match, name: PromptPlaceholder) => {
        const value = values[name];
        return value && value.trim() ? value : EMPTY;
    });
}

/** The placeholders a template uses, in order of first use. */
export function placeholdersIn(template: string): PromptPlaceholder[] {
    return [...new Set([...template.matchAll(/\{(files|functions|metric|commit)\}/g)].map((match) => match[1] as PromptPlaceholder))];
}

/** The values a run fills in: the commit that fired it and, for a metric trigger, what crossed. */
export function promptValues(context: { readonly commit?: string | null; readonly finding?: MetricFinding | null; readonly files?: readonly string[] }): PromptValues {
    const finding = context.finding ?? null;
    const files = finding ? finding.files : (context.files ?? []);
    return {
        ...(context.commit ? { commit: context.commit } : {}),
        ...(files.length ? { files: files.map((file) => `- \`${file}\``).join('\n') } : {}),
        ...(finding ? { metric: finding.description, functions: findingLines(finding).join('\n') } : {}),
    };
}

/** A starting prompt for each kind of trigger, in English (what the agent reads). */
export const DEFAULT_PROMPTS = {
    schedule: 'Review the changes made in this project since your last review. Summarise what changed and point out anything that looks risky. Do not edit files; only report.',
    commit: 'Review commit {commit}. It changed:\n{files}\n\nPoint out bugs, risky changes and missing tests. Do not edit files; only report.',
    metric: 'Commit {commit} crossed a Code-XR threshold: {metric}.\n\n{functions}\n\nExplain why these got worse and propose a focused refactor. Ask before editing files.',
} as const;
