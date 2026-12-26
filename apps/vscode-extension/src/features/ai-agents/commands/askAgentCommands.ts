import * as vscode from 'vscode';
import { runGit } from '../../../core/common/gitCli';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { HOTSPOT_INTENTS, hotspotListText, type HotspotIntent } from '../../../core/agent-prompts/hotspotPrompt';
import { formatProblems, type MentionProblem } from '../../../core/agent-prompts/contextMentions';
import { PROMPT_LIBRARY_DIR, type PromptPlaceholder, type PromptTemplate } from '../../../core/agent-prompts/promptLibrary';
import {
    draftForLine, draftForTopHotspot, expandLibraryPrompt, nextPromptDrafts, parseAskAboutFunctionArgs, promptFileNames, promptLibraryFrom,
    relativeToRoot, selectionValue, type AskAgentDraft, type MeasuredFunctions,
} from '../services/askAgentDrafts';

/**
 * #536 (O33): the VS Code adapters of "Ask agent" (#514) and the prompt
 * library (#528). The prompts are the shared core's (core/agent-prompts),
 * the same the Code-XR IDE drafts in its chat composer. This extension has
 * no agent chat to put a draft in, so a draft opens in a new untitled
 * Markdown editor and is copied to the clipboard, ready to paste into
 * whichever agent the person uses. Nothing is ever sent anywhere.
 */

export const ASK_ABOUT_FUNCTION_COMMAND = 'codeXR.agents.askAboutFunction';
export const ASK_ABOUT_TOP_HOTSPOT_COMMAND = 'codeXR.agents.askAboutTopHotspot';
export const INSERT_LIBRARY_PROMPT_COMMAND = 'codeXR.agents.insertLibraryPrompt';
export const SUGGEST_NEXT_PROMPTS_COMMAND = 'codeXR.agents.suggestNextPrompts';

/** What a host passes in: the metric checks' measured functions (metrics-in-editor owns them), of the analysed folder with `file` or of the last one. */
export type MeasuredFunctionsSource = (file?: string) => MeasuredFunctions;

const INTENT_LABELS: Readonly<Record<HotspotIntent, { readonly label: string; readonly detail: string }>> = {
    refactor: { label: 'Refactor to reduce complexity', detail: 'Split it up and simplify it, keeping its behaviour' },
    explain: { label: 'Explain', detail: 'Walk through what it does and what makes it complex, without editing' },
    tests: { label: 'Add tests', detail: 'Cover each of its independent paths' },
};

const NO_ANALYSIS = 'Code-XR has not measured any function yet. Run a folder or project analysis first (for example "Code-XR: Analyze Project").';
const PASTE_HINT = 'The Code-XR extension has no agent chat yet, so nothing was sent: paste it into your agent (Claude Code, Codex, Copilot Chat...).';

async function pickIntent(name: string): Promise<HotspotIntent | undefined> {
    const picked = await vscode.window.showQuickPick(
        HOTSPOT_INTENTS.map((intent) => ({ ...INTENT_LABELS[intent], intent })),
        { title: `Ask agent about '${name}'`, placeHolder: 'What should the agent do with this function?' },
    );
    return picked?.intent;
}

/** Opens the draft in a new untitled Markdown editor and copies it to the clipboard. */
export async function deliverDraft(text: string, what: string): Promise<void> {
    await vscode.env.clipboard.writeText(text);
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: text });
    await vscode.window.showTextDocument(document, { preview: false });
    void vscode.window.showInformationMessage(`Code-XR drafted a prompt about ${what}, opened it in a new editor and copied it to the clipboard. ${PASTE_HINT}`);
}

/** The intent passed in, else the one the person picks (undefined when they cancel). */
async function draftWithIntent(
    intent: HotspotIntent | undefined,
    name: string,
    draft: (chosen: HotspotIntent) => AskAgentDraft | null,
): Promise<void> {
    const chosen = intent ?? await pickIntent(name);
    const result = chosen ? draft(chosen) : null;
    if (result) {
        await deliverDraft(result.text, `'${result.target.name}'`);
    }
}

/**
 * "Ask agent" about a function: from its CodeLens or a Problems quick fix
 * `(uri, line[, intent])`, else the function under the active editor's cursor.
 */
