import * as vscode from 'vscode';
import { askBuilding, buildingTalkMarkdown, MAX_QUESTION_CHARS, type BuildingTalkResult } from '../../../core/agent-context/building-talk/buildingTalk';
import type { TalkTurn } from '../../../core/agent-context/building-talk/aiAnswer';
import { SUGGESTED_QUESTIONS, TALK_INTENTS, type TalkLang } from '../../../core/agent-context/building-talk/questionIntent';
import { ExecutePython } from '../../../core/analysis/python/executePython';
import type { ExtensionContextPaths } from '../../../core/host/hostPaths';
import { getHost } from '../../../core/host/hostRegistry';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { currentRiskLens } from '../services/riskLens';
import { isFeaturePaused, pausedFeatureMessage } from '../../../core/analysis/launch/pausedFeatures';
import { langOf } from '../../../core/common/lang';

/**
 * #1005: "Code-XR: Ask This File..." — the editor half of "talk to the
 * buildings" (#994). The scene's speech bubble and this command ask the
 * SAME core (core/agent-context/building-talk): the file's dossier of numbered facts
 * (metrics, Git history, authors, bug fixes, forecast, dependencies), a
 * local answer composed from them, and, only with
 * `codeXR.editor.askFile.useAi` on, the person's own AI (CodeXRHost
 * .interpretWithAi) checked against the facts it cites. The answer opens as
 * Markdown beside the editor, with the facts it rests on.
 *
 * The analysis is the one the risk lens reads for the file (the widest live
 * folder analysis that holds it). Up to three earlier questions to the same
 * file travel with the next one, so a follow-up ("and who fixed them?") keeps
 * its context; they live in memory only.
 */

export const ASK_FILE_COMMAND = 'codeXR.editor.askFile';
export const ASK_FILE_SECTION = 'codeXR.editor.askFile';

export const NO_ANALYSIS_MESSAGE = 'Code-XR cannot answer for this file yet: run an XR analysis of a folder that holds it (for example "Code-XR: Analyze Project (XR)"), and keep it open.';

const TEXT: Readonly<Record<TalkLang, Readonly<Record<string, string>>>> = {
    en: {
        title: 'Ask {name}',
        placeHolder: 'Pick a question, or choose "Type your own question"',
        own: '$(edit) Type your own question…',
        prompt: 'Ask {name} anything about itself: why it is complex, who knows it, its bugs…',
        progress: 'Asking {name}…',
        ai: 'with your AI',
        local: 'from the analysis and Git (offline)',
    },
    es: {
        title: 'Pregunta a {name}',
        placeHolder: 'Elige una pregunta o "Escribir mi propia pregunta"',
        own: '$(edit) Escribir mi propia pregunta…',
        prompt: 'Pregunta a {name} lo que quieras sobre sí mismo: por qué es complejo, quién lo conoce, sus fallos…',
        progress: 'Preguntando a {name}…',
        ai: 'con tu IA',
        local: 'con el análisis y Git (sin red)',
    },
};

interface AskItem extends vscode.QuickPickItem {
    readonly question?: string;
    readonly own?: boolean;
}

const conversations = new Map<string, TalkTurn[]>();

/**
 * Measures one file's functions with the backend (its functions mode on that
 * file), so the answer can name the most complex ones; set at registration.
 */
let measureFunctions: ((absolutePath: string, folder: string) => Promise<unknown>) | undefined;

/** The language of the answers: the editor's display language when it is Spanish, else English. */
export function editorTalkLang(language: string | undefined = vscode.env.language): TalkLang {
    return langOf(language);
}

function say(lang: TalkLang, key: string, name: string): string {
    return TEXT[lang][key].replace('{name}', name);
}

function useAi(): boolean {
    return vscode.workspace.getConfiguration(ASK_FILE_SECTION).get<boolean>('useAi', false);
}

/** The questions offered: the suggested ones of every intent but size, then "type your own". */
export function askFileItems(lang: TalkLang): AskItem[] {
    return [
        ...TALK_INTENTS.filter((intent) => intent !== 'size').map((intent) => ({ label: SUGGESTED_QUESTIONS[lang][intent], question: SUGGESTED_QUESTIONS[lang][intent] })),
        { label: TEXT[lang].own, own: true },
    ];
}

