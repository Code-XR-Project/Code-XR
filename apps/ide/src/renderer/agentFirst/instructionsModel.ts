/**
 * Project instructions for agents (AF11, #276): the files each agent reads on
 * its own at the start of a chat, so the person writes the project's rules
 * once and every agent follows them. No DOM.
 *
 * AGENTS.md is the shared format (read by Codex, Gemini CLI with its
 * `contextFileName` setting, and most other agents). Claude Code reads
 * CLAUDE.md, which can import AGENTS.md with an `@AGENTS.md` line, so one
 * file serves both.
 */

export interface InstructionFileKind {
    /** Workspace path, `/`-separated. */
    readonly path: string;
    readonly label: string;
    /** Which agents read it. */
    readonly readBy: string;
    /** The starting text when the person creates it from the panel. */
    readonly template: string;
}

export const AGENTS_TEMPLATE = `# AGENTS.md

Instructions for AI coding agents working on this project.

## Project
- What it is and who uses it.

## Commands
- Install:
- Build:
- Test:

## Conventions
- Code style and naming.
- Where new code goes.

## Rules
- Run the tests before saying a change is done.
- Never commit secrets.
`;

export const INSTRUCTION_FILES: readonly InstructionFileKind[] = [
    { path: 'AGENTS.md', label: 'AGENTS.md', readBy: 'Codex, Gemini CLI and most agents', template: AGENTS_TEMPLATE },
    { path: 'CLAUDE.md', label: 'CLAUDE.md', readBy: 'Claude Code', template: '# CLAUDE.md\n\n@AGENTS.md\n' },
    { path: 'GEMINI.md', label: 'GEMINI.md', readBy: 'Gemini CLI', template: '# GEMINI.md\n\nFollow the instructions in AGENTS.md.\n' },
    { path: '.github/copilot-instructions.md', label: 'Copilot instructions', readBy: 'GitHub Copilot', template: '# Copilot instructions\n\nFollow the instructions in AGENTS.md.\n' },
];

export interface InstructionEntry extends InstructionFileKind {
    readonly exists: boolean;
}

/** The known instruction files with whether the project has each (paths compared case-insensitively). */
export function instructionEntries(files: readonly string[]): InstructionEntry[] {
    const present = new Set(files.map((file) => file.replace(/\\/g, '/').toLowerCase()));
    return INSTRUCTION_FILES.map((kind) => ({ ...kind, exists: present.has(kind.path.toLowerCase()) }));
}

/** Other rule files found in the project (Cursor rules, nested AGENTS.md...), shown read-only. */
export function otherRuleFiles(files: readonly string[], limit = 20): string[] {
    const known = new Set(INSTRUCTION_FILES.map((kind) => kind.path.toLowerCase()));
    return files
        .map((file) => file.replace(/\\/g, '/'))
        .filter((file) => !known.has(file.toLowerCase()))
        .filter((file) => /(^|\/)(agents|claude|gemini)\.md$/i.test(file) || /^\.cursor\/rules\/.+\.mdc?$/i.test(file) || /^\.cursorrules$/i.test(file) || /^\.windsurfrules$/i.test(file) || /^\.github\/instructions\/.+\.md$/i.test(file))
        .sort()
        .slice(0, limit);
}

/** A folder entry, as `workspace.listDirectory` gives it. */
export interface InstructionDirEntry {
    readonly name: string;
    readonly kind: 'file' | 'directory';
}

/** The folders where rule files live besides the root, each read only when its parent lists it. */
const RULE_FOLDERS: readonly string[] = ['.github', '.github/instructions', '.cursor', '.cursor/rules'];

/**
 * #519: the instruction and rule files of the project, found by reading the
 * few folders they live in (the root, `.github`, `.github/instructions`,
 * `.cursor/rules`) rather than walking the whole folder (`listFiles`, up to
 * 50,000 files) to look for a handful of names at every folder change. A
 * folder its parent does not list is never read, so a project with none of
 * them costs one listing, of the root. Nested AGENTS.md files below other
 * folders are no longer listed (the agents find those themselves). The paths
 * feed `instructionEntries` and `otherRuleFiles` unchanged.
 */
export async function findInstructionFiles(listDirectory: (path: string) => Promise<readonly InstructionDirEntry[]>): Promise<string[]> {
    const read = (path: string): Promise<readonly InstructionDirEntry[]> => listDirectory(path).catch(() => []);
    const found: string[] = [];
    const folders = new Map<string, readonly InstructionDirEntry[]>([['', await read('')]]);
    for (const folder of RULE_FOLDERS) {
        const slash = folder.lastIndexOf('/');
        const parent = slash < 0 ? '' : folder.slice(0, slash);
        const name = folder.slice(slash + 1);
        if (folders.get(parent)?.some((entry) => entry.kind === 'directory' && entry.name === name)) {
            folders.set(folder, await read(folder));
        }
    }
    for (const [folder, entries] of folders) {
        for (const entry of entries) {
            if (entry.kind === 'file') {
                found.push(folder ? `${folder}/${entry.name}` : entry.name);
            }
        }
    }
    return found;
}

/** The parent folder and name of a workspace path, for `createEntry`. */
export function splitWorkspacePath(path: string): { readonly parent: string; readonly name: string } {
    const index = path.lastIndexOf('/');
    return index < 0 ? { parent: '', name: path } : { parent: path.slice(0, index), name: path.slice(index + 1) };
}

/** #945: the files the agent can draft or improve from the Code-XR brief. */
export type DraftableFile = 'AGENTS.md' | 'CLAUDE.md';

/** #945: "Draft with the agent" for a missing AGENTS.md / CLAUDE.md, "Improve with the agent" for one that exists; null for the other files. */
export function draftAction(entry: Pick<InstructionEntry, 'path' | 'exists'>): { readonly file: DraftableFile; readonly kind: 'draft' | 'improve' } | null {
    if (entry.path !== 'AGENTS.md' && entry.path !== 'CLAUDE.md') {
        return null;
    }
    return { file: entry.path, kind: entry.exists ? 'improve' : 'draft' };
}

/** #945: the agents a drafting chat can use: any installed ACP agent for AGENTS.md, Claude Code alone for CLAUDE.md. */
export function draftAgentsFor<T extends { readonly kind: string; readonly availability: string; readonly preset?: string | undefined }>(file: DraftableFile, agents: readonly T[]): T[] {
    return agents.filter((agent) => agent.kind === 'acp' && agent.availability !== 'missing' && (file === 'AGENTS.md' || agent.preset === 'claude'));
}
