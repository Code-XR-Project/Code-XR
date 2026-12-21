import type { AgentView, InstructionsDraftView } from '../../shared/agentSession.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { showContextMenu } from '../contextMenu.ts';
import { el } from '../dom.ts';
import {
    draftAction, draftAgentsFor, findInstructionFiles, instructionEntries, otherRuleFiles, splitWorkspacePath,
    type DraftableFile, type InstructionDirEntry, type InstructionEntry,
} from './instructionsModel.ts';

/**
 * The "Project instructions" section of the Chats view (AF11, #276): which
 * instruction files the open project has, a click to open one, and a click
 * to create a missing one from a short template. The agents read these files
 * themselves; Code-XR only helps write them.
 */

export interface InstructionsViewDeps {
    /** #519: one folder of the project (`workspace.listDirectory`): the files are found by name (findInstructionFiles). */
    listDirectory(path: string): Promise<readonly InstructionDirEntry[]>;
    createEntry(parent: string, name: string, kind: 'file' | 'directory'): Promise<string>;
    writeFile(path: string, text: string): Promise<unknown>;
    openFile(path: string): void;
    hasFolder(): boolean;
    onStatus(message: string): void;
    /** #945: the agents a drafting chat can use (no Draft button without it). */
    listAgents?(): Promise<readonly AgentView[]>;
    /** #945: the drafting message, Code-XR brief included, built in main. */
    instructionsDraft?(file: DraftableFile): Promise<InstructionsDraftView>;
    /** #945: opens a new chat with this agent and puts `text` in its composer, unsent; false when no chat opened. */
    draftInNewChat?(agentRef: string, text: string): Promise<boolean>;
}

export interface InstructionsView {
    readonly element: HTMLElement;
    refresh(): Promise<void>;
}

export function createInstructionsView(deps: InstructionsViewDeps): InstructionsView {
    const list = el('ul', { className: 'af-instr-list', attrs: { 'data-testid': 'af-instructions' } });
    const note = el('p', { className: 'muted af-agents-note', text: 'Write the project\'s rules once: every agent reads its file at the start of a chat.' });
    const element = el('details', { className: 'af-agents af-instructions' }, [
        el('summary', { className: 'af-section-title' }, [el('span', { text: t('chats.projectInstructions') })]),
        list,
        note,
    ]);
    let generation = 0;

    async function create(entry: InstructionEntry): Promise<void> {
        const { parent, name } = splitWorkspacePath(entry.path);
        try {
            if (parent) {
                await deps.createEntry('', parent, 'directory').catch(() => undefined);
            }
            const path = await deps.createEntry(parent, name, 'file');
            await deps.writeFile(path, entry.template);
            deps.openFile(path);
            await refresh();
        } catch (error) {
            deps.onStatus(`Could not create ${entry.path}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /** #945: builds the drafting message and opens it, unsent, in a new chat with `agent`. */
    async function startDraft(file: DraftableFile, agent: AgentView): Promise<void> {
        try {
            const draft = await deps.instructionsDraft!(file);
            const opened = await deps.draftInNewChat!(agent.ref, draft.text);
            if (opened) {
                deps.onStatus(draft.analysed ? t('instructions.drafted', { agent: agent.name }) : t('instructions.draftedNoAnalysis', { agent: agent.name }));
            }
        } catch (error) {
            deps.onStatus(t('instructions.draftFailed', { error: error instanceof Error ? error.message : String(error) }));
        }
    }

    /** #945: one agent starts at once; several are offered in a menu under the button. */
    async function chooseAgent(file: DraftableFile, button: HTMLElement): Promise<void> {
        const agents = draftAgentsFor(file, await deps.listAgents!().catch(() => []));
        if (agents.length === 0) {
            deps.onStatus(file === 'CLAUDE.md' ? t('instructions.noClaude') : t('instructions.noAgent'));
            return;
        }
        if (agents.length === 1 && agents[0]) {
            await startDraft(file, agents[0]);
            return;
        }
        const rect = button.getBoundingClientRect();
        showContextMenu(agents.map((agent) => ({ label: agent.name, testId: 'af-instr-agent', run: () => void startDraft(file, agent) })), rect.left, rect.bottom + 2, { label: t('instructions.pickAgent') });
    }

    function draftButton(entry: InstructionEntry, agents: readonly AgentView[]): HTMLButtonElement | null {
        const action = draftAction(entry);
        // CLAUDE.md is drafted with Claude Code alone: no button until it is installed.
        if (!action || !deps.instructionsDraft || !deps.draftInNewChat || draftAgentsFor(action.file, agents).length === 0) {
            return null;
        }
        const label = action.kind === 'improve' ? t('instructions.improve') : t('instructions.draft');
        const button = el('button', {
            className: 'af-link-button af-instr-draft',
            text: label,
            attrs: { type: 'button', 'aria-haspopup': 'menu', 'data-testid': `af-instr-${action.kind}`, 'data-file': action.file, title: t(action.kind === 'improve' ? 'instructions.improveTitle' : 'instructions.draftTitle', { file: action.file }) },
        });
        button.addEventListener('click', () => {
            button.disabled = true;
            void chooseAgent(action.file, button).finally(() => {
                button.disabled = false;
            });
        });
        return button;
    }

    async function refresh(): Promise<void> {
        const mine = ++generation;
        if (!deps.hasFolder()) {
            list.replaceChildren(el('li', { className: 'muted af-instr-empty', text: 'Open a folder to see its instructions.' }));
            return;
        }
        let files: readonly string[] = [];
        try {
            files = await findInstructionFiles((path) => deps.listDirectory(path));
        } catch {
            files = [];
        }
        const agents = deps.listAgents ? await deps.listAgents().catch(() => []) : [];
        if (mine !== generation) {
            return;
        }
        const rows = instructionEntries(files).map((entry) => {
            const action = el('button', {
                className: 'af-link-button',
                text: entry.exists ? 'Open' : 'Create',
                attrs: { type: 'button', 'data-testid': `af-instr-${entry.exists ? 'open' : 'create'}`, title: entry.exists ? `Open ${entry.path}` : `Create ${entry.path} from a template` },
            });
            action.addEventListener('click', () => {
                if (entry.exists) {
                    deps.openFile(entry.path);
                } else {
                    void create(entry);
                }
            });
            const draft = draftButton(entry, agents);
            return el('li', { className: 'af-instr', attrs: { 'data-exists': String(entry.exists) } }, [
                el('span', { className: 'af-instr-main' }, [
                    el('span', { className: 'af-instr-name', text: entry.label }),
                    el('span', { className: 'af-session-sub muted', text: `Read by ${entry.readBy}` }),
                ]),
                ...(draft ? [draft] : []),
                action,
            ]);
        });
        for (const path of otherRuleFiles(files)) {
            const open = el('button', { className: 'af-link-button', text: 'Open', attrs: { type: 'button' } });
            open.addEventListener('click', () => deps.openFile(path));
            rows.push(el('li', { className: 'af-instr', attrs: { 'data-exists': 'true' } }, [
                el('span', { className: 'af-instr-main' }, [el('span', { className: 'af-instr-name', text: path })]),
                open,
            ]));
        }
        list.replaceChildren(...rows);
    }

    return { element, refresh };
}