function uriOf(value: unknown): vscode.Uri | undefined {
    if (value instanceof vscode.Uri) {
        return value;
    }
    if (typeof value === 'string' && value) {
        return vscode.Uri.parse(value);
    }
    return vscode.window.activeTextEditor?.document.uri;
}

async function pickQuestion(name: string, lang: TalkLang, given: unknown): Promise<string | undefined> {
    if (typeof given === 'string' && given.trim()) {
        return given.trim().slice(0, MAX_QUESTION_CHARS);
    }
    const picked = await vscode.window.showQuickPick(askFileItems(lang), {
        title: `${say(lang, 'title', name)} (${useAi() ? TEXT[lang].ai : TEXT[lang].local})`,
        placeHolder: TEXT[lang].placeHolder,
    });
    if (!picked) {
        return undefined;
    }
    if (!picked.own) {
        return picked.question;
    }
    const typed = await vscode.window.showInputBox({ title: say(lang, 'title', name), prompt: say(lang, 'prompt', name), validateInput: (value) => (value.length > MAX_QUESTION_CHARS ? `≤ ${MAX_QUESTION_CHARS}` : undefined) });
    return typed?.trim() ? typed.trim() : undefined;
}

async function openAnswer(result: BuildingTalkResult, question: string): Promise<void> {
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: buildingTalkMarkdown(result, question) });
    await vscode.window.showTextDocument(document, { preview: true, viewColumn: vscode.ViewColumn.Beside });
}

/**
 * Asks a file (a URI, else the active editor's) one question (given, else
 * picked or typed) and opens the answer. Returns the result, or null when
 * nothing was asked.
 */
export async function askFile(value?: unknown, givenQuestion?: unknown): Promise<BuildingTalkResult | null> {
    const uri = uriOf(value);
    const analysis = uri ? currentRiskLens()?.analysisOf(uri) ?? null : null;
    if (!uri || !analysis) {
        void vscode.window.showInformationMessage(NO_ANALYSIS_MESSAGE);
        return null;
    }
    const lang = editorTalkLang();
    const name = analysis.relativePath.split('/').pop() ?? analysis.relativePath;
    const question = await pickQuestion(name, lang, givenQuestion);
    if (!question) {
        return null;
    }
    const key = `${analysis.analysisDir}\u0000${analysis.relativePath}`;
    const turns = conversations.get(key) ?? [];
    const host = getHost();
    const ai = useAi();
    const result = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: say(lang, 'progress', name) },
        () => askBuilding({
            analysisRoot: analysis.analysisDir,
            folder: analysis.targetRoot,
            request: { path: analysis.relativePath, question, lang, ai, turns },
            interpretWithAi: ai ? host.interpretWithAi?.bind(host) : undefined,
            measureFunctions,
        }),
    );
    if (result.ok) {
        conversations.set(key, [...turns, { question, answer: result.answer.text }].slice(-3));
    }
    await openAnswer(result, question);
    return result;
}

/** For tests: forget the follow-up context of every file. */
export function clearAskFileConversations(): void {
    conversations.clear();
}

export function getAskFileCommandRegistrations(context?: ExtensionContextPaths): ExtensionCommandRegistration[] {
    measureFunctions = context
        ? (absolutePath, folder) => new ExecutePython(context).executeFunctionMetrics(absolutePath, 'file', folder)
        : undefined;
    return [
        {
            id: ASK_FILE_COMMAND,
            module: 'AI_AGENTS',
            description: 'Ask a file about itself (talk to the buildings): answered from its metrics and Git history',
            handler: async (value?: unknown, question?: unknown) => {
                // #1119: paused to focus on Agent Flow; registered (hidden from the palette and the menus) and says so.
                if (isFeaturePaused('buildingTalk')) {
                    void vscode.window.showInformationMessage(pausedFeatureMessage('buildingTalk'));
                    return;
                }
                await askFile(value, question);
            },
            errorMessage: 'The file could not be asked',
        },
    ];
}
