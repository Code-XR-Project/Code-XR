import { BRIEFING_TAB_ID, type BriefingCommand, type BriefingTheme, type ProjectBriefingResult } from '../shared/briefing.ts';
import { t } from '../shared/i18n/i18n.ts';
import { el } from './dom.ts';
import type { CustomEditorInput, CustomEditorView } from './editor/customEditor.ts';
import { webviewTheme } from './extensions/webviewHost.ts';
import type { RevealInSceneRequestOptions } from '../shared/riskLens.ts';

/**
 * #646: "Code-XR: Project Briefing" in the IDE. The briefing and its page are
 * built in the main process from the window's analysis (the shared core, the
 * same as VS Code's panel and the agents' get_project_briefing); this tab shows
 * the page in a frame sandboxed to scripts only (no same origin, so it cannot
 * reach `window.codexr`), in the workbench's colours. The page posts its
 * actions to this window; main checks each one against the briefing shown and
 * answers with what to do: open the file, Show in XR (in the item's analysis:
 * the Code forecast, the dependency graph or the project evolution), Tour in
 * XR (the Briefing tour in the window's scene), a draft for the agent (never
 * sent), copy, refresh. The page and the tab's title come in the IDE's
 * display language (main picks it).
 */

export interface BriefingViewDeps {
    load(theme: BriefingTheme): Promise<ProjectBriefingResult>;
    /** Main's answer to a message of the page: the command, or null when it is not a valid action. */
    action(message: unknown): Promise<BriefingCommand | null>;
    open(path: string): void;
    /**
     * Reveals a workspace path in the window's scene; false when no scene shows it.
     * `mode`: the analysis to open first (the item's, #646); `tour`: the Briefing tour instead (#646).
     */
    reveal(path: string, options?: RevealInSceneRequestOptions): Promise<boolean>;
    /** Inserts the text in the active (or a new) chat without sending it; false when no chat opened. */
    draft(text: string): Promise<boolean>;
    copy(text: string): Promise<void>;
    onStatus(message: string): void;
    /** The window's scene opened or was updated: a tab still waiting for an analysis tries again. */
    onDidChangeScene(listener: () => void): () => void;
}

/** The workbench's colours for the page: the webviews' `--vscode-*` set plus the chart colours the page uses for levels and sources. */
function pageTheme(): BriefingTheme {
    const theme = webviewTheme();
    const style = getComputedStyle(document.documentElement);
    const token = (name: string): string => style.getPropertyValue(name).trim();
    const extra: Record<string, string> = {
        '--vscode-charts-red': token('--crit'),
        '--vscode-charts-orange': token('--warn'),
        '--vscode-charts-yellow': token('--warn'),
        '--vscode-charts-blue': token('--accent'),
        '--vscode-charts-green': token('--ok'),
        '--vscode-charts-purple': token('--symbol'),
        '--vscode-button-background': token('--button-bg'),
        '--vscode-button-hoverBackground': token('--button-hover'),
        '--vscode-button-foreground': token('--on-accent'),
        '--vscode-editorWidget-background': token('--raised'),
    };
    const vars = { ...theme.vars };
    for (const [name, value] of Object.entries(extra)) {
        if (value && !(name in vars && document.documentElement.style.getPropertyValue(name))) {
            vars[name] = value;
        }
    }
    return { vars, dark: theme.kind !== 'vscode-light' };
}

export function createBriefingInput(deps: BriefingViewDeps): CustomEditorInput {
    return {
        id: BRIEFING_TAB_ID,
        title: t('briefing.tabTitle'),
        iconName: 'briefing.md',
        create(context): CustomEditorView {
            const frame = el('iframe', { className: 'briefing-frame', attrs: { sandbox: 'allow-scripts', title: t('briefing.tabTitle'), 'data-testid': 'briefing-frame' } });
            const notice = el('div', { className: 'briefing-notice', attrs: { 'data-testid': 'briefing-notice', role: 'status', hidden: '' } });
            const element = el('div', { className: 'briefing-view', attrs: { 'data-testid': 'briefing-view' } }, [notice, frame]);
            let shown = false;
            let themeKey = '';

            async function load(): Promise<void> {
                const theme = pageTheme();
                themeKey = JSON.stringify(theme);
                const result = await deps.load(theme).catch((error: unknown): ProjectBriefingResult => ({ ok: false, reason: 'unreadable', message: String(error) }));
                shown = result.ok;
                frame.hidden = !result.ok;
                notice.hidden = result.ok;
                if (result.ok) {
                    frame.srcdoc = result.html;
                    context.setTitle(result.title);
                } else {
                    notice.textContent = result.reason === 'no-analysis' ? t('briefing.noAnalysis') : t('briefing.unreadable', { message: result.message ?? '' });
                }
            }

            async function run(command: BriefingCommand): Promise<void> {
                switch (command.kind) {
                    case 'open':
                        deps.open(command.path);
                        return;
                    case 'xr': {
                        const ok = await deps.reveal(command.path, command.mode ? { mode: command.mode } : undefined);
                        context.status(ok ? t('briefing.shownInXr', { path: command.path }) : t('briefing.noScene', { path: command.path }));
                        return;
                    }
                    case 'tour': {
                        const ok = await deps.reveal(command.path, { mode: 'forecast', tour: true });
                        context.status(ok ? t('briefing.tourStarted') : t('briefing.noScene', { path: command.path }));
                        return;
                    }
                    case 'agent': {
                        const ok = await deps.draft(command.text);
                        deps.onStatus(ok ? t('briefing.drafted') : t('briefing.noChat'));
                        return;
                    }
                    case 'copy':
                        await deps.copy(command.text);
                        deps.onStatus(command.message);
                        return;
                    case 'refresh':
                        await load();
                        return;
                }
            }

            const onMessage = (event: MessageEvent): void => {
                // Only this frame's page, and only actions about the briefing it shows.
                if (event.source !== frame.contentWindow || !shown) {
                    return;
                }
                deps.action(event.data)
                    .then((command) => (command ? run(command) : undefined))
                    .catch((error: unknown) => deps.onStatus(t('briefing.failed', { message: String(error) })));
            };
            window.addEventListener('message', onMessage);
            const offScene = deps.onDidChangeScene(() => {
                if (!shown) {
                    void load();
                }
            });
            void load();

            return {
                element,
                onShow: () => {
                    // Nothing to brief from yet (the analysis was still running), or a theme
                    // switched while the tab was hidden: build the page again.
                    if (!shown || JSON.stringify(pageTheme()) !== themeKey) {
                        void load();
                    }
                },
                dispose: () => {
                    window.removeEventListener('message', onMessage);
                    offScene();
                },
            };
        },
    };
}
