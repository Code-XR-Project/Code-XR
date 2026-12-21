import type * as monaco from 'monaco-editor';
import { MenuId, MenuRegistry } from 'monaco-editor/platform/actions/common/actions.js';
import { CommandsRegistry } from 'monaco-editor/platform/commands/common/commands.js';
import { ContextKeyExpr } from 'monaco-editor/platform/contextkey/common/contextkey.js';
import { ANALYSIS_KIND_INFO, ANALYSIS_KINDS, kindAppliesTo, type AnalysisKind } from '../../shared/analysisKinds.ts';
import { analysisSubmenuLabel, pathForKind, runLastLabel } from '../analysisMenu.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { HOTSPOT_INTENTS, intentLabel, type HotspotIntent } from '../agentFirst/askAgent.ts';

/**
 * #398: the analyses in the editor's own (Monaco) context menu, as the
 * extension's `editor/context` offers them: "Run Last: <kind>" when it applies
 * to the file, and the "Code-XR: Analysis" submenu. `addAction` has no
 * submenus, so the entries go through Monaco's menu registry, shown or hidden
 * by context keys each editor keeps for its file (`kindAppliesTo`, the same
 * conditions as every other menu) and the window's state (last kind, whether
 * an analysis can start).
 *
 * #514: "Ask Agent about This Function", a submenu of the three intents
 * (refactor first), shown while the cursor is in a function the analysis
 * measured; it drafts a prompt about it in the active chat.
 */

export interface AnalysisEditorMenuHooks {
    /** Whether an analysis can start now, and the window's last kind. */
    state(): { readonly enabled: boolean; readonly lastKind: AnalysisKind };
    /** The workspace path of a model the editor group opened from the folder, else null. */
    pathOf(uri: monaco.Uri): string | null;
    run(kind: AnalysisKind, path: string): void;
    /** #514: whether `line` of `path` is in a measured function, and asking the agent about it. */
    askAgent?: {
        hasFunction(path: string, line: number): boolean;
        ask(path: string, line: number, intent: HotspotIntent): void;
    };
}

export interface AnalysisEditorMenu {
    /** Keeps an editor's keys in step with its file; disposing stops it. */
    addEditor(editor: monaco.editor.IStandaloneCodeEditor): monaco.IDisposable;
    /** The window's state changed (an analysis started or ended, Python became ready). */
    refresh(): void;
}

const CAN_ANALYSE = 'codexrCanAnalyse';
const LAST_KIND = 'codexrAnalysisLastKind';
const appliesKey = (kind: AnalysisKind): string => `codexrAnalysisApplies.${kind}`;
const IN_FUNCTION = 'codexrInMeasuredFunction';
/** #514: the editor the context menu opened on (its cursor is the function asked about). */
let menuEditor: monaco.editor.IStandaloneCodeEditor | null = null;

/** A file kind applies to the editor's file, a project kind to any file of the folder; a folder kind never (as in the extension's editor menu). */
function applies(kind: AnalysisKind, path: string | null): boolean {
    return path !== null && kindAppliesTo(kind, { type: 'file', path });
}

let registered = false;

