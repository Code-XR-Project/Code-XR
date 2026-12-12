import fs from 'node:fs';
import path from 'node:path';
import { buildProjectBrief, instructionsDraftPrompt, projectBriefText, type InstructionsFileName } from '@codexr/core/agent-prompts/instructionsDraft';
import { readProjectBriefSources } from '@codexr/core/agent-context/projectBriefSources';
import type { InstructionsDraftView } from '../../shared/agentSession.ts';

/**
 * #945 (M4): the first message of "Draft / Improve with the agent" in the
 * Project instructions section, built in main from the window's folder and
 * its open analysis. The brief and the prompt are the shared core's
 * (core/agent-prompts/instructionsDraft), the same the VS Code extension's
 * "Code-XR: Draft AGENTS.md with an Agent" opens. Nothing is sent: the window
 * puts the text in a new chat's composer, where the person edits it.
 */

const FILES: readonly InstructionsFileName[] = ['AGENTS.md', 'CLAUDE.md'];

export function isInstructionsFileName(value: unknown): value is InstructionsFileName {
    return typeof value === 'string' && (FILES as readonly string[]).includes(value);
}

/** The drafting message for `file` in `root`; `analysisDir` is the window's open analysis, or null. */
export async function instructionsDraft(root: string, analysisDir: string | null, file: unknown): Promise<InstructionsDraftView> {
    if (!isInstructionsFileName(file)) {
        throw new Error('Only AGENTS.md and CLAUDE.md can be drafted.');
    }
    const brief = buildProjectBrief(await readProjectBriefSources(root, analysisDir));
    const exists = fs.existsSync(path.join(root, file));
    const agentsExists = fs.existsSync(path.join(root, 'AGENTS.md'));
    return {
        file,
        exists,
        analysed: brief.analysed,
        text: instructionsDraftPrompt({ file, exists, agentsExists, brief: projectBriefText(brief) }),
    };
}