export async function askAboutFunction(measured: MeasuredFunctionsSource, args: readonly unknown[]): Promise<void> {
    const parsed = parseAskAboutFunctionArgs(args);
    const file = (parsed.uri ? vscode.Uri.parse(parsed.uri) : vscode.window.activeTextEditor?.document.uri)?.fsPath;
    const current = measured(file);
    if (!current.snapshot) {
        void vscode.window.showInformationMessage(NO_ANALYSIS);
        return;
    }
    const where = locate(current.snapshot.root, parsed.uri, parsed.line);
    const probe = where ? draftForLine(current, where.relative, where.line) : null;
    if (!where || !probe) {
        void vscode.window.showInformationMessage('No function measured by Code-XR is here. Put the cursor inside a function of the analysed folder.');
        return;
    }
    await draftWithIntent(parsed.intent, probe.target.name, (intent) => draftForLine(measured(file), where.relative, where.line, intent));
}

/** The file (relative to the analysed root) and line asked about: the arguments', else the active editor's cursor. */
function locate(root: string, uriArg: string | undefined, lineArg: number | undefined): { readonly relative: string; readonly line: number } | null {
    const editor = vscode.window.activeTextEditor;
    const uri = uriArg ? vscode.Uri.parse(uriArg) : editor?.document.uri;
    const line = lineArg ?? (editor ? editor.selection.active.line + 1 : undefined);
    if (!uri || uri.scheme !== 'file' || line === undefined) {
        return null;
    }
    const relative = relativeToRoot(root, uri.fsPath);
    return relative === null ? null : { relative, line };
}

/** "Ask agent" about the project's most complex measured function. */
export async function askAboutTopHotspot(measured: MeasuredFunctionsSource, intentArg?: unknown): Promise<void> {
    const probe = draftForTopHotspot(measured());
    if (!probe) {
        void vscode.window.showInformationMessage(NO_ANALYSIS);
        return;
    }
    const intent = parseAskAboutFunctionArgs([undefined, undefined, intentArg]).intent;
    await draftWithIntent(intent, probe.target.name, (chosen) => draftForTopHotspot(measured(), chosen));
}

/**
 * #586 (D2): "Suggest next prompts": the shared core's Code-XR suggestions
 * (the same the IDE shows as chips above its chat composer), from the
 * measured hotspots of the active file and the project. The chosen one is
 * drafted like "Ask agent"; nothing is sent.
 */
export async function suggestNextPrompts(measured: MeasuredFunctionsSource): Promise<void> {
    const uri = vscode.window.activeTextEditor?.document.uri;
    const current = measured(uri?.fsPath);
    if (!current.snapshot) {
        void vscode.window.showInformationMessage(NO_ANALYSIS);
        return;
    }
    const active = uri && uri.scheme === 'file' ? relativeToRoot(current.snapshot.root, uri.fsPath) : null;
    const drafts = nextPromptDrafts(current, active);
    if (drafts.length === 0) {
        void vscode.window.showInformationMessage('Code-XR has nothing to suggest: no measured function is complex enough to be worth a prompt.');
        return;
    }
    const picked = await vscode.window.showQuickPick(
        drafts.map((draft) => ({
            label: draft.label,
            description: draft.inActiveFile ? 'In this file' : undefined,
            detail: `${draft.target.path}, line ${draft.target.lineStart}`,
            draft,
        })),
        { title: 'Code-XR: Suggest next prompts', placeHolder: 'Pick a prompt to draft for your agent (it opens in a new editor; nothing is sent)', matchOnDetail: true },
    );
    if (picked) {
        await deliverDraft(picked.draft.text, `'${picked.draft.target.name}'`);
    }
}

// ---- Prompt library (#528) -------------------------------------------------

function workspaceRoot(): vscode.Uri | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri;
}

/** The built-in prompts plus the project's `.codexr/prompts/*.md` (a missing folder is no error). */
async function readPromptLibrary(root: vscode.Uri | undefined): Promise<PromptTemplate[]> {
    const files: { name: string; text: string }[] = [];
    if (root) {
        const folder = vscode.Uri.joinPath(root, ...PROMPT_LIBRARY_DIR.split('/'));
        let entries: [string, vscode.FileType][] = [];
        try {
            entries = await vscode.workspace.fs.readDirectory(folder);
        } catch {
            entries = [];
        }
        const names = promptFileNames(entries.map(([name, type]) => ({ name, isFile: (type & vscode.FileType.File) !== 0 })));
        for (const name of names) {
            try {
                files.push({ name, text: new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder, name))) });
            } catch {
                // An unreadable file is left out, like an invalid one.
            }
        }
    }
    return promptLibraryFrom(files);
}

function relativeLabel(uri: vscode.Uri): string {
    return vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
}

function severityOf(severity: vscode.DiagnosticSeverity): MentionProblem['severity'] {
    if (severity === vscode.DiagnosticSeverity.Error) { return 'error'; }
    return severity === vscode.DiagnosticSeverity.Warning ? 'warning' : 'info';
}

