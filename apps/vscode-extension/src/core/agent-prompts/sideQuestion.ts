/**
 * #592 (D8): a read-only side question beside a running agent, as
 * Antigravity's `/btw`. Pure and host-neutral (no `vscode`, no Node, no DOM).
 *
 * The side question rests on the agent's own session: the host forks the
 * chat's session (ACP `session/fork`, unstable), asks the copy in a mode that
 * cannot write, shows the answer beside the chat, and closes the copy. The
 * main session never sees the question, and its running turn goes on.
 *
 * The rules here:
 * - which of the agent's modes is read-only (`readOnlyModeId`);
 * - the prompt: the question, preceded by an instruction to answer from what
 *   it can read and change nothing (`sideQuestionPrompt`); sent even when a
 *   read-only mode exists, because the mode is the agent's promise, not ours;
 * - every permission the copy asks for is refused (`refusalOption`): reading
 *   needs none, so a request means the agent wants to write or run;
 * - what "Insert into chat" puts in the composer (`sideAnswerInsertion`).
 *
 * The VS Code extension has no agent chat yet (#216); these rules are ready for it.
 */

export const MAX_SIDE_QUESTION = 4000;

/** A mode of the agent, as ACP `session/new` lists it. */
export interface AgentModeOption {
    readonly id: string;
    readonly name?: string;
}

/**
 * The agent's read-only mode: Claude Code's `plan` (it reads and answers but
 * edits nothing), or a mode whose id or name says read-only. Null when
 * the agent offers none: then only the instruction and the refused
 * permissions keep the copy from writing.
 */
export function readOnlyModeId(modes: readonly AgentModeOption[]): string | null {
    const byId = modes.find((mode) => mode.id === 'plan');
    if (byId) {
        return byId.id;
    }
    const named = modes.find((mode) => /\b(read[- ]?only|plan)\b/i.test(`${mode.id} ${mode.name ?? ''}`));
    return named ? named.id : null;
}

const INSTRUCTION = [
    'This is a side question, asked in a copy of the conversation while the main task goes on elsewhere.',
    'Answer it from what you already know and what you can read. Do not edit, create or delete files, do not run commands that change anything, and do not continue the main task.',
    'Be brief.',
].join(' ');

/** The text sent to the forked session. */
export function sideQuestionPrompt(question: string): string {
    return `${INSTRUCTION}\n\nSide question: ${question.trim()}`;
}

/** Whether the question can be asked: some text, not too long. */
export function validSideQuestion(question: unknown): question is string {
    return typeof question === 'string' && question.trim().length > 0 && question.length <= MAX_SIDE_QUESTION;
}

export interface PermissionChoice {
    readonly optionId: string;
    readonly kind: string;
}

/**
 * The answer to a permission the side copy asks for: a one-time rejection
 * (never "always", which some agents would remember for the main session
 * too), else any rejection; null means answer `cancelled`.
 */
export function refusalOption(options: readonly PermissionChoice[]): string | null {
    return (options.find((option) => option.kind === 'reject_once') ?? options.find((option) => option.kind.startsWith('reject')))?.optionId ?? null;
}

/**
 * What "Insert into chat" puts in the main composer: the question and the
 * answer, quoted, so the main agent reads it as context the person brings.
 */
export function sideAnswerInsertion(question: string, answer: string): string {
    const quote = (text: string): string => text.trim().split(/\r?\n/).map((line) => (line ? `> ${line}` : '>')).join('\n');
    return `Side question: ${question.trim().replace(/\s+/g, ' ')}\n\n${quote(answer)}\n`;
}