/** Registers the menu entries once per window (Monaco's registries are global). */
function register(hooks: AnalysisEditorMenuHooks): void {
    if (registered) {
        return;
    }
    registered = true;
    const submenu = new MenuId('codexr.analysisSubmenu');
    const runOn = (kind: AnalysisKind, uri: unknown): void => {
        const path = uri && typeof uri === 'object' ? hooks.pathOf(uri as monaco.Uri) : null;
        if (path !== null && applies(kind, path)) {
            hooks.run(kind, pathForKind(kind, { type: 'file', path }));
        }
    };
    ANALYSIS_KINDS.forEach((kind, order) => {
        const { label, target } = ANALYSIS_KIND_INFO[kind];
        const id = `codexr.editorAnalysis.${kind}`;
        CommandsRegistry.registerCommand(id, (_accessor, uri) => runOn(kind, uri));
        MenuRegistry.appendMenuItem(submenu, {
            command: { id, title: label, precondition: ContextKeyExpr.has(CAN_ANALYSE) },
            // One group per target, the DOM last, as the other menus separate them.
            group: kind === 'dom' ? '4_dom' : target === 'file' ? '1_file' : target === 'directory' ? '2_folder' : '3_project',
            order,
            when: ContextKeyExpr.has(appliesKey(kind)),
        });
        const runLast = `codexr.editorAnalysis.runLast.${kind}`;
        CommandsRegistry.registerCommand(runLast, (_accessor, uri) => runOn(kind, uri));
        MenuRegistry.appendMenuItem(MenuId.EditorContext, {
            command: { id: runLast, title: runLastLabel(kind), precondition: ContextKeyExpr.has(CAN_ANALYSE) },
            group: 'codexr',
            order: 10,
            when: ContextKeyExpr.and(ContextKeyExpr.has(appliesKey(kind)), ContextKeyExpr.equals(LAST_KIND, kind)),
        });
    });
    MenuRegistry.appendMenuItem(MenuId.EditorContext, { submenu, title: analysisSubmenuLabel(), group: 'codexr', order: 11 });
    const askAgent = hooks.askAgent;
    if (askAgent) {
        const askSubmenu = new MenuId('codexr.askAgentSubmenu');
        HOTSPOT_INTENTS.forEach((intent, order) => {
            const id = `codexr.editorAskAgent.${intent}`;
            CommandsRegistry.registerCommand(id, (_accessor, uri) => {
                const editor = menuEditor;
                const model = editor?.getModel();
                const position = editor?.getPosition();
                const path = model && position && (!uri || String(uri) === model.uri.toString()) ? hooks.pathOf(model.uri) : null;
                if (path !== null && position) {
                    askAgent.ask(path, position.lineNumber, intent);
                }
            });
            MenuRegistry.appendMenuItem(askSubmenu, { command: { id, title: intentLabel(intent) }, group: '1_intent', order });
        });
        MenuRegistry.appendMenuItem(MenuId.EditorContext, { submenu: askSubmenu, title: t('askAgent.menu'), group: 'codexr', order: 12, when: ContextKeyExpr.has(IN_FUNCTION) });
    }
}

export function installAnalysisEditorMenu(hooks: AnalysisEditorMenuHooks): AnalysisEditorMenu {
    register(hooks);
    const editors = new Set<{ readonly editor: monaco.editor.IStandaloneCodeEditor; update(): void }>();
    return {
        addEditor(editor) {
            const canAnalyse = editor.createContextKey<boolean>(CAN_ANALYSE, false);
            const lastKind = editor.createContextKey<string>(LAST_KIND, '');
            const kinds = ANALYSIS_KINDS.map((kind) => [kind, editor.createContextKey<boolean>(appliesKey(kind), false)] as const);
            const inFunction = editor.createContextKey<boolean>(IN_FUNCTION, false);
            const updateInFunction = (path: string | null): void => {
                const line = editor.getPosition()?.lineNumber;
                inFunction.set(path !== null && line !== undefined && (hooks.askAgent?.hasFunction(path, line) ?? false));
            };
            const entry = {
                editor,
                update(): void {
                    const model = editor.getModel();
                    const path = model ? hooks.pathOf(model.uri) : null;
                    updateInFunction(path);
                    const state = hooks.state();
                    canAnalyse.set(state.enabled);
                    lastKind.set(state.lastKind);
                    for (const [kind, key] of kinds) {
                        key.set(applies(kind, path));
                    }
                },
            };
            editors.add(entry);
            entry.update();
            const changed = editor.onDidChangeModel(() => entry.update());
            const moved = hooks.askAgent ? editor.onDidChangeCursorPosition(() => {
                const model = editor.getModel();
                updateInFunction(model ? hooks.pathOf(model.uri) : null);
            }) : null;
            const focused = editor.onDidFocusEditorWidget(() => { menuEditor = editor; });
            return {
                dispose(): void {
                    changed.dispose();
                    moved?.dispose();
                    focused.dispose();
                    if (menuEditor === editor) {
                        menuEditor = null;
                    }
                    editors.delete(entry);
                },
            };
        },
        refresh(): void {
            for (const entry of editors) {
                entry.update();
            }
        },
    };
}