function problemsValue(): string {
    const problems: MentionProblem[] = [];
    for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
        for (const diagnostic of diagnostics) {
            const code = typeof diagnostic.code === 'object' ? diagnostic.code.value : diagnostic.code;
            problems.push({
                path: relativeLabel(uri),
                severity: severityOf(diagnostic.severity),
                message: diagnostic.message,
                startLine: diagnostic.range.start.line + 1,
                startColumn: diagnostic.range.start.character + 1,
                source: diagnostic.source,
                code,
            });
        }
    }
    return problems.length > 0 ? formatProblems(problems) : '';
}

/** `git diff HEAD` of the workspace folder (empty when it is no repository or git is missing). */
function diffValue(root: vscode.Uri | undefined): Promise<string> {
    if (!root || root.scheme !== 'file') {
        return Promise.resolve('');
    }
    return runGit(root.fsPath, ['diff', 'HEAD', '--'], { maxOutputBytes: 16 * 1024 * 1024, timeoutMs: 15_000 }).then(({ stdout }) => stdout, () => '');
}

async function placeholderValue(placeholder: PromptPlaceholder, measured: MeasuredFunctionsSource, root: vscode.Uri | undefined): Promise<string> {
    const editor = vscode.window.activeTextEditor;
    switch (placeholder) {
        case 'hotspots':
            return hotspotListText(measured().snapshot?.files ?? []);
        case 'selection': {
            if (!editor || editor.selection.isEmpty) {
                return '';
            }
            const { start, end } = editor.selection;
            return selectionValue(relativeLabel(editor.document.uri), start.line + 1, end.line + 1, editor.document.getText(editor.selection));
        }
        case 'file':
            return editor ? relativeLabel(editor.document.uri) : '';
        case 'problems':
            return problemsValue();
        case 'diff':
            return diffValue(root);
    }
}

/**
 * Lists the prompt library (the core's built-in prompts and the project's
 * `.codexr/prompts/*.md`), fills the chosen prompt's placeholders from this
 * window and drafts the result like "Ask agent".
 */
export async function insertLibraryPrompt(measured: MeasuredFunctionsSource): Promise<void> {
    const root = workspaceRoot();
    const library = await readPromptLibrary(root);
    const picked = await vscode.window.showQuickPick(
        library.map((prompt) => ({
            label: `/${prompt.name}`,
            description: prompt.description,
            detail: prompt.source === 'builtin' ? 'Built in' : prompt.file,
            prompt,
        })),
        { title: 'Code-XR prompt library', placeHolder: `Pick a prompt (add your own as Markdown files in ${PROMPT_LIBRARY_DIR})`, matchOnDescription: true },
    );
    if (!picked) {
        return;
    }
    const input = await vscode.window.showInputBox({
        title: `/${picked.prompt.name}`,
        prompt: 'Anything to add after the prompt (optional)',
    });
    if (input === undefined) {
        return;
    }
    const values: Partial<Record<PromptPlaceholder, string>> = {};
    for (const placeholder of picked.prompt.placeholders) {
        values[placeholder] = await placeholderValue(placeholder, measured, root);
    }
    await deliverDraft(expandLibraryPrompt(picked.prompt, values, input), `/${picked.prompt.name}`);
}

export function getAskAgentCommandRegistrations(measured: MeasuredFunctionsSource): ExtensionCommandRegistration[] {
    return [
        {
            id: ASK_ABOUT_FUNCTION_COMMAND,
            module: 'AI_AGENTS',
            description: 'Draft a prompt asking an agent about a measured function (CodeLens, Problems, editor menu)',
            handler: (...args: unknown[]) => askAboutFunction(measured, args),
            errorMessage: 'The prompt about the function could not be drafted',
        },
        {
            id: ASK_ABOUT_TOP_HOTSPOT_COMMAND,
            module: 'AI_AGENTS',
            description: 'Draft a prompt asking an agent about the most complex measured function',
            handler: (intent?: unknown) => askAboutTopHotspot(measured, intent),
            errorMessage: 'The prompt about the top hotspot could not be drafted',
        },
        {
            id: INSERT_LIBRARY_PROMPT_COMMAND,
            module: 'AI_AGENTS',
            description: 'Pick a prompt of the prompt library (.codexr/prompts) and draft it with live values',
            handler: () => insertLibraryPrompt(measured),
            errorMessage: 'The library prompt could not be drafted',
        },
        {
            id: SUGGEST_NEXT_PROMPTS_COMMAND,
            module: 'AI_AGENTS',
            description: 'Suggest next prompts for an agent from the measured hotspots (#586) and draft the chosen one',
            handler: () => suggestNextPrompts(measured),
            errorMessage: 'The next prompts could not be suggested',
        },
    ];
}
